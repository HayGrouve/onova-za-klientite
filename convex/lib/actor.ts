import type { Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

/**
 * Who work that goes on without a request is done as: the member who started
 * it, else the business's owner when that member has gone. Null when nobody
 * is left.
 */
export async function actingMember(
  ctx: MutationCtx,
  businessId: Id<'businesses'>,
  memberId: Id<'memberships'>,
) {
  const starter = await ctx.db.get('memberships', memberId)
  const starterUser = starter ? await ctx.db.get('users', starter.userId) : null
  // A deactivated member can no longer act: treat them like a missing one.
  if (starter && starter.deactivatedAt === undefined && starterUser) {
    return { member: starter, user: starterUser }
  }
  const members = await ctx.db
    .query('memberships')
    .withIndex('by_business_user', (q) => q.eq('businessId', businessId))
    .collect()
  for (const member of members) {
    if (member.role !== 'owner' || member.deactivatedAt !== undefined) continue
    const user = await ctx.db.get('users', member.userId)
    if (user) return { member, user }
  }
  return null
}
