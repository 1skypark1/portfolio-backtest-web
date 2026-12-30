// 탐색 and walk-forward (docs/ROADMAP.md 추가 포인트 3). No "best" is named: each candidate shows its full-period, held-out
// and actualOnly ranks together, and a full-period winner that falls apart outside the sample says so in words.
// The grid and the folds run in the engine worker through the shared client, on their own channel, in small chunks:
// the screen's own run keeps priority, and "중단" is noticed between chunks.

import { useEffect, useMemo, useRef, useState } from 'react'
import { getEngineClient } from '../engine-client'
import {
  Cancelled,
  GRID_PROBLEM_TEXT,
  afterSyntheticStart,
  commonActualStart,
  holdoutProblem,
  MAX_VARIED,
  OBJECTIVES,
  buildCandidates,
  candidateCount,
  explore,
  planFolds,
  rankShift,
  walkForward,
  type Candidate,
  type Compare,
  type ExploreResult,
  type ExploreRow,
  type Objective,
  type Progress,
  type WalkResult,
} from '../lib/explore'
import { countBounds } from '../lib/bounds'
import { MISSING, pct, ratio, sharePct, weightText } from '../lib/format'
import { yearsBefore } from '../state/period'
import { buildOptions, toEnginePortfolio } from '../state/currency'
import { useStore } from '../state/store'
import { NumberField, Segmented } from './controls'
import { HelpTip } from './HelpTip'
import { useRun } from './RunContext'
import '../styles/explore.css'

const CHANNEL = 'explore'
const STEPS = [5, 10, 20, 25] as const
const PAGE = 15

type Mode = 'grid' | 'walk'

const MODES = [
  { id: 'grid', label: '비중 탐색' },
  { id: 'walk', label: 'walk-forward' },
] as const

type RankKey = 'fullRank' | 'trainRank' | 'testRank' | 'noSyntheticRank' | 'actualRank' | 'mddRank'

const SORTS: readonly { id: RankKey; label: string }[] = [
  { id: 'fullRank', label: '전체 기간' },
  { id: 'trainRank', label: '학습 구간' },
  { id: 'testRank', label: '표본 외' },
  { id: 'noSyntheticRank', label: '합성 제외' },
  { id: 'actualRank', label: '실제 데이터만' },
  { id: 'mddRank', label: '낙폭(MDD)' },
]

function valueText(value: number | null, objective: Objective): string {
  if (value === null) return MISSING
  return objective === 'sharpe' || objective === 'calmar' ? ratio(value) : pct(value)
}

function labelOf(candidate: Candidate): string {
  return Object.entries(candidate.varied)
    .map(([id, w]) => `${id} ${weightText(w)}`)
    .join(' · ')
}

const rankText = (rank: number | null, of: number): string => (rank === null ? MISSING : `${rank}위/${of}`)

/* ------------------------------------------------------------------ results */

function GridResults({ result, objective }: { result: ExploreResult; objective: Objective }) {
  const [sort, setSort] = useState<RankKey>('fullRank')
  const [shown, setShown] = useState(PAGE)
  const n = result.rows.length
  const sorted = useMemo(() => [...result.rows].sort((a, b) => (a[sort] ?? Infinity) - (b[sort] ?? Infinity)), [result.rows, sort])
  const trainLeaders = result.rows.filter((r) => r.trainRank === 1)
  const trainLeader = trainLeaders[0] ?? null
  const fullLeader = result.rows.find((r) => r.fullRank === 1) ?? null
  const label = OBJECTIVES.find((o) => o.id === objective)!.label

  return (
    <div className="explore__result" data-testid="explore-result">
      {trainLeader ? (
        <p className="explore__summary" data-testid="explore-summary">
          학습 구간({result.splitDate}까지) {label} 1위{trainLeaders.length > 1 ? `(공동 ${trainLeaders.length}개 중 첫 후보)` : ''}는 <strong>{labelOf(trainLeader.candidate)}</strong>입니다. 학습에서 고른 이 후보가 표본 외({result.splitDate} 이후)에서는{' '}
          {rankText(trainLeader.testRank, n)}, 합성 구간을 뺀 기간에서는 {rankText(trainLeader.noSyntheticRank, n)}, 실제 데이터만 쓰면 {rankText(trainLeader.actualRank, n)}입니다. 학습 1위가 뒤 구간에서도 앞서지 않으면 그 순위는 한 번뿐인 역사에 맞춘 것입니다.
          {fullLeader ? ` 참고로 전체 기간 1위는 ${labelOf(fullLeader.candidate)}이며, 이 순위에는 표본 외 구간이 이미 들어 있어 표본 외 성적으로 읽을 수 없습니다.` : ''}
        </p>
      ) : (
        <p className="explore__summary">{MISSING}: 엔진이 어떤 후보도 학습 구간에서 계산하지 못했습니다.</p>
      )}
      <p className="explore__note">
        학습 구간은 {result.splitDate}까지, 표본 외는 그 뒤입니다. 합성 제외는 {result.noSyntheticStart}부터, 실제 데이터만은 {result.actualStart}부터로 모든 후보가 같은 시작일을 쓰며, 둘 다 전체 기간보다 짧아 값이 다릅니다. {n}개 후보 × 5개 구간({result.jobs}회)을{' '}
        <span data-testid="explore-elapsed">{(result.elapsedMs / 1000).toFixed(1)}초</span>에 계산했습니다.
      </p>
      <div className="explore__sort">
        <label className="field__label" htmlFor="explore-sort">
          정렬 기준
        </label>
        <select id="explore-sort" className="select" value={sort} data-testid="explore-sort" onChange={(e) => (setSort(e.currentTarget.value as RankKey), setShown(PAGE))}>
          {SORTS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label} 순위
            </option>
          ))}
        </select>
      </div>
      <ol className="explore__rows" data-testid="explore-rows">
        {sorted.slice(0, shown).map((row) => (
          <GridRow key={row.candidate.id} row={row} n={n} objective={objective} />
        ))}
      </ol>
      {shown < n ? (
        <button type="button" className="btn" onClick={() => setShown(shown + PAGE)} data-testid="explore-more">
          더 보기 ({shown}/{n})
        </button>
      ) : null}
    </div>
  )
}

function GridRow({ row, n, objective }: { row: ExploreRow; n: number; objective: Objective }) {
  const shift = rankShift(row)
  return (
    <li className="explore__row" data-testid="explore-row">
      <p className="explore__weights">{labelOf(row.candidate)}</p>
      <dl className="explore__cells">
        <div>
          <dt>전체 기간</dt>
          <dd>
            {valueText(row.full, objective)} <small>{rankText(row.fullRank, n)}</small>
          </dd>
        </div>
        <div>
          <dt>학습 구간</dt>
          <dd>
            {valueText(row.train, objective)} <small>{rankText(row.trainRank, n)}</small>
          </dd>
        </div>
        <div>
          <dt>표본 외</dt>
          <dd>
            {valueText(row.test, objective)} <small>{rankText(row.testRank, n)}</small>
          </dd>
        </div>
        <div>
          <dt>합성 제외</dt>
          <dd>
            {valueText(row.noSynthetic, objective)} <small>{rankText(row.noSyntheticRank, n)}</small>
          </dd>
        </div>
        <div>
          <dt>실제 데이터만</dt>
          <dd>
            {valueText(row.actual, objective)} <small>{rankText(row.actualRank, n)}</small>
          </dd>
        </div>
      </dl>
      <p className="explore__meta">
        MDD {pct(row.fullMdd)} <small>{rankText(row.mddRank, n)}</small> · 실제 ETF 비중 {sharePct(row.actualShare, 0)}
        {shift !== null && shift !== 0 ? ` · 실제 데이터만 쓰면 ${Math.abs(shift)}단계 ${shift > 0 ? '내려갑니다' : '올라갑니다'}` : ''}
      </p>
    </li>
  )
}

function WalkResults({ result, objective }: { result: WalkResult; objective: Objective }) {
  const growth = (g: number | null): string => (g === null ? MISSING : pct(g - 1))
  return (
    <div className="explore__result" data-testid="walk-result">
      {result.folds.length === 0 ? (
        <p className="explore__summary" data-testid="walk-summary">
          기간이 짧아 학습 구간 뒤에 시험 구간을 둘 수 없습니다. 학습 연수를 줄이거나 기간을 늘리세요.
        </p>
      ) : (
        <p className="explore__summary" data-testid="walk-summary">
          학습에서 고른 후보를 시험 구간 {result.compared}개에 이어 붙인 누적 수익은 <strong>{growth(result.chosenChained)}</strong>, 지금 구성을 그대로 둔 경우는 <strong>{growth(result.baselineChained)}</strong>입니다. 고른 후보가 이긴 구간은{' '}
          {result.wins}/{result.compared}개이고, 서로 다른 후보를 {result.distinctPicks}가지 골랐습니다. 매번 다른 후보를 고른다면 학습 구간의 순위가 앞날을 알려 주지 못한다는 뜻입니다.
        </p>
      )}
      <p className="explore__note">
        {result.jobs}회를 <span data-testid="walk-elapsed">{(result.elapsedMs / 1000).toFixed(1)}초</span>에 계산했습니다. 시험 구간 수익은 적립이 있어도 시간가중 지수 기준입니다. 구간마다 새로 시작해 목표 비중으로 사므로, “지금 구성”은 그 구성을 계속 들고 있었다는 뜻이 아니라 구간 첫날 그 비중으로 새로 산 경우입니다. 갈아타며 생기는 매도 비용과 세금은 들어 있지 않습니다.
      </p>
      <ol className="explore__rows" data-testid="walk-rows">
        {result.folds.map((f) => (
          <li key={f.fold.testStart} className="explore__row" data-testid="walk-row">
            <p className="explore__weights">{f.chosen ? labelOf(f.chosen) : `${MISSING}: 학습 구간을 계산하지 못했습니다`}</p>
            <dl className="explore__cells">
              <div>
                <dt>학습</dt>
                <dd>
                  <small>
                    {f.fold.trainStart.slice(0, 7)}~{f.fold.trainEnd.slice(0, 7)}
                  </small>{' '}
                  {valueText(f.trainValue, objective)}
                </dd>
              </div>
              <div>
                <dt>시험</dt>
                <dd>
                  <small>
                    {f.fold.testStart.slice(0, 7)}~{f.fold.testEnd.slice(0, 7)}
                  </small>
                </dd>
              </div>
              <div>
                <dt>고른 후보</dt>
                <dd>{growth(f.chosenGrowth)}</dd>
              </div>
              <div>
                <dt>지금 구성</dt>
                <dd>{growth(f.baselineGrowth)}</dd>
              </div>
            </dl>
            <p className="explore__meta">시험 구간의 실제 ETF 비중 {sharePct(f.actualShare, 0)}</p>
          </li>
        ))}
      </ol>
    </div>
  )
}

/* ------------------------------------------------------------------ panel */

type Outcome = { kind: 'grid'; sig: string; result: ExploreResult; objective: Objective } | { kind: 'walk'; sig: string; result: WalkResult; objective: Objective }

export function ExplorePanel() {
  const { state } = useStore()
  const { view, data } = useRun()
  const active = state.portfolios.find((p) => p.id === state.ui.activePortfolioId) ?? state.portfolios[0]
  const held = useMemo(() => (active ? active.assets.filter((a) => a.weight > 0) : []), [active])

  const [mode, setMode] = useState<Mode>('grid')
  // Null until the user touches the boxes: the first two holdings are the default.
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [step, setStep] = useState<number>(5)
  const [objective, setObjective] = useState<Objective>('cagr')
  const [holdout, setHoldout] = useState(3)
  const [trainYears, setTrainYears] = useState(5)
  const [testYears, setTestYears] = useState(1)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const runId = useRef(0)
  useEffect(() => () => void (runId.current += 1), [])

  // A selection that names an asset the portfolio no longer holds loses it.
  const varied = useMemo(() => {
    const ids = held.map((a) => a.id)
    return chosen === null ? ids.slice(0, 2) : chosen.filter((id) => ids.includes(id))
  }, [held, chosen])

  const base = useMemo(() => Object.fromEntries(held.map((a) => [a.id, a.weight])), [held])
  const grid = useMemo(() => buildCandidates(base, varied, step), [base, varied, step])
  const pool = varied.reduce((s, id) => s + (base[id] ?? 0), 0)
  const count = varied.length >= 2 && step > 0 && pool > 0 ? candidateCount(pool, varied.length, step) : 0

  // The portfolio explored must itself have a result: a weight sum off 100 fails it while the others still run.
  const ready = view.status === 'ready' && !view.isStale && view.start !== '' && view.results.some((r) => r.portfolioId === active?.id)
  const running = progress !== null
  const signature = JSON.stringify([mode, base, active?.rebalance ?? null, varied, step, objective, mode === 'grid' ? [holdout] : [trainYears, testYears], view.start, view.end, state.settings])

  const options = useMemo(() => ({ ...buildOptions(data.dataset, state.settings, view.conversion), start: view.start, end: view.end }), [data.dataset, state.settings, view.conversion, view.start, view.end])
  const folds = useMemo(() => planFolds(options.start, options.end, trainYears, testYears, data.dataset.dates), [options.start, options.end, trainYears, testYears, data.dataset.dates])
  const holdoutBlock = mode === 'grid' && ready ? holdoutProblem(options, holdout) : null

  const compare: Compare = async (jobs) => {
    const answer = await getEngineClient().compare(data.dataset, jobs, CHANNEL)
    return answer.status === 'ok' ? answer.results : null
  }
  const summarize = async (jobs: { portfolio: ReturnType<typeof toEnginePortfolio>; options: typeof options }[]) => {
    const answer = await getEngineClient().summaries(data.dataset, jobs, CHANNEL)
    return answer.status === 'ok' ? answer.summaries : null
  }

  const start = async (): Promise<void> => {
    if (!('candidates' in grid) || !active || !ready) return
    const token = ++runId.current
    const cancelled = (): boolean => runId.current !== token
    setError(null)
    setProgress({ done: 0, total: 1 })
    try {
      if (mode === 'grid') {
        const assets = data.dataset.assets
        const actualStart = commonActualStart(assets, grid.candidates, options.start)
        const noSyntheticStart = afterSyntheticStart(assets, data.dataset.dates, grid.candidates, options.start)
        const result = await explore(compare, { candidates: grid.candidates, options, objective, holdoutYears: holdout, rebalance: active.rebalance, actualStart, noSyntheticStart, summarize }, cancelled, setProgress)
        setOutcome({ kind: 'grid', sig: signature, result, objective })
      } else {
        const baseline = toEnginePortfolio(active)
        const result = await walkForward(compare, { candidates: grid.candidates, baseline, options, objective, trainYears, testYears, dates: data.dataset.dates, summarize }, cancelled, setProgress)
        setOutcome({ kind: 'walk', sig: signature, result, objective })
      }
    } catch (e) {
      if (!cancelled() && !(e instanceof Cancelled)) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!cancelled()) setProgress(null)
    }
  }
  const stop = (): void => {
    runId.current += 1
    setProgress(null)
  }

  if (!active) return null
  const toggle = (id: string): void => setChosen(varied.includes(id) ? varied.filter((v) => v !== id) : [...varied, id])
  const problem = 'problem' in grid ? GRID_PROBLEM_TEXT[grid.problem] : null
  const split = yearsBefore(options.end, holdout)
  const shown = outcome && outcome.kind === mode ? outcome : null

  return (
    <section className="plate panel explore" aria-label="탐색" data-testid="explore-panel">
      <div className="title-tip">
        <h2 className="panel__title">탐색</h2>
        <HelpTip
          title="탐색"
          paragraphs={[
            <>
              <strong>{active.name}</strong>에서 고른 종목의 비중만 바꿔 가며 같은 조건으로 다시 계산합니다. 최고안 하나를 내지 않고, 전체 기간·표본 외·실제 데이터만의 순위를 나란히 보여 줍니다.
            </>,
          ]}
        />
      </div>
      {countBounds(active.bounds) > 0 ? (
        <p className="explore__note" data-testid="explore-bounds-note">
          탐색은 종목별 상하한을 적용하지 않습니다. 후보도 지금 구성(walk-forward의 기준)도 상하한 없이, 허용범위(±%p)만으로 계산합니다.
        </p>
      ) : null}
      {state.settings.taxMode === 'korea' ? (
        <p className="explore__note" data-testid="explore-korea-note">
          한국 세제 추정으로 계산합니다. 후보마다 연간 통산과 선입선출 참고 값을 함께 구하므로 시간이 더 걸립니다.
        </p>
      ) : null}
      <Segmented<Mode> label="탐색 방식" value={mode} options={MODES} onChange={setMode} testId="explore-mode" />

      <fieldset className="explore__assets">
        <legend className="field__label">바꿔 볼 종목 (2~{MAX_VARIED}개, 이들의 비중 합 {weightText(pool)}%를 나눕니다)</legend>
        {held.map((a) => (
          <label key={a.id} className="explore__check">
            <input type="checkbox" checked={varied.includes(a.id)} onChange={() => toggle(a.id)} data-testid={`explore-asset-${a.id}`} />
            <span>
              {a.id} <small>{weightText(a.weight)}%</small>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="field-pair">
        <div className="field">
          <label className="field__label" htmlFor="explore-step">
            비중 간격
          </label>
          <select id="explore-step" className="select" value={step} onChange={(e) => setStep(Number(e.currentTarget.value))} data-testid="explore-step">
            {STEPS.map((s) => (
              <option key={s} value={s}>
                {s}%p
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="explore-objective">
            순위 기준
          </label>
          <select id="explore-objective" className="select" value={objective} onChange={(e) => setObjective(e.currentTarget.value as Objective)} data-testid="explore-objective">
            {OBJECTIVES.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {mode === 'grid' ? (
        <NumberField label="표본 외로 남길 마지막 기간" value={holdout} integer min={1} max={30} suffix="년" onCommit={setHoldout} testId="explore-holdout" />
      ) : (
        <div className="field-pair">
          <NumberField label="학습 기간" value={trainYears} integer min={1} max={30} suffix="년" onCommit={setTrainYears} testId="walk-train" />
          <NumberField label="시험 기간" value={testYears} integer min={1} max={10} suffix="년" onCommit={setTestYears} testId="walk-test" />
        </div>
      )}

      <p className="explore__note" data-testid="explore-plan">
        {problem ??
          holdoutBlock ??
          (mode === 'grid'
            ? `후보 ${count}개 × 5개 구간 = ${count * 5}회. 학습 ${view.start || MISSING}~${split}, 표본 외 ${split}~${view.end || MISSING}.`
            : folds.length === 0
              ? '이 기간에는 학습 뒤에 시험 구간을 둘 수 없습니다.'
              : `후보 ${count}개, 구간 ${folds.length}개 = ${folds.length * (count + 2)}회.`)}
      </p>

      <div className="explore__actions">
        {running ? (
          <button type="button" className="btn" onClick={stop} data-testid="explore-stop">
            중단
          </button>
        ) : (
          <button type="button" className="btn btn--strong" disabled={!ready || problem !== null || holdoutBlock !== null || (mode === 'walk' && folds.length === 0)} onClick={() => void start()} data-testid="explore-run">
            {mode === 'grid' ? '탐색 실행' : 'walk-forward 실행'}
          </button>
        )}
        {!ready ? <span className="explore__note">포트폴리오 결과가 나온 뒤에 실행할 수 있습니다.</span> : null}
      </div>
      {progress ? (
        <div className="explore__progress" data-testid="explore-progress">
          <progress value={progress.done} max={progress.total} aria-label="계산 진행" />
          <span>
            {progress.done}/{progress.total}
          </span>
        </div>
      ) : null}
      {error ? (
        <p className="explore__error" role="alert" data-testid="explore-error">
          계산하지 못했습니다: {error}
        </p>
      ) : null}
      {shown && !running ? (
        <>
          {shown.sig !== signature ? (
            <p className="explore__note" data-testid="explore-outdated">
              탐색 결과는 이전 조건의 것입니다. 다시 실행하면 지금 조건으로 바뀝니다.
            </p>
          ) : null}
          {shown.kind === 'grid' ? <GridResults result={shown.result} objective={shown.objective} /> : <WalkResults result={shown.result} objective={shown.objective} />}
        </>
      ) : null}
    </section>
  )
}
