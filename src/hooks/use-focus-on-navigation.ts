import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { inOpenLayer } from '#/lib/shortcuts'

/** How long a page may take to show its heading before focus goes to it without one. */
export const HEADING_WAIT_MS = 2000

/** Calls `ready` once `#page-title` is on the page, or at the latest after the wait. */
function whenTitled(ready: () => void): () => void {
  const titled = () => document.getElementById('page-title') !== null
  if (titled()) {
    ready()
    return () => {}
  }
  const stop = () => {
    observer.disconnect()
    window.clearTimeout(timer)
  }
  const done = () => {
    stop()
    ready()
  }
  const observer = new MutationObserver(() => titled() && done())
  observer.observe(document.body, { childList: true, subtree: true })
  const timer = window.setTimeout(done, HEADING_WAIT_MS)
  return stop
}

/** Whether something in the page, or a dialog or menu over it, has the focus already. */
function isTaken(focused: Element | null) {
  const main = document.querySelector('main')
  return (focused !== main && main?.contains(focused)) || inOpenLayer(focused)
}

/**
 * Moves focus to the page's `<main>` once another page has opened, so a screen
 * reader says where it is and Tab goes on from there. Without it focus falls
 * to `<body>` with the row or button that was tapped. The page's heading names
 * `<main>`, so a page that is still loading gets the focus when its heading
 * comes. Focus stays where it is when the page or the person took it (a search
 * box), when the link that was used is still on the page (the settings menu on
 * a wide screen), on the first load, and when only the search changed (a
 * filter).
 */
export function useFocusOnNavigation() {
  const router = useRouter()
  useEffect(() => {
    let stop = () => {}
    const unsubscribe = router.subscribe(
      'onRendered',
      ({ fromLocation, pathChanged }) => {
        if (!fromLocation || !pathChanged) return
        stop()
        const before = document.activeElement
        if (isTaken(before)) return
        stop = whenTitled(() => {
          const now = document.activeElement
          const moved = now !== before && now !== document.body
          if (moved || isTaken(now)) return
          const main = document.querySelector('main')
          // Still there from the page before (Back after a row): focusing it
          // again would be no event, and nothing would be announced.
          if (now === main) main?.blur()
          // The router has put the scroll where it belongs.
          main?.focus({ preventScroll: true })
        })
      },
    )
    return () => {
      stop()
      unsubscribe()
    }
  }, [router])
}
