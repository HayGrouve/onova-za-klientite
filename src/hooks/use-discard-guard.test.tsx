// @vitest-environment jsdom
import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import type { AnyRouter } from '@tanstack/react-router'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askThenLeave, usePageGuard, useSheetGuard } from './use-discard-guard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('#/components/discard-sheet', () => ({
  DiscardSheet: ({
    open,
    onKeep,
    onDiscard,
  }: {
    open: boolean
    onKeep: () => void
    onDiscard: () => void
  }) =>
    open && (
      <div role="dialog">
        <button data-keep onClick={onKeep} />
        <button data-discard onClick={onDiscard} />
      </div>
    ),
}))

let sheet: ReturnType<typeof useSheetGuard>
let other: ReturnType<typeof useSheetGuard>
let pageDirty = false
let page: ReturnType<typeof usePageGuard>

function Form() {
  sheet = useSheetGuard()
  other = useSheetGuard()
  page = usePageGuard(pageDirty)
  return (
    <>
      <input />
      {sheet.prompt}
      {other.prompt}
      {page.prompt}
    </>
  )
}

const rootRoute = createRootRoute({ component: Outlet })
const at = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component })
const routeTree = rootRoute.addChildren([
  at('/', () => <p>home</p>),
  at('/list', () => <p>list</p>),
  at('/form', Form),
  at('/search', () => <p>search</p>),
])

let root: Root
let router: AnyRouter

// A popstate, the blockers and the router's own load take a few tasks.
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5))
  })
const go = async (to: string) => {
  act(() => router.history.push(to))
  await settle()
}
const back = async () => {
  act(() => window.history.back())
  await settle()
}
const questions = () => document.querySelectorAll('[role=dialog]').length
const press = async (what: 'keep' | 'discard') => {
  act(() =>
    document.querySelector<HTMLButtonElement>(`[data-${what}]`)!.click(),
  )
  await settle()
}
const input = () => document.querySelector('input')!
const unloadAsks = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/** The page's own form with something unsaved. */
const openDirtyPage = async () => {
  await go('/list')
  pageDirty = true
  await go('/form')
}

beforeEach(async () => {
  vi.stubGlobal('scrollTo', () => {})
  pageDirty = false
  window.history.pushState(null, '', '/')
  router = createRouter({ routeTree, history: createBrowserHistory() })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
  await go('/list')
  await go('/form')
  input().value = 'typed'
})

afterEach(() => {
  act(() => root.unmount())
  router.history.destroy()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('useSheetGuard', () => {
  it('keeps the page and its text on Back, as often as it is pressed', async () => {
    act(() => sheet.setDirty(true))
    for (let i = 0; i < 2; i++) {
      await back()
      expect(questions()).toBe(1)
      await press('keep')
      expect(questions()).toBe(0)
      expect(window.location.pathname).toBe('/form')
      expect(input().value).toBe('typed')
    }
  })

  it('comes back to the page after a second Back while it asks', async () => {
    act(() => sheet.setDirty(true))
    await back()
    await back()
    expect(questions()).toBe(1)
    await press('keep')
    expect(window.location.pathname).toBe('/form')
    expect(input().value).toBe('typed')
    act(() => sheet.setDirty(false))
    await back()
    expect(window.location.pathname).toBe('/list')
  })

  it('goes where the person was going when they discard', async () => {
    act(() => sheet.setDirty(true))
    await back()
    await press('discard')
    expect(document.body.textContent).toContain('list')
    expect(window.location.pathname).toBe('/list')

    await go('/form')
    act(() => sheet.setDirty(true))
    await go('/search')
    expect(window.location.pathname).toBe('/form')
    expect(questions()).toBe(1)
    await press('discard')
    expect(document.body.textContent).toContain('search')
  })

  it('never asks for a clean sheet, or once the form is saved', async () => {
    await back()
    expect(window.location.pathname).toBe('/list')
    await go('/form')
    act(() => sheet.setDirty(true))
    act(() => sheet.setDirty(false))
    expect(unloadAsks()).toBe(false)
    await go('/search')
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('search')
  })

  it('lets a change of the search alone through: the sheet stays open', async () => {
    act(() => sheet.setDirty(true))
    await go('/form?month=2026-11')
    expect(questions()).toBe(0)
    expect(window.location.search).toContain('month')
    expect(input().value).toBe('typed')
  })

  it('asks before the tab closes', () => {
    expect(unloadAsks()).toBe(false)
    act(() => sheet.setDirty(true))
    expect(unloadAsks()).toBe(true)
  })

  it('still asks when the sheet itself is closed', async () => {
    const closed = vi.fn()
    act(() => sheet.setDirty(true))
    act(() => sheet.close(closed))
    await press('keep')
    expect(closed).not.toHaveBeenCalled()
    act(() => sheet.close(closed))
    await press('discard')
    expect(closed).toHaveBeenCalledOnce()
    act(() => sheet.close(closed))
    expect(closed).toHaveBeenCalledTimes(2)
  })
})

describe('several guards on one page', () => {
  const dirtyAll = async () => {
    await openDirtyPage()
    act(() => {
      sheet.setDirty(true)
      other.setDirty(true)
    })
  }

  it('ask one question between them', async () => {
    await dirtyAll()
    await go('/search')
    expect(questions()).toBe(1)
    await press('discard')
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('search')
  })

  it('all stay on after "keep"', async () => {
    await dirtyAll()
    for (let i = 0; i < 2; i++) {
      await go('/search')
      expect(questions()).toBe(1)
      await press('keep')
      expect(window.location.pathname).toBe('/form')
    }
  })
})

describe('askThenLeave', () => {
  it('runs at once when nothing is unsaved', async () => {
    const leave = vi.fn()
    await act(() => askThenLeave(leave))
    expect(leave).toHaveBeenCalledOnce()
  })

  it('changes nothing when the person keeps writing', async () => {
    await openDirtyPage()
    const leave = vi.fn()
    act(() => void askThenLeave(leave))
    await settle()
    expect(questions()).toBe(1)
    await press('keep')
    expect(leave).not.toHaveBeenCalled()
    expect(questions()).toBe(0)
    // And the guard is still there.
    await go('/list')
    expect(questions()).toBe(1)
  })

  it('leaves without a second question', async () => {
    await openDirtyPage()
    act(() => void askThenLeave(async () => router.history.push('/list')))
    await settle()
    await press('discard')
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('list')
  })

  it('keeps the guard on when leaving fails', async () => {
    await openDirtyPage()
    act(() => void askThenLeave(() => Promise.resolve()))
    await settle()
    await press('discard')
    await go('/list')
    expect(questions()).toBe(1)
  })
})
