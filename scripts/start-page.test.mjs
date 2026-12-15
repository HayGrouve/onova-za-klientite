import { describe, expect, it } from 'vitest'
import { startPageHtml } from './start-page.mjs'

const SHELL =
  '<!DOCTYPE html><html><head></head><body><section></section></body></html>'

describe('startPageHtml', () => {
  it('writes the heading and the line into the shell', () => {
    const html = startPageHtml(SHELL, { name: 'A & B', line: 'One <line>' })
    expect(html).toContain('>A &#38; B</h1>')
    expect(html).toContain('>One &#60;line&#62;</p>')
    expect(html).toMatch(/<body><main id="start-text".*<\/main><section>/)
  })

  it('fails the build when the shell is not what it knows', () => {
    expect(() =>
      startPageHtml('<html></html>', { name: '', line: '' }),
    ).toThrow(/Start page/)
  })
})
