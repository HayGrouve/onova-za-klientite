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
import { StagePicker } from './stage-picker'
import type { StageRef } from './stage-picker'
import { m } from '#/paraglide/messages.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const mocks = vi.hoisted(() => ({
  repeats: false as boolean | undefined,
  onMove: vi.fn<(stageId: string, answer?: unknown) => Promise<boolean>>(),
}))
vi.mock('convex/react', () => ({ useQuery: () => mocks.repeats }))
vi.mock('#/hooks/use-viewer', () => ({
  useViewer: () => ({ business: { _id: 'business' } }),
}))
vi.mock('#/components/hint', () => ({ Hint: () => null }))
vi.mock('./stage-track', () => ({ StageTrack: () => null }))

const stages = [
  { _id: 'new', name: 'Fresh', group: 'new' },
  { _id: 'lost', name: 'Lost', group: 'cancelled' },
  { _id: 'gone', name: 'Gone', group: 'cancelled' },
] as unknown as StageRef[]

function JobPage() {
  return (
    <StagePicker
      stages={stages}
      currentId={stages[0]._id}
      jobId={'job' as never}
      jobTitle="Sofa"
      onMove={mocks.onMove}
    />
  )
}

const rootRoute = createRootRoute({ component: Outlet })
const routeTree = rootRoute.addChildren([
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    component: JobPage,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/other',
    component: () => <p>other</p>,
  }),
])

let root: Root
let router: AnyRouter
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5))
  })
const buttons = (name: string) =>
  [...document.querySelectorAll('button')].filter(
    (item) => item.textContent.trim() === name,
  )
const press = async (name: string) => {
  await act(async () => buttons(name)[0].click())
  await settle()
}
const box = () =>
  document.querySelector<HTMLInputElement>('[name=cancelReason]')
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(box()!, value)
    box()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
const asked = () => buttons(m.keep_editing()).length === 1
const pickLost = async () => {
  await press(m.stage_other())
  await press('Lost')
}

beforeEach(async () => {
  mocks.repeats = false
  mocks.onMove.mockReset().mockResolvedValue(true)
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('the series of a cancelled job (D152)', () => {
  it('is not asked about when the job is in none', async () => {
    await pickLost()
    expect(document.body.textContent).not.toContain(m.cancel_series())
    await press(m.stage_cancel_confirm())
    expect(mocks.onMove).toHaveBeenCalledWith('lost', {
      cancelReason: undefined,
      endSeries: false,
    })
  })

  it('stays unless the person says otherwise', async () => {
    mocks.repeats = true
    await pickLost()
    expect(document.body.textContent).toContain(m.cancel_series())
    expect(buttons(m.cancel_series_one())[0].ariaPressed).toBe('true')
    // A tap on the chosen one doesn't leave nothing chosen.
    await press(m.cancel_series_one())
    expect(buttons(m.cancel_series_one())[0].ariaPressed).toBe('true')
    await press(m.stage_cancel_confirm())
    expect(mocks.onMove.mock.lastCall![1]).toMatchObject({ endSeries: false })
  })

  it('ends when it is chosen, and the next question starts over', async () => {
    mocks.repeats = true
    await pickLost()
    await press(m.cancel_series_all())
    expect(document.body.textContent).toContain(m.cancel_series_all_help())
    await press(m.stage_cancel_confirm())
    expect(mocks.onMove.mock.lastCall![1]).toMatchObject({ endSeries: true })
    await pickLost()
    expect(buttons(m.cancel_series_one())[0].ariaPressed).toBe('true')
  })
})

describe('a typed reason is not lost (D153)', () => {
  it('leaving the page asks first', async () => {
    await pickLost()
    type('Moved abroad')
    act(() => router.history.push('/other'))
    await settle()
    expect(asked()).toBe(true)
    await press(m.keep_editing())
    expect(box()!.value).toBe('Moved abroad')
    act(() => router.history.push('/other'))
    await settle()
    await press(m.discard())
    expect(document.body.textContent).toContain('other')
  })

  it('leaving with nothing typed does not', async () => {
    await pickLost()
    act(() => router.history.push('/other'))
    await settle()
    expect(document.body.textContent).toContain('other')
  })

  it('folding the stages asks first', async () => {
    await pickLost()
    type('Moved abroad')
    await press(m.stage_other_hide())
    expect(asked()).toBe(true)
    await press(m.keep_editing())
    expect(box()!.value).toBe('Moved abroad')
    await press(m.stage_other_hide())
    await press(m.discard())
    expect(box()).toBeNull()
  })

  it('another Cancelled stage keeps it', async () => {
    await pickLost()
    type('Moved abroad')
    await press('Gone')
    expect(box()!.value).toBe('Moved abroad')
  })

  it('a move that failed brings the question back with it', async () => {
    mocks.onMove.mockResolvedValue(false)
    await pickLost()
    type('Moved abroad')
    await press(m.stage_cancel_confirm())
    expect(mocks.onMove).toHaveBeenCalledTimes(1)
    expect(box()!.value).toBe('Moved abroad')
  })
})
