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
 * it. It is asked again after a longer and longer pause, with fewer clients or
 * payments.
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
      if (attempt === TRIES - 1) break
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
 * without `repair` no client either.
 *
 * Only `done: true` means that everyone was checked, and only that answer has
 * `checked` and `wrong`. It can stop before: out of time, or when payments come
 * in too fast to count under them. The answer is then `done: false`, with what
 * it had so far under other names and the command that goes on from there, the
 * client it stopped at included. Run that until one says `done: true`.
 * Each answer lists only what its own run found, so read all of them.
 */
export const check = internalAction({
  args: {
    repair: v.optional(v.boolean()),
    /** From an answer that wasn't done. */
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.union(
    v.object({
      done: v.literal(true),
      checked: v.number(),
      wrong: v.array(vWrong),
    }),
    v.object({
      done: v.literal(false),
      message: v.string(),
      stopped: v.union(v.literal('time'), v.literal('changes')),
      checkedSoFar: v.number(),
      wrongSoFar: v.array(vWrong),
      goOnWith: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const repair = args.repair ?? false
    const startedAt = Date.now()
    const isLate = () => Date.now() - startedAt > STOP_AFTER_MS
    const wrong: Array<Infer<typeof vWrong>> = []
    let checked = 0

    /** Null when it couldn't be finished. */
    const checkLong = async (clientId: Id<'clients'>) => {
      const runId = crypto.randomUUID()
      let starts = 0
      while (starts <= MAX_STARTS && !isLate()) {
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
        if (!page) return null
        if (page.started) starts++
        if (page.count) return page.count
      }
      return null
    }

    const stop = (stopped: 'time' | 'changes', from: string | null) => ({
      done: false as const,
      message:
        'NOT FINISHED: not every client was checked. Run the command in goOnWith (with --prod if this was production), until the answer says done: true. Keep wrongSoFar: the next answer lists only what it finds from here on.',
      stopped,
      checkedSoFar: checked,
      wrongSoFar: wrong,
      goOnWith: `npx convex run credit:check '${JSON.stringify({
        ...(repair && { repair }),
        ...(from !== null && { cursor: from }),
      })}'`,
    })

    let cursor = args.cursor ?? null
    do {
      const from: string | null = cursor
      if (isLate()) return stop('time', from)
      const page: ClientsPage | null = await keepTrying(
        (attempt): Promise<ClientsPage> =>
          ctx.runMutation(internal.credit.checkClients, {
            repair,
            cursor: from,
            size: Math.max(1, Math.floor(CLIENTS_PER_PAGE / 2 ** attempt)),
          }),
      )
      if (!page) return stop('changes', from)
      checked += page.checked
      wrong.push(...page.wrong)
      for (const clientId of page.long) {
        const count = await checkLong(clientId)
        // Back to the start of this page, so that nobody is passed over.
        if (!count) return stop(isLate() ? 'time' : 'changes', from)
        checked++
        if (count.storedCents !== count.countedCents) {
          wrong.push({ clientId, ...count })
        }
      }
      cursor = page.cursor
    } while (cursor !== null)
    return { done: true as const, checked, wrong }
  },
})

/** One page of `check`: the clients with a short history are done here. */
export const checkClients = internalMutation({
  args: {
    repair: v.boolean(),
    cursor: v.union(v.string(), v.null()),
    size: v.number(),
  },
  returns: vClientsPage,
  handler: async (ctx, { repair, cursor, size }) => {
    const page = await ctx.db
      .query('clients')
      .paginate({ cursor, numItems: size })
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
