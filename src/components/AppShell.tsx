// Page frame: header with the data's age and the two page-wide switches, then the console, then the charts.

import { useMemo } from 'react'
import type { LoadedData } from '../data/loadData'
import { createMoney } from '../lib/format'
import { useTheme, type ThemePreference } from '../lib/theme'
import { useStore } from '../state/store'
import { useBacktest } from '../state/useBacktest'
import { Segmented, StatusIcon } from './controls'
import { Dashboard } from './Dashboard'
import { DcaSummary } from './DcaSummary'
import { ExportPanel } from './ExportPanel'
import { KpiCards } from './KpiCards'
import { OptionsPanel } from './OptionsPanel'
import { PeriodControls } from './PeriodControls'
import { PortfolioEditor } from './PortfolioEditor'
import { RebalanceControls } from './RebalanceControls'
import { ReliabilityPanel, ReliabilitySummary } from './ReliabilityPanel'
import { RunContext } from './RunContext'
import { RunStatus } from './RunStatus'

const THEME_OPTIONS: readonly { id: ThemePreference; label: string }[] = [
  { id: 'system', label: '시스템' },
  { id: 'light', label: '라이트' },
  { id: 'dark', label: '다크' },
]

const MODE_OPTIONS: readonly { id: 'extended' | 'actualOnly'; label: string }[] = [
  { id: 'extended', label: '합성 포함 장기 비교' },
  { id: 'actualOnly', label: '실제 ETF 데이터만' },
]

const DAY_MS = 86_400_000

/** Whole calendar days from a YYYY-MM-DD date to today, in UTC so the label cannot flip with the viewer's time zone. */
export function daysSince(date: string, now = Date.now()): number {
  const then = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
  return Math.max(0, Math.floor((now - then) / DAY_MS))
}

function DataFreshness({ data }: { data: LoadedData }) {
  const { manifest } = data
  const staleSources = manifest.sources.filter((s) => s.stale)
  const checks = manifest.validation.checks?.length ?? 0
  const failed = manifest.validation.checks?.filter((c) => !c.passed).length ?? 0
  const age = daysSince(manifest.dataThrough)
  const ok = manifest.validation.passed && staleSources.length === 0
  return (
    <div className="freshness" data-testid="data-freshness">
      <StatusIcon kind={manifest.validation.passed ? (ok ? 'good' : 'warning') : 'critical'} />
      <p>
        <span className="freshness__date">{manifest.dataThrough}까지</span>
        <span className="freshness__detail">
          {age === 0 ? '오늘' : `${age}일 전`} 기준, {manifest.validation.passed ? `검증 ${checks}건 통과` : `검증 ${failed}건 실패`}
          {staleSources.length > 0 ? `, 갱신 못 한 출처 ${staleSources.length}개` : ''}
          {data.origin === 'local-file' ? ', 직접 불러온 파일' : ''}
        </span>
      </p>
    </div>
  )
}

export function AppShell({ data }: { data: LoadedData }) {
  const { state, dispatch } = useStore()
  const { preference, setPreference } = useTheme()
  const view = useBacktest(data.dataset, state.portfolios, state.settings)
  const money = useMemo(() => createMoney(view.conversion.displayCurrency, view.conversion.factor), [view.conversion.displayCurrency, view.conversion.factor])
  const run = useMemo(() => ({ view, money, data }), [view, money, data])

  return (
    <RunContext.Provider value={run}>
      <div className="app">
        <header className="masthead">
          <div className="masthead__id">
            <h1 className="masthead__title">포트폴리오 백테스트 랩</h1>
            <DataFreshness data={data} />
          </div>
          <div className="masthead__switches">
            <Segmented label="데이터 모드" hideLabel value={state.settings.dataMode} options={MODE_OPTIONS} onChange={(dataMode) => dispatch({ type: 'setSettings', patch: { dataMode } })} testId="data-mode" />
            <Segmented label="화면 테마" hideLabel value={preference} options={THEME_OPTIONS} onChange={setPreference} testId="theme" />
          </div>
        </header>

        <main className="console">
          <div className="console__rack">
            <PortfolioEditor />
          </div>
          <aside className="console__rail" aria-label="백테스트 조건">
            <PeriodControls />
            <RebalanceControls />
            <OptionsPanel />
          </aside>
          <div className="console__results" data-stale={view.isStale}>
            <RunStatus />
            <KpiCards />
            <ReliabilitySummary />
            <DcaSummary />
          </div>
          <div className="console__wide">
            <ReliabilityPanel />
            <Dashboard />
            <ExportPanel />
          </div>
        </main>
      </div>
    </RunContext.Provider>
  )
}
