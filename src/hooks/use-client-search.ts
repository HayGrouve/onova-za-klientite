import { useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useState } from 'react'
import { api } from '../../convex/_generated/api'
import { useViewer } from '#/hooks/use-viewer'
import { hasRole } from '../../shared/roles'
import {
  CLIENT_LIST_MAX,
  asCandidate,
  searchClients,
} from '../../shared/search'

type ClientRow = FunctionReturnType<typeof api.clients.list>[number]

const PAUSE_MS = 250

/**
 * The clients a search box finds. Most businesses fit in the loaded list and
 * are searched in the browser, letter by letter. One with more clients than
 * the list holds also asks the server, once the typing pauses (D133).
 */
export function useClientSearch(
  clients: ClientRow[] | undefined,
  query: string,
  limit: number,
) {
  const { business } = useViewer()
  // A Worker's list is only their own clients, and is never cut this way.
  const cut =
    clients !== undefined &&
    clients.length >= CLIENT_LIST_MAX &&
    hasRole(business.role, 'manager')
  const text = query.trim()
  const [settled, setSettled] = useState(text)
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(text), PAUSE_MS)
    return () => window.clearTimeout(id)
  }, [text])

  const asks = cut && settled !== ''
  const found = useQuery(
    api.clients.search,
    asks ? { businessId: business._id, query: settled } : 'skip',
  )
  const hits = searchClients((clients ?? []).map(asCandidate), text, limit)
  if (text && asks && settled === text) {
    const listed = new Set(hits.map((client) => client._id))
    hits.push(
      ...(found ?? [])
        .filter((client) => !listed.has(client._id))
        .map(asCandidate),
    )
  }
  return {
    /** There are more clients than the list holds. */
    cut,
    /** The matches, or none while the box is empty. */
    hits: hits.slice(0, limit),
    /** The server is still looking for clients the list doesn't hold. */
    searching: cut && text !== '' && (settled !== text || found === undefined),
  }
}
