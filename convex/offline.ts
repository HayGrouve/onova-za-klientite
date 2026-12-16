import { v } from 'convex/values'
import { addDays, isValidDate, sofiaTimeToUtc } from '../shared/dates'
import { CLIENT_LIST_MAX } from '../shared/search'
import type { Doc } from './_generated/dataModel'
import { businessQuery } from './lib/auth'
import { fail } from './lib/errors'
import {
  isWorker,
  seesAppointment,
  workerAssignments,
  workerJobsIn,
  workerJobsOwing,
} from './lib/scope'

const MAX_JOBS = 300

/**
 * What must survive a basement with no signal (ADR 0010): today's and open
 * jobs with their details, and clients with their contacts. The browser keeps
 * the latest copy in IndexedDB and shows it read-only when offline. A Worker
 * keeps only their own jobs, appointments and clients (D89).
 */
export const snapshot = businessQuery({
  args: { today: v.string() },
  handler: async (ctx, { today }) => {
    if (!isValidDate(today)) fail('invalid', { field: 'today' })
    const business = ctx.business
    const stages = await ctx.db
      .query('stages')
      .withIndex('by_business_order', (q) => q.eq('businessId', business._id))
      .collect()
    const stageById = new Map(
      stages.map((stage) => [stage._id as string, stage]),
    )

    // A Worker's jobs come from their assignments, an index on them (D106).
    const worker = isWorker(ctx.member)
    const jobs = []
    for (const group of ['new', 'in_progress'] as const) {
      jobs.push(
        ...(worker
          ? await workerJobsIn(ctx, ctx.member, group, MAX_JOBS)
          : await ctx.db
              .query('jobs')
              .withIndex('by_business_group_due', (q) =>
                q.eq('businessId', business._id).eq('stageGroup', group),
              )
              .take(MAX_JOBS)),
      )
    }
    const unpaidDone = worker
      ? await workerJobsOwing(ctx, ctx.member, MAX_JOBS)
      : await ctx.db
          .query('jobs')
          .withIndex('by_business_owes', (q) =>
            q
              .eq('businessId', business._id)
              .eq('owes', true)
              .eq('stageGroup', 'done'),
          )
          .take(MAX_JOBS)

    const visibleJobs = [...jobs, ...unpaidDone]

    const from = sofiaTimeToUtc(today, 0, 0)
    const to = sofiaTimeToUtc(addDays(today, 8), 0, 0)
    const appointments = (
      await ctx.db
        .query('appointments')
        .withIndex('by_business_start', (q) =>
          q.eq('businessId', business._id).gte('start', from).lt('start', to),
        )
        .collect()
    ).filter((item) => item.cancelledAt === undefined)
    const visibleAppointments = []
    for (const item of appointments) {
      const job = item.jobId ? await ctx.db.get('jobs', item.jobId) : null
      if (seesAppointment(ctx.member, item, job)) visibleAppointments.push(item)
    }
    // The first clients by name, then those of the jobs kept, so a job never
    // loses its client's name and phone, however many clients there are (D133).
    // A Worker's are read one by one: the list isn't theirs to look through.
    const clients = new Map<string, Doc<'clients'>>()
    if (!worker) {
      for (const client of await ctx.db
        .query('clients')
        .withIndex('by_business_name', (q) => q.eq('businessId', business._id))
        .take(CLIENT_LIST_MAX))
        clients.set(client._id, client)
    }
    const alsoNeeded = [
      ...visibleJobs.map((job) => job.clientId),
      ...(worker ? (await workerAssignments(ctx)).map((r) => r.clientId) : []),
    ]
    for (const clientId of alsoNeeded) {
      if (clients.has(clientId)) continue
      const client = await ctx.db.get('clients', clientId)
      if (client) clients.set(clientId, client)
    }
    const keptClients = [...clients.values()]
      .filter((client) => client.mergedIntoId === undefined)
      .sort((a, b) => (a.name < b.name ? -1 : 1))
    const clientName = new Map(
      keptClients.map((client) => [client._id as string, client.name]),
    )

    return {
      businessName: business.name,
      words: business.words,
      today,
      jobs: visibleJobs.map((job) => {
        const stage = stageById.get(job.stageId)
        return {
          _id: job._id,
          title: job.title,
          clientId: job.clientId,
          clientName: clientName.get(job.clientId) ?? '',
          stageName: stage?.name ?? '',
          stageColor: stage?.color ?? 'gray',
          stageGroup: job.stageGroup,
          dueDate: job.dueDate,
          address: job.address,
          notes: job.notes,
          lines: job.lines.map(({ description, quantity, unitPriceCents }) => ({
            description,
            quantity,
            unitPriceCents,
          })),
          priceCents: job.priceCents,
          paidCents: job.paidCents,
          balanceCents: job.balanceCents,
        }
      }),
      appointments: visibleAppointments.map((item) => ({
        _id: item._id,
        jobId: item.jobId,
        start: item.start,
        allDay: item.allDay,
        label: item.label,
      })),
      clients: keptClients.map((client) => ({
        _id: client._id,
        name: client.name,
        isNoClient: client.isNoClient,
        phones: client.phones.map((phone) => phone.e164),
        email: client.email,
        address: client.address,
        note: client.note,
      })),
    }
  },
})
