// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest'
import { CLIENT_LIST_MAX } from '../shared/search'
import { api } from './_generated/api'
import { clientSearchText, itemSearchText } from './lib/search'
import { getDoc, setupBusiness, setupConvex } from './test.setup'

const TODAY = '2026-10-07'

/**
 * A business with more clients than a list loads: the last in the alphabet,
 * "Яна Борисова", is in none of them. She has an item and a job.
 */
async function manyClients() {
  const t = setupConvex()
  const b = await setupBusiness(t)
  const { owner, businessId } = b
  await owner.mutation(api.businesses.setModules, {
    businessId,
    modules: {
      items: true,
      appointments: true,
      costs: true,
      reminders: true,
      services: true,
    },
  })
  const clientId = await owner.mutation(api.clients.create, {
    businessId,
    name: 'Яна Борисова',
    phones: [{ number: '0888 123 456' }, { number: '0899 765 432' }],
  })
  const itemId = await owner.mutation(api.items.create, {
    businessId,
    clientId,
    name: 'Голф CA1234BP',
  })
  const jobId = await owner.mutation(api.jobs.create, {
    businessId,
    clientId,
    title: 'Гардероб',
    typedPriceCents: 10000,
  })
  const yana = await getDoc(t, 'clients', clientId)
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = yana
    for (let index = 0; index < CLIENT_LIST_MAX + 50; index++) {
      const next = {
        ...fields,
        name: `Ани ${index}`,
        phones: [{ e164: `+35970${String(index).padStart(6, '0')}` }],
      }
      await ctx.db.insert('clients', {
        ...next,
        searchText: await clientSearchText(ctx, next),
      })
    }
    const item = (await ctx.db.get('items', itemId))!
    await ctx.db.patch('items', itemId, {
      searchText: await itemSearchText(ctx, item),
    })
  })
  return { t, ...b, clientId, itemId, jobId }
}

describe('more clients than a list loads', () => {
  it('finds the ones past the end of the list by name or phone', async () => {
    const { owner, businessId, clientId } = await manyClients()
    const list = await owner.query(api.clients.list, { businessId })
    expect(list).toHaveLength(CLIENT_LIST_MAX)
    expect(list.some((client) => client._id === clientId)).toBe(false)

    const find = (query: string) =>
      owner.query(api.clients.search, { businessId, query })
    for (const query of [
      'Яна',
      'yana bor',
      '0888 123 456',
      '0899765432',
      '0899-765-432',
      '(0888) 123 456',
      '00359888123456',
    ]) {
      const found = await find(query)
      expect(found.map((client) => client._id)).toEqual([clientId])
    }
    expect((await find('Яна'))[0]).toMatchObject({
      name: 'Яна Борисова',
      owedCents: 10000,
      openJobs: 1,
    })
    expect(await find('  ')).toEqual([])
    expect(await find('Няма такъв')).toEqual([])
  })

  it('gives "+" the clients a line names, with their items', async () => {
    const { owner, businessId, clientId, itemId } = await manyClients()
    const context = await owner.query(api.newJob.context, { businessId })
    expect(context.more).toBe(true)
    expect(context.clients.some((client) => client.id === clientId)).toBe(false)

    const known = {
      clients: [
        {
          id: clientId,
          name: 'Яна Борисова',
          phones: ['+359888123456', '+359899765432'],
        },
      ],
      items: [expect.objectContaining({ id: itemId, clientId })],
    }
    expect(
      await owner.query(api.newJob.findClients, {
        businessId,
        texts: ['кухня', 'Яна'],
      }),
    ).toEqual(known)
    // Where "+" was opened: an id from the address bar, checked like one.
    expect(
      await owner.query(api.newJob.findClients, {
        businessId,
        texts: [],
        clientId,
      }),
    ).toEqual(known)
    expect(
      await owner.query(api.newJob.findClients, {
        businessId,
        texts: [],
        clientId: 'nonsense',
      }),
    ).toEqual({ clients: [], items: [] })
  })

  it('keeps the client of an open job in the offline copy', async () => {
    const { owner, businessId, clientId } = await manyClients()
    const snapshot = await owner.query(api.offline.snapshot, {
      businessId,
      today: TODAY,
    })
    expect(snapshot.jobs[0].clientName).toBe('Яна Борисова')
    expect(snapshot.clients.some((client) => client._id === clientId)).toBe(
      true,
    )
  })

  it('tells an import which names are already there', async () => {
    const { owner, businessId } = await manyClients()
    expect(
      await owner.query(api.import.existingNames, {
        businessId,
        names: ['Яна Борисова', 'Друг Човек'],
      }),
    ).toEqual(['Яна Борисова'])
  })

  it('also in another spelling, but not those of a merged client', async () => {
    const { t, owner, businessId, clientId } = await manyClients()
    const names = ['яна  борисова', 'ЯНА БОРИСОВА', 'Яна', 'Яна Борисова-Ко']
    const asked = { businessId, names }
    expect(await owner.query(api.import.existingNames, asked)).toEqual([
      'яна  борисова',
      'ЯНА БОРИСОВА',
    ])
    const into = await owner.mutation(api.clients.create, {
      businessId,
      name: 'Друга Клиентка',
    })
    await t.run((ctx) =>
      ctx.db.patch('clients', clientId, { mergedIntoId: into }),
    )
    expect(
      await owner.query(api.import.existingNames, {
        businessId,
        names: [...names, 'Яна Борисова'],
      }),
    ).toEqual([])
  })
})

describe('a business whose clients all fit', () => {
  it('says there are no more', async () => {
    const t = setupConvex()
    const { owner, businessId } = await setupBusiness(t)
    const context = await owner.query(api.newJob.context, { businessId })
    expect(context.more).toBeUndefined()
  })
})
