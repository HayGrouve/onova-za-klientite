import { ArrowClockwiseIcon } from '@phosphor-icons/react'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { CenteredMessage } from '#/components/centered-message'
import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'
import { errorCode, errorMessage } from '#/lib/errors'
import { isMissingChunk } from '#/lib/missing-chunk'
import { reloadToNewest } from '#/lib/new-version'
import { m } from '#/paraglide/messages.js'

/** What went wrong, when there is more to say than the title does. */
function explanation(error: unknown) {
  if (isMissingChunk(error)) return m.error_page_load()
  return errorCode(error) ? errorMessage(error) : null
}

/**
 * Something went wrong: what, in plain words, and a way to try again. Inside
 * the shell that opens the page anew, with fresh data; `root` stands in for
 * the whole app, so there it reloads. A page whose script is gone after a
 * deploy needs the new version either way.
 */
export function ErrorView({
  error,
  root = false,
}: {
  error: unknown
  root?: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const body = explanation(error)

  const retry = () => {
    if (isMissingChunk(error)) {
      setLoading(true)
      void reloadToNewest()
    } else if (root) {
      window.location.reload()
    } else {
      // New matches clear the error, and the page asks for its data again.
      void router.invalidate()
    }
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
