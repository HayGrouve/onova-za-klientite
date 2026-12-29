import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { Spinner } from '#/components/ui/spinner'
import { useViewer } from '#/hooks/use-viewer'
import { m } from '#/paraglide/messages.js'

/**
 * While the jobs of a regrouped or deleted stage are on their way (D156), some
 * are counted where they were and some where they go. The screens that count
 * them say so instead of showing it as the final state.
 */
export function StagesMovingNote() {
  const { business } = useViewer()
  const names = useQuery(api.stages.moving, { businessId: business._id })
  if (!names?.length) return null
  return (
    <p
      role="status"
      className="mx-4 mb-3 flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner data-icon="inline-start" className="shrink-0" />
      {m.stages_moving_note({ stages: names.join('“, „') })}
    </p>
  )
}
