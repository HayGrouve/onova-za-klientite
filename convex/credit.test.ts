// @vitest-environment edge-runtime
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { checkCreditPage } from './lib/ledger'
import { computeClientCache } from './lib/recompute'
import {
  expectCachesFresh,
  getDoc,
  setupBusiness,
  setupConvex,
} from './test.setup'
import type { TestConvex } from './test.setup'

// Set to make every page of a long client's check fail.
const longPages = vi.hoisted(() => ({ fail: false }))
vi.mock('./lib/ledger', async (load) => {
  const ledger = await load<{ checkCreditPage: typeof checkCreditPage }>()
  return {
    ...ledger,
    checkCreditPage: (...args: Parameters<typeof checkCreditPage>) => {
      if (longPages.fail) throw new Error('Changed while the mutation was run')
      return ledger.checkCreditPage(...args)
    },
  }
})

// A client's credit moves by the difference of each change (ADR 0013). These
// tests hold it against a full recount (`computeClientCache`), which the app
// itself no longer does.

const DATE = '2026-10-06'

/** Three clients with jobs of different prices. */
async function setup() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const { owner, businessId } = b
  const clientIds: Array<Id<'clients'>> = []
  const jobs: Array<{ jobId: Id<'jobs'>; client: number }> = []
  for (const [client, prices] of [
    [10_000, 25_000],
    [40_000],
    [5_000, 999],
  ].entries()) {
    const clientId = await owner.mutation(api.clients.create, {
      businessId,
      name: `Клиент ${client}`,
    })
    clientIds.push(clientId)
    for (const typedPriceCents of prices) {
      const jobId = await owner.mutation(api.jobs.create, {
        businessId,
        clientId,
        title: 'Работа',
        typedPriceCents,
      })
      jobs.push({ jobId, client })
    }
  }
  return { t, ...b, clientIds, jobs }
}

type Env = Awaited<ReturnType<typeof setup>>

type Step =
  | { kind: 'fromJob'; job: number; cents: number }
  | { kind: 'fromClient'; client: number; cents: number; split: boolean }
  | { kind: 'refundJob'; job: number; cents: number }
  | { kind: 'refundCredit'; client: number; cents: number }
  | { kind: 'useCredit'; job: number; cents: number | null }
  | { kind: 'edit'; payment: number; cents: number }
  | { kind: 'remove'; payment: number }
  | { kind: 'price'; job: number; cents: number }
  | { kind: 'cancel'; job: number }
  | { kind: 'newJob'; client: number; cents: number; deposit: number }
  | { kind: 'merge'; from: number; into: number }

const of = <T extends Step['kind'], TFields extends Record<string, unknown>>(
  weight: number,
  kind: T,
  fields: { [K in keyof TFields]: fc.Arbitrary<TFields[K]> },
) => ({
  weight,
  arbitrary: fc.record({ kind: fc.constant(kind), ...fields }),
})

const index = fc.nat(30)
const cents = fc.oneof(
  fc.integer({ min: 1, max: 60_000 }),
  // Odd amounts close to the prices, where a cent is easily lost.
  fc.constantFrom(1, 999, 1_000, 4_999, 5_001, 10_000),
)

const stepArb = fc.oneof(
  of(4, 'fromJob', { job: index, cents }),
  of(4, 'fromClient', { client: index, cents, split: fc.boolean() }),
  of(2, 'refundJob', { job: index, cents }),
  of(2, 'refundCredit', { client: index, cents }),
  of(5, 'useCredit', { job: index, cents: fc.option(cents) }),
  of(4, 'edit', { payment: index, cents }),
  of(3, 'remove', { payment: index }),
  of(1, 'price', { job: index, cents }),
  of(1, 'cancel', { job: index }),
  of(1, 'newJob', { client: index, cents, deposit: cents }),
  of(1, 'merge', { from: index, into: index }),
) as fc.Arbitrary<Step>

/** What a step may be told instead of done; anything else is a bug. */
const REFUSED =
  /credit.notEnough|payment.zero|payment.exceeds|payment.tooLow|payment.refunded|client.merged|notFound|"invalid"/

/** Runs a step on a business that already has a history, whatever it is. */
async function apply({ t, owner, businessId, clientIds, jobs }: Env, s: Step) {
  const at = <T>(list: T[], n: number) => list[n % list.length]
  const payments = await t.run((ctx) => ctx.db.query('payments').collect())
  const payment = payments.length
    ? at(payments, 'payment' in s ? s.payment : 0)._id
    : undefined
  const common = { businessId, date: DATE, method: 'cash' as const }
  const run = async () => {
    switch (s.kind) {
      case 'fromJob':
        return await owner.mutation(api.payments.addFromJob, {
          ...common,
          jobId: at(jobs, s.job).jobId,
          amountCents: s.cents,
        })
      case 'fromClient':
        return await owner.mutation(api.payments.addFromClient, {
          ...common,
          clientId: at(clientIds, s.client),
          amountCents: s.cents,
          ...(s.split ? {} : { allocations: [] }),
        })
      case 'refundJob': {
        const { jobId } = at(jobs, s.job)
        const { clientId, paidCents } = await getDoc(t, 'jobs', jobId)
        return await owner.mutation(api.payments.refund, {
          ...common,
          clientId,
          jobId,
          amountCents: Math.max(1, Math.min(s.cents, paidCents)),
        })
      }
      case 'refundCredit': {
        const clientId = at(clientIds, s.client)
        const { creditCents } = await getDoc(t, 'clients', clientId)
        return await owner.mutation(api.payments.refund, {
          ...common,
          clientId,
          amountCents: Math.max(1, Math.min(s.cents, creditCents)),
        })
      }
      case 'useCredit': {
        const { jobId } = at(jobs, s.job)
        const { clientId } = await getDoc(t, 'jobs', jobId)
        const { creditCents } = await getDoc(t, 'clients', clientId)
        return await owner.mutation(api.payments.useCredit, {
          businessId,
          jobId,
          ...(s.cents !== null && {
            amountCents: Math.max(1, Math.min(s.cents, creditCents)),
          }),
        })
      }
      case 'edit':
        if (!payment) return
        return await owner.mutation(api.payments.update, {
          ...common,
          paymentId: payment,
          amountCents: s.cents,
        })
      case 'remove':
        if (!payment) return
        return await owner.mutation(api.payments.remove, {
          businessId,
          paymentId: payment,
        })
      case 'price':
        return await owner.mutation(api.jobs.update, {
          businessId,
          jobId: at(jobs, s.job).jobId,
          typedPriceCents: s.cents,
        })
      case 'cancel':
        return await owner.mutation(api.jobs.cancel, {
          businessId,
          jobId: at(jobs, s.job).jobId,
        })
      case 'newJob': {
        const client = s.client % clientIds.length
        const { jobId } = await owner.mutation(api.newJob.save, {
          businessId,
          client: { kind: 'existing', clientId: clientIds[client] },
          title: 'Нова',
          typedPriceCents: s.cents,
          deposit: { amountCents: s.deposit, date: DATE, method: 'bank' },
        })
        jobs.push({ jobId, client })
        return
      }
      case 'merge':
        return await owner.mutation(api.clientsAdmin.merge, {
          businessId,
          fromId: at(clientIds, s.from),
          intoId: at(clientIds, s.into),
        })
    }
  }
  try {
    await run()
  } catch (error) {
    if (!REFUSED.test(String(error))) throw error
  }
}

const stored = async (t: TestConvex, clientId: Id<'clients'>) =>
  (await getDoc(t, 'clients', clientId)).creditCents

const counted = (t: TestConvex, clientId: Id<'clients'>) =>
  t.run(async (ctx) => (await computeClientCache(ctx, clientId)).creditCents)

const setCredit = (
  t: TestConvex,
  clientId: Id<'clients'>,
  creditCents: number,
) => t.run((ctx) => ctx.db.patch('clients', clientId, { creditCents }))

describe('credit by the difference equals a full recount', () => {
  it('after every step of any history', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stepArb, { minLength: 5, maxLength: 25 }),
        async (steps) => {
          const env = await setup()
          for (const step of steps) {
            await apply(env, step)
            for (const clientId of env.clientIds) {
              expect(await stored(env.t, clientId)).toBe(
                await counted(env.t, clientId),
              )
            }
          }
          await expectCachesFresh(env.t)
        },
      ),
      { numRuns: 40 },
    )
  }, 120_000)

  it('at the end of a long one', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stepArb, { minLength: 250, maxLength: 300, size: 'max' }),
        async (steps) => {
          const env = await setup()
          for (const step of steps) await apply(env, step)
          await expectCachesFresh(env.t)
        },
      ),
      { numRuns: 4, endOnFailure: true },
    )
  }, 120_000)

  it('when the steps are sent at the same moment', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(stepArb, { minLength: 2, maxLength: 6 }), {
          minLength: 2,
          maxLength: 5,
        }),
        async (rounds) => {
          const env = await setup()
          for (const steps of rounds) {
            await Promise.all(steps.map((step) => apply(env, step)))
            await expectCachesFresh(env.t)
          }
        },
      ),
      { numRuns: 25 },
    )
  }, 120_000)
})

/** A client with `count` payments of 1, 2, 3… cents, all of them credit. */
async function withPayments(count: number) {
  const env = await setup()
  const { t, businessId, clientIds } = env
  const [clientId] = clientIds
  const total = (count * (count + 1)) / 2
  await t.run(async (ctx) => {
    const member = (await ctx.db.query('memberships').first())!
    for (let n = 1; n <= count; n++) {
      await ctx.db.insert('payments', {
        businessId,
        clientId,
        amountCents: n,
        date: DATE,
        method: 'cash',
        allocatedCents: 0,
        createdBy: member._id,
      })
    }
    await ctx.db.patch('clients', clientId, { creditCents: total })
  })
  return { ...env, clientId, total }
}

/** The answer of a `credit:check` that went through everyone. */
async function finished(t: TestConvex, args: { repair?: boolean }) {
  const result = await t.action(internal.credit.check, args)
  if (!result.done) throw new Error(result.message)
  return result
}

describe('credit:check', () => {
  it('finds every total right after real changes, and changes nothing', async () => {
    const env = await setup()
    for (const step of [
      { kind: 'fromClient', client: 0, cents: 50_000, split: true },
      { kind: 'refundCredit', client: 0, cents: 700 },
      { kind: 'fromJob', job: 2, cents: 50_000 },
    ] satisfies Step[]) {
      await apply(env, step)
    }
    const before = await env.t.run((ctx) => ctx.db.query('clients').collect())
    const result = await finished(env.t, {})
    expect(result).toEqual({ done: true, checked: before.length, wrong: [] })
    expect(await env.t.run((ctx) => ctx.db.query('clients').collect())).toEqual(
      before,
    )
  })

  it('names a wrong total, and puts it right only when asked to', async () => {
    const env = await setup()
    const { t, clientIds } = env
    await apply(env, {
      kind: 'fromClient',
      client: 1,
      cents: 500,
      split: false,
    })
    await setCredit(t, clientIds[1], 777)
    // A change moves the credit by what it adds: a wrong total stays wrong.
    await apply(env, {
      kind: 'fromClient',
      client: 1,
      cents: 100,
      split: false,
    })
    expect(await stored(t, clientIds[1])).toBe(877)

    const wrong = [
      { clientId: clientIds[1], storedCents: 877, countedCents: 600 },
    ]
    expect((await finished(t, {})).wrong).toEqual(wrong)
    expect(await stored(t, clientIds[1])).toBe(877)
    const repaired = await finished(t, { repair: true })
    expect(repaired.wrong).toEqual(wrong)
    expect(await stored(t, clientIds[1])).toBe(600)
    expect((await finished(t, { repair: true })).wrong).toEqual([])
    await expectCachesFresh(t)
  })

  it('recounts a long history in pages, and leaves nothing behind', async () => {
    const { t, clientId, total } = await withPayments(1_100)
    expect((await finished(t, {})).wrong).toEqual([])
    await setCredit(t, clientId, 5)
    const result = await finished(t, { repair: true })
    expect(result.wrong).toEqual([
      { clientId, storedCents: 5, countedCents: total },
    ])
    expect(await stored(t, clientId)).toBe(total)
    expect(
      await t.run((ctx) => ctx.db.query('creditChecks').collect()),
    ).toEqual([])
  })
})

describe('a credit:check that stops early', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** Thirty more clients with no payments, the last with a wrong total. */
  async function many() {
    const env = await setup()
    const ids = await env.t.run(async (ctx) => {
      const { _id, _creationTime, ...client } = (await ctx.db.get(
        'clients',
        env.clientIds[0],
      ))!
      const added: Array<Id<'clients'>> = []
      for (let n = 0; n < 30; n++) {
        added.push(
          await ctx.db.insert('clients', {
            ...client,
            creditCents: n === 29 ? 5 : 0,
          }),
        )
      }
      return added
    })
    return { ...env, lastId: ids[29] }
  }
  const argsOf = (command: string) =>
    JSON.parse(/'(.*)'/.exec(command)![1]) as {
      repair?: boolean
      cursor?: string
    }

  it('says it isn’t done, in a shape no finished one has, and how to go on', async () => {
    const { t, lastId } = await many()
    let now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 5 * 60 * 1000))
    const part = await t.action(internal.credit.check, { repair: true })
    vi.restoreAllMocks()
    expect(part).toEqual({
      done: false,
      message: expect.stringContaining('NOT FINISHED'),
      stopped: 'time',
      checkedSoFar: 20,
      wrongSoFar: [],
      goOnWith: expect.stringContaining('npx convex run credit:check'),
    })
    expect(part).not.toHaveProperty('wrong')
    if (part.done) return
    const args = argsOf(part.goOnWith)
    expect(args).toEqual({ repair: true, cursor: expect.any(String) })
    const rest = await t.action(internal.credit.check, args)
    expect(rest).toMatchObject({
      done: true,
      wrong: [{ clientId: lastId, storedCents: 5, countedCents: 0 }],
    })
    expect(await stored(t, lastId)).toBe(0)
  })

  it('goes on from the client it couldn’t finish, not past them', async () => {
    const { t, clientId } = await withPayments(1_100)
    await setCredit(t, clientId, 5)
    // Every try meets a change, the way it goes when payments never stop.
    longPages.fail = true
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.useFakeTimers()
    try {
      const running = t.action(internal.credit.check, {})
      await vi.runAllTimersAsync()
      const part = await running
      expect(part).toMatchObject({ done: false, stopped: 'changes' })
      if (part.done) return
      longPages.fail = false
      vi.useRealTimers()
      const rest = await t.action(internal.credit.check, argsOf(part.goOnWith))
      expect(rest).toMatchObject({ done: true, wrong: [{ clientId }] })
    } finally {
      longPages.fail = false
      vi.useRealTimers()
    }
  })
})

describe('a recount while the app is in use', () => {
  /** Checks a client `size` payments at a time, with `between` after each page. */
  async function check(
    t: TestConvex,
    clientId: Id<'clients'>,
    size: number,
    between: () => Promise<void>,
  ) {
    const runId = crypto.randomUUID()
    for (let pages = 0; pages < 300; pages++) {
      const { count } = await t.run((ctx) =>
        checkCreditPage(ctx, clientId, { runId, size, repair: true }),
      )
      if (count) return count
      await between()
    }
    throw new Error('The check never ended')
  }

  it('counts every change once, whatever changes between its pages', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stepArb, { minLength: 8, maxLength: 20 }),
        fc.array(stepArb, { maxLength: 15 }),
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: -500, max: 500 }),
        async (before, during, size, drift) => {
          const env = await setup()
          const { t, clientIds } = env
          for (const step of before) await apply(env, step)
          const [clientId] = clientIds
          const merged = (await getDoc(t, 'clients', clientId)).mergedIntoId
          // Merged in one direction only would hide the drift with the client.
          if (merged) return
          const right = await stored(t, clientId)
          await setCredit(t, clientId, right + drift)
          const queue = during.filter((step) => step.kind !== 'merge')
          const count = await check(t, clientId, size, async () => {
            for (const step of queue.splice(0, 2)) await apply(env, step)
          })
          expect(count.storedCents - count.countedCents).toBe(drift)
          for (const step of queue) await apply(env, step)
          await expectCachesFresh(t)
        },
      ),
      { numRuns: 40 },
    )
  }, 120_000)

  it('starts over after a merge brought payments in behind it', async () => {
    const env = await withPayments(3)
    const { t, clientId, total } = env
    const pay = (client: number, amount: number) =>
      apply(env, { kind: 'fromClient', client, cents: amount, split: false })
    await pay(1, 900)
    for (const amount of [10, 20, 30]) await pay(0, amount)
    let merged = false
    // The first page ends past the other client's payment.
    const count = await check(t, clientId, 5, async () => {
      if (merged) return
      merged = true
      await apply(env, { kind: 'merge', from: 1, into: 0 })
    })
    const right = total + 60 + 900
    expect(count).toEqual({ storedCents: right, countedCents: right })
    await expectCachesFresh(t)
  })

  it('a check that stopped is dropped by a change an hour later', async () => {
    const env = await withPayments(6)
    const { t, clientId } = env
    await t.run((ctx) =>
      checkCreditPage(ctx, clientId, {
        runId: 'stopped',
        size: 3,
        repair: false,
      }),
    )
    const checks = () => t.run((ctx) => ctx.db.query('creditChecks').collect())
    const add = () =>
      apply(env, { kind: 'fromClient', client: 0, cents: 10, split: false })
    await add()
    expect(await checks()).toHaveLength(1)
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.now() + 61 * 60 * 1000)
      await add()
    } finally {
      vi.useRealTimers()
    }
    expect(await checks()).toEqual([])
    await expectCachesFresh(t)
  })
})
