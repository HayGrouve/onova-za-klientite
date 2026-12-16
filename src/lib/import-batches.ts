import { ConvexError } from 'convex/values'
import { errorCode } from '#/lib/errors'

const TRIES = 7
const FIRST_PAUSE_MS = 250
const LONGEST_WAIT_MS = 60_000

const FIRST_BATCH = 20
const SMALLEST_BATCH = 10
/** A batch this many times slower than the quickest one ran into others. */
const SLOW = 3
/** And never for less than this, which may be the network. */
const SLOW_MS = 700

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Sends the rows in order, at most `size` at a time.
 *
 * Others may be adding clients at the same moment. They all write one count
 * (D139), so Convex runs the longest of them, a batch, again and again, and
 * after a few runs gives up on it: the call fails, or the Convex client drops
 * the connection, opens a new one and asks again, the same batch each time. A
 * smaller batch is quicker and gets through. So the batches start small, grow
 * while they are quick, and shrink when one fails or takes much longer than the
 * quickest did.
 *
 * No row goes in twice. One batch is one mutation, so one that answers with an
 * error has added nothing, and the next one starts where the last that worked
 * ended. A call whose answer is lost with the connection doesn't end in an
 * error: the Convex client asks again itself, and it runs once.
 */
export async function inBatches<T>({
  rows,
  size,
  send,
  pause = wait,
  now = () => performance.now(),
}: {
  rows: T[]
  size: number
  /** Also given how many rows are in once this batch is. */
  send: (batch: T[], done: number) => Promise<void>
  pause?: (ms: number) => Promise<unknown>
  now?: () => number
}) {
  let sent = 0
  let failed = 0
  let most = Math.min(size, FIRST_BATCH)
  let quickest = Infinity
  // Doubles until the first trouble, then goes up step by step.
  let isQuiet = true
  const half = () => Math.max(SMALLEST_BATCH, Math.floor(most / 2))
  while (sent < rows.length) {
    const batch = rows.slice(sent, sent + most)
    const startedAt = now()
    try {
      await send(batch, sent + batch.length)
    } catch (error) {
      // Too many batches in a minute: the server says when the next one may go.
      const later = retryAfter(error)
      if (later !== null) {
        await pause(later)
        continue
      }
      // Any other refusal of the app's own (D16) is an answer, not a failure.
      failed++
      if (error instanceof ConvexError || failed === TRIES) throw error
      isQuiet = false
      most = half()
      await pause(FIRST_PAUSE_MS * 2 ** (failed - 1))
      continue
    }
    sent += batch.length
    failed = 0
    const took = now() - startedAt
    quickest = Math.min(quickest, took)
    if (took > Math.max(SLOW_MS, quickest * SLOW)) {
      isQuiet = false
      most = half()
    } else {
      most = Math.min(size, isQuiet ? most * 2 : most + SMALLEST_BATCH)
    }
  }
}

function retryAfter(error: unknown): number | null {
  if (errorCode(error) !== 'rate.limited') return null
  const { retryAfterMs } = (error as ConvexError<{ retryAfterMs?: number }>)
    .data
  return retryAfterMs && retryAfterMs <= LONGEST_WAIT_MS ? retryAfterMs : null
}
