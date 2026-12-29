import { useQuery } from 'convex/react'
import { useId } from 'react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { Field, FieldDescription, FieldTitle } from '#/components/ui/field'
import { ToggleGroup, ToggleGroupItem } from '#/components/ui/toggle-group'
import { useViewer } from '#/hooks/use-viewer'
import { m } from '#/paraglide/messages.js'

/**
 * Asked with the cancel question when the job is in a series that goes on
 * (D152): only this one, unless the person says otherwise, or the series too.
 * Shows nothing for any other job.
 */
export function CancelSeriesField({
  jobId,
  value,
  onChange,
}: {
  jobId: Id<'jobs'>
  /** Whether the series ends too. */
  value: boolean
  onChange: (endSeries: boolean) => void
}) {
  const id = useId()
  const { business } = useViewer()
  const repeats = useQuery(api.jobs.repeats, {
    businessId: business._id,
    jobId,
  })
  if (!repeats) return null
  return (
    <Field className="gap-2">
      <FieldTitle id={id}>{m.cancel_series()}</FieldTitle>
      <ToggleGroup
        aria-labelledby={id}
        value={[value ? 'all' : 'one']}
        onValueChange={(next: string[]) => {
          // One of the two always stays on.
          if (next.length > 0) onChange(next[0] === 'all')
        }}
        className="w-full"
      >
        {(['one', 'all'] as const).map((choice) => (
          <ToggleGroupItem
            key={choice}
            value={choice}
            className="h-11 flex-1 bg-card px-3 text-foreground/80 ring-1 ring-border ring-inset hover:bg-muted aria-pressed:bg-accent aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:hover:bg-accent"
          >
            {choice === 'one' ? m.cancel_series_one() : m.cancel_series_all()}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <FieldDescription aria-live="polite">
        {value ? m.cancel_series_all_help() : m.cancel_series_one_help()}
      </FieldDescription>
    </Field>
  )
}
