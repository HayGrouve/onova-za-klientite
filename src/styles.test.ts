import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * The line around a field is what shows where to type, so it has to stand out
 * from both sides of it: 3:1 (WCAG 1.4.11), in both themes. Read from the
 * tokens as they are written, so a change of one is measured here.
 */

type Color = { rgb: [number, number, number]; alpha: number }

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')

/** The `--name: oklch(…)` tokens of one theme's block. */
function tokens(selector: ':root' | '.dark') {
  const start = css.indexOf(`\n${selector} {`)
  const block = css.slice(start, css.indexOf('\n}', start))
  return new Map(
    [
      ...block.matchAll(
        /--([\w-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)%)?\)/g,
      ),
    ].map(([, name, l, c, h, alpha]) => [
      name,
      {
        rgb: linearRgb(Number(l), Number(c), Number(h)),
        alpha: alpha ? Number(alpha) / 100 : 1,
      } satisfies Color,
    ]),
  )
}

/** OKLCH to linear sRGB, clipped to what a screen shows. */
function linearRgb(l: number, c: number, h: number): Color['rgb'] {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clip = (value: number) => Math.min(1, Math.max(0, value))
  return [
    clip(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    clip(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    clip(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ]
}

const encode = (v: number) =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
const decode = (v: number) =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4

/** `top` painted over an opaque `under`, mixed as browsers do, in sRGB. */
function over(top: Color, under: Color, opacity = 1): Color {
  const alpha = top.alpha * opacity
  const mix = (i: 0 | 1 | 2) =>
    decode(encode(top.rgb[i]) * alpha + encode(under.rgb[i]) * (1 - alpha))
  return { rgb: [mix(0), mix(1), mix(2)], alpha: 1 }
}

const luminance = ({ rgb: [r, g, b] }: Color) =>
  0.2126 * r + 0.7152 * g + 0.0722 * b

function contrast(a: Color, b: Color) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (light + 0.05) / (dark + 0.05)
}

describe('contrast is measured as WCAG does', () => {
  it('gives the known ends', () => {
    const white: Color = { rgb: [1, 1, 1], alpha: 1 }
    const black: Color = { rgb: [0, 0, 0], alpha: 1 }
    expect(contrast(white, black)).toBeCloseTo(21)
    // #767676, the lightest grey that passes 4.5:1 on white.
    const grey = decode(0x76 / 255)
    expect(contrast({ rgb: [grey, grey, grey], alpha: 1 }, white)).toBeCloseTo(
      4.54,
      2,
    )
  })
})

describe.each([':root', '.dark'] as const)('%s: a field’s border', (theme) => {
  const token = (name: string) => {
    const color = tokens(theme).get(name)
    if (!color) throw new Error(`no --${name} in ${theme}`)
    return color
  }

  // Where fields stand: the page, a card or panel, a sheet or menu.
  it.each(['canvas', 'background', 'card', 'popover'])(
    'stands out from %s around it and from its own fill',
    (surface) => {
      const around = token(surface)
      // `bg-card`, and in dark `bg-input-soft/30` over what is under it.
      const inside =
        theme === '.dark'
          ? over(token('input-soft'), around, 0.3)
          : token('card')
      const border = token('input')
      expect(contrast(over(border, around), around)).toBeGreaterThanOrEqual(3)
      expect(contrast(over(border, inside), inside)).toBeGreaterThanOrEqual(3)
    },
  )
})

it.each(['input', 'textarea', 'native-select', 'input-group'])(
  '%s takes its border from the measured token',
  (name) => {
    const source = readFileSync(
      new URL(`./components/ui/${name}.tsx`, import.meta.url),
      'utf8',
    )
    expect(source).toMatch(/\bborder border-input(?=[\s"])/)
    // The soft shade is for fills: as a border it is far below 3:1.
    expect(source).not.toMatch(/border-input-soft|border-input\//)
  },
)
