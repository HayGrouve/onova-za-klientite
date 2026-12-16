/**
 * What one free account may keep, counted across every business its person
 * owns (D139). Past a limit nothing is taken away and everything can still be
 * read and changed; only adding stops.
 */
export const ACCOUNT_LIMITS = {
  clients: 20_000,
  jobs: 50_000,
  storageBytes: 1024 * 1024 * 1024,
} as const

export type Limited = keyof typeof ACCOUNT_LIMITS

/** How much more fits. An account already past a limit has no room, not less than none. */
export const roomLeft = (what: Limited, used: number) =>
  Math.max(0, ACCOUNT_LIMITS[what] - used)
