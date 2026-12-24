// What the forecast screen holds and how it becomes a `LifePlan` (docs/CONTRACT.md §10.2). Pure: no clock, no storage.
// The form lives only in React state; nothing here writes it anywhere (the owner's money stays on the screen).

import type { LifePlan } from '../../engine/forecastTypes'
import type { Bounds, RebalanceRule } from '../../engine/types'
import { ruleLabel } from '../../lib/rules'
import { weightText } from '../../lib/format'
import type { PortfolioDraft } from '../../state/types'

/** A lab portfolio as it was when it was chosen: the lab can change afterwards without moving the forecast. */
export interface PortfolioCopy {
  name: string
  weights: Record<string, number>
  rebalance: RebalanceRule
  bounds?: Record<string, Bounds>
}

/** `null` is a field the owner has not filled in. */
export interface ForecastForm {
  currentAge: number | null
  currentAgeMonths: number
  retirementAge: number | null
  endAge: number
  assetKrw: number | null
  monthlySavingKrw: number | null
  monthlyLivingKrw: number | null
  inflationPct: number
  returnAdjustPct: number
  portfolio: PortfolioCopy | null
}

export const EMPTY_FORM: ForecastForm = {
  currentAge: null,
  currentAgeMonths: 0,
  retirementAge: null,
  endAge: 95,
  assetKrw: null,
  monthlySavingKrw: null,
  monthlyLivingKrw: null,
  inflationPct: 2,
  returnAdjustPct: 0,
  portfolio: null,
}

export const FORECAST_OPTIONS = { paths: 5000, seed: 20261224 }

/** Fields only the rule of that kind has; the engine refuses any other key. */
function copyRule(rule: RebalanceRule): RebalanceRule {
  switch (rule.kind) {
    case 'none':
      return { kind: 'none' }
    case 'calendar':
      return { kind: 'calendar', period: rule.period }
    case 'interval':
      return { kind: 'interval', months: rule.months }
    case 'band':
    case 'composite':
      return { kind: rule.kind, bandPct: rule.bandPct, policy: rule.policy }
  }
}

function copyBounds(bounds: Record<string, Bounds>): Record<string, Bounds> {
  return Object.fromEntries(
    Object.entries(bounds).map(([id, { minPct, maxPct }]) => [id, { ...(minPct === undefined ? {} : { minPct }), ...(maxPct === undefined ? {} : { maxPct }) }]),
  )
}

export function copyPortfolio(draft: PortfolioDraft, commonRule: RebalanceRule): PortfolioCopy {
  return {
    name: draft.name,
    weights: Object.fromEntries(draft.assets.map((a) => [a.id, a.weight])),
    rebalance: copyRule(draft.rebalance ?? commonRule),
    ...(draft.bounds && Object.keys(draft.bounds).length > 0 ? { bounds: copyBounds(draft.bounds) } : {}),
  }
}

export function portfolioSummary(copy: PortfolioCopy, tickerOf: (id: string) => string): string {
  const parts = Object.entries(copy.weights)
    .filter(([, weight]) => weight > 0)
    .map(([id, weight]) => `${tickerOf(id)} ${weightText(weight)}%`)
  return `${parts.join(' · ')} · ${ruleLabel(copy.rebalance)}`
}

export type PlanState =
  | { status: 'incomplete'; missing: string[] }
  | { status: 'invalid'; message: string }
  | { status: 'ready'; plan: LifePlan }

/** The plan of a complete and consistent form; `asOf` is the month the amounts are the values of. */
export function buildPlan(form: ForecastForm, asOf: string): PlanState {
  const { currentAge, retirementAge, endAge, assetKrw, monthlySavingKrw, monthlyLivingKrw, portfolio } = form
  const missing = [
    currentAge === null && '지금 나이',
    retirementAge === null && '은퇴 나이',
    assetKrw === null && '투자자산',
    monthlySavingKrw === null && '월 저축액',
    monthlyLivingKrw === null && '은퇴 후 월 생활비',
    portfolio === null && '포트폴리오',
  ].filter((name): name is string => name !== false)
  if (currentAge === null || retirementAge === null || assetKrw === null || monthlySavingKrw === null || monthlyLivingKrw === null || portfolio === null) {
    return { status: 'incomplete', missing }
  }
  if (endAge <= currentAge) return { status: 'invalid', message: '끝 나이는 지금 나이보다 커야 합니다.' }
  if (retirementAge < currentAge || retirementAge > endAge) return { status: 'invalid', message: '은퇴 나이는 지금 나이 이상, 끝 나이 이하여야 합니다.' }
  return {
    status: 'ready',
    plan: {
      kind: 'life-plan',
      schemaVersion: 1,
      asOf,
      currentAge,
      currentAgeMonths: form.currentAgeMonths,
      endAge,
      retirementAge,
      inflationPct: form.inflationPct,
      returnAdjustPct: form.returnAdjustPct,
      // Checked by the engine and used from #132.
      successThresholdPct: 90,
      fiMultiple: 25,
      cash: { amountKrw: 0, annualRatePct: 0 },
      assets: [
        {
          id: 'invest',
          name: portfolio.name,
          kind: 'investment',
          amountKrw: assetKrw,
          growth: { kind: 'portfolio', weights: portfolio.weights, rebalance: portfolio.rebalance, ...(portfolio.bounds ? { bounds: portfolio.bounds } : {}) },
        },
      ],
      incomes: [{ id: 'saving', name: '월 저축', kind: 'work', monthlyKrw: monthlySavingKrw }],
      expenses: [{ id: 'living', name: '은퇴 후 생활비', monthlyKrw: monthlyLivingKrw, from: 'retirement' }],
    },
  }
}

const SEOUL_MONTH = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' })

/** The month in Seoul, `YYYY-MM`: the clock the account screens use. */
export const monthOf = (now: Date): string => SEOUL_MONTH.format(now).slice(0, 7)
