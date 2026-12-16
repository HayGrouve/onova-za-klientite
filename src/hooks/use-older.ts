import { usePaginatedQuery } from 'convex/react'
import type { PaginatedQueryArgs, PaginatedQueryReference } from 'convex/react'
import { useEffect, useMemo, useState } from 'react'

// More than a list opens with: the first older page starts at the newest row.
const FIRST_PAGE = 400
const NEXT_PAGE = 200

type Row = { _id: string; _creationTime: number }

/** A paginated query that gives rows of this shape. */
type Pages<T extends Row> = PaginatedQueryReference & {
  _returnType: { page: T[] }
}

/**
 * A list that opened with its newest rows, and maybe some older ones (a client's
 * jobs that owe), and its older rows once `more` asks for them. One `more`
 * loads as many pages as it takes for something new to show: for the list
 * itself a longer one, or with `count` a higher count, so a form that uses only
 * some of the rows can ask for more of those.
 */
export function useOlder<T extends Row>(
  query: NoInfer<Pages<T>>,
  args: PaginatedQueryArgs<PaginatedQueryReference>,
  opened: T[],
) {
  const [asked, setAsked] = useState<{
    count: (rows: T[]) => number
    from: number
  } | null>(null)
  const { results, status, loadMore } = usePaginatedQuery(
    query as PaginatedQueryReference,
    asked ? args : 'skip',
    { initialNumItems: FIRST_PAGE },
  )
  const rows = useMemo(() => {
    const loaded = results as T[]
    if (loaded.length === 0) return opened
    // What the page opened with stays current, so it wins over a loaded page.
    const shown = new Set(opened.map((row) => row._id))
    return [...opened, ...loaded.filter((row) => !shown.has(row._id))].sort(
      (a, b) => b._creationTime - a._creationTime,
    )
  }, [opened, results])

  const done = asked !== null && status === 'Exhausted'
  const loading = asked !== null && !done && asked.count(rows) <= asked.from
  useEffect(() => {
    if (loading && status === 'CanLoadMore') loadMore(NEXT_PAGE)
    // `results` too: a page can come in with the status as it was.
  }, [loading, status, loadMore, results])

  return {
    rows,
    loading,
    /** Everything is loaded. */
    done,
    more: (count: (rows: T[]) => number = (all) => all.length) =>
      setAsked({ count, from: count(rows) }),
  }
}
