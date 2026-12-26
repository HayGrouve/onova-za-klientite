// What each browser says when a page's own script can't be loaded: Chrome,
// Firefox, Safari, and Safari when the server answers with the HTML shell.
// The last one is Vite's, for a page's stylesheet.
const MESSAGES = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /is not a valid javascript mime type/i,
  /unable to preload css/i,
]

// Vite reports the same errors itself, whatever the browser calls them.
const reported = new WeakSet<Error>()
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    reported.add(event.payload)
  })
}

/**
 * A part of the app that didn't load. After a deploy the old version's files
 * are gone, so a page not opened before can't load until the new version runs.
 */
export function isMissingChunk(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return (
    reported.has(error) || MESSAGES.some((text) => text.test(error.message))
  )
}
