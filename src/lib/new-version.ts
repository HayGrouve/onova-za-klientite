/**
 * A new version of the app (ADR 0010). Its worker installs next to the running
 * one and waits until the person takes it: from the notice (`ReloadNotice`),
 * or by trying again on a page the old version can no longer load.
 */
let waiting: ServiceWorker | null = null
const listeners = new Set<() => void>()

/** The version the notice offers, or null: none is there, or it was put away. */
export function waitingVersion(): ServiceWorker | null {
  return waiting
}

export function setWaitingVersion(worker: ServiceWorker | null) {
  waiting = worker
  listeners.forEach((listener) => listener())
}

export function subscribeWaitingVersion(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Lets a waiting version take over. Every open tab hears `controllerchange`. */
export function activateVersion(worker: ServiceWorker) {
  worker.postMessage({ type: 'SKIP_WAITING' })
}

/** How long "try again" waits for a new version before it reloads without one. */
export const NEW_VERSION_LIMIT_MS = 10_000

/** Resolves once the worker is past the given states. */
function past(worker: ServiceWorker, states: ServiceWorkerState[]) {
  return new Promise<void>((resolve) => {
    const check = () => {
      if (!states.includes(worker.state)) resolve()
    }
    worker.addEventListener('statechange', check)
    check()
  })
}

async function takeNewest() {
  if (!('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) return
  if (!registration.waiting) {
    if (!registration.installing) await registration.update()
    if (registration.installing) {
      await past(registration.installing, ['installing'])
    }
  }
  const worker = registration.waiting
  if (!worker) return
  activateVersion(worker)
  await past(worker, ['installed', 'activating'])
}

/**
 * Reloads into the newest version there is. A plain reload isn't enough: the
 * old worker would answer it with the old shell. Without a new version, or
 * when it takes too long, it is a plain reload, once.
 */
export async function reloadToNewest() {
  await Promise.race([
    takeNewest().catch(() => {
      // No signal, or the worker's file didn't come: the reload is all we have.
    }),
    new Promise((resolve) => setTimeout(resolve, NEW_VERSION_LIMIT_MS)),
  ])
  window.location.reload()
}
