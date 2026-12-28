import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { Doc, Id } from '../_generated/dataModel'
import {
  firstRepeatFrom,
  pickJobDate,
  repeatAnchorDay,
  repeatVisit,
} from '../../shared/repeat'
import { defaultStage } from '../../shared/stages'
import { hasRoom } from './accountLimits'
import { logActivity } from './activity'
import type { BusinessMutationCtx } from './auth'
import { fail } from './errors'
import { insertJob } from './ledger'
import { jobSearchText } from './search'

/**
 * Sets how often a job repeats (Q6), every 1–52 weeks or months, and creates
 * the next job when it is due. The caller has checked the job has a date.
 */
export async function setJobRepeat(
  ctx: BusinessMutationCtx,
  job: Doc<'jobs'>,
  repeat: { every: number; unit: 'week' | 'month' },
) {
  const { every, unit } = repeat
  if (!Number.isInteger(every) || every < 1 || every > 52) {
    fail('invalid', { field: 'every' })
  }
  await ctx.db.patch('jobs', job._id, {
    repeat: { every, unit, nextJobId: job.repeat?.nextJobId },
  })
  await refreshRepeat(ctx, job._id)
  await logActivity(ctx, {
    type: 'job.repeatSet',
    jobId: job._id,
    clientId: job.clientId,
    data: { to: `${every} ${unit}` },
  })
}

/** A series read to its end: ten years of a weekly job. */
const MAX_SERIES = 520

/**
 * The last job of a series, from any of its jobs on: the one the next job is
 * made from, so whether the series goes on is written there (D141). A link to
 * a job that is missing, another business's or already seen ends it. Null when
 * the end is more than `limit` jobs away: the caller then knows nothing of it.
 */
async function lastInSeries(
  ctx: QueryCtx,
  job: Doc<'jobs'>,
  limit = MAX_SERIES,
) {
  const seen = new Set([job._id])
  let last = job
  while (last.repeat?.nextJobId) {
    const next = await ctx.db.get('jobs', last.repeat.nextJobId)
    if (!next || next.businessId !== job.businessId || seen.has(next._id)) break
    if (seen.size >= limit) return null
    seen.add(next._id)
    last = next
  }
  return last
}

/**
 * `lastInSeries` for a change to the series. Past the limit it is an error, so
 * the app never says a series has stopped while it goes on.
 */
export async function requireLastInSeries(ctx: QueryCtx, job: Doc<'jobs'>) {
  const last = await lastInSeries(ctx, job)
  if (!last) throw new Error(`The series of job ${job._id} is too long`)
  return last
}

/**
 * What the page of a job that already has its next one says of the series: how
 * it repeats now (null: stopped) and its last job. Null for a job with no next
 * one, which speaks for itself, and for one far behind, as the page reads
 * fewer jobs than a change does.
 */
export async function seriesState(ctx: QueryCtx, job: Doc<'jobs'>) {
  if (!job.repeat?.nextJobId) return null
  const last = await lastInSeries(ctx, job, 100)
  if (!last) return null
  const { repeat } = last
  return {
    lastJobId: last._id,
    repeat:
      repeat && repeat.stoppedAt === undefined
        ? { every: repeat.every, unit: repeat.unit }
        : null,
  }
}

/** Whether the series a job is in goes on: a next job will still be made. */
export async function seriesGoesOn(ctx: QueryCtx, job: Doc<'jobs'>) {
  if (!job.repeat) return false
  const last = await lastInSeries(ctx, job)
  return last?.repeat !== undefined && last.repeat.stoppedAt === undefined
}

/**
 * No more jobs are created for this series, whichever of its jobs it is
 * stopped from (D141). The history says so on that job.
 */
export async function stopSeries(ctx: BusinessMutationCtx, job: Doc<'jobs'>) {
  const last = await requireLastInSeries(ctx, job)
  if (!last.repeat || last.repeat.stoppedAt !== undefined) return
  await ctx.db.patch('jobs', last._id, {
    repeat: { ...last.repeat, stoppedAt: Date.now() },
    nextRepeatOn: undefined,
  })
  await logActivity(ctx, {
    type: 'job.repeatStopped',
    jobId: job._id,
    clientId: job.clientId,
  })
}

/** The undo of `stopSeries`: the series goes on as it was. */
export async function resumeSeries(ctx: BusinessMutationCtx, job: Doc<'jobs'>) {
  const last = await requireLastInSeries(ctx, job)
  if (last.repeat?.stoppedAt === undefined) return
  const { stoppedAt: _, ...repeat } = last.repeat
  await ctx.db.patch('jobs', last._id, { repeat })
  await refreshRepeat(ctx, last._id)
  await logActivity(ctx, {
    type: 'job.repeatSet',
    jobId: job._id,
    clientId: job.clientId,
    data: { to: `${repeat.every} ${repeat.unit}` },
  })
}

/** The job's date for repeating (Q6, D41): see `pickJobDate`. */
export async function jobDate(ctx: MutationCtx, job: Doc<'jobs'>) {
  const appointments = await ctx.db
    .query('appointments')
    .withIndex('by_job', (q) => q.eq('jobId', job._id))
    .collect()
  return pickJobDate({ appointments, dueDate: job.dueDate })
}

/** Keeps `nextRepeatOn` on the job's date while the series still waits for its next job. */
export async function refreshRepeat(ctx: MutationCtx, jobId: Id<'jobs'>) {
  const job = await ctx.db.get('jobs', jobId)
  if (
    !job?.repeat ||
    job.repeat.stoppedAt !== undefined ||
    job.repeat.nextJobId
  )
    return
  const when = await jobDate(ctx, job)
  if (job.nextRepeatOn !== when?.date) {
    await ctx.db.patch('jobs', job._id, { nextRepeatOn: when?.date })
  }
}

/**
 * Who a series' next job is created as: the job's creator, else the
 * business's owner when the creator has gone. Null when nobody is left.
 */
async function seriesActor(ctx: MutationCtx, job: Doc<'jobs'>) {
  const creator = await ctx.db.get('memberships', job.createdBy)
  const creatorUser = creator ? await ctx.db.get('users', creator.userId) : null
  // A deactivated creator can no longer act: treat them like a missing one.
  if (creator && creator.deactivatedAt === undefined && creatorUser) {
    return { member: creator, user: creatorUser }
  }
  const members = await ctx.db
    .query('memberships')
    .withIndex('by_business_user', (q) => q.eq('businessId', job.businessId))
    .collect()
  for (const member of members) {
    if (member.role !== 'owner' || member.deactivatedAt !== undefined) continue
    const user = await ctx.db.get('users', member.userId)
    if (user) return { member, user }
  }
  return null
}

/**
 * The client a series carries on with: the job's own, or the survivor when it
 * was merged into another (the chain is followed). Null when that client is
 * anonymized or gone: a series does not go on for it.
 */
async function seriesClient(ctx: MutationCtx, job: Doc<'jobs'>) {
  let client = await ctx.db.get('clients', job.clientId)
  const seen = new Set<Id<'clients'>>()
  while (client?.mergedIntoId !== undefined && !seen.has(client._id)) {
    seen.add(client._id)
    client = await ctx.db.get('clients', client.mergedIntoId)
  }
  if (
    !client ||
    client.mergedIntoId !== undefined ||
    client.anonymizedAt !== undefined ||
    client.businessId !== job.businessId
  ) {
    return null
  }
  return client
}

/**
 * The items the next job is for: those its client still has. One that moved to
 * another client stays with the jobs it was on (D141).
 */
async function seriesItems(
  ctx: MutationCtx,
  job: Doc<'jobs'>,
  clientId: Id<'clients'>,
) {
  const kept: Array<Id<'items'>> = []
  for (const itemId of job.itemIds) {
    const item = await ctx.db.get('items', itemId)
    if (item?.clientId === clientId) kept.push(itemId)
  }
  return kept
}

/**
 * Creates the next job of a series one interval after this one: same client,
 * title, items, lines or price, address and extra fields, in the first New
 * stage. A series left behind gets its first date from `today` on, not one job
 * for every date it missed (D131). Idempotent: a job that already has its next
 * job is left alone.
 */
export async function createNextInSeries(
  ctx: MutationCtx,
  job: Doc<'jobs'>,
  today: string,
) {
  if (!job.repeat || job.repeat.stoppedAt !== undefined) return null
  if (job.repeat.nextJobId) {
    if (job.nextRepeatOn !== undefined)
      await ctx.db.patch('jobs', job._id, { nextRepeatOn: undefined })
    return null
  }
  const business = await ctx.db.get('businesses', job.businessId)
  const actor = business ? await seriesActor(ctx, job) : null
  if (!business || !actor) {
    // Nobody can create it: stop the run from trying again every day.
    if (job.nextRepeatOn !== undefined)
      await ctx.db.patch('jobs', job._id, { nextRepeatOn: undefined })
    return null
  }
  const client = await seriesClient(ctx, job)
  if (!client) {
    // The client is anonymized (or gone): the series ends here.
    if (job.nextRepeatOn !== undefined)
      await ctx.db.patch('jobs', job._id, { nextRepeatOn: undefined })
    return null
  }
  const { member, user } = actor
  const as: BusinessMutationCtx = { ...ctx, business, member, user }

  const when = await jobDate(ctx, job)
  if (!when) {
    await ctx.db.patch('jobs', job._id, { nextRepeatOn: undefined })
    return null
  }
  const stages = await ctx.db
    .query('stages')
    .withIndex('by_business_order', (q) => q.eq('businessId', business._id))
    .collect()
  const stage = defaultStage(stages)
  if (!stage) return null
  // The account is full (D139): the series keeps its place and goes on with the
  // first run that finds room.
  if (!(await hasRoom(ctx, business._id, 'jobs'))) return null

  const date = firstRepeatFrom(when.date, job.repeat, today)
  const itemIds = await seriesItems(ctx, job, client._id)
  const now = Date.now()
  const nextId = await insertJob(ctx, {
    businessId: business._id,
    clientId: client._id,
    title: job.title,
    stageId: stage._id,
    stageGroup: stage.group,
    stageChangedAt: now,
    lines: job.lines,
    typedPriceCents: job.typedPriceCents,
    dueDate: when.appointment ? undefined : date,
    address: job.address,
    notes: job.notes,
    itemIds,
    assigneeIds: job.assigneeIds,
    source: job.source,
    repeat: {
      every: job.repeat.every,
      unit: job.repeat.unit,
      anchorDay: repeatAnchorDay(when.date, job.repeat),
    },
    nextRepeatOn: date,
    seriesId: job.seriesId ?? job._id,
    extra: job.extra,
    // Re-keyed: after a merge the series carries on under the survivor.
    searchText:
      client._id === job.clientId
        ? job.searchText
        : await jobSearchText(ctx, { ...job, clientId: client._id }),
    createdBy: member._id,
  })
  for (const itemId of itemIds) {
    await ctx.db.insert('jobItems', {
      businessId: business._id,
      jobId: nextId,
      itemId,
    })
  }
  if (when.appointment) {
    const source = when.appointment
    await ctx.db.insert('appointments', {
      businessId: business._id,
      jobId: nextId,
      clientId: client._id,
      ...repeatVisit(source, date),
      allDay: source.allDay,
      label: source.label,
      assigneeIds: source.assigneeIds,
    })
  }
  await ctx.db.patch('jobs', job._id, {
    repeat: { ...job.repeat, nextJobId: nextId },
    nextRepeatOn: undefined,
  })
  await logActivity(as, {
    type: 'job.created',
    jobId: nextId,
    clientId: client._id,
    data: { name: job.title },
  })
  await logActivity(as, {
    type: 'job.repeated',
    jobId: job._id,
    clientId: job.clientId,
    data: { to: date, toId: nextId },
  })
  return nextId
}
