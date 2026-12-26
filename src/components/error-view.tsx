import { ArrowClockwiseIcon } from '@phosphor-icons/react'
import { useRouter } from '@tanstack/react-router'
import { CenteredMessage } from '#/components/centered-message'
import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'
import { useReloadToNewest } from '#/hooks/use-reload-to-newest'
import { errorCode, errorMessage } from '#/lib/errors'
import { isMissingChunk } from '#/lib/missing-chunk'
import { m } from '#/paraglide/messages.js'

/** What went wrong, when there is more to say than the title does. */
function explanation(error: unknown) {
  if (isMissingChunk(error)) return m.error_page_load()
  return errorCode(error) ? errorMessage(error) : null
}

/**
 * Something went wrong: what, in plain words, and a way to try again. Inside
 * the shell that opens the page anew, with fresh data; `root` stands in for
 * the whole app, so there it reloads, into the version that may have the fix.
 * A page whose script is gone after a deploy needs the new version either way.
 */
export function ErrorView({
  error,
  root = false,
}: {
  error: unknown
  root?: boolean
}) {
  const router = useRouter()
  const { loading, reloadToNewest } = useReloadToNewest()
  const body = explanation(error)

  const retry = () => {
    if (root || isMissingChunk(error)) reloadToNewest()
    // New matches clear the error, and the page asks for its data again.
    else void router.invalidate()
  }

  return (
    <CenteredMessage className={root ? undefined : 'min-h-[70dvh]'}>
      <div role="alert" className="flex flex-col gap-4">
        <h1 className="text-lg font-semibold">{m.error_title()}</h1>
        {body && <p className="text-muted-foreground">{body}</p>}
      </div>
      <Button
        size="lg"
        className="h-12 rounded-xl px-5"
        disabled={loading}
        onClick={retry}
      >
        {loading ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <ArrowClockwiseIcon />
        )}
        {m.error_retry()}
      </Button>
    </CenteredMessage>
  )
}
