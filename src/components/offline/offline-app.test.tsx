// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDay } from '#/i18n/dates'
import type { Snapshot } from '#/lib/offline-store'
import { m } from '#/paraglide/messages.js'
import { sofiaTimeToUtc } from '../../../shared/dates'
import { OfflineApp } from './offline-app'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TODAY = '2026-10-08'
const YESTERDAY = '2026-10-07'

const job = (id: string, extra: object = {}) => ({
  _id: id,
  title: `Job ${id}`,
  clientId: 'c1',
  clientName: 'Client one',
  stageName: 'New',
  stageColor: 'gray',
  stageGroup: 'new',
  lines: [],
  priceCents: 0,
  paidCents: 0,
  balanceCents: 0,
  ...extra,
})

const visit = (id: string, jobId: string, extra: object) => ({
  _id: id,
  jobId,
  allDay: false,
  ...extra,
})

const twoDays = {
  start: sofiaTimeToUtc(YESTERDAY, 14, 0),
  end: sofiaTimeToUtc(TODAY, 23, 59),
}

describe('OfflineApp', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(sofiaTimeToUtc(TODAY, 10, 0))
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  const show = (lists: { jobs?: object[]; appointments?: object[] }) => {
    const data = {
      businessName: 'Shop',
      words: {
        job: { plural: 'Jobs' },
        client: { plural: 'Clients' },
      },
      today: TODAY,
      jobs: [],
      appointments: [],
      clients: [
        { _id: 'c1', name: 'Client one', isNoClient: false, phones: [] },
      ],
      ...lists,
    } as unknown as Snapshot
    act(() => root.render(<OfflineApp saved={{ savedAt: 0, data }} />))
  }
  const rows = () =>
    [...container.querySelectorAll('main li')].map((row) => row.textContent)
  const press = (text: string) => {
    const button = [...container.querySelectorAll('button')].find((item) =>
      item.textContent.includes(text),
    )
    if (!button) throw new Error(`no button: ${text}`)
    act(() => button.click())
  }
  const heading = () => container.querySelector('h1')?.textContent

  it('lists the second day of a visit, with the day it started', () => {
    show({
      jobs: [job('a'), job('b')],
      appointments: [
        visit('v1', 'a', twoDays),
        visit('v2', 'b', { ...twoDays, allDay: true }),
      ],
    })
    expect(rows()).toHaveLength(2)
    const yesterday = formatDay(YESTERDAY, TODAY)
    expect(rows()[0]).toMatch(new RegExp(`${yesterday}, 14:00`))
    expect(rows()[1]).toMatch(new RegExp(`${yesterday}$`))
    expect(container.textContent).not.toContain(m.today_empty_title())
  })

  it('reads a copy saved before visits had an end: only their start day', () => {
    show({
      jobs: [job('a'), job('b')],
      appointments: [
        visit('v1', 'a', { start: twoDays.start }),
        visit('v2', 'b', { start: sofiaTimeToUtc(TODAY, 9, 30) }),
      ],
    })
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatch(/Job b.*9:30/)
  })

  it('lists a late job once, under its visit, still marked late', () => {
    show({
      jobs: [
        job('a', { dueDate: '2026-10-01' }),
        job('b', { dueDate: '2026-10-02' }),
      ],
      appointments: [visit('v1', 'a', twoDays)],
    })
    expect(rows()).toHaveLength(2)
    expect(rows()[0]).toContain('Job a')
    expect(rows()[0]).toContain(
      m.late_since({ date: formatDay('2026-10-01', TODAY) }),
    )
    expect(rows()[1]).toContain('Job b')
  })

  it('says so when today has nothing', () => {
    show({
      jobs: [job('a')],
      appointments: [
        visit('v1', 'a', { start: sofiaTimeToUtc('2026-10-09', 9, 0) }),
      ],
    })
    expect(rows()).toEqual([])
    expect(container.textContent).toContain(m.today_empty_title())
  })

  it('goes Back to the tab the record was opened from', () => {
    show({ jobs: [job('a')], appointments: [visit('v1', 'a', twoDays)] })
    press('Jobs')
    press('Job a')
    expect(heading()).toBe('Job a')
    press(m.offline_back())
    expect(heading()).toBe('Jobs')

    // A client opened from the job goes back to the same tab.
    press('Job a')
    press('Client one')
    press(m.offline_back())
    expect(heading()).toBe('Jobs')

    press('Clients')
    press('Client one')
    press(m.offline_back())
    expect(heading()).toBe('Clients')

    press(m.offline_today())
    press('Job a')
    press(m.offline_back())
    expect(heading()).toBe(m.offline_today())
  })
})
