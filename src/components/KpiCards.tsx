// Every required metric side by side, then the contribution table. The six headline readouts live on the pinned display.

import { memo, useCallback } from 'react'
import type { BacktestResult } from '../engine/types'
import { MISSING, pct, plain, ratio, signedPct, taxText, tone, type Money } from '../lib/format'
import { seriesColorVar } from '../lib/palette'
import { ruleLabel } from '../lib/rules'
import type { PortfolioFailure } from '../state/runComparison'
import { useStore } from '../state/store'
import type { PortfolioDraft } from '../state/types'
import { HelpTip } from './HelpTip'
import { EXCLUDED_TABLE_NOTE } from './resultLine'
import { useRun } from './RunContext'

function extremeYear(result: BacktestResult, pickBest: boolean): string {
  // Partial years are shown as the engine reports them, and marked, so they are not read as full calendar years.
  let chosen: BacktestResult['annualReturns'][number] | null = null
  for (const year of result.annualReturns) {
    if (!chosen || (pickBest ? year.return > chosen.return : year.return < chosen.return)) chosen = year
  }
  if (!chosen) return MISSING
  return `${signedPct(chosen.return)} (${chosen.period}${chosen.partial ? ' 일부' : ''})`
}

function extremeValue(result: BacktestResult, pickBest: boolean): number | null {
  let chosen: number | null = null
  for (const year of result.annualReturns) {
    if (chosen === null || (pickBest ? year.return > chosen : year.return < chosen)) chosen = year.return
  }
  return chosen
}

function recovery(result: BacktestResult): string {
  const { mdd, mddRecoveryDays, mddRecoveryDate } = result.metrics
  if (mdd === 0) return '하락 없음'
  if (mddRecoveryDate === null || mddRecoveryDays === null) return '미회복'
  return `${plain(mddRecoveryDays)}일 (${mddRecoveryDate})`
}

interface MetricRow {
  label: string
  /** How to read it, shown beside the label. */
  hint?: string
  value(result: BacktestResult, money: Money): string
  /** The number whose sign colours the cell. Left out for values that are not gains or losses. */
  sign?(result: BacktestResult): number | null
}

const METRIC_ROWS: readonly MetricRow[] = [
  { label: '최종 평가액', value: (r, m) => m.full(r.finalValue) },
  { label: '누적수익률', hint: 'TWR', value: (r) => signedPct(r.metrics.twrEnd - 1), sign: (r) => r.metrics.twrEnd - 1 },
  { label: 'CAGR', value: (r) => signedPct(r.metrics.cagr), sign: (r) => r.metrics.cagr },
  { label: '변동성', hint: '연율', value: (r) => pct(r.metrics.volatility) },
  { label: 'MDD', value: (r) => pct(r.metrics.mdd), sign: (r) => r.metrics.mdd },
  { label: 'MDD 저점일', value: (r) => (r.metrics.mdd === 0 ? MISSING : r.metrics.mddTroughDate) },
  { label: '회복 기간', hint: '저점부터', value: recovery },
  { label: '샤프', value: (r) => ratio(r.metrics.sharpe) },
  { label: '소르티노', value: (r) => ratio(r.metrics.sortino) },
  { label: '칼마', value: (r) => ratio(r.metrics.calmar) },
  { label: '최고 연도', value: (r) => extremeYear(r, true), sign: (r) => extremeValue(r, true) },
  { label: '최악 연도', value: (r) => extremeYear(r, false), sign: (r) => extremeValue(r, false) },
  { label: '연속 손실', hint: '월간 최장', value: (r) => `${plain(r.metrics.longestLosingMonths)}개월` },
  { label: '거래 횟수', hint: '리밸런싱', value: (r) => `${plain(r.tradeCount)}회` },
  { label: '거래비용', value: (r, m) => m.full(r.totalCost) },
  { label: '세금', value: (r, m) => taxText(m, r.totalTax) },
  { label: '리밸런싱 규칙', value: (r) => ruleLabel(r.rebalanceRule) },
]

/** The colour follows the number as printed: an amount that rounds to zero is neutral, whatever its sign was. */
function pnlTone(text: string, pnl: number): 'up' | 'down' | 'flat' {
  if (!/[1-9]/.test(text)) return 'flat'
  return pnl > 0 ? 'up' : 'down'
}

function signedMoney(text: string, pnl: number): string {
  return pnl > 0 && /[1-9]/.test(text) ? `+${text}` : text
}

function ContributionTable({ result, money, tickerOf }: { result: BacktestResult; money: Money; tickerOf(assetId: string): string }) {
  const total = Object.values(result.contributionUsd).reduce((a, b) => a + b, 0) + result.contributionCash
  return (
    <>
    <div className="title-tip">
      <p className="subsection-title">자산별 수익 기여: {result.portfolioName}</p>
      <HelpTip title="자산별 수익 기여" paragraphs={['일별 손익의 합으로 계산하며 비용과 세금은 빼기 전입니다.']} />
    </div>
    <div className="scroll-x" tabIndex={0} role="region" aria-label="자산별 수익 기여">
      <table className="data-table data-table--compact" data-testid="contribution-table">
        <caption className="visually-hidden">
          자산별 수익 기여: {result.portfolioName}. 일별 손익의 합으로 계산하며 비용과 세금은 빼기 전입니다.
        </caption>
        <thead>
          <tr>
            <th scope="col">종목</th>
            <th scope="col">목표 비중</th>
            <th scope="col">손익</th>
            <th scope="col">손익 비중</th>
          </tr>
        </thead>
        <tbody>
          {result.assetIds.map((id, index) => {
            const pnl = result.contributionUsd[id]!
            return (
              <tr key={id}>
                <th scope="row">{tickerOf(id)}</th>
                <td>{pct(result.targetWeights[index]!, 1)}</td>
                <td className={`tone-${pnlTone(money.full(pnl), pnl)}`}>{signedMoney(money.full(pnl), pnl)}</td>
                <td>{total === 0 ? MISSING : pct(pnl / total, 1)}</td>
              </tr>
            )
          })}
          {result.contributionCash !== 0 ? (
            <tr>
              <th scope="row">현금</th>
              <td>{MISSING}</td>
              <td>{money.full(result.contributionCash)}</td>
              <td>{total === 0 ? MISSING : pct(result.contributionCash / total, 1)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
    </>
  )
}

interface ComparisonProps {
  results: readonly BacktestResult[]
  failures: readonly PortfolioFailure[]
  drafts: readonly PortfolioDraft[]
  money: Money
  activeId: string | null
  onSelect(id: string): void
}

/** Rows are metrics and columns are portfolios, so numbers line up for reading across. It scrolls inside itself at 390. */
const ComparisonTable = memo(function ComparisonTable({ results, failures, drafts, money, activeId, onSelect }: ComparisonProps) {
  const slotOf = new Map(drafts.map((d) => [d.id, d.colorSlot]))
  return (
    <div className="scroll-x" tabIndex={0} role="region" aria-label="포트폴리오 지표 비교">
      <table className="data-table data-table--sticky" data-testid="kpi-table">
        <thead>
          <tr>
            <th scope="col" className="data-table__corner">
              지표
            </th>
            {results.map((r) => (
              <th key={r.portfolioId} scope="col" className={r.portfolioId === activeId ? 'data-table__col data-table__col--on' : 'data-table__col'}>
                <button type="button" className="col-select" aria-pressed={r.portfolioId === activeId} onClick={() => onSelect(r.portfolioId)}>
                  <span className="series-dot" style={{ background: seriesColorVar(slotOf.get(r.portfolioId) ?? 0) }} aria-hidden="true" />
                  {r.portfolioName}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {METRIC_ROWS.map((row) => (
            <tr key={row.label}>
              <th scope="row">
                {row.label}
                {row.hint ? <span className="data-table__hint"> {row.hint}</span> : null}
              </th>
              {results.map((r) => (
                <td key={r.portfolioId} className={row.sign ? `tone-${tone(row.sign(r))}` : undefined}>
                  {row.value(r, money)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {failures.length > 0 ? <p className="note data-table__excluded">{EXCLUDED_TABLE_NOTE}</p> : null}
    </div>
  )
})

export function KpiCards() {
  const { state, dispatch } = useStore()
  const { view, money, data } = useRun()
  const { results, failures } = view
  const active = results.find((r) => r.portfolioId === state.ui.activePortfolioId) ?? results[0] ?? null
  const draft = state.portfolios.find((p) => p.id === active?.portfolioId)
  const onSelect = useCallback((id: string) => dispatch({ type: 'setActive', id }), [dispatch])

  if (!active) {
    return (
      <section className="plate panel" data-testid="kpi-empty">
        <h2 className="panel__title">결과</h2>
        <p className="note">계산된 포트폴리오가 없습니다. 비중을 100%로 맞추거나 조건을 바꾸면 바로 계산합니다.</p>
      </section>
    )
  }
  return (
    <section className="plate panel results" aria-labelledby="results-title" data-testid="kpi-cards">
      <header className="results__head">
        <h2 className="panel__title" id="results-title">
          <span className="series-dot" style={{ background: seriesColorVar(draft?.colorSlot ?? 0) }} aria-hidden="true" />
          {active.portfolioName}
        </h2>
        <p className="results__period">
          {active.start} ~ {active.end}
        </p>
      </header>
      <h3 className="subsection-title">포트폴리오 비교</h3>
      <ComparisonTable results={results} failures={view.held ? [] : failures} drafts={state.portfolios} money={money} activeId={active.portfolioId} onSelect={onSelect} />
      <ContributionTable result={active} money={money} tickerOf={(id) => { const meta = data.manifest.assets[id]; return meta && meta.ticker !== id ? meta.nameKo : (meta?.ticker ?? id) }} />
    </section>
  )
}
