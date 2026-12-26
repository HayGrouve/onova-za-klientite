import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { sofiaTimeToUtc } from './dates'
import {
  arrangeToday,
  isVisitOn,
  lateJobCount,
  lateJobs,
  todayQueue,
} from './today'
import type { TodayAppointment, TodayJob } from './today'
import type { StageGroup } from './stages'

const job = (
  id: string,
  stageGroup: StageGroup = 'in_progress',
): TodayJob & { stageGroup: StageGroup } => ({ _id: id, stageGroup })

const visit = (
  id: string,
  jobId: string | undefined,
  stageGroup: StageGroup = 'in_progress',
): TodayAppointment & { id: string } => ({
  id,
  job: jobId ? job(jobId, stageGroup) : undefined,
})

const empty = {
  appointments: [],
  upcoming: [],
  overdue: [],
  dueSoon: [],
  doneUnpaid: [],
}

const ids = (rows: Array<{ _id: string }>) => rows.map((row) => row._id)
const visitIds = (rows: Array<{ id: string }>) => rows.map((row) => row.id)

describe('arrangeToday', () => {
  it('leaves jobs that appear in only one place alone, in order', () => {
    const result = arrangeToday({
      appointments: [visit('a1', 'j1'), visit('a2', 'j2')],
      upcoming: [visit('a3', 'j3')],
      overdue: [job('j4'), job('j5')],
      dueSoon: [job('j6')],
      doneUnpaid: [job('j7', 'done')],
    })
    expect(visitIds(result.appointments)).toEqual(['a1', 'a2'])
    expect(visitIds(result.upcoming)).toEqual(['a3'])
    expect(ids(result.overdue)).toEqual(['j4', 'j5'])
    expect(ids(result.dueSoon)).toEqual(['j6'])
    expect(ids(result.doneUnpaid)).toEqual(['j7'])
  })

  it('an overdue job with a visit today stays with today’s visits', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [visit('a1', 'late')],
      overdue: [job('late'), job('other')],
    })
    expect(visitIds(result.appointments)).toEqual(['a1'])
    expect(ids(result.overdue)).toEqual(['other'])
  })

  it('a due-soon job with a visit today stays with today’s visits', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [visit('a1', 'soon')],
      dueSoon: [job('soon')],
    })
    expect(visitIds(result.appointments)).toEqual(['a1'])
    expect(result.dueSoon).toEqual([])
  })

  it('a job both overdue and due soon stays overdue', () => {
    const result = arrangeToday({
      ...empty,
      overdue: [job('x')],
      dueSoon: [job('x')],
    })
    expect(ids(result.overdue)).toEqual(['x'])
    expect(result.dueSoon).toEqual([])
  })

  it('a job with a visit this week stays under what it is overdue or due for', () => {
    const result = arrangeToday({
      ...empty,
      upcoming: [visit('a1', 'late'), visit('a2', 'soon'), visit('a3', 'free')],
      overdue: [job('late')],
      dueSoon: [job('soon')],
    })
    expect(ids(result.overdue)).toEqual(['late'])
    expect(ids(result.dueSoon)).toEqual(['soon'])
    expect(visitIds(result.upcoming)).toEqual(['a3'])
  })

  it('a job with a visit today is not repeated in the week ahead', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [visit('today', 'j1')],
      upcoming: [visit('friday', 'j1'), visit('monday', 'j2')],
    })
    expect(visitIds(result.appointments)).toEqual(['today'])
    expect(visitIds(result.upcoming)).toEqual(['monday'])
  })

  it('keeps every visit today, but only the first visit of a job this week', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [visit('am', 'j1'), visit('pm', 'j1')],
      upcoming: [visit('tue', 'j2'), visit('thu', 'j2')],
    })
    expect(visitIds(result.appointments)).toEqual(['am', 'pm'])
    expect(visitIds(result.upcoming)).toEqual(['tue'])
  })

  it('leaves a Done or Cancelled job’s visits out of Today', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [
        visit('a1', 'finished', 'done'),
        visit('a2', 'dropped', 'cancelled'),
        visit('a3', 'open'),
      ],
      upcoming: [
        visit('a4', 'finished', 'done'),
        visit('a5', 'dropped', 'cancelled'),
      ],
    })
    expect(visitIds(result.appointments)).toEqual(['a3'])
    expect(result.upcoming).toEqual([])
  })

  it('a done-unpaid job shows once, even with a visit left on its calendar', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [visit('a1', 'unpaid', 'done')],
      upcoming: [visit('a2', 'unpaid', 'done')],
      doneUnpaid: [job('unpaid', 'done')],
    })
    expect(result.appointments).toEqual([])
    expect(result.upcoming).toEqual([])
    expect(ids(result.doneUnpaid)).toEqual(['unpaid'])
  })

  it('keeps visits that have no job (blocked time)', () => {
    const result = arrangeToday({
      ...empty,
      appointments: [visit('b1', undefined), visit('b2', undefined)],
      upcoming: [visit('b3', undefined)],
    })
    expect(visitIds(result.appointments)).toEqual(['b1', 'b2'])
    expect(visitIds(result.upcoming)).toEqual(['b3'])
  })

  it('never shows a job twice, whatever the lists hold', () => {
    const jobId = fc.constantFrom('a', 'b', 'c', 'd', 'e')
    const group = fc.constantFrom<StageGroup>(
      'new',
      'in_progress',
      'done',
      'cancelled',
    )
    const visits = fc.array(fc.record({ jobId, group }), { maxLength: 6 })
    const jobs = fc.array(jobId, { maxLength: 5 })
    fc.assert(
      fc.property(visits, visits, jobs, jobs, jobs, (a, b, o, s, d) => {
        const toVisits = (list: typeof a) =>
          list.map((item, index) =>
            visit(String(index), item.jobId, item.group),
          )
        const result = arrangeToday({
          appointments: toVisits(a),
          upcoming: toVisits(b),
          overdue: o.map((id) => job(id)),
          dueSoon: s.map((id) => job(id)),
          doneUnpaid: d.map((id) => job(id, 'done')),
        })
        const today = new Set(result.appointments.map((row) => row.job!._id))
        const elsewhere = [
          ...result.overdue.map((row) => row._id),
          ...result.dueSoon.map((row) => row._id),
          ...result.doneUnpaid.map((row) => row._id),
          ...result.upcoming.map((row) => row.job!._id),
        ]
        expect(new Set(elsewhere).size).toBe(elsewhere.length)
        for (const id of elsewhere) expect(today.has(id)).toBe(false)
        for (const row of [...result.appointments, ...result.upcoming]) {
          expect(['done', 'cancelled']).not.toContain(row.job!.stageGroup)
        }
      }),
    )
  })

  it('does not change the lists it was given', () => {
    const lists = {
      appointments: [visit('a1', 'j1')],
      upcoming: [visit('a2', 'j1')],
      overdue: [job('j1')],
      dueSoon: [job('j1')],
      doneUnpaid: [],
    }
    const copy = structuredClone(lists)
    arrangeToday(lists)
    expect(lists).toEqual(copy)
  })
})

describe('isVisitOn', () => {
  const at = (date: string, hour = 0, minute = 0) =>
    sofiaTimeToUtc(date, hour, minute)
  const days = ['2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10']
  const daysOf = (item: { start: number; end?: number }) =>
    days.filter((date) => isVisitOn(item, date))

  it('is only its start day without an end', () => {
    expect(daysOf({ start: at('2026-10-08', 23, 59) })).toEqual(['2026-10-08'])
    expect(daysOf({ start: at('2026-10-08') })).toEqual(['2026-10-08'])
  })

  it('is every day of a stretch, all-day or timed, and none after it', () => {
    const end = at('2026-10-09', 23, 59)
    const both = ['2026-10-08', '2026-10-09']
    expect(daysOf({ start: at('2026-10-08'), end })).toEqual(both)
    expect(daysOf({ start: at('2026-10-08', 14), end })).toEqual(both)
  })

  it('past midnight is on the next day too, up to midnight is not', () => {
    const start = at('2026-10-08', 22)
    expect(daysOf({ start, end: at('2026-10-09', 0, 30) })).toEqual([
      '2026-10-08',
      '2026-10-09',
    ])
    expect(daysOf({ start, end: at('2026-10-09') })).toEqual(['2026-10-08'])
  })

  it('counts Sofia days across the clock change', () => {
    // 25 October 2026 has 25 hours.
    const weekend = { start: at('2026-10-24'), end: at('2026-10-25', 23, 59) }
    expect(
      ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26'].filter((date) =>
        isVisitOn(weekend, date),
      ),
    ).toEqual(['2026-10-24', '2026-10-25'])
  })
})

describe('lateJobCount', () => {
  const TODAY = '2026-10-08'
  const dated = (
    id: string,
    dueDate: string | undefined,
    stageGroup: StageGroup = 'in_progress',
  ) => ({ _id: id, stageGroup, dueDate })
  const visitOf = (id: string, booked: ReturnType<typeof dated>) => ({
    id,
    job: booked,
  })
  const none = { appointments: [], upcoming: [], overdue: [] }

  it('is zero when nothing is late', () => {
    expect(lateJobCount(none, TODAY)).toBe(0)
    expect(
      lateJobCount(
        {
          ...none,
          overdue: [],
          appointments: [visitOf('a', dated('j1', TODAY))],
        },
        TODAY,
      ),
    ).toBe(0)
  })

  it('counts a late job listed under a visit, which the overdue list leaves out', () => {
    const arranged = arrangeToday({
      appointments: [visitOf('a1', dated('late', '2026-10-02'))],
      upcoming: [],
      overdue: [dated('late', '2026-10-02'), dated('other', '2026-10-03')],
      dueSoon: [],
      doneUnpaid: [],
    })
    expect(arranged.overdue.map((row) => row._id)).toEqual(['other'])
    expect(lateJobCount(arranged, TODAY)).toBe(2)
    // The list behind the count: the overdue list first, then the late jobs
    // found under visits, each once.
    expect(lateJobs(arranged, TODAY).map((row) => row._id)).toEqual([
      'other',
      'late',
    ])
  })

  it('counts a job with several visits once', () => {
    const late = dated('late', '2026-10-02')
    expect(
      lateJobCount(
        {
          ...none,
          appointments: [visitOf('a1', late), visitOf('a2', late)],
          upcoming: [visitOf('a3', late)],
          overdue: [late],
        },
        TODAY,
      ),
    ).toBe(1)
  })

  it('does not count a job that is due today, undated, Done or Cancelled', () => {
    expect(
      lateJobCount(
        {
          ...none,
          appointments: [
            visitOf('a1', dated('today', TODAY)),
            visitOf('a2', dated('undated', undefined)),
            visitOf('a3', dated('done', '2026-10-01', 'done')),
            visitOf('a4', dated('cancelled', '2026-10-01', 'cancelled')),
            {},
          ],
        },
        TODAY,
      ),
    ).toBe(0)
  })
})

describe('todayQueue', () => {
  const HOUR = 60 * 60 * 1000
  const NOW = Date.UTC(2026, 9, 10, 11, 0) // 14:00 in Sofia
  const at = (hoursFromNow: number, extra: Partial<QueueVisitInput> = {}) => ({
    start: NOW + hoursFromNow * HOUR,
    allDay: false,
    job: job(`job-at-${hoursFromNow}`),
    ...extra,
  })
  type QueueVisitInput = {
    start: number
    end?: number
    allDay: boolean
    doneAt?: number
    job?: TodayJob
  }
  type QueueReminderInput = { _id: string; date: string }
  const lists = {
    appointments: [] as QueueVisitInput[],
    overdue: [] as Array<TodayJob>,
    dueSoon: [] as Array<TodayJob>,
    doneUnpaid: [] as Array<TodayJob>,
    reminders: [] as QueueReminderInput[],
  }
  const TODAY = '2026-10-10'
  const keys = (
    queue: ReturnType<
      typeof todayQueue<QueueVisitInput, TodayJob, QueueReminderInput>
    >,
  ) =>
    [queue.first, ...queue.rest].map((entry) =>
      entry === undefined
        ? 'none'
        : entry.kind === 'visit'
          ? `visit:${entry.visit.job?._id}`
          : entry.kind === 'job'
            ? `${entry.reason}:${entry.job._id}`
            : `${entry.late ? 'late-reminder' : 'reminder'}:${entry.reminder._id}`,
    )

  it('is empty when nothing waits', () => {
    const queue = todayQueue(lists, TODAY, NOW)
    expect(queue.first).toBeUndefined()
    expect(queue.rest).toEqual([])
  })

  it('leads with the next visit today that is not over', () => {
    const queue = todayQueue(
      {
        ...lists,
        appointments: [at(-3), at(1)],
        overdue: [job('late')],
      },
      TODAY,
      NOW,
    )
    expect(queue.first).toMatchObject({
      kind: 'visit',
      visit: { start: NOW + HOUR },
    })
    expect(keys(queue)).toEqual([
      'visit:job-at-1',
      'visit:job-at--3',
      'late:late',
    ])
  })

  it('counts a visit as current for an hour after it starts, or until its end', () => {
    const started = todayQueue(
      { ...lists, appointments: [at(-0.5)], overdue: [job('late')] },
      TODAY,
      NOW,
    )
    expect(started.first?.kind).toBe('visit')
    const ended = todayQueue(
      {
        ...lists,
        appointments: [at(-0.5, { end: NOW - 0.25 * HOUR })],
        overdue: [job('late')],
      },
      TODAY,
      NOW,
    )
    expect(ended.first).toMatchObject({ kind: 'job', reason: 'late' })
  })

  it('treats a done visit as over, and an all-day visit as current all day', () => {
    const queue = todayQueue(
      {
        ...lists,
        appointments: [at(1, { doneAt: NOW }), at(-6, { allDay: true })],
      },
      TODAY,
      NOW,
    )
    expect(queue.first).toMatchObject({
      kind: 'visit',
      visit: { allDay: true },
    })
  })

  it('a visit running since yesterday is current until its end', () => {
    const lead = (end: number) =>
      todayQueue(
        {
          ...lists,
          appointments: [at(-20, { end: NOW + end * HOUR }), at(1)],
        },
        TODAY,
        NOW,
      ).first
    expect(lead(3)).toMatchObject({ visit: { start: NOW - 20 * HOUR } })
    expect(lead(-13)).toMatchObject({ visit: { start: NOW + HOUR } })
  })

  it('without a current visit, leads with what is late, then due soon, reminders and unpaid', () => {
    const queue = todayQueue(
      {
        ...lists,
        appointments: [at(-4)],
        overdue: [job('o1')],
        dueSoon: [job('s1')],
        doneUnpaid: [job('u1', 'done')],
        reminders: [
          { _id: 'r-due', date: TODAY },
          { _id: 'r-late', date: '2026-10-01' },
        ],
      },
      TODAY,
      NOW,
    )
    expect(keys(queue)).toEqual([
      'late-reminder:r-late',
      'visit:job-at--4',
      'late:o1',
      'soon:s1',
      'reminder:r-due',
      'unpaid:u1',
    ])
  })

  it('leaves out a visit with no job', () => {
    const queue = todayQueue(
      { ...lists, appointments: [at(1, { job: undefined })] },
      TODAY,
      NOW,
    )
    expect(queue.first).toBeUndefined()
  })

  it('only past visits: the first of them leads', () => {
    const queue = todayQueue(
      { ...lists, appointments: [at(-5), at(-3)] },
      TODAY,
      NOW,
    )
    expect(keys(queue)).toEqual(['visit:job-at--5', 'visit:job-at--3'])
  })

  it('lists every entry once, whatever the input', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -12, max: 10 }), { maxLength: 5 }),
        fc.array(fc.boolean(), { maxLength: 4 }),
        fc.nat({ max: 3 }),
        (hours, lateFlags, unpaid) => {
          const appointments = hours.map((h, index) =>
            at(h, { job: job(`v${index}`) }),
          )
          const reminders = lateFlags.map((late, index) => ({
            _id: `r${index}`,
            date: late ? '2026-10-01' : TODAY,
          }))
          const doneUnpaid = Array.from({ length: unpaid }, (_, index) =>
            job(`u${index}`, 'done'),
          )
          const queue = todayQueue(
            { ...lists, appointments, reminders, doneUnpaid },
            TODAY,
            NOW,
          )
          const all = keys(queue)
          expect(new Set(all).size).toBe(all.length)
          expect(all.filter((key) => key !== 'none')).toHaveLength(
            appointments.length + reminders.length + doneUnpaid.length,
          )
        },
      ),
    )
  })
})
