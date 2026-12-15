import { describe, expect, it } from 'vitest'
import {
  changedKeys,
  sameValue,
  takeNewer,
  wouldOverwrite,
} from './newer-version'

describe('sameValue', () => {
  it('ignores key order, and takes missing and null as one', () => {
    expect(sameValue({ a: 1, b: [2] }, { b: [2], a: 1, c: undefined })).toBe(
      true,
    )
    expect(sameValue(undefined, null)).toBe(true)
  })

  it('sees a changed, added or reordered part', () => {
    expect(sameValue([1, 2], [2, 1])).toBe(false)
    expect(sameValue([], {})).toBe(false)
    expect(sameValue({ a: 1 }, { a: 1, b: false })).toBe(false)
    expect(sameValue('', null)).toBe(false)
  })
})

describe('wouldOverwrite', () => {
  const opened = { title: 'Шкаф', notes: 'стара' }

  it('lets a save through when nothing changed meanwhile', () => {
    expect(
      wouldOverwrite(opened, { ...opened }, { title: 'Маса', notes: 'нова' }),
    ).toBe(false)
  })

  it('stops a save over a newer value, even in a field left as it was', () => {
    const now = { title: 'Шкаф', notes: 'нова' }
    expect(wouldOverwrite(opened, now, { ...opened, title: 'Маса' })).toBe(true)
    expect(changedKeys(opened, now)).toEqual(['notes'])
  })

  it('lets a save through when it holds the newer value itself', () => {
    const now = { title: 'Шкаф', notes: 'нова' }
    expect(wouldOverwrite(opened, now, now)).toBe(false)
  })
})

describe('takeNewer', () => {
  it('takes what changed elsewhere and keeps the rest as typed', () => {
    expect(
      takeNewer(
        { title: 'Шкаф', notes: 'стара', address: '' },
        { title: 'Маса', notes: 'моя', address: '' },
        { title: 'Шкаф', notes: 'нова', address: '' },
      ),
    ).toEqual({ title: 'Маса', notes: 'нова', address: '' })
  })

  it('works on extra fields, where a key can come and go', () => {
    expect(
      takeNewer<Record<string, unknown>>(
        { a: 1, b: 2 },
        { a: 1, b: 2, d: 4 },
        { b: 2, c: 3 },
      ),
    ).toEqual({ b: 2, c: 3, d: 4 })
  })
})
