// What the wide screen's scenario comparison says in each of its states: the reason of a failure, the note about the base
// plan, and the figures it keeps.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ChartTheme } from '../../lib/theme'
import { screenText } from '../../test-support/screenText'
import type { ComparedAges, ComparisonView } from './forecastSession'
import { ScenarioPanel } from './ScenarioPanel'

const draw = (view: ComparisonView): string =>
  screenText(renderToString(<ScenarioPanel view={view} unit="real" theme={{ series: [] } as unknown as ChartTheme} />))

const shown = (message: string): string => draw({ state: 'failed', last: null, message })

describe('a failed comparison on the wide screen', () => {
  it('is said without what a browser added', () => {
    expect(shown('계산 워커를 시작하지 못했습니다. (Load failed)')).toContain('계산 워커를 시작하지 못했습니다.')
    expect(shown('계산 워커를 시작하지 못했습니다. (Load failed)')).not.toContain('Load failed')
    expect(shown('Failed to fetch')).toContain('계산하지 못했습니다. 페이지를 새로 고쳐 주세요.')
    expect(shown('Failed to fetch')).not.toContain('Failed to fetch')
  })
})

/** The figures of a base plan with no scenario, which is all the states above the table need. */
const side = { success: { value: 0.5, low: 0.4, high: 0.6 }, retirement: undefined, rows: [{ step: 0, ageMonths: 420, cpi: 1, spendableKrw: { p5: 1, p50: 2, p95: 3 }, netWorthKrw: { p50: 2 } }] }
const last = { result: { base: { main: side, lowered: side }, scenarios: [] }, scenarios: [], plan: { currentAge: 35, retirementAge: 55, endAge: 90 }, searched: false } as unknown as NonNullable<ComparisonView['last']>
const BLOCKED = '기본 계획을 먼저 고쳐야 시나리오를 비교합니다.'

describe('a comparison with figures on the wide screen', () => {
  const failedAges = (message: string | null): ComparedAges => ({ state: 'failed', message })

  it('says why its ages failed, and nothing when the reason is said with the base plan’s', () => {
    const own = draw({ state: 'current', last, ages: failedAges('나이를 세지 못했습니다.') })
    expect(own).toContain('나이를 세지 못했습니다.')
    expect(own).toContain('계산 못함')
    const searchs = draw({ state: 'current', last, ages: failedAges(null) })
    expect(searchs).toContain('계산 못함')
    expect(searchs).not.toContain('나이를 세지 못했습니다.')
    expect(searchs).not.toContain(BLOCKED)
  })

  it('keeps the figures under the reason it failed', () => {
    const text = draw({ state: 'failed', message: '비교하지 못했습니다.', last, ages: failedAges(null) })
    expect(text).toContain('비교하지 못했습니다.')
    expect(text).toContain('성공 확률')
  })

  it('keeps the figures under the note about the base plan', () => {
    const text = draw({ state: 'blocked', last, ages: { state: 'unavailable' } })
    expect(text).toContain(BLOCKED)
    expect(text).toContain('성공 확률')
    expect(text).not.toContain('찾는 중')
  })

  it('says that ages on their way are being looked for', () => {
    expect(draw({ state: 'stale', last, ages: { state: 'computing' } })).toContain('찾는 중')
  })
})
