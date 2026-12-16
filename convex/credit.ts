import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction, internalMutation } from './_generated/server'
import { checkCredit, checkCreditPage } from './lib/ledger'

/** Clients in one transaction, each with a `SHORT` history at most. */
const CLIENTS_PER_PAGE = 20
const SHORT = 400
const PAYMENTS_PER_PAGE = 500

/**
 * Convex gives up on a page after a few runs when payments keep coming in under
 * it. It is asked again after a longer and longer pause, with fewer payments.
 */
const TRIES = 8
const FIRST_PAUSE_MS = 100
const FEWEST_PAYMENTS = 20

/** An action may run for ten minutes: it stops before, and says where. */
const STOP_AFTER_MS = 8 * 60 * 1000
/** Merges or another check can make a long client's check start over. */
const MAX_STARTS = 5

const vWrong = v.object({
  clientId: v.id('clients'),
  storedCents: v.number(),
  countedCents: v.number(),
})
const vClientsPage = v.object({
  checked: v.number(),
  wrong: v.array(vWrong),
  /** Too many payments for one transaction. */
  long: v.array(v.id('clients')),
  cursor: v.union(v.string(), v.null()),
})
const vLongPage = v.object({
  started: v.boolean(),
  count: v.union(
    v.object({ storedCents: v.number(), countedCents: v.number() }),
    v.null(),
  ),
})
type ClientsPage = Infer<typeof vClientsPage>
type LongPage = Infer<typeof vLongPage>

/** What `run` gives for the first try that works, null when none does. */
async function keepTrying<T>(run: (attempt: number) => Promise<T>) {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    try {
      return await run(attempt)
    } catch (error) {
      console.warn(`credit:check, try ${attempt + 1} of ${TRIES}:`, error)
      await new Promise((resolve) =>
        setTimeout(resolve, FIRST_PAUSE_MS * 2 ** attempt),
      )
    }
  }
  return null
}

/**
 * Recounts every client's credit from their payments (ADR 0013) and lists the
 * ones whose total is wrong. Nothing has to run it: it is for looking, by hand,
 *
 *   npx convex run credit:check '{}'                 (add `--prod` for production)
 *   npx convex run credit:check '{"repair": true}'   also writes the right total
 *
 * Safe to run twice and while the app is in use. It changes no payment, and
 * without `repair` no client either. When `cursor` in the answer isn't null,
 * it stopped there, out of time or after too many failed tries: run it again
 * with that `cursor`.
 */
export const check = internalAction({
  args: {
    repair: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    checked: v.number(),
    wrong: v.array(vWrong),
    /** Payments kept coming in: run it again at a quieter moment. */
    unfinished: v.array(v.id('clients')),
    cursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const repair = args.repair ?? false
    const startedAt = Date.now()
    const wrong: Array<Infer<typeof vWrong>> = []
    const unfinished: Array<Id<'clients'>> = []
    let checked = 0

    const checkLong = async (clientId: Id<'clients'>) => {
      const runId = crypto.randomUUID()
      let starts = 0
      while (starts <= MAX_STARTS) {
        const page: LongPage | null = await keepTrying(
          (attempt): Promise<LongPage> =>
            ctx.runMutation(internal.credit.checkLongClient, {
              clientId,
              runId,
              size: Math.max(
                FEWEST_PAYMENTS,
                Math.floor(PAYMENTS_PER_PAGE / 2 ** attempt),
              ),
              repair,
            }),
        )
        if (!page) break
        const { started, count } = page
        if (started) starts++
        if (!count) continue
        checked++
        if (count.storedCents !== count.countedCents) {
          wrong.push({ clientId, ...count })
        }
        return
      }
      unfinished.push(clientId)
    }

    let cursor = args.cursor ?? null
    do {
      const from: string | null = cursor
      const page: ClientsPage | null = await keepTrying(
        (): Promise<ClientsPage> =>
          ctx.runMutation(internal.credit.checkClients, {
            repair,
            cursor: from,
          }),
      )
      if (!page) {
        // A null cursor in the answer would read as "everyone".
        if (from === null) throw new Error('Nobody could be checked, try again')
        break
      }
      checked += page.checked
      wrong.push(...page.wrong)
      for (const clientId of page.long) await checkLong(clientId)
      cursor = page.cursor
    } while (cursor !== null && Date.now() - startedAt < STOP_AFTER_MS)
    return { checked, wrong, unfinished, cursor }
  },
})

/** One page of `check`: the clients with a short history are done here. */
export const checkClients = internalMutation({
  args: { repair: v.boolean(), cursor: v.union(v.string(), v.null()) },
  returns: vClientsPage,
  handler: async (ctx, { repair, cursor }) => {
    const page = await ctx.db
      .query('clients')
      .paginate({ cursor, numItems: CLIENTS_PER_PAGE })
    const wrong = []
    const long = []
    for (const client of page.page) {
      const count = await checkCredit(ctx, client, { size: SHORT, repair })
      if (!count) long.push(client._id)
      else if (count.storedCents !== count.countedCents) {
        wrong.push({ clientId: client._id, ...count })
      }
    }
    return {
      checked: page.page.length - long.length,
      wrong,
      long,
      cursor: page.isDone ? null : page.continueCursor,
    }
  },
})

/** The next payments of one client with a long history. */
export const checkLongClient = internalMutation({
  args: {
    clientId: v.id('clients'),
    runId: v.string(),
    size: v.number(),
    repair: v.boolean(),
  },
  returns: vLongPage,
  handler: async (ctx, { clientId, ...page }) =>
    await checkCreditPage(ctx, clientId, page),
})
