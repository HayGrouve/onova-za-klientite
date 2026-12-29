import { CaretDownIcon, CheckIcon, FlowArrowIcon } from '@phosphor-icons/react'
import { cn } from 'cn'
import { useState } from 'react'
import type { Id } from '../../../convex/_generated/dataModel'
import { ConfirmQuestion } from '#/components/confirm-action'
import { Hint } from '#/components/hint'
import { CancelReasonField } from '#/components/job/cancel-reason'
import { CancelSeriesField } from '#/components/job/cancel-series'
import { StageTrack } from '#/components/job/stage-track'
import { Panel, PanelBody } from '#/components/panel'
import { StageBadge } from '#/components/stage-badge'
import { Button } from '#/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '#/components/ui/toggle-group'
import { askThenLeave } from '#/hooks/use-discard-guard'
import type { CancelAnswer } from '#/hooks/use-move-job'
import { m } from '#/paraglide/messages.js'
import type { StageGroup } from '../../../shared/stages'

export type StageRef = { _id: Id<'stages'>; name: string; group: StageGroup }

/**
 * The current chip in the full list is the lichen "selected" tint with a
 * spruce ring, whatever its group: the dot in front of the name already says
 * the group (D115), so no chip is filled in a loud colour.
 */
const CURRENT =
  'aria-pressed:bg-accent aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:hover:bg-accent'
const CURRENT_CHIP: Record<StageGroup, string> = {
  new: CURRENT,
  in_progress: CURRENT,
  done: CURRENT,
  cancelled: CURRENT,
}

/**
 * The next stage in the business's order, the usual move from here. Cancelled
 * stages are never "next"; a cancelled job has none.
 */
export function nextStage(stages: StageRef[], currentId: Id<'stages'>) {
  const index = stages.findIndex((stage) => stage._id === currentId)
  if (index < 0 || stages[index].group === 'cancelled') return undefined
  return stages.slice(index + 1).find((stage) => stage.group !== 'cancelled')
}

/**
 * Where the job is, as a track of the business's stages (D116). The usual
 * step forward is the page's main action, "Next: <stage>" (`nextStage`).
 * Every other stage waits behind "Other stage", and a Cancelled-group stage
 * asks before it moves, since the rest of the money stops counting as owed;
 * the question also asks why, which can stay empty (D121), and of a repeating
 * job whether its series ends too (D152).
 * Read-only, it shows only where the job is: moving a job is for managers.
 */
export function StagePicker({
  stages,
  currentId,
  jobId,
  jobTitle,
  onMove,
  readOnly = false,
  children,
}: {
  stages: StageRef[]
  currentId: Id<'stages'>
  jobId: Id<'jobs'>
  jobTitle: string
  /**
   * The answer comes with a move into a Cancelled-group stage. Resolves to
   * whether the job moved: when it didn't, the question comes back with it.
   */
  onMove: (stageId: Id<'stages'>, answer?: CancelAnswer) => Promise<boolean>
  readOnly?: boolean
  /** More about the stage, under it (why the job was cancelled). */
  children?: React.ReactNode
}) {
  const [choosing, setChoosing] = useState(false)
  // The question holds the stage the job was in when it was asked: once the
  // job moves anyway (an undo, another device), it no longer applies.
  const [question, setQuestion] = useState<{
    stage: StageRef
    from: Id<'stages'>
  } | null>(null)
  const asking = question?.from === currentId ? question.stage : null
  const [reason, setReason] = useState('')
  const [endSeries, setEndSeries] = useState(false)
  // A cancelled job is off the track, which greys out: its stage says so.
  const offTrack = stages.find(
    (stage) => stage._id === currentId && stage.group === 'cancelled',
  )

  const pick = (stage: StageRef) => {
    if (stage.group === 'cancelled') {
      // Another Cancelled stage picked meanwhile keeps the answer so far.
      if (!asking) {
        setReason('')
        setEndSeries(false)
      }
      setQuestion({ stage, from: currentId })
      return
    }
    setChoosing(false)
    void onMove(stage._id)
  }
  const confirm = async () => {
    if (!question) return
    setQuestion(null)
    setChoosing(false)
    const moved = await onMove(question.stage._id, {
      cancelReason: reason.trim() || undefined,
      endSeries,
    })
    if (moved) return
    setChoosing(true)
    setQuestion(question)
  }

  const toggle = (
    <Button
      variant="ghost"
      className="h-11 text-primary lg:h-9"
      aria-expanded={choosing}
      onClick={() =>
        void askThenLeave(() => {
          setChoosing(!choosing)
          setQuestion(null)
        })
      }
    >
      {choosing ? m.stage_other_hide() : m.stage_other()}
      <CaretDownIcon
        data-icon="inline-end"
        className={cn(
          'transition-transform duration-200',
          choosing && 'rotate-180',
        )}
      />
    </Button>
  )

  return (
    <Panel
      title={m.job_stage()}
      icon={FlowArrowIcon}
      hint={!readOnly && <Hint term={m.job_stage()}>{m.hint_stage()}</Hint>}
      action={!readOnly && toggle}
    >
      <PanelBody className="flex flex-col gap-3">
        <StageTrack stages={stages} currentId={currentId} />
        {offTrack && (
          <StageBadge
            name={offTrack.name}
            group={offTrack.group}
            className="h-auto text-sm text-foreground"
          />
        )}
        {choosing && (
          <ToggleGroup
            aria-label={m.job_stage()}
            value={[currentId]}
            onValueChange={(value: string[]) => {
              // The current stage can't be switched off: only a move counts.
              const stage = stages.find((item) => item._id === value[0])
              if (stage && stage._id !== currentId) pick(stage)
            }}
            className="w-full flex-wrap"
          >
            {stages.map((stage) => {
              const isCurrent = stage._id === currentId
              return (
                <ToggleGroupItem
                  key={stage._id}
                  value={stage._id}
                  className={cn(
                    'h-9 max-w-full rounded-full px-3.5 whitespace-normal ring-offset-0 duration-200 active:scale-95',
                    isCurrent
                      ? cn('shadow-sm', CURRENT_CHIP[stage.group])
                      : cn(
                          'bg-card ring-1 ring-border ring-inset hover:bg-muted',
                          stage.group === 'cancelled'
                            ? 'text-destructive'
                            : 'text-foreground/80',
                        ),
                  )}
                >
                  {isCurrent && (
                    <CheckIcon aria-hidden className="size-4" weight="bold" />
                  )}
                  {stage.name}
                </ToggleGroupItem>
              )
            })}
          </ToggleGroup>
        )}
        {asking && (
          <ConfirmQuestion
            question={m.stage_cancel_question({
              title: jobTitle,
              stage: asking.name,
            })}
            confirmLabel={m.stage_cancel_confirm()}
            cancelLabel={m.back()}
            onConfirm={() => void confirm()}
            onCancel={() => setQuestion(null)}
          >
            <CancelReasonField value={reason} onChange={setReason} />
            <CancelSeriesField
              jobId={jobId}
              value={endSeries}
              onChange={setEndSeries}
            />
          </ConfirmQuestion>
        )}
        {children}
      </PanelBody>
    </Panel>
  )
}
