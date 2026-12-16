import type { UsePaginatedQueryReturnType } from 'convex/react'
import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'
import { m } from '#/paraglide/messages.js'

const PER_PRESS = 200

/**
 * The button under a list that opened with its newest rows: the first press
 * asks for the pages (`onStart`), the next ones for more of them.
 */
export function OlderButton({
  pages,
  onStart,
}: {
  pages: Pick<UsePaginatedQueryReturnType<never>, 'status' | 'loadMore'> | null
  onStart: () => void
}) {
  if (pages?.status === 'Exhausted') return null
  const loading =
    pages?.status === 'LoadingFirstPage' || pages?.status === 'LoadingMore'
  return (
    <Button
      variant="ghost"
      className="h-11 rounded-none border-0 border-t border-border/70 text-primary"
      disabled={loading}
      onClick={() => (pages ? pages.loadMore(PER_PRESS) : onStart())}
    >
      {loading && <Spinner data-icon="inline-start" />}
      {m.list_show_older()}
    </Button>
  )
}
