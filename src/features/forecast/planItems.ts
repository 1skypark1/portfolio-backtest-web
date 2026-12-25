// One item of the form as the life plan writes it (docs/CONTRACT.md §10.2). The plan the engine computes (planModel.ts) and
// the saved document (planDocument.ts) both write their items here, so that the two cannot drift apart. An empty field is
// written as `undefined`, which JSON leaves out; what the two do about empty fields, and with tax switched off, is their
// own. Pure: no clock, no storage.

import type { StayDraft } from './housingModel'
import type { AssetDraft, BoundDraft, FlowDraft, ForecastForm, IncomeKind, ScenarioDraft, TaxDraft } from './planModel'

type Obj = Record<string, unknown>

/** `undefined` fields are left out by `JSON.stringify`; a `null` is written. */
export const present = <T>(value: T | null): T | undefined => (value === null ? undefined : value)

export function boundOf(bound: BoundDraft): 'retirement' | number | null | undefined {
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

export function assetItem(asset: AssetDraft): Obj {
  const common = { id: asset.id, name: asset.name, kind: asset.kind, amountKrw: present(asset.amountKrw), growth: growthOf(asset) }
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

/** `kind` is an income's; an expense has none. */
export function flowItem(flow: FlowDraft, kind: IncomeKind | undefined): Obj {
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
function stayItem(stay: StayDraft, first: boolean): Obj {
  const from = first ? undefined : present(stay.from)
  if (stay.kind === 'own') {
    return {
      kind: stay.kind,
      from,
      priceKrw: present(stay.priceKrw),
      priceGrowthPct: present(stay.priceGrowthPct),
      // a home already lived in was paid for before the plan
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
export const housingItem = (stays: readonly StayDraft[]): Obj | undefined => (stays.length === 0 ? undefined : { stays: stays.map((stay, i) => stayItem(stay, i === 0)) })

/** A crash writes only the fields of its own kind; "an age, not typed yet" is written as `null`, as a bound is. */
export function scenarioItem(draft: ScenarioDraft): Obj {
  const at = draft.at.mode === 'retirement' ? 'retirement' : draft.at.age
  const crash =
    draft.crashKind === 'historical'
      ? { kind: 'historical', at, episode: present(draft.episode), fx: draft.fx }
      : { kind: 'custom', at, dropPct: present(draft.dropPct), months: present(draft.months) }
  return { id: draft.id, name: draft.name, changes: { crash: draft.crashOn ? crash : undefined, housing: draft.stays === null ? undefined : housingItem(draft.stays) } }
}

export const monthlyInvestmentItem = ({ monthlyInvestmentKrw, monthlyInvestmentGrowthPct }: ForecastForm): Obj | undefined =>
  monthlyInvestmentKrw === null ? undefined : { amountKrw: monthlyInvestmentKrw, growthPct: present(monthlyInvestmentGrowthPct) }

/** Tax off is a plan without `tax` (10.4); the rates behind a switch that is off are not part of the plan. */
export function taxItem({ on, capitalGainsPct, deductionKrw, withholdingPct, pensionPct }: TaxDraft): Obj | undefined {
  if (!on) return undefined
  return { capitalGainsPct: present(capitalGainsPct), deductionKrw: present(deductionKrw), withholdingPct: present(withholdingPct), pensionPct: present(pensionPct) }
}
