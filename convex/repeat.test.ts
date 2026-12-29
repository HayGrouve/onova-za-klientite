// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { clockInSofia, dateInSofia, sofiaTimeToUtc } from '../shared/dates'
import { REPEAT_CHOICES, nextJobDate } from '../shared/repeat'
import {
  OWNER,
  STRANGER,
  addMember,
  expectCachesFresh,
  getDoc,
  setupBusiness,
  setupConvex,
} from './test.setup'

async function weeklyJob() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const clientId = await b.owner.mutation(api.clients.create, {
    businessId: b.businessId,
    name: 'Офис',
  })
  const { jobId } = await b.owner.mutation(api.newJob.save, {
    businessId: b.businessId,
    client: { kind: 'existing', clientId },
    title: 'Почистване',
    typedPriceCents: 6000,
    when: { date: '2026-10-07', time: { hour: 8, minute: 30 } },
  })
  await b.owner.mutation(api.jobs.setRepeat, {
    businessId: b.businessId,
    jobId,
    every: 1,
    unit: 'week',
  })
  return { t, ...b, clientId, jobId }
}

describe('cancelling a repeating job (D152)', () => {
  const count = async (t: Awaited<ReturnType<typeof weeklyJob>>['t']) =>
    (await t.run((ctx) => ctx.db.query('jobs').collect())).length

  it('only this one: the series makes its next job as before', async () => {
    const { t, owner, businessId, jobId } = await weeklyJob()
    const args = { businessId, jobId }
    expect(await owner.query(api.jobs.repeats, args)).toBe(true)
    await owner.mutation(api.jobs.cancel, args)
    expect(await owner.query(api.jobs.repeats, args)).toBe(true)
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    expect(await count(t)).toBe(2)
  })

  it.each(['cancel', 'changeStage'] as const)(
    'the whole series, through %s: no job after it',
    async (way) => {
      const { t, owner, businessId, jobId, stage } = await weeklyJob()
      const args = { businessId, jobId, endSeries: true }
      if (way === 'cancel') await owner.mutation(api.jobs.cancel, args)
      else {
        await owner.mutation(api.jobs.changeStage, {
          ...args,
          stageId: stage('cancelled'),
        })
      }
      expect((await getDoc(t, 'jobs', jobId)).stageGroup).toBe('cancelled')
      expect(await owner.query(api.jobs.repeats, { businessId, jobId })).toBe(
        false,
      )
      await t.mutation(internal.repeat.run, { today: '2026-10-07' })
      expect(await count(t)).toBe(1)
    },
  )

  it('ends the series from a job that has its next one already, which stays', async () => {
    const { t, owner, businessId, jobId } = await weeklyJob()
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    await owner.mutation(api.jobs.cancel, {
      businessId,
      jobId,
      endSeries: true,
    })
    await t.mutation(internal.repeat.run, { today: '2026-10-14' })
    expect(await count(t)).toBe(2)
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
    expect((await getDoc(t, 'jobs', nextId)).stageGroup).toBe('new')
  })

  it('the undo brings the series back as it was', async () => {
    const { t, owner, businessId, jobId, stage } = await weeklyJob()
    const before = await getDoc(t, 'jobs', jobId)
    await owner.mutation(api.jobs.cancel, {
      businessId,
      jobId,
      endSeries: true,
    })
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: stage('new'),
      resumeSeries: true,
    })
    const after = await getDoc(t, 'jobs', jobId)
    expect(after.repeat).toEqual(before.repeat)
    expect(after.nextRepeatOn).toBe(before.nextRepeatOn)
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    expect(await count(t)).toBe(2)
  })

  it('a move that is not a cancel never ends it', async () => {
    const { owner, businessId, jobId, stage } = await weeklyJob()
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: stage('done'),
      endSeries: true,
    })
    expect(await owner.query(api.jobs.repeats, { businessId, jobId })).toBe(
      true,
    )
  })
})

describe('stopping a series that went on (D141)', () => {
  /** A weekly series of three jobs: 7, 14 and 21 October. */
  async function threeJobs() {
    const s = await weeklyJob()
    await s.t.mutation(internal.repeat.run, { today: '2026-10-07' })
    await s.t.mutation(internal.repeat.run, { today: '2026-10-14' })
    const secondId = (await getDoc(s.t, 'jobs', s.jobId)).repeat!.nextJobId!
    const thirdId = (await getDoc(s.t, 'jobs', secondId)).repeat!.nextJobId!
    const page = (jobId: Id<'jobs'>) =>
      s.owner.query(api.jobs.get, { businessId: s.businessId, jobId })
    const stop = (jobId: Id<'jobs'>) =>
      s.owner.mutation(api.jobs.stopRepeat, {
        businessId: s.businessId,
        jobId,
      })
    const stops = async () =>
      (await s.t.run((ctx) => ctx.db.query('activity').collect()))
        .filter((event) => event.type === 'job.repeatStopped')
        .map((event) => event.jobId)
    const jobCount = async () =>
      (await s.t.run((ctx) => ctx.db.query('jobs').collect())).length
    return { ...s, secondId, thirdId, page, stop, stops, jobCount }
  }

  it.each(['jobId', 'secondId', 'thirdId'] as const)(
    'from %s: no later job is made, and every job of it says so',
    async (from) => {
      const s = await threeJobs()
      const { jobId, secondId, thirdId } = s
      for (const id of [jobId, secondId]) {
        expect((await s.page(id)).series).toEqual({
          lastJobId: thirdId,
          repeat: { every: 1, unit: 'week' },
        })
      }
      await s.stop(s[from])
      expect(
        await s.t.mutation(internal.repeat.run, { today: '2026-12-31' }),
      ).toBe(0)
      expect(await s.jobCount()).toBe(3)
      const last = await getDoc(s.t, 'jobs', thirdId)
      expect(last.nextRepeatOn).toBeUndefined()
      expect(last.repeat!.stoppedAt).toBeDefined()
      for (const id of [jobId, secondId]) {
        expect((await s.page(id)).series).toEqual({
          lastJobId: thirdId,
          repeat: null,
        })
      }
      expect((await s.page(thirdId)).series).toBeNull()
      // One line in the history, where the person pressed it.
      expect(await s.stops()).toEqual([s[from]])
    },
  )

  it('again, from any of its jobs, changes nothing', async () => {
    const s = await threeJobs()
    await s.stop(s.secondId)
    const before = await s.t.run((ctx) => ctx.db.query('jobs').collect())
    for (const id of [s.jobId, s.secondId, s.thirdId]) await s.stop(id)
    expect(await s.t.run((ctx) => ctx.db.query('jobs').collect())).toEqual(
      before,
    )
    expect(await s.stops()).toEqual([s.secondId])
  })

  it('ends a series the old "stop" left going on', async () => {
    const s = await threeJobs()
    // What stopping an older job used to write: that job alone.
    await s.t.run(async (ctx) => {
      const job = (await ctx.db.get('jobs', s.jobId))!
      await ctx.db.patch('jobs', s.jobId, {
        repeat: { ...job.repeat!, stoppedAt: 1 },
      })
    })
    expect((await s.page(s.jobId)).series!.repeat).not.toBeNull()
    await s.stop(s.jobId)
    expect(
      await s.t.mutation(internal.repeat.run, { today: '2026-12-31' }),
    ).toBe(0)
    expect(await s.jobCount()).toBe(3)
    expect(await s.stops()).toEqual([s.jobId])
  })

  it('turned on again from an older job, it goes on after its last one', async () => {
    const s = await threeJobs()
    await s.stop(s.jobId)
    await s.owner.mutation(api.jobs.setRepeat, {
      businessId: s.businessId,
      jobId: s.jobId,
      every: 2,
      unit: 'week',
    })
    expect((await s.page(s.jobId)).series!.repeat).toEqual({
      every: 2,
      unit: 'week',
    })
    expect((await getDoc(s.t, 'jobs', s.thirdId)).nextRepeatOn).toBe(
      '2026-10-21',
    )
    expect(
      await s.t.mutation(internal.repeat.run, { today: '2026-10-21' }),
    ).toBe(1)
    expect(await s.jobCount()).toBe(4)
    const fourthId = (await getDoc(s.t, 'jobs', s.thirdId)).repeat!.nextJobId!
    expect((await getDoc(s.t, 'jobs', fourthId)).nextRepeatOn).toBe(
      '2026-11-04',
    )
  })

  it('ends at a next job that is missing, another business’s, or already seen', async () => {
    const s = await threeJobs()
    const link = (jobId: Id<'jobs'>, nextJobId: Id<'jobs'>) =>
      s.t.run(async (ctx) => {
        const { repeat } = (await ctx.db.get('jobs', jobId))!
        await ctx.db.patch('jobs', jobId, {
          repeat: { every: 1, unit: 'week', ...repeat, nextJobId },
        })
      })
    // A circle: 1 → 2 → 3 → 1.
    await link(s.thirdId, s.jobId)
    expect((await s.page(s.jobId)).series!.lastJobId).toBe(s.thirdId)
    await s.stop(s.jobId)
    // Another business's job is neither stopped nor named.
    const other = await setupBusiness(s.t, STRANGER)
    const theirs = await other.owner.mutation(api.jobs.create, {
      businessId: other.businessId,
      clientId: other.noClientId,
      title: 'Чужда',
      dueDate: '2026-10-07',
    })
    await other.owner.mutation(api.jobs.setRepeat, {
      businessId: other.businessId,
      jobId: theirs,
      every: 1,
      unit: 'week',
    })
    await link(s.secondId, theirs)
    expect((await s.page(s.jobId)).series!.lastJobId).toBe(s.secondId)
    await s.stop(s.jobId)
    expect((await getDoc(s.t, 'jobs', theirs)).nextRepeatOn).toBe('2026-10-07')
    // A job that is gone.
    await s.t.run((ctx) => ctx.db.delete('jobs', theirs))
    await s.stop(s.jobId)
    expect((await s.page(s.jobId)).series!.lastJobId).toBe(s.secondId)
  })

  it('never says stopped when the end is too far to reach', async () => {
    const s = await weeklyJob()
    // 520 jobs is ten years of weekly visits.
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...job } = (await ctx.db.get(
        'jobs',
        s.jobId,
      ))!
      let nextJobId: Id<'jobs'> | undefined
      for (let i = 0; i < 520; i++) {
        nextJobId = await ctx.db.insert('jobs', {
          ...job,
          nextRepeatOn: nextJobId ? undefined : '2036-10-01',
          repeat: { every: 1, unit: 'week', nextJobId },
        })
      }
      await ctx.db.patch('jobs', _id, {
        repeat: { every: 1, unit: 'week', nextJobId },
        nextRepeatOn: undefined,
      })
    })
    const args = { businessId: s.businessId, jobId: s.jobId }
    await expect(s.owner.mutation(api.jobs.stopRepeat, args)).rejects.toThrow(
      /too long/,
    )
    // The page still opens, without the state it could not read.
    expect((await s.owner.query(api.jobs.get, args)).series).toBeNull()
    // From the job after it the end is in reach.
    const next = (await getDoc(s.t, 'jobs', s.jobId)).repeat!.nextJobId!
    await s.owner.mutation(api.jobs.stopRepeat, { ...args, jobId: next })
    expect(
      await s.t.mutation(internal.repeat.run, { today: '2036-10-01' }),
    ).toBe(0)
  })
})

describe('the length of a visit (D141)', () => {
  type Clock = { hour: number; minute: number }
  type Slot = { date: string; time?: Clock; endDate?: string; endTime?: Clock }
  const at = (hour: number, minute = 0): Clock => ({ hour, minute })

  /** The next visit of a job with this one, made on its day. */
  async function nextVisit(slot: Slot, every: number, unit: 'week' | 'month') {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Монтаж',
    })
    await owner.mutation(api.appointments.add, { businessId, jobId, ...slot })
    await owner.mutation(api.jobs.setRepeat, { businessId, jobId, every, unit })
    await t.mutation(internal.repeat.run, { today: slot.date })
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
    const [visit] = await t.run((ctx) =>
      ctx.db
        .query('appointments')
        .withIndex('by_job', (q) => q.eq('jobId', nextId))
        .collect(),
    )
    const read = (ms: number) => {
      const { hour, minute } = clockInSofia(ms)
      return `${dateInSofia(ms)} ${hour}:${String(minute).padStart(2, '0')}`
    }
    return [read(visit.start), visit.end && read(visit.end)]
  }

  it.each<[string, Slot, number, 'week' | 'month', [string, string]]>([
    [
      'two whole days, into winter time',
      { date: '2026-10-17', endDate: '2026-10-18' },
      1,
      'week',
      ['2026-10-24 0:00', '2026-10-25 23:59'],
    ],
    [
      'two whole days, out of the change itself',
      { date: '2026-10-24', endDate: '2026-10-25' },
      1,
      'week',
      ['2026-10-31 0:00', '2026-11-01 23:59'],
    ],
    [
      'two whole days, into summer time',
      { date: '2026-03-21', endDate: '2026-03-22' },
      1,
      'week',
      ['2026-03-28 0:00', '2026-03-29 23:59'],
    ],
    [
      'two whole days, out of the spring change',
      { date: '2026-03-28', endDate: '2026-03-29' },
      1,
      'week',
      ['2026-04-04 0:00', '2026-04-05 23:59'],
    ],
    [
      'a timed visit over midnight, into winter time',
      {
        date: '2026-10-17',
        time: at(22),
        endDate: '2026-10-18',
        endTime: at(6, 30),
      },
      1,
      'week',
      ['2026-10-24 22:00', '2026-10-25 6:30'],
    ],
    [
      'a timed visit over midnight, into summer time',
      {
        date: '2026-03-21',
        time: at(22),
        endDate: '2026-03-22',
        endTime: at(6, 30),
      },
      1,
      'week',
      ['2026-03-28 22:00', '2026-03-29 6:30'],
    ],
    [
      'a timed visit on one day',
      { date: '2026-10-21', time: at(8, 30), endTime: at(10) },
      1,
      'week',
      ['2026-10-28 8:30', '2026-10-28 10:00'],
    ],
    [
      'over the end of a month, into a short one',
      { date: '2026-01-31', endDate: '2026-02-01' },
      1,
      'month',
      ['2026-02-28 0:00', '2026-03-01 23:59'],
    ],
    [
      'over midnight at the end of a month',
      {
        date: '2026-08-31',
        time: at(20),
        endDate: '2026-09-01',
        endTime: at(2),
      },
      2,
      'month',
      ['2026-10-31 20:00', '2026-11-01 2:00'],
    ],
    [
      'an end in the hour that spring skips never lands before the start',
      { date: '2026-03-22', time: at(3, 30), endTime: at(4) },
      1,
      'week',
      ['2026-03-29 4:30', '2026-03-29 5:00'],
    ],
  ])('%s', async (_name, slot, every, unit, expected) => {
    expect(await nextVisit(slot, every, unit)).toEqual(expected)
  })
})

describe('an item that moved to another client (D141)', () => {
  it('stays with the job it was on and is not on the next one', async () => {
    const { t, owner, businessId, clientId, jobId } = await weeklyJob()
    const [kept, moved] = await Promise.all(
      ['Офис', 'Склад'].map((name) =>
        owner.mutation(api.items.create, { businessId, clientId, name, jobId }),
      ),
    )
    const toClientId = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Нов собственик',
    })
    await owner.mutation(api.items.move, {
      businessId,
      itemId: moved,
      toClientId,
    })
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    const job = await getDoc(t, 'jobs', jobId)
    expect(job.itemIds).toEqual([kept, moved])
    const nextId = job.repeat!.nextJobId!
    expect((await getDoc(t, 'jobs', nextId)).itemIds).toEqual([kept])
    const links = await t.run((ctx) =>
      ctx.db
        .query('jobItems')
        .withIndex('by_job', (q) => q.eq('jobId', nextId))
        .collect(),
    )
    expect(links.map((link) => link.itemId)).toEqual([kept])
  })

  it('goes on with the items when the clients were merged', async () => {
    const { t, owner, businessId, clientId, jobId } = await weeklyJob()
    const itemId = await owner.mutation(api.items.create, {
      businessId,
      clientId,
      name: 'Офис',
      jobId,
    })
    const survivor = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Склад Груп',
    })
    await owner.mutation(api.clientsAdmin.merge, {
      businessId,
      fromId: clientId,
      intoId: survivor,
    })
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
    expect((await getDoc(t, 'jobs', nextId)).itemIds).toEqual([itemId])
  })
})

describe('a run with a lot to do (D131)', () => {
  /** `count` weekly jobs of one new business, all due on `dueDate`. */
  async function weeklyJobs(
    t: ReturnType<typeof setupConvex>,
    identity: typeof OWNER,
    count: number,
    dueDate: string,
  ) {
    const b = await setupBusiness(t, identity)
    for (let i = 0; i < count; i++) {
      const jobId = await b.owner.mutation(api.jobs.create, {
        businessId: b.businessId,
        clientId: b.noClientId,
        title: `Почистване ${i}`,
        dueDate,
      })
      await b.owner.mutation(api.jobs.setRepeat, {
        businessId: b.businessId,
        jobId,
        every: 1,
        unit: 'week',
      })
    }
    const jobs = () =>
      t.run((ctx) =>
        ctx.db
          .query('jobs')
          .withIndex('by_business', (q) => q.eq('businessId', b.businessId))
          .collect(),
      )
    return { ...b, jobs }
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('goes on until every business has its jobs, on the same night', async () => {
    const t = setupConvex()
    const busy = await weeklyJobs(t, OWNER, 60, '2025-10-07')
    const other = await weeklyJobs(t, STRANGER, 1, '2026-10-07')
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await other.jobs()).map((job) => job.dueDate)).toEqual([
      '2026-10-07',
      '2026-10-14',
    ])
    // Each series left a year behind gets one job, dated ahead, not 52.
    const jobs = await busy.jobs()
    expect(jobs).toHaveLength(120)
    expect(jobs.slice(60).every((job) => job.dueDate === '2026-10-13')).toBe(
      true,
    )
    await t.mutation(internal.repeat.run, { today: '2026-10-08' })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await busy.jobs()).toHaveLength(120)
    await expectCachesFresh(t)
  })

  it('ends even when a full page of jobs cannot go on', async () => {
    const t = setupConvex()
    const stuck = await weeklyJobs(t, OWNER, 60, '2026-10-07')
    const other = await weeklyJobs(t, STRANGER, 1, '2026-10-07')
    // With no stage to start in, a series waits where it is.
    await t.run(async (ctx) => {
      for (const stage of stuck.stages) await ctx.db.delete('stages', stage._id)
    })
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await stuck.jobs()).toHaveLength(60)
    expect(await other.jobs()).toHaveLength(2)
  })
})

describe('repeat (Q6)', () => {
  it('when the job’s date arrives, the next job is created one interval later', async () => {
    const { t, jobId } = await weeklyJob()
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBe('2026-10-07')
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-06' })).toBe(
      0,
    )
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      1,
    )

    const first = await getDoc(t, 'jobs', jobId)
    const nextId = first.repeat!.nextJobId!
    const next = await getDoc(t, 'jobs', nextId)
    expect(next.title).toBe('Почистване')
    expect(next.priceCents).toBe(6000)
    expect(next.stageGroup).toBe('new')
    expect(next.seriesId).toBe(jobId)
    expect(next.nextRepeatOn).toBe('2026-10-14')
    const appointment = (
      await t.run((ctx) =>
        ctx.db
          .query('appointments')
          .withIndex('by_job', (q) => q.eq('jobId', nextId))
          .collect(),
      )
    )[0]
    expect(appointment.start).toBe(sofiaTimeToUtc('2026-10-14', 8, 30))
    await expectCachesFresh(t)
  })

  it('is idempotent: running twice creates one job', async () => {
    const { t } = await weeklyJob()
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toHaveLength(2)
  })

  it('keeps the wall-clock time across the daylight saving change', async () => {
    const { t } = await weeklyJob()
    // 21 Oct → 28 Oct crosses the 25 Oct changeover.
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    await t.mutation(internal.repeat.run, { today: '2026-10-14' })
    await t.mutation(internal.repeat.run, { today: '2026-10-21' })
    const starts = (
      await t.run((ctx) => ctx.db.query('appointments').collect())
    )
      .map((item) => item.start)
      .sort()
    expect(starts.at(-1)).toBe(sofiaTimeToUtc('2026-10-28', 8, 30))
  })

  it('stop repeating ends the series', async () => {
    const { t, owner, businessId, jobId } = await weeklyJob()
    await owner.mutation(api.jobs.stopRepeat, { businessId, jobId })
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-30' })).toBe(
      0,
    )
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBeUndefined()
  })

  it('a job without a date cannot repeat', async () => {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'x',
    })
    await expect(
      owner.mutation(api.jobs.setRepeat, {
        businessId,
        jobId,
        every: 1,
        unit: 'month',
      }),
    ).rejects.toThrow(/job.noDate/)
  })

  it('a monthly due date moves by a month', async () => {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Абонамент',
      dueDate: '2026-01-31',
    })
    await owner.mutation(api.jobs.setRepeat, {
      businessId,
      jobId,
      every: 1,
      unit: 'month',
    })
    await t.mutation(internal.repeat.run, { today: '2026-02-01' })
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
    expect((await getDoc(t, 'jobs', nextId)).dueDate).toBe('2026-02-28')
  })

  it('a monthly series from the 31st goes back to the 31st after a short month', async () => {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const firstId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Абонамент',
      dueDate: '2026-01-31',
    })
    await owner.mutation(api.jobs.setRepeat, {
      businessId,
      jobId: firstId,
      every: 1,
      unit: 'month',
    })
    const expected = [
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
      '2026-06-30',
      '2026-07-31',
      '2026-08-31',
      '2026-09-30',
      '2026-10-31',
      '2026-11-30',
      '2026-12-31',
      '2027-01-31',
      '2027-02-28',
    ]
    let current = firstId
    let due = '2026-01-31'
    const seen: string[] = []
    for (const next of expected) {
      expect(await t.mutation(internal.repeat.run, { today: due })).toBe(1)
      const job = await getDoc(t, 'jobs', current)
      current = job.repeat!.nextJobId!
      const created = await getDoc(t, 'jobs', current)
      seen.push(created.dueDate!)
      // What the Job page promises for the next one is what the run creates.
      expect(created.nextRepeatOn).toBe(next)
      due = next
    }
    expect(seen).toEqual(expected)
  })

  it('a job someone moved to another day carries on from that day', async () => {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const firstId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Абонамент',
      dueDate: '2026-01-31',
    })
    await owner.mutation(api.jobs.setRepeat, {
      businessId,
      jobId: firstId,
      every: 1,
      unit: 'month',
    })
    await t.mutation(internal.repeat.run, { today: '2026-01-31' })
    const secondId = (await getDoc(t, 'jobs', firstId)).repeat!.nextJobId!
    // The February job is moved to the 10th: the series now follows the 10th.
    await owner.mutation(api.jobs.update, {
      businessId,
      jobId: secondId,
      dueDate: '2026-02-10',
    })
    await t.mutation(internal.repeat.run, { today: '2026-02-10' })
    const thirdId = (await getDoc(t, 'jobs', secondId)).repeat!.nextJobId!
    expect((await getDoc(t, 'jobs', thirdId)).dueDate).toBe('2026-03-10')
  })

  it('stops retrying when the job’s creator and the owner are gone', async () => {
    const { t, jobId } = await weeklyJob()
    // The only member goes: nobody is left to create the next job as.
    await t.run(async (ctx) => {
      const job = (await ctx.db.get('jobs', jobId))!
      await ctx.db.delete('memberships', job.createdBy)
    })
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      0,
    )
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBeUndefined()
    // The run no longer finds it.
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-08' })).toBe(
      0,
    )
  })

  it('carries on as the owner when the creator is gone', async () => {
    const { t, owner, businessId, clientId, ...b } = await weeklyJob()
    const { member: manager, membershipId } = await addMember(
      t,
      { owner, businessId, ...b },
      'manager',
    )
    const { jobId } = await manager.mutation(api.newJob.save, {
      businessId,
      client: { kind: 'existing', clientId },
      title: 'От управител',
      when: { date: '2026-10-07' },
    })
    await manager.mutation(api.jobs.setRepeat, {
      businessId,
      jobId,
      every: 1,
      unit: 'week',
    })
    await t.run(async (ctx) => ctx.db.delete('memberships', membershipId))
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId
    expect(nextId).toBeDefined()
    const next = await getDoc(t, 'jobs', nextId!)
    const owners = await t.run((ctx) =>
      ctx.db
        .query('memberships')
        .collect()
        .then((rows) => rows.filter((row) => row.role === 'owner')),
    )
    expect(next.createdBy).toBe(owners[0]._id)
    expect(next.nextRepeatOn).toBe('2026-10-14')
  })

  it('carries on as the owner when the creator is deactivated', async () => {
    const { t, owner, businessId, clientId, ...b } = await weeklyJob()
    const { member: manager, membershipId } = await addMember(
      t,
      { owner, businessId, ...b },
      'manager',
    )
    const { jobId } = await manager.mutation(api.newJob.save, {
      businessId,
      client: { kind: 'existing', clientId },
      title: 'От управител',
      when: { date: '2026-10-07' },
    })
    await manager.mutation(api.jobs.setRepeat, {
      businessId,
      jobId,
      every: 1,
      unit: 'week',
    })
    await t.run((ctx) =>
      ctx.db.patch('memberships', membershipId, { deactivatedAt: Date.now() }),
    )
    await t.mutation(internal.repeat.run, { today: '2026-10-07' })
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId
    expect(nextId).toBeDefined()
    const next = await getDoc(t, 'jobs', nextId!)
    const creator = await getDoc(t, 'memberships', next.createdBy)
    expect(creator.role).toBe('owner')
    expect(creator.deactivatedAt).toBeUndefined()
  })

  it('stops the series of an anonymized client: no job, no more retries', async () => {
    const { t, owner, businessId, clientId, jobId } = await weeklyJob()
    // Anonymize clears the date the run looks for.
    await owner.mutation(api.clientsAdmin.anonymize, { businessId, clientId })
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBeUndefined()
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      0,
    )
    expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toHaveLength(1)
  })

  it('does not create a job on a client anonymized after the date was set', async () => {
    const { t, jobId, clientId } = await weeklyJob()
    // A stale date (set again after anonymize, or a race): the run still refuses.
    await t.run((ctx) =>
      ctx.db.patch('clients', clientId, { anonymizedAt: Date.now() }),
    )
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      0,
    )
    const job = await getDoc(t, 'jobs', jobId)
    expect(job.nextRepeatOn).toBeUndefined()
    expect(job.repeat!.nextJobId).toBeUndefined()
    expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toHaveLength(1)
  })

  it('continues on the survivor when the job’s client was merged into another', async () => {
    const { t, owner, businessId, clientId, jobId } = await weeklyJob()
    const survivor = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Склад Груп',
    })
    await t.run((ctx) =>
      ctx.db.patch('clients', clientId, { mergedIntoId: survivor }),
    )
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      1,
    )
    const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
    const next = await getDoc(t, 'jobs', nextId)
    expect(next.clientId).toBe(survivor)
    expect(next.searchText).toContain('sklad')
    const appointments = await t.run((ctx) =>
      ctx.db
        .query('appointments')
        .withIndex('by_job', (q) => q.eq('jobId', nextId))
        .collect(),
    )
    expect(appointments.map((row) => row.clientId)).toEqual([survivor])
    await expectCachesFresh(t)
  })

  it('stops the series when the survivor of a merge was anonymized', async () => {
    const { t, owner, businessId, clientId, jobId } = await weeklyJob()
    const survivor = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Склад Груп',
    })
    await t.run(async (ctx) => {
      await ctx.db.patch('clients', clientId, { mergedIntoId: survivor })
      await ctx.db.patch('clients', survivor, { anonymizedAt: Date.now() })
    })
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      0,
    )
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBeUndefined()
    expect(await t.run((ctx) => ctx.db.query('jobs').collect())).toHaveLength(1)
  })

  it.each(REPEAT_CHOICES)(
    'a due date repeats $key: the next job gets the date the screen shows',
    async ({ every, unit }) => {
      const t = setupConvex()
      const { owner, businessId, noClientId } = await setupBusiness(t)
      const jobId = await owner.mutation(api.jobs.create, {
        businessId,
        clientId: noClientId,
        title: 'Климатик',
        dueDate: '2026-10-07',
      })
      await owner.mutation(api.jobs.setRepeat, {
        businessId,
        jobId,
        every,
        unit,
      })
      const shown = nextJobDate(
        { appointments: [], dueDate: '2026-10-07' },
        { every, unit },
        '2026-10-07',
      )
      expect(
        await t.mutation(internal.repeat.run, { today: '2026-10-07' }),
      ).toBe(1)
      const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
      expect((await getDoc(t, 'jobs', nextId)).dueDate).toBe(shown)
    },
  )

  it.each(REPEAT_CHOICES)(
    'an appointment repeats $key: the next appointment is on the date the screen shows',
    async ({ every, unit }) => {
      const { t, owner, businessId, jobId } = await weeklyJob()
      await owner.mutation(api.jobs.setRepeat, {
        businessId,
        jobId,
        every,
        unit,
      })
      const appointments = await t.run((ctx) =>
        ctx.db
          .query('appointments')
          .withIndex('by_job', (q) => q.eq('jobId', jobId))
          .collect(),
      )
      const shown = nextJobDate({ appointments }, { every, unit }, '2026-10-07')
      await t.mutation(internal.repeat.run, { today: '2026-10-07' })
      const nextId = (await getDoc(t, 'jobs', jobId)).repeat!.nextJobId!
      const next = await t.run((ctx) =>
        ctx.db
          .query('appointments')
          .withIndex('by_job', (q) => q.eq('jobId', nextId))
          .collect(),
      )
      expect(next).toHaveLength(1)
      expect(dateInSofia(next[0].start)).toBe(shown)
    },
  )

  it('the date is the last appointment that is not cancelled, else the due date (D41)', async () => {
    const { t, owner, businessId, jobId } = await weeklyJob()
    const later = await owner.mutation(api.appointments.add, {
      businessId,
      jobId,
      date: '2026-10-09',
      time: { hour: 10, minute: 0 },
    })
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBe('2026-10-09')
    await owner.mutation(api.appointments.cancel, {
      businessId,
      appointmentId: later,
    })
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBe('2026-10-07')
  })

  it('changing the due date moves the day the next job is made', async () => {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Абонамент',
      dueDate: '2026-10-07',
    })
    await owner.mutation(api.jobs.setRepeat, {
      businessId,
      jobId,
      every: 1,
      unit: 'month',
    })
    await owner.mutation(api.jobs.update, {
      businessId,
      jobId,
      dueDate: '2026-10-20',
    })
    expect((await getDoc(t, 'jobs', jobId)).nextRepeatOn).toBe('2026-10-20')
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-07' })).toBe(
      0,
    )
    expect(await t.mutation(internal.repeat.run, { today: '2026-10-20' })).toBe(
      1,
    )
    // Taking the due date away leaves nothing to repeat from.
    const other = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Друг',
      dueDate: '2026-10-07',
    })
    await owner.mutation(api.jobs.setRepeat, {
      businessId,
      jobId: other,
      every: 1,
      unit: 'week',
    })
    await owner.mutation(api.jobs.update, {
      businessId,
      jobId: other,
      dueDate: null,
    })
    expect((await getDoc(t, 'jobs', other)).nextRepeatOn).toBeUndefined()
  })

  it('rejects a repeat that is not a whole number of weeks or months, up to 52', async () => {
    const t = setupConvex()
    const { owner, businessId, noClientId } = await setupBusiness(t)
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'x',
      dueDate: '2026-10-07',
    })
    for (const every of [0, 53, 1.5]) {
      await expect(
        owner.mutation(api.jobs.setRepeat, {
          businessId,
          jobId,
          every,
          unit: 'month',
        }),
      ).rejects.toThrow(/invalid/)
    }
  })
})
