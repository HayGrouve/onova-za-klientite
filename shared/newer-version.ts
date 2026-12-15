// A form left open on a second device or tab must not save over what was
// changed meanwhile (D129). The form sends the values it opened with, the
// server compares them with the record as it is now, and the form can take the
// newer values without losing the rest of what was typed.

type Values = Record<string, unknown>

/** The same value: missing and null count as one, and key order doesn't matter. */
export function sameValue(a: unknown, b: unknown): boolean {
  const left = a ?? null
  const right = b ?? null
  if (left === right) return true
  if (typeof left !== 'object' || typeof right !== 'object') return false
  if (left === null || right === null) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  const before = left as Values
  const after = right as Values
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].every(
    (key) => sameValue(before[key], after[key]),
  )
}

const keysOf = (...all: Values[]) => [...new Set(all.flatMap(Object.keys))]

/** The keys whose value changed since the form was opened. */
export function changedKeys(opened: Values, now: Values): string[] {
  return keysOf(opened, now).filter((key) => !sameValue(opened[key], now[key]))
}

/**
 * Whether saving `next` would erase a change made since the form was opened.
 * A change to the very value being saved loses nothing, so it is no reason to
 * refuse.
 */
export function wouldOverwrite(
  opened: Values,
  now: Values,
  next: Values,
): boolean {
  return changedKeys(opened, now).some((key) => !sameValue(now[key], next[key]))
}

/**
 * The form's values once it takes the newer version: what changed elsewhere
 * comes in, everything else stays as typed.
 */
export function takeNewer<T extends Values>(opened: T, typed: T, now: T): T {
  const changed = new Set(changedKeys(opened, now))
  return Object.fromEntries(
    keysOf(typed, now).flatMap((key) => {
      const from = changed.has(key) ? now : typed
      return key in from ? [[key, from[key]]] : []
    }),
  ) as T
}
