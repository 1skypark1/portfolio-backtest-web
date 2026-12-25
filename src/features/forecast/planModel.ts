// What the forecast screen holds and how it becomes a `LifePlan` (docs/CONTRACT.md §10.2). Pure: no clock, no storage.
// The form lives only in React state; nothing here writes it anywhere (the owner's money stays on the screen).
//
// The draft stays close to the shape of the plan (lists of assets, incomes and expenses with ids), because later tickets
// (tax, housing, saving, importing accounts) edit the same lists. A `null` is a field the owner has not filled in.

import type { AgeBound, AssetItem, CrashEpisode, Growth, LifePlan, Scenario } from '../../engine/forecastTypes'
import type { Bounds, RebalanceRule } from '../../engine/types'
import { ruleLabel } from '../../lib/rules'
import { weightText } from '../../lib/format'
import type { PortfolioDraft } from '../../state/types'
import { blankFields, FIELD_LABEL, stayOf, type StayDraft } from './housingModel'

/** A lab portfolio as it was when it was chosen: the lab can change afterwards without moving the forecast. */
export interface PortfolioCopy {
  name: string
  weights: Record<string, number>
  rebalance: RebalanceRule
  bounds?: Record<string, Bounds>
}

/** `none` is "from the start" or "to the end"; `age` takes the number beside it. */
export interface BoundDraft {
  mode: 'none' | 'retirement' | 'age'
  age: number | null
}

export type IncomeKind = 'work' | 'pension' | 'other'

export interface FlowDraft {
  id: string
  name: string
  /** Only an income has a kind that matters; an expense keeps `other`. */
  kind: IncomeKind
  monthlyKrw: number | null
  growthPct: number | null
  from: BoundDraft
  to: BoundDraft
}

export type GrowthKind = Growth['kind']

export interface AssetDraft {
  id: string
  name: string
  kind: 'investment' | 'pension'
  amountKrw: number | null
  growthKind: GrowthKind
  portfolio: PortfolioCopy | null
  proxyId: string | null
  ratePct: number | null
  accessAge: number | null
  /** What an investment cost in total; `null` takes the amount (no gain so far). */
  costBasisKrw: number | null
  contributionKrw: number | null
  contributionGrowthPct: number | null
  contributionSource: 'household' | 'employer'
}

/**
 * A scenario on screen: what it changes of the base plan. A crash at a time, taken from history or typed (CONTRACT 10.8),
 * other homes, or both.
 */
export interface ScenarioDraft {
  id: string
  name: string
  crashOn: boolean
  /** The homes instead of the base plan's; `null` follows the base plan. */
  stays: StayDraft[] | null
  crashKind: 'historical' | 'custom'
  /** `retirement` moves with the retirement; `age` takes the number beside it. */
  at: { mode: 'retirement' | 'age'; age: number | null }
  /** `null` is one a document wrote and this screen cannot read: nothing is computed until one is chosen. */
  episode: CrashEpisode | null
  fx: 'actual' | 'flat'
  dropPct: number | null
  months: number | null
}

/** The base plan and two scenarios are compared side by side (spec decision 10). */
export const MAX_SCENARIOS = 2

/** The months of history each episode replaces (CONTRACT 10.8). */
export const EPISODES: readonly { id: CrashEpisode; label: string }[] = [
  { id: 'dotcom', label: '닷컴(2000-09~2002-09)' },
  { id: 'gfc', label: '금융위기(2007-11~2009-02)' },
  { id: 'covid', label: '코로나(2020-01~2020-03)' },
  { id: 'y2022', label: '2022년(2022-01~2022-09)' },
]

/** The tax settings on screen; off leaves them out of the plan. */
export interface TaxDraft {
  on: boolean
  capitalGainsPct: number | null
  deductionKrw: number | null
  withholdingPct: number | null
  pensionPct: number | null
}

/** The rates of a new plan, with their sources in CONTRACT 10.7 item 7. */
export const DEFAULT_TAX: TaxDraft = { on: true, capitalGainsPct: 22, deductionKrw: 2_500_000, withholdingPct: 15, pensionPct: 5.5 }

export const TAX_HELP = [
  '기본공제, 지방소득세, 연금 원천징수 조문은 2026-12-24에 국가법령정보센터의 현행 조문(시행 2026-07-01)으로 확인했습니다. 양도 22%는 실험실이 쓰는 값이고, 분배금 원천징수 15%는 한미 조세조약의 일반 세율입니다. 모두 고칠 수 있습니다.',
  '해외 주식·ETF 양도차익: 이동평균 원가, 한 해 안에서 통산(손실은 다음 해로 넘기지 않음), 기본공제 250만원(소득세법 제103조 제1항 제2호), 22%(지방소득세 2% 포함, 지방세법 제103조의3 제1항 제12호 나목). 실험실의 한국 세제 추정과 같은 식입니다.',
  '연금계좌에서 연금으로 받을 때: 70세 미만 5%, 70~79세 4%, 80세 이상 3%(소득세법 제129조 제1항 제5호의2)에 지방소득세 10%(지방세법 제103조의13 제1항)를 더해 5.5%, 4.4%, 3.3%입니다. 세율은 하나만 쓰므로 가장 높은 5.5%가 기본입니다.',
  '그 연금소득이 한 해 1,500만원 이하면 분리과세로 끝나고(소득세법 제14조 제3항 제9호 다목), 넘으면 종합과세나 15%(지방소득세를 더하면 16.5%)를 고릅니다(제64조의4). 퇴직금을 연금으로 받는 몫은 세율이 다릅니다(제129조 제1항 제5호의3).',
  '분배금 원천징수(기본 15%)는 분배가 있는 달에 경로에서 뺍니다. 연금 안의 분배에도 같이 뺍니다. 고정 수익률 자산과 현금은 세후 금리를 적으므로 세금이 없습니다.',
  '세금은 판 달에 내고(실제 신고·납부는 다음 해 5월), 첫 해의 공제는 전액 남아 있다고 봅니다.',
]

export const TAX_FIELDS = [
  ['capitalGainsPct', '양도세율'],
  ['deductionKrw', '양도세 기본공제'],
  ['withholdingPct', '분배금 원천징수율'],
  ['pensionPct', '연금 세율'],
] as const

/** The ETF choices for a stand-in, and the names on screen. */
export interface AssetChoice {
  id: string
  ticker: string
}

export const tickerIn = (choices: readonly AssetChoice[]) => (id: string) => choices.find((c) => c.id === id)?.ticker ?? id

export interface ForecastForm {
  /** 'YYYY-MM' the amounts are the values of, as a saved or imported plan says; `null` is the current month. */
  asOf: string | null
  currentAge: number | null
  currentAgeMonths: number
  retirementAge: number | null
  endAge: number
  inflationPct: number
  returnAdjustPct: number
  /** The success rate a retirement age needs to count as possible. */
  successThresholdPct: number
  /** Years of spending in investments that count as financial independence. */
  fiMultiple: number
  cashKrw: number | null
  cashRatePct: number
  assets: AssetDraft[]
  /** The investment the left-over money goes to; `null` is the first one. */
  surplusAssetId: string | null
  /** `null` invests everything that is left. */
  monthlyInvestmentKrw: number | null
  /** `null` rises with prices, like every other rate of increase. */
  monthlyInvestmentGrowthPct: number | null
  incomes: FlowDraft[]
  expenses: FlowDraft[]
  tax: TaxDraft
  /** Where the household lives, in order; empty computes no home. */
  stays: StayDraft[]
  scenarios: ScenarioDraft[]
}

export const FORECAST_OPTIONS = { paths: 5000, seed: 20261224 }

/**
 * Gives ids that are not in `taken` and adds each to it, counting on from the highest ordinary number there. A number too
 * large to count with (an id written by hand) is left out of the counting; `taken` still keeps it from being given.
 */
export function idGiver(prefix: string, taken: Set<string>): () => string {
  let last = 0
  for (const id of taken) {
    const digits = id.startsWith(prefix) ? id.slice(prefix.length) : ''
    if (/^\d{1,9}$/.test(digits)) last = Math.max(last, Number(digits))
  }
  return () => {
    let id: string
    do id = `${prefix}${(last += 1)}`
    while (taken.has(id))
    taken.add(id)
    return id
  }
}

/** Ids are unique within their own list (CONTRACT 10.4). */
export const nextId = (prefix: string, items: readonly { id: string }[]): string => idGiver(prefix, new Set(items.map((item) => item.id)))()

/** A financial-crisis crash at retirement with the real exchange rate (the screen's defaults, CONTRACT 10.2). */
export function newScenario(scenarios: readonly ScenarioDraft[]): ScenarioDraft {
  const id = nextId('s', scenarios)
  return { id, name: `시나리오 ${id.slice(1)}`, crashOn: true, stays: null, crashKind: 'historical', at: { mode: 'retirement', age: null }, episode: 'gfc', fx: 'actual', dropPct: null, months: null }
}

const START: BoundDraft = { mode: 'none', age: null }

export function newAsset(assets: readonly AssetDraft[], kind: AssetDraft['kind']): AssetDraft {
  const id = nextId('a', assets)
  return {
    id,
    name: kind === 'pension' ? '연금자산' : '투자자산',
    kind,
    amountKrw: null,
    growthKind: 'portfolio',
    portfolio: null,
    proxyId: null,
    ratePct: null,
    accessAge: null,
    costBasisKrw: null,
    contributionKrw: null,
    contributionGrowthPct: null,
    contributionSource: 'household',
  }
}

export const DEFAULT_INCOME_NAMES: Record<IncomeKind, string> = { work: '근로소득', pension: '국민연금', other: '그 밖의 소득' }

export function newIncome(incomes: readonly FlowDraft[], kind: IncomeKind = 'other'): FlowDraft {
  return { id: nextId('i', incomes), name: DEFAULT_INCOME_NAMES[kind], kind, monthlyKrw: null, growthPct: null, from: START, to: START }
}

export function newExpense(expenses: readonly FlowDraft[]): FlowDraft {
  return { id: nextId('e', expenses), name: '생활비', kind: 'other', monthlyKrw: null, growthPct: null, from: START, to: START }
}

/** One item of each, so that a first visitor only has to fill in amounts. */
export const EMPTY_FORM: ForecastForm = {
  asOf: null,
  currentAge: null,
  currentAgeMonths: 0,
  retirementAge: null,
  endAge: 95,
  inflationPct: 2,
  returnAdjustPct: 0,
  successThresholdPct: 90,
  fiMultiple: 25,
  cashKrw: 0,
  cashRatePct: 0,
  assets: [newAsset([], 'investment')],
  surplusAssetId: null,
  monthlyInvestmentKrw: null,
  monthlyInvestmentGrowthPct: null,
  incomes: [newIncome([], 'work')],
  expenses: [newExpense([])],
  tax: DEFAULT_TAX,
  stays: [],
  scenarios: [],
}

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

/** The key of one field on screen, so that a reason can be shown where it belongs. */
export const fieldKey = (list: 'asset' | 'income' | 'expense' | 'scenario' | 'stay', id: string, field: string): string => `${list}:${id}:${field}`

export interface Problems {
  /** Reasons that the values on screen cannot be used, by field key. */
  invalid: Record<string, string>
  /** Required fields that are still empty, by field key. */
  blank: Record<string, string>
}

export type PlanState =
  | ({ status: 'incomplete'; missing: string[] } & Problems)
  | ({ status: 'invalid'; message: string } & Problems)
  /** `plan` is the base plan alone; `scenarios` are those filled in enough to be computed beside it. */
  | ({ status: 'ready'; plan: LifePlan; scenarios: Scenario[] } & Problems)

const BLANK = '값을 적어야 계산합니다.'

function boundOf(draft: BoundDraft): AgeBound | undefined {
  if (draft.mode === 'retirement') return 'retirement'
  if (draft.mode === 'age' && draft.age !== null) return draft.age
  return undefined
}

/**
 * Moves a plan's month to `month`: the age moves by the months in between, the amounts stay as typed (the owner is told to
 * check them). The amounts of a saved plan are values of the month it was made in.
 */
export function moveToMonth(form: ForecastForm, month: string): ForecastForm {
  if (form.asOf === null) return form
  const index = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7))
  const later = index(month) - index(form.asOf)
  if (form.currentAge === null || later <= 0) return { ...form, asOf: month }
  const months = form.currentAge * 12 + form.currentAgeMonths + later
  return { ...form, asOf: month, currentAge: Math.floor(months / 12), currentAgeMonths: months % 12 }
}

/** The plan of a complete and consistent form; `asOf` is the month the amounts are the values of. */
export function buildPlan(form: ForecastForm, asOf: string): PlanState {
  const invalid: Record<string, string> = {}
  const blank: Record<string, string> = {}
  const missing: string[] = []
  const messages: string[] = []
  const need = (key: string, label: string) => {
    blank[key] = BLANK
    missing.push(label)
  }
  const refuse = (key: string, label: string, message: string) => {
    invalid[key] = message
    messages.push(`${label}: ${message}`)
  }

  const { currentAge, retirementAge, endAge } = form
  if (currentAge === null) need('currentAge', '지금 나이')
  if (retirementAge === null) need('retirementAge', '은퇴 나이')
  if (currentAge !== null) {
    if (endAge <= currentAge) refuse('endAge', '끝 나이', '끝 나이는 지금 나이보다 커야 합니다.')
    else if (retirementAge !== null && (retirementAge < currentAge || retirementAge > endAge)) {
      refuse('retirementAge', '은퇴 나이', '은퇴 나이는 지금 나이 이상, 끝 나이 이하여야 합니다.')
    }
  }

  if (form.cashKrw === null) need('cash.amountKrw', '현금')

  const assets: AssetItem[] = []
  for (const draft of form.assets) {
    const name = draft.name
    const key = (field: string) => fieldKey('asset', draft.id, field)
    if (draft.amountKrw === null) need(key('amountKrw'), `${name} 금액`)
    let growth: Growth | null = null
    if (draft.growthKind === 'portfolio') {
      if (draft.portfolio === null) need(key('portfolio'), `${name} 포트폴리오`)
      else growth = { kind: 'portfolio', weights: draft.portfolio.weights, rebalance: draft.portfolio.rebalance, ...(draft.portfolio.bounds ? { bounds: draft.portfolio.bounds } : {}) }
    } else if (draft.growthKind === 'proxy') {
      if (draft.proxyId === null) need(key('proxy'), `${name} 대체 ETF`)
      else growth = { kind: 'proxy', assetId: draft.proxyId }
    } else if (draft.ratePct === null) need(key('ratePct'), `${name} 수익률`)
    else growth = { kind: 'fixed', annualRatePct: draft.ratePct }
    if (draft.kind === 'pension' && draft.accessAge === null) need(key('accessAge'), `${name} 꺼낼 수 있는 나이`)
    if (draft.amountKrw === null || growth === null) continue
    const common = { id: draft.id, name, amountKrw: draft.amountKrw, growth }
    if (draft.kind === 'investment') {
      // A fixed rate is after tax and pays none, so its cost basis would say nothing (CONTRACT 10.18 item 22).
      const basis = form.tax.on && draft.growthKind !== 'fixed' ? draft.costBasisKrw : null
      assets.push({ ...common, kind: 'investment', ...(basis === null ? {} : { costBasisKrw: basis }) })
    }
    else if (draft.accessAge !== null) {
      assets.push({
        ...common,
        kind: 'pension',
        accessAge: draft.accessAge,
        ...(draft.contributionKrw
          ? { contribution: { monthlyKrw: draft.contributionKrw, ...(draft.contributionGrowthPct === null ? {} : { growthPct: draft.contributionGrowthPct }), source: draft.contributionSource } }
          : {}),
      })
    }
  }

  const flows = (list: 'income' | 'expense', drafts: readonly FlowDraft[]) =>
    drafts.flatMap((draft) => {
      const key = (field: string) => fieldKey(list, draft.id, field)
      const name = draft.name
      if (draft.monthlyKrw === null) need(key('monthlyKrw'), `${name} 금액`)
      for (const side of ['from', 'to'] as const) {
        if (draft[side].mode === 'age' && draft[side].age === null) need(key(side), `${name} ${side === 'from' ? '시작' : '끝'} 나이`)
      }
      const from = boundOf(draft.from)
      const to = boundOf(draft.to)
      if ((typeof from === 'number' && typeof to === 'number' && to <= from) || (from === 'retirement' && to === 'retirement')) {
        refuse(key('to'), `${name} 끝`, '끝은 시작보다 뒤여야 합니다.')
      }
      if (draft.monthlyKrw === null) return []
      return [
        {
          id: draft.id,
          name,
          monthlyKrw: draft.monthlyKrw,
          ...(draft.growthPct === null ? {} : { growthPct: draft.growthPct }),
          ...(from === undefined ? {} : { from }),
          ...(to === undefined ? {} : { to }),
          ...(list === 'income' ? { kind: draft.kind } : {}),
        },
      ]
    })
  const incomes = flows('income', form.incomes) as LifePlan['incomes']
  const expenses = flows('expense', form.expenses) as LifePlan['expenses']

  if (form.tax.on) {
    for (const [field, label] of TAX_FIELDS) if (form.tax[field] === null) need(`tax.${field}`, label)
  }

  for (const [i, stay] of form.stays.entries()) {
    for (const field of blankFields(stay, i === 0)) need(fieldKey('stay', stay.id, field), `${stayName(i)} ${FIELD_LABEL[field]}`)
  }

  // A scenario with an empty field is left out; it does not hold the base plan back.
  const scenarios: Scenario[] = form.scenarios.flatMap((draft) => {
    const key = (field: string) => fieldKey('scenario', draft.id, field)
    let complete = true
    const blankHere = (field: string) => {
      blank[key(field)] = BLANK
      complete = false
    }
    if (draft.crashOn) {
      if (draft.at.mode === 'age' && draft.at.age === null) blankHere('at')
      if (draft.crashKind === 'historical' && draft.episode === null) blankHere('episode')
      if (draft.crashKind === 'custom') {
        if (draft.dropPct === null) blankHere('dropPct')
        if (draft.months === null) blankHere('months')
      }
    }
    for (const [i, stay] of (draft.stays ?? []).entries()) {
      for (const field of blankFields(stay, i === 0)) blankHere(stayKey(stay, field))
    }
    // one that changes nothing is the base plan again
    if (!complete || (!draft.crashOn && draft.stays === null)) return []
    const changes = {
      ...(draft.crashOn ? { crash: crashOf(draft) } : {}),
      ...(draft.stays === null ? {} : { housing: { stays: draft.stays.map((stay, i) => stayOf(stay, i === 0)) } }),
    }
    return [{ id: draft.id, name: draft.name, changes }]
  })

  const problems = { invalid, blank }
  if (messages.length > 0) return { status: 'invalid', message: messages[0]!, ...problems }
  if (missing.length > 0 || currentAge === null || retirementAge === null || form.cashKrw === null) return { status: 'incomplete', missing, ...problems }

  const surplus = form.assets.find((a) => a.id === form.surplusAssetId && a.kind === 'investment')
  return {
    status: 'ready',
    ...problems,
    scenarios,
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
      successThresholdPct: form.successThresholdPct,
      fiMultiple: form.fiMultiple,
      cash: { amountKrw: form.cashKrw, annualRatePct: form.cashRatePct },
      assets,
      ...(surplus ? { surplusAssetId: surplus.id } : {}),
      ...(form.monthlyInvestmentKrw === null
        ? {}
        : { monthlyInvestment: { amountKrw: form.monthlyInvestmentKrw, ...(form.monthlyInvestmentGrowthPct === null ? {} : { growthPct: form.monthlyInvestmentGrowthPct }) } }),
      incomes,
      expenses,
      ...taxOf(form.tax),
      ...(form.stays.length === 0 ? {} : { housing: { stays: form.stays.map((stay, i) => stayOf(stay, i === 0)) } }),
    },
  }
}

/** The name of the home at a place in the list. */
export const stayName = (index: number): string => (index === 0 ? '지금 사는 곳' : `${index}번째 이사`)

/** The field of a home inside a scenario's card. */
export const stayKey = (stay: Pick<StayDraft, 'id'>, field: string): string => `stay.${stay.id}.${field}`

/** The crash of a draft whose fields are filled in. */
function crashOf({ crashKind, at, episode, fx, dropPct, months }: ScenarioDraft): NonNullable<Scenario['changes']['crash']> {
  const when: AgeBound = at.mode === 'retirement' ? 'retirement' : at.age!
  return crashKind === 'historical' ? { kind: 'historical', at: when, episode: episode!, fx } : { kind: 'custom', at: when, dropPct: dropPct!, months: months! }
}

/** `{}` when tax is off or a rate is missing (the plan is not built then). */
function taxOf({ on, capitalGainsPct, deductionKrw, withholdingPct, pensionPct }: TaxDraft): { tax?: LifePlan['tax'] } {
  if (!on || capitalGainsPct === null || deductionKrw === null || withholdingPct === null || pensionPct === null) return {}
  return { tax: { capitalGainsPct, deductionKrw, withholdingPct, pensionPct } }
}

/** The first step that starts at `age`, for someone `months` old now (CONTRACT 10.5). */
export const firstStepOf = (age: number, months: number): number => 12 * age - months + 1

/**
 * Whether the engine would count the item in no month of the plan (10.4): the range is over already, starts after the end
 * age, or retirement leaves it empty. The contract takes that without complaint, so the screen says it, since a spending
 * left out silently makes the result look better than it is.
 */
export function neverApplies(item: FlowDraft, form: Pick<ForecastForm, 'currentAge' | 'currentAgeMonths' | 'retirementAge' | 'endAge'>): boolean {
  const { currentAge, currentAgeMonths, retirementAge, endAge } = form
  if (currentAge === null || retirementAge === null || endAge === null) return false
  // Two bounds of one kind that are out of order are refused at the field instead.
  const { from, to } = item
  if (from.mode === 'retirement' && to.mode === 'retirement') return false
  if (from.mode === 'age' && to.mode === 'age' && from.age !== null && to.age !== null && to.age <= from.age) return false

  const months = 12 * currentAge + currentAgeMonths
  const retirement = Math.max(1, firstStepOf(retirementAge, months))
  const step = (bound: BoundDraft) => (bound.mode === 'retirement' ? retirement : bound.mode === 'age' && bound.age !== null ? firstStepOf(bound.age, months) : null)
  const first = Math.max(1, step(from) ?? 1)
  let last = Math.min(12 * endAge - months, (step(to) ?? Infinity) - 1)
  if (item.kind === 'work') last = Math.min(last, retirement - 1)
  return 12 * endAge > months && first > last
}

/** Whether another retirement age would count it: the search and the independence milestone move retirement. */
export function appliesAtAnotherAge(item: FlowDraft, form: Pick<ForecastForm, 'currentAge' | 'currentAgeMonths' | 'endAge'>): boolean {
  const { currentAge, endAge } = form
  if (currentAge === null || endAge === null) return false
  for (let retirementAge = currentAge; retirementAge < endAge; retirementAge += 1) {
    if (!neverApplies(item, { ...form, retirementAge })) return true
  }
  return false
}

/** Where the engine's refusal (`assets[1].growth.weights`, `incomes[0].to`) belongs on screen. */
export function failureKey(path: string | null, form: ForecastForm): string | null {
  if (path === null) return null
  const home = /^housing\.stays\[(\d+)\](?:\.(.*))?$/.exec(path)
  if (home) {
    const stay = form.stays[Number(home[1])]
    const rest = home[2] ?? ''
    const field = rest === 'loan.amountKrw' ? 'loanKrw' : rest === 'loan.annualRatePct' ? 'loanRatePct' : rest === 'loan.months' ? 'loanMonths' : rest
    return stay ? fieldKey('stay', stay.id, field) : null
  }
  const item = /^(assets|incomes|expenses)\[(\d+)\](?:\.(.*))?$/.exec(path)
  if (!item) return path
  const [, list, index, rest = ''] = item
  const drafts = list === 'assets' ? form.assets : list === 'incomes' ? form.incomes : form.expenses
  const draft = drafts[Number(index)]
  if (!draft) return null
  const short = list === 'assets' ? 'asset' : list === 'incomes' ? 'income' : 'expense'
  const field = rest.startsWith('growth.weights') || rest.startsWith('growth.rebalance') || rest.startsWith('growth.bounds')
    ? 'portfolio'
    : rest === 'growth.assetId'
      ? 'proxy'
      : rest === 'growth.annualRatePct'
        ? 'ratePct'
        : rest === 'contribution.monthlyKrw'
          ? 'contributionKrw'
          : rest
  return fieldKey(short, draft.id, field)
}

const SEOUL_MONTH = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' })

/** The month in Seoul, `YYYY-MM`: the clock the account screens use. */
export const monthOf = (now: Date): string => SEOUL_MONTH.format(now).slice(0, 7)
