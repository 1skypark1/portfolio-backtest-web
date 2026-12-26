// The app has seven text sizes, all in rem (docs/design/phone.md), at every width. Any other size in a stylesheet or in
// what a chart or a component writes fails here. Below 13 there is only the tab names' 11 (#189).

import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TEXT_REM } from '../components/charts/textSize'

const SEVEN = ['2.5rem', '1.75rem', '1.25rem', '1.0625rem', '0.9375rem', '0.8125rem', '0.6875rem']
const NAMES = /^var\(--(t-(hero|title|head|body|sub|cap|tab)|text-(xs|sm|md|lg|xl|2xl|hero))(, \d+px)?\)$/

const SRC = new URL('../', import.meta.url)
const files = (pattern: RegExp): string[] => readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((file) => pattern.test(file)).sort()
const read = (path: string): string => readFileSync(new URL(path, SRC), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

const sizesIn = (css: string): string[] => [...css.matchAll(/(?<![-\w])font(?:-size)?\s*:\s*([^;}]+)/g)].map((m) => m[1]!.trim())
const allowed = (value: string): boolean => NAMES.test(value) || value === '0' || value === 'inherit'

/** The sizes a script sets: `fontSize: …` of a chart or a style, and `font-size:` inside a tooltip's HTML. */
const scriptSizes = (code: string): string[] => [
  ...[...code.matchAll(/\bfontSize\s*[:=]\s*((?:textPx\('\w+'\)|'var\(--[\w-]+\)'|[^,;\n)}])+)/g)].map((m) => m[1]!.trim()),
  ...[...code.matchAll(/font-size:\s*(\$\{[^}]*\}(?:px)?|[^;"'`]+)/g)].map((m) => m[1]!.trim()),
]
// `size` is the chart's own name for `phoneFontSize()` (13), `fontSize` the parameter that carries one.
const scriptAllowed = (value: string): boolean => /^(textPx\('(hero|title|head|body|sub|cap)'\)|phoneFontSize\(\)|size|'var\(--text-[\w-]+\)'|\$\{(textPx\('cap'\)|fontSize)\}px|number|phone \? phoneFontSize\(\) : undefined)$/.test(value)

const sheets = files(/\.css$/)
const scripts = files(/(?<!\.test)\.tsx?$/).filter((file) => !file.startsWith('test-support'))

// And three weights (#198): in a stylesheet, in what a chart or a component writes, and no `bolder` of the browser's own
// (styles/app.css gives `b` and `strong` their 600).
const WEIGHTS = /^(400|600|700|normal|bold|inherit)$/
const weightsIn = (css: string): string[] => [...css.matchAll(/(?<![-\w])font-weight\s*:\s*([^;}"'`]+)/g)].map((m) => m[1]!.trim())
/** The weights given to `b` or `strong` as such, by no class or ancestor: the last of these in the cascade wins. */
const boldRules = (): string[] => sheets.flatMap((file) =>
  [...read(file).matchAll(/([^{}]*)\{([^{}]*)\}/g)]
    .filter(([, selector]) => selector!.split(',').some((part) => /^(b|strong)$/.test(part.trim())))
    .flatMap(([, , body]) => weightsIn(body!).map((weight) => `${file}: ${weight}`)),
)
/** A weight written in the `font` shorthand. */
const shorthandWeights = (css: string): string[] => [...css.matchAll(/(?<![-\w])font\s*:\s*([^;}]+)/g)].flatMap((m) => m[1]!.trim().split(/\s+/).filter((word) => /^([1-9]00|[1-9]\d0|bolder|lighter)$/.test(word)))
const scriptWeights = (code: string): string[] => [
  ...[...code.matchAll(/\bfontWeight\s*[:=]\s*\{?\s*((?:'[^']*'|"[^"]*"|[^,;\n)}])+)/g)].map((m) => m[1]!.trim().replace(/^['"]|['"]$/g, '')),
  ...weightsIn(code),
]

describe('the text weights of the app (#198)', () => {
  it.each(sheets)('%s uses only 400, 600 and 700', (file) => {
    expect([...weightsIn(read(file)), ...shorthandWeights(read(file))].filter((value) => !WEIGHTS.test(value))).toEqual([])
  })

  it('uses only the three in what scripts draw', () => {
    expect(scripts.flatMap((file) => scriptWeights(read(file)).filter((value) => !WEIGHTS.test(value)).map((value) => `${file}: ${value}`))).toEqual([])
  })

  it('catches a weight written in a stylesheet or a script', () => {
    expect([...weightsIn('a { font-weight: 620 }'), ...shorthandWeights('a { font: 650 1rem sans-serif }'), ...scriptWeights("x = { fontWeight: 'bolder' }; y = <b style={{ fontWeight: 500 }} />")].filter((value) => !WEIGHTS.test(value))).toEqual(['620', '650', 'bolder', '500'])
  })

  // One rule in every stylesheet, so that the weight it gives is the weight that wins whatever order they load in.
  it('gives b and strong their weight in one place', () => {
    expect(boldRules()).toEqual(['styles/app.css: 600'])
  })
})

describe('the text sizes of the app (#182, #189)', () => {
  it.each(sheets.filter((file) => !file.endsWith('tokens.css')))('%s uses only the seven', (file) => {
    expect(sizesIn(read(file)).filter((value) => !allowed(value))).toEqual([])
  })

  it('uses only the seven in what scripts draw', () => {
    const wrong = scripts.flatMap((file) => scriptSizes(read(file)).filter((value) => !scriptAllowed(value)).map((value) => `${file}: ${value}`))
    expect(wrong).toEqual([])
  })

  it('catches a size written in a script', () => {
    const code = "a = { fontSize: 11 }; b = `<p style=\"font-size:12px\">`; c = { fontSize: wide ? 11 : 10 }"
    expect(scriptSizes(code).filter((value) => !scriptAllowed(value))).toEqual(['11', 'wide ? 11 : 10', '12px'])
  })

  // The phone's "?" is a mark in a 16px ring, not a word to read; from 768 it is 13 like the rest.
  it('writes the 11 only for tab names', () => {
    for (const file of sheets) {
      for (const [, selector, body] of read(file).matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
        if (/var\(--t-tab\)/.test(body!) && !file.endsWith('tokens.css')) expect(`${file} ${selector!.trim()}`).toMatch(/\.tab\b|tabs?__|phtab|data-phone='true'\] \.tip__btn$/)
      }
    }
  })

  it('has the seven in the tokens, the same for the charts, and no size name that stands for anything else', () => {
    const tokens = read('styles/tokens.css')
    expect([...tokens.matchAll(/--t-\w+:\s*([^;]+);/g)].map((m) => m[1])).toEqual(SEVEN)
    expect(Object.values(TEXT_REM).map((rem) => `${rem}rem`)).toEqual(SEVEN)
    for (const [, value] of tokens.matchAll(/--text-[\w-]+:\s*([^;]+);/g)) expect(value).toMatch(/^var\(--t-\w+\)$/)
    for (const file of sheets.filter((name) => !name.endsWith('styles/tokens.css'))) expect(read(file)).not.toMatch(/--(t|text)-[\w-]+\s*:/)
  })
})
