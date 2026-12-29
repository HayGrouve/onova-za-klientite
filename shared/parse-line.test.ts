import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { clientTexts, exampleLine, parseDate, parseLine } from './parse-line'
import type { ParseContext } from './parse-line'
import { searchClients } from './search'

// Wednesday 7 October 2026.
const TODAY = '2026-10-07'

const ctx: ParseContext = {
  today: TODAY,
  clients: [
    { id: 'ivan', name: 'Иван Петров', phones: ['+359888123456'] },
    { id: 'maria', name: 'Мария Георгиева', phones: ['+359887654321'] },
    { id: 'hotel', name: 'Хотел Морско око', phones: [] },
  ],
  services: [
    { id: 'mount', name: 'Монтаж', priceCents: 4000 },
    { id: 'service', name: 'Профилактика', priceCents: 5000 },
  ],
  noClientName: 'Без клиент',
}

const parse = (text: string) => parseLine(text, ctx)

describe('parseLine: the design doc example', () => {
  it('"Иван Петров, гардероб, 950, капаро 300, до 20.10"', () => {
    const parsed = parse('Иван Петров, гардероб, 950, капаро 300, до 20.10')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.title).toBe('гардероб')
    expect(parsed.priceCents).toBe(95000)
    expect(parsed.depositCents).toBe(30000)
    expect(parsed.date).toEqual({ date: '2026-10-20' })
  })
})

describe('parseLine: client', () => {
  it('finds an existing client in Latin', () => {
    expect(parse('ivan petrov, шкаф').client).toEqual({
      kind: 'existing',
      id: 'ivan',
    })
  })

  it('a capitalised name that is not a client becomes a new client', () => {
    expect(parse('Петър Колев, етажерка, 300').client).toEqual({
      kind: 'new',
      name: 'Петър Колев',
    })
  })

  it('a phone number finds the client it belongs to', () => {
    expect(parse('0888 123 456, профилактика').client).toEqual({
      kind: 'existing',
      id: 'ivan',
    })
  })

  it('a phone without commas splits the line: name, phone, title, price', () => {
    const parsed = parse('Петър 0899 111 222 етажерка 250 лв')
    expect(parsed.client).toEqual({
      kind: 'new',
      name: 'Петър',
      phone: '0899 111 222',
    })
    expect(parsed.title).toBe('етажерка')
    expect(parsed.priceCents).toBe(25000)
  })

  it('a phone without commas finds the client it belongs to', () => {
    const parsed = parse('Иван 0888123456 маса 250')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.title).toBe('маса')
    expect(parsed.priceCents).toBe(25000)
  })

  it('the phone picks between two clients with the same name', () => {
    const parsed = parseLine('Иван, 0888 123 456, шкаф', {
      ...ctx,
      clients: [
        { id: 'ivan2', name: 'Иван Колев', phones: [] },
        ...ctx.clients,
      ],
    })
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.candidates).toEqual([])
  })

  it('international and landline numbers split out too', () => {
    expect(parse('Петър +359 899 111 222 шкаф').client).toEqual({
      kind: 'new',
      name: 'Петър',
      phone: '+359 899 111 222',
    })
    expect(parse('Петър 02 987 6543 шкаф').title).toBe('шкаф')
  })

  it('a price after the phone stays a price', () => {
    const parsed = parse('Петър 0899 111 222 300')
    expect(parsed.priceCents).toBe(30000)
  })

  it('numbers that are not a phone stay in the title', () => {
    const parsed = parse('Мария Георгиева, плот 120 60 3')
    expect(parsed.title).toContain('плот')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'maria' })
  })

  it('a new client keeps the phone typed with them', () => {
    expect(parse('Петър Колев, 0899 111 222, етажерка').client).toEqual({
      kind: 'new',
      name: 'Петър Колев',
      phone: '0899 111 222',
    })
  })

  it('"Без клиент" picks the built-in walk-in client', () => {
    expect(parse('без клиент, ключ, 10').client).toEqual({ kind: 'none' })
  })

  it('without commas, the longest leading run of words that is a client', () => {
    const parsed = parse('Мария Георгиева кухня 3400 утре')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'maria' })
    expect(parsed.title).toBe('кухня')
    expect(parsed.priceCents).toBe(340000)
    expect(parsed.date).toEqual({ date: '2026-10-08' })
  })

  it('several matches are offered as candidates', () => {
    const many = parseLine('Иван, шкаф', {
      ...ctx,
      clients: [
        ...ctx.clients,
        { id: 'ivan2', name: 'Иван Колев', phones: [] },
      ],
    })
    expect(many.candidates.map((client) => client.id)).toEqual([
      'ivan',
      'ivan2',
    ])
  })

  it('a lower-case first word is the title, not a client', () => {
    const parsed = parse('ремонт на стол, 80')
    expect(parsed.client).toBeNull()
    expect(parsed.title).toBe('ремонт на стол')
  })
})

describe('parseLine: the phone and the client', () => {
  it('shows the phone it captured, whoever the client is', () => {
    expect(parse('Петър Колев, 0899 111 222, етажерка').phone).toBe(
      '0899 111 222',
    )
    expect(parse('Иван Петров, 0888 123 456, шкаф').phone).toBe('0888 123 456')
    expect(parse('Иван Петров, шкаф').phone).toBeNull()
  })

  it('names the client a typed phone already belongs to', () => {
    expect(parse('Петър Колев, 0888 123 456, шкаф').phoneOwner?.id).toBe('ivan')
    expect(parse('Иван Петров, 0888 123 456, шкаф').phoneOwner?.id).toBe('ivan')
    expect(parse('Петър Колев, 0899 111 222, шкаф').phoneOwner).toBeNull()
    expect(parse('Иван Петров, шкаф').phoneOwner).toBeNull()
  })

  it('a phone that belongs to a client picks them, with or without a name', () => {
    expect(parse('0888 123 456, шкаф').client).toEqual({
      kind: 'existing',
      id: 'ivan',
    })
    expect(parse('Иван Петров, 0888 123 456, шкаф').client).toEqual({
      kind: 'existing',
      id: 'ivan',
    })
  })

  it('a new name with a phone that is somebody else’s picks the phone’s owner and keeps the name', () => {
    const parsed = parse('Петър Колев, 0888 123 456, етажерка')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.typedName).toBe('Петър Колев')
    expect(parsed.title).toBe('етажерка')
    expect(parsed.phone).toBe('0888 123 456')
  })

  it('without commas too', () => {
    const parsed = parse('Петър 0888123456 етажерка 250')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.typedName).toBe('Петър')
    expect(parsed.title).toBe('етажерка')
    expect(parsed.priceCents).toBe(25000)
  })

  it('a name of one client with the phone of another offers both', () => {
    const parsed = parse('Мария Георгиева, 0888 123 456, шкаф')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.candidates.map((client) => client.id)).toEqual([
      'ivan',
      'maria',
    ])
    expect(parsed.typedName).toBeNull()
  })

  it('a phone nobody has stays with the new client', () => {
    const parsed = parse('Петър Колев, 0899 111 222, етажерка')
    expect(parsed.client).toEqual({
      kind: 'new',
      name: 'Петър Колев',
      phone: '0899 111 222',
    })
    expect(parsed.typedName).toBeNull()
  })

  it('a title with a known phone does not turn into a name', () => {
    const parsed = parse('ремонт на стол, 0888 123 456')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.title).toBe('ремонт на стол')
    expect(parsed.typedName).toBeNull()
  })

  it('a new name a typo or two from a client offers that client', () => {
    const parsed = parse('Иван Петрв, шкаф')
    expect(parsed.client).toEqual({ kind: 'new', name: 'Иван Петрв' })
    expect(parsed.similar.map((client) => client.id)).toEqual(['ivan'])
  })

  it('a typo in Latin, a missing letter and a swapped pair are found too', () => {
    expect(parse('Ivan Petrv, шкаф').similar.map((c) => c.id)).toEqual(['ivan'])
    expect(parse('Иван Птров, шкаф').similar.map((c) => c.id)).toEqual(['ivan'])
    expect(parse('Мария Геогиева, шкаф').similar.map((c) => c.id)).toEqual([
      'maria',
    ])
    expect(parse('Мраия Георгиева, шкаф').similar.map((c) => c.id)).toEqual([
      'maria',
    ])
  })

  it('a name that is really new offers nobody', () => {
    expect(parse('Петър Колев, шкаф').similar).toEqual([])
    expect(parse('Ана, шкаф').similar).toEqual([])
  })

  it('an existing client or a walk-in offers nobody', () => {
    expect(parse('Иван Петров, шкаф').similar).toEqual([])
    expect(parse('Без клиент, шкаф').similar).toEqual([])
  })
})

describe('parseLine: money', () => {
  it.each([
    ['Иван Петров, гардероб, 1 200', 120000],
    ['Иван Петров, гардероб, 1200,50', 120050],
    ['Иван Петров, гардероб, 950 €', 95000],
    ['Иван Петров, гардероб, 950 евро', 95000],
    ['Иван Петров, гардероб 950', 95000],
    ['Иван Петров, гардероб, 950 лв', 95000],
    ['Иван Петров, гардероб, 950 лева', 95000],
  ])('%s → %i cents', (text, cents) => {
    expect(parse(text).priceCents).toBe(cents)
  })

  it.each([
    'капаро 300',
    'аванс 300',
    'предплата 300',
    'Предплата: 300 €',
    '300 капаро',
    '300 предплата',
    'капаро: 300 €',
  ])('deposit written as "%s"', (deposit) => {
    expect(parse(`Иван Петров, гардероб, 950, ${deposit}`).depositCents).toBe(
      30000,
    )
  })

  it('a spaced thousands price reads whole, with or without commas around it', () => {
    for (const text of [
      'Иван Петров, гардероб, 1 200 €',
      'Иван Петров, гардероб 1 200 €',
      'Иван Петров гардероб 1 200 €, капаро 300',
      'Иван Петров, гардероб, капаро 300, 1 200',
    ]) {
      const parsed = parse(text)
      expect(parsed.priceCents, text).toBe(120000)
      expect(parsed.title, text).toBe('гардероб')
    }
    expect(parse('Иван Петров, гардероб, 12 500 лв').priceCents).toBe(1250000)
  })

  it('a deposit inside the title segment is peeled off', () => {
    const parsed = parse('Иван Петров, гардероб 950 капаро 300')
    expect(parsed.title).toBe('гардероб')
    expect(parsed.priceCents).toBe(95000)
    expect(parsed.depositCents).toBe(30000)
  })

  it('a prepayment inside the title segment is peeled off too', () => {
    const parsed = parse('Иван Петров, гардероб 950 предплата 300')
    expect(parsed.title).toBe('гардероб')
    expect(parsed.depositCents).toBe(30000)
  })
})

describe('parseLine: dates', () => {
  it.each([
    ['днес', { date: '2026-10-07' }],
    ['утре', { date: '2026-10-08' }],
    ['вдругиден', { date: '2026-10-09' }],
    ['в петък', { date: '2026-10-09' }],
    ['сряда', { date: '2026-10-14' }],
    ['пон', { date: '2026-10-12' }],
    ['до 20.10', { date: '2026-10-20' }],
    ['20/10/2027', { date: '2027-10-20' }],
    ['5.01', { date: '2027-01-05' }],
    ['след 2 седмици', { date: '2026-10-21' }],
    ['след месец', { date: '2026-11-07' }],
    ['след три дни', { date: '2026-10-10' }],
    ['утре 10:00', { date: '2026-10-08', time: { hour: 10, minute: 0 } }],
    ['в петък в 14', { date: '2026-10-09', time: { hour: 14, minute: 0 } }],
    ['днес 9:30ч', { date: '2026-10-07', time: { hour: 9, minute: 30 } }],
    ['срок 20.10', { date: '2026-10-20' }],
    ['срок 20 октомври', { date: '2026-10-20' }],
    ['до 20 октомври', { date: '2026-10-20' }],
    ['20 окт', { date: '2026-10-20' }],
    ['20 окт.', { date: '2026-10-20' }],
    ['на 3 декември', { date: '2026-12-03' }],
    ['до 20 октомври 2027', { date: '2027-10-20' }],
    ['до 5 януари', { date: '2027-01-05' }],
    ['до 1 октомври', { date: '2027-10-01' }],
    ['до 7 октомври', { date: '2026-10-07' }],
    ['до 31 април', null],
    [
      '20 октомври в 14:30',
      { date: '2026-10-20', time: { hour: 14, minute: 30 } },
    ],
    ['за 3 седмици', { date: '2026-10-28' }],
    ['след 10 дни', { date: '2026-10-17' }],
    ['за 10 дни', { date: '2026-10-17' }],
    ['за седмица', null],
    ['след седмица', { date: '2026-10-14' }],
    ['за 2 месеца', { date: '2026-12-07' }],
    ['следващия петък', { date: '2026-10-16' }],
    ['до следващия петък', { date: '2026-10-16' }],
    ['следващият понеделник', { date: '2026-10-12' }],
    ['следващата сряда', { date: '2026-10-14' }],
    ['следващата неделя', { date: '2026-10-18' }],
    [
      'следващия петък в 10',
      { date: '2026-10-16', time: { hour: 10, minute: 0 } },
    ],
  ])('"%s"', (segment, date) => {
    expect(parse(`Иван Петров, шкаф, ${segment}`).date).toEqual(date)
  })

  it('the same phrases inside the title segment come off the end', () => {
    for (const [tail, date] of [
      ['до 20 октомври', '2026-10-20'],
      ['20 окт', '2026-10-20'],
      ['за 3 седмици', '2026-10-28'],
      ['след 10 дни', '2026-10-17'],
      ['до следващия петък', '2026-10-16'],
      ['срок 20 октомври 2027', '2027-10-20'],
    ] as const) {
      const parsed = parse(`Иван Петров, шкаф 950 ${tail}`)
      expect(parsed.date, tail).toEqual({ date })
      expect(parsed.title, tail).toBe('шкаф')
      expect(parsed.priceCents, tail).toBe(95000)
    }
  })

  it('a date never gets a made-up hour (D31)', () => {
    expect(
      parse('Иван Петров, шкаф, до 20 октомври').date?.time,
    ).toBeUndefined()
    expect(
      parse('Иван Петров, шкаф, следващия петък').date?.time,
    ).toBeUndefined()
  })

  it('"следващия петък" is the Friday of the next calendar week', () => {
    // Mon 5 Oct … Sun 11 Oct 2026: every day of that week gives Friday 16 Oct.
    for (const today of [
      '2026-10-05',
      '2026-10-07',
      '2026-10-09',
      '2026-10-10',
      '2026-10-11',
    ]) {
      expect(parseDate('следващия петък', today), today).toEqual({
        date: '2026-10-16',
      })
    }
    // Plain "петък" on a Friday is still a week away; the next Monday is the one after Sunday.
    expect(parseDate('петък', '2026-10-09')).toEqual({ date: '2026-10-16' })
    expect(parseDate('следващия понеделник', '2026-10-11')).toEqual({
      date: '2026-10-12',
    })
  })

  it('an impossible date is not a date', () => {
    expect(parse('Иван Петров, шкаф, 31.02').date).toBeNull()
  })

  it('a year of three digits is not a year', () => {
    expect(parseDate('12.10.202', TODAY)).toBeNull()
    expect(parseDate('12.10.2027', TODAY)).toEqual({ date: '2027-10-12' })
    expect(parseDate('12.10.27', TODAY)).toEqual({ date: '2027-10-12' })
  })
})

describe('parseLine: a time on its own', () => {
  const morning = { hour: 9, minute: 15 }

  it.each([
    ['11:00', 11, 0],
    ['11:00 ч', 11, 0],
    ['в 11:00', 11, 0],
    ['от 11:00', 11, 0],
    ['от 9:30 ч', 9, 30],
    ['в 11', 11, 0],
    ['9:30', 9, 30],
  ])(
    '"%s" is today at that time while it is still ahead',
    (segment, hour, minute) => {
      expect(parseDate(segment, TODAY, morning)).toEqual({
        date: TODAY,
        time: { hour, minute },
      })
    },
  )

  it('is tomorrow when that time has already passed today', () => {
    expect(parseDate('11:00', TODAY, { hour: 12, minute: 0 })).toEqual({
      date: '2026-10-08',
      time: { hour: 11, minute: 0 },
    })
    // Right now is already past.
    expect(parseDate('11:00', TODAY, { hour: 11, minute: 0 })?.date).toBe(
      '2026-10-08',
    )
    expect(parseDate('11:01', TODAY, { hour: 11, minute: 0 })?.date).toBe(TODAY)
  })

  it('is today when the clock is not known', () => {
    expect(parseDate('11:00', TODAY)).toEqual({
      date: TODAY,
      time: { hour: 11, minute: 0 },
    })
  })

  it('is not a time when the hour or minute cannot be one', () => {
    expect(parseDate('25:00', TODAY, morning)).toBeNull()
    expect(parseDate('11:60', TODAY, morning)).toBeNull()
    expect(parseDate('в 24', TODAY, morning)).toBeNull()
  })

  it('a bare number is still a price, not an hour', () => {
    expect(parseDate('11', TODAY, morning)).toBeNull()
    expect(parseDate('950', TODAY, morning)).toBeNull()
    expect(parseDate('от 5', TODAY, morning)).toBeNull()
  })

  it('is read as the date of the line, as its own segment or at the end of the title', () => {
    const at = (text: string, now = morning) => parseLine(text, { ...ctx, now })
    expect(at('Иван Петров, шкаф, 11:00').date).toEqual({
      date: TODAY,
      time: { hour: 11, minute: 0 },
    })
    const tail = at('Иван Петров, шкаф 950 в 11:00', { hour: 13, minute: 0 })
    expect(tail.date).toEqual({
      date: '2026-10-08',
      time: { hour: 11, minute: 0 },
    })
    expect(tail.title).toBe('шкаф')
    expect(tail.priceCents).toBe(95000)
  })
})

describe('parseLine: money already received', () => {
  const walkIn = 'Без клиент, зареждане с фреон, 40'

  it.each([
    'платено 40',
    'платено: 40 €',
    'платих 40',
    'получих 40',
    'в брой 40',
    '40 в брой',
    '40 платено',
    'платено 40 в брой',
  ])('"%s" is a payment, not a deposit and not the price', (paid) => {
    const parsed = parse(`${walkIn}, ${paid}`)
    expect(parsed.client).toEqual({ kind: 'none' })
    expect(parsed.title).toBe('зареждане с фреон')
    expect(parsed.priceCents).toBe(4000)
    expect(parsed.paid).toEqual({ cents: 4000 })
    expect(parsed.depositCents).toBeNull()
  })

  it('a payment with no price makes the price: it is what the work cost', () => {
    const parsed = parse('Без клиент, зареждане с фреон, платено 40')
    expect(parsed.priceCents).toBe(4000)
    expect(parsed.paid).toEqual({ cents: 4000 })
  })

  it('a payment does not replace a price from the service list (D6)', () => {
    const parsed = parse('Мария Георгиева, профилактика, платих 30')
    expect(parsed.service?.id).toBe('service')
    expect(parsed.priceCents).toBeNull()
    expect(parsed.paid).toEqual({ cents: 3000 })
  })

  it('"платено" alone means the whole price, wherever it stands', () => {
    for (const text of [
      `${walkIn}, платено`,
      'Без клиент, зареждане с фреон, платено, 40',
      'Без клиент, 40, зареждане с фреон платено',
      `${walkIn}, платено в брой`,
      `${walkIn}, платили`,
      `${walkIn}, в брой`,
    ]) {
      const parsed = parse(text)
      expect(parsed.paid, text).toEqual({ cents: null })
      expect(parsed.priceCents, text).toBe(4000)
      expect(parsed.title, text).toBe('зареждане с фреон')
    }
  })

  it('"платено" without any price has nothing to pay yet', () => {
    const parsed = parse('Без клиент, зареждане с фреон, платено')
    expect(parsed.paid).toEqual({ cents: null })
    expect(parsed.priceCents).toBeNull()
  })

  it('a payment inside the title segment is peeled off', () => {
    const parsed = parse('Без клиент, зареждане с фреон 40 платено 40')
    expect(parsed.title).toBe('зареждане с фреон')
    expect(parsed.priceCents).toBe(4000)
    expect(parsed.paid).toEqual({ cents: 4000 })
  })

  it('"40 платено" inside the title segment is a payment of 40, which is also the price', () => {
    const parsed = parse('Без клиент, зареждане с фреон 40 платено')
    expect(parsed.title).toBe('зареждане с фреон')
    expect(parsed.priceCents).toBe(4000)
    expect(parsed.paid).toEqual({ cents: 4000 })
  })

  it('a part payment is still a payment, with the price kept apart', () => {
    const parsed = parse('Иван Петров, гардероб, 950, платих 400')
    expect(parsed.priceCents).toBe(95000)
    expect(parsed.paid).toEqual({ cents: 40000 })
    expect(parse('Иван Петров, гардероб, 400 в брой, 950').paid).toEqual({
      cents: 40000,
    })
  })

  it('a deposit is not a payment, and the first one wins', () => {
    const deposit = parse('Иван Петров, гардероб, 950, капаро 300')
    expect(deposit.paid).toBeNull()
    expect(deposit.depositCents).toBe(30000)
    const both = parse('Иван Петров, гардероб, 950, капаро 300, платено 650')
    expect(both.depositCents).toBe(30000)
    expect(both.paid).toBeNull()
  })

  it('a second payment stays in the title, where it can be seen, and is not read as the price', () => {
    const parsed = parse('Иван Петров, ремонт, капаро 20, платено 20')
    expect(parsed.depositCents).toBe(2000)
    expect(parsed.paid).toBeNull()
    expect(parsed.priceCents).toBeNull()
    expect(parsed.title).toBe('ремонт, платено 20')
    const reverse = parse('Иван Петров, ремонт, платено 20, капаро 20')
    expect(reverse.paid).toEqual({ cents: 2000 })
    expect(reverse.depositCents).toBeNull()
    expect(reverse.title).toBe('ремонт, капаро 20')
  })

  it('a deposit paid in cash keeps "в брой" out of the title', () => {
    for (const text of [
      'Иван Петров, гардероб, 950, капаро 300 в брой',
      'Иван Петров, гардероб 950 капаро 300 в брой',
    ]) {
      const parsed = parse(text)
      expect(parsed.depositCents, text).toBe(30000)
      expect(parsed.paid, text).toBeNull()
      expect(parsed.title, text).toBe('гардероб')
    }
  })

  it('a title that only mentions money words stays a title', () => {
    for (const title of ['платена реклама', 'платен паркинг']) {
      const parsed = parse(`Иван Петров, ${title}, 100`)
      expect(parsed.paid, title).toBeNull()
      expect(parsed.title, title).toBe(title)
    }
  })

  it('a line without any payment has none', () => {
    expect(parse('Иван Петров, гардероб, 950').paid).toBeNull()
  })
})

describe('parseLine: thousands and decimals', () => {
  it.each([
    ['кухня, 1,200', 120000],
    ['кухня, 1.200 €', 120000],
    ['кухня, 1.200,50', 120050],
    ['кухня, 1,200.50 лв', 120050],
    ['кухня, 1,200,300 €', 120030000],
    ['кухня 3,400', 340000],
    ['кухня 3.400 утре', 340000],
    ['кухня,3,400,утре', 340000],
    ['кухня, 1200,50, утре', 120050],
    ['кухня, 12,5', 1250],
    ['кухня, 0,50', 50],
  ])('"%s" → %i cents', (text, cents) => {
    const parsed = parse(text)
    expect(parsed.priceCents).toBe(cents)
    expect(parsed.title).toBe('кухня')
  })

  it('a price and a deposit in thousands', () => {
    const parsed = parse('кухня, 3,400, капаро 1,000')
    expect(parsed.priceCents).toBe(340000)
    expect(parsed.depositCents).toBe(100000)
    expect(parsed.title).toBe('кухня')
    expect(parse('кухня 3.400 капаро 1.000 утре').depositCents).toBe(100000)
    expect(parse('кухня, 3,400, платено 1,000').paid).toEqual({ cents: 100000 })
  })

  it('a comma with a space, or without three digits after it, still separates', () => {
    const apart = parse('маса, 5, 200')
    expect(apart.priceCents).toBe(500)
    expect(apart.title).toBe('маса, 200')
    expect(parse('кухня, 1,2000').priceCents).toBe(100)
  })

  it.each<[string, string, number]>([
    ['брава ет.3,450', 'брава ет.3', 450],
    ['брава ет. 3,450', 'брава ет. 3', 450],
    ['брава ап.12,80', 'брава ап.12', 80],
    ['гуми R16,320', 'гуми R16', 320],
    ['шкаф 60х200,450', 'шкаф 60х200', 450],
    ['шкаф 60,250', 'шкаф 60', 250],
    ['климатик 12,800', 'климатик 12', 800],
    ['кухня 12,500', 'кухня', 12500],
    ['кухня, 12,500', 'кухня', 12500],
    ['кухня, 12,350', 'кухня', 12350],
    ['къща, 120,000 €', 'къща', 120000],
  ])('a size and its price are two numbers: "%s"', (line, title, euros) => {
    const parsed = parse(line)
    expect(parsed.title).toBe(title)
    expect(parsed.priceCents).toBe(euros * 100)
  })

  it('a price and the payment after it are two numbers', () => {
    for (const [line, price, received] of [
      ['Петър,шкаф,950,300 капаро', 950, 300],
      ['Петър,шкаф,950,300 платено', 950, 300],
      ['Петър,шкаф,950,500 аванс', 950, 500],
      ['Петър,шкаф,1,200,300 капаро', 1200, 300],
      ['Петър,шкаф,120,100 в брой', 120, 100],
    ] as const) {
      const parsed = parse(line)
      expect(parsed.title, line).toBe('шкаф')
      expect(parsed.priceCents, line).toBe(price * 100)
      expect(parsed.depositCents ?? parsed.paid?.cents, line).toBe(
        received * 100,
      )
    }
  })

  it('a comma right after a phone, a date or a time separates', () => {
    const hour = parse('шкаф, утре в 9,450')
    expect(hour.date?.time).toEqual({ hour: 9, minute: 0 })
    expect(hour.priceCents).toBe(45000)
    for (const line of [
      'Петър 0899 111 222,300',
      'Петър, 0899 111 222,300',
      'Петър 0899111222,300',
    ]) {
      const parsed = parse(line)
      expect(parsed.phone?.replace(/\s/g, ''), line).toBe('0899111222')
      expect(parsed.priceCents, line).toBe(30000)
    }
    expect(parse('Петър 0899 111 222,50 €').priceCents).toBe(5000)
    expect(parse('Петър 0899 111 222 1,200').priceCents).toBe(120000)
    const dated = parse('шкаф, до 20.10,60')
    expect(dated.date).toEqual({ date: '2026-10-20' })
    expect(dated.priceCents).toBe(6000)
    const timed = parse('шкаф, утре 14:30,60')
    expect(timed.date?.time).toEqual({ hour: 14, minute: 30 })
    expect(timed.priceCents).toBe(6000)
  })

  it('a number that belongs to the title stays there as it was typed', () => {
    const parsed = parse('плот 2,5 м, 1,200')
    expect(parsed.title).toBe('плот 2,5 м')
    expect(parsed.priceCents).toBe(120000)
  })

  it('an amount reads the same however its thousands are written', () => {
    const grouped = (euros: number, separator: string) =>
      String(euros).replace(/\B(?=(\d{3})+$)/g, separator)
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9_999_999 }),
        fc.option(fc.integer({ min: 0, max: 99 }), { nil: undefined }),
        fc.constantFrom(
          ['', ','],
          ['', '.'],
          [' ', ','],
          ['.', ','],
          [',', '.'],
        ),
        fc.constantFrom('', ' €', ' лв'),
        (euros, cents, [thousands, decimal], currency) => {
          const amount =
            grouped(euros, thousands) +
            (cents === undefined
              ? ''
              : decimal + String(cents).padStart(2, '0')) +
            currency
          // "5.10" is the fifth of October before it is an amount.
          fc.pre(parseDate(amount, TODAY) === null)
          // From 100,000 up a comma needs the currency: "950,300" is two amounts.
          fc.pre(thousands !== ',' || euros < 100_000 || currency !== '')
          const total = euros * 100 + (cents ?? 0)
          const price = parse(`кухня, ${amount}`)
          expect(price.priceCents).toBe(total)
          expect(price.title).toBe('кухня')
          // After "капаро" that is so from 10,000 up.
          fc.pre(thousands !== ',' || euros < 10_000)
          const deposit = parse(`кухня, 5 €, капаро ${amount}`)
          expect(deposit.depositCents).toBe(total)
          expect(deposit.title).toBe('кухня')
        },
      ),
    )
  })
})

describe('parseLine: an amount of its own beats a number in the title', () => {
  it.each([
    ['смяна на брава ет. 3, 450', 'смяна на брава ет. 3', 45000],
    ['шкаф 60, 250', 'шкаф 60', 25000],
    ['брава ап. 12, 80', 'брава ап. 12', 8000],
    ['брава бл. 5, утре, 80', 'брава бл. 5', 8000],
    ['брава вх. 2, 80 €', 'брава вх. 2', 8000],
    ['брава № 7, 80', 'брава № 7', 8000],
    ['ремонт ул. Шипка 5, капаро 20, 80', 'ремонт ул. Шипка 5', 8000],
    ['брава ет. 3, 450 утре', 'брава ет. 3', 45000],
    ['брава ет. 3, 450 не е платено', 'брава ет. 3', 45000],
    ['брава ет. 3, утре 450', 'брава ет. 3', 45000],
    ['брава ет. 3 утре, 450', 'брава ет. 3', 45000],
    ['брава ет. 3, 450 капаро 100', 'брава ет. 3', 45000],
    ['450, брава ет. 3', 'брава ет. 3', 45000],
  ])('"%s"', (text, title, cents) => {
    const parsed = parse(text)
    expect(parsed.title).toBe(title)
    expect(parsed.priceCents).toBe(cents)
  })

  // [line, title, price]
  it.each([
    ['столове 250, 4', 'столове, 4', 250],
    ['монтаж 40, 15', 'монтаж, 15', 40],
    ['монтаж 40, утре 15', 'монтаж, 15', 40],
    ['шкаф 300, 300', 'шкаф, 300', 300],
    ['шкаф 300, доставка, 30', 'шкаф, доставка, 30', 300],
    ['шкаф 300, доставка 30 лв', 'шкаф, доставка 30 лв', 300],
    ['шкаф 300, капаро 100, 200', 'шкаф, 200', 300],
    ['шкаф 300, утре 200', 'шкаф, 200', 300],
    ['кухня 3400, плот 60, 200', 'кухня, плот 60, 200', 3400],
    ['кухня 3400, капаро не е платено, 1000', 'кухня, 1000', 3400],
    // A year or a model's number reads as a price too: nothing in the line says it isn't (D148).
    ['кухня 1950, доставка, 30', 'кухня, доставка, 30', 1950],
    ['кухня 2010, капаро 500, 300', 'кухня, 300', 2010],
    ['профилактика 2026, 80', 'профилактика, 80', 2026],
  ])('a smaller or equal one does not: "%s"', (line, title, euros) => {
    const parsed = parse(line)
    expect(parsed.title).toBe(title)
    expect(parsed.priceCents).toBe(euros * 100)
  })

  it('any amount beats an address', () => {
    for (const [line, title] of [
      ['брава ап. 12, 10', 'брава ап. 12'],
      ['брава № 45, 10 €', 'брава № 45'],
    ]) {
      expect(parse(line).title, line).toBe(title)
      expect(parse(line).priceCents, line).toBe(1000)
    }
  })

  it('the number at the end of the title is the price when there is no other', () => {
    for (const text of ['монтаж 40', 'монтаж 40, утре', 'монтаж 40, платено']) {
      const parsed = parse(text)
      expect(parsed.priceCents, text).toBe(4000)
      expect(parsed.title, text).toBe('монтаж')
    }
  })

  it('a currency says the title’s number is the price', () => {
    const parsed = parse('маса 250 лв, 3')
    expect(parsed.priceCents).toBe(25000)
    expect(parsed.title).toBe('маса, 3')
  })

  it('a number after a client’s name still finds the client', () => {
    const parsed = parse('Иван Петров 2, брава, 60')
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.title).toBe('брава, 2')
    expect(parsed.priceCents).toBe(6000)
  })

  it('a number after a new name stays with it', () => {
    const parsed = parse('Блок 5, брава, 80')
    expect(parsed.client).toEqual({ kind: 'new', name: 'Блок 5' })
    expect(parsed.priceCents).toBe(8000)
  })
})

describe('parseLine: the numbers of a car are not money (D149)', () => {
  // [line, title, price]
  it.each<[string, string, number | null]>([
    // The model or the year gives way to an amount, whichever is larger.
    ['БМВ 320, 120', 'БМВ 320', 120],
    ['бмв 320, 120', 'бмв 320', 120],
    ['BMW 320, 120', 'BMW 320', 120],
    ['БМВ 320 120', 'БМВ 320', 120],
    ['смяна масло БМВ 320 120', 'смяна масло БМВ 320', 120],
    ['БМВ 320, 120 €', 'БМВ 320', 120],
    ['БМВ 320, 120 лв', 'БМВ 320', 120],
    ['БМВ 320, 120, утре', 'БМВ 320', 120],
    ['смяна накладки БМВ 320, 120', 'смяна накладки БМВ 320', 120],
    ['ремонт Мерцедес C 220, 90', 'ремонт Мерцедес C 220', 90],
    ['ремонт Мерцедес 190, 80', 'ремонт Мерцедес 190', 80],
    ['гуми Пежо 307, 160', 'гуми Пежо 307', 160],
    ['гуми Пежо 3008, 160', 'гуми Пежо 3008', 160],
    ['ремонт Ауди 80, 60', 'ремонт Ауди 80', 60],
    ['ремонт Лада 2107, 80', 'ремонт Лада 2107', 80],
    ['Опел Астра 2008, 350', 'Опел Астра 2008', 350],
    ['ремонт Голф 1998, 200, утре', 'ремонт Голф 1998', 200],
    ['БМВ 320, 120 не е платено', 'БМВ 320', 120],
    // What it has run.
    ['смяна масло 80, 156000', 'смяна масло, 156000', 80],
    ['смяна масло 80, 156 000', 'смяна масло, 156 000', 80],
    ['смяна масло 80, 156.000', 'смяна масло, 156.000', 80],
    ['смяна масло 80, 98000', 'смяна масло, 98000', 80],
    ['смяна масло, 80, 156000', 'смяна масло, 156000', 80],
    ['смяна масло, 156000, 80', 'смяна масло, 156000', 80],
    ['смяна масло 156000, 80', 'смяна масло 156000', 80],
    ['смяна масло 80 156000', 'смяна масло 80 156000', null],
    ['смяна масло 80, 156000 км', 'смяна масло, 156000 км', 80],
    ['смяна масло 80, на 156000', 'смяна масло, на 156000', 80],
    ['смяна масло 80,156000', 'смяна масло, 156000', 80],
    ['ремонт СВ1234АВ 80, 156000', 'ремонт СВ1234АВ, 156000', 80],
    ['ремонт СВ 1234 АВ, 156000, 80', 'ремонт СВ 1234 АВ, 156000', 80],
    ['ремонт БМВ 320, 156000, 120', 'ремонт БМВ 320, 156000', 120],
    ['ремонт БМВ 320, 120, 156000', 'ремонт БМВ 320, 156000', 120],
    ['смяна масло, 156000', 'смяна масло, 156000', null],
    ['ремонт БМВ 320, 156000', 'ремонт БМВ 320, 156000', null],
    // Nor is a count or a model of one digit, once those are out of the way.
    // The first part is read as a client here, as before.
    ['БМВ 320, гуми, 4, 400', 'гуми, 4', 400],
    ['БМВ 320, гуми, 400, 4', 'гуми, 4', 400],
    ['БМВ 320, гуми 4, 400', 'гуми 4', 400],
    ['БМВ 320, 4, гуми, 400 €', '4, гуми', 400],
    ['БМВ 320, гуми, 4, 400, 156000', 'гуми, 4, 156000', 400],
    ['БМВ 320, гуми, 4, 400 не е платено', 'гуми, 4', 400],
    ['Голф 5, ангренаж 450, 210000', 'ангренаж, 210000', 450],
    ['Голф 5, ангренаж, 450, 210000', 'ангренаж, 210000', 450],
    ['Голф 5, 210000, ангренаж 450', '210000, ангренаж', 450],
    ['гуми, 4, 400, 98000', 'гуми, 4, 98000', 400],
    // With a currency it is money, and with nothing larger it may be.
    ['БМВ 320, крушка, 4 €, 15', 'крушка, 15', 4],
    ['смяна крушка Голф, 8, 156000', 'смяна крушка Голф, 156000', 8],
  ])('"%s"', (line, title, euros) => {
    const parsed = parse(line)
    expect(parsed.title).toBe(title)
    expect(parsed.priceCents).toBe(euros === null ? null : euros * 100)
  })

  it('with a client, a deposit and a date around it', () => {
    const parsed = parse(
      'Иван Петров, масло БМВ 320, 120, 156000, капаро 20, до 20.10',
    )
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.title).toBe('масло БМВ 320, 156000')
    expect(parsed.priceCents).toBe(12000)
    expect(parsed.depositCents).toBe(2000)
    expect(parsed.date).toEqual({ date: '2026-10-20' })
  })

  // Read before the rule and after it: these numbers can be money.
  it.each<[string, string, number]>([
    ['ремонт БМВ 320', 'ремонт БМВ', 320],
    ['ремонт БМВ 320, утре', 'ремонт БМВ', 320],
    ['ремонт БМВ, 320', 'ремонт БМВ', 320],
    ['ремонт БМВ, 320, 120', 'ремонт БМВ, 120', 320],
    // No such BMW, Golf or Mercedes.
    ['преглед БМВ 40, 25', 'преглед БМВ, 25', 40],
    ['преглед Голф 40, масло, 25', 'преглед Голф, масло, 25', 40],
    ['ремонт Мерцедес 300, 50', 'ремонт Мерцедес, 50', 300],
    // Four tyres, not 4 €.
    ['гуми БМВ 320, 4', 'гуми БМВ, 4', 320],
    ['гуми БМВ 320 лв, 120', 'гуми БМВ, 120', 320],
    ['ремонт БМВ 320, 450', 'ремонт БМВ 320', 450],
    ['ремонт БМВ 320, 15000', 'ремонт БМВ 320', 15000],
    ['двигател Голф, 12000', 'двигател Голф', 12000],
    ['смяна масло 80, 156000 €', 'смяна масло 80', 156000],
    ['гуми 320, баланс, 40', 'гуми, баланс, 40', 320],
    // Nothing about a car.
    ['столове 320, 120', 'столове, 120', 320],
    ['кухня 12, 12500', 'кухня 12', 12500],
    ['къща 120, 150000', 'къща 120', 150000],
    ['къща, 150000', 'къща', 150000],
    ['боядисване 80, 15600', 'боядисване 80', 15600],
    // A man called Леон, not a Seat.
    ['ремонт при Леон 12, 12500', 'ремонт при Леон 12', 12500],
    ['кухня 1998, 200', 'кухня, 200', 1998],
  ])('still money: "%s"', (line, title, euros) => {
    const parsed = parse(line)
    expect(parsed.title).toBe(title)
    expect(parsed.priceCents).toBe(euros * 100)
  })
})

describe('parseLine: days and hours as people write them', () => {
  const nine = { hour: 9, minute: 0 }
  it.each([
    ['утре 9ч', { date: '2026-10-08', time: nine }],
    ['утре 9 ч.', { date: '2026-10-08', time: nine }],
    ['утре в 9 часа', { date: '2026-10-08', time: nine }],
    ['утре в 9ч', { date: '2026-10-08', time: nine }],
    ['утре от 9:00 часа', { date: '2026-10-08', time: nine }],
    ['в петък 9ч', { date: '2026-10-09', time: nine }],
    ['20.10.2026 г.', { date: '2026-10-20' }],
    ['20.10.2026г', { date: '2026-10-20' }],
    ['20.10.2026 г. в 9 часа', { date: '2026-10-20', time: nine }],
    ['до 20.10.', { date: '2026-10-20' }],
    ['20.10. в 9:00', { date: '2026-10-20', time: nine }],
    ['до 20 октомври 2027 г.', { date: '2027-10-20' }],
    ['до 20 октомври 2027 г. в 9:00 ч', { date: '2027-10-20', time: nine }],
    ['до следващия петък в 9 часа', { date: '2026-10-16', time: nine }],
    ['утре 14.30', { date: '2026-10-08', time: { hour: 14, minute: 30 } }],
    ['утре в 14.30', { date: '2026-10-08', time: { hour: 14, minute: 30 } }],
    ['петък 14.30 ч', { date: '2026-10-09', time: { hour: 14, minute: 30 } }],
    ['20.10 в 14.30', { date: '2026-10-20', time: { hour: 14, minute: 30 } }],
    // Not the date it could be, so the hour: tomorrow is the 8th.
    ['утре 9.10', { date: '2026-10-08', time: { hour: 9, minute: 10 } }],
    ['утре 8.10', { date: '2026-10-08' }],
    ['петък 10.00', { date: '2026-10-09', time: { hour: 10, minute: 0 } }],
    ['в петък 9.10', { date: '2026-10-09' }],
  ])('"%s"', (segment, date) => {
    for (const line of [
      `Иван Петров, шкаф, ${segment}`,
      `Иван Петров, шкаф 950 ${segment}`,
      `Иван Петров, шкаф, ${segment}, 950`,
    ]) {
      const parsed = parse(line)
      expect(parsed.date, line).toEqual(date)
      expect(parsed.title, line).toBe('шкаф')
      expect(parsed.priceCents, line).toBe(line.includes('950') ? 95000 : null)
    }
  })

  it('"14.30" is money without a day word right before it', () => {
    for (const line of ['ключ, 14.30', 'ключ 14.30', 'ключ, утре, 14.30']) {
      expect(parse(line).priceCents, line).toBe(1430)
      expect(parse(line).date?.time, line).toBeUndefined()
    }
    const both = parse('ключ 20.10, 14.30')
    expect(both.priceCents).toBe(1430)
    expect(both.date).toEqual({ date: '2026-10-20' })
  })

  it('an amount after a day word that cannot be an hour stays money', () => {
    for (const [amount, cents] of [
      ['40', 4000],
      ['45.50', 4550],
      ['14.80', 1480],
      ['14.30 €', 1430],
      ['1.200', 120000],
    ] as const) {
      const parsed = parse(`ключ, утре ${amount}`)
      expect(parsed.priceCents, amount).toBe(cents)
      expect(parsed.date, amount).toEqual({ date: '2026-10-08' })
      expect(parsed.title, amount).toBe('ключ')
    }
  })

  it('a weekday with a date keeps the date, not an hour', () => {
    expect(parse('шкаф, петък 23.10').date).toEqual({ date: '2026-10-23' })
  })

  it('a length of work is not an hour', () => {
    expect(parse('монтаж 9ч').date).toBeNull()
    expect(parse('монтаж, утре 2 часа').date?.time).toBeUndefined()
  })
})

describe('parseLine: not paid yet', () => {
  const PHRASES = [
    'не е платено',
    'Не е платено',
    'още не е платено',
    'все още не е платено',
    'не е платено още',
    'не е още платено',
    'не ми е платено',
    'не са платени',
    'не платено',
    'неплатено',
    'неплатена',
    'още неплатено',
    'не е платил',
    'не са платили',
    'не платих',
    'не е платено в брой',
    'не е платено.',
    'не е платено капаро',
    'още не е платено капаро',
    'капаро не е платено',
  ]

  it.each(PHRASES)('"%s" is no payment and no part of the title', (phrase) => {
    for (const line of [
      `ремонт, 60, ${phrase}`,
      `ремонт, ${phrase}, 60`,
      `ремонт 60, ${phrase}`,
      `ремонт 60 ${phrase}`,
      `ремонт 60 ${phrase}, утре`,
      `ремонт 60 ${phrase} утре`,
    ]) {
      const parsed = parse(line)
      expect(parsed.paid, line).toBeNull()
      expect(parsed.depositCents, line).toBeNull()
      expect(parsed.priceCents, line).toBe(6000)
      expect(parsed.title, line).toBe('ремонт')
    }
  })

  it('the amount that is not paid is what the work costs', () => {
    for (const line of [
      'ремонт, не е платено 60',
      'ремонт, 60 не е платено',
      'ремонт неплатено 60',
    ]) {
      const parsed = parse(line)
      expect(parsed.paid, line).toBeNull()
      expect(parsed.priceCents, line).toBe(6000)
      expect(parsed.title, line).toBe('ремонт')
    }
  })

  // [line, title, price, deposit, paid]
  it.each<[string, string, number | null, number | null, number | null]>([
    [
      'кухня 3400, капаро 1000, не е платено 2400',
      'кухня, не е платено 2400',
      3400,
      1000,
      null,
    ],
    [
      'кухня 3400, платено 1000, не е платено 2400',
      'кухня, не е платено 2400',
      3400,
      null,
      1000,
    ],
    [
      'кухня 3400 капаро 1000 не е платено 2400',
      'кухня не е платено 2400',
      3400,
      1000,
      null,
    ],
    [
      'кухня, 3400, капаро 1000 не е платено 2400',
      'кухня, не е платено 2400',
      3400,
      1000,
      null,
    ],
    [
      'кухня, 3400, капаро 1000 неплатени 2400',
      'кухня, неплатени 2400',
      3400,
      1000,
      null,
    ],
    [
      'ремонт 60, 40 платено, 20 не е платено',
      'ремонт, 20 не е платено',
      60,
      null,
      40,
    ],
    [
      'труд 80 платено, части 40 не е платено',
      'труд, части 40 не е платено',
      80,
      null,
      80,
    ],
    ['ремонт 60 платено 40 не е платено', 'ремонт', 60, null, 40],
    ['маса 450 лв 20 не е платено', 'маса 20 не е платено', 450, null, null],
    [
      'монтаж ап. 7 950, не е платено 40',
      'монтаж ап., не е платено 40',
      7950,
      null,
      null,
    ],
    [
      'ремонт, 40 платено, 20 не е платено утре',
      'ремонт, 20 не е платено',
      40,
      null,
      40,
    ],
    [
      'ремонт 60, 40 платено, още 20 не са платени',
      'ремонт, още 20 не са платени',
      60,
      null,
      40,
    ],
    [
      'кухня 3400, не е платено 2400',
      'кухня, не е платено 2400',
      3400,
      null,
      null,
    ],
    ['ремонт, 60 €, платено 40,20 не е платено', 'ремонт', 60, null, 40.2],
    [
      'ремонт, не е платено 60, капаро 20',
      'ремонт, не е платено 60',
      null,
      20,
      null,
    ],
  ])(
    'next to other money it is what remains, and stays in the title: "%s"',
    (line, title, price, deposit, paid) => {
      const cents = (euros: number | null) =>
        euros === null ? null : Math.round(euros * 100)
      const parsed = parse(line)
      expect(parsed.title).toBe(title)
      expect(parsed.priceCents).toBe(cents(price))
      expect(parsed.depositCents).toBe(cents(deposit))
      expect(parsed.paid?.cents ?? null).toBe(cents(paid))
    },
  )

  it.each(['не е платено капаро 20', 'капаро 20 не е платено'])(
    'the amount of an unpaid deposit stays to be seen: "%s"',
    (phrase) => {
      const parsed = parse(`ремонт, 60, ${phrase}`)
      expect(parsed.priceCents).toBe(6000)
      expect(parsed.depositCents).toBeNull()
      expect(parsed.title).toBe(`ремонт, ${phrase}`)
    },
  )

  it.each([
    'не е платено изцяло',
    'клиентът не е платил',
    'остатъкът не е платен',
    'частта не е платена',
    'ще бъде платено',
    'ще бъде платено в брой',
    'трябва да е платено',
    'дали е платено',
  ])('"%s" is no payment, and stays whole in the title', (phrase) => {
    const parsed = parse(`ремонт, 60, ${phrase}`)
    expect(parsed.paid).toBeNull()
    expect(parsed.depositCents).toBeNull()
    expect(parsed.priceCents).toBe(6000)
    expect(parsed.title).toBe(`ремонт, ${phrase}`)
    const owed = parse(`ремонт, ${phrase} 60`)
    expect(owed.paid).toBeNull()
    expect(owed.priceCents).toBe(6000)
  })

  it('"ремонт не е платено" is only about the money', () => {
    expect(parse('ремонт не е платено, 60').title).toBe('ремонт')
  })

  it('"в брой" is then how it will be paid, not that it was', () => {
    expect(parse('ремонт, 60, не е платено, в брой').paid).toBeNull()
    expect(parse('ремонт, 60, в брой, не е платено').paid).toBeNull()
  })

  it('a title that only mentions it stays a title', () => {
    for (const title of ['неплатена реклама', 'печката не работи']) {
      expect(parse(`${title}, 100`).title).toBe(title)
    }
    const paid = parse('печката не работи, 60, платено')
    expect(paid.paid).toEqual({ cents: null })
    expect(paid.title).toBe('печката не работи')
  })

  it('numbers in a list with no spaces are not cents', () => {
    for (const line of ['шкаф,300,2,3', 'шкаф 300,2,утре', 'шкаф,300,20,3'])
      expect(parse(line).priceCents, line).toBe(30000)
    expect(parse('шкаф,1200,50,утре').priceCents).toBe(120050)
  })

  it('a date or a length of time after the phrase is no amount', () => {
    for (const [when, date] of [
      ['15.01.2027', '2027-01-15'],
      ['20.10', '2026-10-20'],
      ['20 октомври', '2026-10-20'],
      ['след 2 седмици', '2026-10-21'],
    ]) {
      for (const said of ['капаро 300 не е платено', 'капаро не е платено']) {
        const parsed = parse(`кухня 950 ${said} ${when}`)
        expect(parsed.date?.date, `${said} ${when}`).toBe(date)
        expect(parsed.depositCents, `${said} ${when}`).toBeNull()
        expect(parsed.priceCents, `${said} ${when}`).toBe(95000)
      }
    }
    expect(parse('кухня, капаро 300 не е платено 2 месеца').depositCents).toBe(
      null,
    )
  })

  it('the amount before a phrase in the middle is the price', () => {
    const parsed = parse('ремонт 60 не е платено изцяло')
    expect(parsed.priceCents).toBe(6000)
    expect(parsed.title).toBe('ремонт не е платено изцяло')
    expect(parsed.paid).toBeNull()
  })
})

describe('parseLine: read as it is typed (D118)', () => {
  const LINES = [
    'Иван Петров, гардероб, 1,200, капаро 300, до 20.10.',
    'Петър 0899 111 222 смяна на брава ет. 3, 450, утре в 9 часа',
    'ремонт, 60, още не е платено капаро 20',
    'кухня 3.400,50 €, платено 1.000 в брой, 20.10.2026 г. в 14.30 ч',
  ]

  it.each(LINES)('every start of "%s" is read', (line) => {
    for (let end = 0; end <= line.length; end++) {
      expect(() => parse(line.slice(0, end))).not.toThrow()
    }
  })

  it('every number typed ends up in a field or in the title', () => {
    const amount = fc.integer({ min: 100, max: 9999 }).map(String)
    const money = fc
      .tuple(amount, fc.constantFrom('', ' €', ' лв'))
      .map((pair) => pair.join(''))
    const phrase = fc.constantFrom(
      ...['капаро', 'аванс', 'платено', 'платих', 'в брой', 'остават'],
      ...['не е платено', 'още не е платено', 'неплатени', 'ще бъде платено'],
      ...['не е платено капаро', 'клиентът не е платил', 'капаро не е платено'],
      ...['шкаф', 'брава ет.', 'Петър', 'Иван Петров', 'утре', 'в петък', '№'],
      ...['0899 111 222', '0888 123 456', '20.10', '5.11', '012'],
    )
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.oneof(phrase, money), fc.constantFrom(' ', ', ')),
          {
            minLength: 1,
            maxLength: 8,
          },
        ),
        (words) => {
          const line = words.map((pair) => pair.join('')).join('')
          // A second phone names a second client, who is offered too.
          fc.pre(line.split(/08\d\d/).length < 3)
          const parsed = parse(line)
          const { client, date } = parsed
          const seen = [
            parsed.title,
            client?.kind === 'new' ? client.name : '',
            // Offered next to the client the phone belongs to.
            parsed.typedName ?? '',
            parsed.phone ?? '',
            date?.time ? `${date.time.hour}.${date.time.minute}` : '',
            date?.date.split('-').reverse().map(Number).join('.') ?? '',
            ...[parsed.priceCents, parsed.depositCents, parsed.paid?.cents].map(
              (cents) =>
                cents ? `${cents / 100} | ${(cents / 100).toFixed(2)}` : '',
            ),
          ].join(' | ')
          // "5 200" can be one amount, so only the digits are looked for.
          const digits = seen.replace(/\s/g, '')
          for (const number of line.match(/\d+(?:\.\d+)?/g) ?? []) {
            expect(digits, line).toContain(number)
          }
        },
      ),
      { numRuns: 1000 },
    )
  })

  it('no line throws, and none makes up money', () => {
    const word = fc.constantFrom(
      ...LINES.flatMap((line) => line.split(/\s+/)),
      ...['не', 'е', 'платено', 'неплатено', 'капаро', 'в', 'брой', 'утре'],
      ...['14.30', '9ч', '1,', ',200', '0888', '+359', '€', '№', '.', ''],
    )
    fc.assert(
      fc.property(
        fc.array(fc.oneof(word, fc.string({ maxLength: 4 })), {
          maxLength: 14,
        }),
        fc.constantFrom(' ', ', ', ',', ''),
        (words, glue) => {
          const line = words.join(glue)
          const parsed = parse(line)
          for (const cents of [
            parsed.priceCents,
            parsed.depositCents,
            parsed.paid?.cents ?? null,
          ]) {
            if (cents !== null) expect(cents).toBeGreaterThanOrEqual(0)
          }
          if (!/\d/.test(line)) expect(parsed.priceCents).toBeNull()
        },
      ),
    )
  })
})

describe('parseLine: services', () => {
  it('a title matching a service brings its price (D6)', () => {
    const parsed = parse('Мария Георгиева, профилактика')
    expect(parsed.service?.id).toBe('service')
    expect(parsed.priceCents).toBeNull()
  })

  it('only an exact service name matches', () => {
    const parsed = parseLine('Мария Георгиева, гардероб', {
      ...ctx,
      services: [
        { id: 'm', name: 'Гардероб, на линеен метър', priceCents: 35000 },
      ],
    })
    expect(parsed.service).toBeNull()
    expect(parsed.title).toBe('гардероб')
  })

  it('a typed price wins over the service price', () => {
    expect(parse('Мария Георгиева, монтаж, 60').priceCents).toBe(6000)
  })
})

describe('exampleLine', () => {
  const settings = {
    services: ctx.services,
    deposits: true,
    flow: 'multi' as const,
  }

  it('is a plain total, like the design doc’s example', () => {
    expect(
      exampleLine({ ...settings, services: [] }, 'Иван Петров', 'гардероб'),
    ).toBe('Иван Петров, гардероб, 950, капаро 300, до петък')
  })

  it('is read back the way it reads', () => {
    const line = exampleLine(
      { services: ctx.services, deposits: true, flow: 'single' },
      'Иван Петров',
    )
    const parsed = parse(line)
    expect(parsed.client).toEqual({ kind: 'existing', id: 'ivan' })
    expect(parsed.title).toBe('профилактика')
    expect(parsed.priceCents).not.toBeNull()
    expect(parsed.depositCents).not.toBeNull()
    expect(parsed.depositCents!).toBeLessThan(parsed.priceCents!)
    expect(parsed.date?.time).toEqual({ hour: 10, minute: 0 })
  })

  it('takes a plain service’s name and price as the total', () => {
    expect(
      exampleLine(
        { services: ctx.services, deposits: false, flow: 'multi' },
        'Иван Петров',
      ),
    ).toBe('Иван Петров, профилактика, 50, до петък')
  })

  it('never teaches a per-metre price as a total', () => {
    const perMetre = [
      { id: 'm', name: 'Кухня, на линеен метър', priceCents: 42000 },
    ]
    const line = exampleLine(
      { services: perMetre, deposits: true, flow: 'multi' },
      'Иван Петров',
      'ремонт',
    )
    expect(line).not.toContain('метър')
    expect(line).not.toContain('420')
    const parsed = parse(line)
    expect(parsed.title).toBe('ремонт')
    expect(parsed.priceCents).toBe(95000)
    expect(parsed.depositCents).toBe(30000)
  })

  it('a deposit is always less than the total', () => {
    for (const priceCents of [1000, 2500, 5000, 30000, 250000]) {
      const line = exampleLine(
        {
          services: [{ id: 's', name: 'Услуга', priceCents }],
          deposits: true,
          flow: 'single',
        },
        'Иван Петров',
      )
      const parsed = parse(line)
      expect(parsed.priceCents, line).toBe(priceCents)
      expect(parsed.depositCents!, line).toBeGreaterThan(0)
      expect(parsed.depositCents!, line).toBeLessThan(priceCents)
    }
  })
})

describe('clientTexts: what to look up for a business with more clients than fit (D133)', () => {
  it.each([
    'Иван Петров, гардероб, 950, капаро 300, до 20.10',
    'ivan petrov, шкаф',
    'мария, ремонт',
    'Мария Георгиева боядисване утре',
    'Хотел Морско око ремонт на врати 300',
    '0888 123 456, профилактика',
    'Иван 0888123456 маса 250',
    'Друг Човек, 0887654321, шкаф',
    'Иван Петров смяна на брава ет. 3, 450',
    'Мария Георгиева плот 2,5 м, 1,200, не е платено',
    'Иван',
  ])('finds the same client as the whole list: "%s"', (line) => {
    const { clients, ...rest } = ctx
    const found = new Map(
      clientTexts(line, rest)
        .flatMap((text) => searchClients(clients, text))
        .map((client) => [client.id, client]),
    )
    const parsed = parseLine(line, { ...rest, clients: [...found.values()] })
    expect(parsed).toEqual(parseLine(line, ctx))
  })

  it('asks for nothing when the line names nobody', () => {
    const { clients, ...rest } = ctx
    expect(clientTexts('', rest)).toEqual([])
    expect(clientTexts('Без клиент, шкаф', rest)).toEqual([])
    expect(clientTexts('утре, 300', rest)).toEqual([])
  })
})
