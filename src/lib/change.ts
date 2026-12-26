import { toastError } from '#/lib/toast-error'
import { errorMessage } from '#/lib/errors'
import { holdReload } from '#/lib/reload-hold'
import { m } from '#/paraglide/messages.js'

export type ChangeResult<T> = { done: true; value: T } | { done: false }

/** Without a connection, says so and answers true: for what would only hang. */
export function blockedOffline(): boolean {
  if (navigator.onLine) return false
  toastError(m.offline_edit_blocked())
  return true
}

/**
 * Runs one change to the data: a mutation, or a few in a row. View offline,
 * edit online (ADR 0010): without a connection nothing runs and the person is
 * told so. A failure shows its message. Every change the app makes goes
 * through here, so these two rules hold everywhere. While it runs, the app
 * doesn't reload itself (`reload-hold`).
 */
export async function runChange<T>(
  action: () => Promise<T>,
): Promise<ChangeResult<T>> {
  if (blockedOffline()) return { done: false }
  const release = holdReload()
  try {
    return { done: true, value: await action() }
  } catch (error) {
    toastError(errorMessage(error))
    return { done: false }
  } finally {
    release()
  }
}
