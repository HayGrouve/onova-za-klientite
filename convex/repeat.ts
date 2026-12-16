import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import { todayInSofia } from '../shared/dates'
import { createNextInSeries } from './lib/repeat'

const BATCH = 50

/**
 * The daily repeat run (Q6): every job whose date has arrived gets its next
 * job. Idempotent, and it goes on batch by batch until it has been through all
 * of them, so one business's jobs never keep another's waiting (D131). Returns
 * how many jobs this batch made. `today` is for tests and for the next batch;
 * the cron passes nothing.
 */
export const run = internalMutation({
  args: { today: v.optional(v.string()), cursor: v.optional(v.string()) },
  returns: v.number(),
  handler: async (ctx, args) => {
    const today = args.today ?? todayInSofia(Date.now())
    // A cursor, not "the first 50 again": a job that can't go on right now
    // keeps its place in the index, and must not be read for ever.
    const due = await ctx.db
      .query('jobs')
      .withIndex('by_next_repeat', (q) =>
        q.gt('nextRepeatOn', '').lte('nextRepeatOn', today),
      )
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH })
    let created = 0
    for (const job of due.page) {
      if (await createNextInSeries(ctx, job, today)) created += 1
    }
    if (!due.isDone) {
      await ctx.scheduler.runAfter(0, internal.repeat.run, {
        today,
        cursor: due.continueCursor,
      })
    }
    return created
  },
})
