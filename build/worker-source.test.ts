import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { FAREWELL_HOST, workerSource } from './worker-source.ts'
import type { WorkerManifest } from './worker-source.ts'

const ORIGIN = 'https://app.test'

type Listener = (event: unknown) => void
type Stores = Map<string, Map<string, string>>

class FakeRequest {
  url: string
  mode = 'cors'
  method = 'GET'
  constructor(input: string | { url: string }, base = ORIGIN) {
    this.url = new URL(typeof input === 'string' ? input : input.url, base).href
  }
}

type DeleteRequest = {
  onsuccess?: () => void
  onerror?: () => void
  onblocked?: () => void
}

type WorkerOptions = {
  origin?: string
  /** URLs of the open windows. */
  windows?: string[]
  /** How the snapshot delete ends: an open page makes it "blocked". */
  snapshotDelete?: 'success' | 'blocked'
  /** The type of file the network answers with; `reload` goes past the HTTP cache. */
  answer?: (path: string, reload: boolean) => string
}

function okResponse(type: string) {
  return {
    ok: true,
    type,
    headers: new Headers({ 'content-type': type }),
    clone() {
      return this
    },
  }
}

/** Just enough of a service worker scope and the Cache API to run the worker. */
function createWorker(
  manifest: WorkerManifest,
  stores: Stores,
  {
    origin = ORIGIN,
    windows = [],
    snapshotDelete = 'success',
    answer = () => 'text/javascript',
  }: WorkerOptions = {},
) {
  const fetched: string[] = []
  /** Every farewell side effect, in the order it happened. */
  const log: string[] = []
  const listeners = new Map<string, Listener>()
  const fetchFn = (request: FakeRequest, init?: { cache: string }) => {
    const path = new URL(request.url).pathname
    fetched.push(path)
    return Promise.resolve(okResponse(answer(path, init?.cache === 'reload')))
  }
  const open = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const store = stores.get(name) as Map<string, string>
    return {
      keys: () =>
        Promise.resolve(
          [...store.keys()].map((url) => new FakeRequest(url, origin)),
        ),
      addAll: async (requests: FakeRequest[] | string[]) => {
        for (const request of requests) {
          const { url } = new FakeRequest(request, origin)
          await fetchFn(new FakeRequest(url, origin))
          store.set(url, url)
        }
      },
      put: (request: FakeRequest) => {
        store.set(request.url, request.url)
        return Promise.resolve()
      },
      match: (request: FakeRequest) => {
        const hit = store.get(request.url)
        return Promise.resolve(hit ? { cached: hit } : undefined)
      },
      delete: (request: FakeRequest) =>
        Promise.resolve(store.delete(request.url)),
    }
  }
  const self = {
    location: new URL(origin),
    skipWaiting: () => {
      log.push('skipWaiting')
      return Promise.resolve()
    },
    registration: {
      unregister: () => {
        log.push('unregister')
        return Promise.resolve(true)
      },
    },
    clients: {
      claim: () => {
        log.push('claim')
        return Promise.resolve()
      },
      matchAll: () =>
        Promise.resolve(
          windows.map((url) => ({
            url,
            navigate: (target: string) => {
              log.push(`navigate ${url} -> ${target}`)
              return Promise.resolve(null)
            },
          })),
        ),
    },
    addEventListener: (type: string, listener: Listener) =>
      listeners.set(type, listener),
  }
  const indexedDB = {
    deleteDatabase: (name: string) => {
      log.push(`deleteDatabase ${name}`)
      const request: DeleteRequest = {}
      setTimeout(() =>
        snapshotDelete === 'blocked'
          ? request.onblocked?.()
          : request.onsuccess?.(),
      )
      return request
    },
  }
  const caches = {
    open: (name: string) => Promise.resolve(open(name)),
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => {
      log.push(`delete cache ${name}`)
      return Promise.resolve(stores.delete(name))
    },
    match: (request: FakeRequest | string, options?: { cacheName: string }) => {
      const hit = stores
        .get(options?.cacheName ?? '')
        ?.get(new FakeRequest(request as string, origin).url)
      return Promise.resolve(hit ? { cached: hit } : undefined)
    },
  }
  runInNewContext(workerSource(manifest), {
    self,
    caches,
    indexedDB,
    Request: class extends FakeRequest {
      constructor(input: string | { url: string }) {
        super(input, origin)
      }
    },
    URL,
    Set,
    Promise,
    fetch: fetchFn,
  })
  const run = async (type: string, event: Record<string, unknown> = {}) => {
    const waits: Promise<unknown>[] = []
    const result: { response?: Promise<unknown> } = {}
    listeners.get(type)?.({
      ...event,
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
      respondWith: (promise: Promise<unknown>) => (result.response = promise),
    })
    await Promise.all(waits)
    return result.response ? await result.response : undefined
  }
  return { run, fetched, log }
}

const manifest = (version: string, assets: string[]): WorkerManifest => ({
  version,
  shell: '/_shell.html',
  shellFiles: ['/manifest.webmanifest'],
  assets,
  precache: assets.slice(0, 2),
})

const paths = (store?: Map<string, string>) =>
  [...(store?.keys() ?? [])].map((url) => new URL(url).pathname).sort()

describe('generated worker', () => {
  it('on a second install fetches only the assets it does not have, then prunes', async () => {
    const stores: Stores = new Map()
    const first = createWorker(
      manifest('v1', ['/assets/a-1.js', '/assets/b-1.js', '/assets/lazy-1.js']),
      stores,
    )
    await first.run('install')
    await first.run('activate')
    expect(first.fetched.sort()).toEqual([
      '/_shell.html',
      '/assets/a-1.js',
      '/assets/b-1.js',
      '/manifest.webmanifest',
    ])
    expect([...stores.keys()].sort()).toEqual(['assets', 'shell-v1'])

    // A lazy chunk is cached the first time it is asked for.
    await first.run('fetch', { request: new FakeRequest('/assets/lazy-1.js') })
    expect(paths(stores.get('assets'))).toContain('/assets/lazy-1.js')

    // b changed, a did not, and the lazy chunk is gone from the build.
    const second = createWorker(
      manifest('v2', ['/assets/a-1.js', '/assets/b-2.js']),
      stores,
    )
    await second.run('install')
    expect(second.fetched.sort()).toEqual([
      '/_shell.html',
      '/assets/b-2.js',
      '/manifest.webmanifest',
    ])
    // Until it activates, the old version's files stay.
    expect(paths(stores.get('assets'))).toHaveLength(4)
    await second.run('activate')
    expect([...stores.keys()].sort()).toEqual(['assets', 'shell-v2'])
    expect(paths(stores.get('assets'))).toEqual([
      '/assets/a-1.js',
      '/assets/b-2.js',
    ])
  })

  it('serves hashed assets cache-first and leaves other requests to the network', async () => {
    const stores: Stores = new Map()
    const worker = createWorker(
      manifest('v1', ['/assets/a-1.js', '/assets/b-1.js']),
      stores,
    )
    await worker.run('install')
    worker.fetched.length = 0
    const cached = await worker.run('fetch', {
      request: new FakeRequest('/assets/a-1.js'),
    })
    expect(cached).toEqual({ cached: new URL('/assets/a-1.js', ORIGIN).href })
    expect(worker.fetched).toEqual([])
    // Not a hashed asset or a shell file: the worker stays out of it.
    const other = await worker.run('fetch', {
      request: new FakeRequest('/fonts/x.woff'),
    })
    expect(other).toBeUndefined()
  })
})

describe('an asset that comes back as the HTML shell', () => {
  const app = manifest('v1', ['/assets/a-1.js', '/assets/b-1.js'])
  const lazy = { request: new FakeRequest('/assets/lazy-1.js') }

  it("is asked for again past the browser's cache, and kept when it is there", async () => {
    const stores: Stores = new Map()
    const worker = createWorker(app, stores, {
      answer: (_path, reload) => (reload ? 'text/javascript' : 'text/html'),
    })
    expect(await worker.run('fetch', lazy)).toMatchObject({
      type: 'text/javascript',
    })
    expect(worker.fetched).toHaveLength(2)
    expect(paths(stores.get('assets'))).toEqual(['/assets/lazy-1.js'])
  })

  it('is never kept when it is really gone', async () => {
    const stores: Stores = new Map()
    const worker = createWorker(app, stores, { answer: () => 'text/html' })
    expect(await worker.run('fetch', lazy)).toMatchObject({ type: 'text/html' })
    expect(worker.fetched).toHaveLength(2)
    expect(paths(stores.get('assets'))).toEqual([])
  })
})

describe('farewell on the old host', () => {
  const old = `https://${FAREWELL_HOST}`
  const app = manifest('v1', ['/assets/a-1.js', '/assets/b-1.js'])

  it('takes over at once, clears everything, sends windows to the new host, then unregisters', async () => {
    // Today's worker left its caches behind.
    const stores: Stores = new Map([
      ['shell-v0', new Map([[`${old}/_shell.html`, 'x']])],
      ['assets', new Map([[`${old}/assets/a-0.js`, 'x']])],
    ])
    const worker = createWorker(app, stores, {
      origin: old,
      windows: [`${old}/customers/abc?tab=jobs`, `${old}/`],
    })

    await worker.run('install')
    expect(worker.log).toEqual(['skipWaiting'])
    expect(worker.fetched).toEqual([])

    await worker.run('activate')
    expect(worker.log).toEqual([
      'skipWaiting',
      'delete cache shell-v0',
      'delete cache assets',
      'deleteDatabase keyval-store',
      'claim',
      `navigate ${old}/customers/abc?tab=jobs -> https://klientite.onovaza.com/customers/abc?tab=jobs`,
      `navigate ${old}/ -> https://klientite.onovaza.com/`,
      'unregister',
    ])
    expect(stores.size).toBe(0)
  })

  it('does not wait for the snapshot delete that an open page blocks', async () => {
    const worker = createWorker(app, new Map(), {
      origin: old,
      windows: [`${old}/today`],
      snapshotDelete: 'blocked',
    })
    await worker.run('activate')
    expect(worker.log.at(-1)).toBe('unregister')
  })

  it('serves nothing from a cache: every request goes to the network', async () => {
    const worker = createWorker(app, new Map(), { origin: old })
    const navigation = Object.assign(new FakeRequest('/customers', old), {
      mode: 'navigate',
    })
    expect(await worker.run('fetch', { request: navigation })).toBeUndefined()
    expect(
      await worker.run('fetch', {
        request: new FakeRequest('/assets/a-1.js', old),
      }),
    ).toBeUndefined()
  })

  it.each([
    'https://klientite.onovaza.com',
    'https://onova-za-klientite-git-feat-x-haygrouves-projects.vercel.app',
    'https://onova-za-klientite-abc123def-haygrouves-projects.vercel.app',
    'https://www.onova-za-klientite.vercel.app',
    'https://onova-za-klientite.vercel.app.example.com',
    'http://localhost:3000',
  ])('on %s keeps caching and serving the shell', async (origin) => {
    const stores: Stores = new Map()
    const worker = createWorker(app, stores, {
      origin,
      windows: [`${origin}/today`],
    })
    await worker.run('install')
    await worker.run('activate')
    expect([...stores.keys()].sort()).toEqual(['assets', 'shell-v1'])
    // Today's worker claims its pages, and nothing of the farewell runs.
    expect(worker.log).toEqual(['claim'])

    const navigation = Object.assign(new FakeRequest('/customers', origin), {
      mode: 'navigate',
    })
    expect(await worker.run('fetch', { request: navigation })).toEqual({
      cached: new URL('/_shell.html', origin).href,
    })
  })
})
