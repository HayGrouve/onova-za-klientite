import { createContext, useContext, useEffect } from 'react'
import { holdReload } from '#/lib/reload-hold'

/**
 * Where a form reports that it holds something unsaved, until the returned
 * function is called. `FormSheet` provides it; on a page there is nobody to tell.
 */
export const UnsavedContext = createContext<() => () => void>(() => () => {})

/**
 * Tells the app that this form holds something unsaved, so it doesn't reload
 * itself when the connection hangs (ADR 0010), and the sheet the form is in,
 * so it asks before it closes. Every form reports here: one behind a guard
 * (`use-discard-guard`) does it through the guard.
 */
export function useUnsaved(unsaved: boolean) {
  const report = useContext(UnsavedContext)
  useEffect(() => {
    if (!unsaved) return
    const release = holdReload()
    const settle = report()
    return () => {
      release()
      settle()
    }
  }, [unsaved, report])
}
