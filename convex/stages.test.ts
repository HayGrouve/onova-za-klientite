// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api, internal } from './_generated/api'
import { insertJob } from './lib/ledger'
import { STAGE_MOVE_PAGE } from './lib/stageMove'
import {
  expectCachesFresh,
  getDoc,
  lastActivity,
  setupBusiness,
  setupConvex,
} from './test.setup'
import type { TestConvex } from './test.setup'
import type { Id } from './_generated/dataModel'

async function withJob() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const jobId = await b.owner.mutation(api.jobs.create, {
    businessId: b.businessId,
    clientId: b.noClientId,
    title: 'Гардероб',
    typedPriceCents: 50000,
  })
  return { t, ...b, jobId }
}

describe('stages', () => {
  it('counts the jobs in each stage on their own, not in Settings', async () => {
    const { owner, businessId, stage } = await withJob()
    const counts = await owner.query(api.businesses.stageJobCounts, {
      businessId,
    })
    expect(counts.find((item) => item.stageId === stage('new'))?.jobCount).toBe(
      1,
    )
    expect(
      counts.find((item) => item.stageId === stage('done'))?.jobCount,
    ).toBe(0)
    const { stages } = await owner.query(api.businesses.settings, {
      businessId,
    })
    expect(Object.keys(stages[0])).not.toContain('jobCount')
  })

  it('a regrouped stage moves to the end of its new group', async () => {
    const { owner, businessId } = await withJob()
    const waiting = await owner.mutation(api.stages.add, {
      businessId,
      name: 'Чака час',
      group: 'new',
    })
    await owner.mutation(api.stages.update, {
      businessId,
      stageId: waiting,
      group: 'in_progress',
    })
    const { stages } = await owner.query(api.businesses.settings, {
      businessId,
    })
    const groups = stages.map((stage) => stage.group)
    expect(groups).toEqual(
      [...groups].sort(
        (a, b) =>
          ['new', 'in_progress', 'done', 'cancelled'].indexOf(a) -
          ['new', 'in_progress', 'done', 'cancelled'].indexOf(b),
      ),
    )
    const inProgress = stages.filter((stage) => stage.group === 'in_progress')
    expect(inProgress.at(-1)?._id).toBe(waiting)
  })

  it('a stage with jobs in it cannot be deleted until its jobs move', async () => {
    const { t, owner, businessId, stage, jobId } = await withJob()
    const extra = await owner.mutation(api.stages.add, {
      businessId,
      name: 'Чака части',
      group: 'new',
    })
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: extra,
    })
    await expect(
      owner.mutation(api.stages.remove, { businessId, stageId: extra }),
    ).rejects.toThrow(/stage.hasJobs/)
    await owner.mutation(api.stages.remove, {
      businessId,
      stageId: extra,
      moveJobsTo: stage('in_progress'),
    })
    const job = await getDoc(t, 'jobs', jobId)
    expect(job.stageId).toBe(stage('in_progress'))
    expect(job.stageGroup).toBe('in_progress')
    expect((await lastActivity(t)).type).toBe('stage.removed')
  })

  it('New, In progress and Done each keep at least one stage', async () => {
    const { owner, businessId, stage } = await withJob()
    for (const group of ['in_progress', 'done'] as const) {
      await expect(
        owner.mutation(api.stages.remove, {
          businessId,
          stageId: stage(group),
        }),
      ).rejects.toThrow(/stage.lastInGroup/)
      await expect(
        owner.mutation(api.stages.update, {
          businessId,
          stageId: stage(group),
          group: 'cancelled',
        }),
      ).rejects.toThrow(/stage.lastInGroup/)
    }
  })

  it('lists and money read stage groups: regrouping a stage moves its jobs with it', async () => {
    const { t, owner, businessId, jobId } = await withJob()
    const extra = await owner.mutation(api.stages.add, {
      businessId,
      name: 'Монтаж',
      group: 'in_progress',
    })
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: extra,
    })
    await owner.mutation(api.stages.update, {
      businessId,
      stageId: extra,
      group: 'cancelled',
    })
    const job = await getDoc(t, 'jobs', jobId)
    expect(job.stageGroup).toBe('cancelled')
    expect(job.owes).toBe(false)
    await expectCachesFresh(t)
  })

  it('renaming a stage keeps its jobs; a new stage lands at the end of its group', async () => {
    const { t, owner, businessId, stage, stages } = await withJob()
    await owner.mutation(api.stages.update, {
      businessId,
      stageId: stage('new'),
      name: 'Оглед',
    })
    expect((await getDoc(t, 'stages', stage('new'))).name).toBe('Оглед')
    const added = await owner.mutation(api.stages.add, {
      businessId,
      name: 'Изработка',
      group: 'in_progress',
    })
    const inProgress = stages.find((item) => item.group === 'in_progress')!
    expect((await getDoc(t, 'stages', added)).order).toBe(inProgress.order + 1)
  })

  it('reordering needs every stage exactly once', async () => {
    const { owner, businessId, stages } = await withJob()
    const ids = stages.map((item) => item._id)
    await owner.mutation(api.stages.reorder, {
      businessId,
      stageIds: [...ids].reverse(),
    })
    await expect(
      owner.mutation(api.stages.reorder, {
        businessId,
        stageIds: ids.slice(1),
      }),
    ).rejects.toThrow(/invalid/)
  })
})

describe('stage edge cases', () => {
  it('regrouping out of Cancelled drops the cancel reason', async () => {
    const { t, owner, businessId, jobId } = await withJob()
    const lost = await owner.mutation(api.stages.add, {
      businessId,
      name: 'Загубени',
      group: 'cancelled',
    })
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: lost,
      cancelReason: 'Скъпо',
    })
    await owner.mutation(api.stages.update, {
      businessId,
      stageId: lost,
      group: 'new',
    })
    expect((await getDoc(t, 'jobs', jobId)).cancelReason).toBeUndefined()
  })

  it('reordering rejects a repeated stage', async () => {
    const { owner, businessId, stages } = await withJob()
    const ids = stages.map((item) => item._id)
    await expect(
      owner.mutation(api.stages.reorder, {
        businessId,
        stageIds: [ids[0], ids[0], ...ids.slice(2)],
      }),
    ).rejects.toThrow(/invalid/)
  })
})

/** `count` jobs of 10 € in one stage, half of them assigned and one paid. */
async function fillStage(
  t: TestConvex,
  b: {
    businessId: Id<'businesses'>
    noClientId: Id<'clients'>
  },
  stageId: Id<'stages'>,
  count: number,
) {
  for (let from = 0; from < count; from += 50) {
    await t.run(async (ctx) => {
      const stage = (await ctx.db.get('stages', stageId))!
      const member = (await ctx.db.query('memberships').first())!
      for (let i = from; i < Math.min(count, from + 50); i++) {
        await insertJob(ctx, {
          businessId: b.businessId,
          clientId: b.noClientId,
          title: `Ремонт ${i}`,
          stageId,
          stageGroup: stage.group,
          stageChangedAt: 1,
          lines: [],
          typedPriceCents: 1000,
          itemIds: [],
          extra: {},
          assigneeIds: i % 2 ? [member._id] : [],
          source: 'manual',
          searchText: `ремонт ${i}`,
          createdBy: member._id,
        })
      }
    })
  }
}

/** A business under Convex's own limits, with a stage that holds many jobs. */
async function withFullStage(count: number, group: 'new' | 'done' = 'new') {
  const t = setupConvex(true)
  const b = await setupBusiness(t)
  const extra = await b.owner.mutation(api.stages.add, {
    businessId: b.businessId,
    name: 'Чака части',
    group,
  })
  await fillStage(t, b, extra, count)
  const jobs = async () => {
    // In pages: reading them all would itself go over a limit.
    const seen = { stages: new Map<string, number>(), groups: {} as object }
    const groups: Record<string, number> = {}
    let after = 0
    for (;;) {
      const page = await t.run((ctx) =>
        ctx.db
          .query('jobs')
          .withIndex('by_business', (q) =>
            q.eq('businessId', b.businessId).gt('_creationTime', after),
          )
          .take(300),
      )
      for (const job of page) {
        seen.stages.set(job.stageId, (seen.stages.get(job.stageId) ?? 0) + 1)
        groups[job.stageGroup] = (groups[job.stageGroup] ?? 0) + 1
      }
      if (page.length < 300) return { byStage: seen.stages, groups }
      after = page[page.length - 1]._creationTime
    }
  }
  const page = async () => {
    const stage = await getDoc(t, 'stages', extra)
    await t.mutation(internal.stages.continueMove, {
      stageId: extra,
      runId: stage.moving!.runId,
    })
  }
  return { t, ...b, extra, jobs, page }
}

describe('a stage with more jobs than one mutation can move (D156)', () => {
  const MANY = 620

  it('is deleted once every job is in the other stage', async () => {
    const { t, owner, businessId, stage, extra, jobs } =
      await withFullStage(MANY)
    const done = await owner.mutation(api.stages.remove, {
      businessId,
      stageId: extra,
      moveJobsTo: stage('done'),
    })
    expect(done).toBe(false)
    await t.finishAllScheduledFunctions(() => {})
    expect(await t.run((ctx) => ctx.db.get('stages', extra))).toBeNull()
    const after = await jobs()
    expect(after.byStage).toEqual(new Map([[stage('done'), MANY]]))
    expect(after.groups).toEqual({ done: MANY })
    const removed = await lastActivity(t)
    expect(removed.type).toBe('stage.removed')
    expect(await owner.query(api.stages.moving, { businessId })).toEqual([])
    const { counts } = await owner.query(api.jobs.list, { businessId })
    expect(counts).toMatchObject({ new: 0, done: MANY })
  }, 60_000)

  it('takes all its jobs with it to another group', async () => {
    const { t, owner, businessId, extra, jobs } = await withFullStage(MANY)
    const done = await owner.mutation(api.stages.update, {
      businessId,
      stageId: extra,
      group: 'done',
    })
    expect(done).toBe(false)
    await t.finishAllScheduledFunctions(() => {})
    const after = await jobs()
    expect(after.byStage).toEqual(new Map([[extra, MANY]]))
    expect(after.groups).toEqual({ done: MANY })
    expect((await getDoc(t, 'stages', extra)).moving).toBeUndefined()
    const { counts } = await owner.query(api.jobs.list, { businessId })
    expect(counts).toMatchObject({ new: 0, done: MANY })
    // They all reached Done with the change, however long the pages took.
    const doneAt = await t.run(async (ctx) => {
      const some = await ctx.db.query('jobs').take(100)
      return some.map((job) => job.doneAt)
    })
    expect(new Set(doneAt).size).toBe(1)
  }, 60_000)

  it('says so until the last page, and is never shown as done before it', async () => {
    const { t, owner, businessId, stage, extra, page } = await withFullStage(
      2 * STAGE_MOVE_PAGE,
    )
    await owner.mutation(api.stages.remove, {
      businessId,
      stageId: extra,
      moveJobsTo: stage('done'),
    })
    const shown = async () => {
      const settings = await owner.query(api.businesses.settings, {
        businessId,
      })
      return settings.stages.find((item) => item._id === extra)
    }
    expect((await shown())?.moving?.toId).toBe(stage('done'))
    expect(await owner.query(api.stages.moving, { businessId })).toEqual([
      'Чака части',
    ])
    expect((await lastActivity(t)).type).toBe('job.stageChanged')
    await expectCachesFresh(t)
    await page()
    // The page was full, so whether anything is left isn't known yet.
    expect((await shown())?.moving).toBeDefined()
    await page()
    expect(await shown()).toBeUndefined()
    expect((await lastActivity(t)).type).toBe('stage.removed')
    await expectCachesFresh(t)
  })

  it('is picked up where it stopped, and the old run does nothing more', async () => {
    const { t, owner, businessId, extra, jobs } = await withFullStage(
      3 * STAGE_MOVE_PAGE,
    )
    await owner.mutation(api.stages.update, {
      businessId,
      stageId: extra,
      group: 'in_progress',
    })
    const stopped = (await getDoc(t, 'stages', extra)).moving!
    expect((await jobs()).groups).toEqual({
      in_progress: STAGE_MOVE_PAGE,
      new: 2 * STAGE_MOVE_PAGE,
    })
    await owner.mutation(api.stages.resumeMove, { businessId, stageId: extra })
    const now = (await getDoc(t, 'stages', extra)).moving!
    expect(now.runId).not.toBe(stopped.runId)
    await t.mutation(internal.stages.continueMove, {
      stageId: extra,
      runId: stopped.runId,
    })
    expect((await jobs()).groups).toEqual({
      in_progress: 2 * STAGE_MOVE_PAGE,
      new: STAGE_MOVE_PAGE,
    })
    await t.finishAllScheduledFunctions(() => {})
    expect((await jobs()).groups).toEqual({ in_progress: 3 * STAGE_MOVE_PAGE })
    expect((await getDoc(t, 'stages', extra)).moving).toBeUndefined()
    await expectCachesFresh(t)
  })

  it('takes nothing new while it is being deleted', async () => {
    const { t, owner, businessId, noClientId, stage, extra } =
      await withFullStage(STAGE_MOVE_PAGE)
    const other = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Друга',
      stageId: stage('in_progress'),
    })
    await owner.mutation(api.stages.remove, {
      businessId,
      stageId: extra,
      moveJobsTo: stage('done'),
    })
    const busy = /stage.moving/
    await expect(
      owner.mutation(api.jobs.changeStage, {
        businessId,
        jobId: other,
        stageId: extra,
      }),
    ).rejects.toThrow(busy)
    await expect(
      owner.mutation(api.jobs.create, {
        businessId,
        clientId: noClientId,
        title: 'Нова',
        stageId: extra,
      }),
    ).rejects.toThrow(busy)
    // Nor is it changed again, or the stage its jobs go to deleted.
    for (const stageId of [extra, stage('done')]) {
      await expect(
        owner.mutation(api.stages.remove, {
          businessId,
          stageId,
          moveJobsTo: stage('new'),
        }),
      ).rejects.toThrow(busy)
    }
    await expect(
      owner.mutation(api.stages.update, {
        businessId,
        stageId: extra,
        group: 'cancelled',
      }),
    ).rejects.toThrow(busy)
    await t.finishAllScheduledFunctions(() => {})
    expect((await getDoc(t, 'jobs', other)).stageId).toBe(stage('in_progress'))
  })

  it('no longer counts as the one stage its group must keep', async () => {
    const { owner, businessId, stage, extra } =
      await withFullStage(STAGE_MOVE_PAGE)
    await owner.mutation(api.stages.remove, {
      businessId,
      stageId: extra,
      moveJobsTo: stage('done'),
    })
    await expect(
      owner.mutation(api.stages.remove, { businessId, stageId: stage('new') }),
    ).rejects.toThrow(/stage.lastInGroup/)
  })

  it('a job that comes or goes meanwhile ends in the group of its stage', async () => {
    const { t, owner, businessId, noClientId, stage, extra } =
      await withFullStage(STAGE_MOVE_PAGE + 10)
    await owner.mutation(api.stages.update, {
      businessId,
      stageId: extra,
      group: 'done',
    })
    const came = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Дошла',
      stageId: extra,
    })
    const last = await t.run(async (ctx) => {
      const jobs = await ctx.db.query('jobs').collect()
      return jobs.filter((job) => job.stageGroup === 'new').at(-1)!._id
    })
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId: last,
      stageId: stage('in_progress'),
    })
    await t.finishAllScheduledFunctions(() => {})
    expect((await getDoc(t, 'jobs', came)).stageGroup).toBe('done')
    expect((await getDoc(t, 'jobs', last)).stageGroup).toBe('in_progress')
    await expectCachesFresh(t)
  })

  it('goes on as the owner when whoever started it is gone', async () => {
    const { t, owner, businessId, stage, extra } =
      await withFullStage(STAGE_MOVE_PAGE)
    await owner.mutation(api.stages.remove, {
      businessId,
      stageId: extra,
      moveJobsTo: stage('done'),
    })
    await t.run(async (ctx) => {
      const member = (await ctx.db.query('memberships').first())!
      const { _id, _creationTime, ...fields } = member
      await ctx.db.delete('memberships', _id)
      await ctx.db.insert('memberships', fields)
    })
    await t.finishAllScheduledFunctions(() => {})
    expect(await t.run((ctx) => ctx.db.get('stages', extra))).toBeNull()
  })
})
