// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useOlder } from './use-older'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Row = { _id: string; _creationTime: number; paid: boolean }

// What the server has, newest first, and how many of them are loaded.
const server = vi.hoisted(() => ({
  rows: [] as unknown[],
  loaded: 0,
  pages: 0,
  rerender: () => {},
}))

vi.mock('convex/react', () => ({
  usePaginatedQuery: (
    _query: unknown,
    args: unknown,
    { initialNumItems }: { initialNumItems: number },
  ) => {
    if (args === 'skip') {
      return { results: [], status: 'LoadingFirstPage', loadMore: () => {} }
    }
    if (server.loaded === 0) server.loaded = initialNumItems
    return {
      results: server.rows.slice(0, server.loaded),
      status: server.loaded >= server.rows.length ? 'Exhausted' : 'CanLoadMore',
      loadMore: (count: number) => {
        server.loaded += count
        server.pages++
        server.rerender()
      },
    }
  },
}))

let older: ReturnType<typeof useOlder<Row>>
let root: Root
let opened: Row[]

function Harness() {
  older = useOlder<Row>({} as never, {}, opened)
  return null
}
const render = () => act(() => root.render(<Harness />))

const paid = (rows: Row[]) => rows.filter((row) => row.paid).length
const press = async (count?: (rows: Row[]) => number) => {
  await act(async () => {
    older.more(count)
    await Promise.resolve()
  })
}

beforeEach(() => {
  server.loaded = 0
  server.pages = 0
  server.rerender = () => root.render(<Harness />)
  root = createRoot(document.createElement('div'))
})
afterEach(() => act(() => root.unmount()))

/** `rows` from the newest to the oldest; the page opens with 200 and what owes. */
function open(rows: boolean[]) {
  server.rows = rows.map((isPaid, n) => ({
    _id: `${n}`,
    _creationTime: rows.length - n,
    paid: isPaid,
  }))
  opened = (server.rows as Row[]).filter((row, n) => n < 200 || !row.paid)
  return render()
}

describe('useOlder', () => {
  it('asks for nothing until it is pressed', async () => {
    await open(Array.from({ length: 300 }, () => true))
    expect(older.rows).toHaveLength(200)
    expect(older.loading).toBe(false)
    expect(server.loaded).toBe(0)
  })

  it('shows something new at each press, also past many that were there', async () => {
    // 200 recent, then 410 that owe and so were there, then 300 paid ones.
    await open([
      ...Array.from({ length: 200 }, () => true),
      ...Array.from({ length: 410 }, () => false),
      ...Array.from({ length: 300 }, () => true),
    ])
    expect(older.rows).toHaveLength(610)
    await press()
    expect(older.rows.length).toBeGreaterThan(610)
    expect(older.loading).toBe(false)
    const after = older.rows.length
    await press()
    expect(older.rows.length).toBeGreaterThan(after)
    expect(older.rows).toHaveLength(910)
    expect(older.done).toBe(true)
  })

  it('keeps one order, newest first, with no row twice', async () => {
    await open(Array.from({ length: 700 }, (_, n) => n % 3 !== 0))
    await press()
    const times = older.rows.map((row) => row._creationTime)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    expect(new Set(older.rows.map((row) => row._id)).size).toBe(times.length)
  })

  it('goes on until there is more of what was asked for', async () => {
    // The only paid one is the oldest of a thousand.
    await open(Array.from({ length: 1000 }, (_, n) => n === 999))
    opened = opened.slice(0, 200)
    await render()
    expect(paid(older.rows)).toBe(0)
    await press(paid)
    expect(paid(older.rows)).toBe(1)
    expect(older.loading).toBe(false)
  })

  it('stops at the end when there is none', async () => {
    await open(Array.from({ length: 450 }, () => false))
    await press(paid)
    expect(older.done).toBe(true)
    expect(older.loading).toBe(false)
    expect(paid(older.rows)).toBe(0)
  })
})
