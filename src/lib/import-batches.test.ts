import { ConvexError } from 'convex/values'
import { describe, expect, it } from 'vitest'
import { inBatches } from './import-batches'

const rows = Array.from({ length: 250 }, (_, n) => n)

/**
 * A server that keeps what it was sent, whole batches only, and fails as told:
 * a batch that fails leaves nothing, as a Convex transaction does.
 */
function server(
  fails: (call: number, batch: number[]) => Error | null,
  took: (call: number, batch: number[]) => number = () => 100,
) {
  const kept: number[] = []
  const sizes: number[] = []
  const pauses: number[] = []
  let clock = 0
  const run = inBatches({
    rows,
    size: 100,
    send: (batch) => {
      sizes.push(batch.length)
      clock += took(sizes.length, batch)
      const error = fails(sizes.length, batch)
      if (error) return Promise.reject(error)
      kept.push(...batch)
      return Promise.resolve()
    },
    pause: (ms) => {
      pauses.push(ms)
      return Promise.resolve()
    },
    now: () => clock,
  })
  return { run, kept, sizes, pauses }
}

describe('inBatches', () => {
  it('sends every row once, a batch at a time', async () => {
    const { run, kept, sizes, pauses } = server(() => null)
    await run
    expect(kept).toEqual(rows)
    expect(sizes).toEqual([20, 40, 80, 100, 10])
    expect(pauses).toEqual([])
  })

  it('sends a batch that failed again, smaller, and every row still once', async () => {
    const { run, kept, sizes, pauses } = server((call) =>
      call === 2 || call === 3 ? new Error('Server Error') : null,
    )
    await run
    expect(kept).toEqual(rows)
    expect(sizes).toEqual([20, 40, 20, 10, 20, 30, 40, 50, 60, 20])
    expect(pauses).toHaveLength(2)
    expect(pauses[1]).toBeGreaterThan(pauses[0])
  })

  it('sends fewer at a time after a batch that others held up', async () => {
    // Above 30 rows it runs into others, and the connection is opened again.
    const { run, kept, sizes } = server(
      () => null,
      (_, batch) => (batch.length > 30 ? 4000 : 100),
    )
    await run
    expect(kept).toEqual(rows)
    expect(sizes).toEqual([20, 40, 20, 30, 40, 20, 30, 40, 10])
  })

  it('a network that is slow for every batch changes nothing', async () => {
    const { run, sizes } = server(
      () => null,
      (call) => 2500 + (call % 3) * 400,
    )
    await run
    expect(sizes).toEqual([20, 40, 80, 100, 10])
  })

  it('every row once, whichever calls fail', async () => {
    for (let seed = 1; seed < 60; seed++) {
      let x = seed
      let inRow = 0
      const { run, kept } = server(() => {
        x = (x * 48271) % 2147483647
        const fail = x % 3 === 0 && inRow < 3
        inRow = fail ? inRow + 1 : 0
        return fail ? new Error('Server Error') : null
      })
      await run
      expect(kept).toEqual(rows)
    }
  })

  it('waits when the server asks for fewer batches a minute, and goes on', async () => {
    const { run, kept, sizes, pauses } = server((call) =>
      call === 2
        ? new ConvexError({ code: 'rate.limited', retryAfterMs: 1900 })
        : null,
    )
    await run
    expect(kept).toEqual(rows)
    expect(sizes).toEqual([20, 40, 40, 80, 100, 10])
    expect(pauses).toEqual([1900])
  })

  it('stops at once at what the app refuses on purpose', async () => {
    const refused = new ConvexError({ code: 'limit.clients' })
    const { run, kept, sizes } = server((call) => (call === 2 ? refused : null))
    await expect(run).rejects.toBe(refused)
    expect(kept).toHaveLength(20)
    expect(sizes).toHaveLength(2)
  })

  it('gives up when it never works, with what went in left in', async () => {
    const { run, kept, sizes } = server((call) =>
      call > 1 ? new Error('Server Error') : null,
    )
    await expect(run).rejects.toThrow('Server Error')
    expect(kept).toEqual(rows.slice(0, 20))
    expect(sizes.length).toBeLessThan(10)
  })
})
