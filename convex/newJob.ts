import { v } from 'convex/values'
import { sofiaTimeToUtc, stampMoment } from '../shared/dates'
import { CLIENT_LIST_MAX } from '../shared/search'
import { firstStageOf } from '../shared/stages'
import type { Doc } from './_generated/dataModel'
import { logActivity } from './lib/activity'
import {
  businessMutation,
  businessQuery,
  getLiveClient,
  requireRole,
} from './lib/auth'
import { findClients as searchFor } from './lib/clientSearch'
import { createClient } from './lib/clientWrite'
import { fail } from './lib/errors'
import { businessStages, createJob } from './lib/jobWrite'
import { payJob } from './lib/ledger'
import { setJobRepeat } from './lib/repeat'
import { getOpenStage } from './lib/stageMove'
import { calendarDate, cents, clockTime, optionalText } from './lib/validate'
import { vPaymentMethod, vRepeatUnit } from './validators'

const MAX_PICKER_ITEMS = 4000

const vPickerClient = v.object({
  id: v.id('clients'),
  name: v.string(),
  phones: v.array(v.string()),
})
const vPickerItem = v.object({
  id: v.id('items'),
  clientId: v.id('clients'),
  name: v.string(),
  keys: v.string(),
})

/** A client a new job can be for. "No client" is a choice of its own. */
const isPickable = (client: Doc<'clients'>) =>
  !client.isNoClient &&
  client.anonymizedAt === undefined &&
  client.mergedIntoId === undefined

const pickerClient = (client: Doc<'clients'>) => ({
  id: client._id,
  name: client.name,
  phones: client.phones.map((phone) => phone.e164),
})
const pickerItem = (item: Doc<'items'>) => ({
  id: item._id,
  clientId: item.clientId,
  name: item.name,
  keys: item.searchText,
})

/**
 * What "+" needs to read a line: the clients to match, the service list and,
 * with the Items module on, each client's items (name, and the folded words
 * that include a model or plate) so a word of the line can name one. The
 * browser matches them while the line is typed; `more` says there are clients
 * or items that didn't fit, for `findClients` to look up (D133).
 */
export const context = businessQuery({
  args: {},
  returns: v.object({
    clients: v.array(vPickerClient),
    services: v.array(
      v.object({
        id: v.id('services'),
        name: v.string(),
        priceCents: v.number(),
      }),
    ),
    items: v.array(vPickerItem),
    more: v.optional(v.boolean()),
  }),
  handler: async (ctx) => {
    // Only a Manager adds a job, and this lists every client (D89).
    requireRole(ctx.member, 'manager')
    const clients = await ctx.db
      .query('clients')
      .withIndex('by_business_name', (q) =>
        q.eq('businessId', ctx.business._id),
      )
      .take(CLIENT_LIST_MAX)
    const services = ctx.business.modules.services
      ? await ctx.db
          .query('services')
          .withIndex('by_business_order', (q) =>
            q.eq('businessId', ctx.business._id),
          )
          .collect()
      : []
    const listed = clients.filter(isPickable)
    const listedIds = new Set<string>(listed.map((client) => client._id))
    const items = ctx.business.modules.items
      ? await ctx.db
          .query('items')
          .withIndex('by_business', (q) => q.eq('businessId', ctx.business._id))
          .take(MAX_PICKER_ITEMS)
      : []
    return {
      clients: listed.map(pickerClient),
      items: items
        .filter((item) => listedIds.has(item.clientId))
        .map(pickerItem),
      services: services
        .filter((service) => service.archivedAt === undefined)
        .map((service) => ({
          id: service._id,
          name: service.name,
          priceCents: service.priceCents,
        })),
      ...((clients.length === CLIENT_LIST_MAX ||
        items.length === MAX_PICKER_ITEMS) && { more: true }),
    }
  },
})

/** The parts of one line a name or phone could be in: more is not a line. */
const MAX_TEXTS = 8
const HITS_PER_TEXT = 10
const ITEMS_PER_CLIENT = 50

/**
 * The clients a "+" line could mean, by name or phone, and their items, from
 * the whole business: for one with more than `context` lists (D133).
 * `clientId` adds the one "+" was opened from; it comes from the address bar,
 * so one that isn't this business's is ignored.
 */
export const findClients = businessQuery({
  args: { texts: v.array(v.string()), clientId: v.optional(v.string()) },
  returns: v.object({
    clients: v.array(vPickerClient),
    items: v.array(vPickerItem),
  }),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'manager')
    const found = new Map<string, Doc<'clients'>>()
    const startId = args.clientId
      ? ctx.db.normalizeId('clients', args.clientId)
      : null
    const start = startId ? await ctx.db.get('clients', startId) : null
    if (start?.businessId === ctx.business._id) found.set(start._id, start)
    for (const text of args.texts.slice(0, MAX_TEXTS)) {
      for (const client of await searchFor(
        ctx,
        ctx.business._id,
        text,
        HITS_PER_TEXT,
      ))
        found.set(client._id, client)
    }
    const clients = [...found.values()].filter(isPickable)
    const items = []
    if (ctx.business.modules.items) {
      for (const client of clients) {
        items.push(
          ...(await ctx.db
            .query('items')
            .withIndex('by_client', (q) => q.eq('clientId', client._id))
            .take(ITEMS_PER_CLIENT)),
        )
      }
    }
    return { clients: clients.map(pickerClient), items: items.map(pickerItem) }
  },
})

const vClientChoice = v.union(
  v.object({ kind: v.literal('existing'), clientId: v.id('clients') }),
  v.object({
    kind: v.literal('new'),
    name: v.string(),
    phone: v.optional(v.string()),
  }),
  v.object({ kind: v.literal('none') }),
)

/**
 * Saves the "+" line in one mutation: the client if new, the job, the
 * deposit allocated to it, and the appointment or due date. At most two
 * required fields: client (or "No client") and title.
 *
 * `deposit` is any payment received now. With a `label` it is a deposit;
 * without one it is an ordinary payment, as for a walk-in who paid in full.
 * `done` saves the job straight into the first Done-group stage.
 */
export const save = businessMutation({
  args: {
    client: vClientChoice,
    title: v.string(),
    typedPriceCents: v.optional(v.number()),
    deposit: v.optional(
      v.object({
        amountCents: v.number(),
        date: v.string(),
        method: vPaymentMethod,
        label: v.optional(v.string()),
      }),
    ),
    when: v.optional(
      v.object({
        date: v.string(),
        time: v.optional(v.object({ hour: v.number(), minute: v.number() })),
      }),
    ),
    dueDate: v.optional(v.string()),
    /** Items the job is for, when "+" is started from an item. They must be the client's own. */
    itemIds: v.optional(v.array(v.id('items'))),
    /** Where the job starts, when not in the first New stage (D122). Never a Cancelled one. */
    stageId: v.optional(v.id('stages')),
    /** Saved as done: the first Done stage, whatever `stageId` says. */
    done: v.optional(v.boolean()),
    repeat: v.optional(
      v.object({
        every: v.number(),
        unit: vRepeatUnit,
      }),
    ),
  },
  returns: v.object({ jobId: v.id('jobs'), clientId: v.id('clients') }),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'manager')

    let clientId
    if (args.client.kind === 'existing') {
      clientId = (await getLiveClient(ctx, args.client.clientId))._id
    } else if (args.client.kind === 'none') {
      const noClientId = ctx.business.noClientId
      if (!noClientId) fail('notFound', { table: 'clients' })
      clientId = noClientId
    } else {
      clientId = await createClient(ctx, {
        name: args.client.name,
        phones: args.client.phone ? [{ number: args.client.phone }] : [],
      })
    }

    let stageId
    if (args.done) {
      const doneStage = firstStageOf(await businessStages(ctx), 'done')
      if (!doneStage) fail('notFound', { table: 'stages' })
      stageId = doneStage._id
    } else if (args.stageId) {
      const stage = await getOpenStage(ctx, args.stageId)
      if (stage.group === 'cancelled') fail('invalid', { field: 'stageId' })
      stageId = stage._id
    }

    const jobId = await createJob(ctx, {
      clientId,
      title: args.title,
      stageId,
      typedPriceCents: args.typedPriceCents,
      dueDate: args.dueDate,
      itemIds: args.itemIds,
      source: 'manual',
    })

    // Q9: a deposit is money received, allocated to the new job; the rest is credit.
    if (args.deposit) {
      const amountCents = cents(args.deposit.amountCents, 'deposit')
      if (amountCents === 0) fail('payment.zero')
      const paymentId = await payJob(ctx, jobId, {
        amountCents,
        date: calendarDate(args.deposit.date, 'depositDate'),
        method: args.deposit.method,
        label: optionalText(args.deposit.label, 'label', 100),
      })
      await logActivity(ctx, {
        type: 'payment.added',
        jobId,
        clientId,
        paymentId,
        data: { amountCents, note: args.deposit.label },
      })
    }

    if (args.when) {
      const date = calendarDate(args.when.date, 'when')
      const time = clockTime(args.when.time, 'time')
      await ctx.db.insert('appointments', {
        businessId: ctx.business._id,
        jobId,
        clientId,
        start: sofiaTimeToUtc(date, time?.hour ?? 0, time?.minute ?? 0),
        allDay: !time,
        assigneeIds: [],
      })
      await logActivity(ctx, {
        type: 'appointment.added',
        jobId,
        clientId,
        data: { to: stampMoment(date, time) },
      })
    }
    // Repeating needs the job's date; without one the switch is ignored.
    if (args.repeat && (args.when || args.dueDate)) {
      await setJobRepeat(ctx, (await ctx.db.get('jobs', jobId))!, args.repeat)
    }
    return { jobId, clientId }
  },
})
