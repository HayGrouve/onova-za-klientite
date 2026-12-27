import { useEffect, useRef, useSyncExternalStore } from 'react'
import { isReloadHeld, offerReload, subscribeReload } from '#/lib/reload-hold'
import type { ReloadReason } from '#/lib/reload-hold'

/**
 * Reloads the page as soon as it is wanted, unless something is unsaved: then
 * the reload is offered as a button, and runs by itself once nothing is.
 */
export function useHeldReload(wanted: boolean, reason: ReloadReason) {
  const held = useSyncExternalStore(subscribeReload, isReloadHeld, () => false)
  const waited = useRef(false)
  useEffect(() => {
    if (!wanted) return
    if (held) {
      waited.current = true
      return offerReload(reason)
    }
    if (!waited.current) {
      window.location.reload()
      return
    }
    // A form that goes because its page is left lets go before the router has
    // written the new address, and the reload must open that one. The router
    // writes it within microtasks, so the next task is late enough.
    const id = window.setTimeout(() => window.location.reload())
    return () => window.clearTimeout(id)
  }, [wanted, held, reason])
}
