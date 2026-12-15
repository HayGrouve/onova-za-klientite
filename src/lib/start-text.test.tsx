// @vitest-environment jsdom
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
import { Route } from '#/routes/_app'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const state = vi.hoisted(() => ({
  convex: { isLoading: true, isAuthenticated: false },
  clerk: { isSignedIn: undefined as boolean | undefined },
}))

vi.mock('@clerk/tanstack-react-start', () => ({
  useAuth: () => state.clerk,
  useClerk: () => ({ redirectToSignIn: vi.fn(), signOut: vi.fn() }),
}))
vi.mock('convex/react', () => ({
  useConvexAuth: () => state.convex,
  useMutation: () => vi.fn(() => new Promise(() => undefined)),
  useQuery: () => undefined,
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useLocation: () => true,
  useNavigate: () => vi.fn(),
}))
vi.mock('#/components/app-shell', () => ({ AppShell: () => null }))
vi.mock('#/components/offline/snapshot-keeper', () => ({
  SnapshotKeeper: () => null,
}))

// D135: the text the build writes into `/` covers the page, so it has to be
// gone before there is anything to press, whichever of Clerk and the app's own
// scripts is ready first.
describe('the start text of `/`', () => {
  const Layout = Route.options.component!
  const text = () => document.getElementById('start-text')
  let root: Root
  let container: HTMLDivElement

  // The build splits the layout off into its own file, and it brings much of
  // the app with it: on a busy machine the first load takes a while.
  beforeAll(() => Layout.preload?.(), 60_000)
  beforeEach(() => {
    document.body.innerHTML = '<main id="start-text"></main><div></div>'
    container = document.body.querySelector('div') as HTMLDivElement
    root = createRoot(container)
    state.convex = { isLoading: true, isAuthenticated: false }
    state.clerk = { isSignedIn: undefined }
  })
  afterEach(() => act(() => root.unmount()))

  it('goes when Clerk answers after the app is there', async () => {
    await act(async () => root.render(<Layout />))
    expect(container.querySelector('[data-slot=spinner]')).not.toBeNull()
    expect(text()).not.toBeNull()
    state.convex = { isLoading: false, isAuthenticated: false }
    state.clerk = { isSignedIn: false }
    await act(async () => root.render(<Layout key="again" />))
    expect(container.querySelector('button')).not.toBeNull()
    expect(text()).toBeNull()
  })

  it.each([
    ['nobody is signed in', false],
    ['the session was turned down', true],
  ])('goes when Clerk was ready first and %s', async (_, isSignedIn) => {
    state.convex = { isLoading: false, isAuthenticated: false }
    state.clerk = { isSignedIn }
    await act(async () => root.render(<Layout />))
    expect(container.querySelector('button')).not.toBeNull()
    expect(text()).toBeNull()
  })

  it('stays while a signed-in person’s business is on its way', async () => {
    state.convex = { isLoading: false, isAuthenticated: true }
    state.clerk = { isSignedIn: true }
    await act(async () => root.render(<Layout />))
    expect(container.querySelector('[data-slot=spinner]')).not.toBeNull()
    expect(text()).not.toBeNull()
  })
})
