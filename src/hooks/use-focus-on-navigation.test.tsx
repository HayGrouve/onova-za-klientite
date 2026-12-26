// @vitest-environment jsdom
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import type { AnyRouter } from '@tanstack/react-router'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFocusOnNavigation } from './use-focus-on-navigation'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function Shell() {
  useFocusOnNavigation()
  return (
    <>
      <a id="nav" href="/list">
        nav
      </a>
      <main tabIndex={-1}>
        <Outlet />
      </main>
    </>
  )
}

const rootRoute = createRootRoute({ component: Shell })
const at = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component })
const settings = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: () => (
    <>
      <button id="menu" />
      <Outlet />
    </>
  ),
})
const routeTree = rootRoute.addChildren([
  at('/', () => <button id="row" />),
  at('/list', () => <p>list</p>),
  at('/search', () => <input autoFocus />),
  at('/asks', () => (
    <div role="dialog">
      <button autoFocus />
    </div>
  )),
  settings.addChildren(
    ['/names', '/data'].map((path) =>
      createRoute({
        getParentRoute: () => settings,
        path,
        component: () => <p>{path}</p>,
      }),
    ),
  ),
])

let root: Root
let router: AnyRouter

const go = async (to: string) => {
  await act(async () => {
    router.history.push(to)
    await new Promise((done) => setTimeout(done, 5))
  })
}
const focus = (id: string) => act(() => document.getElementById(id)!.focus())
const focused = () => document.activeElement!.tagName

beforeEach(async () => {
  vi.stubGlobal('scrollTo', () => {})
  router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<RouterProvider router={router} />))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('useFocusOnNavigation', () => {
  it('leaves the first load alone', () => {
    expect(focused()).toBe('BODY')
  })

  it('moves to the page, without scrolling it', async () => {
    const focusing = vi.spyOn(HTMLElement.prototype, 'focus')
    focus('row')
    await go('/list')
    expect(focused()).toBe('MAIN')
    expect(focusing).toHaveBeenLastCalledWith({ preventScroll: true })
    await go('/')
    focus('nav')
    await go('/list')
    expect(focused()).toBe('MAIN')
    focusing.mockRestore()
  })

  it('leaves a field or a sheet the page focused itself', async () => {
    await go('/search')
    expect(focused()).toBe('INPUT')
    await go('/asks')
    expect(focused()).toBe('BUTTON')
  })

  it('leaves focus where it is when only the search changes', async () => {
    focus('row')
    await go('/?tab=done')
    expect(document.activeElement!.id).toBe('row')
  })

  it('stays in a menu that is still on the page', async () => {
    await go('/settings/names')
    focus('menu')
    await go('/settings/data')
    expect(document.activeElement!.id).toBe('menu')
  })
})
