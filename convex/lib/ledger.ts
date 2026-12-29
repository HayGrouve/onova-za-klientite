import type { WithoutSystemFields } from 'convex/server'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  creditForJob,
  jobOwedCents,
  jobPriceCents,
  writeOffAfterPriceCents,
} from '../../shared/allocation'
import { sumCents } from '../../shared/money'
import type { BusinessMutationCtx } from './auth'
import { fail } from './errors'
import { indexChangedJob, indexInsertedJob, syncAssignments } from './jobIndex'
import { mergeCredit, moveCredit } from './credit'
import { recomputeJob, recomputeMoney } from './recompute'

/**
 * The ledger: every write to payments, allocations and costs, and to the job
 * fields money is computed from, goes through here. Each call refreshes the
 * caches it touched in the same mutation (ADR 0008), so no mutation calls
 * recompute or lists what it touched. ESLint keeps the raw writes in here.
 *
 * Inserting and changing a job also keeps what is derived from the jobs
 * (D105, D106): the stage counts and the Worker assignment rows
 * (`jobIndex.ts`). The same goes for the ones that rebuild them.
 *
 * A client's credit moves by the difference each change makes (ADR 0013,
 * `credit.ts`); everything else is recounted from its own few rows.
 */

export { checkCredit, checkCreditPage } from './credit'

export {
  clearJobIndex,
  dropStaleAssignments,
  isBuiltOrBuilding,
  rebuildPage,
  setJobSearchText,
  startRebuild,
  syncAssignments,
} from './jobIndex'

type CacheField =
  'priceCents' | 'paidCents' | 'costCents' | 'balanceCents' | 'owes'

/** A job as written: everything but the cached money, which the ledger computes. */
export type JobFields = Omit<WithoutSystemFields<Doc<'jobs'>>, CacheField>

export type JobPatch = Partial<Omit<JobFields, 'businessId'>>

/** A payment's own fields, already checked. `amountCents` is negative for a refund. */
export type PaymentFields = {
  amountCents: number
  date: string
  method: Doc<'payments'>['method']
  label?: string
  note?: string
}

type Allocation = { jobId: Id<'jobs'>; amountCents: number }

const totalCents = (rows: ReadonlyArray<{ amountCents: number }>) =>
  sumCents(rows.map((row) => row.amountCents))

export async function insertJob(ctx: MutationCtx, job: JobFields) {
  const jobId = await ctx.db.insert('jobs', {
    ...job,
    priceCents: 0,
    paidCents: 0,
    costCents: 0,
    balanceCents: 0,
    owes: false,
  })
  await recomputeJob(ctx, jobId)
  await indexInsertedJob(ctx, (await ctx.db.get('jobs', jobId))!)
  return jobId
}

/**
 * Changes a job. Lines, typed price, write-off and stage group feed its money;
 * stage, assignees, due date and client feed the counts and assignments.
 *
 * A new price takes from the write-off what it no longer leaves unpaid (D150).
 * Returns how much of it that was, for the history.
 */
export async function patchJob(
  ctx: MutationCtx,
  jobId: Id<'jobs'>,
  patch: JobPatch,
) {
  const before = await ctx.db.get('jobs', jobId)
  if (!before) fail('notFound')
  const next = { ...before, ...patch }
  const priceCents = jobPriceCents(next.lines, next.typedPriceCents)
  const { writeOff } = next
  let returnedCents = 0
  if (writeOff && priceCents !== before.priceCents) {
    const amountCents = writeOffAfterPriceCents({
      priceCents,
      paidCents: before.paidCents,
      writeOffCents: writeOff.amountCents,
    })
    returnedCents = writeOff.amountCents - amountCents
    if (returnedCents > 0) {
      patch = {
        ...patch,
        writeOff: amountCents > 0 ? { ...writeOff, amountCents } : undefined,
      }
    }
  }
  await ctx.db.patch('jobs', jobId, patch)
  await recomputeJob(ctx, jobId)
  await indexChangedJob(ctx, before, (await ctx.db.get('jobs', jobId))!)
  return { writeOffReturnedCents: returnedCents }
}

/**
 * A merge: every job of one client becomes the other's. The client is neither
 * money nor a count, so nothing is recomputed (the caller moves the client's
 * payments, and their credit with them); only the Worker assignment rows,
 * which copy the client, follow. Returns the jobs moved.
 */
export async function moveJobsToClient(
  ctx: MutationCtx,
  fromId: Id<'clients'>,
  intoId: Id<'clients'>,
) {
  const jobs = await ctx.db
    .query('jobs')
    .withIndex('by_client', (q) => q.eq('clientId', fromId))
    .collect()
  for (const job of jobs) {
    await ctx.db.patch('jobs', job._id, { clientId: intoId })
    if (job.assigneeIds.length > 0) {
      await syncAssignments(ctx, { ...job, clientId: intoId })
    }
  }
  return jobs.map((job) => job._id)
}

async function insertAllocations(
  ctx: BusinessMutationCtx,
  paymentId: Id<'payments'>,
  clientId: Id<'clients'>,
  allocations: Allocation[],
) {
  for (const allocation of allocations) {
    await ctx.db.insert('allocations', {
      businessId: ctx.business._id,
      paymentId,
      jobId: allocation.jobId,
      clientId,
      amountCents: allocation.amountCents,
    })
  }
}

/**
 * Records money from (or, negative, back to) a client, split across their
 * jobs as given. What isn't allocated is client credit.
 */
export async function recordPayment(
  ctx: BusinessMutationCtx,
  clientId: Id<'clients'>,
  fields: PaymentFields,
  allocations: Allocation[] = [],
) {
  const paymentId = await ctx.db.insert('payments', {
    businessId: ctx.business._id,
    clientId,
    ...fields,
    allocatedCents: 0,
    createdBy: ctx.member._id,
  })
  await insertAllocations(ctx, paymentId, clientId, allocations)
  await recomputeMoney(ctx, {
    paymentIds: [paymentId],
    jobIds: allocations.map((allocation) => allocation.jobId),
  })
  const { _creationTime } = (await ctx.db.get('payments', paymentId))!
  await moveCredit(ctx, clientId, [
    {
      paidAt: _creationTime,
      cents: fields.amountCents - totalCents(allocations),
    },
  ])
  return paymentId
}

/**
 * A payment taken on a job: it goes to the job, up to what the job owes, and
 * any rest is client credit. Returns the payment.
 */
export async function payJob(
  ctx: BusinessMutationCtx,
  jobId: Id<'jobs'>,
  fields: PaymentFields,
) {
  const job = (await ctx.db.get('jobs', jobId))!
  const toJob = Math.min(fields.amountCents, Math.max(jobOwedCents(job), 0))
  return await recordPayment(
    ctx,
    job.clientId,
    fields,
    toJob > 0 ? [{ jobId, amountCents: toJob }] : [],
  )
}

/**
 * Moves `amountCents` of the client's credit onto one of their jobs, from
 * their payments oldest first. Fails with `credit.notEnough` when the job
 * doesn't owe that much or the credit can't cover it (credit sitting behind a
 * refund that pays it back isn't spendable).
 */
export async function spendCredit(
  ctx: BusinessMutationCtx,
  jobId: Id<'jobs'>,
  amountCents: number,
) {
  const job = (await ctx.db.get('jobs', jobId))!
  const client = (await ctx.db.get('clients', job.clientId))!
  if (amountCents <= 0 || amountCents > creditForJob(client.creditCents, job)) {
    fail('credit.notEnough')
  }
  let left = amountCents
  const taken: Array<{ payment: Doc<'payments'>; cents: number }> = []
  // Reads on only until the amount is found.
  for await (const payment of ctx.db
    .query('payments')
    .withIndex('by_client', (q) => q.eq('clientId', client._id))) {
    const free = payment.amountCents - payment.allocatedCents
    if (payment.amountCents <= 0 || free <= 0) continue
    const cents = Math.min(free, left)
    taken.push({ payment, cents })
    left -= cents
    if (left === 0) break
  }
  if (left > 0) fail('credit.notEnough')
  for (const { payment, cents } of taken) {
    await insertAllocations(ctx, payment._id, client._id, [
      { jobId, amountCents: cents },
    ])
  }
  await recomputeMoney(ctx, {
    paymentIds: taken.map(({ payment }) => payment._id),
    jobIds: [jobId],
  })
  await moveCredit(
    ctx,
    client._id,
    taken.map(({ payment, cents }) => ({
      paidAt: payment._creationTime,
      cents: -cents,
    })),
  )
}

/**
 * Rewrites a payment: its own fields, and, when `allocations` is given, its
 * split (signed like the payment). The jobs it was on and the ones it lands
 * on are both refreshed.
 */
export async function rewritePayment(
  ctx: BusinessMutationCtx,
  paymentId: Id<'payments'>,
  fields: PaymentFields,
  allocations?: Allocation[],
) {
  // Read here: the credit moves by the difference from what is stored now.
  const payment = await ctx.db.get('payments', paymentId)
  if (!payment) fail('notFound')
  const rows = await ctx.db
    .query('allocations')
    .withIndex('by_payment', (q) => q.eq('paymentId', payment._id))
    .collect()
  if (allocations) {
    for (const row of rows) await ctx.db.delete('allocations', row._id)
    await insertAllocations(ctx, payment._id, payment.clientId, allocations)
  }
  await ctx.db.patch('payments', payment._id, fields)
  await recomputeMoney(ctx, {
    paymentIds: [payment._id],
    jobIds: [
      ...rows.map((row) => row.jobId),
      ...(allocations ?? []).map((allocation) => allocation.jobId),
    ],
  })
  const freeBefore = payment.amountCents - totalCents(rows)
  const freeNow = fields.amountCents - totalCents(allocations ?? rows)
  await moveCredit(ctx, payment.clientId, [
    { paidAt: payment._creationTime, cents: freeNow - freeBefore },
  ])
}

/**
 * Removes a payment entered by mistake, with its allocations. It does not
 * check that a job or the credit stays above zero: `payments.remove` does.
 */
export async function removePayment(
  ctx: MutationCtx,
  paymentId: Id<'payments'>,
) {
  const payment = await ctx.db.get('payments', paymentId)
  if (!payment) fail('notFound')
  const rows = await ctx.db
    .query('allocations')
    .withIndex('by_payment', (q) => q.eq('paymentId', payment._id))
    .collect()
  for (const row of rows) await ctx.db.delete('allocations', row._id)
  await ctx.db.delete('payments', payment._id)
  await recomputeMoney(ctx, { jobIds: rows.map((row) => row.jobId) })
  await moveCredit(ctx, payment.clientId, [
    {
      paidAt: payment._creationTime,
      cents: totalCents(rows) - payment.amountCents,
    },
  ])
}

export async function insertCost(
  ctx: MutationCtx,
  cost: WithoutSystemFields<Doc<'costs'>>,
) {
  const costId = await ctx.db.insert('costs', cost)
  if (cost.jobId) await recomputeJob(ctx, cost.jobId)
  return costId
}

export async function patchCost(
  ctx: MutationCtx,
  cost: Doc<'costs'>,
  patch: Partial<Pick<Doc<'costs'>, 'amountCents' | 'date' | 'label' | 'note'>>,
) {
  await ctx.db.patch('costs', cost._id, patch)
  if (cost.jobId) await recomputeJob(ctx, cost.jobId)
}

export async function removeCost(ctx: MutationCtx, cost: Doc<'costs'>) {
  await ctx.db.delete('costs', cost._id)
  if (cost.jobId) await recomputeJob(ctx, cost.jobId)
}

/** A merge: the client's payments and allocations move to the other client. */
export async function moveClientMoney(
  ctx: MutationCtx,
  fromId: Id<'clients'>,
  intoId: Id<'clients'>,
) {
  // Counted from the rows that move, not from the credit kept.
  const moved = { payments: 0, allocations: 0 }
  for (const table of ['payments', 'allocations'] as const) {
    const rows = await ctx.db
      .query(table)
      .withIndex('by_client', (q) => q.eq('clientId', fromId))
      .collect()
    for (const row of rows) {
      await ctx.db.patch(table, row._id, { clientId: intoId })
    }
    moved[table] = totalCents(rows)
  }
  await mergeCredit(ctx, fromId, intoId, moved.payments - moved.allocations)
}
