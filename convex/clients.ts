import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import { CLIENT_LIST_MAX } from '../shared/search'
import { isOpenGroup } from '../shared/stages'
import { owedCents } from '../shared/board'
import { paginationOptsValidator } from 'convex/server'
import { logActivity } from './lib/activity'
import {
  businessMutation,
  businessQuery,
  getLiveClient,
  getOwned,
  requireRole,
} from './lib/auth'
import { fail } from './lib/errors'
import { findClients } from './lib/clientSearch'
import {
  clientFields,
  createClient,
  normalizePhones,
  roomOn,
  syncPhones,
  vCreateClientArgs,
} from './lib/clientWrite'
import { mergeExtra } from './lib/extra'
import { refuseOverNewer } from './lib/newerVersion'
import { listExtra, listFieldIds } from './lib/listFields'
import { setJobSearchText } from './lib/ledger'
import { clientSearchText, jobSearchText } from './lib/search'
import {
  getVisibleFromUrl,
  isWorker,
  latestJobsOfClient,
  seesEvent,
  visibleJobsOfClient,
  workerAssignments,
} from './lib/scope'
import type { ScopedCtx } from './lib/scope'
import { optionalText, requiredText } from './lib/validate'
import { vExtra } from './validators'
import {
  activeFields,
  jobRow,
  newLookups,
  openRemindersOn,
  TIMELINE_EVENTS,
  timeline,
} from './lib/views'

const vStoredString = v.union(v.string(), v.null())

export const create = businessMutation({
  args: vCreateClientArgs.fields,
  returns: v.id('clients'),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'manager')
    return await createClient(ctx, args)
  },
})

/** "No client" is built in: it is never renamed, given contacts, merged or anonymized. */
export const update = businessMutation({
  args: {
    clientId: v.id('clients'),
    name: v.optional(v.string()),
    ...clientFields,
    /** What the form opened with (D129). Older app versions don't send it. */
    opened: v.optional(
      v.object({
        name: v.string(),
        kind: v.union(v.literal('person'), v.literal('company')),
        phones: v.array(
          v.object({ e164: v.string(), label: v.optional(v.string()) }),
        ),
        email: vStoredString,
        address: vStoredString,
        note: vStoredString,
        extra: vExtra,
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'manager')
    const client = await getLiveClient(ctx, args.clientId)
    if (client.isNoClient) fail('client.noClient')
    const patch: Partial<Doc<'clients'>> = {}
    if (args.name !== undefined)
      patch.name = requiredText(args.name, 'name', 120)
    if (args.kind !== undefined) patch.kind = args.kind
    const room = roomOn(client)
    if (args.phones !== undefined)
      patch.phones = normalizePhones(args.phones, room.phones)
    if (args.email !== undefined)
      patch.email = optionalText(args.email, 'email', 200)
    if (args.address !== undefined)
      patch.address = optionalText(args.address, 'address', 500)
    if (args.note !== undefined)
      patch.note = optionalText(args.note, 'note', room.note)
    if (args.preferredChannel !== undefined)
      patch.preferredChannel = args.preferredChannel
    if (args.extra !== undefined) {
      patch.extra = await mergeExtra(
        ctx,
        ctx.business._id,
        'client',
        args.extra,
        client.extra,
      )
    }
    const next = { ...client, ...patch }
    refuseOverNewer(args.opened, client, next)
    patch.searchText = await clientSearchText(ctx, next)
    await ctx.db.patch('clients', client._id, patch)
    if (patch.phones) await syncPhones(ctx, client._id, patch.phones)

    // Job search keys include the client's name.
    if (patch.name !== undefined && patch.name !== client.name) {
      const jobs = await ctx.db
        .query('jobs')
        .withIndex('by_client', (q) => q.eq('clientId', client._id))
        .collect()
      for (const job of jobs) {
        await setJobSearchText(ctx, job, await jobSearchText(ctx, job))
      }
    }
    await logActivity(ctx, {
      type: 'client.edited',
      clientId: client._id,
      data: { from: client.name, to: next.name },
    })
    return null
  },
})

const vClientRow = v.object({
  _id: v.id('clients'),
  name: v.string(),
  kind: v.union(v.literal('person'), v.literal('company')),
  isNoClient: v.boolean(),
  phone: v.optional(v.string()),
  creditCents: v.number(),
  owedCents: v.number(),
  openJobs: v.number(),
  /** Values of the client fields marked "show in list". */
  listExtra: v.optional(vExtra),
})

/**
 * Every client, by name, with what they owe and hold in credit. "No client"
 * comes last. A Worker gets only the clients of their jobs, without money (D89).
 * At most `CLIENT_LIST_MAX`; `search` finds the rest (D133).
 */
export const list = businessQuery({
  args: {},
  returns: v.array(vClientRow),
  handler: async (ctx) => {
    if (isWorker(ctx.member)) return await workerClients(ctx)
    const clients = await ctx.db
      .query('clients')
      .withIndex('by_business_name', (q) =>
        q.eq('businessId', ctx.business._id),
      )
      // Merged ones don't count, so a full list means there are more.
      // eslint-disable-next-line @convex-dev/no-filter-in-query
      .filter((q) => q.eq(q.field('mergedIntoId'), undefined))
      .take(CLIENT_LIST_MAX)
    return await clientRows(ctx, clients)
  },
})

/** Most rows a search answers with: past that, the words need to be narrower. */
const SEARCH_MAX = 50

/**
 * Clients by name or phone, as `list` shows them, from the whole business:
 * for a list longer than `CLIENT_LIST_MAX`, whose end the browser doesn't
 * have (D133).
 */
export const search = businessQuery({
  args: { query: v.string() },
  returns: v.array(vClientRow),
  handler: async (ctx, { query }) => {
    requireRole(ctx.member, 'manager')
    const clients = await findClients(ctx, ctx.business._id, query, SEARCH_MAX)
    return clients.length ? await clientRows(ctx, clients) : []
  },
})

/** Clients as the list shows them, by name, with "No client" last. */
async function clientRows(ctx: ScopedCtx, clients: Array<Doc<'clients'>>) {
  const businessId = ctx.business._id
  // What each client owes: one pass over the jobs that owe.
  const owing = await ctx.db
    .query('jobs')
    .withIndex('by_business_owes', (q) =>
      q.eq('businessId', businessId).eq('owes', true),
    )
    .collect()
  const owed = new Map<string, number>()
  for (const job of owing)
    owed.set(job.clientId, (owed.get(job.clientId) ?? 0) + job.balanceCents)
  const open = new Map<string, number>()
  for (const group of ['new', 'in_progress'] as const) {
    const jobs = await ctx.db
      .query('jobs')
      .withIndex('by_business_group_due', (q) =>
        q.eq('businessId', businessId).eq('stageGroup', group),
      )
      .collect()
    for (const job of jobs)
      open.set(job.clientId, (open.get(job.clientId) ?? 0) + 1)
  }
  const shown = await listFieldIds(ctx, businessId, 'client')
  return clients
    .sort((a, b) =>
      a.isNoClient === b.isNoClient
        ? a.name.localeCompare(b.name, 'bg')
        : a.isNoClient
          ? 1
          : -1,
    )
    .map((client) => ({
      _id: client._id,
      name: client.name,
      kind: client.kind,
      isNoClient: client.isNoClient,
      phone: client.phones.at(0)?.e164,
      creditCents: client.creditCents,
      owedCents: owed.get(client._id) ?? 0,
      openJobs: open.get(client._id) ?? 0,
      listExtra: listExtra(client.extra, shown),
    }))
}

/** The clients of a Worker's jobs, as `list` shows them, with no money. */
async function workerClients(ctx: ScopedCtx) {
  // From their assignments, an index on the Worker (D106): no job is read.
  const open = new Map<string, number>()
  for (const row of await workerAssignments(ctx)) {
    const count = isOpenGroup(row.stageGroup) ? 1 : 0
    open.set(row.clientId, (open.get(row.clientId) ?? 0) + count)
  }
  const shown = await listFieldIds(ctx, ctx.business._id, 'client')
  const rows = []
  for (const [clientId, openJobs] of open) {
    const client = await ctx.db.get('clients', clientId as Id<'clients'>)
    if (!client || client.mergedIntoId !== undefined) continue
    rows.push({
      _id: client._id,
      name: client.name,
      kind: client.kind,
      isNoClient: client.isNoClient,
      phone: client.phones.at(0)?.e164,
      creditCents: 0,
      owedCents: 0,
      openJobs,
      listExtra: listExtra(client.extra, shown),
    })
  }
  return rows.sort((a, b) =>
    a.isNoClient === b.isNoClient
      ? a.name.localeCompare(b.name, 'bg')
      : a.isNoClient
        ? 1
        : -1,
  )
}

/** The jobs and the payments the client page opens with; older ones are asked for. */
const LATEST = 200

const byPaymentDate = (a: Doc<'payments'>, b: Doc<'payments'>) =>
  b.date.localeCompare(a.date) || b._creationTime - a._creationTime

const paymentRow = ({
  _id,
  _creationTime,
  amountCents,
  allocatedCents,
  date,
  method,
  label,
  note,
}: Doc<'payments'>) => ({
  _id,
  _creationTime,
  amountCents,
  allocatedCents,
  date,
  method,
  label,
  note,
})

/**
 * Everything the client page shows. A Worker sees it only through one of
 * their jobs, and then only those jobs, their items and their history (D89).
 */
export const get = businessQuery({
  // A string: the id comes from the address bar (see getOwnedFromUrl).
  args: { clientId: v.string() },
  handler: async (ctx, { clientId }) => {
    const client = await getVisibleFromUrl(ctx, 'clients', clientId)
    const worker = isWorker(ctx.member)
    const { jobs, more: moreJobs } = worker
      ? { jobs: await visibleJobsOfClient(ctx, client._id), more: false }
      : await latestJobsOfClient(ctx, client._id, LATEST)
    const jobIds = new Set<string>(jobs.map((job) => job._id))
    const lookups = newLookups()
    const jobRows = []
    for (const job of jobs.sort((a, b) => b._creationTime - a._creationTime)) {
      jobRows.push(await jobRow(ctx, job, lookups))
    }
    const items = ctx.business.modules.items
      ? await ctx.db
          .query('items')
          .withIndex('by_client', (q) => q.eq('clientId', client._id))
          .collect()
      : []
    const itemIds = worker
      ? new Set<string>(jobs.flatMap((job) => job.itemIds))
      : undefined
    const payments = worker
      ? []
      : await ctx.db
          .query('payments')
          .withIndex('by_client', (q) => q.eq('clientId', client._id))
          .order('desc')
          .take(LATEST + 1)
    const morePayments = payments.length > LATEST
    const history = ctx.db
      .query('activity')
      .withIndex('by_client', (q) => q.eq('clientId', client._id))
      .order('desc')
    // A Worker's events are picked from all of them; the others' are simply
    // the newest.
    const events = (
      worker ? await history.collect() : await history.take(TIMELINE_EVENTS)
    ).filter(
      (event) =>
        seesEvent(ctx.member, event) &&
        (!worker || (event.jobId !== undefined && jobIds.has(event.jobId))),
    )
    const mergedInto = client.mergedIntoId
      ? await ctx.db.get('clients', client.mergedIntoId)
      : null
    return {
      client: worker ? { ...client, creditCents: 0 } : client,
      mergedIntoName: mergedInto?.name,
      jobs: jobRows,
      owedCents: worker ? 0 : owedCents(jobRows),
      items: items
        .filter((item) => !itemIds || itemIds.has(item._id))
        .map(({ _id, name, extra }) => ({ _id, name, extra })),
      /** There are older jobs than these (`olderJobs`), none of which owes. */
      moreJobs,
      payments: payments.slice(0, LATEST).sort(byPaymentDate).map(paymentRow),
      /** There are older payments than these (`olderPayments`). */
      morePayments,
      fields: await activeFields(ctx, ctx.business._id, 'client'),
      reminders: worker
        ? []
        : await openRemindersOn(ctx, ctx.business, { clientId: client._id }),
      timeline: await timeline(ctx, events),
    }
  },
})

/**
 * A client's payments in pages, newest first as they were entered, for a
 * history too long for `get`. From the first one on: what `get` shows moves
 * with every new payment, so there is no fixed place to go on from.
 */
export const olderPayments = businessQuery({
  args: { clientId: v.id('clients'), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { clientId, paginationOpts }) => {
    requireRole(ctx.member, 'manager')
    const client = await getOwned(ctx, 'clients', clientId)
    const page = await ctx.db
      .query('payments')
      .withIndex('by_client', (q) => q.eq('clientId', client._id))
      .order('desc')
      .paginate(paginationOpts)
    return { ...page, page: page.page.map(paymentRow) }
  },
})

/** A client's jobs in pages, newest first, the same way. */
export const olderJobs = businessQuery({
  args: { clientId: v.id('clients'), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { clientId, paginationOpts }) => {
    requireRole(ctx.member, 'manager')
    const client = await getOwned(ctx, 'clients', clientId)
    const page = await ctx.db
      .query('jobs')
      .withIndex('by_client', (q) => q.eq('clientId', client._id))
      .order('desc')
      .paginate(paginationOpts)
    const lookups = newLookups()
    const rows = []
    for (const job of page.page) rows.push(await jobRow(ctx, job, lookups))
    return { ...page, page: rows }
  },
})
