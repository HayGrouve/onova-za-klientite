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
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { Route } from '#/routes/_app/import'
import { isReloadHeld } from '#/lib/reload-hold'
import { m } from '#/paraglide/messages.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => ({
  send: vi.fn<() => Promise<{ created: number }>>(),
  // One object, as the real client is.
  convex: { query: async () => [] },
  rows: [],
}))
vi.mock('convex/react', () => ({
  useQuery: () => mocks.rows,
  useMutation: () => mocks.send,
  useConvex: () => mocks.convex,
}))
vi.mock('#/hooks/use-room', () => ({ useRoom: () => undefined }))
vi.mock('#/hooks/use-viewer', () => ({
  useViewer: () => ({
    business: {
      _id: 'business',
      role: 'owner',
      words: { client: { singular: 'c', plural: 'c' } },
    },
  }),
}))
vi.mock('#/components/import/source-step', () => ({
  SourceStep: ({ onFile }: { onFile: (table: unknown) => void }) => (
    <button
      onClick={() =>
        onFile({ headers: ['Name', 'Colour'], rows: [['Ivan', 'red']] })
      }
    >
      file
    </button>
  ),
}))

const rootRoute = createRootRoute({ component: Outlet })
const page = (path: string, text: string) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path,
    component: () => <p>{text}</p>,
  })
const importRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '/_app',
  component: Outlet,
})
const routeTree = rootRoute.addChildren([
  importRoute.addChildren([
    createRoute({
      getParentRoute: () => importRoute,
      path: '/import',
      validateSearch: Route.options.validateSearch,
      component: Route.options.component,
    }),
  ]),
  page('/', 'today'),
  page('/clients', 'clients'),
])

let root: Root
let router: AnyRouter
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5))
  })
const buttons = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].filter(
    (item) => item.textContent.trim() === name,
  )
const press = async (name: string) => {
  await act(async () => buttons(name)[0].click())
  await settle()
}
/** The question's sheet comes last on the page, and "keep" reads like the step's own button. */
const answer = async (name: string) => {
  await act(async () => buttons(name).at(-1)!.click())
  await settle()
}
const leave = async () => {
  act(() => router.history.push('/'))
  await settle()
}
const text = () => document.body.textContent
const column = () =>
  document.querySelector<HTMLSelectElement>(
    '#import-col-1 select, select#import-col-1',
  )!

// The page is a chunk of its own.
beforeAll(async () => {
  await (
    Route.options.component as { preload?: () => Promise<unknown> }
  ).preload?.()
})

beforeEach(async () => {
  sessionStorage.clear()
  mocks.send.mockReset().mockResolvedValue({ created: 1 })
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/import'] }),
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an import with a file open (D153)', () => {
  it('leaves freely before a file is chosen', async () => {
    await leave()
    expect(text()).toContain('today')
  })

  it('asks before it is left, on both steps', async () => {
    await press('file')
    await leave()
    expect(text()).toContain(m.import_discard_title())
    await answer(m.keep_editing())
    expect(text()).toContain(m.import_map_title())
    await press(m.import_continue())
    expect(text()).toContain(m.import_preview_title())
    await leave()
    expect(text()).toContain(m.import_discard_title())
    await answer(m.import_discard())
    expect(text()).toContain('today')
  })

  it('keeps the chosen columns on the way back from the preview', async () => {
    await press('file')
    act(() => {
      column().value = 'note'
      column().dispatchEvent(new Event('change', { bubbles: true }))
    })
    await press(m.import_continue())
    await press(m.import_back())
    expect(column().value).toBe('note')
  })

  it('does not ask while it runs, nor once it is done', async () => {
    let finish = (_: { created: number }) => {}
    mocks.send.mockReturnValue(new Promise((done) => (finish = done)))
    await press('file')
    await press(m.import_continue())
    await press(m.import_start({ count: 1 }))
    // Only the app's own reload would stop it.
    expect(isReloadHeld()).toBe(true)
    await leave()
    expect(text()).toContain('today')
    act(() => router.history.push('/import'))
    await act(async () => finish({ created: 1 }))
    await settle()
    expect(text()).toContain(m.import_done_title())
  })

  it('goes to the clients from the result without asking', async () => {
    await press('file')
    await press(m.import_continue())
    await press(m.import_start({ count: 1 }))
    expect(text()).toContain(m.import_done_title())
    await press(m.import_see_clients({ clients: 'c' }))
    expect(text()).toContain('clients')
    expect(text()).not.toContain(m.import_discard_title())
  })
})
