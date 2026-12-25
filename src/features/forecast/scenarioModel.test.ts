// The words of the comparison. Every number here is made up.

import { describe, expect, it } from 'vitest'
import type { Scenario, ScenarioRun } from '../../engine/forecastTypes'
import { ageDifferenceText, amountDifferenceText, betterThanBaseNotice, crashText, fxEffects, pointsText } from './scenarioModel'

const run = (main: [number, number], lowered: [number, number] = main): ScenarioRun => {
  const of = ([success, p5]: [number, number]) => ({ success: { value: success }, rows: [{ spendableKrw: { p5: 0 } }, { spendableKrw: { p5 } }] })
  return { status: 'ok', scenarioId: 's1', main: of(main), lowered: of(lowered), warnings: [] } as unknown as ScenarioRun
}

const fall: Scenario = { id: 's1', name: 'x', changes: { crash: { kind: 'custom', at: 'retirement', dropPct: 10, months: 24 } } }
const history: Scenario = { id: 's1', name: 'x', changes: { crash: { kind: 'historical', at: 50, episode: 'gfc', fx: 'flat' } } }

describe('the differences from the base plan', () => {
  it('states probabilities in points, ages in years and amounts with a sign', () => {
    expect([pointsText(0.9, 0.8), pointsText(0.5, 0.75), pointsText(0.8, 0.8), pointsText(0.9002, 0.9)]).toEqual(['+10.0%p', '−25.0%p', '같음', '0.1%p 미만 차이'])
    expect([ageDifferenceText(57, 55), ageDifferenceText(50, 55), ageDifferenceText(55, 55), ageDifferenceText(null, null), ageDifferenceText(null, 55)]).toEqual(['2년 늦음', '5년 빠름', '같음', '같음', '—'])
    expect([amountDifferenceText(3e8, 1e8), amountDifferenceText(1e8, 3e8), amountDifferenceText(1, 1)]).toEqual(['+2억원', '−2억원', '같음'])
  })

  it('says when a crash comes and what it is', () => {
    expect(crashText(fall.changes.crash!)).toBe('은퇴할 때 24개월에 걸쳐 10% 하락')
    expect(crashText(history.changes.crash!)).toBe('50세에 금융위기(2007-11~2009-02), 환율 변화 없음')
  })

  it('reads how much the exchange rate softened a fall', () => {
    const [spy] = fxEffects({ fxChange: 0.5, assets: [{ assetId: 'SPY', usdReturn: -0.5, krwReturn: -0.25 }] })
    expect(spy!.effect).toBeCloseTo(0.25)
  })
})

describe('the notice that a typed fall turned out better than the base plan (10.8 item 4)', () => {
  const base = run([0.8, 100])

  it('speaks for a higher success probability or a higher end-of-plan lower 5 %', () => {
    const told = '이 폭락은 뽑힌 달의 더 큰 하락을 덮어써 기본 계획보다 좋게 나왔습니다'
    expect(betterThanBaseNotice(base, run([0.81, 90]), fall)).toBe(told)
    expect(betterThanBaseNotice(base, run([0.7, 101]), fall)).toBe(told)
    expect(betterThanBaseNotice(base, run([0.8, 100], [0.81, 100]), fall)).toBe(told)
  })

  it('stays quiet when nothing is better', () => {
    expect(betterThanBaseNotice(base, run([0.8, 100]), fall)).toBeNull()
    expect(betterThanBaseNotice(base, run([0.7, 90]), fall)).toBeNull()
  })

  it('does not name a cause when something else changed too, and says nothing of a history', () => {
    const mixed: Scenario = { ...fall, changes: { ...fall.changes, retirementAge: 60 } }
    expect(betterThanBaseNotice(base, run([0.9, 100]), mixed)).toBe('기본 계획보다 좋게 나왔습니다')
    expect(betterThanBaseNotice(base, run([0.9, 100]), history)).toBeNull()
  })
})
