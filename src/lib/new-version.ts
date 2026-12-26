/**
 * A new version of the app (ADR 0010). Its worker installs next to the running
 * one and waits until the person takes it: from the notice (`ReloadNotice`),
 * or by trying again on a page the old version can no longer load.
 */
let waiting = false
const listeners = new Set<() => void>()

/** Whether the notice offers one: false when none is there, or it was put away. */
export function isVersionWaiting(): boolean {
  return waiting
}

export function setVersionWaiting(next: boolean) {
  waiting = next
  listeners.forEach((listener) => listener())
}

export function subscribeVersionWaiting(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** How long taking a new version may last before the person gets an answer. */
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
  worker.postMessage({ type: 'SKIP_WAITING' })
  await past(worker, ['installed', 'activating'])
}

/**
 * Lets the newest version take over: the one that waits now, or the one being
 * installed, or one the server has. Every open tab hears `controllerchange`
 * and reloads itself (`ServiceWorkerRegister`).
 */
export async function takeNewVersion() {
  await Promise.race([
    takeNewest().catch(() => {
      // No signal, or the worker's file didn't come: this version goes on.
    }),
    new Promise((resolve) => setTimeout(resolve, NEW_VERSION_LIMIT_MS)),
  ])
}

/**
 * Reloads into the newest version there is. A plain reload isn't enough: the
 * old worker would answer it with the old shell. Without a new version, or
 * when it takes too long, it is a plain reload, once.
 */
export async function reloadToNewest() {
  await takeNewVersion()
  window.location.reload()
}
