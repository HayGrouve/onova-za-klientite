import { useEffect, useSyncExternalStore } from 'react'
import { isReloadHeld, offerReload, subscribeReload } from '#/lib/reload-hold'
import type { ReloadReason } from '#/lib/reload-hold'

/**
 * Reloads the page as soon as it is wanted, unless something is unsaved: then
 * the reload is offered as a button, and runs by itself once nothing is.
 */
export function useHeldReload(wanted: boolean, reason: ReloadReason) {
  const held = useSyncExternalStore(subscribeReload, isReloadHeld, () => false)
  useEffect(() => {
    if (!wanted) return
    if (held) return offerReload(reason)
    window.location.reload()
  }, [wanted, held, reason])
}
