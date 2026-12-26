// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexError } from 'convex/values'
import { reloadToNewest } from '#/lib/new-version'
import { getRouter } from '#/router'
import { m } from '#/paraglide/messages.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const failure = vi.hoisted((): { shell?: Error; page?: Error } => ({}))
const reload = vi.fn()
let root: Root
let router: ReturnType<typeof getRouter>

vi.mock('#/lib/new-version', () => ({ reloadToNewest: vi.fn() }))
// The app's own router over a small tree: a shell with two pages, one of
// which fails, set up as __root.tsx and _app.tsx are.
vi.mock('#/routeTree.gen', async () => {
  const { createRootRoute, createRoute, Outlet } =
    await import('@tanstack/react-router')
  const { ErrorView } = await import('#/components/error-view')
  const rootRoute = createRootRoute({
    component: Outlet,
    errorComponent: ({ error }) => (
      <>
        root <ErrorView error={error} root />
      </>
    ),
  })
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: '_app',
    errorComponent: false,
    component: () => {
      if (failure.shell) throw failure.shell
      return (
        <>
          <nav>nav</nav>
          <Outlet />
        </>
      )
    },
  })
  const page = createRoute({
    getParentRoute: () => shell,
    path: '/',
    component: () => {
      if (failure.page) throw failure.page
      return 'page'
    },
  })
  const other = createRoute({
    getParentRoute: () => shell,
    path: '/other',
    component: () => 'other',
  })
  return {
    routeTree: rootRoute.addChildren([shell.addChildren([page, other])]),
  }
})

const button = () => document.querySelector('button')!
const text = () => document.body.textContent

async function open() {
  router = getRouter()
  router.update({
    ...router.options,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await act(async () => root.render(<RouterProvider router={router} />))
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('location', { ...window.location, reload })
  vi.stubGlobal('scrollTo', vi.fn())
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  delete failure.shell
  delete failure.page
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.mocked(reloadToNewest).mockReset()
  reload.mockReset()
})

describe('an error on one page', () => {
  it('keeps the shell, and trying again opens the page anew', async () => {
    failure.page = new Error('boom')
    await open()
    expect(text()).toBe(`nav${m.error_title()}${m.error_retry()}`)
    delete failure.page
    await act(async () => button().click())
    expect(text()).toBe('navpage')
    expect(reload).not.toHaveBeenCalled()
  })

  it('shows again when the page fails again', async () => {
    failure.page = new Error('boom')
    await open()
    await act(async () => button().click())
    expect(text()).toContain(m.error_title())
    expect(text()).toContain('nav')
  })

  it('goes when another page opens', async () => {
    failure.page = new Error('boom')
    await open()
    await act(async () => router.navigate({ to: '/other' as '/' }))
    expect(text()).toBe('navother')
  })

  it('says why when the server did', async () => {
    failure.page = new ConvexError({ code: 'auth.forbidden' })
    await open()
    expect(text()).toContain(m.error_auth_forbidden())
  })

  it("takes the new version when the page's script is gone", async () => {
    failure.page = new TypeError(
      'Failed to fetch dynamically imported module: /assets/a.js',
    )
    await open()
    expect(text()).toContain(m.error_page_load())
    await act(async () => button().click())
    expect(reloadToNewest).toHaveBeenCalledOnce()
    expect(button().disabled).toBe(true)
  })
})

describe('an error of the shell itself', () => {
  it('reaches the root error screen, which reloads into the newest version', async () => {
    failure.shell = new Error('boom')
    await open()
    expect(text()).toBe(`root ${m.error_title()}${m.error_retry()}`)
    await act(async () => button().click())
    expect(reloadToNewest).toHaveBeenCalledOnce()
    expect(button().disabled).toBe(true)
  })
})
