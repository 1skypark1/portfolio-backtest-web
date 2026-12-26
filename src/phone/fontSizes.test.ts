// The phone has seven text sizes, all in rem (docs/design/phone.md). Any other size in the phone's styles fails here.
// The sizes of the phone's charts are set with the charts (src/components/charts).

import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SEVEN = ['2.5rem', '1.75rem', '1.25rem', '1.0625rem', '0.9375rem', '0.8125rem', '0.6875rem']
const NAMES = /^var\(--(t-(hero|title|head|body|sub|cap|tab)|text-(xs|sm|md|lg|xl|2xl|hero))(, \d+px)?\)$/

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The rules of a shared stylesheet that are the phone's: those whose selector names the phone, and the blocks under one. */
function phoneRules(css: string): string {
  const out: string[] = []
  const open: boolean[] = []
  let text = ''
  for (const char of css) {
    if (char === '{') {
      const selector = text.slice(text.lastIndexOf(';') + 1)
      open.push(Boolean(open.at(-1)) || selector.includes("data-phone='true'"))
      text = ''
    } else if (char === '}') {
      if (open.pop()) out.push(text)
      text = ''
    } else text += char
  }
  return out.join(';\n')
}

const sizesIn = (css: string): string[] => [...css.matchAll(/(?<![-\w])font(?:-size)?\s*:\s*([^;}]+)/g)].map((m) => m[1]!.trim())
const allowed = (value: string): boolean => NAMES.test(value) || value === '0' || value === 'inherit'

const phoneSheets = readdirSync(new URL('.', import.meta.url))
  .filter((file) => file.endsWith('.css') && file !== 'tokens.css')
  .map((file) => [file, read(`./${file}`)] as const)
const shared = ['../components/helpTip.css', '../components/sheet.css', '../styles/app.css', '../styles/shell.css', '../styles/reliability.css', '../styles/explore.css', '../features/account/account.css'].map(
  (file) => [file, phoneRules(read(file))] as const,
)

describe('the phone text sizes (#182)', () => {
  it.each([...phoneSheets, ...shared])('%s uses only the seven', (_file, css) => {
    expect(sizesIn(css).filter((value) => !allowed(value))).toEqual([])
  })

  it('has the seven in the tokens, and no size name that stands for anything else', () => {
    const tokens = read('./tokens.css')
    expect([...tokens.matchAll(/--t-\w+:\s*([^;]+);/g)].map((m) => m[1])).toEqual(SEVEN)
    for (const [, value] of tokens.matchAll(/--text-[\w-]+:\s*([^;]+);/g)) expect(value).toMatch(/^var\(--t-\w+\)$/)
  })
})
