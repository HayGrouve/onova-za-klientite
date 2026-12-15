import { v } from 'convex/values'
import { businessQuery, requireRole } from './lib/auth'
import type { Doc } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { BUSINESS_TABLE_NAMES, queryByBusiness } from './lib/businessTables'
import type { BusinessTable } from './lib/businessTables'
import { fail } from './lib/errors'

/** A stored file goes out with a link to download it. */
const withUrl = async (ctx: QueryCtx, row: Doc<BusinessTable>) =>
  'storageId' in row
    ? { ...row, url: await ctx.storage.getUrl(row.storageId) }
    : row

const PAGE_ROWS = 250
/** A job can hold very many lines, so a page also ends at this size. */
const PAGE_BYTES = 4_000_000

/**
 * Everything the business holds (GDPR export), a page of one table at a time:
 * one answer can't hold a busy business (D138). Start with no `at`, then ask
 * with each `next` until it is null; every table comes, the empty ones too.
 * The browser turns the pages into a zip: data.json plus one CSV per table.
 * Owner only.
 */
export const page = businessQuery({
  args: {
    at: v.optional(
      v.object({ table: v.string(), cursor: v.union(v.string(), v.null()) }),
    ),
  },
  returns: v.object({
    business: v.any(),
    table: v.string(),
    rows: v.array(v.any()),
    next: v.union(
      v.null(),
      v.object({ table: v.string(), cursor: v.union(v.string(), v.null()) }),
    ),
  }),
  handler: async (ctx, { at }) => {
    requireRole(ctx.member, 'owner')
    const index = at
      ? BUSINESS_TABLE_NAMES.indexOf(at.table as BusinessTable)
      : 0
    if (index < 0) fail('invalid', { field: 'table' })
    const table = BUSINESS_TABLE_NAMES[index]
    const result = await queryByBusiness(ctx, table, ctx.business._id).paginate(
      {
        numItems: PAGE_ROWS,
        cursor: at?.cursor ?? null,
        maximumBytesRead: PAGE_BYTES,
      },
    )
    const after = BUSINESS_TABLE_NAMES.at(index + 1)
    return {
      business: ctx.business,
      table,
      rows: await Promise.all(result.page.map((row) => withUrl(ctx, row))),
      next: !result.isDone
        ? { table, cursor: result.continueCursor }
        : after
          ? { table: after, cursor: null }
          : null,
    }
  },
})

/**
 * The whole export in one answer. Only an app version from before `page` still
 * asks for it; it fails past 8,192 rows in a table.
 */
export const all = businessQuery({
  args: {},
  returns: v.object({
    exportedAt: v.number(),
    business: v.any(),
    tables: v.record(v.string(), v.array(v.any())),
  }),
  handler: async (ctx) => {
    requireRole(ctx.member, 'owner')
    const tables: Record<string, unknown[]> = {}
    for (const table of BUSINESS_TABLE_NAMES) {
      const rows = await queryByBusiness(ctx, table, ctx.business._id).collect()
      tables[table] = await Promise.all(rows.map((row) => withUrl(ctx, row)))
    }
    return { exportedAt: Date.now(), business: ctx.business, tables }
  },
})
