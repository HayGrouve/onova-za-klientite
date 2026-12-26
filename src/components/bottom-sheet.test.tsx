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
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BottomSheet } from './bottom-sheet'
import { DetailSheet, useDetailSheet } from './detail-sheet'
import { PaymentForm } from './money/payment-form'
import { AddFieldSheet } from './settings/field-add-sheet'
import { useAddBusiness } from './settings/sections'
import { usePageGuard } from '#/hooks/use-discard-guard'
import { useUnsaved } from '#/hooks/use-unsaved'
import { isReloadHeld } from '#/lib/reload-hold'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const save = vi.hoisted(() => vi.fn(async () => null))
vi.mock('convex/react', () => ({ useMutation: () => save }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

let page: () => React.ReactNode
let open: boolean
let setOpen: (open: boolean) => void
let root: Root
let router: AnyRouter

function FormPage() {
  ;[open, setOpen] = useState(true)
  return page()
}

const rootRoute = createRootRoute({ component: Outlet })
const at = (path: string, component: () => React.ReactNode) =>
  createRoute({ getParentRoute: () => rootRoute, path, component })
const routeTree = rootRoute.addChildren([
  at('/', FormPage),
  at('/other', () => <p>other</p>),
  at('/setup', () => <p>setup</p>),
])

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 5))
  })
const show = async (component: () => React.ReactNode) => {
  page = component
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
}
const leave = async () => {
  act(() => router.history.push('/other'))
  await settle()
}
const escape = async () => {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
  })
  await settle()
}
const button = (name: string) =>
  [...document.querySelectorAll('button')].filter(
    (item) => item.textContent === name,
  )
const press = async (name: string) => {
  await act(async () => button(name)[0].click())
  await settle()
}
const KEEP = '\u041f\u0440\u043e\u0434\u044a\u043b\u0436\u0438'
const DISCARD = '\u0418\u0437\u0445\u0432\u044a\u0440\u043b\u0438'
const questions = () => button(KEEP).length
const type = (selector: string, value: string) =>
  act(() => {
    const input = document.querySelector<HTMLInputElement>(selector)!
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

/** A form as they all are: it knows the sheet only through `useUnsaved`. */
function Form({ id, onDone }: { id: string; onDone?: () => void }) {
  const [text, setText] = useState('')
  useUnsaved(text !== '')
  return (
    <>
      <input id={id} value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={onDone}>save</button>
      <button onClick={() => setText('')}>clear</button>
    </>
  )
}

function Plain() {
  return (
    <BottomSheet open={open} onClose={() => setOpen(false)} title="sheet">
      <Form id="a" onDone={() => setOpen(false)} />
      <Form id="b" />
    </BottomSheet>
  )
}

beforeEach(() => {
  save.mockClear()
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
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a sheet with a form in it', () => {
  it('closes and lets the page go while nothing is typed', async () => {
    await show(Plain)
    await escape()
    expect(open).toBe(false)
    act(() => setOpen(true))
    await leave()
    expect(document.body.textContent).toContain('other')
  })

  it('asks before it closes, and closes on "discard"', async () => {
    await show(Plain)
    type('#a', 'typed')
    await escape()
    expect(questions()).toBe(1)
    await press(KEEP)
    expect(open).toBe(true)
    expect(document.querySelector<HTMLInputElement>('#a')!.value).toBe('typed')
    await escape()
    await press(DISCARD)
    expect(open).toBe(false)
  })

  it('asks before the page under it is left', async () => {
    await show(Plain)
    type('#a', 'typed')
    await leave()
    expect(questions()).toBe(1)
    await press(KEEP)
    expect(document.querySelector<HTMLInputElement>('#a')!.value).toBe('typed')
    await leave()
    await press(DISCARD)
    expect(document.body.textContent).toContain('other')
    expect(isReloadHeld()).toBe(false)
  })

  it('asks for as long as one of its forms has something unsaved', async () => {
    await show(Plain)
    type('#a', 'typed')
    type('#b', 'typed')
    await act(async () => button('clear')[0].click())
    await escape()
    expect(questions()).toBe(1)
    await press(KEEP)
    await act(async () => button('clear')[1].click())
    await escape()
    expect(questions()).toBe(0)
    expect(open).toBe(false)
  })

  it('closes after a save, and the page can be left at once', async () => {
    await show(Plain)
    type('#a', 'typed')
    act(() => button('save')[0].click())
    expect(open).toBe(false)
    act(() => router.history.push('/other'))
    await settle()
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('other')
  })

  it('goes on by itself when the form is saved while it asks', async () => {
    await show(Plain)
    type('#a', 'typed')
    await leave()
    expect(questions()).toBe(1)
    act(() => button('clear')[0].click())
    await settle()
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('other')
  })

  it('asks once when the page and a sheet around it guard the form too', async () => {
    function Both() {
      const sheet = useDetailSheet<{ kind: 'edit' }>()
      const [shown, setShown] = useState(false)
      const guard = usePageGuard(shown)
      return (
        <>
          <button
            onClick={() => {
              setShown(true)
              sheet.open({ kind: 'edit' })
              sheet.setDirty(true)
            }}
          >
            start
          </button>
          <DetailSheet sheet={sheet} title="detail">
            <Form id="a" />
            {sheet.panel && <i id="panel" />}
          </DetailSheet>
          {guard.prompt}
        </>
      )
    }
    await show(Both)
    await press('start')
    type('#a', 'typed')
    await escape()
    expect(questions()).toBe(1)
    await press(DISCARD)
    expect(questions()).toBe(0)
    expect(document.querySelector('#panel')).toBeNull()

    await press('start')
    type('#a', 'typed')
    await leave()
    expect(questions()).toBe(1)
    await press(DISCARD)
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('other')
  })
})

describe('the real forms', () => {
  it('a half-entered payment is asked about', async () => {
    await show(() => (
      <BottomSheet open={open} onClose={() => setOpen(false)} title="pay">
        <PaymentForm
          businessId={'b' as never}
          target={{
            kind: 'job',
            jobId: 'j' as never,
            title: 'job',
            balanceCents: 5000,
          }}
          today="2026-12-26"
          depositsOn={false}
          onDone={() => setOpen(false)}
        />
      </BottomSheet>
    ))
    await escape()
    expect(open).toBe(false)
    act(() => setOpen(true))
    await settle()
    type('#pay-amount', '123')
    await leave()
    expect(questions()).toBe(1)
  })

  it('a half-named field is asked about, and a saved one is not', async () => {
    await show(() => (
      <AddFieldSheet
        businessId={'b' as never}
        target="client"
        targetName="client"
        open={open}
        onOpenChange={setOpen}
      />
    ))
    type('#new-field-name', 'typed')
    await escape()
    expect(questions()).toBe(1)
    await press(KEEP)
    await act(async () => document.querySelector('form')!.requestSubmit())
    await settle()
    expect(save).toHaveBeenCalledOnce()
    expect(open).toBe(false)
    expect(questions()).toBe(0)
  })
})

describe('useAddBusiness', () => {
  function Settings() {
    const { add, busy } = useAddBusiness()
    const guard = usePageGuard(true)
    return (
      <>
        <button onClick={add}>{busy ? 'busy' : 'add'}</button>
        {guard.prompt}
      </>
    )
  }

  it('creates nothing while the page has something unsaved, unless told to', async () => {
    await show(Settings)
    await press('add')
    expect(questions()).toBe(1)
    await press(KEEP)
    expect(save).not.toHaveBeenCalled()
    expect(button('add')).toHaveLength(1)

    await press('add')
    await press(DISCARD)
    expect(save).toHaveBeenCalledOnce()
    expect(questions()).toBe(0)
    expect(document.body.textContent).toContain('setup')
  })
})
