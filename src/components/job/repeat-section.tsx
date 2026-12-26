import { RepeatIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useMutation } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useState } from 'react'
import { toastError } from '#/lib/toast-error'
import { api } from '../../../convex/_generated/api'
import type { Doc } from '../../../convex/_generated/dataModel'
import { ConfirmAction } from '#/components/confirm-action'
import { useSubmit } from '#/components/money/use-submit'
import { REPEAT_LABEL } from '#/components/setup/steps'
import { Button, buttonVariants } from '#/components/ui/button'
import { Panel, PanelBody } from '#/components/panel'
import { useRoom } from '#/hooks/use-room'
import { useToday } from '#/hooks/use-today'
import { useViewer } from '#/hooks/use-viewer'
import { formatLongDay } from '#/i18n/dates'
import { lower } from '#/i18n/words'
import { m } from '#/paraglide/messages.js'
import { addDays } from '../../../shared/dates'
import {
  REPEAT_CHOICES,
  nextJobDate,
  pickJobDate,
} from '../../../shared/repeat'
import type { RepeatInterval } from '../../../shared/repeat'

export function repeatLabel(repeat: RepeatInterval) {
  const choice = REPEAT_CHOICES.find(
    (item) => item.every === repeat.every && item.unit === repeat.unit,
  )
  if (choice) return REPEAT_LABEL[choice.key]()
  return repeat.unit === 'week'
    ? m.repeat_every_weeks({ every: repeat.every })
    : m.repeat_every_months({ every: repeat.every })
}

/**
 * Repeat (Q6): on, how often, or stop. The next job appears when this one's
 * date arrives (D41), and the date it gets is shown here before and after.
 * A job with a next one shows how its series goes on, as `series` tells it
 * (D141); it is stopped from any job and turned on from the last one.
 * `appointments` are the job's live ones, as the Job page already has them.
 */
export function RepeatSection({
  job,
  series,
  appointments,
}: {
  job: Doc<'jobs'>
  series: FunctionReturnType<typeof api.jobs.get>['series']
  appointments: ReadonlyArray<{ start: number }>
}) {
  const { business } = useViewer()
  const setRepeat = useMutation(api.jobs.setRepeat)
  const stopRepeat = useMutation(api.jobs.stopRepeat)
  const { busy, run } = useSubmit()
  // How often is asked only once someone means to repeat the job.
  const [choosing, setChoosing] = useState(false)
  const own = job.repeat?.stoppedAt === undefined ? job.repeat : null
  const active = series ? series.repeat : own
  const nextJobId = job.repeat?.nextJobId
  const dated = { appointments, dueDate: job.dueDate }
  // The run is nightly, so a job whose date has passed gets its next one then.
  const today = useToday()
  const nextRun = addDays(today, 1)
  // A next job that is due and not there may be waiting for room (D139).
  const due = job.nextRepeatOn !== undefined && job.nextRepeatOn <= today
  const room = useRoom(due)

  return (
    <Panel title={m.repeat_title()} icon={RepeatIcon}>
      {active ? (
        <PanelBody className="flex flex-col items-start gap-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {m.repeat_on({ every: lower(repeatLabel(active)) })}
            </span>
            <NextLine
              nextJobId={nextJobId}
              date={nextJobDate(dated, active, nextRun)}
              waits={due && room?.left.jobs === 0}
            />
          </div>
          <div className="w-full">
            <ConfirmAction
              variant="outline"
              label={m.repeat_stop()}
              question={m.repeat_stop_question()}
              busy={busy}
              onConfirm={() => {
                // Stopped, it shows the one "Repeat" line again, not the intervals.
                setChoosing(false)
                void run(
                  () =>
                    stopRepeat({ businessId: business._id, jobId: job._id }),
                  m.repeat_stopped(),
                )
              }}
            />
          </div>
        </PanelBody>
      ) : nextJobId ? (
        <PanelBody className="flex flex-col items-start gap-0.5">
          <span className="text-sm text-muted-foreground">
            {m.repeat_off()}
          </span>
          <JobLink jobId={series?.lastJobId ?? nextJobId}>
            {m.repeat_last()}
          </JobLink>
        </PanelBody>
      ) : !pickJobDate(dated) ? (
        <PanelBody className="text-sm text-muted-foreground">
          {m.repeat_needs_date()}
        </PanelBody>
      ) : !choosing ? (
        <PanelBody className="flex items-center justify-between gap-3 py-2 pr-2">
          <span className="text-sm text-muted-foreground">
            {m.repeat_off()}
          </span>
          <Button
            variant="ghost"
            className="h-11 text-primary lg:h-9"
            onClick={() => setChoosing(true)}
          >
            <RepeatIcon data-icon="inline-start" />
            {m.repeat_start()}
          </Button>
        </PanelBody>
      ) : (
        <PanelBody className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">
            {m.setup_repeat_every()}
          </p>
          <div className="flex flex-wrap gap-2">
            {REPEAT_CHOICES.map((choice) => (
              <Button
                key={choice.key}
                variant="outline"
                className="h-11 rounded-xl"
                disabled={busy}
                onClick={() => {
                  const date = nextJobDate(dated, choice, nextRun)
                  if (!date) return toastError(m.repeat_needs_date())
                  void run(
                    () =>
                      setRepeat({
                        businessId: business._id,
                        jobId: job._id,
                        every: choice.every,
                        unit: choice.unit,
                      }),
                    m.repeat_started({ date: formatLongDay(date) }),
                  )
                }}
              >
                {REPEAT_LABEL[choice.key]()}
              </Button>
            ))}
            <Button
              variant="ghost"
              className="h-11 rounded-xl"
              onClick={() => setChoosing(false)}
            >
              {m.cancel()}
            </Button>
          </div>
        </PanelBody>
      )}
    </Panel>
  )
}

/** Another job of the series. */
function JobLink({
  jobId,
  children,
}: {
  jobId: Doc<'jobs'>['_id']
  children: React.ReactNode
}) {
  return (
    <Link
      to="/jobs/$jobId"
      params={{ jobId }}
      className={buttonVariants({
        variant: 'link',
        className: 'h-9 justify-start px-0',
      })}
    >
      {children}
    </Link>
  )
}

/** What happens next: the next job exists already, it will get a date, or nothing can be made. */
function NextLine({
  nextJobId,
  date,
  waits,
}: {
  nextJobId?: Doc<'jobs'>['_id']
  date: string | null
  /** The account is full, so the date it would get isn't known. */
  waits: boolean
}) {
  if (nextJobId) {
    return <JobLink jobId={nextJobId}>{m.repeat_next_created()}</JobLink>
  }
  return (
    <span className="text-sm text-muted-foreground">
      {waits
        ? m.repeat_next_waits()
        : date
          ? m.repeat_next_date({ date: formatLongDay(date) })
          : m.repeat_needs_date()}
    </span>
  )
}
