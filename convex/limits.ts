import { v } from 'convex/values'
import { roomLeft } from '../shared/limits'
import type { Limited } from '../shared/limits'
import { internal } from './_generated/api'
import { internalMutation } from './_generated/server'
import {
  isCountedOrCounting,
  recountPage,
  startRecount,
  usedByAccount,
} from './lib/accountLimits'
import { businessQuery, requireRole } from './lib/auth'

const vAmounts = v.object({
  clients: v.number(),
  jobs: v.number(),
  storageBytes: v.number(),
})

/**
 * How much more the account can hold (D139), so a form can say that nothing
 * more fits before anyone fills it in. What it holds already is over all the
 * Owner's businesses, so only the Owner gets that.
 */
export const room = businessQuery({
  args: {},
  returns: v.object({ left: vAmounts, used: v.optional(vAmounts) }),
  handler: async (ctx) => {
    requireRole(ctx.member, 'manager')
    const of = (what: Limited) => usedByAccount(ctx, ctx.business._id, what)
    const used = {
      clients: await of('clients'),
      jobs: await of('jobs'),
      storageBytes: await of('storageBytes'),
    }
    return {
      left: {
        clients: roomLeft('clients', used.clients),
        jobs: roomLeft('jobs', used.jobs),
        storageBytes: roomLeft('storageBytes', used.storageBytes),
      },
      ...(ctx.member.role === 'owner' && { used }),
    }
  },
})

const BUSINESSES_PER_PAGE = 50
const CLIENTS_PER_PAGE = 500

/**
 * Counts the clients of every business from the records (`clientCounts`, D139).
 * Every production deploy runs it with `onlyMissing`, for the businesses that
 * have no count yet (scripts/vercel-build.sh). By hand it checks and repairs
 * every count, or with a `businessId` one:
 *
 *   npx convex run limits:recount '{}'          (add `--prod` for production)
 *
 * Safe to run twice and while the app is in use: a second run takes the place
 * of the first, and the old count stays in use until the new one is done. It
 * only writes `clientCounts`. A business it hasn't come to yet gets its count
 * with its first new client.
 */
export const recount = internalMutation({
  args: {
    businessId: v.optional(v.id('businesses')),
    /** The recount under way, for its next page. */
    runId: v.optional(v.string()),
    /** The next page of businesses. */
    cursor: v.optional(v.string()),
    /** Leave out a business that is counted, or is being counted now. */
    onlyMissing: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, { businessId, runId, cursor, onlyMissing }) => {
    if (businessId) {
      if (runId) await recountPage(ctx, businessId, runId, CLIENTS_PER_PAGE)
      else await startRecount(ctx, businessId)
      return null
    }
    const page = await ctx.db
      .query('businesses')
      .paginate({ cursor: cursor ?? null, numItems: BUSINESSES_PER_PAGE })
    // Each in its own transaction: one reads up to a thousand clients.
    for (const business of page.page) {
      if (onlyMissing && (await isCountedOrCounting(ctx, business._id))) {
        continue
      }
      await ctx.scheduler.runAfter(0, internal.limits.recount, {
        businessId: business._id,
      })
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.limits.recount, {
        cursor: page.continueCursor,
        onlyMissing,
      })
    }
    return null
  },
})
