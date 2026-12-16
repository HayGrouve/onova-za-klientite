import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { CenteredMessage } from '#/components/centered-message'
import { NewJobForm } from '#/components/new-job/new-job-form'
import { Spinner } from '#/components/ui/spinner'
import { useViewer } from '#/hooks/use-viewer'
import { m } from '#/paraglide/messages.js'
import { withFound } from '#/components/new-job/use-known-clients'
import { isValidDate } from '../../../shared/dates'

export const Route = createFileRoute('/_app/new')({
  // From an item's page: its client is chosen already and the job links to it.
  // From a day on Today's calendar: the job starts with that date (D125).
  validateSearch: (
    search: Record<string, unknown>,
  ): { clientId?: string; itemId?: string; date?: string } => ({
    ...(typeof search.clientId === 'string'
      ? { clientId: search.clientId }
      : {}),
    ...(typeof search.itemId === 'string' ? { itemId: search.itemId } : {}),
    ...(typeof search.date === 'string' && isValidDate(search.date)
      ? { date: search.date }
      : {}),
  }),
  component: NewJobPage,
})

function NewJobPage() {
  const { business } = useViewer()
  const { clientId, itemId, date } = Route.useSearch()
  const context = useQuery(api.newJob.context, { businessId: business._id })
  // The stages, for the slot that names where the new job starts (D122).
  const settings = useQuery(api.businesses.settings, {
    businessId: business._id,
  })
  // Opened from a client or item the lists had no room for (D133).
  const missing =
    context?.more &&
    ((clientId && !context.clients.some((entry) => entry.id === clientId)) ||
      (itemId && !context.items.some((entry) => entry.id === itemId)))
  const found = useQuery(
    api.newJob.findClients,
    missing && clientId
      ? { businessId: business._id, texts: [], clientId }
      : 'skip',
  )
  if (!context || !settings || (missing && clientId && !found)) {
    return (
      <CenteredMessage>
        <Spinner className="size-6 text-muted-foreground" />
        <span className="sr-only">{m.loading()}</span>
      </CenteredMessage>
    )
  }
  const clients = withFound(context.clients, found?.clients)
  const items = withFound(context.items, found?.items)
  // Anything that isn't in this business's lists is ignored: "+" opens blank.
  const client = clients.find((entry) => entry.id === clientId)
  const item = items.find(
    (entry) => entry.id === itemId && entry.clientId === client?.id,
  )
  // A new job can start anywhere but Cancelled.
  const stages = settings.stages.filter((stage) => stage.group !== 'cancelled')
  return (
    <NewJobForm
      key={business._id}
      business={business}
      clients={clients}
      services={context.services}
      stages={stages}
      start={
        client
          ? {
              client: { id: client.id, name: client.name },
              item: item && { id: item.id, name: item.name },
            }
          : undefined
      }
      items={items}
      more={context.more ?? false}
      startDate={date}
    />
  )
}
