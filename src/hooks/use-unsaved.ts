import { useEffect } from 'react'
import { holdReload } from '#/lib/reload-hold'

/**
 * Tells the app that this form holds something unsaved, so it doesn't reload
 * itself when the connection hangs (ADR 0010). Every form reports here: one
 * behind a guard (`use-discard-guard`) does it through the guard.
 */
export function useUnsaved(unsaved: boolean) {
  useEffect(() => (unsaved ? holdReload() : undefined), [unsaved])
}
