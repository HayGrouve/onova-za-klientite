import type { Doc, Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { foldQuery, searchClients } from '../../shared/search'

/** Index hits read for each folded form: some match by address or are merged. */
const READ = 100
const MAX_QUERY = 100

/**
 * A business's clients by name or phone, as a search box over the list finds
 * them (`searchClients`), but from the search index, so it also finds the
 * ones past the end of a long list (D133). Merged clients are left out.
 */
export async function findClients(
  ctx: QueryCtx,
  businessId: Id<'businesses'>,
  text: string,
  limit: number,
  read = READ,
): Promise<Array<Doc<'clients'>>> {
  const query = text.trim().slice(0, MAX_QUERY)
  const found = new Map<string, Doc<'clients'>>()
  for (const variant of foldQuery(query)) {
    const hits = await ctx.db
      .query('clients')
      .withSearchIndex('search', (q) =>
        q.search('searchText', variant).eq('businessId', businessId),
      )
      .take(read)
    for (const client of hits) {
      if (client.mergedIntoId === undefined) found.set(client._id, client)
    }
  }
  return searchClients(
    [...found.values()].map((client) => ({
      id: client._id,
      name: client.name,
      phones: client.phones.map((phone) => phone.e164),
    })),
    query,
    limit,
  ).map(({ id }) => found.get(id)!)
}
