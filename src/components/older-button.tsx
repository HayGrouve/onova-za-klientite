import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'
import { m } from '#/paraglide/messages.js'

/** The button under a list that opened with its newest rows (`useOlder`). */
export function OlderButton({
  older,
  onPress,
}: {
  older: { loading: boolean; done: boolean }
  onPress: () => void
}) {
  if (older.done) return null
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-11 rounded-none border-0 border-t border-border/70 text-primary"
      disabled={older.loading}
      onClick={onPress}
    >
      {older.loading && <Spinner data-icon="inline-start" />}
      {m.list_show_older()}
    </Button>
  )
}
