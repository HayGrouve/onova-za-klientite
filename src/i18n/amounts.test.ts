import { describe, expect, it } from 'vitest'
import { formatCount, formatSize } from './amounts'

const plain = (text: string) => text.replace(/\s/g, ' ')

describe('amounts as people read them', () => {
  it.each([
    [0, '0'],
    [999, '999'],
    [20_000, '20 000'],
    [19_999, '19 999'],
  ])('%d clients', (value, text) => {
    expect(plain(formatCount(value))).toBe(text)
  })

  it.each([
    [0, '0 KB'],
    [1, '1 KB'],
    [340 * 1024, '340 KB'],
    [12.5 * 1024 ** 2, '12,5 MB'],
    [1024 ** 3, '1 GB'],
    [1.25 * 1024 ** 3, '1,3 GB'],
  ])('%d bytes', (value, text) => {
    expect(plain(formatSize(value))).toBe(text)
  })
})
