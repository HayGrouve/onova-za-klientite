// @vitest-environment jsdom
import {
  Outlet,
  RouterProvider,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useLocation,
} from '@tanstack/react-router'
import type { AnyRouter } from '@tanstack/react-router'
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePageGuard, useSheetGuard } from './use-discard-guard'
import { useHeldReload } from './use-held-reload'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('#/components/discard-sheet', () => ({
  DiscardSheet: ({
    open,
    onDiscard,
  }: {
    open: boolean
    onDiscard: () => void
  }) => open && <button id="discard" onClick={onDiscard} />,
}))

/** The address each reload would have opened. */
const reloads: string[] = []
let setPageDirty: (dirty: boolean) => void
let sheet: ReturnType<typeof useSheetGuard>

function Shell() {
  const [wanted, setWanted] = useState(false)
  useHeldReload(wanted, 'version')
  const pathname = useLocation({ select: (location) => location.pathname })
  return (
    <>
      <button id="version" onClick={() => setWanted(true)} />
      {/* As the app's shell does: a page starts over with its address. */}
      <div key={pathname}>
        <Outlet />
      </div>
    </>
  )
}

function PageForm() {
  const [dirty, setDirty] = useState(false)
  setPageDirty = setDirty
  return usePageGuard(dirty).prompt
}

function SheetForm() {
  sheet = useSheetGuard()
  return sheet.prompt
}

const rootRoute = createRootRoute({ component: Shell })
const at = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component })
const routeTree = rootRoute.addChildren([
  at('/page', PageForm),
  at('/sheet', SheetForm),
  at('/other', () => null),
])

let root: Root
let router: AnyRouter

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5))
  })
const click = async (id: string) => {
  act(() => document.getElementById(id)!.click())
  await settle()
}
const show = async (path: string) => {
  window.history.pushState(null, '', path)
  router = createRouter({ routeTree, history: createBrowserHistory() })
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
  act(() => (path === '/sheet' ? sheet.setDirty : setPageDirty)(true))
  await click('version')
  expect(reloads).toEqual([])
}
const leave = async () => {
  act(() => router.history.push('/other'))
  await settle()
  await click('discard')
}

beforeEach(() => {
  reloads.length = 0
  vi.stubGlobal('scrollTo', () => {})
  root = createRoot(document.body.appendChild(document.createElement('div')))
  // Only the reload is replaced: the address is the browser's own.
  const real = window.location
  vi.stubGlobal(
    'location',
    new Proxy({} as Location, {
      get: (_target, key) =>
        key === 'reload'
          ? () => reloads.push(real.pathname)
          : Reflect.get(real, key),
    }),
  )
})

afterEach(() => {
  act(() => root.unmount())
  router.history.destroy()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('a reload held by a form', () => {
  it('opens the page the person left for', async () => {
    await show('/page')
    await leave()
    expect(reloads).toEqual(['/other'])
  })

  it('opens it after a sheet is discarded on the way out too', async () => {
    await show('/sheet')
    await leave()
    expect(reloads).toEqual(['/other'])
  })

  it('runs once after a save', async () => {
    await show('/page')
    act(() => setPageDirty(false))
    await settle()
    expect(reloads).toEqual(['/page'])
  })

  it('runs once after a sheet is discarded without leaving', async () => {
    await show('/sheet')
    act(() => sheet.close(() => {}))
    await click('discard')
    expect(reloads).toEqual(['/sheet'])
  })

  it('waits again when something else is unsaved by then', async () => {
    await show('/sheet')
    act(() => sheet.setDirty(false))
    act(() => sheet.setDirty(true))
    await settle()
    expect(reloads).toEqual([])
  })
})
