import { useQueries } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useMemo } from 'react'
import { useViewer } from '#/hooks/use-viewer'
import { api } from '../../convex/_generated/api'

type Room = FunctionReturnType<typeof api.limits.room>

/**
 * How much more the account can hold (D139), to say so before anyone types
 * what can't be saved. Nothing while it isn't known, also to a Worker, who
 * adds nothing: the server checks again, so a screen never waits for this or
 * breaks without it (hence `useQueries`, which hands an error back).
 */
export function useRoom(wanted = true): Room | undefined {
  const { business } = useViewer()
  const asks = wanted && business.role !== 'worker'
  const { room } = useQueries(
    useMemo(
      (): Parameters<typeof useQueries>[0] =>
        asks
          ? {
              room: {
                query: api.limits.room,
                args: { businessId: business._id },
              },
            }
          : {},
      [asks, business._id],
    ),
  ) as { room?: Room | Error }
  return room instanceof Error ? undefined : room
}
