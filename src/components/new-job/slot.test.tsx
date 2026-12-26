import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { m } from '#/paraglide/messages.js'
import { Slot } from './slot'

it('names the fix button by what is read on it, the value included', () => {
  const html = renderToStaticMarkup(
    <Slot label="Price" show="120" value="120 EUR" onFix={() => {}} />,
  )
  // A name of its own would hide the value from someone who asks for it by voice.
  expect(html).not.toContain('aria-label=')
  expect(html.replace(/<[^>]+>/g, '|')).toMatch(
    new RegExp(`${m.new_fix()}: \\|+Price\\|+120 EUR`),
  )
})
