/**
 * The heading and line the build writes into `/` (`scripts/start-page.mjs`,
 * D135), so the page says something before the app runs. It covers the page
 * while the app finds out who is there, then goes. No other address has it.
 */
export function removeStartText() {
  document.getElementById('start-text')?.remove()
}
