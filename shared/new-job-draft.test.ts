import { describe, expect, it } from 'vitest'
import {
  readDraft,
  sameReading,
  saveArgs,
  startFixes,
  unseenNamesake,
} from './new-job-draft'
import type { DraftContext, DraftFixes } from './new-job-draft'

// Wednesday 7 October 2026.
const TODAY = '2026-10-07'

const ctx: DraftContext = {
  today: TODAY,
  clients: [
    { id: 'ivan', name: 'Иван Петров', phones: ['+359888123456'] },
    { id: 'maria', name: 'Мария Георгиева', phones: ['+359887654321'] },
  ],
  services: [{ id: 'service', name: 'Профилактика', priceCents: 5000 }],
  noClientName: 'Без клиент',
  items: [
    { id: 'daikin', clientId: 'ivan', name: 'Daikin', keys: 'daikin ftxm35' },
    { id: 'lg', clientId: 'maria', name: 'LG', keys: 'lg' },
  ],
  depositsOnNewJob: false,
}

const read = (text: string, fixes: DraftFixes = {}, context = ctx) =>
  readDraft(text, fixes, context)

const save = (
  draft: ReturnType<typeof read>,
  flow: 'single' | 'multi' = 'multi',
  done = false,
) =>
  saveArgs(draft, {
    flow,
    received: { date: TODAY, method: 'cash' },
    depositLabel: 'Капаро',
    done,
  })

describe('readDraft: money received now', () => {
  it('a deposit is labelled, and never saves the job as Done', () => {
    const draft = read('Иван Петров, гардероб, 950, капаро 300, до 20.10')
    expect(draft.isPayment).toBe(false)
    expect(draft.receivedCents).toBe(30000)
    expect(draft.coversPrice).toBe(false)
    expect(save(draft)?.deposit).toEqual({
      amountCents: 30000,
      date: TODAY,
      method: 'cash',
      label: 'Капаро',
    })
  })

  it('"платено" with no amount is the whole price, a payment that covers it', () => {
    const draft = read('Без клиент, зареждане с фреон, 40, платено')
    expect(draft.isPayment).toBe(true)
    expect(draft.receivedCents).toBe(4000)
    expect(draft.coversPrice).toBe(true)
    expect(save(draft)?.deposit?.label).toBeUndefined()
  })

  it('"не е платено" records nothing, and never offers Done', () => {
    const draft = read('Без клиент, ремонт, 60, още не е платено')
    expect(draft.title).toBe('ремонт')
    expect(draft.priceCents).toBe(6000)
    expect(draft.receivedCents).toBeNull()
    expect(draft.coversPrice).toBe(false)
    expect(save(draft)?.deposit).toBeUndefined()
  })

  it('the whole price follows a fixed price', () => {
    const line = 'Без клиент, зареждане с фреон, 40, платено'
    const fixes = read(line).fix.price('55')
    expect(read(line, fixes).receivedCents).toBe(5500)
  })

  it('a payment short of the price can’t save the job as Done', () => {
    expect(read('Иван Петров, гардероб, 950, платено 300').coversPrice).toBe(
      false,
    )
  })

  it('shows the received row when the business asks for deposits, even empty', () => {
    expect(read('Иван Петров, гардероб').showReceived).toBe(false)
    expect(
      read('Иван Петров, гардероб', {}, { ...ctx, depositsOnNewJob: true })
        .showReceived,
    ).toBe(true)
  })

  it('nothing received sends no deposit', () => {
    const draft = read('Иван Петров, гардероб, 950')
    const fixes = draft.fix.received('0')
    expect(save(read('Иван Петров, гардероб, 950', fixes))?.deposit).toBe(
      undefined,
    )
  })
})

describe('readDraft: fixes', () => {
  it('a fix holds while the line reads the field the same way', () => {
    const fixes = read('Иван Петров, гардероб, 950').fix.title(
      'Гардероб с огледало',
    )
    expect(read('Иван Петров, гардероб, 950, до 20.10', fixes).title).toBe(
      'Гардероб с огледало',
    )
  })

  it('a fix is dropped once the line reads that field differently', () => {
    const fixes = read('Иван Петров, гардероб, 950').fix.price('900')
    expect(read('Иван Петров, гардероб, 950', fixes).priceCents).toBe(90000)
    expect(read('Иван Петров, гардероб, 990', fixes).priceCents).toBe(99000)
  })

  it('the price input starts from the line, and the badge names a service price', () => {
    const draft = read('Мария Георгиева, профилактика')
    expect(draft.priceCents).toBe(5000)
    expect(draft.priceFromService).toBe(true)
    expect(draft.priceText).toBe('50')
    expect(
      read('Мария Георгиева, профилактика', draft.fix.price('60'))
        .priceFromService,
    ).toBe(false)
  })
})

describe('readDraft: client', () => {
  it('a client from the list carries its name and stored phone', () => {
    const draft = read('Иван Петров, гардероб')
    expect(draft.client).toEqual({
      kind: 'existing',
      id: 'ivan',
      name: 'Иван Петров',
    })
    expect(draft.clientSource).toBe('existing')
    expect(draft.phone).toBe('+359888123456')
  })

  it('a phone that is somebody else’s offers its owner, or the typed name as new', () => {
    const draft = read('Петър Колев, 0888 123 456, шкаф')
    expect(draft.alternatives.map((item) => [item.as, item.name])).toEqual([
      ['name', 'Иван Петров'],
      ['create', 'Петър Колев'],
    ])
  })

  it('a new name a typo from a client asks whether it is them', () => {
    const draft = read('Иван Птров, шкаф')
    expect(draft.client.kind).toBe('new')
    expect(draft.alternatives.map((item) => item.as)).toEqual([
      'similar',
      'create',
    ])
  })

  it('opened from a client, the empty line already has it', () => {
    const start = { client: { id: 'maria', name: 'Мария Георгиева' } }
    const draft = read('', startFixes(start), { ...ctx, start })
    expect(draft.client).toMatchObject({ kind: 'existing', id: 'maria' })
    expect(draft.clientByDefault).toBe(false)
    expect(draft.missing).toEqual({ title: true })
  })

  it('opened from a calendar day, the line starts with that date', () => {
    const fixes = startFixes(undefined, '2026-11-20')
    const draft = read('гардероб', fixes)
    expect(draft.date).toEqual({ date: '2026-11-20' })
    expect(save(draft)?.dueDate).toBe('2026-11-20')
    expect(save(draft, 'single')?.when).toEqual({ date: '2026-11-20' })
    // A date typed in the line wins over the day it was opened on.
    expect(read('гардероб, до 25.11', fixes).date).toEqual({
      date: '2026-11-25',
    })
  })

  it('a line that names nobody is for No client, by default', () => {
    const draft = read('гардероб, 950')
    expect(draft.client).toEqual({ kind: 'none' })
    expect(draft.clientByDefault).toBe(true)
    expect(draft.clientSource).toBe('none')
    expect(save(draft)?.client).toEqual({ kind: 'none' })
  })

  it('No client typed in the line is not a default', () => {
    const draft = read('Без клиент, зареждане с фреон')
    expect(draft.client).toEqual({ kind: 'none' })
    expect(draft.clientByDefault).toBe(false)
  })

  it('a client picked by hand replaces the default', () => {
    const line = 'гардероб, 950'
    const fixes = read(line).fix.client({
      kind: 'existing',
      id: 'ivan',
      name: 'Иван Петров',
    })
    const draft = read(line, fixes)
    expect(draft.client).toMatchObject({ kind: 'existing', id: 'ivan' })
    expect(draft.clientByDefault).toBe(false)
  })
})

describe('readDraft: items', () => {
  it('an item the line names is picked, and its word leaves the title', () => {
    const draft = read('Иван Петров, смяна на филтри Daikin')
    expect(draft.itemIds).toEqual(['daikin'])
    expect(draft.title).toBe('смяна на филтри')
  })

  it('unpicking the item puts its word back', () => {
    const line = 'Иван Петров, смяна на филтри Daikin'
    const fixes = read(line).fix.item('daikin')
    const draft = read(line, fixes)
    expect(draft.itemIds).toEqual([])
    expect(draft.title).toBe('смяна на филтри Daikin')
  })

  it('opened from an item, it stays linked until the client changes', () => {
    const start = {
      client: { id: 'maria', name: 'Мария Георгиева' },
      item: { id: 'lg', name: 'LG' },
    }
    const context = { ...ctx, start }
    const draft = read('профилактика', startFixes(start), context)
    expect(draft.linkedItem?.id).toBe('lg')
    expect(draft.itemIds).toEqual(['lg'])

    const other = draft.fix.client({
      kind: 'existing',
      id: 'ivan',
      name: 'Иван Петров',
    })
    const moved = read('профилактика', other, context)
    expect(moved.linkedItem).toBeUndefined()
    expect(moved.itemIds).toEqual([])
  })
})

// More clients than the list holds (D133): some are looked up on the server,
// and the answer can come at any moment, or never.
describe('readDraft: a look-up that answers late', () => {
  const anna = { id: 'anna', name: 'Анна Попова', phones: [] }
  const popova = { id: 'popova', name: 'Мария Попова', phones: [] }
  const listed = [...ctx.clients, anna]
  const before: DraftContext = { ...ctx, clients: listed, listed }
  const after: DraftContext = { ...before, clients: [...listed, popova] }
  const pickAnna = (line: string) =>
    read(line, {}, before).fix.client({
      kind: 'existing',
      id: 'anna',
      name: 'Анна Попова',
    })

  it.each(['Мария Попова, диван', 'мария попова, диван', 'Мария Попова диван'])(
    'a client picked by hand stays, whatever it finds: "%s"',
    (line) => {
      const fixes = pickAnna(line)
      expect(read(line, {}, after).client).toMatchObject({ id: 'popova' })
      const draft = read(line, fixes, after)
      expect(draft.client).toMatchObject({ id: 'anna' })
      expect(draft.clientByHand).toBe(true)
      expect(save(draft)?.client).toEqual({
        kind: 'existing',
        clientId: 'anna',
      })
    },
  )

  it('a client picked before the line was typed stays too', () => {
    const fixes = pickAnna('')
    expect(read('мария попова, диван', fixes, after).client).toMatchObject({
      id: 'anna',
    })
  })

  it('a title fixed by hand stays as well', () => {
    const line = 'мария попова, диван'
    const { fix } = read(line, {}, before)
    expect(read(line, fix.title('Диван, ъглов'), after).title).toBe(
      'Диван, ъглов',
    )
  })

  it('naming somebody else in the line still lets go of the pick', () => {
    const fixes = pickAnna('Мария Попова, диван')
    const draft = read('Иван Петров, диван', fixes, after)
    expect(draft.client).toMatchObject({ id: 'ivan' })
    expect(draft.clientByHand).toBe(false)
  })

  it('the client "+" was opened from gives way to whoever the line names', () => {
    const start = { client: { id: 'anna', name: 'Анна Попова' } }
    const draft = read('мария попова, диван', startFixes(start), {
      ...after,
      start,
    })
    expect(draft.client).toMatchObject({ id: 'popova' })
    expect(draft.clientByHand).toBe(false)
  })

  it('tells when the line reads differently once the answer is there', () => {
    const line = 'Мария Попова, диван'
    expect(sameReading(read(line, {}, before), read(line, {}, after))).toBe(
      false,
    )
    const fixes = pickAnna(line)
    expect(sameReading(read(line, fixes, before), read(line, {}, before))).toBe(
      false,
    )
    expect(
      sameReading(
        read('Без клиент, маса', {}, before),
        read('Без клиент, маса', {}, after),
      ),
    ).toBe(true)
  })

  it('a second client of the same name is a different reading', () => {
    const line = 'Анна, диван'
    const two = {
      ...before,
      clients: [...listed, { id: 'anna2', name: 'Анна Янева', phones: [] }],
    }
    const draft = read(line, {}, two)
    expect(draft.client).toMatchObject({ id: 'anna' })
    expect(sameReading(read(line, {}, before), draft)).toBe(false)
  })
})

describe('a client added by hand who may be there already', () => {
  const one = { id: 'anna', name: 'Анна Янева', phones: [] }
  const other = { id: 'anna2', name: 'Anna  Yaneva', phones: [] }
  /** The line, with Анна Янева added by hand while only `known` are known. */
  const added = (
    known: DraftContext['clients'],
    kind: 'new' | 'contact' = 'new',
  ) => {
    const here = { ...ctx, clients: known }
    const { fix } = read('диван', {}, here)
    return read('диван', fix.client({ kind, name: 'Анна Янева' }), here)
  }

  it('is found among those looked up since, in any spelling', () => {
    expect(unseenNamesake(added([]), ctx.clients)).toBeUndefined()
    expect(unseenNamesake(added([]), [...ctx.clients, one])).toBe(one)
    expect(unseenNamesake(added([]), [other])).toBe(other)
    expect(unseenNamesake(added([], 'contact'), [one])).toBe(one)
  })

  it('is fine once the person has had that client to choose from', () => {
    expect(unseenNamesake(added([one]), [one])).toBeUndefined()
    expect(unseenNamesake(added([one]), [one, other])).toBe(other)
  })

  it('only asks about a client that is added by hand', () => {
    const { fix } = read('диван')
    const picked = read('диван', fix.client({ kind: 'existing', ...one }))
    expect(unseenNamesake(picked, [one, other])).toBeUndefined()
    expect(unseenNamesake(read('Анна Янева, диван'), [one])).toBeUndefined()
  })
})

describe('saveArgs', () => {
  it('is null while the title is missing', () => {
    expect(save(read(''))).toBeNull()
    expect(save(read('Иван Петров'))).toBeNull()
  })

  it('one-visit work saves the date as an appointment, work in stages as a due date', () => {
    const draft = read('Иван Петров, гардероб, до 20.10')
    expect(save(draft, 'single')).toMatchObject({
      when: { date: '2026-10-20' },
      dueDate: undefined,
    })
    expect(save(draft, 'multi')).toMatchObject({
      when: undefined,
      dueDate: '2026-10-20',
    })
  })

  it('capitalizes the title and names the client the server way', () => {
    expect(save(read('Без клиент, зареждане с фреон'))).toMatchObject({
      client: { kind: 'none' },
      title: 'Зареждане с фреон',
    })
    expect(save(read('Иван Петров, гардероб'))?.client).toEqual({
      kind: 'existing',
      clientId: 'ivan',
    })
  })

  it('"save as Done" is passed on only when asked for', () => {
    const draft = read('Без клиент, зареждане с фреон, 40, платено')
    expect(save(draft)?.done).toBeUndefined()
    expect(save(draft, 'single', true)?.done).toBe(true)
  })

  it('a picked stage is passed on, unless the job is saved as Done', () => {
    const draft = read('Иван Петров, гардероб, 950')
    const options = {
      flow: 'multi' as const,
      received: { date: TODAY, method: 'cash' as const },
      depositLabel: 'Капаро',
    }
    expect(saveArgs(draft, { ...options, done: false })?.stageId).toBe(
      undefined,
    )
    expect(
      saveArgs(draft, { ...options, done: false, stageId: 'stage-2' })?.stageId,
    ).toBe('stage-2')
    expect(
      saveArgs(draft, { ...options, done: true, stageId: 'stage-2' })?.stageId,
    ).toBeUndefined()
  })
})
