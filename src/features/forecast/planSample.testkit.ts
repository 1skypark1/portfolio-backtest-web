// A made-up plan with every kind of item and something in every field the form can hold.

import { newAsset, newIncome, newExpense, type ForecastForm } from './planModel'

const portfolio = { name: 'made up', weights: { SPY: 60, SGOV: 40 }, rebalance: { kind: 'band' as const, bandPct: 5, policy: 'full' as const }, bounds: { SPY: { maxPct: 70 } } }

export const FULL_FORM: ForecastForm = {
  asOf: '2026-11',
  currentAge: 41,
  currentAgeMonths: 3,
  retirementAge: 57,
  endAge: 92,
  inflationPct: 2.5,
  returnAdjustPct: -1,
  successThresholdPct: 85,
  fiMultiple: 28,
  cashKrw: 1111111,
  cashRatePct: 1.5,
  assets: [
    { ...newAsset([], 'investment'), amountKrw: 222222222, portfolio, costBasisKrw: 111111111 },
    { ...newAsset([], 'pension'), id: 'a2', amountKrw: 33333333, growthKind: 'fixed', ratePct: 3, accessAge: 55, contributionKrw: 444444, contributionGrowthPct: 2, contributionSource: 'employer' },
    { ...newAsset([], 'investment'), id: 'a3', name: 'proxy item', amountKrw: 0, growthKind: 'proxy', proxyId: 'SPY' },
  ],
  surplusAssetId: 'a3',
  monthlyInvestmentKrw: 555555,
  monthlyInvestmentGrowthPct: 3,
  incomes: [
    { ...newIncome([], 'work'), monthlyKrw: 6666666, growthPct: 4 },
    { ...newIncome([], 'pension'), id: 'i2', monthlyKrw: 777777, from: { mode: 'age', age: 65 }, to: { mode: 'age', age: 90 } },
  ],
  expenses: [{ ...newExpense([]), monthlyKrw: 888888, from: { mode: 'retirement', age: null }, to: { mode: 'age', age: null } }],
  tax: { on: true, capitalGainsPct: 20, deductionKrw: 3000000, withholdingPct: 14, pensionPct: 4.4 },
  scenarios: [
    { id: 's1', name: 'made up crash', crashKind: 'historical', at: { mode: 'retirement', age: null }, episode: 'covid', fx: 'flat', dropPct: null, months: null },
    { id: 's2', name: 'typed crash', crashKind: 'custom', at: { mode: 'age', age: 60 }, episode: 'gfc', fx: 'actual', dropPct: 33, months: 9 },
  ],
}
