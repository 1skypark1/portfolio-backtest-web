// What the phone's future screen (#162) decides from the plan and the save state. Pure: the screen draws it.

import { isPristine } from '../features/forecast/planDocument'
import type { SearchView } from '../features/forecast/forecastSession'
import { FIELD_LABEL, HOME_KINDS, type StayDraft } from '../features/forecast/housingModel'
import { compactAmount } from '../lib/format'
import { TAX_FIELDS, appliesAtAnotherAge, neverApplies, type AssetDraft, type BoundDraft, type FlowDraft, type ForecastForm, type TaxDraft } from '../features/forecast/planModel'
import type { SyncState } from '../features/forecast/planSync'
import { searchedText } from '../features/forecast/resultModel'
import { PLAN_UNREAD_TEXT, planNeverRead, saveStatus } from '../features/forecast/saveText'

/** The retirement age a step away, or `null` where the plan allows no further one. */
export function steppedAge({ currentAge, retirementAge, endAge }: ForecastForm, delta: -1 | 1): number | null {
  if (currentAge === null) return null
  if (retirementAge === null) return currentAge
  const next = Math.min(endAge, Math.max(currentAge, retirementAge + delta))
  return next === retirementAge ? null : next
}

/** The incomes a phone offers to change; pensions are set on iPad and Mac. */
export const phoneIncomes = (form: ForecastForm): FlowDraft[] => form.incomes.filter((income) => income.kind !== 'pension')

const boundText = (bound: BoundDraft, word: '부터' | '까지'): string =>
  bound.mode === 'retirement' ? `은퇴${word}` : bound.mode === 'age' && bound.age !== null ? `${bound.age}세${word}` : ''

/** When an amount applies; empty for the whole plan. */
export const periodText = ({ from, to }: FlowDraft): string => [boundText(from, '부터'), boundText(to, '까지')].filter(Boolean).join(' ')

export interface UnusedFlow {
  id: string
  name: string
  /** Another retirement age would count it. */
  atAnotherAge: boolean
}

/** The incomes and expenses that no month of the plan counts, which would otherwise be left out in silence. */
export function unusedFlows(form: ForecastForm): UnusedFlow[] {
  return [...form.incomes, ...form.expenses]
    .filter((flow) => neverApplies(flow, form))
    .map((flow) => ({ id: flow.id, name: flow.name, atAnotherAge: appliesAtAnotherAge(flow, form) }))
}

/** What the result includes that the phone has no control for. */
export function hiddenConditions({ returnAdjustPct, tax, stays }: ForecastForm): string[] {
  const out: string[] = []
  if (returnAdjustPct !== 0) out.push(`기대수익률 ${returnAdjustPct > 0 ? '+' : '−'}${Math.abs(returnAdjustPct)}%p 조정`)
  if (!tax.on) out.push('세금 계산 끔')
  if (stays.length > 0) out.push(`집 ${stays.length}곳`)
  return out
}

/**
 * What the first card writes for one of the two runs of the search of the ages: a word short enough to stay on one line,
 * and the sentence a screen reader gets.
 */
export function answerWords(search: SearchView, which: 'main' | 'lowered'): { short: string; full: string } {
  const full = searchedText(search, which)
  if (search.state === 'failed' || search.state === 'unavailable') return { short: '계산 못 함', full }
  if (search.state === 'computing') return { short: full, full }
  const found = search.last[which]
  if (found.earliestAge === null) return { short: '없음', full }
  return { short: found.earliestAge === search.last.plan.currentAge ? '지금 가능' : full, full }
}

export interface NoPlan {
  text: string
  /** `retry`: the Mac was not reached. `recheck`: it answered, with a file it cannot read. */
  action: 'login' | 'retry' | 'recheck' | null
  /** The saved plan is being checked or read: something is on its way. */
  busy?: boolean
}

/**
 * What to say in place of a result while there is no plan on screen; `null` once there is one. A phone cannot make a plan
 * from nothing, so an untouched form means the saved plan has not arrived or does not exist.
 */
export function noPlan(state: SyncState): NoPlan | null {
  const { link, op, base, locked } = state
  if (!isPristine(state.form)) return null
  const say = (action: NoPlan['action'], text = saveStatus(state).text): NoPlan => ({ text, action })
  const waiting = (): NoPlan => ({ ...say(null), busy: true })
  if (op) return waiting()
  if (link === 'anon') return say('login', '로그인하면 저장한 인생 계획을 불러옵니다.')
  // There is no input on a phone without a plan, so the save area's words about it do not fit.
  if (link === 'expired') return state.wipes > 0 ? say('login') : say('login', '로그인이 끝났습니다. 로그인하면 저장한 인생 계획을 불러옵니다.')
  if (link === 'offline') return say('retry', planNeverRead(state) ? PLAN_UNREAD_TEXT : 'Mac에 연결하지 못했습니다.')
  if (link === 'broken') return say('recheck')
  if (link === 'unchecked') return waiting()
  if (locked) return say(null)
  return base?.text ? null : say(null, '저장한 인생 계획이 없습니다.')
}

const won = (value: number | null): string => (value === null ? '비어 있음' : compactAmount(value, 'KRW'))
const pct = (value: number | null): string => (value === null ? '비어 있음' : `${value}%`)
const yearly = (value: number | null): string => (value === null ? '물가만큼' : `연 ${value}%`)

/** Everything a home counts with, in words: the phone only reads them. */
export function stayWords(stay: StayDraft, first: boolean): string {
  const kind = HOME_KINDS.find((k) => k.id === stay.kind)!.label
  const when = first ? '지금' : stay.from === null ? '이사하는 나이 비어 있음' : `${stay.from}세부터`
  if (stay.kind !== 'own') {
    const rent = stay.kind === 'monthlyRent' ? [`${FIELD_LABEL.monthlyRentKrw} ${won(stay.monthlyRentKrw)}`] : []
    return [when, kind, `${FIELD_LABEL.depositKrw} ${won(stay.depositKrw)}`, ...rent, `인상 ${yearly(stay.growthPct)}`].join(' · ')
  }
  const loan = stay.hasLoan ? `대출 ${won(stay.loanKrw)}(연 ${pct(stay.loanRatePct)}, ${stay.loanMonths === null ? '개월 비어 있음' : `${stay.loanMonths}개월`})` : '대출 없음'
  // The home of today is already owned, so it has no cost of being bought.
  const acquisition = first ? [] : [`${FIELD_LABEL.acquisitionCostPct} ${pct(stay.acquisitionCostPct)}`]
  return [when, kind, `${FIELD_LABEL.priceKrw} ${won(stay.priceKrw)}`, `상승률 ${yearly(stay.priceGrowthPct)}`, ...acquisition, `${FIELD_LABEL.holdingCostPct} ${pct(stay.holdingCostPct)}`, loan].join(' · ')
}

/** The rates the tax is counted with. */
export function taxWords(tax: TaxDraft): string {
  if (!tax.on) return '계산하지 않음'
  return ['계산함(추정)', ...TAX_FIELDS.map(([key, label]) => `${label} ${key === 'deductionKrw' ? won(tax[key]) : pct(tax[key])}`)].join(' · ')
}

/** What was paid for an investment, said only where it is counted: a fixed rate is after tax and pays none. */
export function paidForText(asset: AssetDraft, taxed: boolean): string {
  if (!taxed || asset.growthKind === 'fixed') return ''
  return `취득가 합 ${asset.costBasisKrw === null ? '지금 금액과 같음' : compactAmount(asset.costBasisKrw, 'KRW')}`
}
