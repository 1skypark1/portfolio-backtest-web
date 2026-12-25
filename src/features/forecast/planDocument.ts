// The saved life plan (docs/CONTRACT.md §10.16): the gateway file and the export file hold the `LifePlan` JSON itself, so
// this module writes it from the screen's form, complete or not (§10.16 6), and reads it back. Pure: no clock, no storage.
//
// Reading never loses a value silently:
// - not a life plan, or a newer version: not opened (§10.16 4 and 5);
// - a key the form cannot hold (an unknown key, a scenario that changes something else than a crash or the homes, or
//   more scenarios than the screen compares): not opened, because the next save would drop it;
// - a wrong value in a known field: opened, the cell left empty (or at its default) and named by its path.
// A path is made of the contract's field names and list numbers only, never of anything the document wrote.

import type { Bounds, RebalanceRule } from '../../engine/types'
import {
  DEFAULT_INCOME_NAMES,
  DEFAULT_TAX,
  EMPTY_FORM,
  EPISODES,
  idGiver,
  MAX_SCENARIOS,
  newAsset,
  newScenario,
  TAX_FIELDS,
  type AssetDraft,
  type BoundDraft,
  type FlowDraft,
  type ForecastForm,
  type IncomeKind,
  type PortfolioCopy,
  type ScenarioDraft,
  type TaxDraft,
} from './planModel'
import { HOME_KINDS, MAX_STAYS, newStay, type StayDraft } from './housingModel'

export const SCHEMA_VERSION = 1

/** The largest plan the gateway takes (§8.12 W8); a larger file is not read. */
export const MAX_PLAN_BYTES = 32 * 1024

export const isTooLarge = (text: string): boolean => new TextEncoder().encode(text).length > MAX_PLAN_BYTES

/** A portfolio's name is not part of the document, so a loaded one is called this. */
export const LOADED_PORTFOLIO_NAME = '저장한 비중'

export type Refusal = 'not-a-plan' | 'newer' | 'unsupported' | 'too-large'

export type ReadOutcome = { kind: 'form'; form: ForecastForm; paths: string[] } | { kind: 'refused'; reason: Refusal; paths: string[] }

// ------------------------------------------------------------------------------------------------------- writing

type Obj = Record<string, unknown>

const TAX_KEYS = TAX_FIELDS.map(([key]) => key)

/** `undefined` fields are left out by `JSON.stringify`; a `null` here is written. */
const present = <T>(value: T | null): T | undefined => (value === null ? undefined : value)

function boundOf(bound: BoundDraft): unknown {
  if (bound.mode === 'none') return undefined
  if (bound.mode === 'retirement') return 'retirement'
  // "an age, not typed yet" has no other way to be written; the engine never gets such a plan
  return bound.age
}

function growthOf(asset: AssetDraft): Obj {
  if (asset.growthKind === 'proxy') return { kind: 'proxy', assetId: present(asset.proxyId) }
  if (asset.growthKind === 'fixed') return { kind: 'fixed', annualRatePct: present(asset.ratePct) }
  const copy = asset.portfolio
  return { kind: 'portfolio', weights: copy?.weights, rebalance: copy?.rebalance, bounds: copy?.bounds }
}

function assetOf(asset: AssetDraft): Obj {
  const common = { id: asset.id, name: asset.name, kind: asset.kind, amountKrw: present(asset.amountKrw), growth: growthOf(asset) }
  // written with tax off too: it is what was typed, and tax can be switched on again
  if (asset.kind === 'investment') return { ...common, costBasisKrw: present(asset.costBasisKrw) }
  return {
    ...common,
    accessAge: present(asset.accessAge),
    contribution:
      asset.contributionKrw === null
        ? undefined
        : { monthlyKrw: asset.contributionKrw, growthPct: present(asset.contributionGrowthPct), source: asset.contributionSource },
  }
}

function flowOf(flow: FlowDraft, kind: IncomeKind | undefined): Obj {
  return {
    id: flow.id,
    name: flow.name,
    kind,
    monthlyKrw: present(flow.monthlyKrw),
    growthPct: present(flow.growthPct),
    from: boundOf(flow.from),
    to: boundOf(flow.to),
  }
}

/** A home writes only the fields of its own kind. */
function stayDocument(stay: StayDraft, first: boolean): Obj {
  const from = first ? undefined : present(stay.from)
  if (stay.kind === 'own') {
    return {
      kind: stay.kind,
      from,
      priceKrw: present(stay.priceKrw),
      priceGrowthPct: present(stay.priceGrowthPct),
      acquisitionCostPct: first ? 0 : present(stay.acquisitionCostPct),
      holdingCostPct: present(stay.holdingCostPct),
      loan: stay.hasLoan ? { amountKrw: present(stay.loanKrw), annualRatePct: present(stay.loanRatePct), months: present(stay.loanMonths) } : undefined,
    }
  }
  return {
    kind: stay.kind,
    from,
    depositKrw: present(stay.depositKrw),
    monthlyRentKrw: stay.kind === 'jeonse' ? 0 : present(stay.monthlyRentKrw),
    growthPct: present(stay.growthPct),
  }
}

/** No home is no key, as in every document written before there were homes. */
const housingOf = (stays: readonly StayDraft[]): Obj | undefined => (stays.length === 0 ? undefined : { stays: stays.map((stay, i) => stayDocument(stay, i === 0)) })

/** A crash writes only the fields of its own kind; "an age, not typed yet" is written as `null`, as a bound is. */
function scenarioOf(draft: ScenarioDraft): Obj {
  const at = draft.at.mode === 'retirement' ? 'retirement' : draft.at.age
  const crash =
    draft.crashKind === 'historical'
      ? { kind: 'historical', at, episode: present(draft.episode), fx: draft.fx }
      : { kind: 'custom', at, dropPct: present(draft.dropPct), months: present(draft.months) }
  return { id: draft.id, name: draft.name, changes: { crash: draft.crashOn ? crash : undefined, housing: draft.stays === null ? undefined : housingOf(draft.stays) } }
}

/** Tax off is a plan without `tax` (10.4); the rates behind a switch that is off are not part of the plan. */
function taxBlock(tax: TaxDraft): Obj | undefined {
  if (!tax.on) return undefined
  return Object.fromEntries(TAX_KEYS.map((key) => [key, present(tax[key])]))
}

/** The text that is saved and compared: the same form always gives the same text. `month` is the month of a new plan. */
export function documentText(form: ForecastForm, month: string): string {
  const surplus = form.assets.find((a) => a.id === form.surplusAssetId && a.kind === 'investment')
  return JSON.stringify({
    kind: 'life-plan',
    schemaVersion: SCHEMA_VERSION,
    asOf: form.asOf ?? month,
    currentAge: present(form.currentAge),
    currentAgeMonths: form.currentAgeMonths,
    endAge: form.endAge,
    retirementAge: present(form.retirementAge),
    inflationPct: form.inflationPct,
    returnAdjustPct: form.returnAdjustPct,
    successThresholdPct: form.successThresholdPct,
    fiMultiple: form.fiMultiple,
    cash: { amountKrw: present(form.cashKrw), annualRatePct: form.cashRatePct },
    assets: form.assets.map(assetOf),
    surplusAssetId: surplus?.id,
    monthlyInvestment:
      form.monthlyInvestmentKrw === null ? undefined : { amountKrw: form.monthlyInvestmentKrw, growthPct: present(form.monthlyInvestmentGrowthPct) },
    incomes: form.incomes.map((i) => flowOf(i, i.kind)),
    expenses: form.expenses.map((e) => flowOf(e, undefined)),
    tax: taxBlock(form.tax),
    housing: housingOf(form.stays),
    // no scenario is no key, as in every document written before there were scenarios
    scenarios: form.scenarios.length === 0 ? undefined : form.scenarios.map(scenarioOf),
  })
}

const EMPTY_TEXT = documentText({ ...EMPTY_FORM, asOf: null }, '')

/** Nothing has been typed: loading over such a form loses nothing. */
export const isPristine = (form: ForecastForm): boolean => documentText({ ...form, asOf: null }, '') === EMPTY_TEXT

const SEOUL_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })

/** `.gitignore` blocks `pbl-life-plan*.json` (§8.12 W8): do not rename. */
export const exportFilename = (now: Date): string => `pbl-life-plan-${SEOUL_DAY.format(now)}.json`

// ------------------------------------------------------------------------------------------------------- reading

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)

const ROOT_KEYS = [
  'kind', 'schemaVersion', 'asOf', 'currentAge', 'currentAgeMonths', 'endAge', 'retirementAge', 'inflationPct',
  'returnAdjustPct', 'successThresholdPct', 'fiMultiple', 'cash', 'assets', 'surplusAssetId', 'monthlyInvestment',
  'incomes', 'expenses', 'tax', 'housing', 'scenarios',
]
const COMMON_ASSET_KEYS = ['id', 'name', 'kind', 'amountKrw', 'growth']
const ASSET_KEYS = [...COMMON_ASSET_KEYS, 'costBasisKrw']
const PENSION_KEYS = [...COMMON_ASSET_KEYS, 'accessAge', 'contribution']
const GROWTH_KEYS: Record<AssetDraft['growthKind'], string[]> = {
  portfolio: ['kind', 'weights', 'rebalance', 'bounds'],
  proxy: ['kind', 'assetId'],
  fixed: ['kind', 'annualRatePct'],
}
const INCOME_KEYS = ['id', 'name', 'kind', 'monthlyKrw', 'growthPct', 'from', 'to']
const EXPENSE_KEYS = INCOME_KEYS.filter((k) => k !== 'kind')
const MONTH = /^(20\d\d|2100)-(0[1-9]|1[0-2])$/
const ID = /^[A-Za-z0-9_-]{1,64}$/

interface Reader {
  /** Cells whose value could not be used. */
  wrong: string[]
  /** Keys the form cannot hold. */
  unheld: string[]
}

const at = (path: string, key: string) => (path === '' ? key : `${path}.${key}`)

/** The object at `path`, after noting every key the form has no place for. Anything else is a wrong value. */
function object(r: Reader, value: unknown, path: string, keys: readonly string[]): Obj | null {
  if (!isObj(value)) {
    r.wrong.push(path)
    return null
  }
  if (Object.keys(value).some((key) => !keys.includes(key))) r.unheld.push(path === '' ? '문서' : path)
  return value
}

/** A number that may be left empty: absent is empty, anything but a finite number is a wrong value. */
function maybeNumber(r: Reader, o: Obj, path: string, key: string): number | null {
  if (!(key in o)) return null
  const v = o[key]
  if (typeof v === 'number' && Number.isFinite(v)) return v
  r.wrong.push(at(path, key))
  return null
}

/** A number the form cannot be without. */
function number(r: Reader, o: Obj, path: string, key: string, fallback: number): number {
  const v = o[key]
  if (typeof v === 'number' && Number.isFinite(v)) return v
  r.wrong.push(at(path, key))
  return fallback
}

function text(r: Reader, o: Obj, path: string, key: string): string {
  const v = o[key]
  if (typeof v === 'string') return v
  r.wrong.push(at(path, key))
  return ''
}

function oneOf<T extends string>(r: Reader, o: Obj, path: string, key: string, allowed: readonly T[], fallback: T): T {
  const v = o[key]
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T
  r.wrong.push(at(path, key))
  return fallback
}

function bound(r: Reader, o: Obj, path: string, key: 'from' | 'to'): BoundDraft {
  if (!(key in o)) return { mode: 'none', age: null }
  const v = o[key]
  if (v === 'retirement') return { mode: 'retirement', age: null }
  if (v === null) return { mode: 'age', age: null }
  if (typeof v === 'number' && Number.isFinite(v)) return { mode: 'age', age: v }
  r.wrong.push(at(path, key))
  return { mode: 'age', age: null }
}

/** `named` are ids the document uses outside the list, which a given id must not take either. */
function list<T extends { id: string }>(r: Reader, root: Obj, key: string, prefix: string, read: (value: unknown, path: string) => T | null, named: unknown[] = []): T[] {
  const value = root[key]
  if (!Array.isArray(value)) {
    r.wrong.push(key)
    return []
  }
  const written = [...named, ...value.map((entry: unknown) => (isObj(entry) ? entry.id : undefined))]
  const give = idGiver(prefix, new Set(written.filter((id): id is string => typeof id === 'string')))
  const used = new Set<string>()
  const items: T[] = []
  value.forEach((entry, index) => {
    const path = `${key}[${index}]`
    const item = read(entry, path)
    if (!item) return
    // The form edits by id, so each item needs one of its own.
    if (!ID.test(item.id) || used.has(item.id)) {
      r.wrong.push(`${path}.id`)
      item.id = give()
    }
    used.add(item.id)
    items.push(item)
  })
  return items
}

const RULE_KEYS: Record<RebalanceRule['kind'], string[]> = {
  none: ['kind'],
  calendar: ['kind', 'period'],
  interval: ['kind', 'months'],
  band: ['kind', 'bandPct', 'policy'],
  composite: ['kind', 'bandPct', 'policy'],
}

/** A key the form has no place for inside the copied portfolio: the document is not opened, like any other (§10.16 7). */
function unheldInPortfolio(r: Reader, growth: Obj, path: string): void {
  const { rebalance, bounds } = growth
  if (isObj(rebalance) && typeof rebalance.kind === 'string' && Object.hasOwn(RULE_KEYS, rebalance.kind)) {
    if (!only(rebalance, RULE_KEYS[rebalance.kind as RebalanceRule['kind']])) r.unheld.push(`${path}.rebalance`)
  }
  if (isObj(bounds) && Object.values(bounds).some((b) => isObj(b) && !only(b, ['minPct', 'maxPct']))) r.unheld.push(`${path}.bounds`)
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const only = (o: Obj, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k))

function readRule(value: unknown): RebalanceRule | null {
  if (!isObj(value)) return null
  const { kind, period, months, bandPct, policy } = value
  if (kind === 'none') return only(value, ['kind']) ? { kind } : null
  if (kind === 'calendar') {
    const periods = ['monthly', 'quarterly', 'semiannual', 'annual'] as const
    return only(value, ['kind', 'period']) && periods.includes(period as 'monthly') ? { kind, period: period as 'monthly' } : null
  }
  if (kind === 'interval') return only(value, ['kind', 'months']) && isNumber(months) ? { kind, months } : null
  if (kind === 'band' || kind === 'composite') {
    return only(value, ['kind', 'bandPct', 'policy']) && isNumber(bandPct) && (policy === 'full' || policy === 'partial') ? { kind, bandPct, policy } : null
  }
  return null
}

function readBounds(value: unknown): Record<string, Bounds> | null {
  if (!isObj(value)) return null
  const entries = Object.entries(value)
  const ok = entries.every(([, b]) => isObj(b) && only(b, ['minPct', 'maxPct']) && Object.values(b).every(isNumber))
  return ok ? (Object.fromEntries(entries) as Record<string, Bounds>) : null
}

/** The copied portfolio is one cell on screen: any part of it that cannot be used empties the whole of it. */
function readPortfolio(r: Reader, growth: Obj, path: string): PortfolioCopy | null {
  const { weights, rebalance, bounds } = growth
  unheldInPortfolio(r, growth, path)
  if (weights === undefined && rebalance === undefined && bounds === undefined) return null
  const rule = readRule(rebalance)
  const limits = bounds === undefined ? undefined : readBounds(bounds)
  if (!isObj(weights) || !Object.values(weights).every(isNumber) || rule === null || limits === null) {
    r.wrong.push(path)
    return null
  }
  return { name: LOADED_PORTFOLIO_NAME, weights: { ...weights } as Record<string, number>, rebalance: rule, ...(limits === undefined ? {} : { bounds: limits }) }
}

function readAsset(r: Reader, value: unknown, path: string): AssetDraft | null {
  const kind = isObj(value) && value.kind === 'pension' ? 'pension' : 'investment'
  // of a kind that cannot be read, either kind's keys are known ones: the kind is the wrong cell
  const knownAssetKind = isObj(value) && value.kind === kind
  const keys = !knownAssetKind ? [...ASSET_KEYS, ...PENSION_KEYS] : kind === 'pension' ? PENSION_KEYS : ASSET_KEYS
  const o = object(r, value, path, keys)
  if (!o) return null
  const asset = newAsset([], kind)
  asset.id = typeof o.id === 'string' ? o.id : ''
  asset.name = text(r, o, path, 'name')
  oneOf(r, o, path, 'kind', ['investment', 'pension'], kind)
  asset.amountKrw = maybeNumber(r, o, path, 'amountKrw')

  const growthPath = `${path}.growth`
  const growthKind = isObj(o.growth) ? o.growth.kind : undefined
  if (growthKind === 'portfolio' || growthKind === 'proxy' || growthKind === 'fixed') asset.growthKind = growthKind
  // of a kind that cannot be read, any kind's keys are known ones: the kind is the wrong cell
  const knownKind = growthKind === asset.growthKind
  const growth = object(r, o.growth, growthPath, knownKind ? GROWTH_KEYS[asset.growthKind] : Object.values(GROWTH_KEYS).flat())
  if (growth) {
    oneOf(r, growth, growthPath, 'kind', ['portfolio', 'proxy', 'fixed'], 'portfolio')
    if (asset.growthKind === 'portfolio') asset.portfolio = readPortfolio(r, growth, growthPath)
    else if (asset.growthKind === 'proxy') asset.proxyId = 'assetId' in growth ? text(r, growth, growthPath, 'assetId') || null : null
    else asset.ratePct = maybeNumber(r, growth, growthPath, 'annualRatePct')
  }

  if (kind === 'investment') asset.costBasisKrw = maybeNumber(r, o, path, 'costBasisKrw')

  if (kind === 'pension') {
    asset.accessAge = maybeNumber(r, o, path, 'accessAge')
    if ('contribution' in o) {
      const where = `${path}.contribution`
      const c = object(r, o.contribution, where, ['monthlyKrw', 'growthPct', 'source'])
      if (c) {
        asset.contributionKrw = maybeNumber(r, c, where, 'monthlyKrw')
        // without its amount the block means nothing, and the next save would leave it out
        if (!('monthlyKrw' in c)) r.wrong.push(`${where}.monthlyKrw`)
        asset.contributionGrowthPct = maybeNumber(r, c, where, 'growthPct')
        asset.contributionSource = oneOf(r, c, where, 'source', ['household', 'employer'], 'household')
      }
    }
  }
  return asset
}

function readFlow(r: Reader, value: unknown, path: string, income: boolean): FlowDraft | null {
  const o = object(r, value, path, income ? INCOME_KEYS : EXPENSE_KEYS)
  if (!o) return null
  const kind = income ? oneOf<IncomeKind>(r, o, path, 'kind', Object.keys(DEFAULT_INCOME_NAMES) as IncomeKind[], 'other') : 'other'
  return {
    id: typeof o.id === 'string' ? o.id : '',
    name: text(r, o, path, 'name'),
    kind,
    monthlyKrw: maybeNumber(r, o, path, 'monthlyKrw'),
    growthPct: maybeNumber(r, o, path, 'growthPct'),
    from: bound(r, o, path, 'from'),
    to: bound(r, o, path, 'to'),
  }
}

const RENT_KEYS = ['kind', 'from', 'depositKrw', 'monthlyRentKrw', 'growthPct']
const OWN_KEYS = ['kind', 'from', 'priceKrw', 'priceGrowthPct', 'acquisitionCostPct', 'holdingCostPct', 'loan']

function readStay(r: Reader, value: unknown, path: string, id: string, first: boolean): StayDraft | null {
  const stay = { ...newStay([]), id }
  const kind = HOME_KINDS.find((k) => isObj(value) && value.kind === k.id)?.id
  if (kind) stay.kind = kind
  // of a kind that cannot be read, any kind's keys are known ones: the kind is the wrong cell
  const o = object(r, value, path, !kind ? [...RENT_KEYS, ...OWN_KEYS] : kind === 'own' ? OWN_KEYS : RENT_KEYS)
  if (!o) return null
  if (!kind) r.wrong.push(`${path}.kind`)
  if (first && 'from' in o) r.wrong.push(`${path}.from`)
  else stay.from = maybeNumber(r, o, path, 'from')
  // without its kind the other fields cannot be told apart; the home stays blank, so the plan waits for it
  if (!kind) return stay

  if (stay.kind === 'own') {
    stay.priceKrw = maybeNumber(r, o, path, 'priceKrw')
    stay.priceGrowthPct = maybeNumber(r, o, path, 'priceGrowthPct')
    stay.acquisitionCostPct = maybeNumber(r, o, path, 'acquisitionCostPct')
    // the screen has no cell for it on the home of today
    if (first && stay.acquisitionCostPct !== null && stay.acquisitionCostPct !== 0) r.wrong.push(`${path}.acquisitionCostPct`)
    stay.holdingCostPct = maybeNumber(r, o, path, 'holdingCostPct')
    if ('loan' in o) {
      const where = `${path}.loan`
      const loan = object(r, o.loan, where, ['amountKrw', 'annualRatePct', 'months'])
      // an unreadable loan is still a loan, with its cells empty
      stay.hasLoan = true
      if (loan) {
        stay.loanKrw = maybeNumber(r, loan, where, 'amountKrw')
        stay.loanRatePct = maybeNumber(r, loan, where, 'annualRatePct')
        stay.loanMonths = maybeNumber(r, loan, where, 'months')
      }
    }
  } else {
    stay.depositKrw = maybeNumber(r, o, path, 'depositKrw')
    stay.monthlyRentKrw = maybeNumber(r, o, path, 'monthlyRentKrw')
    // a jeonse has no rent on screen, so another amount would be dropped
    if (stay.kind === 'jeonse') {
      if (stay.monthlyRentKrw !== null && stay.monthlyRentKrw !== 0) r.wrong.push(`${path}.monthlyRentKrw`)
      stay.monthlyRentKrw = null
    }
    stay.growthPct = maybeNumber(r, o, path, 'growthPct')
  }
  return stay
}

function readHousing(r: Reader, value: unknown, path: string): StayDraft[] {
  const o = object(r, value, path, ['stays'])
  // what cannot be read stays as an empty home: without it the plan would compute as one that pays for no home
  if (!o) return [{ ...newStay([]), id: 'h1' }]
  const where = `${path}.stays`
  // an empty list would be written back as no homes at all
  if (!Array.isArray(o.stays) || o.stays.length === 0) {
    r.wrong.push(where)
    return [{ ...newStay([]), id: 'h1' }]
  }
  if (o.stays.length > MAX_STAYS) r.unheld.push(where)
  // an unreadable one keeps its place too: the next would otherwise become the home of today, already paid for
  return o.stays.map((entry, i) => readStay(r, entry, `${where}[${i}]`, `h${i + 1}`, i === 0) ?? { ...newStay([]), id: `h${i + 1}` })
}

function readScenario(r: Reader, value: unknown, path: string): ScenarioDraft | null {
  const o = object(r, value, path, ['id', 'name', 'changes'])
  if (!o) return null
  const scenario = newScenario([])
  scenario.id = typeof o.id === 'string' ? o.id : ''
  scenario.name = text(r, o, path, 'name')
  const where = `${path}.changes`
  // Anything but a crash of a known kind or homes is something the form cannot write back: filling it in with the form's
  // defaults would compute and save a scenario the owner never wrote.
  const { changes } = o
  if (!isObj(changes) || !only(changes, ['crash', 'housing'])) {
    r.unheld.push(where)
    return scenario
  }
  if ('housing' in changes) scenario.stays = readHousing(r, changes.housing, `${where}.housing`)
  scenario.crashOn = 'crash' in changes
  if (!scenario.crashOn) return scenario
  const { crash } = changes
  if (!isObj(crash) || (crash.kind !== 'historical' && crash.kind !== 'custom')) {
    r.unheld.push(`${where}.crash`)
    return scenario
  }
  readCrash(r, crash, `${where}.crash`, scenario)
  return scenario
}

function readCrash(r: Reader, value: Obj, path: string, scenario: ScenarioDraft): void {
  const kind = value.kind === 'custom' ? 'custom' : 'historical'
  const keys = kind === 'custom' ? ['kind', 'at', 'dropPct', 'months'] : ['kind', 'at', 'episode', 'fx']
  const c = object(r, value, path, keys)
  if (!c) return
  scenario.crashKind = kind
  if (c.at === 'retirement') scenario.at = { mode: 'retirement', age: null }
  else {
    scenario.at = { mode: 'age', age: null }
    if (typeof c.at === 'number' && Number.isFinite(c.at)) scenario.at.age = c.at
    else if (c.at !== null) r.wrong.push(`${path}.at`)
  }
  if (kind === 'custom') {
    scenario.dropPct = maybeNumber(r, c, path, 'dropPct')
    scenario.months = maybeNumber(r, c, path, 'months')
  } else {
    // not filled in with the default: that would compute, and then save, a crisis the document never named
    scenario.episode = EPISODES.find((e) => e.id === c.episode)?.id ?? null
    if (scenario.episode === null) r.wrong.push(`${path}.episode`)
    scenario.fx = oneOf(r, c, path, 'fx', ['actual', 'flat'], scenario.fx)
  }
}

/** No `tax` is tax off, as the engine reads it; so is a document written before there was any. */
function readTax(r: Reader, root: Obj): TaxDraft {
  if (!('tax' in root)) return { ...DEFAULT_TAX, on: false }
  const tax: TaxDraft = { on: true, capitalGainsPct: null, deductionKrw: null, withholdingPct: null, pensionPct: null }
  const o = object(r, root.tax, 'tax', TAX_KEYS)
  if (o) for (const key of TAX_KEYS) tax[key] = maybeNumber(r, o, 'tax', key)
  return tax
}

export function readDocument(value: unknown): ReadOutcome {
  const refused = (reason: Refusal, paths: string[] = []): ReadOutcome => ({ kind: 'refused', reason, paths })
  if (!isObj(value) || value.kind !== 'life-plan') return refused('not-a-plan')
  const version = value.schemaVersion
  if (typeof version !== 'number' || !Number.isInteger(version) || version < SCHEMA_VERSION) return refused('not-a-plan')
  // Older versions would be converted here, one step at a time (§10.16 2); 1 is the first.
  if (version > SCHEMA_VERSION) return refused('newer')

  const r: Reader = { wrong: [], unheld: [] }
  object(r, value, '', ROOT_KEYS)

  let asOf: string | null = null
  if (typeof value.asOf === 'string' && MONTH.test(value.asOf)) asOf = value.asOf
  else r.wrong.push('asOf')

  const form: ForecastForm = {
    asOf,
    currentAge: maybeNumber(r, value, '', 'currentAge'),
    currentAgeMonths: number(r, value, '', 'currentAgeMonths', EMPTY_FORM.currentAgeMonths),
    retirementAge: maybeNumber(r, value, '', 'retirementAge'),
    endAge: number(r, value, '', 'endAge', EMPTY_FORM.endAge),
    inflationPct: number(r, value, '', 'inflationPct', EMPTY_FORM.inflationPct),
    returnAdjustPct: number(r, value, '', 'returnAdjustPct', EMPTY_FORM.returnAdjustPct),
    successThresholdPct: number(r, value, '', 'successThresholdPct', EMPTY_FORM.successThresholdPct),
    fiMultiple: number(r, value, '', 'fiMultiple', EMPTY_FORM.fiMultiple),
    cashKrw: null,
    cashRatePct: EMPTY_FORM.cashRatePct,
    assets: [],
    surplusAssetId: null,
    monthlyInvestmentKrw: null,
    monthlyInvestmentGrowthPct: null,
    incomes: [],
    expenses: [],
    tax: DEFAULT_TAX,
    stays: [],
    scenarios: [],
  }
  const cash = object(r, value.cash, 'cash', ['amountKrw', 'annualRatePct'])
  if (cash) {
    form.cashKrw = maybeNumber(r, cash, 'cash', 'amountKrw')
    form.cashRatePct = number(r, cash, 'cash', 'annualRatePct', EMPTY_FORM.cashRatePct)
  }
  form.assets = list(r, value, 'assets', 'a', (entry, path) => readAsset(r, entry, path), [value.surplusAssetId])
  if ('surplusAssetId' in value) {
    if (form.assets.some((a) => a.id === value.surplusAssetId && a.kind === 'investment')) form.surplusAssetId = value.surplusAssetId as string
    else r.wrong.push('surplusAssetId')
  }
  if ('monthlyInvestment' in value) {
    const m = object(r, value.monthlyInvestment, 'monthlyInvestment', ['amountKrw', 'growthPct'])
    if (m) {
      form.monthlyInvestmentKrw = maybeNumber(r, m, 'monthlyInvestment', 'amountKrw')
      if (!('amountKrw' in m)) r.wrong.push('monthlyInvestment.amountKrw')
      form.monthlyInvestmentGrowthPct = maybeNumber(r, m, 'monthlyInvestment', 'growthPct')
    }
  }
  form.incomes = list(r, value, 'incomes', 'i', (entry, path) => readFlow(r, entry, path, true))
  form.expenses = list(r, value, 'expenses', 'e', (entry, path) => readFlow(r, entry, path, false))

  form.tax = readTax(r, value)
  if ('housing' in value) form.stays = readHousing(r, value.housing, 'housing')
  if ('scenarios' in value) {
    form.scenarios = list(r, value, 'scenarios', 's', (entry, path) => readScenario(r, entry, path))
    if (form.scenarios.length > MAX_SCENARIOS) r.unheld.push('scenarios')
  }

  if (r.unheld.length > 0) return refused('unsupported', [...new Set(r.unheld)])
  return { kind: 'form', form, paths: r.wrong }
}

/** A file the owner picked. A parse error is reported without its message, which would quote the content. */
export function parseDocumentText(source: string): ReadOutcome {
  const notAPlan: ReadOutcome = { kind: 'refused', reason: 'not-a-plan', paths: [] }
  if (isTooLarge(source)) return { kind: 'refused', reason: 'too-large', paths: [] }
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    return notAPlan
  }
  return readDocument(value)
}
