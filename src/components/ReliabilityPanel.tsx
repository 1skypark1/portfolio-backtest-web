// The reliability section (docs/SPEC_UI.md §분석 신뢰도) and the compact summary that sits beside the KPIs.
// Every figure comes from `result.reliability`, the manifest, the settings or a live engine run. Nothing is typed in.
//
//   <ReliabilityPanel />    the full section, mounted above the charts.
//   <ReliabilitySummary />  actual-data share, a bar and the one-click actual-only button. Mount it next to the KPI cards.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { DATA_LEVELS, type BacktestResult, type DataLevel } from '../engine/types'
import type { AssetMeta, Manifest, OverlapReport } from '../data/types'
import { getEngineClient } from '../engine-client'
import { MISSING, pct, plain, ratio, sharePct, signedPct } from '../lib/format'
import {
  LEVEL_INFO,
  actualShare,
  buildTimelines,
  computeSensitivity,
  type CompareJobs,
  conditionRows,
  costText,
  fxBasisText,
  gap,
  hasCaution,
  levelLabel,
  nonEtfAssets,
  proxySplit,
  replacedDays,
  replacedShare,
  sourceIdOf,
  splitAssumptions,
  yearTicks,
  DIVIDEND_PROXY_IDS,
  type AssetTimeline,
  type SensitivityRow,
  type TimelineSegment,
} from '../lib/reliability'
import { ruleLabel, ruleTiming } from '../lib/rules'
import { kstLong } from '../lib/kst'
import { buildOptions } from '../state/currency'
import { resolvePeriod } from '../state/period'
import type { Conversion } from '../state/currency'
import { useStore } from '../state/store'
import { Day, wholeFigures } from './Day'
import { HelpTip } from './HelpTip'
import { previewActualOnly } from '../state/actualOnlyPreview'
import { StatusIcon } from './controls'
import { useRun } from './RunContext'
import { EDITOR_TAB_LABEL, ENGINE_ERROR_LEAD, NO_RESULT_LEAD, REASON_IS_ON_THE_CARD, excludedSegment } from './resultLine'
import '../styles/reliability.css'

const PANEL_ID = 'reliability'
const TITLE_ID = 'reliability-title'

// Headings that other sentences of the panel name ("“구간별 출처와 주석”에 그대로 있습니다"), so a sentence and its heading are one string.
const SOURCES_TITLE = '구간별 출처와 주석'
const SENSITIVITY_TITLE = '대체지표 민감도: SCHD와 SCHD_ALT_DVY'

/* ------------------------------------------------------------------ shared pieces */

function useActiveResult(): BacktestResult | null {
  const { state } = useStore()
  const { view } = useRun()
  return view.results.find((r) => r.portfolioId === state.ui.activePortfolioId) ?? view.results[0] ?? null
}

function assetName(manifest: Manifest, id: string): string {
  return manifest.assets[id]?.nameKo ?? id
}

function sharesOf(result: BacktestResult): Record<DataLevel, number> {
  const out = {} as Record<DataLevel, number>
  for (const level of DATA_LEVELS) out[level] = result.reliability.byLevel[level] ?? 0
  return out
}

function LevelBar({ shares, label, minLabelShare = 0.16 }: { shares: Record<DataLevel, number>; label: string; minLabelShare?: number }) {
  const shown = DATA_LEVELS.filter((level) => shares[level] > 0)
  return (
    <ul className="level-bar" role="img" aria-label={label} data-testid="level-bar">
      {shown.map((level) => (
        <li key={level} className={`level-bar__seg lv lv--${level}`} style={{ flex: `${shares[level]} 1 0` }} title={`${levelLabel(level)} ${sharePct(shares[level])}`} data-level={level}>
          {shares[level] >= minLabelShare ? <span className="lv__label">{`${LEVEL_INFO[level].short} ${sharePct(shares[level], 0)}`}</span> : null}
        </li>
      ))}
    </ul>
  )
}

function shareSentence(shares: Record<DataLevel, number>): string {
  const parts = DATA_LEVELS.filter((level) => shares[level] > 0).map((level) => `${levelLabel(level)} ${sharePct(shares[level])}`)
  return parts.length > 0 ? parts.join(', ') : '구간 없음'
}

function CautionGlyph() {
  return (
    <svg className="timeline__caution" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5l6 11H2l6-11zM8 6.5v3.5M8 11.6v.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/* ------------------------------------------------------------------ summary beside the KPIs */

function scrollToPanel(): void {
  const panel = document.getElementById(PANEL_ID)
  if (!panel) return
  panel.scrollIntoView({ block: 'start' })
  const title = document.getElementById(TITLE_ID)
  if (title) title.focus({ preventScroll: true })
}

export function ReliabilitySummary() {
  const { state, dispatch } = useStore()
  const { view, data } = useRun()
  const active = useActiveResult()
  const { settings } = state
  const actualOnly = settings.dataMode === 'actualOnly'

  // What switching would do, computed directly from each asset's actualFrom metadata so the button can say where the
  // start moves to without spawning a full background backtest on every edit.
  // The switch applies to the whole comparison, so any compared portfolio with replaced data makes it available.
  const anyReplaced = view.results.some((r) => replacedShare(r) > 0)
  const needsPreview = !actualOnly && anyReplaced
  const excludedIds = useMemo(
    () => new Set(view.failures.filter((f) => f.reason !== 'no_actual_data' && f.reason !== 'invalid_weights').map((f) => f.portfolioId)),
    [view.failures],
  )
  const preview = useMemo(
    () => (needsPreview ? previewActualOnly(data.dataset, state.portfolios, settings, excludedIds) : null),
    [needsPreview, data.dataset, state.portfolios, settings, excludedIds],
  )

  const switchTo = (dataMode: 'extended' | 'actualOnly'): void => dispatch({ type: 'setSettings', patch: { dataMode } })
  const requestedStart = resolvePeriod(settings, data.dataset.dates).start
  const noActualFailures = view.failures.filter((f) => f.reason === 'no_actual_data')

  if (!active) {
    return (
      <section className="plate panel panel--slim rel-summary" aria-label="데이터 신뢰도 요약" data-testid="reliability-summary">
        <p className="rel-summary__lead">
          <StatusIcon kind={actualOnly ? 'warning' : 'critical'} />
          <span>
            <strong>실제 데이터 비율을 표시할 결과가 없습니다.</strong>{' '}
            {actualOnly && noActualFailures.length > 0 ? '선택한 종목 중 실제 실적이 없는 종목이 있어 실제 ETF 데이터만으로는 결과를 만들지 않았습니다.' : '비중이나 기간 문제로 계산된 포트폴리오가 없습니다.'}
          </span>
        </p>
        {actualOnly ? (
          <div className="rel-summary__actions">
            <button type="button" className="btn" onClick={() => switchTo('extended')} data-testid="actual-only-off">
              합성·대체 포함 장기 비교로 돌아가기
            </button>
          </div>
        ) : null}
      </section>
    )
  }

  const shares = sharesOf(active)
  const actual = actualShare(active)
  const replaced = replacedShare(active)
  const allActual = replaced === 0
  const activeNonEtf = nonEtfAssets(active.assetIds, data.manifest.assets)
  const comparedNonEtf = [...new Set(view.results.flatMap((r) => nonEtfAssets(r.assetIds, data.manifest.assets)))]
  const nonEtfHint = comparedNonEtf.length > 0 ? ` ETF가 아닌 상품의 실제 실적: ${comparedNonEtf.join(', ')}.` : ''

  let previewHint: ReactNode = null
  let canSwitch = true
  if (preview) {
    if (preview.resultCount === 0) {
      canSwitch = false
      // A reason that is already on a portfolio's card (a weight or limit that fails every run, as when the last result is held) is not
      // written here a second time (#60). One that is on no card (no actual data, a start the data cannot cover) still is.
      const own = preview.noActualFailures[0]
      previewHint = `실제 데이터만으로는 결과를 만들 수 없습니다. ${own ? own.message : `“${EDITOR_TAB_LABEL}”에서 비중이나 한도를 먼저 고치세요.`}`
    } else {
      // Only the portfolios this switch itself drops. One already failing for its weights is said elsewhere.
      const excluded = preview.noActualFailures.length
      previewHint = `${preview.start === view.start ? '시작일은 그대로입니다.' : `시작일이 ${view.start}에서 ${preview.start}로 바뀝니다.`}${excluded > 0 ? ` 실제 데이터가 부족한 ${excluded}개 포트폴리오는 비교에서 빠집니다.` : ''}`
    }
  }

  return (
    <section className="plate panel panel--slim rel-summary" aria-label="데이터 신뢰도 요약" data-testid="reliability-summary" data-actual-only={actualOnly}>
      <div className="rel-summary__head">
        <p className="rel-summary__lead">
          <StatusIcon kind={allActual && activeNonEtf.length === 0 ? 'good' : 'warning'} />
          <span>
            {view.results.length > 1 ? `${active.portfolioName}: ` : null}실제 데이터 <strong data-testid="actual-share">{sharePct(actual)}</strong>
            {allActual ? ', 분석 구간 전체가 실제 상품 실적입니다.' : `, 대체·합성 등 ${sharePct(replaced)}`}
            {activeNonEtf.length > 0 ? ` ETF가 아닌 상품: ${activeNonEtf.join(', ')}.` : null}
            {allActual && anyReplaced ? ' 비교 중인 다른 포트폴리오에는 대체·합성 구간이 있습니다.' : null}
          </span>
        </p>
        <button type="button" className="rel-summary__more" onClick={scrollToPanel}>
          신뢰도 자세히
        </button>
      </div>
      <LevelBar shares={shares} label={`${active.portfolioName}의 데이터 수준: ${shareSentence(shares)}`} />
      <div className="rel-summary__actions">
        {actualOnly ? (
          <button type="button" className="btn" onClick={() => switchTo('extended')} data-testid="actual-only-off">
            합성·대체 포함 장기 비교로 돌아가기
          </button>
        ) : !anyReplaced ? null : (
          <button type="button" className="btn" disabled={!canSwitch} onClick={() => switchTo('actualOnly')} data-testid="actual-only-on">
            실제 ETF 데이터만 보기
          </button>
        )}
        <p className="rel-summary__hint" role="status" data-testid="actual-only-hint">
          {actualOnly
            ? requestedStart === view.start
              ? `실제 ETF 데이터만 쓰는 중입니다. 시작일은 요청한 ${view.start} 그대로입니다.${nonEtfHint}`
              : `실제 ETF 데이터만 쓰는 중입니다. 선택한 종목의 실제 실적과 거래일에 맞춰 시작일을 ${requestedStart}에서 ${view.start}로 조정했습니다.${noActualFailures.length > 0 ? ` 실제 실적이 없는 ${noActualFailures.length}개 포트폴리오는 비교에서 뺐습니다.` : ''}${nonEtfHint}`
            : previewHint}
        </p>
      </div>
    </section>
  )
}

/** The one line above the pinned chart. It says how much of the picture is real, and what is wrong when nothing can be drawn. */
export function ReliabilityLine({ onEvidence }: { onEvidence(): void }) {
  const { view } = useRun()
  const active = useActiveResult()
  const excluded = view.failures.map((f) => f.name)

  // The engine itself failed: say so here, where the eye already is, and keep whatever was on screen before.
  if (view.error) {
    return (
      <div className="trust trust--bad" data-testid="reliability-line" data-error="true" role="alert">
        <StatusIcon kind="critical" />
        <p className="trust__text">
          <b>{ENGINE_ERROR_LEAD}</b> {view.error}
        </p>
      </div>
    )
  }

  if (!active) {
    return (
      <div className="trust trust--bad" data-testid="reliability-line" role="status">
        <StatusIcon kind="warning" />
        <p className="trust__text">
          <b>{NO_RESULT_LEAD}</b> {view.failures.length > 0 ? REASON_IS_ON_THE_CARD : `“${EDITOR_TAB_LABEL}”에서 비중과 기간을 확인하세요.`}
        </p>
      </div>
    )
  }
  const actual = actualShare(active)
  const replaced = replacedShare(active)
  return (
    <div className="trust" data-testid="reliability-line" data-held={view.held} role="status">
      <StatusIcon kind={replaced === 0 ? 'good' : 'warning'} />
      <p className="trust__text">
        {view.held ? (
          <>
            <b>마지막 결과를 흐리게 표시 중.</b> {REASON_IS_ON_THE_CARD}
          </>
        ) : (
          <>
            <b data-testid="trust-share">실제 데이터 {sharePct(actual, 0)}</b>
            {replaced === 0 ? ', 전 구간이 실제 상품 실적' : `, 대체·합성 ${sharePct(replaced, 0)}`}
            {excluded.length > 0 ? ` · ${excludedSegment(excluded)}` : ''}
          </>
        )}
      </p>
      <button type="button" className="trust__more" onClick={onEvidence}>
        근거
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ the full panel */

function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="facts" data-testid="reliability-facts">
      {rows.map((row) => (
        <div key={row.label} className="facts__row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Picker({ results, activeId, onSelect }: { results: readonly BacktestResult[]; activeId: string; onSelect(id: string): void }) {
  if (results.length < 2) return null
  return (
    <div className="rel__picker" role="group" aria-label="신뢰도를 볼 포트폴리오">
      {results.map((r) => (
        <button key={r.portfolioId} type="button" className="rel__pick" aria-pressed={r.portfolioId === activeId} onClick={() => onSelect(r.portfolioId)}>
          <span className="rel__pick-name">{r.portfolioName}</span>
          <span className="rel__pick-share">실제 {sharePct(actualShare(r), 0)}</span>
        </button>
      ))}
    </div>
  )
}

function LevelOverview({ result }: { result: BacktestResult }) {
  const shares = sharesOf(result)
  return (
    <div className="rel__block">
      <div className="title-tip">
        <h3 className="subsection-title">데이터 수준별 비율</h3>
        <HelpTip
          title="데이터 수준별 비율"
          paragraphs={['각 종목의 수익률 일수에 목표 비중을 곱해 합친 비율입니다. 소수 첫째 자리까지 반올림하므로 합이 100%에서 0.1%p쯤 어긋날 수 있습니다.']}
        />
      </div>
      <LevelBar shares={shares} label={`${result.portfolioName}의 데이터 수준: ${shareSentence(shares)}`} minLabelShare={0.12} />
      <ul className="level-legend" aria-label="데이터 수준 설명">
        {DATA_LEVELS.map((level) => (
          <li key={level} data-empty={shares[level] === 0}>
            <span className={`lv-swatch lv lv--${level}`} aria-hidden="true" />
            <span>
              <span className="level-legend__name">{levelLabel(level)}</span>
              <span className="level-legend__share">{sharePct(shares[level])}</span>
              {/* What a level means includes its limits ("그때 실제로 투자할 수 있던 성과가 아닙니다"): a warning, it stays. */}
              <span className="level-legend__meaning">{LEVEL_INFO[level].meaning}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function CautionList({ segments }: { segments: readonly TimelineSegment[] }) {
  if (segments.length === 0) return null
  return (
    <ul>
      {segments.map((s) => (
        <li key={`${s.sourceId}|${s.usedStart}`}>
          <strong>
            <Day day={s.usedStart} /> ~ <Day day={s.usedEnd} />
          </strong>
          : {wholeFigures(s.note ?? '')}
        </li>
      ))}
    </ul>
  )
}

function segmentSummary(segment: TimelineSegment): string {
  return `${segment.usedStart}부터 ${segment.usedEnd}까지 ${levelLabel(segment.level)}, 출처 ${segment.sourceLabel}`
}

function Timelines({ result, manifest }: { result: BacktestResult; manifest: Manifest }) {
  const timelines = useMemo(() => buildTimelines(result), [result])
  const ticks = useMemo(() => yearTicks(result.start, result.end).filter((t) => t.leftPct <= 92), [result.start, result.end])
  return (
    <div className="rel__block">
      <div className="title-tip">
        <h3 className="subsection-title">종목별 데이터 수준 타임라인</h3>
        <HelpTip
          title="종목별 데이터 수준 타임라인"
          paragraphs={[`${result.start}부터 ${result.end}까지 종목마다 어느 구간이 어떤 데이터인지 보여 줍니다. 삼각형 표시는 출처가 주의를 적어 둔 구간이고, 내용은 “${SOURCES_TITLE}”에 그대로 있습니다.`]}
        />
      </div>
      <ol className="timeline" data-testid="reliability-timelines">
        {timelines.map((line) => (
          <TimelineRow key={line.assetId} line={line} manifest={manifest} ticks={ticks} showAxis={line === timelines[timelines.length - 1]} />
        ))}
      </ol>
    </div>
  )
}

function TimelineRow({ line, manifest, ticks, showAxis }: { line: AssetTimeline; manifest: Manifest; ticks: ReturnType<typeof yearTicks>; showAxis: boolean }) {
  const label = `${line.assetId}: ${line.segments.map(segmentSummary).join('; ')}`
  return (
    <li className="timeline__row" data-asset={line.assetId}>
      <div className="timeline__who">
        <span className="timeline__ticker">{line.assetId}</span>
        <span className="timeline__weight">목표 {pct(line.weight, 1)}</span>
      </div>
      <div className="timeline__track" role="img" aria-label={label}>
        {line.segments.map((segment) => (
          <div
            key={`${segment.sourceId}|${segment.usedStart}`}
            className={`timeline__seg lv lv--${segment.level}`}
            style={{ left: `${segment.leftPct}%`, width: `${segment.widthPct}%` }}
            title={`${segmentSummary(segment)}, ${plain(segment.days)}일`}
            data-level={segment.level}
          >
            {segment.widthPct >= 12 ? <span className="lv__label">{LEVEL_INFO[segment.level].short}</span> : null}
            {segment.caution ? <CautionGlyph /> : null}
          </div>
        ))}
      </div>
      <p className="timeline__split">
        {assetName(manifest, line.assetId)} · {wholeFigures(shareSentence(line.levelShares))}
      </p>
      {showAxis ? (
        <div className="timeline__axis" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick.label} className="timeline__tick" style={{ left: `${tick.leftPct}%` }}>
              {tick.label}
            </span>
          ))}
        </div>
      ) : null}
    </li>
  )
}

function SourceTable({ result, manifest }: { result: BacktestResult; manifest: Manifest }) {
  const sources = useMemo(() => new Map(manifest.sources.map((s) => [s.id, s])), [manifest.sources])
  const rows = useMemo(() => buildTimelines(result).flatMap((line) => line.segments.map((segment) => ({ assetId: line.assetId, segment }))), [result])
  return (
    <div className="rel__block">
      <div className="title-tip">
        <h3 className="subsection-title">{SOURCES_TITLE}</h3>
        <HelpTip title={SOURCES_TITLE} paragraphs={[`${result.portfolioName}에 쓰인 모든 데이터 구간입니다. 사용 구간은 수익률이 실제로 적용된 날짜이고, 주석은 데이터 파일에 적힌 그대로입니다.`]} />
      </div>
      <div className="scroll-x" tabIndex={0} role="region" aria-label="구간별 출처 표">
        <table className="data-table data-table--wrap" data-testid="source-table">
          <caption className="visually-hidden">{result.portfolioName}의 구간별 데이터 출처와 주석</caption>
          <thead>
            <tr>
              <th scope="col">종목</th>
              <th scope="col">수준</th>
              <th scope="col">출처</th>
              <th scope="col">사용 구간</th>
              <th scope="col" className="num">
                일수
              </th>
              <th scope="col">주석</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ assetId, segment }) => {
              const source = sources.get(segment.sourceId)
              return (
                <tr key={`${assetId}|${segment.sourceId}|${segment.usedStart}`}>
                  <th scope="row">{assetId}</th>
                  <td>
                    <span className="data-table__flag">
                      <span className={`lv-swatch lv lv--${segment.level}`} style={{ marginTop: 0 }} aria-hidden="true" />
                      {levelLabel(segment.level)}
                    </span>
                  </td>
                  <td>
                    {segment.sourceLabel}
                    {source ? (
                      <span className="data-table__sub">
                        {source.retrievedAt.slice(0, 10)} 수집{source.stale ? ', 이번 갱신에서 받지 못해 저장본 사용' : ''}
                      </span>
                    ) : null}
                  </td>
                  <td className="num">
                    {segment.usedStart} ~ {segment.usedEnd}
                  </td>
                  <td className="num">{plain(segment.days)}</td>
                  <td className="data-table__note">{segment.note ? segment.note : MISSING}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ callouts */

function VerbatimQuote({ text, cite }: { text: string; cite: string }) {
  return (
    <blockquote className="callout__quote">
      {wholeFigures(text)}
      <cite>{cite}</cite>
    </blockquote>
  )
}

/** SCHD and its DVY twin: where the real fund is replaced, by what, and the manifest's own warning, word for word. */
function DividendProxyNotice({ result, manifest, only, sensitivityShown = true }: { result: BacktestResult; manifest: Manifest; only?: readonly string[]; sensitivityShown?: boolean }) {
  const held = result.assetIds.filter((id) => (DIVIDEND_PROXY_IDS as readonly string[]).includes(id) && (only === undefined || only.includes(id)))
  const timelines = useMemo(() => buildTimelines(result), [result])
  if (held.length === 0) return null
  return (
    <>
      {held.map((id) => {
        const line = timelines.find((t) => t.assetId === id)
        const replaced = line?.segments.filter((s) => s.level !== 'ACTUAL_ETF') ?? []
        const note = manifest.assets[id]?.note
        if (replaced.length === 0) {
          if (only) return null
          return (
            <div key={id} className="callout callout--quiet" data-testid={`notice-${id}`}>
              <p>
                <StatusIcon kind="good" /> {id}: 분석 구간 전체가 실제 ETF 실적이어서 대체지표 안내가 필요 없습니다.
              </p>
            </div>
          )
        }
        const first = replaced[0]!
        const last = replaced[replaced.length - 1]!
        const sourceLabels = [...new Set(replaced.map((s) => s.sourceLabel))]
        const cautions = replaced.filter((s) => s.caution && s.note)
        return (
          <div key={id} className="callout" role="note" data-testid={`notice-${id}`}>
            <h4 className="callout__title">
              <StatusIcon kind="warning" />
              <span>
                {id}의 <Day day={first.usedStart} /> ~ <Day day={last.usedEnd} /> 구간은 실제 {id} 성과도, 공식 지수 성과도 아닙니다
              </span>
            </h4>
            <p>
              이 구간은 {sourceLabels.join(', ')}의 수익률로 대신 채웠습니다.{' '}
              {sensitivityShown ? `“${SENSITIVITY_TITLE}”에서 다른 대체지표로 바꿨을 때 결과가 얼마나 달라지는지 볼 수 있습니다.` : '다른 대체지표로 바꾼 결과는 iPad와 Mac에서 볼 수 있습니다.'}
            </p>
            {note ? <VerbatimQuote text={note} cite={`데이터 주석 (${id})`} /> : null}
            <CautionList segments={cautions} />
          </div>
        )
      })}
    </>
  )
}

/** Synthetic leverage: the formula as the manifest states it, and the measured direction of its error. */
function SyntheticLeverageNotice({ result, manifest }: { result: BacktestResult; manifest: Manifest }) {
  const timelines = useMemo(() => buildTimelines(result), [result])
  const assumption = manifest.assumptions.qldSynthetic
  const synthetic = timelines.filter((t) => t.segments.some((s) => sourceIdOf(s).startsWith('synthetic:qld')))
  if (synthetic.length === 0 || !assumption) return null
  const ids = synthetic.map((t) => t.assetId)
  const reports = manifest.overlapReports.filter((r) => ids.includes(r.assetId))
  const report = reports[0]
  // The sign is the measured one (actual minus synthetic): negative means the synthetic run was the better of the two.
  const optimistic = report ? report.annualizedReturnGapPct < 0 : null
  const segments = synthetic.flatMap((t) => t.segments.filter((s) => sourceIdOf(s).startsWith('synthetic:qld')))
  const first = segments[0]!
  const last = segments[segments.length - 1]!
  return (
    <div className="callout" role="note" data-testid="notice-leverage">
      <h4 className="callout__title">
        <StatusIcon kind="warning" />
        <span>
          {ids.join(', ')}의 <Day day={first.usedStart} /> ~ <Day day={last.usedEnd} /> 구간은 계산해 만든 합성 수익률입니다
          {optimistic === true ? '. 같은 식을 실제 구간에 적용했을 때 실제보다 높게 나와 낙관적일 가능성이 큽니다' : ''}
        </span>
      </h4>
      <p>
        <strong>{assumption.label}</strong>: {assumption.value}
      </p>
      {assumption.note ? <VerbatimQuote text={assumption.note} cite="데이터 주석 (합성 식)" /> : null}
      {report ? (
        <p>
          실제 상품이 있는 중첩 구간 <Day day={report.start} /> ~ <Day day={report.end} />에서 실제와 합성의 연환산 수익률 차(실제 − 합성)는 {signedPct(report.annualizedReturnGapPct / 100)}p, 추적오차는 연 {pct(report.annualizedTrackingErrorPct / 100)}입니다. 식의 모수를 이 구간에 맞춰 고치지 않았습니다.
        </p>
      ) : null}
    </div>
  )
}

/** A real product that is not what the mode's name says, or whose own history carries a warning. Quotes the data's notes. */
function ProductNotice({ result, manifest, only }: { result: BacktestResult; manifest: Manifest; only?: readonly string[] }) {
  const timelines = useMemo(() => buildTimelines(result), [result])
  const nonEtf = nonEtfAssets(result.assetIds, manifest.assets)
  const cautioned = timelines.filter((t) => t.segments.some((s) => s.level === 'ACTUAL_ETF' && s.caution))
  const ids = [...new Set([...nonEtf, ...cautioned.map((t) => t.assetId)])].filter((id) => only === undefined || only.includes(id))
  if (ids.length === 0) return null
  return (
    <>
      {ids.map((id) => {
        const segments = timelines.find((t) => t.assetId === id)?.segments.filter((s) => s.level === 'ACTUAL_ETF' && s.caution && s.note) ?? []
        return (
          <div key={id} className="callout" role="note" data-testid={`notice-product-${id}`}>
            <h4 className="callout__title">
              <StatusIcon kind="warning" />
              <span>{nonEtf.includes(id) ? `${id}는 ETF가 아니라 ${manifest.assets[id]?.productType}입니다` : `${id}의 실제 실적에는 출처 주의 구간이 있습니다`}</span>
            </h4>
            <CautionList segments={segments} />
          </div>
        )
      })}
    </>
  )
}

/** What the selected portfolio's own notices leave out from the rest of the comparison, each asset once. */
function ComparedNotices({ active, results, manifest }: { active: BacktestResult; results: readonly BacktestResult[]; manifest: Manifest }) {
  const seen = new Set(active.assetIds)
  const others = results
    .filter((r) => r.portfolioId !== active.portfolioId)
    .map((result) => {
      const added = result.assetIds.filter((id) => !seen.has(id))
      for (const id of added) seen.add(id)
      return { result, added }
    })
    .filter(({ added }) => added.length > 0)
  const isSynthetic = (r: BacktestResult): boolean => r.reliability.segments.some((s) => sourceIdOf(s).startsWith('synthetic:qld'))
  const leverage = isSynthetic(active) ? undefined : results.find(isSynthetic)
  return (
    <div data-testid="compared-notices" style={{ display: 'contents' }}>
      {others.map(({ result, added }) => (
        <DividendProxyNotice key={result.portfolioId} result={result} manifest={manifest} only={added} />
      ))}
      {others.map(({ result, added }) => (
        <ProductNotice key={result.portfolioId} result={result} manifest={manifest} only={added} />
      ))}
      {leverage ? <SyntheticLeverageNotice result={leverage} manifest={manifest} /> : null}
    </div>
  )
}

/* ------------------------------------------------------------------ SCHD vs SCHD_ALT_DVY, run live */

/** The engine channel of the sensitivity runs: behind the screen's own run and the preview. */
const SENSITIVITY_CHANNEL = 'sensitivity'

/**
 * The sensitivity runs in the engine worker once the screen is settled; the last settled rows stay up while a newer
 * edit computes, as the results beside them do, and with none to keep up it is pending, not "no SCHD". A `null` answer
 * means a newer request superseded this one and leaves state untouched; only a rejection is shown as a failure.
 */
const SENSITIVITY_DEBOUNCE_MS = 250

interface SensitivityState {
  rows: SensitivityRow[]
  failed: boolean
  forKey: object | null
}

function useSensitivity(): { rows: SensitivityRow[]; failed: boolean; pending: boolean } {
  const { state } = useStore()
  const { view, data } = useRun()
  const inputKey = useMemo(() => ({}), [view, data.dataset, state.portfolios, state.settings])
  const [sensitivity, setSensitivity] = useState<SensitivityState>({ rows: [], failed: false, forKey: null })
  useEffect(() => {
    if (view.isStale) return
    let current = true
    const timer = setTimeout(() => {
      const options = { ...buildOptions(data.dataset, state.settings, view.conversion), start: view.start, end: view.end }
      const compare: CompareJobs = async (jobs) => {
        const outcome = await getEngineClient().compare(data.dataset, jobs, SENSITIVITY_CHANNEL)
        return outcome.status === 'ok' ? outcome.results : null
      }
      computeSensitivity(compare, state.portfolios, view.results, options).then(
        (next) => {
          // `null` means a newer request superseded this one, not that the calculation failed.
          if (!current || next === null) return
          setSensitivity({ rows: next, failed: false, forKey: inputKey })
        },
        // A hint is allowed to be missing, but must not impersonate "no SCHD" or keep stale rows.
        () => {
          if (current) setSensitivity({ rows: [], failed: true, forKey: inputKey })
        },
      )
    }, SENSITIVITY_DEBOUNCE_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [inputKey, view, data.dataset, state.portfolios, state.settings])
  const pending = view.isStale || sensitivity.forKey !== inputKey
  return { rows: sensitivity.rows, failed: !pending && sensitivity.failed, pending: pending && sensitivity.rows.length === 0 }
}

function Sensitivity({ activeId }: { activeId: string }) {
  const { rows, failed, pending } = useSensitivity()
  const { money, data } = useRun()
  const split = useMemo(() => proxySplit(data.dataset.assets.SCHD?.segments ?? [], data.dataset.assets.SCHD_ALT_DVY?.segments ?? []), [data.dataset])
  if (pending) {
    return (
      <div className="rel__block" data-testid="sensitivity-pending">
        <h3 className="subsection-title">{SENSITIVITY_TITLE}</h3>
        <p className="note" role="status">대체지표 민감도 비교를 계산하는 중입니다.</p>
      </div>
    )
  }
  if (failed) {
    return (
      <div className="rel__block" data-testid="sensitivity-error">
        <h3 className="subsection-title">{SENSITIVITY_TITLE}</h3>
        <p className="note" role="alert">대체지표 민감도 비교를 계산하지 못했습니다. 잠시 뒤 다시 시도하거나 설정을 바꿔 보세요.</p>
      </div>
    )
  }
  if (rows.length === 0) {
    return (
      <div className="rel__block">
        <h3 className="subsection-title">{SENSITIVITY_TITLE}</h3>
        <p className="note">SCHD를 담은 포트폴리오가 없어 비교하지 않았습니다. SCHD나 SCHD_ALT_DVY를 담으면 이 종목만 서로 바꿔 같은 조건으로 다시 계산한 결과가 여기에 나옵니다.</p>
      </div>
    )
  }
  const active = rows.find((row) => row.portfolioId === activeId) ?? rows[0]!
  const activeCagr = gap(active.schd.result?.metrics.cagr, active.alt.result?.metrics.cagr)
  const sameSeries = active.proxyDays === 0
  return (
    <div className="rel__block" data-testid="sensitivity">
      <div className="title-tip">
        <h3 className="subsection-title">{SENSITIVITY_TITLE}</h3>
        <HelpTip
          title="대체지표 민감도"
          paragraphs={[
            `SCHD의 실제 이전 구간은 뮤추얼펀드 VDIGX로 채웠습니다. 같은 포트폴리오에서 이 종목만 SCHD_ALT_DVY로 바꿔 다시 계산한 값입니다.${split.sharedThrough && split.altFrom ? ` SCHD_ALT_DVY는 ${split.sharedThrough}까지 SCHD와 똑같이 ${split.sharedLabel}을 쓰고, ${split.altFrom}부터 ${split.altLabel}로 잇습니다. 그래서 ${split.sharedThrough}까지는 두 값이 갈리지 않습니다.` : ''} 기간, 리밸런싱, 비용 등 나머지 조건은 그대로입니다. 두 값이 많이 다르면 결과가 대체지표 선택에 좌우된다는 뜻입니다.`,
            '차이는 SCHD로 이은 값에서 SCHD_ALT_DVY로 이은 값을 뺀 것입니다. 금액은 화면과 같은 통화입니다.',
          ]}
        />
      </div>
      {sameSeries ? (
        <p className="note" role="status">
          <StatusIcon kind="good" /> {active.name}은 분석 구간 전체가 실제 SCHD 실적이어서 두 열이 같습니다.
        </p>
      ) : activeCagr !== null ? (
        <p className="note" role="status" data-testid="sensitivity-reading">
          {pct(Math.abs(activeCagr)) === pct(0)
            ? `${active.name}: 이 기간에는 두 값의 CAGR이 소수 둘째 자리까지 같습니다.`
            : `${active.name}: SCHD로 이은 CAGR이 SCHD_ALT_DVY로 이은 값보다 ${pct(Math.abs(activeCagr))}p ${activeCagr >= 0 ? '높습니다' : '낮습니다'}.`}
        </p>
      ) : null}
      <div className="scroll-x" tabIndex={0} role="region" aria-label="대체지표 민감도 표">
        <table className="data-table data-table--sticky" data-testid="sensitivity-table">
          <caption className="visually-hidden">SCHD와 SCHD_ALT_DVY로 각각 이은 포트폴리오 지표 비교</caption>
          <thead>
            <tr>
              <th scope="col">포트폴리오</th>
              <th scope="col">CAGR SCHD</th>
              <th scope="col">CAGR ALT_DVY</th>
              <th scope="col">차이</th>
              <th scope="col">MDD SCHD</th>
              <th scope="col">MDD ALT_DVY</th>
              <th scope="col">차이</th>
              <th scope="col">최종 평가액 SCHD</th>
              <th scope="col">최종 평가액 ALT_DVY</th>
              <th scope="col">차이</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const a = row.schd.result
              const b = row.alt.result
              const failure = row.schd.failure ?? row.alt.failure
              const finalGap = a && b && b.finalValue !== 0 ? a.finalValue / b.finalValue - 1 : null
              return (
                <tr key={row.portfolioId} data-active={row.portfolioId === active.portfolioId} data-testid="sensitivity-row">
                  <th scope="row">{row.name}</th>
                  {failure ? (
                    <td colSpan={9}>계산하지 못했습니다. {failure}</td>
                  ) : (
                    <>
                      <td>{signedPct(a?.metrics.cagr)}</td>
                      <td>{signedPct(b?.metrics.cagr)}</td>
                      <td>{gap(a?.metrics.cagr, b?.metrics.cagr) === null ? MISSING : `${signedPct(gap(a?.metrics.cagr, b?.metrics.cagr))}p`}</td>
                      <td>{pct(a?.metrics.mdd)}</td>
                      <td>{pct(b?.metrics.mdd)}</td>
                      <td>{gap(a?.metrics.mdd, b?.metrics.mdd) === null ? MISSING : `${signedPct(gap(a?.metrics.mdd, b?.metrics.mdd))}p`}</td>
                      <td>{a ? money.full(a.finalValue) : MISSING}</td>
                      <td>{b ? money.full(b.finalValue) : MISSING}</td>
                      <td>{signedPct(finalGap)}</td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ overlap reports */

function OverlapRow({ report, meta }: { report: OverlapReport; meta: AssetMeta | undefined }) {
  return (
    <tr>
      <th scope="row">
        {report.assetId}
        {meta ? <span className="data-table__sub">{meta.nameKo}</span> : null}
      </th>
      <td className="data-table__note">{report.proxyLabel}</td>
      <td className="num">
        {report.start} ~ {report.end}
      </td>
      <td className="num">{plain(report.days)}</td>
      <td className="num">{pct(report.annualizedTrackingErrorPct / 100)}</td>
      <td className="num">{signedPct(report.annualizedReturnGapPct / 100)}p</td>
      <td className="num">{ratio(report.correlation, 3)}</td>
    </tr>
  )
}

function OverlapReports({ result, manifest }: { result: BacktestResult; manifest: Manifest }) {
  const reports = manifest.overlapReports.filter((r) => result.assetIds.includes(r.assetId))
  return (
    <div className="rel__block" data-testid="overlap-reports">
      <div className="title-tip">
        <h3 className="subsection-title">중첩 구간 오차</h3>
        <HelpTip
          title="중첩 구간 오차"
          paragraphs={['실제 상품과 대체 시계열이 함께 있던 기간에 둘이 얼마나 벌어졌는지 측정한 값입니다. 측정만 했고 대체 구간을 보정하는 데 쓰지 않았습니다. 수익률 차는 ‘대’ 앞의 시계열에서 뒤의 시계열을 뺀 연환산 값입니다.']}
        />
      </div>
      {reports.length === 0 ? (
        <p className="note">이 포트폴리오의 종목에는 중첩 구간 리포트가 없습니다.</p>
      ) : (
        <>
          <div className="scroll-x" tabIndex={0} role="region" aria-label="중첩 구간 오차 표">
            <table className="data-table data-table--wrap">
              <caption className="data-table__caption visually-hidden">중첩 구간 오차</caption>
              <thead>
                <tr>
                  <th scope="col">종목</th>
                  <th scope="col">비교한 시계열</th>
                  <th scope="col" className="num">
                    중첩 구간
                  </th>
                  <th scope="col" className="num">
                    일수
                  </th>
                  <th scope="col" className="num">
                    추적오차(연)
                  </th>
                  <th scope="col" className="num">
                    수익률 차(연환산)
                  </th>
                  <th scope="col" className="num">
                    상관계수
                  </th>
                </tr>
              </thead>
              <tbody>
                {reports.map((report) => (
                  <OverlapRow key={`${report.assetId}|${report.proxyLabel}`} report={report} meta={manifest.assets[report.assetId]} />
                ))}
              </tbody>
            </table>
          </div>
          {reports.map((report) => (
            <details key={`${report.assetId}|${report.proxyLabel}`} className="rel-details">
              <summary>
                {report.assetId} 연도별 수익률: {report.proxyLabel}
              </summary>
              <div className="scroll-x" tabIndex={0} role="region" aria-label={`${report.assetId} 연도별 괴리`}>
                <table className="data-table data-table--compact">
                  <thead>
                    <tr>
                      <th scope="col">연도</th>
                      <th scope="col">앞 시계열</th>
                      <th scope="col">뒤 시계열</th>
                      <th scope="col">차이</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.byYear.map((year) => (
                      <tr key={year.year}>
                        <th scope="row">{year.year}</th>
                        <td>{signedPct(year.actualPct / 100)}</td>
                        <td>{signedPct(year.proxyPct / 100)}</td>
                        <td>{signedPct((year.actualPct - year.proxyPct) / 100)}p</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          ))}
        </>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ policy and assumptions */

function Policy({ result }: { result: BacktestResult }) {
  const { state } = useStore()
  const { view, data } = useRun()
  const { settings } = state
  const { manifest } = data
  const timing = ruleTiming(result.rebalanceRule, settings.contributionPolicy)
  const { used, other } = splitAssumptions(Object.keys(manifest.assumptions), view.results, {
    fxMatters: settings.displayCurrency === 'KRW' || settings.inputCurrency === 'KRW',
    realMatters: settings.real,
  })
  const checks = manifest.validation.checks ?? []
  const failedChecks = checks.filter((c) => !c.passed)
  const entry = (key: string) => {
    const item = manifest.assumptions[key]!
    return (
      <div key={key} className="assumptions__item">
        <dt>{item.label}</dt>
        <dd className="assumptions__value">{item.value}</dd>
        {item.note ? <dd>{item.note}</dd> : null}
      </div>
    )
  }
  return (
    <div className="rel__block" data-testid="reliability-policy">
      <h3 className="subsection-title">적용한 정책과 가정</h3>
      <Facts
        rows={[
          { label: '리밸런싱', value: `${ruleLabel(result.rebalanceRule)}. ${timing.execution}` },
          { label: '거래비용', value: `${costText(settings)}. ${timing.cost}` },
          {
            label: '세금',
            value:
              settings.taxMode === 'korea'
                ? '한국 세제를 추정한 값입니다. 원화 이동평균 원가와 거래일 환율로 실현손익을 재고 한 해 안에서 통산해 공제 뒤 세율을 매기며, 양도일에 냅니다. 분배금 원천징수와 선입선출 값은 표시용이고 평가액에는 넣지 않았습니다. 세금 추정 표를 보세요.'
                : settings.taxRatePct > 0
                  ? '매도로 실현한 이익에 평균단가법으로 단순 계산한 모델입니다. 공제와 종목 간 손익 통산이 없고 분배금과 최종 청산에는 과세하지 않습니다.'
                  : '세금은 계산에서 제외했습니다. 켜더라도 단순화한 모델이라 실제 세금과 다릅니다.',
          },
          { label: '분배금', value: settings.reinvestDistributions ? '분배락일 종가에 같은 종목으로 재투자했습니다.' : '재투자하지 않고 현금으로 쌓았으며 다음 리밸런싱 때 편입합니다.' },
          { label: '환율', value: fxBasisText(settings, view.conversion) },
          { label: '결측 데이터', value: '데이터가 없는 날을 0으로 채우지 않습니다. 분석 구간에 빈 날이 있으면 그 포트폴리오는 계산하지 않고 이유를 알립니다.' },
          {
            label: '데이터 검증',
            value: manifest.validation.passed ? `${manifest.validation.checkedAt.slice(0, 10)} 기준 검사 ${checks.length}건을 모두 통과했습니다.` : `검사 ${failedChecks.length}건이 실패했습니다. 결과를 신뢰하기 전에 데이터를 다시 만드세요.`,
          },
          { label: '면책', value: '과거 성과는 미래 수익을 보장하지 않습니다. 이 도구는 투자 자문이 아닙니다.' },
        ]}
      />
      <details className="rel-details" data-testid="assumptions">
        <summary>데이터 가정 전문 ({used.length + other.length}개)</summary>
        <dl className="assumptions">{used.map(entry)}</dl>
        {other.length > 0 ? (
          <details className="rel-details">
            <summary>이 분석에 직접 쓰이지 않는 가정 ({other.length}개)</summary>
            <dl className="assumptions">{other.map(entry)}</dl>
          </details>
        ) : null}
      </details>
    </div>
  )
}

/* ------------------------------------------------------------------ the phone's sheet */

/** The same segments as the source table, one below the other: what the timeline's "?" names is here too. */
function SourceList({ result }: { result: BacktestResult }) {
  const timelines = useMemo(() => buildTimelines(result), [result])
  return (
    <div className="rel__block">
      <h3 className="subsection-title">{SOURCES_TITLE}</h3>
      <ul className="rel__sources" data-testid="source-list">
        {timelines.flatMap((line) =>
          line.segments.map((segment) => (
            <li key={`${line.assetId}|${segment.sourceId}|${segment.usedStart}`}>
              <b>{line.assetId}</b> <Day day={segment.usedStart} /> ~ <Day day={segment.usedEnd} /> · {levelLabel(segment.level)} · {segment.sourceLabel}
              {segment.note ? <span className="rel__source-note">{wholeFigures(segment.note)}</span> : null}
            </li>
          )),
        )}
      </ul>
    </div>
  )
}

/** Why one result can be trusted as far as it can, asset by asset, without the checks and exports of the full panel (#161). */
export function AssetEvidence({ result, conversion }: { result: BacktestResult; conversion: Conversion }) {
  const { data } = useRun()
  const { manifest } = data
  return (
    <div className="rel" data-testid="asset-evidence">
      <p className="note">
        분석 기간 <Day day={result.start} /> ~ <Day day={result.end} />. 데이터는 <Day day={manifest.dataThrough} />까지, 생성일{' '}
        <time className="day" dateTime={manifest.generatedAt}>
          {kstLong(manifest.generatedAt).slice(0, 10)}
        </time>
        {data.origin === 'local-file' ? ', 직접 불러온 파일' : ''}. 과거 성과는 미래 수익을 보장하지 않습니다.
      </p>
      {/* The won amounts on the screen say nothing of the rate they were turned into won at. */}
      <p className="note">{fxBasisText(conversion, conversion)}</p>
      <Timelines result={result} manifest={manifest} />
      {/* No "?" inside: a phone measures this box, and before iOS 18 a measured box keeps fixed sheets inside it. */}
      <div className="rel__notices">
        <DividendProxyNotice result={result} manifest={manifest} sensitivityShown={false} />
        <SyntheticLeverageNotice result={result} manifest={manifest} />
        <ProductNotice result={result} manifest={manifest} />
      </div>
      <SourceList result={result} />
      <LevelOverview result={result} />
    </div>
  )
}

/* ------------------------------------------------------------------ the panel */

function EmptyState() {
  const { state, dispatch } = useStore()
  const { view, data } = useRun()
  const actualOnly = state.settings.dataMode === 'actualOnly'
  return (
    <div className="callout callout--quiet" data-testid="reliability-empty">
      <h4 className="callout__title">
        <StatusIcon kind="warning" />
        <span>신뢰도를 표시할 결과가 없습니다</span>
      </h4>
      <p>
        {actualOnly && view.failures.some((f) => f.reason === 'no_actual_data')
          ? '실제 ETF 데이터만 쓰는 모드에서는 선택한 모든 종목에 실제 실적이 있어야 합니다. 없는 종목이 있으면 가짜 값을 채우지 않고 결과를 만들지 않습니다.'
          : '비중 합이 100%인지, 기간에 거래일이 있는지 확인하세요.'}
      </p>
      <p>
        데이터는 {data.manifest.dataThrough}까지 있습니다.
      </p>
      {actualOnly ? (
        <div>
          <button type="button" className="btn" onClick={() => dispatch({ type: 'setSettings', patch: { dataMode: 'extended' } })} data-testid="actual-only-off-panel">
            합성·대체 포함 장기 비교로 돌아가기
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function ReliabilityPanel() {
  const { state, dispatch } = useStore()
  const { view, data } = useRun()
  const { manifest } = data
  const active = useActiveResult()
  const { settings } = state

  const header = (
    <header className="rel__head">
      <h2 className="panel__title" id={TITLE_ID} tabIndex={-1}>
        분석 신뢰도
      </h2>
      {/* "숫자를 읽기 전에 확인하세요" asks the reader to act on the trust of the numbers: it stays on the screen (the rule's 애매하면 남긴다). */}
      <p className="rel__lede">이 결과가 실제 상품의 성과에 얼마나 기대고 있는지, 나머지는 무엇으로 채웠는지 보여 줍니다. 숫자를 읽기 전에 확인하세요.</p>
    </header>
  )

  if (!active) {
    return (
      <section id={PANEL_ID} className="plate panel rel" aria-labelledby={TITLE_ID} data-testid="reliability-panel">
        {header}
        <EmptyState />
      </section>
    )
  }

  const requested = resolvePeriod(settings, data.dataset.dates)
  const replaced = replacedShare(active)
  const hasProductNotice = nonEtfAssets(active.assetIds, manifest.assets).length > 0 || active.reliability.segments.some((s) => s.level === 'ACTUAL_ETF' && hasCaution(s.note))
  const leveraged = active.assetIds.filter((id) => manifest.assets[id]?.productType.includes('레버리지'))
  const syntheticLeverage = active.reliability.segments.some((s) => sourceIdOf(s).startsWith('synthetic:qld'))
  const leverageText =
    leveraged.length === 0
      ? '레버리지 상품이 없습니다.'
      : `${leveraged.map((id) => `${id}(${manifest.assets[id]?.index ?? '레버리지'})`).join(', ')}. ${
          syntheticLeverage && manifest.assumptions.qldSynthetic
            ? `실제 상품 이전 구간은 합성입니다: ${manifest.assumptions.qldSynthetic.value}`
            : '분석 구간은 모두 실제 상품 실적이어서 합성 식을 쓰지 않았습니다.'
        }`
  const checks = manifest.validation.checks ?? []
  const periodAdjusted = active.start !== requested.start || active.end !== requested.end
  const costAssumptions = conditionRows(settings, view.conversion, active.start, active.end)
  const rowOf = (label: string): string => costAssumptions.find((r) => r.label === label)?.value ?? MISSING

  return (
    <section id={PANEL_ID} className="plate panel rel" aria-labelledby={TITLE_ID} data-testid="reliability-panel" data-actual-only={settings.dataMode === 'actualOnly'}>
      {header}
      <Picker results={view.results} activeId={active.portfolioId} onSelect={(id) => dispatch({ type: 'setActive', id })} />

      <div className="rel__block">
        <h3 className="subsection-title">{active.portfolioName}</h3>
        <Facts
          rows={[
            {
              label: '분석 기간',
              value: (
                <>
                  {active.start} ~ {active.end}
                  {periodAdjusted ? ` (요청 ${requested.start} ~ ${requested.end}에서 조정)` : ''}
                </>
              ),
            },
            { label: '실제 데이터 비율', value: `${sharePct(actualShare(active))}${replaced > 0 ? `, 대체·합성 등 ${sharePct(replaced)}` : ''}` },
            { label: '데이터 모드', value: rowOf('데이터 모드') },
            {
              label: '데이터 최종 갱신',
              value: (
                <>
                  {manifest.dataThrough}까지, 생성 시각 <time dateTime={manifest.generatedAt}>{manifest.generatedAt}</time>
                  {data.origin === 'local-file' ? ', 직접 불러온 파일' : ''}
                </>
              ),
            },
            { label: '리밸런싱 정책', value: ruleLabel(active.rebalanceRule) },
            { label: '배당 재투자', value: settings.reinvestDistributions ? '재투자' : '재투자하지 않음' },
            { label: '환율 반영', value: fxBasisText(settings, view.conversion) },
            { label: '물가', value: rowOf('물가') },
            { label: '가정 비용', value: costText(settings) },
            { label: '레버리지 계산', value: leverageText },
            { label: '데이터 검증', value: manifest.validation.passed ? `${checks.length}건 통과` : `${checks.filter((c) => !c.passed).length}건 실패` },
          ]}
        />
      </div>

      <LevelOverview result={active} />
      <Timelines result={active} manifest={manifest} />
      <DividendProxyNotice result={active} manifest={manifest} />
      <SyntheticLeverageNotice result={active} manifest={manifest} />
      <ProductNotice result={active} manifest={manifest} />
      <ComparedNotices active={active} results={view.results} manifest={manifest} />
      {replacedDays(active, active.assetIds) === 0 && !hasProductNotice ? (
        <p className="note">
          <StatusIcon kind="good" /> 이 포트폴리오의 모든 종목이 분석 구간 내내 실제 상품 실적입니다.
        </p>
      ) : null}
      <SourceTable result={active} manifest={manifest} />
      <Sensitivity activeId={active.portfolioId} />
      <OverlapReports result={active} manifest={manifest} />
      <Policy result={active} />
    </section>
  )
}
