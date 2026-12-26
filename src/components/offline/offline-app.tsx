import {
  CaretLeftIcon,
  ChatCircleIcon,
  ClipboardTextIcon,
  PhoneIcon,
  SunIcon,
  UsersIcon,
  WifiSlashIcon,
} from '@phosphor-icons/react'
import { cn } from 'cn'
import { useState } from 'react'
import { ReloadNotice } from '#/components/offline/reload-notice'
import { EmptyState } from '#/components/page'
import { StageBadge } from '#/components/stage-badge'
import { Button, buttonVariants } from '#/components/ui/button'
import { formatDay, formatVisitTime } from '#/i18n/dates'
import type { SavedSnapshot, Snapshot } from '#/lib/offline-store'
import { m } from '#/paraglide/messages.js'
import { todayInSofia } from '../../../shared/dates'
import { isJobLate } from '../../../shared/stages'
import { formatMoney, lineTotalCents } from '../../../shared/money'
import { formatPhone, telHref, viberHref } from '../../../shared/phone-format'
import { formatQuantity } from '../../../shared/quantity'
import { arrangeToday, isVisitOn } from '../../../shared/today'

type Job = Snapshot['jobs'][number]
type Client = Snapshot['clients'][number]
type Tab = 'today' | 'jobs' | 'clients'
type Opened = { job: Job } | { client: Client }

const SAVED = new Intl.DateTimeFormat('bg-BG', {
  day: 'numeric',
  month: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Europe/Sofia',
})

function JobLine({
  job,
  today,
  onOpen,
}: {
  job: Job
  today: string
  onOpen: () => void
}) {
  const late = isJobLate(job, today)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full flex-col gap-1 rounded-2xl pressable px-4 py-3 text-left"
      >
        <span className="flex items-start justify-between gap-3">
          <span className="font-medium">{job.title}</span>
          <StageBadge name={job.stageName} group={job.stageGroup} />
        </span>
        <span className="flex justify-between gap-3 text-sm text-muted-foreground">
          <span className="truncate">{job.clientName}</span>
          {job.dueDate && (
            <span className={cn(late && 'font-medium text-destructive')}>
              {late
                ? m.late_since({ date: formatDay(job.dueDate, today) })
                : m.due_short({ date: formatDay(job.dueDate, today) })}
            </span>
          )}
        </span>
      </button>
    </li>
  )
}

/**
 * The read-only app for a cold start with no signal (ADR 0010): today's
 * appointments, open jobs with their details and client contacts, from the
 * last saved snapshot. Clerk can't load offline, so it doesn't wait for auth.
 */
export function OfflineApp({ saved }: { saved: SavedSnapshot | null }) {
  const [tab, setTab] = useState<Tab>('today')
  // The record open over the tab. Back closes it, so the tab stays as it was.
  const [opened, setOpened] = useState<Opened | null>(null)
  if (!saved) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
        <WifiSlashIcon className="size-10 text-muted-foreground" />
        <p role="status">{m.offline_no_snapshot()}</p>
        <Button size="xl" onClick={() => window.location.reload()}>
          {m.offline_retry()}
        </Button>
      </main>
    )
  }
  const { data } = saved
  const today = todayInSofia(Date.now())
  const jobsById = new Map(data.jobs.map((job) => [job._id as string, job]))
  const clientsById = new Map(
    data.clients.map((client) => [client._id as string, client]),
  )
  // Once each, as on Today: a late job with a visit is under the visit (D61).
  const arranged = arrangeToday({
    appointments: data.appointments
      .filter((item) => isVisitOn(item, today))
      .map((item) => ({
        ...item,
        job: item.jobId ? jobsById.get(item.jobId) : undefined,
      })),
    upcoming: [],
    overdue: data.jobs.filter((job) => isJobLate(job, today)),
    dueSoon: [],
    doneUnpaid: [],
  })
  const todayIsEmpty =
    arranged.appointments.length + arranged.overdue.length === 0
  const tabs = [
    ['today', SunIcon, m.offline_today()],
    ['jobs', ClipboardTextIcon, data.words.job.plural],
    ['clients', UsersIcon, data.words.client.plural],
  ] as const
  const back = (
    <Button
      variant="ghost"
      className="h-11 w-fit"
      onClick={() => setOpened(null)}
    >
      <CaretLeftIcon data-icon="inline-start" />
      {m.offline_back()}
    </Button>
  )

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col pb-24">
      <header className="flex flex-col gap-1 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-2">
        <span className="text-sm font-medium">{data.businessName}</span>
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          <WifiSlashIcon className="size-5 shrink-0" />
          <span>
            {m.offline_edit_blocked()}{' '}
            {m.offline_updated({ when: SAVED.format(saved.savedAt) })}
          </span>
        </div>
        <ReloadNotice className="mx-0 mt-1 mb-0" />
      </header>

      <main className="flex flex-1 flex-col">
        {!opened && (
          <h1 className="sr-only">{tabs.find(([key]) => key === tab)?.[2]}</h1>
        )}
        {opened && 'job' in opened ? (
          <section className="flex flex-col gap-3 px-4">
            {back}
            <h1 className="text-2xl font-semibold">{opened.job.title}</h1>
            <StageBadge
              name={opened.job.stageName}
              group={opened.job.stageGroup}
              className="w-fit"
            />
            {clientsById.get(opened.job.clientId) && (
              <button
                type="button"
                className="w-fit text-left font-medium text-primary"
                onClick={() =>
                  setOpened({ client: clientsById.get(opened.job.clientId)! })
                }
              >
                {opened.job.clientName}
              </button>
            )}
            {opened.job.address && (
              <p className="text-sm text-muted-foreground">
                {opened.job.address}
              </p>
            )}
            <ul className="flex flex-col text-sm">
              {opened.job.lines.map((line, index) => (
                <li key={index} className="flex justify-between gap-3 py-1">
                  <span>
                    {line.description} · {formatQuantity(line.quantity)} ×{' '}
                    {formatMoney(line.unitPriceCents)}
                  </span>
                  <span className="tabular-nums">
                    {formatMoney(
                      lineTotalCents(line.quantity, line.unitPriceCents),
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <dl className="grid grid-cols-3 gap-2 text-sm">
              {[
                [m.job_price(), opened.job.priceCents],
                [m.job_paid(), opened.job.paidCents],
                [m.job_balance(), opened.job.balanceCents],
              ].map(([label, cents]) => (
                <div key={label} className="rounded-2xl bg-muted p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-semibold tabular-nums">
                    {formatMoney(cents as number)}
                  </dd>
                </div>
              ))}
            </dl>
            {opened.job.notes && (
              <p className="text-sm whitespace-pre-wrap">{opened.job.notes}</p>
            )}
          </section>
        ) : opened ? (
          <section className="flex flex-col gap-3 px-4">
            {back}
            <h1 className="text-2xl font-semibold">
              {opened.client.isNoClient ? m.no_client() : opened.client.name}
            </h1>
            {opened.client.phones.map((phone) => (
              <div key={phone} className="flex gap-2">
                <a
                  href={telHref(phone)}
                  className={buttonVariants({
                    size: 'xl',
                    className: 'flex-1',
                  })}
                >
                  <PhoneIcon data-icon="inline-start" />
                  {formatPhone(phone)}
                </a>
                <a
                  href={viberHref(phone)}
                  aria-label={m.client_viber()}
                  className={cn(
                    buttonVariants({
                      variant: 'outline',
                      size: 'icon-xl',
                    }),
                  )}
                >
                  <ChatCircleIcon />
                </a>
              </div>
            ))}
            {opened.client.email && (
              <p className="text-sm">{opened.client.email}</p>
            )}
            {opened.client.address && (
              <p className="text-sm">{opened.client.address}</p>
            )}
            {opened.client.note && (
              <p className="text-sm whitespace-pre-wrap text-muted-foreground">
                {opened.client.note}
              </p>
            )}
          </section>
        ) : tab === 'today' && todayIsEmpty ? (
          <EmptyState
            icon={SunIcon}
            title={m.today_empty_title()}
            body={m.offline_today_empty()}
          />
        ) : tab === 'today' ? (
          <ul className="flex flex-col">
            {arranged.appointments.map(({ job, ...item }) => (
              <li key={item._id}>
                <button
                  type="button"
                  disabled={!job}
                  onClick={() => job && setOpened({ job })}
                  className="flex w-full items-center justify-between gap-3 rounded-2xl pressable px-4 py-3 text-left"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">
                      {job?.title ?? item.label}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      {job?.clientName}
                    </span>
                    {job?.dueDate && isJobLate(job, today) && (
                      <span className="text-sm font-medium text-destructive">
                        {m.late_since({ date: formatDay(job.dueDate, today) })}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-sm">
                    {formatVisitTime(item, today, today, true)}
                  </span>
                </button>
              </li>
            ))}
            {arranged.overdue.map((job) => (
              <JobLine
                key={job._id}
                job={job}
                today={today}
                onOpen={() => setOpened({ job })}
              />
            ))}
          </ul>
        ) : tab === 'jobs' ? (
          <ul className="flex flex-col">
            {data.jobs.map((job) => (
              <JobLine
                key={job._id}
                job={job}
                today={today}
                onOpen={() => setOpened({ job })}
              />
            ))}
          </ul>
        ) : (
          <ul className="flex flex-col">
            {data.clients.map((client) => (
              <li key={client._id}>
                <button
                  type="button"
                  onClick={() => setOpened({ client })}
                  className="flex w-full flex-col rounded-2xl pressable px-4 py-3 text-left"
                >
                  <span className="font-medium">
                    {client.isNoClient ? m.no_client() : client.name}
                  </span>
                  {client.phones[0] && (
                    <span className="text-sm text-muted-foreground">
                      {formatPhone(client.phones[0])}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>

      <nav
        aria-label={m.offline_nav_label()}
        className="fixed inset-x-0 bottom-0 border-t bg-background"
      >
        <div className="mx-auto grid max-w-lg grid-cols-3 px-1 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {tabs.map(([key, Icon, label]) => (
            <button
              key={key}
              type="button"
              aria-current={!opened && tab === key ? 'page' : undefined}
              onClick={() => {
                setTab(key)
                setOpened(null)
              }}
              className={cn(
                'flex min-h-12 flex-col items-center gap-1 rounded-xl text-xs transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
                !opened && tab === key
                  ? 'font-medium text-foreground'
                  : 'text-muted-foreground',
              )}
            >
              <Icon className="size-6" />
              {label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  )
}
