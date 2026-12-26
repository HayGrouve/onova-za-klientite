// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isMissingChunk } from './missing-chunk'

describe('isMissingChunk', () => {
  it.each([
    [
      'Chrome',
      'Failed to fetch dynamically imported module: https://x.bg/assets/a.js',
    ],
    [
      'Firefox',
      'error loading dynamically imported module: https://x.bg/assets/a.js',
    ],
    ['Safari', 'Importing a module script failed.'],
    [
      'Safari, given the HTML shell',
      "'text/html' is not a valid JavaScript MIME type.",
    ],
    ["a page's stylesheet", 'Unable to preload CSS for /assets/a.css'],
  ])('knows the message of %s', (_browser, message) => {
    expect(isMissingChunk(new TypeError(message))).toBe(true)
  })

  it('takes the word of Vite for any other message', () => {
    const error = new Error('some new wording')
    expect(isMissingChunk(error)).toBe(false)
    window.dispatchEvent(
      Object.assign(new Event('vite:preloadError'), { payload: error }),
    )
    expect(isMissingChunk(error)).toBe(true)
  })

  it('leaves every other error alone', () => {
    expect(isMissingChunk(new Error('boom'))).toBe(false)
    expect(isMissingChunk(new TypeError('Failed to fetch'))).toBe(false)
    expect(isMissingChunk('Failed to fetch')).toBe(false)
    expect(isMissingChunk(undefined)).toBe(false)
  })
})
