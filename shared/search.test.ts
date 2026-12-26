import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseLine } from './parse-line'
import {
  asCandidate,
  buildSearchText,
  foldName,
  foldQuery,
  keysMatch,
  nameMatches,
  searchClients,
  similarClients,
  transliterate,
} from './search'
import type { SearchValue } from './search'

const LOCAL_KEYS = '0888123456 888123456 88123456 8123456 123456 23456 3456'
const PHONE_KEYS = `359888123456 ${LOCAL_KEYS}`

describe('transliterate', () => {
  it('folds Cyrillic to Latin', () => {
    expect(transliterate('Иван')).toBe('ivan')
    expect(transliterate('Щастие')).toBe('shtastie')
    expect(transliterate('Ivan')).toBe('ivan')
    expect(transliterate('ѝ')).toBe('i')
  })

  it('never leaves Cyrillic behind', () => {
    fc.assert(
      fc.property(
        fc.string({
          unit: fc
            .integer({ min: 0x20, max: 0x52f })
            .map((code) => String.fromCodePoint(code)),
        }),
        (text) => {
          expect(/\p{Script=Cyrillic}/u.test(transliterate(text))).toBe(false)
        },
      ),
    )
  })
})

describe('buildSearchText', () => {
  it('keeps each folded word once, and plain names plain', () => {
    expect(buildSearchText(['Иван Петров', 'Ivan', undefined])).toBe(
      'ivan petrov',
    )
  })
})

describe('client matching', () => {
  const clients = [
    { id: '1', name: 'Иван Петров', phones: ['+359888123456'] },
    { id: '2', name: 'Христо Иванов', phones: [] },
    { id: '3', name: 'Мария Георгиева', phones: ['+359887654321'] },
  ]

  it('matches Latin and Cyrillic, word starts, any order', () => {
    expect(searchClients(clients, 'iv pet').map((c) => c.id)).toEqual(['1'])
    expect(searchClients(clients, 'Ivan').map((c) => c.id)).toEqual(['1', '2'])
    expect(searchClients(clients, 'xristo').map((c) => c.id)).toEqual(['2'])
    expect(searchClients(clients, 'Петров Иван').map((c) => c.id)).toEqual([
      '1',
    ])
  })

  it('matches a phone typed the local way', () => {
    expect(searchClients(clients, '0888 123').map((c) => c.id)).toEqual(['1'])
    expect(searchClients(clients, '654321').map((c) => c.id)).toEqual(['3'])
  })

  it('needs something to match', () => {
    expect(searchClients(clients, '  ')).toEqual([])
    expect(nameMatches('', 'Иван')).toBe(false)
  })
})

// Stored keys and a folded query match the way Convex search does: every
// query word but the last must equal a key, the last may be a prefix.
const findsIn = (stored: SearchValue[], query: string) => {
  const keys = buildSearchText(stored).split(' ')
  return foldQuery(query).some((variant) => {
    const words = variant.split(' ').filter(Boolean)
    return (
      words.length > 0 &&
      words.every((word, index) =>
        index === words.length - 1
          ? keys.some((key) => key.startsWith(word))
          : keys.includes(word),
      )
    )
  })
}
const finds = (stored: string, query: string) => findsIn([stored], query)

describe('search keys (milestone 8)', () => {
  it('Ivan ↔ Иван', () => {
    expect(finds('Иван Петров', 'Ivan')).toBe(true)
    expect(finds('Ivan Petrov', 'Иван')).toBe(true)
    expect(finds('Иван Петров', 'иван петр')).toBe(true)
  })

  it('CA1234BP ↔ СА 1234 ВР, either way, spaces or not', () => {
    expect(finds('СА 1234 ВР', 'CA1234BP')).toBe(true)
    expect(finds('СА 1234 ВР', 'ca 1234 bp')).toBe(true)
    expect(finds('СА 1234 ВР', 'СА1234ВР')).toBe(true)
    expect(finds('CA1234BP', 'СА 1234 ВР')).toBe(true)
    expect(finds('CA 1234 BP', 'ca1234')).toBe(true)
  })

  it('a phone is found the local way too', () => {
    expect(finds('+359888123456', '0888123456')).toBe(true)
    expect(finds('+359888123456', '888123')).toBe(true)
    expect(finds('+359888123456', '0888')).toBe(true)
  })

  it('keeps keys short enough for Convex (32 bytes)', () => {
    const keys = buildSearchText([
      'Металообработващ цех Петров и синове ЕООД',
    ]).split(' ')
    for (const key of keys)
      expect(new TextEncoder().encode(key).length).toBeLessThanOrEqual(32)
  })
})

describe('name spellings (friction pass)', () => {
  // One Cyrillic name and the Latin spellings people really type for it.
  const SPELLINGS: Array<[string, ...string[]]> = [
    ['Мария', 'Maria', 'Mariya', 'Mariia'],
    ['Николай', 'Nikolai', 'Nikolay'],
    ['Георги', 'Georgi', 'Georgy'],
    ['Йордан', 'Yordan', 'Jordan', 'Iordan'],
    ['Христо', 'Hristo', 'Christo', 'Xristo', 'Khristo'],
    ['Живко', 'Zhivko', 'Jivko'],
    ['Цветан', 'Tsvetan', 'Cvetan', 'Tzvetan'],
    ['Стоян', 'Stoyan', 'Stoian'],
    ['Юлия', 'Yulia', 'Julia', 'Iulia', 'Yuliya'],
    ['Петър', 'Petar', 'Peter', 'Petur', 'Petyr'],
    ['Александър', 'Aleksandar', 'Alexander', 'Aleksandur'],
    ['Любомир', 'Lyubomir', 'Lubomir', 'Liubomir'],
  ]

  it.each(SPELLINGS)('%s is found by every spelling, both ways', (...names) => {
    for (const stored of names) {
      for (const query of names) {
        expect(finds(stored, query), `${query} should find ${stored}`).toBe(
          true,
        )
      }
    }
  })

  it('finds a full name by one Latin spelling, in any order', () => {
    expect(finds('Мария Иванова', 'Maria')).toBe(true)
    expect(finds('Мария Иванова', 'Maria Ivanova')).toBe(true)
    expect(finds('Мария Иванова', 'ivanova maria')).toBe(true)
    expect(finds('Maria Ivanova', 'Мария')).toBe(true)
    expect(finds('Йордан Стоянов', 'Jordan Stoyanov')).toBe(true)
  })

  it('finds a name from its first letters, typed any Latin way', () => {
    expect(finds('Мария', 'Mar')).toBe(true)
    expect(finds('Мария', 'Mari')).toBe(true)
    expect(finds('Мария', 'Mariy')).toBe(true)
    expect(finds('Николай', 'Nikola')).toBe(true)
    expect(finds('Христо', 'Chris')).toBe(true)
    expect(finds('Цветан', 'Cvet')).toBe(true)
    expect(finds('Александър', 'Alexa')).toBe(true)
  })

  it('does not run different names together', () => {
    expect(finds('Иван Петров', 'Maria')).toBe(false)
    expect(finds('Георги', 'Nikolai')).toBe(false)
    expect(finds('Стоян', 'Ivan')).toBe(false)
    expect(finds('Мария', 'Marin')).toBe(false)
    expect(finds('Йордан', 'Zhordan')).toBe(false)
  })

  it('keeps one key per word of a plain name', () => {
    expect(buildSearchText(['Мария Иванова'])).toBe('maria ivanova')
    expect(buildSearchText(['Мария Иванова', 'Maria Ivanova'])).toBe(
      'maria ivanova',
    )
    expect(buildSearchText(['Христо Йорданов'])).toBe('hristo iordanov')
  })

  it('the Clients list and pickers match the same spellings', () => {
    expect(nameMatches('Maria', 'Мария Иванова')).toBe(true)
    expect(nameMatches('Nikolai', 'Николай Стоянов')).toBe(true)
    expect(nameMatches('Alexander', 'Александър Петров')).toBe(true)
    expect(nameMatches('Christo', 'Христо Йорданов')).toBe(true)
    expect(nameMatches('Maria', 'Иван Петров')).toBe(false)
    expect(foldName('Xristo')).toBe(foldName('Христо'))
  })

  it('a name finds its own Latin form and the other way round', () => {
    const cyrillicName = fc
      .array(fc.constantFrom(...'абвгдежзийклмнопрстуфхцчшщъюя'.split('')), {
        minLength: 2,
        maxLength: 12,
      })
      .map((letters) => letters.join(''))
    fc.assert(
      fc.property(
        fc.array(cyrillicName, { minLength: 1, maxLength: 3 }),
        (names) => {
          const cyrillic = names.join(' ')
          const latin = transliterate(cyrillic)
          expect(finds(cyrillic, cyrillic)).toBe(true)
          expect(finds(cyrillic, latin)).toBe(true)
          expect(finds(latin, cyrillic)).toBe(true)
          expect(nameMatches(latin, cyrillic)).toBe(true)
          expect(nameMatches(cyrillic, latin)).toBe(true)
        },
      ),
    )
  })

  it('never makes more than one key per word, and every key fits Convex', () => {
    const letters = 'абвгдежзийклмнопрстуфхцчшщъюяabcdefghijklmnopqrstuvwxyz -'
    fc.assert(
      fc.property(
        fc.string({
          unit: fc.constantFrom(...letters.split('')),
          maxLength: 80,
        }),
        (text) => {
          const keys = buildSearchText([text]).split(' ').filter(Boolean)
          const wordCount = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length
          expect(keys.length).toBeLessThanOrEqual(wordCount)
          for (const key of keys)
            expect(new TextEncoder().encode(key).length).toBeLessThanOrEqual(32)
        },
      ),
    )
  })
})

describe('a half-typed last word', () => {
  // Every start of a stored word that ends like Peter does, but goes on.
  it.each([
    ['Гардероб', 'гардер', 'garder'],
    ['Мерцедес', 'мер', 'mer'],
    ['Вера Колева', 'Вер', 'ver'],
    ['Бургас', 'бур', 'bur'],
    ['Курс по немски', 'кур', 'kur'],
  ])('%s is found by %s and %s', (stored, ...queries) => {
    for (const query of queries) {
      expect(finds(stored, query), query).toBe(true)
      expect(keysMatch(query, buildSearchText([stored])), query).toBe(true)
      expect(nameMatches(query, stored), query).toBe(true)
    }
  })

  it('reads the last word only: the ones before it are whole', () => {
    expect(finds('Иван Вергиев', 'Иван Вер')).toBe(true)
    expect(finds('Петър Вергиев', 'Peter Вер')).toBe(true)
    expect(foldQuery('Peter Вер')).toEqual(['petar ver', 'petar var'])
    expect(nameMatches('Вер Кол', 'Вера Колева')).toBe(false)
  })

  it('still finds the whole word by any spelling of its ending', () => {
    for (const query of ['Peter', 'Petur', 'Petyr', 'Петър', 'Петер']) {
      expect(finds('Петър Колев', query), query).toBe(true)
      expect(nameMatches(query, 'Петър Колев'), query).toBe(true)
    }
    expect(finds('Инженер Колев', 'инженер')).toBe(true)
    expect(finds('Инженер Колев', 'инженер колев')).toBe(true)
  })

  it('adds a search only for a last word it reads two ways', () => {
    expect(foldQuery('гардер')).toEqual(['garder', 'gardar'])
    for (const query of ['гардероб', 'Иван', 'Петър', 'Peter Колев', 'бура'])
      expect(foldQuery(query), query).toHaveLength(1)
  })

  it('every start of a word finds it', () => {
    // Letters whose Latin doesn't join up with the next one's.
    const word = fc
      .array(fc.constantFrom(...'абвгдежзклмнопресуфъ'.split('')), {
        minLength: 2,
        maxLength: 12,
      })
      .map((letters) => letters.join(''))
    fc.assert(
      fc.property(word, fc.nat(11), (stored, cut) => {
        const start = stored.slice(0, cut + 1)
        // As before: "Пете" doesn't find a stored Peter, whose key is "petar".
        fc.pre(!/[еу]$/.test(start) || stored !== `${start}р`)
        expect(finds(stored, start)).toBe(true)
        expect(nameMatches(start, stored)).toBe(true)
      }),
      { numRuns: 1000 },
    )
  })

  it('folds a name as a whole word: "Peter" and "Петър" are one', () => {
    expect(foldName('Peter')).toBe('petar')
    expect(foldName('Вер')).toBe('var')
  })
})

describe('stored keys', () => {
  // The rows on production were keyed with these: another key means a rebuild
  // (`search:rebuildAll`), not a new expected value.
  it.each([
    ['Гардероб', 'garderob'],
    ['Мерцедес', 'mercedes'],
    ['Вера', 'vera'],
    ['Вер', 'var'],
    ['Бургас', 'burgas'],
    ['Бур', 'bar'],
    ['Peter', 'petar'],
    ['Петър', 'petar'],
    ['Petur Petyr', 'petar'],
    ['Alexander', 'aleksandar'],
    ['Инженер Шофьор', 'inzhenar shofior'],
    ['Компютър', 'komputar'],
    ['Христо Йорданов', 'hristo iordanov'],
    ['Цветан Щерев', 'cvetan shterev'],
    ['Юлия Жекова', 'ulia zhekova'],
    ['ул. Шипка 3', 'ul shipka 3 ulshipka3 il ylshipka3'],
    ['СА 1234 ВР', 'sa 1234 vr sa1234vr ca bp ca1234bp'],
    ['Daikin FTXM35R', 'daikin ftksm35r daikinftxm35r'],
    ['+359888123456', PHONE_KEYS],
    ['+359 888 123 456', `359 888 123 456 359888123456 ${LOCAL_KEYS}`],
  ])('%s is stored as %s', (value, keys) => {
    expect(buildSearchText([value])).toBe(keys)
  })
})

describe('phone keys (friction pass)', () => {
  const stored = '+359899314159'

  it('finds a number by its last digits', () => {
    expect(finds(stored, '4159')).toBe(true)
    expect(finds(stored, '14159')).toBe(true)
    expect(finds(stored, '314159')).toBe(true)
    expect(finds(stored, '314 159')).toBe(true)
  })

  it('finds a number by a run from the middle', () => {
    expect(finds('+359887123456', '123456')).toBe(true)
    expect(finds('+359887123456', '8712')).toBe(true)
    expect(finds('+359887123456', '871 234')).toBe(true)
    expect(finds('+359887123456', '1234')).toBe(true)
  })

  it('finds a number without its leading 0, with or without spaces', () => {
    expect(finds(stored, '899314159')).toBe(true)
    expect(finds(stored, '899 314 159')).toBe(true)
    expect(finds('+359876555666', '876555666')).toBe(true)
    expect(finds('+359876555666', '876 555')).toBe(true)
  })

  it('still finds a number from its start, in either form', () => {
    expect(finds(stored, '0899')).toBe(true)
    expect(finds(stored, '0899 314 159')).toBe(true)
    expect(finds(stored, '+359 89 931')).toBe(true)
    expect(finds(stored, '+359899314159')).toBe(true)
    expect(finds(stored, '359 899')).toBe(true)
  })

  it('finds the middle-of-number query from the desktop simulation', () => {
    expect(finds('+359888890123', '888')).toBe(true)
    expect(finds('+359888890123', '+359 88 889 0123')).toBe(true)
    expect(finds('+359888890123', '889 0123')).toBe(true)
    expect(finds('+359888890123', '88 889')).toBe(true)
  })

  it('does not find a number that is not there', () => {
    expect(finds(stored, '4158')).toBe(false)
    expect(finds(stored, '0877')).toBe(false)
    expect(finds(stored, '899314158')).toBe(false)
    expect(finds(stored, '9314158')).toBe(false)
  })

  it('a landline and a foreign number work the same way', () => {
    expect(finds('+35921234567', '4567')).toBe(true)
    expect(finds('+35921234567', '21234567')).toBe(true)
    expect(finds('+35921234567', '02 123 4567')).toBe(true)
    expect(finds('+447911123456', '7911123456')).toBe(true)
    expect(finds('+447911123456', '3456')).toBe(true)
    expect(finds('+447911123456', '+44 7911')).toBe(true)
  })

  it('adds a handful of keys per number, none shorter than 4 digits', () => {
    const keys = buildSearchText([stored]).split(' ')
    // 359…, the local 0… form, and the endings of the 9-digit national number.
    expect(keys.sort()).toEqual(
      [
        '359899314159',
        '0899314159',
        '899314159',
        '99314159',
        '9314159',
        '314159',
        '14159',
        '4159',
      ].sort(),
    )
    expect(buildSearchText(['+35921234567']).split(' ')).toHaveLength(7)
  })

  it('every run of 4 or more digits of a number finds it', () => {
    const mobile = fc
      .tuple(
        fc.constantFrom('87', '88', '89', '98'),
        fc.stringMatching(/^[0-9]{7}$/),
      )
      .map(([prefix, rest]) => `${prefix}${rest}`)
    fc.assert(
      fc.property(
        mobile,
        fc.nat(5),
        fc.integer({ min: 4, max: 9 }),
        (national, start, length) => {
          const run = national.slice(start, start + length)
          fc.pre(run.length >= 4)
          expect(findsIn([`+359${national}`], run)).toBe(true)
          expect(findsIn([`+359${national}`], `0${national}`)).toBe(true)
          expect(findsIn([`+359${national}`], national.slice(-4))).toBe(true)
        },
      ),
    )
  })

  it('keeps the number of keys small, whatever the number', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^\+[1-9][0-9]{9,14}$/), (phone) => {
        const keys = buildSearchText([phone]).split(' ')
        expect(keys.length).toBeLessThanOrEqual(13)
        for (const key of keys) expect(key.length).toBeGreaterThanOrEqual(4)
      }),
    )
  })
})

describe('a phone however it is typed', () => {
  const clients = [
    { id: 'ivan', name: 'Иван Петров', phones: ['+359888123456'] },
    { id: 'maria', name: 'Мария Колева', phones: ['+359887201020'] },
    { id: 'office', name: 'Сервиз', phones: ['+35929876543'] },
    { id: 'uk', name: 'John Smith', phones: ['+447911123456'] },
  ]
  const ids = (query: string) => searchClients(clients, query).map((c) => c.id)
  const inKeys = (query: string) =>
    clients.filter((c) => findsIn(c.phones, query)).map((c) => c.id)

  it.each([
    '0888123456',
    '0888 123 456',
    '0888-123-456',
    '(0888) 123 456',
    '0888.123.456',
    '0888/123-456',
    '888-123-456',
    '+359 888 123 456',
    '+359-888-123-456',
    '+359 (0) 888 123 456',
    '(+359) 888 123 456',
    '00359888123456',
    '00 359 888 123 456',
    '359888123456',
    '359 888 123-456',
  ])('%s finds its client in the lists and in search', (query) => {
    expect(ids(query)).toEqual(['ivan'])
    expect(inKeys(query)).toEqual(['ivan'])
    expect(keysMatch(query, buildSearchText(['+359888123456']))).toBe(true)
  })

  it('finds a landline and a foreign number too', () => {
    for (const query of ['02/987-65-43', '(02) 987 65 43', '02-98-76-543'])
      expect(ids(query), query).toEqual(['office'])
    for (const query of ['00447911123456', '+44 7911-123-456']) {
      expect(ids(query), query).toEqual(['uk'])
      expect(inKeys(query), query).toEqual(['uk'])
    }
  })

  it('finds it while it is still being typed', () => {
    for (const typed of ['0888-123-456', '(0888) 123 456', '00359888123456']) {
      for (let end = 8; end <= typed.length; end++) {
        expect(ids(typed.slice(0, end)), typed.slice(0, end)).toEqual(['ivan'])
      }
    }
  })

  it('a date, hours, a size or a price is not a phone', () => {
    // Each one's digits are in some client's phone.
    const near = [
      ['20.10.2026', '+359882010202', '+359820102026'],
      ['05.10.2026', '+359885102026'],
      ['05/10/26', '+359888510268'],
      ['05.10.', '+359888510268'],
      ['09.00-17.00', '+359889001700'],
      ['2026-10-05', '+359820261005'],
      ['60/80/200', '+359886080200'],
      ['0.60/2.00', '+359888060200'],
      ['1.200.50', '+359888120050'],
      ['+150.50', '+359899150500'],
      ['+150-50', '+359899150500'],
      ['(+120.30)', '+359877120300'],
      ['+20.10', '+359882010202'],
      ['+20.10.2026', '+359820102026'],
      ['+359.88', '+359888120050'],
      ['+1 200.50', '+359888120050'],
      ['00150.50', '+359899150500'],
    ] as const
    for (const [query, phone] of near) {
      const list = [{ id: 'x', name: 'Х', phones: [phone] }]
      expect(searchClients(list, query), query).toEqual([])
    }
  })

  it('searches for short numbers, prices and dates exactly as before', () => {
    expect(foldQuery('350')).toEqual(['350'])
    expect(foldQuery('20.10.2026')).toEqual(['20 10 2026', '20102026'])
    expect(foldQuery('1 200')).toEqual(['1 200', '1200'])
    expect(foldQuery('0012')).toEqual(['0012'])
    expect(ids('35')).toEqual([])
  })

  it('asks once more only for a number typed with 00', () => {
    expect(foldQuery('0888-123-456')).toEqual(['0888 123 456', '0888123456'])
    expect(foldQuery('+359888123456')).toEqual(['359888123456'])
    expect(foldQuery('00359888123456')).toEqual([
      '00359888123456',
      '359888123456',
    ])
  })
})

describe('searchClients and an ending read two ways', () => {
  const named = (...names: string[]) =>
    names.map((name) => ({ id: name, name, phones: [] }))
  const found = (list: string[], query: string, limit?: number) =>
    searchClients(named(...list), query, limit).map((c) => c.name)

  it('puts the whole word first, so "Peter" still means Петър', () => {
    expect(found(['Петерсон', 'Петър Колев'], 'Peter')).toEqual([
      'Петър Колев',
      'Петерсон',
    ])
  })

  it('then the words that go on as typed, before the rest', () => {
    expect(found(['Варбан', 'Варвара', 'Вера'], 'Вер')).toEqual([
      'Вера',
      'Варбан',
      'Варвара',
    ])
    expect(found(['Варбан', 'Варвара', 'Вера'], 'Вер', 1)).toEqual(['Вера'])
  })

  it('leaves every other order alone', () => {
    expect(found(['Иванка', 'Иван'], 'Иван')).toEqual(['Иванка', 'Иван'])
  })
})

describe('"+" and an existing client’s phone', () => {
  const read = (line: string) =>
    parseLine(line, {
      today: '2026-10-07',
      clients: [
        { id: 'peterson', name: 'Петерсон', phones: [] },
        { id: 'petar', name: 'Петър Колев', phones: ['+359888123456'] },
      ],
      services: [],
      noClientName: 'Без клиент',
    }).client

  it.each([
    '0888-123-456',
    '(0888) 123 456',
    '0888.123.456',
    '0888/123-456',
    '+359 888 123 456',
    '00359888123456',
    '359888123456',
  ])('%s picks them, and never makes a second one', (phone) => {
    expect(read(`${phone}, гардероб, 350`)).toEqual({
      kind: 'existing',
      id: 'petar',
    })
  })

  it('a price or a date after a plus picks nobody', () => {
    const clients = [
      { id: 'varban', name: 'Варбан', phones: ['+359899150500'] },
      { id: 'meri', name: 'Мери', phones: ['+359882010202'] },
    ]
    const context = { today: '2026-10-07', clients, services: [] }
    for (const line of ['+150.50, маса', '+20.10, доплащане']) {
      const { client } = parseLine(line, {
        ...context,
        noClientName: 'Без клиент',
      })
      expect(client, line).toBeNull()
    }
  })

  it('a whole name picks who it picked before', () => {
    expect(read('Peter, гардероб, 350')).toEqual({
      kind: 'existing',
      id: 'petar',
    })
  })
})

describe('plain values (addresses)', () => {
  const address = { plain: 'София, кв. Лозенец, ул. Златовръх 12' }

  it('finds a client by a street, a district or a house number', () => {
    expect(findsIn(['Иван Петров', address], 'Златовръх')).toBe(true)
    expect(findsIn(['Иван Петров', address], 'zlatovrah')).toBe(true)
    expect(findsIn(['Иван Петров', address], 'ул. Златовръх 12')).toBe(true)
    expect(findsIn(['Иван Петров', address], 'Lozenets')).toBe(true)
    expect(findsIn(['Иван Петров', address], 'Sofia')).toBe(true)
    expect(findsIn(['Иван Петров', address], 'Златовр')).toBe(true)
    expect(findsIn(['Иван Петров', address], 'Младост')).toBe(false)
  })

  it('reads digits as words only: no plate folds, no spaceless copy', () => {
    expect(buildSearchText([{ plain: 'ул. Златовръх 12' }])).toBe(
      'ul zlatovrah 12',
    )
  })

  it('an empty address adds nothing', () => {
    expect(buildSearchText(['Иван', undefined, { plain: '' }])).toBe('ivan')
  })
})

describe('key limits', () => {
  it('stops at a fixed number of keys, so a long note cannot break the index', () => {
    const note = Array.from({ length: 2000 }, (_, i) => `дума${i}`).join(' ')
    const keys = buildSearchText(['Иван', '+359899314159', note]).split(' ')
    expect(keys.length).toBeLessThanOrEqual(512)
    expect(keys).toContain('ivan')
    expect(keys).toContain('4159')
  })
})

describe('similarClients', () => {
  const clients = [
    { id: 'ivan', name: 'Иван Петров', phones: [] },
    { id: 'maria', name: 'Мария Георгиева', phones: [] },
  ]

  it('finds a name a typo or two away', () => {
    expect(similarClients(clients, 'Иван Петрв').map((c) => c.id)).toEqual([
      'ivan',
    ])
    expect(similarClients(clients, 'Мраия Георгиева').map((c) => c.id)).toEqual(
      ['maria'],
    )
  })

  it('reads a single word against each word of a name', () => {
    expect(similarClients(clients, 'Петрв').map((c) => c.id)).toEqual(['ivan'])
  })

  it('finds nobody for a short name or a different one', () => {
    expect(similarClients(clients, 'Ана')).toEqual([])
    expect(similarClients(clients, 'Петър Колев')).toEqual([])
  })

  it('reads a name as a whole one, whatever its ending', () => {
    const names = [{ id: 'x', name: 'Петерсон', phones: [] }]
    expect(similarClients(names, 'Peter')).toEqual([])
    expect(similarClients(clients, 'Иван Петер')).toEqual([])
  })

  it('lists the closest first, at most three', () => {
    const many = [
      { id: 'd', name: 'Георги Иванова', phones: [] },
      { id: 'c', name: 'Георги Иванво', phones: [] },
      { id: 'b', name: 'Георги Иваноув', phones: [] },
      { id: 'a', name: 'Георги Иванов', phones: [] },
    ]
    const found = similarClients(many, 'Георги Иванво').map((c) => c.id)
    expect(found).toHaveLength(3)
    expect(found[0]).toBe('c')
  })
})

describe('asCandidate', () => {
  it('searches a list row by its first phone, or by name alone', () => {
    expect(
      asCandidate({ _id: 'a', name: 'Иван', phone: '+359888' }),
    ).toMatchObject({
      id: 'a',
      phones: ['+359888'],
    })
    expect(asCandidate({ _id: 'b', name: 'Ана' }).phones).toEqual([])
  })
})

describe('keysMatch', () => {
  const keys = buildSearchText(['Иван Петров', '+359899314159', 'Ремонт'])

  it('needs whole words but for the last term, which is a prefix', () => {
    expect(keysMatch('ivan', keys)).toBe(true)
    expect(keysMatch('iv', keys)).toBe(true)
    expect(keysMatch('иван пе', keys)).toBe(true)
    expect(keysMatch('iv petrov', keys)).toBe(false)
    expect(keysMatch('petrov ivan', keys)).toBe(true)
    expect(keysMatch('ivan nikolov', keys)).toBe(false)
  })

  it('folds the query like the index, and the keys not at all', () => {
    expect(keysMatch('Иван', keys)).toBe(true)
    expect(keysMatch('  ИВАН   ПЕТРОВ ', keys)).toBe(true)
    expect(keysMatch('Mariya', buildSearchText(['Мария']))).toBe(true)
    // Stored keys are taken as they are: an unfolded word isn't a key.
    expect(keysMatch('iv', 'Иван')).toBe(false)
  })

  it('finds a phone by the end of its digits, and by digits typed in groups', () => {
    expect(keysMatch('4159', keys)).toBe(true)
    expect(keysMatch('99314', keys)).toBe(true)
    expect(keysMatch('0899 314', keys)).toBe(true)
    expect(keysMatch('5555', keys)).toBe(false)
  })

  it('matches nothing for an empty query', () => {
    expect(keysMatch('', keys)).toBe(false)
    expect(keysMatch('  ,. ', keys)).toBe(false)
  })

  it('agrees with whole words but the last, a prefix for the last', () => {
    // Letters that the spelling fold leaves alone, so words refold to themselves.
    const word = fc
      .array(fc.constantFrom(...'abdefgmnopqsv'), {
        minLength: 1,
        maxLength: 8,
      })
      .map((letters) => letters.join(''))
    const scenario = fc
      .array(word, { minLength: 1, maxLength: 6 })
      .chain((keyWords) =>
        fc.record({
          keyWords: fc.constant(keyWords),
          terms: fc.array(
            fc.oneof(
              fc.constantFrom(...keyWords),
              fc
                .constantFrom(...keyWords)
                .chain((w) =>
                  fc
                    .integer({ min: 1, max: w.length })
                    .map((n) => w.slice(0, n)),
                ),
              word,
            ),
            { minLength: 1, maxLength: 4 },
          ),
        }),
      )
    fc.assert(
      fc.property(scenario, ({ keyWords, terms }) => {
        const expected =
          terms.slice(0, -1).every((term) => keyWords.includes(term)) &&
          keyWords.some((key) => key.startsWith(terms.at(-1)!))
        expect(keysMatch(terms.join(' '), keyWords.join(' '))).toBe(expected)
      }),
      { numRuns: 500 },
    )
  })
})
