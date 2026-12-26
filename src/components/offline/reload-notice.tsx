import {
  ArrowClockwiseIcon,
  SparkleIcon,
  WifiSlashIcon,
  XIcon,
} from '@phosphor-icons/react'
import { cn } from 'cn'
import { useSyncExternalStore } from 'react'
import { Button } from '#/components/ui/button'
import {
  activateVersion,
  setWaitingVersion,
  subscribeWaitingVersion,
  waitingVersion,
} from '#/lib/new-version'
import { reloadOffer, subscribeReload } from '#/lib/reload-hold'
import { m } from '#/paraglide/messages.js'

const useOffer = () =>
  useSyncExternalStore(subscribeReload, reloadOffer, () => undefined)

/** The notice below says the connection hangs, so the offline banner needn't. */
export function useReloadOffered() {
  return useOffer() === 'connection'
}

/**
 * The connection hangs, or a new version has taken over, while something is
 * unsaved: the person decides when to reload. Shown by the shell, and again
 * inside a sheet, which covers the page.
 */
export function ReloadNotice({ className }: { className?: string }) {
  const offer = useOffer()
  if (!offer) return <NewVersionNotice className={className} />
  const IconComponent =
    offer === 'connection' ? WifiSlashIcon : ArrowClockwiseIcon
  return (
    <div
      role="status"
      className={cn(
        'mx-4 mb-2 flex flex-col gap-2 rounded-xl bg-amber-100 px-3 py-2.5 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200',
        className,
      )}
    >
      <span className="flex items-start gap-2">
        <IconComponent className="mt-px size-5 shrink-0" />
        {offer === 'connection' ? m.offline_stuck() : m.update_held()}
      </span>
      <Button
        type="button"
        variant="outline"
        className="h-11 w-fit rounded-xl text-foreground"
        onClick={() => window.location.reload()}
      >
        <ArrowClockwiseIcon data-icon="inline-start" />
        {m.offline_reload()}
      </Button>
    </div>
  )
}

/**
 * A new version waits. It stays until it is taken or put away, so it stands in
 * the page and not in a toast, which would hold the bottom nav's place all
 * that time (D142). A sheet is no place to stop for it.
 */
function NewVersionNotice({ className }: { className?: string }) {
  const worker = useSyncExternalStore(
    subscribeWaitingVersion,
    waitingVersion,
    () => null,
  )
  if (!worker) return null
  return (
    <div
      role="status"
      className={cn(
        'mx-4 mb-2 flex items-center gap-2 rounded-xl bg-accent py-1 pr-1 pl-3 text-sm in-[[role$=dialog]]:hidden',
        className,
      )}
    >
      <SparkleIcon className="size-5 shrink-0 text-primary" />
      <span className="min-w-0 flex-1">{m.update_available()}</span>
      <Button
        type="button"
        className="h-11 rounded-xl"
        onClick={() => activateVersion(worker)}
      >
        {m.update_reload()}
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={m.close()}
        className="size-11 rounded-xl"
        onClick={() => setWaitingVersion(null)}
      >
        <XIcon />
      </Button>
    </div>
  )
}
