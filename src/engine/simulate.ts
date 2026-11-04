// Daily simulation loop, following the §4 order:
// (1) mark to market (2) distributions (3) contribution (4) rebalance (5) record.

import type { PreparedAsset, PreparedDataset } from './prepare'
import { solvePostTradeValue } from './rebalance'
import type { BacktestOptions, BandPolicy, RebalanceEvent, RebalanceRule, RebalanceTrigger } from './types'

export interface SimulationInput {
  prepared: PreparedDataset
  assets: PreparedAsset[]
  /** Target weights as decimals, summing to 1. */
  target: Float64Array
  startIndex: number
  endIndex: number
  options: BacktestOptions
  rule: RebalanceRule
  /** `cpi[start] / cpi[i]` by date index, or null when not real. */
  deflator: Float64Array | null
}

export interface SimulationOutput {
  value: Float64Array
  twr: Float64Array
  dailyReturns: Float64Array
  /** dailyReturns minus the risk-free rate in the same terms. Index 0 is unused. */
  excessReturns: Float64Array
  weights: Float64Array
  cashWeight: Float64Array
  events: RebalanceEvent[]
  pnl: Float64Array
  cashPnl: number
  totalCost: number
  totalTax: number
  invested: number
  /** External cash flows in display units, as positive amounts paid in, by date index. */
  flowIndex: number[]
  flowAmount: number[]
  /** Row of the first session holding capital: 0, or the first contribution when the initial capital is zero. */
  fundedRow: number
  /** Row whose close left no capital after funding, or -1. The simulation stops there and the series are not usable. */
  totalLossRow: number
}

const TRADE_EPSILON = 1e-10

function calendarMatches(monthIndex: number, months: number): boolean {
  return (monthIndex % 12) % months === months - 1
}

function calendarStep(rule: Extract<RebalanceRule, { kind: 'calendar' }>): number {
  switch (rule.period) {
    case 'monthly':
      return 1
    case 'quarterly':
      return 3
    case 'semiannual':
      return 6
    case 'annual':
      return 12
  }
}

export function simulate(input: SimulationInput): SimulationOutput {
  const { prepared, assets, target, startIndex: s, endIndex: e, options, rule, deflator } = input
  const k = assets.length
  const days = e - s + 1
  const { n, dates, monthIndex: mi, fx, riskFree } = prepared
  const fxApplied = options.fxMode === 'fxApplied'
  const reinvest = options.reinvestDistributions
  const c = (options.feeBps + options.slippageBps) / 10000
  const taxRate = options.taxRatePct / 100
  const initial = options.initialUsd
  const contribution = options.monthlyContributionUsd

  const returns = assets.map((a) => a.returns)
  const yields = assets.map((a) => a.distributionYield)

  const value = new Float64Array(days)
  const twr = new Float64Array(days)
  const dailyReturns = new Float64Array(days)
  const excessReturns = new Float64Array(days)
  const weights = new Float64Array(days * k)
  const cashWeight = new Float64Array(days)
  const pnl = new Float64Array(k)
  const h = new Float64Array(k)
  const basis = new Float64Array(k)
  const alloc = new Float64Array(k)
  const gainRatio = new Float64Array(k)
  const scratch = new Float64Array(k)
  const breached = new Uint8Array(k)
  const events: RebalanceEvent[] = []
  const flowIndex: number[] = []
  const flowAmount: number[] = []

  let cash = 0
  let cashPnl = 0
  let totalCost = 0
  let totalTax = 0
  let invested = 0
  let fundedRow = initial > 0 ? 0 : -1
  let totalLossRow = -1
  // Costs and tax paid today. See the daily return in step (5).
  let dayCost = 0

  // Rule state, resolved once so the daily loop only branches on integers.
  const isBand = rule.kind === 'band'
  const isComposite = rule.kind === 'composite'
  const isCalendar = rule.kind === 'calendar'
  const isInterval = rule.kind === 'interval'
  const calendarMonths = isCalendar ? calendarStep(rule) : 0
  const intervalMonths = isInterval ? rule.months : 0
  const band = isBand || isComposite ? rule.bandPct / 100 : 0
  const policy: BandPolicy = isBand || isComposite ? rule.policy : 'full'
  let pendingDecision = -1

  // Start-date purchase: V' = I - c * V'. Costed, not counted as a trade.
  const v0 = initial / (1 + c)
  for (let a = 0; a < k; a++) {
    const position = target[a]! * v0
    h[a] = position
    basis[a] = position
    weights[a] = target[a]!
  }
  totalCost += c * v0
  invested += initial
  if (initial > 0) {
    flowIndex.push(s)
    flowAmount.push(initial)
  }
  value[0] = v0
  // The purchase cost is a loss to the investor, not a cash flow, so the index starts below 1 by that cost.
  twr[0] = 1 / (1 + c)
  let previousValue = v0

  const countBreached = (): number => {
    let count = 0
    for (let a = 0; a < k; a++) count += breached[a]!
    return count
  }

  const execute = (i: number, trigger: RebalanceTrigger, useFull: boolean, decision: number, total: number): number => {
    const breachedTotal = useFull ? 0 : countBreached()
    if (breachedTotal === 0 || breachedTotal === k) {
      for (let a = 0; a < k; a++) alloc[a] = target[a]!
    } else {
      // Partial: breached assets go to target, the rest share the remainder in proportion to their value.
      let targetBreached = 0
      let heldOther = 0
      let targetOther = 0
      for (let a = 0; a < k; a++) {
        if (breached[a]) targetBreached += target[a]!
        else {
          heldOther += h[a]!
          targetOther += target[a]!
        }
      }
      const remainder = 1 - targetBreached
      for (let a = 0; a < k; a++) {
        if (breached[a]) alloc[a] = target[a]!
        else alloc[a] = heldOther > 0 ? (h[a]! / heldOther) * remainder : (target[a]! / targetOther) * remainder
      }
    }

    // A check that needs no trade is not a trade.
    let drift = 0
    for (let a = 0; a < k; a++) drift += Math.abs(alloc[a]! * total - h[a]!)
    if (drift <= TRADE_EPSILON * total) return total

    for (let a = 0; a < k; a++) {
      const held = h[a]!
      gainRatio[a] = held > 0 ? Math.max(0, 1 - basis[a]! / held) : 0
    }
    const post = solvePostTradeValue(total, h, alloc, gainRatio, c, taxRate, k, scratch)

    const scale = deflator ? deflator[i]! : 1
    const preWeights = new Array<number>(k)
    const postWeights = new Array<number>(k)
    const trades = new Array<number>(k)
    let turnover = 0
    let tax = 0
    const preCashWeight = cash / total
    for (let a = 0; a < k; a++) {
      const held = h[a]!
      const next = alloc[a]! * post
      const trade = next - held
      preWeights[a] = held / total
      postWeights[a] = alloc[a]!
      trades[a] = trade * scale
      turnover += Math.abs(trade)
      if (trade < 0) {
        tax += -trade * gainRatio[a]!
        basis[a] = basis[a]! * (next / held)
      } else {
        basis[a] = basis[a]! + trade
      }
      h[a] = next
    }
    tax *= taxRate
    const cost = c * turnover
    dayCost += cost + tax
    cash = 0
    totalCost += cost * scale
    totalTax += tax * scale
    events.push({
      date: dates[i]!,
      dateIndex: i,
      trigger,
      decisionDate: decision >= 0 ? dates[decision]! : null,
      preWeights,
      preCashWeight,
      postWeights,
      postCashWeight: 0,
      trades,
      turnover: turnover * scale,
      cost: cost * scale,
      tax: tax * scale,
      preValue: total * scale,
      postValue: post * scale,
    })
    return post
  }

  for (let i = s + 1; i <= e; i++) {
    const row = i - s
    const fxRatio = fxApplied ? fx[i]! / fx[i - 1]! : 1
    const dNow = deflator ? deflator[i]! : 1
    const dPrev = deflator ? deflator[i - 1]! : 1
    const monthNow = mi[i]!
    const rf = riskFree[i]!
    dayCost = 0

    // (1) Mark to market. The ledger is in home-currency units; P&L is measured in display units.
    // The excess P&L is summed position by position, not as P&L minus rf, so a position returning exactly rf adds
    // an exact zero. Otherwise h * r / h - rf leaves rounding residue, and a T-bill's Sharpe is a ratio of that residue.
    let marketPnl = 0
    let marketExcess = 0
    let total = 0
    for (let a = 0; a < k; a++) {
      const held = h[a]!
      const move = returns[a]![i]! * fxRatio + (fxRatio - 1)
      const gain = held * move
      marketPnl += gain
      marketExcess += held * (move - rf)
      pnl[a] = pnl[a]! + gain * dNow + held * (dNow - dPrev)
      const next = held + gain
      h[a] = next
      total += next
    }
    const cashMove = fxRatio - 1
    const cashGain = cash * cashMove
    marketPnl += cashGain
    marketExcess += cash * (cashMove - rf)
    cashPnl += cashGain * dNow + cash * (dNow - dPrev)
    cash += cashGain

    // (2) Distributions. r already holds them, so value does not move here. Reinvested, the amount is a purchase
    // and raises the average-cost basis. Not reinvested, it leaves the position as zero-return cash.
    for (let a = 0; a < k; a++) {
      const y = yields[a]![i]!
      if (y === 0) continue
      const paid = (h[a]! * y) / (1 + y)
      if (reinvest) {
        basis[a] = basis[a]! + paid
      } else {
        h[a] = h[a]! - paid
        total -= paid
        cash += paid
      }
    }
    total += cash

    // Capital is gone: nothing below can define a return, and a later contribution would only hide the loss.
    if (fundedRow >= 0 && total <= 0) {
      totalLossRow = row
      break
    }
    const preFlowTotal = total

    // (3) Contribution on the first trading day of each month. The start date never qualifies.
    const firstOfMonth = mi[i - 1] !== monthNow
    let flow = 0
    if (firstOfMonth && contribution > 0) {
      flow = fxApplied ? (contribution * fx[i]!) / fx[s]! : contribution
      const net = flow / (1 + c)
      for (let a = 0; a < k; a++) {
        const buy = target[a]! * net
        h[a] = h[a]! + buy
        basis[a] = basis[a]! + buy
      }
      total += net
      dayCost += flow - net
      totalCost += c * net * dNow
      invested += flow * dNow
      flowIndex.push(i)
      flowAmount.push(flow * dNow)
    }

    // (4) Rebalance. The last trading day of a period is known from the calendar, except on the last data day.
    const lastOfMonth = i < n - 1 && mi[i + 1] !== monthNow
    if (isCalendar) {
      if (lastOfMonth && calendarMatches(monthNow, calendarMonths)) {
        total = execute(i, 'calendar', true, -1, total)
      }
    } else if (isInterval) {
      if (lastOfMonth && (monthNow - mi[s]!) % intervalMonths === 0) {
        total = execute(i, 'interval', true, -1, total)
      }
    } else if (isBand) {
      if (pendingDecision >= 0) {
        total = execute(i, 'band', policy === 'full', pendingDecision, total)
        pendingDecision = -1
      }
    } else if (isComposite) {
      const monthOfYear = monthNow % 12
      if (firstOfMonth && (monthOfYear === 0 || monthOfYear === 6)) {
        // A pending band execution landing here is the same single event, and the restore wins.
        total = execute(i, 'composite_restore', true, pendingDecision, total)
        pendingDecision = -1
      } else if (pendingDecision >= 0) {
        total = execute(i, 'composite_band', policy === 'full', pendingDecision, total)
        pendingDecision = -1
      }
    }

    // (5) Record.
    let rowTotal = cash
    for (let a = 0; a < k; a++) rowTotal += h[a]!
    total = rowTotal
    const offset = row * k
    if (total > 0) {
      const inverse = 1 / total
      for (let a = 0; a < k; a++) weights[offset + a] = h[a]! * inverse
      cashWeight[row] = cash * inverse
    } else {
      for (let a = 0; a < k; a++) weights[offset + a] = target[a]!
    }

    if (fundedRow >= 0) {
      // The day is the market move, then the costs as a share of the money they came out of, which includes the
      // flow: (1 + market) * (V + flow - cost) / (V + flow). Against yesterday's value alone, the cost of a
      // contribution much larger than the portfolio could exceed 100% of it. Both parts are in money, not
      // value / value - 1, which would lose eight digits of a T-bill's 1e-6 and leave noise in its Sharpe.
      const market = marketPnl / previousValue
      const drag = dayCost > 0 ? ((1 + market) * dayCost) / (preFlowTotal + flow) : 0
      const nominalReturn = market - drag
      const realFactor = dNow / dPrev
      const shown = deflator ? (1 + nominalReturn) * realFactor - 1 : nominalReturn
      dailyReturns[row] = shown
      // Same terms on both sides: the T-bill is deflated too, so inflation does not count as a shortfall against it.
      excessReturns[row] = (marketExcess / previousValue - drag) * realFactor
      twr[row] = twr[row - 1]! * (1 + shown)
    } else {
      // No capital means no return: the row stays out of every statistic (see `fundedRow`) and the index stays flat.
      // The first contribution is the purchase on a start date, whose cost is already in twr[0].
      if (flow > 0) fundedRow = row
      twr[row] = twr[row - 1]!
    }
    value[row] = total * dNow
    previousValue = total

    // Band decisions use today's closing weights and execute on the next trading day.
    if (isBand || (isComposite && lastOfMonth)) {
      let any = 0
      for (let a = 0; a < k; a++) {
        const out = Math.abs(weights[offset + a]! - target[a]!) > band ? 1 : 0
        breached[a] = out
        any |= out
      }
      if (any) pendingDecision = i
    }
  }

  return {
    value,
    twr,
    dailyReturns,
    excessReturns,
    weights,
    cashWeight,
    events,
    pnl,
    cashPnl,
    totalCost,
    totalTax,
    invested,
    flowIndex,
    flowAmount,
    fundedRow,
    totalLossRow,
  }
}
