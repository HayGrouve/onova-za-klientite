/**
 * When the connection hangs the app reloads itself (ADR 0010). Anything typed
 * and not saved would go with it, so a form with unsaved changes, and a change
 * on its way to the server, hold the reload. While one does, the person is
 * offered the reload as a button instead (`ReloadNotice`).
 */
const holds = new Set<symbol>()
const listeners = new Set<() => void>()
let offers = 0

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

/** The connection hangs and the reload is held: asks the person, until the returned function is called. */
export function offerReload(): () => void {
  offers += 1
  changed()
  return () => {
    offers -= 1
    changed()
  }
}

export function isReloadOffered(): boolean {
  return offers > 0
}

export function subscribeReload(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
