// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReloadNotice } from '#/components/offline/reload-notice'
import { ServiceWorkerRegister } from '#/components/service-worker-register'
import { useUnsaved } from '#/hooks/use-unsaved'
import { setWaitingVersion } from '#/lib/new-version'
import { m } from '#/paraglide/messages.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type FakeWorker = EventTarget & {
  state: string
  postMessage: ReturnType<typeof vi.fn>
}
const fakeWorker = (state: string): FakeWorker =>
  Object.assign(new EventTarget(), { state, postMessage: vi.fn() })

const reload = vi.fn()
let root: Root
let registration: EventTarget & {
  waiting: FakeWorker | null
  installing: FakeWorker | null
}
let container: EventTarget & { controller: FakeWorker | null }

function Form({ unsaved }: { unsaved: boolean }) {
  useUnsaved(unsaved)
  return null
}

const render = (unsaved = false) =>
  act(async () =>
    root.render(
      <>
        <ReloadNotice />
        <Form unsaved={unsaved} />
        <ServiceWorkerRegister />
      </>,
    ),
  )
const takeOver = () =>
  act(async () => {
    container.controller = fakeWorker('activated')
    container.dispatchEvent(new Event('controllerchange'))
  })
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
  )

beforeEach(() => {
  vi.stubEnv('PROD', true)
  vi.stubGlobal('location', { ...window.location, reload })
  registration = Object.assign(new EventTarget(), {
    waiting: null,
    installing: null,
  })
  container = Object.assign(new EventTarget(), {
    controller: fakeWorker('activated'),
    register: vi.fn(async () => registration),
  })
  vi.stubGlobal('navigator', { onLine: true, serviceWorker: container })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(() => {
  act(() => root.unmount())
  setWaitingVersion(null)
  document.body.innerHTML = ''
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  reload.mockReset()
})

describe('a new version that waits', () => {
  it('is offered in the page, and takes over when asked', async () => {
    const worker = (registration.waiting = fakeWorker('installed'))
    await render()
    expect(document.body.textContent).toContain(m.update_available())
    act(() => button(m.update_reload())!.click())
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).not.toHaveBeenCalled()
    await takeOver()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('can be put away, and the next one is offered again', async () => {
    registration.waiting = fakeWorker('installed')
    await render()
    act(() => button(m.close())!.click())
    expect(document.body.textContent).toBe('')

    const next = (registration.installing = fakeWorker('installing'))
    act(() => {
      registration.dispatchEvent(new Event('updatefound'))
      next.state = 'installed'
      next.dispatchEvent(new Event('statechange'))
    })
    expect(document.body.textContent).toContain(m.update_available())
  })
})

describe('a worker that takes over', () => {
  it("doesn't reload the first visit, only a later change", async () => {
    container.controller = null
    await render()
    await takeOver()
    expect(reload).not.toHaveBeenCalled()
    await takeOver()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('waits for unsaved work, and reloads once there is none', async () => {
    await render(true)
    await takeOver()
    expect(reload).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain(m.update_held())
    await render(false)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('lets the person reload without waiting', async () => {
    await render(true)
    await takeOver()
    act(() => button(m.offline_reload())!.click())
    expect(reload).toHaveBeenCalledOnce()
  })
})
