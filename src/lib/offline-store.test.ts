import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const store = new Map<string, unknown>()

vi.mock('idb-keyval', () => ({
  get: (key: string) => Promise.resolve(store.get(key)),
  set: (key: string, value: unknown) => {
    store.set(key, value)
    return Promise.resolve()
  },
  update: (key: string, change: (value: unknown) => unknown) => {
    store.set(key, change(store.get(key)))
    return Promise.resolve()
  },
  clear: () => {
    store.clear()
    return Promise.resolve()
  },
}))

const { loadLastSnapshot, renewSession, saveSnapshot, wipeSnapshots } =
  await import('./offline-store')

/** What the page can read of the cookies: Clerk's, and others beside them. */
const cookies = (...pairs: string[]) =>
  vi.stubGlobal('document', { cookie: ['theme=dark', ...pairs].join('; ') })
const signedIn = (at: number) =>
  cookies(`__client_uat=${at}`, `__client_uat_5ayqYDUF=${at}`)

afterAll(() => vi.unstubAllGlobals())

const snapshot = (name: string) =>
  ({ businessName: name }) as unknown as Parameters<typeof saveSnapshot>[1]

describe('offline snapshot store', () => {
  beforeEach(() => {
    store.clear()
    signedIn(1000)
  })

  it('loads what the last user saved', async () => {
    await saveSnapshot('user_a', snapshot('A'))
    const saved = await loadLastSnapshot()
    expect(saved?.data.businessName).toBe('A')
  })

  it("wipes the previous user's copy when another user saves", async () => {
    await saveSnapshot('user_a', snapshot('A'))
    await saveSnapshot('user_b', snapshot('B'))
    expect([...store.keys()].sort()).toEqual([
      'offline:lastUser',
      'offline:snapshot:user_b',
    ])
    expect((await loadLastSnapshot())?.data.businessName).toBe('B')
  })

  it('keeps the copy when the same user saves again', async () => {
    await saveSnapshot('user_a', snapshot('A'))
    await saveSnapshot('user_a', snapshot('A2'))
    expect((await loadLastSnapshot())?.data.businessName).toBe('A2')
  })

  it('leaves nothing after a wipe', async () => {
    await saveSnapshot('user_a', snapshot('A'))
    await wipeSnapshots()
    expect(await loadLastSnapshot()).toBeNull()
  })
})

describe('the copy belongs to one sign-in (D154)', () => {
  const load = async () => (await loadLastSnapshot())?.data.businessName

  beforeEach(async () => {
    store.clear()
    signedIn(1000)
    await saveSnapshot('user_a', snapshot('A'))
  })

  it('opens for whoever is still signed in, however often', async () => {
    expect(await load()).toBe('A')
    expect(await load()).toBe('A')
  })

  it('is wiped once the hub ended the session', async () => {
    cookies('__client_uat=0', '__client_uat_5ayqYDUF=0')
    expect(await loadLastSnapshot()).toBeNull()
    expect(store.size).toBe(0)
  })

  it('is wiped when no cookie of a sign-in is left', async () => {
    cookies()
    expect(await loadLastSnapshot()).toBeNull()
    expect(store.size).toBe(0)
  })

  it('takes neither an empty value nor a similar name for a sign-in', async () => {
    cookies('__client_uat=', '__client_uatx=1000', 'my__client_uat=1000')
    expect(await loadLastSnapshot()).toBeNull()
  })

  it('does not open under another sign-in', async () => {
    signedIn(2000)
    expect(await loadLastSnapshot()).toBeNull()
  })

  // The two cookies are written together, but each has its own end.
  it.each([
    ['the plain one expired', ['__client_uat_5ayqYDUF=1000']],
    ['the one with the suffix expired', ['__client_uat=1000']],
    ['another order', ['__client_uat_5ayqYDUF=1000', '__client_uat=1000']],
    [
      "another app's instance signed out beside it",
      ['__client_uat=1000', '__client_uat_5ayqYDUF=1000', '__client_uat_zz=0'],
    ],
  ])('stays open when %s', async (_, now) => {
    cookies(...now)
    expect(await load()).toBe('A')
  })

  it("does not take another instance's sign-in for its own", async () => {
    cookies('__client_uat_5ayqYDUF=0', '__client_uat_zz=1000')
    expect(await loadLastSnapshot()).toBeNull()
  })

  it('goes on after the same person signs in again', async () => {
    signedIn(2000)
    await renewSession('user_a')
    expect(await load()).toBe('A')
  })

  it("does not hand one person's copy to the next sign-in", async () => {
    signedIn(2000)
    await renewSession('user_b')
    expect(await loadLastSnapshot()).toBeNull()
  })

  it('renews nothing when nothing is saved or nobody is signed in', async () => {
    cookies('__client_uat=0')
    await renewSession('user_a')
    signedIn(1000)
    expect(await load()).toBe('A')
    store.clear()
    await renewSession('user_a')
    expect(store.size).toBe(0)
  })

  it('opens a copy from before the mark while someone is signed in', async () => {
    store.set('offline:snapshot:user_a', { savedAt: 1, data: snapshot('Old') })
    signedIn(2000)
    expect(await load()).toBe('Old')
    cookies('__client_uat=0')
    expect(await loadLastSnapshot()).toBeNull()
    expect(store.size).toBe(0)
  })
})
