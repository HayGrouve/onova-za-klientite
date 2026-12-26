import { useEffect, useState } from 'react'
import { useHeldReload } from '#/hooks/use-held-reload'
import { setWaitingVersion } from '#/lib/new-version'

/**
 * Registers `/sw.js` in production builds. A new version waits until the
 * person takes it from the notice in the shell (`ReloadNotice`) instead of
 * taking over silently (ADR 0010). Once it has, in this tab or another, the
 * page reloads, or offers to while something is unsaved.
 */
export function ServiceWorkerRegister() {
  const [replaced, setReplaced] = useState(false)
  useHeldReload(replaced, 'version')

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
    const { serviceWorker } = navigator

    // On a first visit the worker takes over a page that already runs its
    // version, so only a change from one worker to another needs a reload.
    let controlled = serviceWorker.controller !== null
    const onControllerChange = () => {
      if (controlled) {
        setWaitingVersion(null)
        setReplaced(true)
      }
      controlled = true
    }
    serviceWorker.addEventListener('controllerchange', onControllerChange)

    serviceWorker
      .register('/sw.js')
      .then((registration) => {
        if (registration.waiting && serviceWorker.controller) {
          setWaitingVersion(registration.waiting)
        }
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing
          worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed' && serviceWorker.controller) {
              setWaitingVersion(worker)
            }
          })
        })
      })
      .catch(() => {
        // Best effort: the app works online without a service worker.
      })
    return () =>
      serviceWorker.removeEventListener('controllerchange', onControllerChange)
  }, [])

  return null
}
