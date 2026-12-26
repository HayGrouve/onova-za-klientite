// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { reloadToNewest } from '#/lib/new-version'
import { m } from '#/paraglide/messages.js'
import { Route } from '#/routes/_app'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

vi.mock('#/lib/new-version', () => ({ reloadToNewest: vi.fn() }))
vi.mock('#/components/app-shell', () => ({ AppShell: () => null }))
// Clerk has a session that Convex turned down.
vi.mock('convex/react', () => ({
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}))
vi.mock('@clerk/tanstack-react-start', () => ({
  useAuth: () => ({ isSignedIn: true }),
  useClerk: () => ({}),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  useLocation: () => false,
}))

const Layout = Route.options.component as (() => null) & {
  preload?: () => Promise<void>
}
// The layout is a chunk of its own, here too, and a large one to load.
beforeAll(() => Layout.preload?.(), 30_000)

afterEach(() => {
  document.body.innerHTML = ''
})

it('tries the profile again in the newest version', async () => {
  const root = createRoot(
    document.body.appendChild(document.createElement('div')),
  )
  await act(async () => root.render(<Layout />))
  expect(document.body.textContent).toContain(m.error_profile())
  const button = document.querySelector('button')!
  await act(async () => button.click())
  expect(reloadToNewest).toHaveBeenCalledOnce()
  expect(button.disabled).toBe(true)
  act(() => root.unmount())
})
