// The lab, in the shape of mock A (docs/design/README.md): a dark display that never scrolls away (numbers, one trust
// line, the growth and drawdown charts) and keys under or beside it that swap the panel that edits the run.
//   phone and tablet: display on top, keys, one scrolling panel; "결과" folds the charts away to give the numbers room.
//   from 1024: the panels in a left column, the display and the results on the right.

import { useEffect, useRef, useState } from 'react'
import type { LoadedData } from '../../data/loadData'
import { useStore } from '../../state/store'
import { Dashboard, DisplayCharts, SeriesLegend } from '../Dashboard'
import { ExplorePanel } from '../ExplorePanel'
import { DcaSummary } from '../DcaSummary'
import { ExportPanel } from '../ExportPanel'
import { KpiCards } from '../KpiCards'
import { OptionsPanel } from '../OptionsPanel'
import { PeriodControls } from '../PeriodControls'
import { PortfolioEditor } from '../PortfolioEditor'
import { RebalanceControls } from '../RebalanceControls'
import { TaxEstimatePanel } from '../TaxEstimatePanel'
import { ReliabilityLine, ReliabilityPanel, ReliabilitySummary } from '../ReliabilityPanel'
import { NoticeBar, RunStatus } from '../RunStatus'
import { useRun } from '../RunContext'
import { Segmented } from '../controls'
import { DisplayReadouts } from './DisplayReadouts'
import { NewDataNotice, StaleDataWarning, type DataUpdate } from './DataUpdateNotice'
import { DataFreshness } from './DataFreshness'
import { GearIcon } from './icons'
import { EDITOR_TAB_LABEL } from '../resultLine'
import { BREAKPOINTS } from './useAppWidth'

export type PanelId = 'comp' | 'cond' | 'exp' | 'res'

const PANEL_KEYS: readonly { id: PanelId; label: string }[] = [
  { id: 'comp', label: EDITOR_TAB_LABEL },
  { id: 'cond', label: '조건' },
  { id: 'exp', label: '탐색' },
  { id: 'res', label: '결과' },
]

const MODE_OPTIONS: readonly { id: 'extended' | 'actualOnly'; label: string }[] = [
  { id: 'extended', label: '합성 포함 장기 비교' },
  { id: 'actualOnly', label: '실제 ETF 데이터만' },
]

const CHART_OPTIONS = [
  { id: 'growth', label: '성장' },
  { id: 'drawdown', label: '낙폭' },
] as const

interface Props {
  data: LoadedData
  update: DataUpdate | null
  appWidth: number
  onOpenSettings(): void
}

export function LabScreen({ data, update, appWidth, onOpenSettings }: Props) {
  const { state, dispatch } = useStore()
  const { view } = useRun()
  const [panel, setPanel] = useState<PanelId>('comp')
  const [chart, setChart] = useState<'growth' | 'drawdown'>('growth')
  const resultsRef = useRef<HTMLDivElement>(null)

  // From 1024 the results sit under the display all the time, so there is no key for them.
  const sideBySide = appWidth >= BREAKPOINTS.wide
  const editing: PanelId = sideBySide && panel === 'res' ? 'comp' : panel
  const showResults = sideBySide || panel === 'res'

  // The trust line's "근거" opens the results where they are not always shown, then scrolls to the evidence once mounted.
  const [wantEvidence, setWantEvidence] = useState(false)
  const showEvidence = (): void => {
    if (!sideBySide) setPanel('res')
    setWantEvidence(true)
  }
  useEffect(() => {
    if (!wantEvidence) return
    setWantEvidence(false)
    const scroller = resultsRef.current
    const target = document.getElementById('reliability')
    if (!scroller || !target) return
    // Scroll the results pane itself: scrollIntoView would also move the pinned frame around it.
    scroller.scrollTo({ top: target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8 })
    document.getElementById('reliability-title')?.focus({ preventScroll: true })
  }, [wantEvidence])

  // Arrow keys move between the keys that are shown; Home and End jump to the ends.
  const onPanelKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const ids = PANEL_KEYS.map((k) => k.id).filter((id) => !(sideBySide && id === 'res'))
    const at = ids.indexOf(editing)
    const next = event.key === 'ArrowRight' ? ids[(at + 1) % ids.length] : event.key === 'ArrowLeft' ? ids[(at - 1 + ids.length) % ids.length] : event.key === 'Home' ? ids[0] : event.key === 'End' ? ids[ids.length - 1] : undefined
    if (!next) return
    event.preventDefault()
    setPanel(next)
    document.getElementById(`key-${next}`)?.focus()
  }

  return (
    <div className="lab" data-panel={editing} data-folded={!sideBySide && panel === 'res'} data-stale={view.isStale} data-engine-mode={view.mode} data-runs={view.runs} data-round-trip-ms={view.roundTripMs ?? undefined} data-engine-ms={view.roundTripMs === null ? undefined : view.elapsedMs} data-testid="lab">
      <h1 className="visually-hidden">백테스트</h1>
      <section className="display" data-surface="dark" aria-label="결과 화면부" data-testid="display">
        {data.origin === 'served' ? <StaleDataWarning generatedAt={data.manifest.generatedAt} /> : null}
        {update ? <NewDataNotice {...update} /> : null}
        <div className="display__bar">
          <DataFreshness data={data} />
          <button type="button" className="display__gear" onClick={onOpenSettings} aria-label="설정 열기" data-testid="open-settings-phone">
            <GearIcon />
          </button>
        </div>
        <div className="display__fixed" data-stale={view.isStale}>
          <DisplayReadouts />
          <ReliabilityLine onEvidence={showEvidence} />
        </div>
        <div className="display__charts" data-stale={view.isStale}>
          <div className="display__chartbar">
            <Segmented<'growth' | 'drawdown'> label="그래프 선택" hideLabel value={chart} options={CHART_OPTIONS} onChange={setChart} testId="chart-switch" />
            <SeriesLegend />
          </div>
          <DisplayCharts kind={chart} />
        </div>
      </section>

      <div className="panelbar" role="tablist" aria-label="조작 패널" data-testid="panelbar" onKeyDown={onPanelKey}>
        {PANEL_KEYS.map((key) => (
          <button
            key={key.id}
            type="button"
            role="tab"
            id={`key-${key.id}`}
            aria-selected={editing === key.id}
            tabIndex={editing === key.id ? 0 : -1}
            aria-controls={key.id === 'res' && !showResults ? undefined : `panel-${key.id}`}
            className="key"
            data-p={key.id}
            onClick={() => setPanel(key.id)}
          >
            {key.label}
          </button>
        ))}
      </div>

      <div className="panels">
        <NoticeBar />
        <div className="panel-pane panel-pane--comp" role="tabpanel" id="panel-comp" aria-labelledby="key-comp" hidden={editing !== 'comp'}>
          <PortfolioEditor />
        </div>
        <div className="panel-pane panel-pane--cond" role="tabpanel" id="panel-cond" aria-labelledby="key-cond" hidden={editing !== 'cond'}>
          <section className="plate panel panel--slim" aria-label="데이터 모드">
            <Segmented
              label="데이터 모드"
              value={state.settings.dataMode}
              options={MODE_OPTIONS}
              onChange={(dataMode) => dispatch({ type: 'setSettings', patch: { dataMode } })}
              testId="data-mode"
            />
          </section>
          <PeriodControls />
          <RebalanceControls />
          <OptionsPanel />
        </div>
        <div className="panel-pane panel-pane--exp" role="tabpanel" id="panel-exp" aria-labelledby="key-exp" hidden={editing !== 'exp'}>
          <ExplorePanel />
        </div>
      </div>

      {showResults ? (
        <div className="lab-results" id="panel-res" ref={resultsRef} role={sideBySide ? undefined : 'tabpanel'} aria-labelledby={sideBySide ? undefined : 'key-res'} data-testid="results">
          <div className="lab-results__in">
            <RunStatus showNotice={!sideBySide} />
            <DcaSummary />
            <ReliabilitySummary />
            <KpiCards />
            <TaxEstimatePanel />
            <ReliabilityPanel />
            <h2 className="section-title lab-results__more">더 자세히</h2>
            <Dashboard />
            <ExportPanel />
          </div>
        </div>
      ) : null}
    </div>
  )
}
