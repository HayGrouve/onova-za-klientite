import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { ACCOUNT_LIMITS } from '../../shared/limits'
import type { Limited } from '../../shared/limits'
import { fail } from './errors'
import { readJobCounts } from './jobCounts'

/**
 * The limits of one free account (D139). A business counts towards the account
 * of its Owner, together with every other business that person owns.
 *
 * Nothing is counted when something is added: the jobs are in `jobCounts`
 * (D105), the files in `businesses.storageBytes`, and the clients in
 * `clientCounts`, which `addedClients` keeps. A mutation that adds reads these
 * numbers for all the businesses and writes one of them, so two at the same
 * moment, also in two businesses, can't both take the last place: Convex runs
 * the second one again.
 */

const CODE = {
  clients: 'limit.clients',
  jobs: 'limit.jobs',
  storageBytes: 'storage.full',
} as const satisfies Record<Limited, string>

/** The businesses whose records count together with this one's. */
async function accountBusinesses(ctx: QueryCtx, businessId: Id<'businesses'>) {
  const isOwner = (row: Doc<'memberships'>) =>
    row.role === 'owner' && row.deactivatedAt === undefined
  const owner = (
    await ctx.db
      .query('memberships')
      .withIndex('by_business_user', (q) => q.eq('businessId', businessId))
      .collect()
  )
    .filter(isOwner)
    .sort((a, b) => a._creationTime - b._creationTime)
    .at(0)
  if (!owner) return [businessId]
  return (
    await ctx.db
      .query('memberships')
      .withIndex('by_user', (q) => q.eq('userId', owner.userId))
      .collect()
  )
    .filter(isOwner)
    .map((row) => row.businessId)
}

async function heldBy(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
  what: Limited,
) {
  if (what === 'clients') return await clientsOf(ctx, businessId)
  if (what === 'jobs') {
    const { groups } = await readJobCounts(ctx, businessId)
    return groups.new + groups.in_progress + groups.done + groups.cancelled
  }
  return (await ctx.db.get('businesses', businessId))?.storageBytes ?? 0
}

/** How much the account of this business holds, over all its businesses. */
export async function usedByAccount(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
  what: Limited,
) {
  let used = 0
  for (const id of await accountBusinesses(ctx, businessId)) {
    used += await heldBy(ctx, id, what)
  }
  return used
}

export async function hasRoom(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
  what: Limited,
  adding = 1,
) {
  return (
    (await usedByAccount(ctx, businessId, what)) + adding <=
    ACCOUNT_LIMITS[what]
  )
}

/** Fails when the account can't hold `adding` more. Call it before adding. */
export async function requireRoom(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
  what: Limited,
  adding = 1,
) {
  if (!(await hasRoom(ctx, businessId, what, adding))) fail(CODE[what])
}

// ── The count of clients ─────────────────────────────────────────────

/** A business with no count yet is counted on the spot up to this many. */
const COUNTED_AT_ONCE = 1000
/** A recount whose pages stopped is started again after this long. */
const RECOUNT_ABANDONED_MS = 60 * 60 * 1000

const findCount = (ctx: QueryCtx, businessId: Id<'businesses'>) =>
  ctx.db
    .query('clientCounts')
    .withIndex('by_business', (q) => q.eq('businessId', businessId))
    .first()

/** The records themselves, for a business that has no count yet. */
async function countFew(ctx: QueryCtx, businessId: Id<'businesses'>) {
  const rows = await ctx.db
    .query('clients')
    .withIndex('by_business_name', (q) => q.eq('businessId', businessId))
    .take(COUNTED_AT_ONCE + 1)
  return {
    clients: rows.filter(counts).length,
    isAll: rows.length <= COUNTED_AT_ONCE,
  }
}

/** Every record of a client, merged and anonymized ones too; not the built-in No client. */
const counts = (client: Doc<'clients'>) => !client.isNoClient

async function clientsOf(ctx: QueryCtx, businessId: Id<'businesses'>) {
  const row = await findCount(ctx, businessId)
  return row?.clients ?? (await countFew(ctx, businessId)).clients
}

/** A new business: it has no clients, and from here on they are counted as they come. */
export async function startClientCount(
  ctx: MutationCtx,
  businessId: Id<'businesses'>,
) {
  await ctx.db.insert('clientCounts', { businessId, clients: 0 })
}

/**
 * These clients of one business were just inserted. A business from before the
 * counts gets its count here, with its first new client. Until that count is
 * done its limit is not enforced in full.
 */
export async function addedClients(
  ctx: MutationCtx,
  businessId: Id<'businesses'>,
  clientIds: Array<Id<'clients'>>,
) {
  if (clientIds.length === 0) return
  const row = await findCount(ctx, businessId)
  if (!row || (row.clients === undefined && isAbandoned(row.recount))) {
    await startRecount(ctx, businessId)
    return
  }
  const { recount } = row
  // Usually the pages of a recount have yet to come to them, and count them then.
  let passed = 0
  if (recount) {
    for (const clientId of clientIds) {
      const client = (await ctx.db.get('clients', clientId))!
      if (client._creationTime <= recount.after) passed++
    }
  }
  await ctx.db.patch('clientCounts', row._id, {
    ...(row.clients !== undefined && {
      clients: row.clients + clientIds.length,
    }),
    ...(recount &&
      passed > 0 && {
        recount: { ...recount, clients: recount.clients + passed },
      }),
  })
}

/** Whether a business's clients are counted, or are being counted now. */
export async function isCountedOrCounting(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
) {
  const row = await findCount(ctx, businessId)
  if (!row) return false
  return row.clients !== undefined || !isAbandoned(row.recount)
}

const isAbandoned = (recount: Doc<'clientCounts'>['recount']) =>
  !recount || Date.now() - recount.startedAt > RECOUNT_ABANDONED_MS

/**
 * Counts a business's clients from the records, in place of a recount that was
 * under way: a small business at once, a larger one page by page
 * (`limits.recount`). The count it has stays in use until the new one is done.
 */
export async function startRecount(
  ctx: MutationCtx,
  businessId: Id<'businesses'>,
) {
  const business = await ctx.db.get('businesses', businessId)
  if (!business) return
  const row = await findCount(ctx, businessId)
  const few = await countFew(ctx, businessId)
  if (few.isAll) {
    const count = { clients: few.clients, recount: undefined }
    if (row) await ctx.db.patch('clientCounts', row._id, count)
    else await ctx.db.insert('clientCounts', { businessId, ...count })
    return
  }
  const recount = {
    runId: crypto.randomUUID(),
    startedAt: Date.now(),
    // Its clients are all newer than the business itself.
    after: business._creationTime - 1,
    clients: 0,
  }
  if (row) await ctx.db.patch('clientCounts', row._id, { recount })
  else await ctx.db.insert('clientCounts', { businessId, recount })
  await ctx.scheduler.runAfter(0, internal.limits.recount, {
    businessId,
    runId: recount.runId,
  })
}

/**
 * Counts the next `size` clients of a recount, and goes on until it is done.
 * The pages go through the table in creation order, which nothing done to a
 * client changes, so one is never missed or counted twice; a client added
 * meanwhile is newer than the page (or, in the same moment, counted by
 * `addedClients`).
 */
export async function recountPage(
  ctx: MutationCtx,
  businessId: Id<'businesses'>,
  runId: string,
  size: number,
) {
  const row = await findCount(ctx, businessId)
  if (row?.recount?.runId !== runId) return
  const { recount } = row
  const page = await ctx.db
    .query('clients')
    .withIndex('by_creation_time', (q) => q.gt('_creationTime', recount.after))
    .take(size)
  const isLast = page.length < size
  // The next page starts after a moment, so one that this page may have cut in
  // two is left to it whole.
  const end = page.at(-1)?._creationTime ?? 0
  const read = isLast
    ? page
    : page.filter((client) => client._creationTime < end)
  const clients =
    recount.clients +
    read.filter((client) => client.businessId === businessId && counts(client))
      .length
  if (isLast) {
    await ctx.db.patch('clientCounts', row._id, { clients, recount: undefined })
    return
  }
  await ctx.db.patch('clientCounts', row._id, {
    recount: {
      ...recount,
      clients,
      after: read.at(-1)?._creationTime ?? recount.after,
    },
  })
  await ctx.scheduler.runAfter(0, internal.limits.recount, {
    businessId,
    runId,
  })
}
