// Exploration and walk-forward (ROADMAP "추가 포인트" 3). There is no "best portfolio" here: every candidate is shown with
// its full-period, out-of-sample and actualOnly numbers side by side, and the ranks of each, so an optimum that only the
// one history in hand supports is visible as one. The engine is reached only through an injected `compare`, so the
// functions run against the Worker client in the app and the wasm engine directly in tests.

import type { ExploreJob, ExploreSummary } from '../engine-client/types'
import type { AssetSeries, BacktestOptions, BacktestResult, CompareResult, Portfolio, RebalanceRule } from '../engine/types'
import { yearsBefore } from '../state/period'

export type Objective = 'cagr' | 'sharpe' | 'calmar' | 'mdd'

export const OBJECTIVES: readonly { id: Objective; label: string }[] = [
  { id: 'cagr', label: 'CAGR' },
  { id: 'sharpe', label: '샤프' },
  { id: 'calmar', label: '칼마' },
  { id: 'mdd', label: 'MDD(얕을수록)' },
]

/** More than this many candidates and the grid is refused: the screen asks for a coarser step or fewer assets. */
export const MAX_CANDIDATES = 400
export const MAX_VARIED = 4
/** Jobs per engine round trip. Small enough that a cancel is noticed, large enough that the trip does not dominate. */
export const CHUNK = 48

export type Compare = (jobs: { portfolios: Portfolio[]; options: BacktestOptions }[]) => Promise<CompareResult[] | null>
export type Summarize = (jobs: ExploreJob[]) => Promise<(ExploreSummary | null)[] | null>

function summaryOf(result: BacktestResult | null): ExploreSummary | null {
  if (!result) return null
  return {
    portfolioId: result.portfolioId,
    metrics: {
      cagr: result.metrics.cagr,
      mdd: result.metrics.mdd,
      sharpe: result.metrics.sharpe,
      calmar: result.metrics.calmar,
      twrEnd: result.metrics.twrEnd,
    },
    actualShare: result.reliability.byLevel.ACTUAL_ETF,
  }
}

/** Higher is better for every objective: the drawdown is a negative decimal, so a shallower one is larger. */
export function objectiveValue(result: BacktestResult | ExploreSummary | null, objective: Objective): number | null {
  if (!result) return null
  const m = result.metrics
  const value = objective === 'cagr' ? m.cagr : objective === 'sharpe' ? m.sharpe : objective === 'calmar' ? m.calmar : m.mdd
  return value !== null && Number.isFinite(value) ? value : null
}

/* ------------------------------------------------------------------ candidates */

/** Every way to split `pool` percent over `parts` assets in multiples of `step` (zero allowed). Count is C(pool/step+parts-1, parts-1). */
export function compositions(pool: number, parts: number, step: number): number[][] {
  const units = Math.round(pool / step)
  const out: number[][] = []
  const walk = (left: number, slot: number, acc: number[]): void => {
    if (slot === parts - 1) {
      out.push([...acc, left * step])
      return
    }
    for (let u = 0; u <= left; u++) walk(left - u, slot + 1, [...acc, u * step])
  }
  walk(units, 0, [])
  return out
}

export function candidateCount(pool: number, parts: number, step: number): number {
  const units = Math.round(pool / step)
  // C(units + parts - 1, parts - 1)
  let n = 1
  for (let i = 1; i <= parts - 1; i++) n = (n * (units + i)) / i
  return Math.round(n)
}

export interface Candidate {
  id: string
  /** Percent by asset id, fixed holdings included. */
  weights: Record<string, number>
  /** Just the varied assets, for the label. */
  varied: Record<string, number>
}

const round2 = (x: number): number => Math.round(x * 100) / 100

export type GridProblem = 'too_few' | 'too_many_assets' | 'bad_step' | 'too_many_candidates' | 'no_pool'

/**
 * The varied assets share the percent they hold in `base` between them; everything else stays where it is. Returns a
 * problem instead of candidates when the grid would be empty, meaningless or too big to run.
 */
export function buildCandidates(base: Readonly<Record<string, number>>, varied: readonly string[], step: number): { candidates: Candidate[] } | { problem: GridProblem } {
  if (varied.length < 2) return { problem: 'too_few' }
  if (varied.length > MAX_VARIED) return { problem: 'too_many_assets' }
  if (!(step > 0)) return { problem: 'bad_step' }
  const pool = round2(varied.reduce((sum, id) => sum + (base[id] ?? 0), 0))
  if (pool <= 0) return { problem: 'no_pool' }
  if (step > pool || Math.abs(pool / step - Math.round(pool / step)) > 1e-9) return { problem: 'bad_step' }
  if (candidateCount(pool, varied.length, step) > MAX_CANDIDATES) return { problem: 'too_many_candidates' }
  const fixed: Record<string, number> = {}
  for (const [id, w] of Object.entries(base)) if (!varied.includes(id) && w > 0) fixed[id] = w
  const candidates = compositions(pool, varied.length, step).map((parts, i): Candidate => {
    const v: Record<string, number> = {}
    const weights = { ...fixed }
    varied.forEach((id, k) => {
      v[id] = parts[k]!
      if (parts[k]! > 0) weights[id] = parts[k]!
    })
    return { id: `c${i}`, weights, varied: v }
  })
  return { candidates }
}

export const GRID_PROBLEM_TEXT: Record<GridProblem, string> = {
  too_few: '바꿔 볼 종목을 2개 이상 고르세요.',
  too_many_assets: `바꿔 볼 종목은 ${MAX_VARIED}개까지입니다.`,
  bad_step: '간격이 맞지 않습니다. 고른 종목 비중의 합이 간격의 배수여야 합니다.',
  no_pool: '고른 종목의 비중이 0입니다.',
  too_many_candidates: `후보가 ${MAX_CANDIDATES}개를 넘습니다. 간격을 키우거나 종목을 줄이세요.`,
}

/* ------------------------------------------------------------------ ranking */

/** 1 is best. Equal values share the better rank; a missing value has no rank. */
export function ranks(values: readonly (number | null)[]): (number | null)[] {
  return values.map((v) => {
    if (v === null) return null
    let better = 0
    for (const other of values) if (other !== null && other > v) better++
    return better + 1
  })
}

/* ------------------------------------------------------------------ running jobs */

export interface Progress {
  done: number
  total: number
}

export class Cancelled extends Error {
  constructor() {
    super('cancelled')
  }
}

/** Runs one-portfolio jobs in chunks using the summary-only API when available. `null` entries are failures. Throws Cancelled. */
async function runJobs(compare: Compare, summarize: Summarize | undefined, jobs: ExploreJob[], isCancelled: () => boolean, tick: (n: number) => void): Promise<(ExploreSummary | null)[]> {
  const out: (ExploreSummary | null)[] = []
  for (let at = 0; at < jobs.length; at += CHUNK) {
    if (isCancelled()) throw new Cancelled()
    const slice = jobs.slice(at, at + CHUNK)
    if (summarize) {
      const answers = await summarize(slice)
      if (isCancelled() || answers === null) throw new Cancelled()
      for (const a of answers) out.push(a ?? null)
    } else {
      const answers = await compare(slice.map((j) => ({ portfolios: [j.portfolio], options: j.options })))
      if (isCancelled() || answers === null) throw new Cancelled()
      for (const a of answers) out.push(summaryOf(a.results[0] ?? null))
    }
    tick(slice.length)
  }
  return out
}

/**
 * Per-asset limits are absolute percents of one portfolio's weights (M3, 해석 확정 12.3), so a candidate with other
 * weights could fall outside them and be refused with `invalid_bounds`. Exploration therefore runs without limits, the
 * baseline of a walk-forward included, so that candidate and baseline are measured under the same rules (§4 호환 6).
 */
export function withoutBounds(portfolio: Portfolio): Portfolio {
  const { bounds: _bounds, ...rest } = portfolio
  return rest
}

/** A candidate carries the rebalancing rule of the portfolio it was derived from, or it would run under the common rule instead. */
const portfolioOf = (c: Candidate, rebalance: RebalanceRule | undefined): Portfolio => ({ id: c.id, name: c.id, weights: c.weights, ...(rebalance ? { rebalance } : {}) })

const MIN_TRAIN_DAYS = 365

/** Why a held-out tail cannot be cut from this range, or null. The training part must still be a year long. */
export function holdoutProblem(options: Pick<BacktestOptions, 'start' | 'end'>, holdoutYears: number): string | null {
  const split = yearsBefore(options.end, holdoutYears)
  const days = (Date.parse(`${split}T00:00:00Z`) - Date.parse(`${options.start}T00:00:00Z`)) / 86_400_000
  return days < MIN_TRAIN_DAYS ? `표본 외 ${holdoutYears}년을 떼고 나면 학습 구간이 1년보다 짧습니다. 표본 외 기간을 줄이거나 분석 기간을 늘리세요.` : null
}

/* ------------------------------------------------------------------ comparable windows */

type Assets = Readonly<Record<string, Pick<AssetSeries, 'actualFrom' | 'segments'> | undefined>>

const usedIds = (candidates: readonly Candidate[]): string[] => [...new Set(candidates.flatMap((c) => Object.keys(c.weights)))]

/**
 * One start for every candidate's actualOnly run. The engine starts each run where its own held assets have real history,
 * so a candidate that holds nothing of a late-listed asset would be ranked over a longer stretch than one that does.
 * An asset with no real history at all (`actualFrom` null) leaves the start alone: the engine refuses those runs and the column stays empty.
 */
export function commonActualStart(assets: Assets, candidates: readonly Candidate[], from: string): string {
  let start = from
  for (const id of usedIds(candidates)) {
    const actualFrom = assets[id]?.actualFrom
    if (actualFrom && actualFrom > start) start = actualFrom
  }
  return start
}

/** The first trading day after the last synthetic stretch of any asset a candidate may hold (stand-in indices stay). */
export function afterSyntheticStart(assets: Assets, dates: readonly string[], candidates: readonly Candidate[], from: string): string {
  let end = ''
  for (const id of usedIds(candidates)) for (const seg of assets[id]?.segments ?? []) if (seg.level === 'SYNTHETIC' && seg.end > end) end = seg.end
  if (end === '') return from
  const next = dates.find((d) => d > end)
  return next && next > from ? next : from
}

/* ------------------------------------------------------------------ exploration */

export interface ExploreParams {
  candidates: readonly Candidate[]
  /** The shown run's options with its start and end. */
  options: BacktestOptions
  objective: Objective
  /** The last this many years are held out. */
  holdoutYears: number
  /** Rule of the portfolio the candidates were derived from. */
  rebalance?: RebalanceRule
  /** Start of the actualOnly window, common to all candidates (`commonActualStart`). */
  actualStart: string
  /** Start of the window without synthetic stretches (`afterSyntheticStart`). */
  noSyntheticStart: string
  /** Optional summary-only batch API (avoids transferring daily series across WASM/Worker). */
  summarize?: Summarize
}

export interface ExploreRow {
  candidate: Candidate
  full: number | null
  train: number | null
  test: number | null
  actual: number | null
  noSynthetic: number | null
  fullRank: number | null
  trainRank: number | null
  testRank: number | null
  actualRank: number | null
  noSyntheticRank: number | null
  /** Rank of the full-period drawdown, shallowest first. */
  mddRank: number | null
  /** Share of the full-period weight-days that rest on real ETF history (0..1). */
  actualShare: number | null
  /** Full-period maximum drawdown (negative decimal), shown next to the objective. */
  fullMdd: number | null
}

export interface ExploreResult {
  rows: ExploreRow[]
  splitDate: string
  actualStart: string
  noSyntheticStart: string
  elapsedMs: number
  jobs: number
}

export function splitDateFor(options: Pick<BacktestOptions, 'start' | 'end'>, holdoutYears: number): string {
  return yearsBefore(options.end, holdoutYears)
}

/** Real-history share of a result, from its reliability breakdown. */
export function actualShareOf(result: BacktestResult | ExploreSummary | null): number | null {
  if (!result) return null
  return 'actualShare' in result ? result.actualShare : result.reliability.byLevel.ACTUAL_ETF
}

export async function explore(compare: Compare, params: ExploreParams, isCancelled: () => boolean, onProgress: (p: Progress) => void, now: () => number = () => performance.now()): Promise<ExploreResult> {
  const startedAt = now()
  const { candidates, options, objective } = params
  const split = splitDateFor(options, params.holdoutYears)
  const windows: BacktestOptions[] = [
    options,
    { ...options, end: split },
    { ...options, start: split },
    { ...options, start: params.actualStart, dataMode: 'actualOnly' },
    { ...options, start: params.noSyntheticStart },
  ]
  const jobs = candidates.flatMap((c) => windows.map((w) => ({ portfolio: portfolioOf(c, params.rebalance), options: w })))
  let done = 0
  const answers = await runJobs(compare, params.summarize, jobs, isCancelled, (n) => {
    done += n
    onProgress({ done, total: jobs.length })
  })
  const at = (i: number, w: number): ExploreSummary | null => answers[i * windows.length + w] ?? null
  const full = candidates.map((_, i) => objectiveValue(at(i, 0), objective))
  const train = candidates.map((_, i) => objectiveValue(at(i, 1), objective))
  const test = candidates.map((_, i) => objectiveValue(at(i, 2), objective))
  const actual = candidates.map((_, i) => objectiveValue(at(i, 3), objective))
  const noSynthetic = candidates.map((_, i) => objectiveValue(at(i, 4), objective))
  const mdd = candidates.map((_, i) => objectiveValue(at(i, 0), 'mdd'))
  const [rf, rt, ro, ra, rn, rm] = [ranks(full), ranks(train), ranks(test), ranks(actual), ranks(noSynthetic), ranks(mdd)]
  const rows = candidates.map(
    (candidate, i): ExploreRow => ({
      candidate,
      full: full[i]!,
      train: train[i]!,
      test: test[i]!,
      actual: actual[i]!,
      noSynthetic: noSynthetic[i]!,
      fullRank: rf[i]!,
      trainRank: rt[i]!,
      testRank: ro[i]!,
      actualRank: ra[i]!,
      noSyntheticRank: rn[i]!,
      mddRank: rm[i]!,
      actualShare: actualShareOf(at(i, 0)),
      fullMdd: at(i, 0)?.metrics.mdd ?? null,
    }),
  )
  return { rows, splitDate: split, actualStart: params.actualStart, noSyntheticStart: params.noSyntheticStart, elapsedMs: now() - startedAt, jobs: jobs.length }
}

/** How much a candidate's rank moves when only real history is kept. Positive means it ranks worse on real data. */
export function rankShift(row: ExploreRow): number | null {
  return row.fullRank === null || row.actualRank === null ? null : row.actualRank - row.fullRank
}

/* ------------------------------------------------------------------ walk-forward */

export interface Fold {
  trainStart: string
  trainEnd: string
  testStart: string
  testEnd: string
}

/**
 * Fixed-length windows that move forward by `testYears`: fold k trains on [start + k*test, start + k*test + train) and
 * tests on the following `testYears`. Every boundary is computed from `start` (a Feb 29 start cannot open a gap) and,
 * given the calendar, moved back to a trading day, so one fold's test window ends on the day the next begins and no
 * day's return falls between them. The last fold must fit in the range.
 */
export function planFolds(start: string, end: string, trainYears: number, testYears: number, dates?: readonly string[]): Fold[] {
  const snap = (date: string): string => {
    if (!dates) return date
    let lo = 0
    let hi = dates.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (dates[mid]! <= date) lo = mid + 1
      else hi = mid
    }
    return lo === 0 ? date : dates[lo - 1]!
  }
  const folds: Fold[] = []
  for (let k = 0; ; k++) {
    const trainStart = yearsBefore(start, -k * testYears)
    const trainEnd = yearsBefore(start, -(k * testYears + trainYears))
    const testEnd = yearsBefore(start, -(k * testYears + trainYears + testYears))
    if (testEnd > end) break
    folds.push({ trainStart, trainEnd: snap(trainEnd), testStart: snap(trainEnd), testEnd: snap(testEnd) })
  }
  return folds
}

export interface WalkParams {
  candidates: readonly Candidate[]
  /** What the user holds now; the yardstick for the chosen candidates. */
  baseline: Portfolio
  options: BacktestOptions
  objective: Objective
  trainYears: number
  testYears: number
  /** The dataset calendar, so fold boundaries land on trading days. */
  dates?: readonly string[]
  /** Optional summary-only batch API (avoids transferring daily series across WASM/Worker). */
  summarize?: Summarize
}

export interface FoldResult {
  fold: Fold
  /** Null when no candidate had a value for the training window. */
  chosen: Candidate | null
  trainValue: number | null
  /** Test-window growth of the index (twrEnd), the chosen candidate's and the baseline's. */
  chosenGrowth: number | null
  baselineGrowth: number | null
  chosenValue: number | null
  baselineValue: number | null
  /** Real-history share of the chosen candidate's test window. */
  actualShare: number | null
}

export interface WalkResult {
  folds: FoldResult[]
  /** Chained growth over the folds that have both numbers. Null when no fold has. */
  chosenChained: number | null
  baselineChained: number | null
  /** Folds in which the chosen beat the baseline, out of the folds with both. */
  wins: number
  compared: number
  distinctPicks: number
  elapsedMs: number
  jobs: number
}

export async function walkForward(compare: Compare, params: WalkParams, isCancelled: () => boolean, onProgress: (p: Progress) => void, now: () => number = () => performance.now()): Promise<WalkResult> {
  const startedAt = now()
  const { candidates, options, objective } = params
  const baseline = withoutBounds(params.baseline)
  const folds = planFolds(options.start, options.end, params.trainYears, params.testYears, params.dates)
  const total = folds.length * (candidates.length + 2)
  let done = 0
  let jobs = 0
  const tick = (n: number): void => {
    done += n
    jobs += n
    onProgress({ done, total })
  }
  const results: FoldResult[] = []
  for (const fold of folds) {
    const train = await runJobs(
      compare,
      params.summarize,
      candidates.map((c) => ({ portfolio: portfolioOf(c, baseline.rebalance), options: { ...options, start: fold.trainStart, end: fold.trainEnd } })),
      isCancelled,
      tick,
    )
    const values = train.map((r) => objectiveValue(r, objective))
    let best = -1
    values.forEach((v, i) => {
      if (v !== null && (best < 0 || v > values[best]!)) best = i
    })
    const chosen = best >= 0 ? candidates[best]! : null
    const testOptions = { ...options, start: fold.testStart, end: fold.testEnd }
    const [chosenRun, baseRun] = await runJobs(
      compare,
      params.summarize,
      [{ portfolio: chosen ? portfolioOf(chosen, baseline.rebalance) : baseline, options: testOptions }, { portfolio: baseline, options: testOptions }],
      isCancelled,
      tick,
    )
    results.push({
      fold,
      chosen,
      trainValue: best >= 0 ? values[best]! : null,
      chosenGrowth: chosen && chosenRun ? chosenRun.metrics.twrEnd : null,
      baselineGrowth: baseRun?.metrics.twrEnd ?? null,
      chosenValue: chosen ? objectiveValue(chosenRun ?? null, objective) : null,
      baselineValue: objectiveValue(baseRun ?? null, objective),
      actualShare: chosen ? actualShareOf(chosenRun ?? null) : null,
    })
  }
  const both = results.filter((r) => r.chosenGrowth !== null && r.baselineGrowth !== null)
  const chain = (pick: (r: FoldResult) => number): number | null => (both.length === 0 ? null : both.reduce((p, r) => p * pick(r), 1))
  return {
    folds: results,
    chosenChained: chain((r) => r.chosenGrowth!),
    baselineChained: chain((r) => r.baselineGrowth!),
    wins: both.filter((r) => r.chosenGrowth! > r.baselineGrowth!).length,
    compared: both.length,
    distinctPicks: new Set(results.flatMap((r) => (r.chosen ? [JSON.stringify(r.chosen.varied)] : []))).size,
    elapsedMs: now() - startedAt,
    jobs,
  }
}
