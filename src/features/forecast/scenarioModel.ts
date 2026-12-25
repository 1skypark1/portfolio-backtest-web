// What the comparison of the base plan with its scenarios says, from the engine's result (CONTRACT 10.8, 10.10).

import type { Crash, CrashReturns, ForecastResult, ForecastRun, Scenario, ScenarioRun } from '../../engine/forecastTypes'
import { compactAmount } from '../../lib/format'
import { EPISODES } from './planModel'

/** The last row of a run: the end age. */
export const lastRow = (run: ForecastRun) => run.rows.at(-1)!

/** "+1.2%p", "−3.4%p" or "같음": how far a probability is from the base plan's. */
export function pointsText(value: number, base: number): string {
  const points = (value - base) * 100
  if (value === base) return '같음'
  if (Math.abs(points) < 0.05) return '0.1%p 미만 차이'
  return `${points > 0 ? '+' : '−'}${Math.abs(points).toFixed(1)}%p`
}

/** How far a retirement age is from the base plan's: "2년 늦음", "1년 빠름" or "같음"; "—" when one of them has none. */
export function ageDifferenceText(age: number | null, base: number | null): string {
  if (age === base) return '같음'
  if (age === null || base === null) return '—'
  return age > base ? `${age - base}년 늦음` : `${base - age}년 빠름`
}

/** An amount over or under the base plan's. A difference too small to read is "같음". */
export function amountDifferenceText(value: number, base: number): string {
  const difference = value - base
  if (Math.abs(difference) < 0.5) return '같음'
  return `${difference > 0 ? '+' : ''}${compactAmount(difference, 'KRW')}`
}

/** When a crash comes and what it is, in one line. */
export function crashText(crash: Crash): string {
  const when = crash.at === 'retirement' ? '은퇴할 때' : `${crash.at}세에`
  if (crash.kind === 'custom') return `${when} ${crash.months}개월에 걸쳐 ${crash.dropPct}% 하락`
  const episode = EPISODES.find((e) => e.id === crash.episode)!.label
  return `${when} ${episode}, 환율 ${crash.fx === 'actual' ? '실제대로' : '변화 없음'}`
}

/** What the screen says about every scenario of a typed fall (CONTRACT 10.8 item 4). */
export const CUSTOM_CRASH_NOTE =
  '직접 정한 폭락은 그 기간에 뽑힌 달을 덮어써 오르내림을 없앱니다. 하락률이 작거나 기간이 길면 하위 5% 값과 성공 확률이 기본 계획보다 좋게 나올 수 있습니다.'

/**
 * The notice for a typed fall that shows a better success probability or end-of-plan lower 5 % than the base plan, in either
 * of the two runs on screen; `null` otherwise. The cause is named only when the fall is all that changed.
 */
export function betterThanBaseNotice(base: ScenarioRun, run: ScenarioRun, { changes }: Scenario): string | null {
  if (changes.crash?.kind !== 'custom') return null
  const better = (['main', 'lowered'] as const).some(
    (key) => run[key].success.value > base[key].success.value || lastRow(run[key]).spendableKrw.p5 > lastRow(base[key]).spendableKrw.p5,
  )
  if (!better) return null
  return Object.keys(changes).length === 1
    ? '이 폭락은 뽑힌 달의 더 큰 하락을 덮어써 기본 계획보다 좋게 나왔습니다'
    : '기본 계획보다 좋게 나왔습니다'
}

export interface FxEffect {
  assetId: string
  usdReturn: number
  krwReturn: number
  /** How far the exchange rate moved the won return from the dollar return; positive when a weak won softened the fall. */
  effect: number
}

export const fxEffects = ({ assets }: CrashReturns): FxEffect[] => assets.map((a) => ({ ...a, effect: a.krwReturn - a.usdReturn }))

/** The scenarios of a result beside the ones asked, in the order asked. */
export function scenarioColumns(result: ForecastResult, asked: readonly Scenario[]) {
  return asked.flatMap((scenario, i) => {
    const outcome = result.scenarios[i]
    return outcome ? [{ scenario, outcome }] : []
  })
}
