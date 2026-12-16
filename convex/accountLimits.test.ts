// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACCOUNT_LIMITS } from '../shared/limits'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { recountPage, startRecount } from './lib/accountLimits'
import {
  STRANGER,
  addMember,
  getDoc,
  setupBusiness,
  setupConvex,
  storeBlob,
} from './test.setup'
import type { TestConvex } from './test.setup'

type BusinessId = Id<'businesses'>

const countRow = (t: TestConvex, businessId: BusinessId) =>
  t.run((ctx) =>
    ctx.db
      .query('clientCounts')
      .withIndex('by_business', (q) => q.eq('businessId', businessId))
      .unique(),
  )

/** As if the business had this many clients. */
const setClients = async (
  t: TestConvex,
  businessId: BusinessId,
  clients: number,
) => {
  const row = (await countRow(t, businessId))!
  await t.run((ctx) => ctx.db.patch('clientCounts', row._id, { clients }))
}

/** As if the business had this many jobs. It must have one already. */
const setJobs = (t: TestConvex, businessId: BusinessId, jobs: number) =>
  t.run(async (ctx) => {
    const row = (await ctx.db
      .query('jobCounts')
      .withIndex('by_business_member', (q) =>
        q.eq('businessId', businessId).eq('membershipId', undefined),
      )
      .unique())!
    await ctx.db.patch('jobCounts', row._id, {
      groups: { new: 3, in_progress: 2, done: jobs - 6, cancelled: 1 },
    })
  })

const setStorage = (t: TestConvex, businessId: BusinessId, bytes: number) =>
  t.run((ctx) =>
    ctx.db.patch('businesses', businessId, { storageBytes: bytes }),
  )

/** Two businesses of one person, with a client and a job in each. */
async function twoBusinesses() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const otherId = await b.owner.mutation(api.businesses.createAnother, {})
  const add = async (businessId: BusinessId) => {
    const clientId = await b.owner.mutation(api.clients.create, {
      businessId,
      name: 'Мария Георгиева',
    })
    const jobId = await b.owner.mutation(api.jobs.create, {
      businessId,
      clientId,
      title: 'Гардероб',
    })
    return { clientId, jobId }
  }
  return {
    t,
    ...b,
    otherId,
    here: await add(b.businessId),
    there: await add(otherId),
  }
}

describe('clients of one account', () => {
  it('stop at the limit over all its businesses, and what is there can be changed', async () => {
    const { t, owner, businessId, otherId, here } = await twoBusinesses()
    await setClients(t, otherId, ACCOUNT_LIMITS.clients - 2)
    await owner.mutation(api.clients.create, { businessId, name: 'Последен' })
    for (const id of [businessId, otherId]) {
      await expect(
        owner.mutation(api.clients.create, {
          businessId: id,
          name: 'Още един',
        }),
      ).rejects.toThrow(/limit.clients/)
    }
    await expect(
      owner.mutation(api.newJob.save, {
        businessId,
        client: { kind: 'new', name: 'Още един' },
        title: 'Шкаф',
      }),
    ).rejects.toThrow(/limit.clients/)
    // The same form for someone already there still saves.
    await owner.mutation(api.newJob.save, {
      businessId,
      client: { kind: 'existing', clientId: here.clientId },
      title: 'Шкаф',
    })
    await owner.mutation(api.clients.update, {
      businessId,
      clientId: here.clientId,
      name: 'Мария Стоянова',
    })
    expect((await getDoc(t, 'clients', here.clientId)).name).toBe(
      'Мария Стоянова',
    )
    expect((await countRow(t, businessId))?.clients).toBe(2)
  })

  it('do not count towards someone else’s account', async () => {
    const { t, businessId } = await twoBusinesses()
    await setClients(t, businessId, ACCOUNT_LIMITS.clients)
    const other = await setupBusiness(t, STRANGER)
    await other.owner.mutation(api.clients.create, {
      businessId: other.businessId,
      name: 'Нов',
    })
  })

  it('are the owner’s when a member with a business of their own adds them', async () => {
    const t = setupConvex()
    const b = await setupBusiness(t)
    await setClients(t, b.businessId, ACCOUNT_LIMITS.clients)
    const { member } = await addMember(t, b, 'manager')
    await expect(
      member.mutation(api.clients.create, {
        businessId: b.businessId,
        name: 'Нов',
      }),
    ).rejects.toThrow(/limit.clients/)
    const own = (await member.query(api.users.viewer, {}))!.business!._id
    expect(own).not.toBe(b.businessId)
    await member.mutation(api.clients.create, { businessId: own, name: 'Нов' })
  })

  it('take one last place once, with two added at the same moment', async () => {
    const { t, owner, businessId, otherId } = await twoBusinesses()
    await setClients(t, otherId, ACCOUNT_LIMITS.clients - 2)
    const results = await Promise.allSettled(
      [businessId, otherId, businessId, otherId].map((id) =>
        owner.mutation(api.clients.create, { businessId: id, name: 'Нов' }),
      ),
    )
    expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(1)
  })

  it('a batch of the import that does not fit adds nobody', async () => {
    const { t, owner, businessId, otherId } = await twoBusinesses()
    await setClients(t, otherId, ACCOUNT_LIMITS.clients - 3)
    const rows = ['Първи', 'Втори', 'Трети'].map((name, index) => ({
      name,
      phones: [`088812345${index}`],
      extra: {},
    }))
    const bring = (count: number, skipDuplicates = false) =>
      owner.mutation(api.import.clients, {
        businessId,
        skipDuplicates,
        rows: rows.slice(0, count),
      })
    await expect(bring(3)).rejects.toThrow(/limit.clients/)
    expect((await countRow(t, businessId))?.clients).toBe(1)
    expect(await bring(2)).toEqual({ created: 2, skipped: 0 })
    // Full now: a file of people who are all here already is still fine.
    expect(await bring(2, true)).toEqual({ created: 0, skipped: 2 })
    await expect(bring(3, true)).rejects.toThrow(/limit.clients/)
  })

  it('merging and anonymizing leave the count as it is', async () => {
    const { t, owner, businessId, here } = await twoBusinesses()
    const twin = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Мария Г.',
    })
    await owner.mutation(api.clientsAdmin.merge, {
      businessId,
      fromId: twin,
      intoId: here.clientId,
    })
    await owner.mutation(api.clientsAdmin.anonymize, {
      businessId,
      clientId: here.clientId,
    })
    expect((await countRow(t, businessId))?.clients).toBe(2)
    await t.run((ctx) => startRecount(ctx, businessId))
    expect((await countRow(t, businessId))?.clients).toBe(2)
  })
})

describe('jobs of one account', () => {
  it('stop at the limit over all its businesses, and what is there can be changed', async () => {
    const { t, owner, businessId, otherId, here } = await twoBusinesses()
    await setJobs(t, otherId, ACCOUNT_LIMITS.jobs - 2)
    const add = (id: BusinessId, clientId: Id<'clients'>) =>
      owner.mutation(api.jobs.create, {
        businessId: id,
        clientId,
        title: 'Шкаф',
      })
    await add(businessId, here.clientId)
    await expect(add(businessId, here.clientId)).rejects.toThrow(/limit.jobs/)
    await expect(
      owner.mutation(api.newJob.save, {
        businessId,
        client: { kind: 'new', name: 'Нов' },
        title: 'Шкаф',
      }),
    ).rejects.toThrow(/limit.jobs/)
    // The client of a refused job isn't left behind.
    expect((await countRow(t, businessId))?.clients).toBe(1)
    await owner.mutation(api.jobs.update, {
      businessId,
      jobId: here.jobId,
      title: 'Гардероб с врати',
    })
    expect((await getDoc(t, 'jobs', here.jobId)).title).toBe('Гардероб с врати')
  })

  it('take one last place once, with two added at the same moment', async () => {
    const { t, owner, businessId, otherId, here, there } = await twoBusinesses()
    await setJobs(t, otherId, ACCOUNT_LIMITS.jobs - 2)
    const results = await Promise.allSettled(
      [
        { businessId, clientId: here.clientId },
        { businessId: otherId, clientId: there.clientId },
      ].map((where) =>
        owner.mutation(api.jobs.create, { ...where, title: 'Шкаф' }),
      ),
    )
    expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(1)
  })
})

describe('a series in a full account', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('waits with its place kept, and goes on the night there is room', async () => {
    const { t, owner, businessId, otherId, here } = await twoBusinesses()
    const jobId = await owner.mutation(api.jobs.create, {
      businessId,
      clientId: here.clientId,
      title: 'Почистване',
      dueDate: '2026-10-07',
    })
    await owner.mutation(api.jobs.setRepeat, {
      businessId,
      jobId,
      every: 1,
      unit: 'week',
    })
    await setJobs(t, otherId, ACCOUNT_LIMITS.jobs - 2)
    const night = async (today: string) => {
      await t.mutation(internal.repeat.run, { today })
      await t.finishAllScheduledFunctions(vi.runAllTimers)
      return await getDoc(t, 'jobs', jobId)
    }
    const waiting = await night('2026-10-07')
    expect(waiting.repeat?.nextJobId).toBeUndefined()
    expect(waiting.nextRepeatOn).toBe('2026-10-07')

    await setJobs(t, otherId, 100)
    const went = await night('2026-10-16')
    expect((await getDoc(t, 'jobs', went.repeat!.nextJobId!)).dueDate).toBe(
      '2026-10-21',
    )
    expect(went.nextRepeatOn).toBeUndefined()
  })
})

describe('files of one account', () => {
  it('stop at 1 GB over all its businesses', async () => {
    const { t, owner, businessId, otherId, here } = await twoBusinesses()
    await setStorage(t, otherId, ACCOUNT_LIMITS.storageBytes - 1000)
    const target = { kind: 'job' as const, jobId: here.jobId }
    const save = async (bytes: number) =>
      await owner.mutation(api.files.save, {
        businessId,
        storageId: await storeBlob(t, bytes, 'image/png'),
        target,
      })
    await expect(save(1001)).rejects.toThrow(/storage.full/)
    expect('fileId' in (await save(1000))).toBe(true)
    await expect(save(1)).rejects.toThrow(/storage.full/)
  })

  it('are refused before they are sent once nothing more fits', async () => {
    const { t, owner, businessId, otherId } = await twoBusinesses()
    const ask = () =>
      owner.mutation(api.files.generateUploadUrl, { businessId })
    await setStorage(t, otherId, ACCOUNT_LIMITS.storageBytes - 1)
    await ask()
    await setStorage(t, otherId, ACCOUNT_LIMITS.storageBytes)
    await expect(ask()).rejects.toThrow(/storage.full/)
  })

  it('past the limit, a logo no bigger than the old one still takes its place', async () => {
    const { t, owner, businessId } = await twoBusinesses()
    const logo = async (bytes: number) =>
      await owner.mutation(api.files.save, {
        businessId,
        storageId: await storeBlob(t, bytes, 'image/png'),
        target: { kind: 'logo' },
      })
    await logo(1000)
    await setStorage(t, businessId, ACCOUNT_LIMITS.storageBytes * 2)
    await expect(logo(1001)).rejects.toThrow(/storage.full/)
    expect('fileId' in (await logo(900))).toBe(true)
  })

  it('past the limit, only an owner with a logo can still send one', async () => {
    const { t, owner, businessId } = await twoBusinesses()
    const { member } = await addMember(
      t,
      { businessId } as Parameters<typeof addMember>[1],
      'manager',
    )
    const ask = (who: typeof owner) =>
      who.mutation(api.files.generateUploadUrl, { businessId })
    await setStorage(t, businessId, ACCOUNT_LIMITS.storageBytes)
    await expect(ask(owner)).rejects.toThrow(/storage.full/)
    await setStorage(t, businessId, 0)
    await owner.mutation(api.files.save, {
      businessId,
      storageId: await storeBlob(t, 1000, 'image/png'),
      target: { kind: 'logo' },
    })
    await setStorage(t, businessId, ACCOUNT_LIMITS.storageBytes)
    expect(await ask(owner)).toEqual(expect.any(String))
    await expect(ask(member)).rejects.toThrow(/storage.full/)
  })
})

describe('limits.room', () => {
  it('says what is left over all the businesses, and to the owner what is used', async () => {
    const { t, owner, businessId, otherId } = await twoBusinesses()
    await setClients(t, otherId, 9_999)
    await setStorage(t, otherId, 2_000)
    expect(await owner.query(api.limits.room, { businessId })).toEqual({
      left: {
        clients: 10_000,
        jobs: 49_998,
        storageBytes: ACCOUNT_LIMITS.storageBytes - 2_000,
      },
      used: { clients: 10_000, jobs: 2, storageBytes: 2_000 },
    })
    const { member } = await addMember(
      t,
      { businessId } as Parameters<typeof addMember>[1],
      'manager',
    )
    const manager = await member.query(api.limits.room, { businessId })
    expect(manager.used).toBeUndefined()
    expect(manager.left.clients).toBe(10_000)
  })

  it('an account past a limit has no room, and a Worker doesn’t ask', async () => {
    const t = setupConvex()
    const b = await setupBusiness(t)
    await setClients(t, b.businessId, ACCOUNT_LIMITS.clients + 5)
    const { left } = await b.owner.query(api.limits.room, {
      businessId: b.businessId,
    })
    expect(left.clients).toBe(0)
    const { member } = await addMember(t, b, 'worker')
    await expect(
      member.query(api.limits.room, { businessId: b.businessId }),
    ).rejects.toThrow(/auth.forbidden/)
  })

  it('a deleted business frees its place at once', async () => {
    const { t, owner, businessId, otherId } = await twoBusinesses()
    await setClients(t, otherId, ACCOUNT_LIMITS.clients)
    const { name } = await getDoc(t, 'businesses', otherId)
    await owner.mutation(api.businesses.remove, {
      businessId: otherId,
      confirmName: name,
    })
    await owner.mutation(api.clients.create, { businessId, name: 'Нов' })
  })
})

describe('the count of clients of a business from before it', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  /** A business with `count` clients and no count of them. */
  async function uncounted(count: number) {
    const t = setupConvex()
    const b = await setupBusiness(t)
    const row = (await countRow(t, b.businessId))!
    await t.run(async (ctx) => {
      await ctx.db.delete('clientCounts', row._id)
      const { _id, _creationTime, ...noClient } = (await ctx.db.get(
        'clients',
        b.noClientId,
      ))!
      for (let n = 0; n < count; n++) {
        await ctx.db.insert('clients', {
          ...noClient,
          isNoClient: false,
          name: `Клиент ${n}`,
        })
      }
    })
    const add = (name: string) =>
      b.owner.mutation(api.clients.create, { businessId: b.businessId, name })
    const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers)
    return { t, ...b, add, settle }
  }

  it('is made with the first new client when there are few', async () => {
    const { t, businessId, add } = await uncounted(3)
    await add('Нов')
    const row = await countRow(t, businessId)
    expect(row).toMatchObject({ clients: 4 })
    expect(row).not.toHaveProperty('recount')
  })

  it('is made page by page when there are many, and counts who comes meanwhile', async () => {
    const { t, owner, businessId, add, settle } = await uncounted(1_200)
    await add('Нов')
    expect((await countRow(t, businessId))?.clients).toBeUndefined()
    const { runId } = (await countRow(t, businessId))!.recount!
    await t.run((ctx) => recountPage(ctx, businessId, runId, 500))
    await add('По средата')
    await settle()
    expect((await countRow(t, businessId))?.clients).toBe(1_202)
    const { used } = await owner.query(api.limits.room, { businessId })
    expect(used?.clients).toBe(1_202)
  })

  it('counts a client that a finished page could not see yet', async () => {
    const { t, businessId, add } = await uncounted(1_001)
    await add('Нов')
    const row = (await countRow(t, businessId))!
    // A page has gone past the moment the next client gets.
    const after = Date.now() + 60_000
    await t.run((ctx) =>
      ctx.db.patch('clientCounts', row._id, {
        recount: { ...row.recount!, after, clients: 1_002 },
      }),
    )
    await add('Със стара дата')
    expect((await countRow(t, businessId))?.recount?.clients).toBe(1_003)
  })

  it('starts again when its pages stopped an hour ago', async () => {
    const { t, businessId, add, settle } = await uncounted(1_001)
    await t.run((ctx) =>
      ctx.db.insert('clientCounts', {
        businessId,
        recount: {
          runId: 'stopped',
          startedAt: Date.now() - 2 * 60 * 60 * 1000,
          after: 0,
          clients: 7,
        },
      }),
    )
    await add('Нов')
    await settle()
    expect(await countRow(t, businessId)).toMatchObject({ clients: 1_002 })
  })

  it('limits:recount repairs every count, twice or at the same time', async () => {
    const { t, businessId, settle } = await uncounted(1_500)
    const other = await setupBusiness(t, STRANGER)
    await setClients(t, other.businessId, 77)
    await t.mutation(internal.limits.recount, {})
    await t.mutation(internal.limits.recount, {})
    await settle()
    const counts = async () => [
      (await countRow(t, businessId))?.clients,
      (await countRow(t, other.businessId))?.clients,
    ]
    expect(await counts()).toEqual([1_500, 0])
    await t.mutation(internal.limits.recount, {})
    await settle()
    expect(await counts()).toEqual([1_500, 0])
  })

  it('a deploy only counts the businesses that have no count', async () => {
    const { t, businessId, settle } = await uncounted(5)
    const other = await setupBusiness(t, STRANGER)
    await setClients(t, other.businessId, 77)
    await t.mutation(internal.limits.recount, { onlyMissing: true })
    await settle()
    expect((await countRow(t, businessId))?.clients).toBe(5)
    expect((await countRow(t, other.businessId))?.clients).toBe(77)
  })
})
