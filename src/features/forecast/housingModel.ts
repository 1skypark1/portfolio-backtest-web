// Where the household lives, as the screen holds it (CONTRACT 10.9): a list of homes in the order they are lived in. The
// first is the home of today; each later one starts at an age. Pure: no clock, no storage.

import type { Stay } from '../../engine/forecastTypes'
import { compactAmount } from '../../lib/format'

export type HomeKind = Stay['kind']

export const HOME_KINDS: readonly { id: HomeKind; label: string }[] = [
  { id: 'jeonse', label: '전세' },
  { id: 'monthlyRent', label: '월세' },
  { id: 'own', label: '자가' },
]

/** The engine takes at most this many homes. */
export const MAX_STAYS = 10

/**
 * One home. Every kind's fields are kept, so that switching the kind back and forth loses nothing; only the fields of the
 * chosen kind are written. A `null` is a field not filled in.
 */
export interface StayDraft {
  /** For the screen only: the document has a list, not ids. */
  id: string
  /** The age the home is moved into; unused for the first one. */
  from: number | null
  kind: HomeKind
  depositKrw: number | null
  monthlyRentKrw: number | null
  growthPct: number | null
  priceKrw: number | null
  priceGrowthPct: number | null
  acquisitionCostPct: number | null
  holdingCostPct: number | null
  hasLoan: boolean
  loanKrw: number | null
  loanRatePct: number | null
  loanMonths: number | null
}

export function newStay(stays: readonly { id: string }[]): StayDraft {
  const last = stays.reduce((max, { id }) => Math.max(max, Number(id.slice(1)) || 0), 0)
  return {
    id: `h${last + 1}`,
    from: null,
    kind: 'jeonse',
    depositKrw: null,
    monthlyRentKrw: null,
    growthPct: null,
    priceKrw: null,
    priceGrowthPct: null,
    acquisitionCostPct: null,
    holdingCostPct: null,
    hasLoan: false,
    loanKrw: null,
    loanRatePct: null,
    loanMonths: null,
  }
}

export const FIELD_LABEL = {
  from: '이사하는 나이',
  depositKrw: '보증금',
  monthlyRentKrw: '월세',
  priceKrw: '집값',
  acquisitionCostPct: '취득 부대비용',
  holdingCostPct: '보유비용',
  loanKrw: '대출액',
  loanRatePct: '대출 금리',
  loanMonths: '갚는 개월',
} as const

export type StayField = keyof typeof FIELD_LABEL

/** The fields a home cannot be computed without and are still empty. */
export function blankFields(stay: StayDraft, first: boolean): StayField[] {
  const needed: StayField[] = first ? [] : ['from']
  if (stay.kind === 'own') {
    needed.push('priceKrw', ...(first ? [] : (['acquisitionCostPct'] as const)), 'holdingCostPct')
    if (stay.hasLoan) needed.push('loanKrw', 'loanRatePct', 'loanMonths')
  } else {
    needed.push('depositKrw')
    if (stay.kind === 'monthlyRent') needed.push('monthlyRentKrw')
  }
  return needed.filter((field) => stay[field] === null)
}

/** The home of a draft that has no blank field. */
export function stayOf(stay: StayDraft, first: boolean): Stay {
  const from = first ? {} : { from: stay.from! }
  if (stay.kind === 'own') {
    return {
      kind: 'own',
      ...from,
      priceKrw: stay.priceKrw!,
      ...(stay.priceGrowthPct === null ? {} : { priceGrowthPct: stay.priceGrowthPct }),
      // a home already lived in was paid for before the plan
      acquisitionCostPct: first ? 0 : stay.acquisitionCostPct!,
      holdingCostPct: stay.holdingCostPct!,
      ...(stay.hasLoan ? { loan: { amountKrw: stay.loanKrw!, annualRatePct: stay.loanRatePct!, months: stay.loanMonths! } } : {}),
    }
  }
  return {
    kind: stay.kind,
    ...from,
    depositKrw: stay.depositKrw!,
    monthlyRentKrw: stay.kind === 'jeonse' ? 0 : stay.monthlyRentKrw!,
    ...(stay.growthPct === null ? {} : { growthPct: stay.growthPct }),
  }
}

/** One home in a few words, for the comparison of a scenario with the base plan. */
export function stayText(stay: Stay): string {
  const when = stay.from === undefined ? '지금' : `${stay.from}세부터`
  const money = (value: number) => compactAmount(value, 'KRW')
  if (stay.kind !== 'own') {
    return stay.kind === 'jeonse' ? `${when} 전세(보증금 ${money(stay.depositKrw)})` : `${when} 월세(보증금 ${money(stay.depositKrw)}, 월 ${money(stay.monthlyRentKrw)})`
  }
  const loan = stay.loan ? `, 대출 ${money(stay.loan.amountKrw)}` : ''
  const growth = stay.priceGrowthPct === undefined ? '' : `, 집값 상승률 연 ${stay.priceGrowthPct}%`
  return `${when} 자가(집값 ${money(stay.priceKrw)}${loan}${growth})`
}
