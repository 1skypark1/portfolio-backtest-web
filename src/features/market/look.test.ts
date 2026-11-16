// Where the colour rules of a period change live: lookClass (summaryModel.ts) is the one place a look becomes a class, look.css holds the
// colours it names, and the 시장 요약 and the table both import that file, so a summary drawn on its own carries them. Source is read raw:
// vitest does not apply CSS, so the import graph and the rule list are the evidence.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { lookClass, type ChangeLook } from './summaryModel'

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')
const lookCss = read('look.css')
const marketCss = read('market.css')
const summaryCss = read('summary.css')
const screenSource = read('MarketScreen.tsx')
const summarySource = read('MarketSummary.tsx')

const LOOKS: ChangeLook[] = ['up', 'down', 'flat', 'rate', 'review', 'none']
/** The classes lookClass can return that are not the app-wide `.tone-*` of src/styles/shell.css. */
const OWN = [...new Set(LOOKS.map(lookClass).filter((c) => !c.startsWith('tone-')))]

describe('the colour rules of a period change', () => {
  it('are in look.css, one rule per class lookClass can return, and in no other style of the market tab', () => {
    expect(OWN.sort()).toEqual(['look-none', 'look-rate', 'look-review'])
    for (const cls of OWN) {
      expect(lookCss.match(new RegExp(`^\\.${cls} \\{`, 'gm'))?.length, `${cls} in look.css`).toBe(1)
      expect(marketCss, `${cls} in market.css`).not.toContain(`.${cls}`)
      expect(summaryCss, `${cls} in summary.css`).not.toContain(`.${cls}`)
    }
  })

  it('are imported by the 시장 요약 itself and by the table, so the summary drawn alone is coloured', () => {
    expect(summarySource).toContain("import './look.css'")
    expect(screenSource).toContain("import './look.css'")
  })

  it('have no second decision in the components: both only write lookClass of the look they were given', () => {
    // A source check, not a proof: it catches a one-line colour branch or a spelled class name, not a branch through a variable. The computed colours are in e2e/market.spec.ts.
    for (const source of [summarySource, screenSource]) {
      expect(source).not.toMatch(/look\s*===\s*'(flat|none|rate|review|up|down)'.*\?/) // no colour branch on a look
      expect(source).not.toMatch(/value\s*===\s*null\s*&&\s*\S*look/) // the dash is not decided apart from changeLook
      expect(source).not.toMatch(/(chg|look)-(-)?(rate|review|none)/) // no class name spelled outside lookClass
    }
    expect(summarySource).toContain('lookClass(entry.look)')
  })
})
