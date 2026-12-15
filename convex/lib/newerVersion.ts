import { wouldOverwrite } from '../../shared/newer-version'
import { fail } from './errors'

type Values = Record<string, unknown> & { extra?: Record<string, unknown> }

/**
 * Refuses a form's save when a value the form edits changed after it was
 * opened, so an old tab can't erase a newer change (D129). `opened` is what
 * the form started from; an app version from before it sends none, and saves
 * as it always did. Only the values in `opened` count: a payment or a stage
 * change on the same record is no reason to refuse.
 */
export function refuseOverNewer(
  opened: Values | undefined,
  now: Values,
  next: Values,
) {
  if (!opened) return
  // Each extra field counts on its own, next to the record's own values.
  const edited = (values: Values) => ({
    ...Object.fromEntries(
      Object.keys(opened)
        .filter((key) => key !== 'extra')
        .map((key) => [key, values[key]]),
    ),
    ...(opened.extra && values.extra),
  })
  if (wouldOverwrite(edited(opened), edited(now), edited(next))) {
    fail('record.changed')
  }
}
