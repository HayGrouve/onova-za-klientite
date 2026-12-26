// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NEW_VERSION_LIMIT_MS, reloadToNewest } from './new-version'

class FakeWorker extends EventTarget {
  postMessage = vi.fn()
  state: ServiceWorkerState
  constructor(state: ServiceWorkerState) {
    super()
    this.state = state
  }
  become(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

const reload = vi.fn()
const registration = {
  waiting: null as FakeWorker | null,
  installing: null as FakeWorker | null,
  update: vi.fn(async () => {}),
}
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('navigator', {
    serviceWorker: { getRegistration: async () => registration },
  })
  registration.waiting = registration.installing = null
  registration.update = vi.fn(async () => {})
  reload.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('reloadToNewest', () => {
  it('lets a waiting version take over, then reloads', async () => {
    const worker = (registration.waiting = new FakeWorker('installed'))
    void reloadToNewest()
    await settle()
    expect(registration.update).not.toHaveBeenCalled()
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    worker.become('activating')
    await settle()
    expect(reload).not.toHaveBeenCalled()
    worker.become('activated')
    await settle()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('looks for a new version when none waits', async () => {
    const worker = new FakeWorker('installing')
    registration.update.mockImplementation(async () => {
      registration.installing = worker
    })
    void reloadToNewest()
    await settle()
    expect(worker.postMessage).not.toHaveBeenCalled()
    registration.installing = null
    registration.waiting = worker
    worker.become('installed')
    await settle()
    expect(worker.postMessage).toHaveBeenCalledOnce()
    worker.become('activated')
    await settle()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reloads anyway when there is no new version', async () => {
    void reloadToNewest()
    await settle()
    expect(registration.update).toHaveBeenCalledOnce()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reloads anyway when the check fails', async () => {
    registration.update.mockRejectedValue(new TypeError('offline'))
    void reloadToNewest()
    await settle()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('stops waiting after a while, and reloads once', async () => {
    registration.installing = new FakeWorker('installing')
    void reloadToNewest()
    await vi.advanceTimersByTimeAsync(NEW_VERSION_LIMIT_MS - 1)
    expect(reload).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reloads where there are no service workers', async () => {
    vi.stubGlobal('navigator', {})
    void reloadToNewest()
    await settle()
    expect(reload).toHaveBeenCalledOnce()
  })
})
