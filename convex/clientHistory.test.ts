// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { api } from './_generated/api'
import { getDoc, setupBusiness, setupConvex } from './test.setup'

const DATE = '2026-10-06'

/** A client with one open job, the oldest, then `count` paid visits. */
async function longHistory(count: number) {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const { owner, businessId } = b
  const clientId = await owner.mutation(api.clients.create, {
    businessId,
    name: 'Клиент',
  })
  const openJobId = await owner.mutation(api.jobs.create, {
    businessId,
    clientId,
    title: 'Неплатена',
    typedPriceCents: 7000,
  })
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...job } = (await ctx.db.get(
      'jobs',
      openJobId,
    ))!
    const common = { businessId, clientId }
    for (let n = 1; n <= count; n++) {
      const jobId = await ctx.db.insert('jobs', {
        ...job,
        title: `Посещение ${n}`,
        typedPriceCents: 100,
        priceCents: 100,
        paidCents: 100,
        balanceCents: 0,
        owes: false,
      })
      const paymentId = await ctx.db.insert('payments', {
        ...common,
        amountCents: 100,
        allocatedCents: 100,
        date: DATE,
        method: 'cash',
        note: `${n}`,
        createdBy: job.createdBy,
      })
      await ctx.db.insert('allocations', {
        ...common,
        paymentId,
        jobId,
        amountCents: 100,
      })
    }
  })
  const get = () => owner.query(api.clients.get, { businessId, clientId })
  return { t, ...b, clientId, openJobId, get }
}

/** Every row of a paginated query. */
async function all<T>(
  page: (opts: { cursor: string | null; numItems: number }) => Promise<{
    page: T[]
    isDone: boolean
    continueCursor: string
  }>,
) {
  const rows: T[] = []
  let cursor: string | null = null
  for (;;) {
    const next = await page({ cursor, numItems: 120 })
    rows.push(...next.page)
    if (next.isDone) return rows
    cursor = next.continueCursor
  }
}

describe('a client with a long history', () => {
  it('opens with the newest, and whatever still owes', async () => {
    const { openJobId, get } = await longHistory(230)
    const page = await get()
    expect(page.payments).toHaveLength(200)
    expect(page.payments[0].note).toBe('230')
    expect(page.morePayments).toBe(true)
    expect(page.jobs).toHaveLength(201)
    expect(page.jobs[0].title).toBe('Посещение 230')
    expect(page.jobs.at(-1)?._id).toBe(openJobId)
    expect(page.moreJobs).toBe(true)
    expect(page.owedCents).toBe(7000)
  })

  it('gives everything, when the older ones are asked for', async () => {
    const { owner, businessId, clientId } = await longHistory(230)
    const payments = await all((paginationOpts) =>
      owner.query(api.clients.olderPayments, {
        businessId,
        clientId,
        paginationOpts,
      }),
    )
    expect(payments.map((payment) => payment.note)).toEqual(
      Array.from({ length: 230 }, (_, n) => `${230 - n}`),
    )
    const jobs = await all((paginationOpts) =>
      owner.query(api.clients.olderJobs, {
        businessId,
        clientId,
        paginationOpts,
      }),
    )
    expect(new Set(jobs.map((job) => job._id)).size).toBe(231)
  })

  it('a short one is whole, and says so', async () => {
    const { get } = await longHistory(3)
    const page = await get()
    expect(page.payments).toHaveLength(3)
    expect(page.jobs).toHaveLength(4)
    expect(page.morePayments).toBe(false)
    expect(page.moreJobs).toBe(false)
  })

  it('a payment with no split still finds the oldest open job', async () => {
    const { t, owner, businessId, clientId, openJobId } = await longHistory(520)
    await owner.mutation(api.payments.addFromClient, {
      businessId,
      clientId,
      amountCents: 7500,
      date: DATE,
      method: 'cash',
    })
    expect((await getDoc(t, 'jobs', openJobId)).paidCents).toBe(7000)
    expect((await getDoc(t, 'clients', clientId)).creditCents).toBe(500)
  })

  it('is nobody else’s to read', async () => {
    const { t, businessId, clientId } = await longHistory(1)
    const other = t.withIdentity({ subject: 'x', issuer: 'https://clerk.test' })
    await expect(
      other.query(api.clients.olderPayments, {
        businessId,
        clientId,
        paginationOpts: { cursor: null, numItems: 1 },
      }),
    ).rejects.toThrow()
  })
})
