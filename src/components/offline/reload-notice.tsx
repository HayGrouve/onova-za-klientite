import {
  ArrowClockwiseIcon,
  SparkleIcon,
  WifiSlashIcon,
  XIcon,
} from '@phosphor-icons/react'
import { cn } from 'cn'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Button } from '#/components/ui/button'
import { Spinner } from '#/components/ui/spinner'
import {
  isVersionWaiting,
  setVersionWaiting,
  subscribeVersionWaiting,
  takeNewVersion,
} from '#/lib/new-version'
import { reloadOffer, subscribeReload } from '#/lib/reload-hold'
import { m } from '#/paraglide/messages.js'

const useOffer = () =>
  useSyncExternalStore(subscribeReload, reloadOffer, () => undefined)

/** The notice below says the connection hangs, so the offline banner needn't. */
export function useReloadOffered() {
  return useOffer() === 'connection'
}

// The notices that have a place of their own on the screen now.
let placed = 0
const placedListeners = new Set<() => void>()
function place(change: 1 | -1) {
  placed += change
  placedListeners.forEach((listener) => listener())
}
function subscribePlaced(listener: () => void) {
  placedListeners.add(listener)
  return () => placedListeners.delete(listener)
}

/**
 * Asks the person to reload, or offers a new version. Shown by the shell and
 * the saved copy, in the page, and again inside a sheet, which covers the page.
 */
export function ReloadNotice({ className }: { className?: string }) {
  useLayoutEffect(() => {
    place(1)
    return () => place(-1)
  }, [])
  return <Notice className={className} />
}

/**
 * The same notice where nothing else shows it: the start page, the spinner and
 * the error screens. A version that can't start must still offer the one that
 * fixes it. These screens keep their content in the middle, so it lies over
 * their empty top and moves nothing.
 */
export function FallbackReloadNotice() {
  const elsewhere = useSyncExternalStore(
    subscribePlaced,
    () => placed > 0,
    () => true,
  )
  if (elsewhere) return null
  return (
    <Notice className="fixed inset-x-0 top-[calc(0.5rem+env(safe-area-inset-top))] z-50 mx-auto mb-0 w-[calc(100%-2rem)] max-w-md shadow-lg" />
  )
}

/**
 * The connection hangs, or a new version has taken over, while something is
 * unsaved: the person decides when to reload.
 */
function Notice({ className }: { className?: string }) {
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
  const waiting = useSyncExternalStore(
    subscribeVersionWaiting,
    isVersionWaiting,
    () => false,
  )
  const [taking, setTaking] = useState(false)
  if (!waiting) return null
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
        disabled={taking}
        onClick={() => {
          setTaking(true)
          void takeNewVersion().finally(() => setTaking(false))
        }}
      >
        {taking && <Spinner data-icon="inline-start" />}
        {m.update_reload()}
      </Button>
      <Button
        type="button"
        variant="ghost"
        aria-label={m.close()}
        className="size-11 rounded-xl"
        onClick={() => setVersionWaiting(false)}
      >
        <XIcon />
      </Button>
    </div>
  )
}
