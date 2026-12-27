// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReloadNotice } from '#/components/offline/reload-notice'
import { useSheetGuard } from './use-discard-guard'
import { useOffline } from './use-connection'
import { useUnsaved } from './use-unsaved'
import { runChange } from '#/lib/change'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const socket = vi.hoisted(() => ({
  isWebSocketConnected: true,
  hasEverConnected: true,
}))
vi.mock('convex/react', () => ({
  useConvexConnectionState: () => ({ ...socket }),
}))
vi.mock('#/components/discard-sheet', () => ({ DiscardSheet: () => null }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

const reload = vi.fn()
let root: Root
let guard: ReturnType<typeof useSheetGuard>

function Form({ unsaved }: { unsaved: boolean }) {
  useUnsaved(unsaved)
  return null
}

function Sheet() {
  guard = useSheetGuard()
  return null
}

function Harness({ form }: { form?: React.ReactNode }) {
  useOffline()
  return (
    <>
      <ReloadNotice />
      {form}
    </>
  )
}

const render = (form?: React.ReactNode) =>
  act(() => root.render(<Harness form={form} />))
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const button = () => document.querySelector('button')

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.stubGlobal('location', { ...window.location, reload })
  socket.isWebSocketConnected = true
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  reload.mockReset()
})

describe('a hanging connection', () => {
  it('reloads the page after 15 seconds when nothing is unsaved', async () => {
    socket.isWebSocketConnected = false
    render(<Form unsaved={false} />)
    await wait(14_000)
    expect(reload).not.toHaveBeenCalled()
    await wait(2_000)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('keeps a form with unsaved changes and offers the reload instead', async () => {
    socket.isWebSocketConnected = false
    render(<Form unsaved />)
    await wait(60_000)
    expect(reload).not.toHaveBeenCalled()
    act(() => button()!.click())
    expect(reload).toHaveBeenCalledOnce()
  })

  it('keeps a form in a sheet, which reports through its guard', async () => {
    socket.isWebSocketConnected = false
    render(<Sheet />)
    act(() => guard.setDirty(true))
    await wait(60_000)
    expect(reload).not.toHaveBeenCalled()
    expect(button()).not.toBeNull()
  })

  it('reloads by itself once the form has nothing unsaved or has gone', async () => {
    socket.isWebSocketConnected = false
    render(<Sheet />)
    act(() => guard.setDirty(true))
    await wait(60_000)
    render()
    await wait(0)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('waits for a change on its way to the server', async () => {
    socket.isWebSocketConnected = false
    render()
    let arrive = () => {}
    const sent = runChange(
      () => new Promise<void>((resolve) => (arrive = resolve)),
    )
    await wait(60_000)
    expect(reload).not.toHaveBeenCalled()
    expect(button()).not.toBeNull()
    await act(async () => {
      arrive()
      await sent
    })
    await wait(0)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('takes the offer back when the connection returns', async () => {
    socket.isWebSocketConnected = false
    render(<Form unsaved />)
    await wait(60_000)
    socket.isWebSocketConnected = true
    render(<Form unsaved />)
    expect(button()).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })
})
