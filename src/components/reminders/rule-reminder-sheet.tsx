import { useState } from 'react'
import type { Id } from '../../../convex/_generated/dataModel'
import { ReminderForm } from '#/components/reminders/reminder-form'
import { monthsLabel } from '#/components/setup/steps'
import { BottomSheet } from '#/components/bottom-sheet'
import { useSheetGuard } from '#/hooks/use-discard-guard'
import { useToday } from '#/hooks/use-today'
import { useViewer } from '#/hooks/use-viewer'
import { m } from '#/paraglide/messages.js'
import { addMonths } from '../../../shared/dates'

/**
 * The reminder rule's offer after a job reaches Done (Q5), pre-filled N months
 * ahead with the job's title. Open while `job` is set.
 */
export function RuleReminderSheet({
  job,
  onClose,
}: {
  job: { _id: Id<'jobs'>; title: string; itemId?: Id<'items'> } | null
  onClose: () => void
}) {
  const { business } = useViewer()
  const today = useToday()
  const rule = business.reminderRule
  const guard = useSheetGuard()
  // Saved or skipped on purpose: nothing to ask about.
  const done = () => {
    guard.setDirty(false)
    onClose()
  }
  // The form stays while the sheet animates closed.
  const [shown, setShown] = useState(job)
  if (job && job !== shown) setShown(job)
  return (
    <>
      <BottomSheet
        open={job !== null}
        onClose={() => guard.close(onClose)}
        title={m.reminder_rule_title()}
      >
        {shown && rule && (
          <div className="px-4 pb-6">
            <p className="pb-4 text-sm">
              {m.reminder_rule_body({
                when: monthsLabel(rule.months).toLocaleLowerCase('bg'),
              })}
            </p>
            <ReminderForm
              businessId={business._id}
              target={{ jobId: shown._id, itemId: shown.itemId }}
              initialDate={addMonths(today, rule.months)}
              initialNote={shown.title}
              source="rule"
              onDone={done}
              onSkip={done}
              onDirtyChange={guard.setDirty}
            />
          </div>
        )}
      </BottomSheet>
      {guard.prompt}
    </>
  )
}
