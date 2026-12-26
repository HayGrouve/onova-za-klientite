/**
 * The app reloads itself when the connection hangs, and when a new version
 * takes over (ADR 0010). Anything typed and not saved would go with it, so a
 * form with unsaved changes, and a change on its way to the server, hold the
 * reload. While one does, the person is offered the reload as a button instead
 * (`ReloadNotice`).
 */
export type ReloadReason = 'connection' | 'version'

const holds = new Set<symbol>()
const listeners = new Set<() => void>()
const offers: Record<ReloadReason, number> = { connection: 0, version: 0 }

const changed = () => listeners.forEach((listener) => listener())

/** Holds the reload until the returned function is called. Calling it again does nothing. */
export function holdReload(): () => void {
  const hold = Symbol('hold')
  holds.add(hold)
  changed()
  return () => {
    if (holds.delete(hold)) changed()
  }
}

export function isReloadHeld(): boolean {
  return holds.size > 0
}

/** The app has a reason to reload and the reload is held: asks the person, until the returned function is called. */
export function offerReload(reason: ReloadReason): () => void {
  offers[reason] += 1
  changed()
  return () => {
    offers[reason] -= 1
    changed()
  }
}

/** Why the reload is offered, if it is. The connection first: the notice then stands in for the offline banner. */
export function reloadOffer(): ReloadReason | undefined {
  if (offers.connection > 0) return 'connection'
  return offers.version > 0 ? 'version' : undefined
}

export function subscribeReload(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
