// What the phone's future screen (#162) decides from the plan and the save state. Pure: the screen draws it.

import { isPristine } from '../features/forecast/planDocument'
import { appliesAtAnotherAge, neverApplies, type BoundDraft, type FlowDraft, type ForecastForm } from '../features/forecast/planModel'
import type { SyncState } from '../features/forecast/planSync'
import { saveStatus } from '../features/forecast/saveText'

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

export interface NoPlan {
  text: string
  action: 'login' | 'recheck' | null
}

/**
 * What to say in place of a result while there is no plan on screen; `null` once there is one. A phone cannot make a plan
 * from nothing, so an untouched form means the saved plan has not arrived or does not exist.
 */
export function noPlan(state: SyncState): NoPlan | null {
  const { link, op, base, locked } = state
  if (!isPristine(state.form)) return null
  const say = (action: NoPlan['action'], text = saveStatus(state).text): NoPlan => ({ text, action })
  if (op) return say(null)
  if (link === 'anon') return say('login', '로그인하면 저장한 인생 계획을 불러옵니다.')
  if (link === 'expired') return say('login')
  if (link === 'offline' || link === 'broken') return say('recheck')
  if (link === 'unchecked' || locked) return say(null)
  return base?.text ? null : say(null, '저장한 인생 계획이 없습니다.')
}
