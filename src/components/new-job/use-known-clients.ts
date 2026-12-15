import { useConvex } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import type { ItemRef } from '#/components/new-job/types'
import type { ClientCandidate } from '../../../shared/search'

type Known = { clients: ClientCandidate[]; items: ItemRef[] }

/** The loaded ones, then the looked-up ones that aren't among them. */
export function withFound<T extends { id: string }>(
  known: T[],
  found: T[] = [],
) {
  if (found.length === 0) return known
  const ids = new Set(known.map((entry) => entry.id))
  const added = found.filter((entry) => !ids.has(entry.id))
  return added.length ? [...known, ...added] : known
}

/**
 * The clients and items "+" matches its line to. They are loaded whole, but a
 * business can have more than fit (`more`): then whoever the line names is
 * looked up on the server and added to them (D133), so an existing client is
 * never taken for a new one. With no `more`, nothing is ever asked.
 */
export function useKnownClients(
  businessId: Id<'businesses'>,
  listed: Known & { more: boolean },
  /** The words of the line to look up, as it was last read. */
  texts: string[],
) {
  const convex = useConvex()
  const { more } = listed
  const [found, setFound] = useState<Known>({ clients: [], items: [] })
  const latest = useRef(found)

  /** Everything known once these words are looked up. */
  const lookUp = async (asked: string[]): Promise<Known> => {
    if (more && asked.length) {
      const result = await convex.query(api.newJob.findClients, {
        businessId,
        texts: asked,
      })
      latest.current = {
        clients: withFound(latest.current.clients, result.clients),
        items: withFound(latest.current.items, result.items),
      }
      setFound(latest.current)
    }
    return all(latest.current)
  }
  const all = (extra: Known): Known => ({
    clients: withFound(listed.clients, extra.clients),
    items: withFound(listed.items, extra.items),
  })

  const key = texts.join('\n')
  const lookUpRef = useRef(lookUp)
  lookUpRef.current = lookUp
  useEffect(() => {
    // A failed look-up is asked again by the next word, and before saving.
    if (key) lookUpRef.current(key.split('\n')).catch(() => undefined)
  }, [key])

  return { ...all(found), lookUp }
}
