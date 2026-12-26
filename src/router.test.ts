// @vitest-environment jsdom
import { createMemoryHistory } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'
import { getRouter } from './router'

// The document around the app (fonts, theme, Clerk) has no search of its own.
vi.mock('./routes/__root', async () => {
  const { createRootRoute } = await import('@tanstack/react-router')
  return { Route: createRootRoute() }
})

/** What the page at `address` reads with `Route.useSearch()`, by the app's own router. */
function searchAt(address: string) {
  const router = getRouter()
  router.update({
    ...router.options,
    history: createMemoryHistory({ initialEntries: [address] }),
  })
  const page = router.matchRoutes(router.latestLocation).at(-1)
  return page?.search
}

describe('a page reads only what its address may say', () => {
  // The router lays the checked search over the raw one, so a key that is
  // left out, instead of set to undefined, reaches the page as it was typed.
  it.each([
    ['/jobs?group=yy'],
    ['/jobs?view=zz'],
    ['/jobs?sort=zz&order=desc'],
    ['/jobs?q=[1]&owing=1&due=year'],
    ['/clients?q=[1]&sort=zz&order=desc'],
    ['/search?q=[1]'],
    ['/money?month=2026-13'],
    ['/?month=2026-13&day=2026-02-31'],
    ['/new?clientId=1&itemId=1&date=2026-02-31'],
    ['/clients/new?name=[1]&phone=[1]'],
    ['/items/new?jobId=1'],
    ['/import?from=zz'],
    ['/settings/fields?target=zz'],
  ])('%s opens as if nothing was asked', (address) => {
    const path = address.slice(0, address.indexOf('?'))
    expect(searchAt(address)).toEqual(searchAt(path))
  })

  it('keeps what is valid beside what is not', () => {
    expect(
      searchAt('/jobs?group=done&view=zz&q=12&owing=true&due=zz&sort=client'),
    ).toEqual({ group: 'done', q: '12', owing: true, sort: 'client' })
    expect(searchAt('/clients?sort=owed&order=zz')).toEqual({
      sort: 'owed',
    })
    expect(searchAt('/?month=2026-12&day=zz')).toEqual({ month: '2026-12' })
  })
})
