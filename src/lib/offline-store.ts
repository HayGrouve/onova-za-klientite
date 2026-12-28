import { clear, get, set, update } from 'idb-keyval'
import type { FunctionReturnType } from 'convex/server'
import type { api } from '../../convex/_generated/api'

export type Snapshot = FunctionReturnType<typeof api.offline.snapshot>

/**
 * `session` is the sign-in the copy was made under (`sessionMark`). Copies
 * saved before it existed have none.
 */
export type SavedSnapshot = {
  savedAt: number
  data: Snapshot
  session?: Record<string, string>
}

const LAST_USER = 'offline:lastUser'
const key = (userId: string) => `offline:snapshot:${userId}`

/**
 * Who is signed in on this browser, as far as it can be told without a
 * connection. Clerk keeps the moment of the last sign-in in `__client_uat`
 * and `__client_uat_<instance>`, readable on every onovaza.com subdomain, and
 * its server writes both as `0` when the session ends, also from another of
 * our apps. Returns the ones that stand for a sign-in, or null when none does.
 */
function sessionMark(): Record<string, string> | null {
  const marks: Record<string, string> = {}
  for (const [name, value] of clientCookies()) {
    if (value !== '' && value !== '0') marks[name] = value
  }
  return Object.keys(marks).length > 0 ? marks : null
}

function clientCookies() {
  if (typeof document === 'undefined') return []
  return document.cookie
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => /^__client_uat(?:_[^=]*)?=/.test(pair))
    .map((pair) => {
      const at = pair.indexOf('=')
      return [pair.slice(0, at), pair.slice(at + 1)] as const
    })
}

/**
 * Whether the copy was saved under the sign-in the cookies show now. The two
 * cookies expire on their own, so one that is gone says nothing; one that is
 * there has to be the same.
 */
function sameSession(saved: Record<string, string>) {
  const now = new Map(clientCookies())
  const kept = Object.entries(saved).filter(([name]) => now.has(name))
  return (
    kept.length > 0 && kept.every(([name, value]) => now.get(name) === value)
  )
}

/**
 * Keeps the latest snapshot per signed-in user (ADR 0010). When a different
 * user signs in on this phone, the previous user's copy goes first.
 */
export async function saveSnapshot(userId: string, data: Snapshot) {
  const last = await get<string>(LAST_USER)
  if (last !== undefined && last !== userId) await clear()
  await set(key(userId), {
    savedAt: Date.now(),
    data,
    session: sessionMark() ?? undefined,
  } satisfies SavedSnapshot)
  await set(LAST_USER, userId)
}

/**
 * Clerk moves the cookie on at every sign-in, also when the same person signs
 * in again on the hub. Called once Clerk has said who is signed in: their own
 * copy goes on under the new sign-in at once, not at the next snapshot, or a
 * short visit would leave them without it offline.
 */
export async function renewSession(userId: string) {
  const session = sessionMark()
  if (!session || (await get<string>(LAST_USER)) !== userId) return
  await update<SavedSnapshot | undefined>(
    key(userId),
    (saved) => saved && { ...saved, session },
  )
}

/**
 * The last signed-in user's snapshot: offline, Clerk can't tell us who is
 * signed in, so its cookies do (D154). With no sign-in left the copy goes, the
 * same as signing out here. Under another sign-in it stays unseen until that
 * person's own copy replaces it.
 */
export async function loadLastSnapshot(): Promise<SavedSnapshot | null> {
  try {
    const userId = await get<string>(LAST_USER)
    if (!userId) return null
    if (!sessionMark()) {
      await wipeSnapshots()
      return null
    }
    const saved = await get<SavedSnapshot>(key(userId))
    if (!saved || (saved.session && !sameSession(saved.session))) return null
    return saved
  } catch {
    return null
  }
}

/** On sign-out the copy of personal data leaves the phone. */
export async function wipeSnapshots() {
  try {
    await clear()
  } catch {
    // Nothing stored, or storage unavailable.
  }
}

/** Asks the browser not to evict the snapshot under storage pressure. */
export async function persistStorage() {
  try {
    await navigator.storage.persist()
  } catch {
    // Best effort.
  }
}
