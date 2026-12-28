// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import { insertJob } from './lib/ledger'
import type { JobFields } from './lib/ledger'
import type { Doc } from './_generated/dataModel'
import {
  addMember,
  assignJob,
  expectCachesFresh,
  getDoc,
  lastActivity,
  setupBusiness,
  setupConvex,
  STRANGER,
} from './test.setup'

/** A job's own fields, without its id and the money the ledger caches. */
function jobFields(job: Doc<'jobs'>): JobFields {
  const {
    _id,
    _creationTime,
    priceCents,
    paidCents,
    costCents,
    balanceCents,
    owes,
    ...fields
  } = job
  return fields
}

async function withClient() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const clientId = await b.owner.mutation(api.clients.create, {
    businessId: b.businessId,
    name: 'Иван Петров',
    phones: [{ number: '0888 123 456' }],
    address: 'София, ул. Златовръх 12',
  })
  return { t, ...b, clientId }
}

describe('jobs', () => {
  it('a new job starts in the first New stage, with the client address copied (D3)', async () => {
    const { t, owner, businessId, clientId, stage } = await withClient()
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Гардероб',
      typedPriceCents: 95000,
    })
    const job = await getDoc(t, 'jobs', jobId)
    expect(job.stageId).toBe(stage('new'))
    expect(job.stageGroup).toBe('new')
    expect(job.address).toBe('София, ул. Златовръх 12')
    expect(job.priceCents).toBe(95000)
    expect(job.balanceCents).toBe(95000)
    expect(job.owes).toBe(true)
    expect(job.searchText).toContain('ivan')
    expect((await lastActivity(t)).type).toBe('job.created')
    await expectCachesFresh(t)
  })

  it('two required fields are enough: client and title', async () => {
    const { t, owner, businessId, noClientId } = await withClient()
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: noClientId,
      title: 'Ремонт на стол',
    })
    expect((await getDoc(t, 'jobs', jobId)).priceCents).toBe(0)
  })

  it('price is the sum of job lines; the typed price applies only without lines', async () => {
    const { t, owner, businessId, clientId } = await withClient()
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Кухня',
      typedPriceCents: 100000,
    })
    await owner.mutation(api.jobs.setLines, {
      businessId,
      jobId,
      lines: [
        { id: 'a', description: 'Плот', quantity: 2.5, unitPriceCents: 12000 },
        { id: 'b', description: 'Монтаж', quantity: 1, unitPriceCents: 4000 },
      ],
    })
    expect((await getDoc(t, 'jobs', jobId)).priceCents).toBe(34000)
    expect((await lastActivity(t)).type).toBe('job.linesChanged')
    await owner.mutation(api.jobs.setLines, { businessId, jobId, lines: [] })
    expect((await getDoc(t, 'jobs', jobId)).priceCents).toBe(100000)
    await expectCachesFresh(t)
  })

  it('money is integer cents: a fractional amount is rejected', async () => {
    const { owner, businessId, clientId } = await withClient()
    await expect(
      owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title: 'Гардероб',
        typedPriceCents: 950.5,
      }),
    ).rejects.toThrow(/invalid/)
  })

  it('reaching Done records the done time; Cancelled never owes', async () => {
    const { t, owner, businessId, clientId, stage } = await withClient()
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Гардероб',
      typedPriceCents: 95000,
    })
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId,
      stageId: stage('done'),
    })
    const done = await getDoc(t, 'jobs', jobId)
    expect(done.doneAt).toBeDefined()
    expect(done.owes).toBe(true)
    expect((await lastActivity(t)).type).toBe('job.stageChanged')

    await owner.mutation(api.jobs.cancel, {
      businessId,
      jobId,
      reason: 'Отказа офертата',
    })
    const cancelled = await getDoc(t, 'jobs', jobId)
    expect(cancelled.stageGroup).toBe('cancelled')
    expect(cancelled.owes).toBe(false)
    expect(cancelled.cancelReason).toBe('Отказа офертата')
    expect((await lastActivity(t)).type).toBe('job.cancelled')
    await expectCachesFresh(t)
  })

  it('a write-off closes the unpaid rest: price = paid + balance + write-off', async () => {
    const { t, owner, businessId, clientId } = await withClient()
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Гардероб',
      typedPriceCents: 95000,
    })
    await owner.mutation(api.payments.addFromJob, {
      businessId,
      jobId,
      amountCents: 90000,
      date: '2026-10-06',
      method: 'cash',
    })
    await owner.mutation(api.jobs.writeOff, {
      businessId,
      jobId,
      note: 'Отстъпка за забавяне',
    })
    const job = await getDoc(t, 'jobs', jobId)
    expect(job.writeOff?.amountCents).toBe(5000)
    expect(job.balanceCents).toBe(0)
    expect(job.owes).toBe(false)
    expect((await lastActivity(t)).type).toBe('job.writtenOff')

    await owner.mutation(api.jobs.removeWriteOff, { businessId, jobId })
    expect((await getDoc(t, 'jobs', jobId)).balanceCents).toBe(5000)
    await expectCachesFresh(t)
  })

  describe('a new price after a write-off (D150)', () => {
    /** A 1000 € job with 600 € paid and 400 € written off. */
    async function writtenOff() {
      const base = await withClient()
      const { owner, businessId, clientId } = base
      const jobId = await owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title: 'Гардероб',
        typedPriceCents: 100000,
      })
      await owner.mutation(api.payments.addFromJob, {
        businessId,
        jobId,
        amountCents: 60000,
        date: '2026-10-06',
        method: 'cash',
      })
      await owner.mutation(api.jobs.writeOff, {
        businessId,
        jobId,
        note: 'Отстъпка',
      })
      const setPrice = (typedPriceCents: number) =>
        owner.mutation(api.jobs.update, { businessId, jobId, typedPriceCents })
      return { ...base, jobId, setPrice }
    }

    it('a lower one shrinks the write-off, and the balance stays at zero', async () => {
      const { t, jobId, setPrice } = await writtenOff()
      await setPrice(80000)
      const job = await getDoc(t, 'jobs', jobId)
      expect(job.writeOff).toMatchObject({
        amountCents: 20000,
        note: 'Отстъпка',
      })
      expect(job.balanceCents).toBe(0)
      expect(await lastActivity(t)).toMatchObject({
        type: 'job.writeOffRemoved',
        data: { amountCents: 20000 },
      })
      await expectCachesFresh(t)
    })

    it('one that is all paid leaves no write-off', async () => {
      const { t, jobId, setPrice } = await writtenOff()
      await setPrice(60000)
      const job = await getDoc(t, 'jobs', jobId)
      expect(job.writeOff).toBeUndefined()
      expect(job.balanceCents).toBe(0)
    })

    it('money really paid above the new price still shows as overpaid', async () => {
      const { t, jobId, setPrice } = await writtenOff()
      await setPrice(50000)
      const job = await getDoc(t, 'jobs', jobId)
      expect(job.writeOff).toBeUndefined()
      expect(job.paidCents).toBe(60000)
      expect(job.balanceCents).toBe(-10000)
      await expectCachesFresh(t)
    })

    it('a higher one is owed, and the write-off stays', async () => {
      const { t, jobId, setPrice } = await writtenOff()
      await setPrice(110000)
      const job = await getDoc(t, 'jobs', jobId)
      expect(job.writeOff?.amountCents).toBe(40000)
      expect(job.balanceCents).toBe(10000)
    })

    it('the price from the lines counts the same', async () => {
      const { t, owner, businessId, jobId } = await writtenOff()
      await owner.mutation(api.jobs.setLines, {
        businessId,
        jobId,
        lines: [
          {
            id: 'a',
            description: 'Труд',
            quantity: 1,
            unitPriceCents: 70000,
          },
        ],
      })
      const job = await getDoc(t, 'jobs', jobId)
      expect(job.writeOff?.amountCents).toBe(10000)
      expect(job.balanceCents).toBe(0)
    })

    it('a balance already below zero waits for the next price, and other changes leave it', async () => {
      const { t, owner, businessId, jobId, setPrice } = await writtenOff()
      // As the app before D150 left it: 800 €, 600 € paid, 400 € written off.
      await t.run((ctx) =>
        ctx.db.patch('jobs', jobId, {
          typedPriceCents: 80000,
          priceCents: 80000,
          balanceCents: -20000,
        }),
      )
      await owner.mutation(api.jobs.update, {
        businessId,
        jobId,
        title: 'Гардероб в хола',
        typedPriceCents: 80000,
      })
      expect((await getDoc(t, 'jobs', jobId)).balanceCents).toBe(-20000)
      await setPrice(85000)
      const job = await getDoc(t, 'jobs', jobId)
      expect(job.writeOff?.amountCents).toBe(25000)
      expect(job.balanceCents).toBe(0)
      await expectCachesFresh(t)
    })
  })

  it("an item can only be linked to a job of the item's own client", async () => {
    const { owner, businessId, clientId } = await withClient()
    const otherId = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Мария',
    })
    const itemId = await owner.mutation(api.items.create, {
      businessId,
      clientId: otherId,
      name: 'Daikin, хол',
    })
    await expect(
      owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title: 'Профилактика',
        itemIds: [itemId],
      }),
    ).rejects.toThrow(/job.otherClient/)
  })

  it('an item added from a job is linked to that job, next to the ones it has', async () => {
    const { t, owner, businessId, clientId } = await withClient()
    const first = await owner.mutation(api.items.create, {
      businessId,
      clientId,
      name: 'Daikin, хол',
    })
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Профилактика',
      itemIds: [first],
    })
    const added = await owner.mutation(api.items.create, {
      businessId,
      clientId,
      name: 'Daikin, спалня',
      jobId,
    })
    expect((await getDoc(t, 'jobs', jobId)).itemIds).toEqual([first, added])
    const links = await t.run((ctx) =>
      ctx.db
        .query('jobItems')
        .withIndex('by_job', (q) => q.eq('jobId', jobId))
        .collect(),
    )
    expect(links.map((row) => row.itemId).sort()).toEqual([first, added].sort())
    const item = await owner.query(api.items.get, {
      businessId,
      itemId: added,
    })
    expect(item.jobs.map((job) => job._id)).toEqual([jobId])
  })

  it("an item can't be added to another client's job", async () => {
    const { t, owner, businessId, clientId } = await withClient()
    const otherId = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Мария',
    })
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: otherId,
      title: 'Профилактика',
    })
    await expect(
      owner.mutation(api.items.create, {
        businessId,
        clientId,
        name: 'Daikin, хол',
        jobId,
      }),
    ).rejects.toThrow(/job.otherClient/)
    // Nothing was saved: the failed call rolled back.
    const items = await t.run((ctx) => ctx.db.query('items').collect())
    expect(items).toEqual([])
  })

  it('item history survives a move to another client', async () => {
    const { t, owner, businessId, clientId } = await withClient()
    const itemId = await owner.mutation(api.items.create, {
      businessId,
      clientId,
      name: 'Golf 4',
    })
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Смяна на масло',
      itemIds: [itemId],
    })
    const buyerId = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Купувач',
    })
    await owner.mutation(api.items.move, {
      businessId,
      itemId,
      toClientId: buyerId,
    })
    const history = await t.run((ctx) =>
      ctx.db
        .query('jobItems')
        .withIndex('by_item', (q) => q.eq('itemId', itemId))
        .collect(),
    )
    expect(history.map((row) => row.jobId)).toEqual([jobId])
    expect((await getDoc(t, 'items', itemId)).clientId).toBe(buyerId)
    expect((await lastActivity(t)).type).toBe('item.moved')
  })
})

describe('jobs after settings change', () => {
  it('cancelling still works after the last Cancelled stage was deleted', async () => {
    const { t, owner, businessId, clientId, stage } = await withClient()
    await owner.mutation(api.stages.remove, {
      businessId,
      stageId: stage('cancelled'),
    })
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Шкаф',
    })
    await owner.mutation(api.jobs.cancel, { businessId, jobId })
    expect((await getDoc(t, 'jobs', jobId)).stageGroup).toBe('cancelled')
  })

  it('a moved item stays linkable to the jobs it already had', async () => {
    const { owner, businessId, clientId } = await withClient()
    const itemId = await owner.mutation(api.items.create, {
      businessId,
      clientId,
      name: 'Golf 4',
    })
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Масло',
      itemIds: [itemId],
    })
    const buyerId = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Купувач',
    })
    await owner.mutation(api.items.move, {
      businessId,
      itemId,
      toClientId: buyerId,
    })
    await owner.mutation(api.jobs.setItems, {
      businessId,
      jobId,
      itemIds: [itemId],
    })
  })

  it('"No client" owns no items', async () => {
    const { owner, businessId, noClientId } = await withClient()
    await expect(
      owner.mutation(api.items.create, {
        businessId,
        clientId: noClientId,
        name: 'Стол',
      }),
    ).rejects.toThrow(/client.noClient/)
  })
})

describe('jobs list', () => {
  async function withJobs() {
    const ctx = await withClient()
    const { owner, businessId, clientId, stage } = ctx
    const create = (title: string) =>
      owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title,
        typedPriceCents: 10000,
      })
    await create('Нова')
    const done = await create('Готова')
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId: done,
      stageId: stage('done'),
    })
    return ctx
  }

  it('one group lists only its jobs, and counts every group for the tabs', async () => {
    const { owner, businessId } = await withJobs()
    const result = await owner.query(api.jobs.list, {
      businessId,
      group: 'done',
    })
    expect(result.jobs.map((job) => job.title)).toEqual(['Готова'])
    expect(result.counts).toEqual({
      new: 1,
      in_progress: 0,
      done: 1,
      cancelled: 0,
    })
  })

  it('no group lists the jobs of every group, newest first, for the "all" tab', async () => {
    const { owner, businessId } = await withJobs()
    const result = await owner.query(api.jobs.list, { businessId })
    expect(result.jobs.map((job) => job.title)).toEqual(['Готова', 'Нова'])
    expect(result.counts.new + result.counts.done).toBe(2)
  })

  it('shows another business nothing', async () => {
    const { t, businessId } = await withJobs()
    const stranger = t.withIdentity(STRANGER)
    await stranger.mutation(api.users.ensureCurrent, {})
    await expect(
      stranger.query(api.jobs.list, { businessId }),
    ).rejects.toThrow()
  })
})

describe('jobs board', () => {
  it('has one column per stage group, in board order, with every stage to drop on', async () => {
    const { owner, businessId, clientId, stage, stages } = await withClient()
    const create = (title: string, dueDate?: string) =>
      owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title,
        dueDate,
        typedPriceCents: 10000,
      })
    await create('Без срок')
    await create('Късен срок', '2026-12-01')
    await create('Ранен срок', '2026-11-01')
    const doneId = await create('Готов')
    await owner.mutation(api.jobs.changeStage, {
      businessId,
      jobId: doneId,
      stageId: stage('done'),
    })

    const board = await owner.query(api.jobs.board, { businessId })
    expect(board.columns.map((column) => column.group)).toEqual([
      'new',
      'in_progress',
      'done',
      'cancelled',
    ])
    const [open, , done] = board.columns
    expect(open.jobs.map((job) => job.title)).toEqual([
      'Ранен срок',
      'Късен срок',
      'Без срок',
    ])
    expect(open.total).toBe(3)
    expect(open.owedCents).toBe(30000)
    expect(done.jobs.map((job) => job.title)).toEqual(['Готов'])
    expect(board.stages.map((item) => item._id)).toEqual(
      stages.map((item) => item._id),
    )
  })

  it('a long Done history still shows the most recently finished', async () => {
    const { t, owner, businessId, clientId, stage } = await withClient()
    const done = async (title: string, dueDate: string) => {
      const jobId = await owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title,
        dueDate,
        typedPriceCents: 1000,
      })
      await owner.mutation(api.jobs.changeStage, {
        businessId,
        jobId,
        stageId: stage('done'),
      })
      return jobId
    }
    // More old Done jobs than one read takes, all due before the newest one.
    const oldId = await done('Стар', '2020-01-01')
    await t.run(async (ctx) => {
      const old = (await ctx.db.get('jobs', oldId))!
      for (let index = 0; index < 510; index++) {
        await insertJob(ctx, {
          ...jobFields(old),
          doneAt: (old.doneAt ?? 0) - 1,
        })
      }
    })
    await done('Най-нов', '2030-01-01')

    const board = await owner.query(api.jobs.board, { businessId })
    const column = board.columns.find((item) => item.group === 'done')!
    expect(column.jobs).toHaveLength(20)
    expect(column.jobs[0].title).toBe('Най-нов')
    // The count is the ledger's, so a long history is counted in full.
    expect(column.total).toBe(512)
    expect(column.owedCents).toBe(512 * 1000)
    // The owing filter can still find every Done job that owes.
    expect(column.olderOwing).toHaveLength(512 - 20)
    const shown = new Set(column.jobs.map((job) => job._id))
    expect(column.olderOwing.some((job) => shown.has(job._id))).toBe(false)
  })

  it('shows another business nothing', async () => {
    const { t, businessId } = await withClient()
    const stranger = t.withIdentity(STRANGER)
    await stranger.mutation(api.users.ensureCurrent, {})
    await expect(
      stranger.query(api.jobs.board, { businessId }),
    ).rejects.toThrow()
  })
})

describe('a long list keeps its newest jobs (D132)', () => {
  /** 510 old jobs of a group, all due long ago, and then one with no date. */
  async function longHistory(group: 'done' | 'cancelled', assigned = false) {
    const base = await withClient()
    const { t, owner, businessId, clientId, stage } = base
    const assignee = assigned ? await addMember(t, base, 'worker') : undefined
    const add = async (title: string, dueDate?: string) => {
      const jobId = await owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title,
        dueDate,
      })
      await owner.mutation(api.jobs.changeStage, {
        businessId,
        jobId,
        stageId: stage(group),
      })
      if (assignee) await assignJob(t, jobId, [assignee.membershipId])
      return jobId
    }
    const oldId = await add('Стар', '2020-01-01')
    await t.run(async (ctx) => {
      const old = (await ctx.db.get('jobs', oldId))!
      for (let index = 0; index < 510; index++) {
        await insertJob(ctx, {
          ...jobFields(old),
          ...(old.doneAt ? { doneAt: old.doneAt - 1 } : {}),
        })
      }
    })
    await add('Най-нов с дата', '2030-01-01')
    await add('Най-нов')
    return { ...base, worker: assignee?.member }
  }

  it.each(['done', 'cancelled'] as const)(
    'in %s, for the owner',
    async (group) => {
      const { owner, businessId } = await longHistory(group)
      const { jobs, counts } = await owner.query(api.jobs.list, {
        businessId,
        group,
      })
      expect(jobs).toHaveLength(500)
      expect(counts[group]).toBe(513)
      expect(jobs.slice(0, 2).map((job) => job.title)).toEqual([
        'Най-нов',
        'Най-нов с дата',
      ])
    },
  )

  it('in Cancelled, also an old job that was cancelled just now', async () => {
    const { t, owner, businessId } = await longHistory('cancelled')
    await t.run(async (ctx) => {
      const oldest = (await ctx.db.query('jobs').first())!
      await ctx.db.patch('jobs', oldest._id, {
        title: 'Отказан току-що',
        stageChangedAt: oldest.stageChangedAt + 60_000,
      })
    })
    const { jobs } = await owner.query(api.jobs.list, {
      businessId,
      group: 'cancelled',
    })
    expect(jobs).toHaveLength(500)
    expect(jobs.at(-1)?.title).toBe('Отказан току-що')
  })

  it('in Done, for a Worker', async () => {
    const { worker, businessId } = await longHistory('done', true)
    const { jobs } = await worker!.query(api.jobs.list, {
      businessId,
      group: 'done',
    })
    expect(jobs).toHaveLength(500)
    expect(jobs.slice(0, 2).map((job) => job.title)).toEqual([
      'Най-нов',
      'Най-нов с дата',
    ])
  })
})
