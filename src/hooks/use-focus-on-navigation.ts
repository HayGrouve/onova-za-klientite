import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { inOpenLayer } from '#/lib/shortcuts'

/**
 * Moves focus to the page's `<main>` once another page has opened, so a screen
 * reader says where it is and Tab goes on from there. Without it focus falls
 * to `<body>` with the row or button that was tapped. It stays where it is
 * when the page took it (a search box), when the link that was used is still
 * on the page (the settings menu on a wide screen), on the first load, and
 * when only the search changed (a filter).
 */
export function useFocusOnNavigation() {
  const router = useRouter()
  useEffect(
    () =>
      router.subscribe('onRendered', ({ fromLocation, pathChanged }) => {
        if (!fromLocation || !pathChanged) return
        const main = document.querySelector('main')
        const focused = document.activeElement
        if (main?.contains(focused) || inOpenLayer(focused)) return
        // The router has put the scroll where it belongs.
        main?.focus({ preventScroll: true })
      }),
    [router],
  )
}
