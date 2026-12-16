import { useViewer } from '#/hooks/use-viewer'
import { formatCount } from '#/i18n/amounts'
import { m } from '#/paraglide/messages.js'
import { ACCOUNT_LIMITS } from '../../shared/limits'

/**
 * Says that no more clients or jobs fit (D139), before someone fills in one
 * that can't be saved. With `left`, some still fit, but not all that is asked.
 */
export function LimitNotice({
  what,
  left = 0,
}: {
  what: 'clients' | 'jobs'
  left?: number
}) {
  const { words } = useViewer().business
  const noun = what === 'clients' ? words.client.plural : words.job.plural
  return (
    <div
      role="alert"
      className="flex flex-col gap-1 rounded-xl bg-amber-100 px-3 py-3 text-sm text-pretty text-amber-900 dark:bg-amber-950 dark:text-amber-200"
    >
      <p className="font-medium">
        {left > 0
          ? m.limit_left({ noun, count: formatCount(left) })
          : m.limit_reached({ noun })}
      </p>
      <p>{m.limit_help({ max: formatCount(ACCOUNT_LIMITS[what]) })}</p>
    </div>
  )
}
