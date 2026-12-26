// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SettingsPreview } from './settings-preview'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let resized: () => void
let root: Root
let host: HTMLElement
/** What the page's CSS and content would give the strip. */
let overflowY = 'auto'
let contentHeight = 400

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    () => ({ overflowY }) as CSSStyleDeclaration,
  )
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(
    () => contentHeight,
  )
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(200)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('is a stop for the keyboard only while its strip scrolls', () => {
  overflowY = 'auto'
  contentHeight = 400
  act(() => root.render(<SettingsPreview>text</SettingsPreview>))
  const strip = host.querySelector<HTMLElement>('[data-preview-body]')
  expect(strip?.tabIndex).toBe(0)
  expect(strip?.getAttribute('role')).toBe('group')
  expect(strip?.getAttribute('aria-label')).toBeTruthy()

  // The content got shorter and fits.
  contentHeight = 200
  act(() => resized())
  expect(strip?.hasAttribute('tabindex')).toBe(false)
  expect(strip?.hasAttribute('role')).toBe(false)

  // Beside the controls on a wide screen it never scrolls inside.
  contentHeight = 400
  overflowY = 'visible'
  act(() => resized())
  expect(strip?.hasAttribute('tabindex')).toBe(false)
})
