import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel'
import { internalMutation } from './_generated/server'
import type { QueryCtx } from './_generated/server'
import { canRegroupStage, canRemoveStage, groupedOrder } from '../shared/stages'
import { logActivity } from './lib/activity'
import {
  businessMutation,
  businessQuery,
  getOwned,
  requireRole,
} from './lib/auth'
import type { BusinessMutationCtx } from './lib/auth'
import { fail } from './lib/errors'
import { insertStage } from './lib/insertStage'
import {
  continueStageMove,
  deleteStage,
  getOpenStage,
  moveStageJobs,
} from './lib/stageMove'
import { optionalText, requiredText } from './lib/validate'
import { vStageColor, vStageGroup } from './validators'

async function stagesOf(ctx: QueryCtx & { business: Doc<'businesses'> }) {
  return await ctx.db
    .query('stages')
    .withIndex('by_business_order', (q) => q.eq('businessId', ctx.business._id))
    .collect()
}

async function hasJobs(ctx: BusinessMutationCtx, stage: Doc<'stages'>) {
  const job = await ctx.db
    .query('jobs')
    .withIndex('by_business_stage', (q) =>
      q.eq('businessId', ctx.business._id).eq('stageId', stage._id),
    )
    .first()
  return job !== null
}

export const add = businessMutation({
  args: {
    name: v.string(),
    group: vStageGroup,
    color: v.optional(vStageColor),
  },
  returns: v.id('stages'),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'owner')
    const name = requiredText(args.name, 'name', 40)
    const stageId = await insertStage(ctx, {
      name,
      group: args.group,
      color: args.color ?? 'gray',
    })
    await logActivity(ctx, {
      type: 'stage.added',
      data: { name, toId: stageId },
    })
    return stageId
  },
})

/**
 * Rename, recolour or regroup. Regrouping moves its jobs' group with it.
 * Returns false while there are more of them than fit in here (D156).
 */
export const update = businessMutation({
  args: {
    stageId: v.id('stages'),
    name: v.optional(v.string()),
    color: v.optional(vStageColor),
    group: v.optional(vStageGroup),
    clientName: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'owner')
    const stage = await getOwned(ctx, 'stages', args.stageId)
    const patch: Partial<Doc<'stages'>> = {}
    let done = true
    if (args.name !== undefined)
      patch.name = requiredText(args.name, 'name', 40)
    if (args.color !== undefined) patch.color = args.color
    if (args.clientName !== undefined) {
      patch.clientName = optionalText(args.clientName, 'clientName', 40)
    }
    if (args.group !== undefined && args.group !== stage.group) {
      if (
        canRegroupStage(await stagesOf(ctx), stage._id, args.group) !== 'ok'
      ) {
        fail('stage.lastInGroup')
      }
      if (stage.moving) fail('stage.moving')
      patch.group = args.group
    }
    await ctx.db.patch('stages', stage._id, patch)
    if (patch.group !== undefined) {
      // A regrouped stage joins the end of its new group, so groups stay together.
      const ids = groupedOrder(await stagesOf(ctx), stage._id)
      for (const [order, stageId] of ids.entries()) {
        await ctx.db.patch('stages', stageId, { order })
      }
      done = await moveStageJobs(
        ctx,
        { ...stage, ...patch },
        { startedAt: Date.now() },
      )
    }
    await logActivity(ctx, {
      type: 'stage.edited',
      data: { from: stage.name, to: patch.name ?? stage.name, toId: stage._id },
    })
    return done
  },
})

export const reorder = businessMutation({
  args: { stageIds: v.array(v.id('stages')) },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'owner')
    for (const stageId of args.stageIds) await getOwned(ctx, 'stages', stageId)
    const stages = await stagesOf(ctx)
    const ids = new Set<string>(args.stageIds)
    if (
      args.stageIds.length !== ids.size ||
      ids.size !== stages.length ||
      stages.some((stage) => !ids.has(stage._id))
    ) {
      fail('invalid', { field: 'stageIds' })
    }
    for (const [order, stageId] of args.stageIds.entries()) {
      await ctx.db.patch('stages', stageId, { order })
    }
    await logActivity(ctx, { type: 'stages.reordered' })
    return null
  },
})

/**
 * Deletes a stage. One holding jobs needs `moveJobsTo`, and New, In progress
 * and Done each keep at least one stage. Returns false while it holds more jobs
 * than fit in here: then the last page of them deletes it (D156).
 */
export const remove = businessMutation({
  args: { stageId: v.id('stages'), moveJobsTo: v.optional(v.id('stages')) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'owner')
    const stage = await getOwned(ctx, 'stages', args.stageId)
    const target = args.moveJobsTo
      ? await getOpenStage(ctx, args.moveJobsTo)
      : null
    if (target?._id === stage._id) fail('invalid', { field: 'moveJobsTo' })

    const stages = await stagesOf(ctx)
    // Neither while its own jobs are moving nor while another's come here.
    if (
      stage.moving ||
      stages.some((other) => other.moving?.toId === stage._id)
    ) {
      fail('stage.moving')
    }
    const check = canRemoveStage(
      stages,
      stage._id,
      !target && (await hasJobs(ctx, stage)) ? 1 : 0,
    )
    if (check === 'lastInGroup') fail('stage.lastInGroup')
    if (check === 'hasJobs') fail('stage.hasJobs')

    if (target) {
      return await moveStageJobs(ctx, stage, {
        toId: target._id,
        startedAt: Date.now(),
      })
    }
    await deleteStage(ctx, stage)
    return true
  },
})

/** The next page of jobs behind a regrouped or deleted stage (D156). */
export const continueMove = internalMutation({
  args: { stageId: v.id('stages'), runId: v.string() },
  returns: v.null(),
  handler: async (ctx, { stageId, runId }) => {
    await continueStageMove(ctx, stageId, runId)
    return null
  },
})

/** Goes on with a move that stopped. One that is still going isn't disturbed. */
export const resumeMove = businessMutation({
  args: { stageId: v.id('stages') },
  returns: v.null(),
  handler: async (ctx, args) => {
    requireRole(ctx.member, 'owner')
    const stage = await getOwned(ctx, 'stages', args.stageId)
    if (stage.moving) await moveStageJobs(ctx, stage, stage.moving)
    return null
  },
})

/** The stages whose jobs are still being moved, for the screens that count them. */
export const moving = businessQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) =>
    (await stagesOf(ctx))
      .filter((stage) => stage.moving !== undefined)
      .map((stage) => stage.name),
})
