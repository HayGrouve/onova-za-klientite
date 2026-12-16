import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { sumCents } from '../../shared/money'
import { computeClientCache, computePaymentCache } from './recompute'

/**
 * A client's credit (ADR 0013): what they paid, less what is on their jobs.
 * Only a client's payments grow without end, so this is the one total that is
 * not recounted with every change: the ledger moves it by the difference. A
 * wrong total would stay wrong, so `checkCredit` recounts it on demand.
 */

const findCheck = (ctx: MutationCtx, clientId: Id<'clients'>) =>
  ctx.db
    .query('creditChecks')
    .withIndex('by_client', (q) => q.eq('clientId', clientId))
    .first()

/** A check whose pages stopped is dropped after this long. */
const CHECK_ABANDONED_MS = 60 * 60 * 1000

/**
 * Moves a client's credit by what each payment, named by the moment it was
 * created (`paidAt`), gained or, negative, lost. The client is read and
 * written here, so of two changes in the same moment Convex runs the second
 * one again, on the new total.
 */
export async function moveCredit(
  ctx: MutationCtx,
  clientId: Id<'clients'>,
  changes: Array<{ paidAt: number; cents: number }>,
) {
  const cents = sumCents(changes.map((change) => change.cents))
  const client = (await ctx.db.get('clients', clientId))!
  if (cents !== 0) {
    await ctx.db.patch('clients', clientId, {
      creditCents: client.creditCents + cents,
    })
  }
  const check = await findCheck(ctx, clientId)
  if (!check) return
  if (Date.now() - check.startedAt > CHECK_ABANDONED_MS) {
    await ctx.db.delete('creditChecks', check._id)
    return
  }
  // The pages ahead read the payment as it is now; the ones behind counted it
  // as it was.
  const behind = changes.filter((change) => change.paidAt <= check.after)
  if (behind.length === 0) return
  await ctx.db.patch('creditChecks', check._id, {
    countedCents:
      check.countedCents + sumCents(behind.map((change) => change.cents)),
  })
}

/**
 * A merge: all of one client's payments became the other's, and with them
 * `cents`, what those payments have on no job. Nothing is left behind.
 */
export async function mergeCredit(
  ctx: MutationCtx,
  fromId: Id<'clients'>,
  intoId: Id<'clients'>,
  cents: number,
) {
  const into = (await ctx.db.get('clients', intoId))!
  await ctx.db.patch('clients', fromId, { creditCents: 0 })
  await ctx.db.patch('clients', intoId, {
    creditCents: into.creditCents + cents,
  })
  // Payments came in behind and ahead of a check's position: it starts again.
  for (const clientId of [fromId, intoId]) {
    const check = await findCheck(ctx, clientId)
    if (check) await ctx.db.delete('creditChecks', check._id)
  }
}

/** A client's credit as kept, and as their payments and allocations add up to. */
type CreditCount = { storedCents: number; countedCents: number }

/** Compares, and with `repair` writes what was counted over a different total. */
async function settle(
  ctx: MutationCtx,
  client: Doc<'clients'>,
  countedCents: number,
  repair: boolean,
): Promise<CreditCount> {
  if (repair && client.creditCents !== countedCents) {
    await ctx.db.patch('clients', client._id, { creditCents: countedCents })
  }
  return { storedCents: client.creditCents, countedCents }
}

/**
 * Recounts the credit of a client with up to `size` payments, in one go. Null
 * for one with more, whom `checkCreditPage` takes page by page.
 */
export async function checkCredit(
  ctx: MutationCtx,
  client: Doc<'clients'>,
  { size, repair }: { size: number; repair: boolean },
) {
  const some = await ctx.db
    .query('payments')
    .withIndex('by_client', (q) => q.eq('clientId', client._id))
    .take(size + 1)
  if (some.length > size) return null
  const { creditCents } = await computeClientCache(ctx, client._id)
  return await settle(ctx, client, creditCents, repair)
}

/**
 * Recounts the next `size` payments of a client with a long history. Between
 * the pages `moveCredit` adds what changes in the ones already counted, so the
 * last page compares two totals of the same moment. Asking with another
 * `runId`, or after a merge, starts from the first payment.
 */
export async function checkCreditPage(
  ctx: MutationCtx,
  clientId: Id<'clients'>,
  { runId, size, repair }: { runId: string; size: number; repair: boolean },
): Promise<{ started: boolean; count: CreditCount | null }> {
  const found = await findCheck(ctx, clientId)
  const going = found?.runId === runId ? found : null
  const check = going ?? { after: 0, countedCents: 0, startedAt: Date.now() }
  const page = await ctx.db
    .query('payments')
    .withIndex('by_client', (q) =>
      q.eq('clientId', clientId).gt('_creationTime', check.after),
    )
    .take(size)
  const isLast = page.length < size
  // The next page starts after a moment, so one that this page may have cut in
  // two is left to it whole.
  const end = page.at(-1)?._creationTime ?? 0
  const read = isLast
    ? page
    : page.filter((payment) => payment._creationTime < end)
  let { countedCents } = check
  for (const payment of read) {
    // From the allocations themselves, not the total kept on the payment.
    const { allocatedCents } = await computePaymentCache(ctx, payment._id)
    countedCents += payment.amountCents - allocatedCents
  }
  const started = going === null
  if (isLast) {
    if (found) await ctx.db.delete('creditChecks', found._id)
    // Read on the last page only: every payment writes it, and a page that
    // read it would have to run again each time one comes in.
    const client = await ctx.db.get('clients', clientId)
    if (!client) return { started, count: { storedCents: 0, countedCents: 0 } }
    return { started, count: await settle(ctx, client, countedCents, repair) }
  }
  const next = {
    runId,
    startedAt: check.startedAt,
    after: read.at(-1)?._creationTime ?? check.after,
    countedCents,
  }
  if (found) await ctx.db.patch('creditChecks', found._id, next)
  else {
    await ctx.db.insert('creditChecks', {
      businessId: page[0].businessId,
      clientId,
      ...next,
    })
  }
  return { started, count: null }
}
