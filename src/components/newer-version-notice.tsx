import { ArrowsClockwiseIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Button } from '#/components/ui/button'
import { runChange } from '#/lib/change'
import type { ChangeResult } from '#/lib/change'
import { errorCode } from '#/lib/errors'
import { m } from '#/paraglide/messages.js'

/**
 * A record's form while the record changes elsewhere (D129). `run` is
 * `runChange` for its save: one the server refuses because of a newer version
 * turns `refused` on, so the notice shows even before the page has that
 * version.
 */
export function useNewerVersion() {
  const [refused, setRefused] = useState(false)
  const run = <T,>(save: () => Promise<T>): Promise<ChangeResult<T>> =>
    runChange(async () => {
      try {
        return await save()
      } catch (error) {
        if (errorCode(error) === 'record.changed') setRefused(true)
        throw error
      }
    })
  return { refused, run, settle: () => setRefused(false) }
}

/**
 * Says that the record changed while the form was open, and where. Nothing
 * typed is touched until the person takes the newer version.
 */
export function NewerVersionNotice({
  fields,
  help = m.newer_version_load_help(),
  onLoad,
}: {
  /** The labels of what changed, when known. */
  fields: string[]
  /** What taking the newer version replaces. */
  help?: string
  onLoad: () => void
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl bg-amber-100 px-3 py-3 text-sm text-pretty text-amber-900 dark:bg-amber-950 dark:text-amber-200"
    >
      <p>{m.newer_version()}</p>
      {fields.length > 0 && (
        <p className="font-medium">
          {m.newer_version_fields({ fields: fields.join(', ') })}
        </p>
      )}
      <p>{help}</p>
      <Button
        type="button"
        variant="outline"
        className="h-11 w-fit rounded-xl text-foreground"
        onClick={onLoad}
      >
        <ArrowsClockwiseIcon data-icon="inline-start" />
        {m.newer_version_load()}
      </Button>
    </div>
  )
}
