import { v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import {
  vActivityData,
  vActivityType,
  vExtra,
  vStageColor,
  vStageGroup,
} from '../validators'
import { listExtra, listFieldIds } from './listFields'
import { isOpenGroup } from '../../shared/stages'

/** A job as lists show it: enough for a row, nothing more. */
export const vJobRow = v.object({
  _id: v.id('jobs'),
  _creationTime: v.number(),
  title: v.string(),
  clientId: v.id('clients'),
  clientName: v.string(),
  isNoClient: v.boolean(),
  stageId: v.id('stages'),
  stageName: v.string(),
  stageColor: vStageColor,
  stageGroup: vStageGroup,
  dueDate: v.optional(v.string()),
  priceCents: v.number(),
  paidCents: v.number(),
  balanceCents: v.number(),
  owes: v.boolean(),
  doneAt: v.optional(v.number()),
  /** The job's first item, which a reminder from the job also points at. */
  itemId: v.optional(v.id('items')),
  /** The next appointment that isn't done or cancelled, if any. */
  nextAppointment: v.optional(
    v.object({ start: v.number(), allDay: v.boolean() }),
  ),
  /** Values of the job fields marked "show in list". */
  listExtra: v.optional(vExtra),
})

/** An appointment as Today and the calendar list it, with its job's row. */
export const vAppointmentRow = v.object({
  _id: v.id('appointments'),
  start: v.number(),
  end: v.optional(v.number()),
  allDay: v.boolean(),
  label: v.optional(v.string()),
  doneAt: v.optional(v.number()),
  job: v.optional(vJobRow),
})

/** An open reminder as Today and the calendar list it. */
export const vReminderRow = v.object({
  _id: v.id('reminders'),
  date: v.string(),
  note: v.string(),
  clientId: v.optional(v.id('clients')),
  clientName: v.optional(v.string()),
  jobId: v.optional(v.id('jobs')),
  itemId: v.optional(v.id('items')),
})

/** Reminders as `vReminderRow`, each with its client's name. */
export async function reminderRows(
  ctx: QueryCtx,
  reminders: Array<Doc<'reminders'>>,
) {
  const rows = []
  for (const reminder of reminders) {
    const client = reminder.clientId
      ? await ctx.db.get('clients', reminder.clientId)
      : null
    rows.push({
      _id: reminder._id,
      date: reminder.date,
      note: reminder.note,
      clientId: reminder.clientId,
      clientName: client?.name,
      jobId: reminder.jobId,
      itemId: reminder.itemId,
    })
  }
  return rows
}

type Lookups = {
  clients: Map<Id<'clients'>, Doc<'clients'> | null>
  stages: Map<Id<'stages'>, Doc<'stages'> | null>
  /** The job fields shown in lists, read once per query. */
  listFields?: Set<string>
}

export function newLookups(): Lookups {
  return { clients: new Map(), stages: new Map() }
}

async function cached<T extends 'clients' | 'stages'>(
  ctx: QueryCtx,
  map: Map<Id<T>, Doc<T> | null>,
  table: T,
  id: Id<T>,
) {
  if (!map.has(id)) map.set(id, await ctx.db.get(table, id))
  return map.get(id) ?? null
}

export async function jobRow(
  ctx: QueryCtx,
  job: Doc<'jobs'>,
  lookups: Lookups,
  now = Date.now(),
) {
  lookups.listFields ??= await listFieldIds(ctx, job.businessId, 'job')
  const client = await cached(ctx, lookups.clients, 'clients', job.clientId)
  const stage = await cached(ctx, lookups.stages, 'stages', job.stageId)
  // A finished or cancelled job has nothing coming up, whatever is left on it.
  const appointments = !isOpenGroup(job.stageGroup)
    ? []
    : await ctx.db
        .query('appointments')
        .withIndex('by_job', (q) => q.eq('jobId', job._id))
        .collect()
  const next = appointments
    .filter(
      (item) =>
        item.cancelledAt === undefined &&
        item.doneAt === undefined &&
        (item.end ?? item.start) >= now - 12 * 60 * 60 * 1000,
    )
    .sort((a, b) => a.start - b.start)
    .at(0)
  return {
    _id: job._id,
    _creationTime: job._creationTime,
    title: job.title,
    clientId: job.clientId,
    clientName: client?.name ?? '',
    isNoClient: client?.isNoClient ?? false,
    stageId: job.stageId,
    stageName: stage?.name ?? '',
    stageColor: stage?.color ?? 'gray',
    stageGroup: job.stageGroup,
    dueDate: job.dueDate,
    priceCents: job.priceCents,
    paidCents: job.paidCents,
    balanceCents: job.balanceCents,
    owes: job.owes,
    doneAt: job.doneAt,
    itemId: job.itemIds.at(0),
    nextAppointment: next
      ? { start: next.start, allDay: next.allDay }
      : undefined,
    listExtra: listExtra(job.extra, lookups.listFields),
  }
}

export const vActivityItem = v.object({
  _id: v.id('activity'),
  _creationTime: v.number(),
  type: vActivityType,
  actorName: v.string(),
  jobId: v.optional(v.id('jobs')),
  data: vActivityData,
})

/** How many events of a history a page shows: the newest. */
export const TIMELINE_EVENTS = 50

/** A record's timeline, newest first, with who did each change. */
export async function timeline(
  ctx: QueryCtx,
  events: Array<Doc<'activity'>>,
  limit = TIMELINE_EVENTS,
) {
  const sorted = [...events]
    .sort((a, b) => b._creationTime - a._creationTime)
    .slice(0, limit)
  const names = new Map<Id<'memberships'>, string>()
  const result = []
  for (const event of sorted) {
    if (!names.has(event.actorId)) {
      const membership = await ctx.db.get('memberships', event.actorId)
      const user = membership
        ? await ctx.db.get('users', membership.userId)
        : null
      names.set(event.actorId, user?.name ?? '')
    }
    result.push({
      _id: event._id,
      _creationTime: event._creationTime,
      type: event.type,
      actorName: names.get(event.actorId) ?? '',
      jobId: event.jobId,
      data: event.data,
    })
  }
  return result
}

/** A target's fields that aren't archived, in their order: what a form shows. */
export async function activeFields(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
  target: Doc<'fields'>['target'],
) {
  const fields = await ctx.db
    .query('fields')
    .withIndex('by_business_target_order', (q) =>
      q.eq('businessId', businessId).eq('target', target),
    )
    .collect()
  return fields.filter((field) => field.archivedAt === undefined)
}

/**
 * The open reminders on a client, a job or an item, soonest first, as its
 * page lists them. None while the Reminders module is off.
 */
export async function openRemindersOn(
  ctx: QueryCtx,
  business: Doc<'businesses'>,
  on:
    | { clientId: Id<'clients'> }
    | { jobId: Id<'jobs'> }
    | { itemId: Id<'items'> },
) {
  if (!business.modules.reminders) return []
  const reminders =
    'clientId' in on
      ? ctx.db
          .query('reminders')
          .withIndex('by_client', (q) => q.eq('clientId', on.clientId))
      : 'jobId' in on
        ? ctx.db
            .query('reminders')
            .withIndex('by_job', (q) => q.eq('jobId', on.jobId))
        : ctx.db
            .query('reminders')
            .withIndex('by_item', (q) => q.eq('itemId', on.itemId))
  return (await reminders.collect())
    .filter((reminder) => reminder.status === 'open')
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ _id, date, note, source, jobId, itemId }) => ({
      _id,
      date,
      note,
      source,
      jobId,
      itemId,
    }))
}
