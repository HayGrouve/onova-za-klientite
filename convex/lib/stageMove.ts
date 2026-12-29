import { enterGroup, isLeaving } from '../../shared/stages'
import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { logActivity } from './activity'
import { actingMember } from './actor'
import { getOwned } from './auth'
import type { BusinessMutationCtx } from './auth'
import { fail } from './errors'
import { patchJob } from './ledger'
import { moveJobToStage } from './moveJob'

/**
 * Regrouping or deleting a stage that holds many jobs (D156). One mutation
 * can't write them all, so they go a page at a time, and `stages.moving` stays
 * on the stage until the last page: every page is either wholly done or not at
 * all, and what is left can always be told from the jobs themselves, so a run
 * that stopped is picked up where it was.
 *
 * - Regrouping: the stage has its new group from the start, so whatever enters
 *   it is right already, and the pages bring over the jobs that were in it.
 * - Deleting: the stage takes no more jobs and counts for nothing, and is
 *   deleted by the page that finds it empty.
 */

/** Each job takes about ten reads, and one function may make 4,096. */
export const STAGE_MOVE_PAGE = 50

/** A stage jobs may enter: one of this business's that isn't being deleted. */
export async function getOpenStage(
  ctx: BusinessMutationCtx,
  stageId: Id<'stages'>,
) {
  const stage = await getOwned(ctx, 'stages', stageId)
  if (isLeaving(stage)) fail('stage.moving')
  return stage
}

/**
 * Starts the move, or picks up one that stopped. The first page is done here,
 * so a stage with few jobs is finished in the same mutation. Returns whether
 * it is.
 */
export async function moveStageJobs(
  ctx: BusinessMutationCtx,
  stage: Doc<'stages'>,
  move: { toId?: Id<'stages'>; after?: number; startedAt: number },
) {
  return await movePage(ctx, stage, {
    ...move,
    // A new id: pages of an earlier run that are still waiting do nothing.
    runId: crypto.randomUUID(),
    by: ctx.member._id,
    at: Date.now(),
  })
}

/** The next page of a run, from the scheduler. */
export async function continueStageMove(
  ctx: MutationCtx,
  stageId: Id<'stages'>,
  runId: string,
) {
  const stage = await ctx.db.get('stages', stageId)
  if (!stage?.moving || stage.moving.runId !== runId) return
  const business = await ctx.db.get('businesses', stage.businessId)
  const actor = await actingMember(ctx, stage.businessId, stage.moving.by)
  // Nobody left: the business is being deleted.
  if (!business || !actor) return
  await movePage({ ...ctx, business, ...actor }, stage, stage.moving)
}

/** Returns whether it was the last page. */
async function movePage(
  ctx: BusinessMutationCtx,
  stage: Doc<'stages'>,
  moving: NonNullable<Doc<'stages'>['moving']>,
): Promise<boolean> {
  const { toId, startedAt } = moving
  const jobs = await ctx.db
    .query('jobs')
    .withIndex('by_business_stage', (q) =>
      q
        .eq('businessId', stage.businessId)
        .eq('stageId', stage._id)
        .gt('_creationTime', moving.after ?? 0),
    )
    .take(STAGE_MOVE_PAGE)
  const last = jobs.length < STAGE_MOVE_PAGE
  let after: number | undefined

  if (toId) {
    // Jobs that went are no longer in the stage: the first page is what is left.
    // `stages.remove` keeps the stage they go to until they are all there.
    const target = await getOwned(ctx, 'stages', toId)
    for (const job of jobs) await moveJobToStage(ctx, job, target)
    if (last) {
      await deleteStage(ctx, stage, toId)
      return true
    }
  } else {
    for (const job of jobs) {
      if (job.stageGroup === stage.group) continue
      await patchJob(ctx, job._id, enterGroup(job, stage.group, startedAt))
    }
    if (last) {
      await ctx.db.patch('stages', stage._id, { moving: undefined })
      return true
    }
    after = jobs[jobs.length - 1]._creationTime
  }
  await ctx.db.patch('stages', stage._id, {
    moving: { ...moving, after, at: Date.now() },
  })
  await ctx.scheduler.runAfter(0, internal.stages.continueMove, {
    stageId: stage._id,
    runId: moving.runId,
  })
  return false
}

/** Deletes an empty stage. `toId` is where its jobs went. */
export async function deleteStage(
  ctx: BusinessMutationCtx,
  stage: Doc<'stages'>,
  toId?: Id<'stages'>,
) {
  await ctx.db.delete('stages', stage._id)
  await logActivity(ctx, {
    type: 'stage.removed',
    data: { name: stage.name, fromId: stage._id, toId },
  })
}
