// Smoke tests for the empty, failure and single-asset states of the charts. Server rendering is enough: the
// drawing itself is lazy-loaded client code, and in these states there is no drawing to load.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { BacktestResult } from '../../engine/types'
import { StoreProvider } from '../../state/store'
import { REASON_IS_IN_THE_RESULT_LINE } from '../resultLine'
import type { ChartProps } from './types'
import { AnnualChart } from './AnnualChart'
import { CorrelationHeatmap } from './CorrelationHeatmap'
import { DrawdownChart } from './DrawdownChart'
import { GrowthChart } from './GrowthChart'
import { MonthlyHeatmap } from './MonthlyHeatmap'
import { RiskReturnChart } from './RiskReturnChart'
import { RollingChart } from './RollingChart'
import { WeightsChart } from './WeightsChart'

const theme = {
  mode: 'light',
  font: 'sans-serif',
  surface: '#ffffff',
  text: '#16191c',
  textSecondary: '#444',
  textMuted: '#777',
  gridLine: '#eee',
  axisLine: '#ccc',
  axisText: '#666',
  series: ['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8'],
  assetColor: () => '#888888',
  diverging: { negative: '#d03b3b', mid: '#eceef0', positive: '#2a78d6' },
  neutral: '#999999',
} as unknown as ChartProps['theme']

function props(over: Partial<ChartProps>): ChartProps {
  return {
    results: [],
    visibleResults: [],
    activeResult: null,
    onSelectPortfolio: () => {},
    colorOf: () => '#000000',
    money: { currency: 'USD', factor: 1, toDisplay: (v: number) => v, full: (v: number) => `$${v}`, compact: (v: number) => `$${v}` },
    dataset: { assets: {} } as unknown as ChartProps['dataset'],
    manifest: { assets: {} } as unknown as ChartProps['manifest'],
    theme,
    ...over,
  }
}

/** A result with no months, one asset, no rebalances and an unusable correlation. */
function bareResult(over: Partial<BacktestResult> = {}): BacktestResult {
  return {
    status: 'ok',
    portfolioId: 'p1',
    portfolioName: '이름 <b>',
    start: '2020-01-02',
    end: '2020-01-03',
    rebalanceRule: { kind: 'none' },
    assetIds: ['SPY'],
    targetWeights: [1],
    dates: ['2020-01-02', '2020-01-03'],
    weights: Float64Array.from([1, 1]),
    cashWeight: new Float64Array(2),
    rebalances: [],
    totalTax: 0,
    monthlyReturns: [],
    correlation: { assetIds: ['SPY'], months: 0, matrix: [[null]] },
    warnings: [],
    ...over,
  } as unknown as BacktestResult
}

describe('failure state (no successful portfolio)', () => {
  it.each([
    ['growth', GrowthChart],
    ['drawdown', DrawdownChart],
    ['annual', AnnualChart],
    ['risk-return', RiskReturnChart],
    ['correlation', CorrelationHeatmap],
    ['monthly', MonthlyHeatmap],
    ['weights', WeightsChart],
    ['rolling', RollingChart],
  ] as const)('%s keeps its title and says nothing: the results say why once for every chart (#53)', (_name, Chart) => {
    // Some charts read the period settings from the store.
    const html = renderToString(
      <StoreProvider knownAssets={new Set()}>
        <Chart {...props({})} />
      </StoreProvider>,
    )
    expect(html).toContain('chart-frame__title')
    expect(html).not.toContain('chart-frame__empty')
    expect(html).not.toContain('계산에 성공한')
    expect(html).not.toContain(REASON_IS_IN_THE_RESULT_LINE)
    expect(html).not.toContain('표시할 데이터가 없습니다')
  })
})

describe('thin results', () => {
  const active = bareResult()
  const base = props({ results: [active], visibleResults: [active], activeResult: active })

  it('monthly heatmap explains a period shorter than a month, and escapes the portfolio name', () => {
    const html = renderToString(<MonthlyHeatmap {...base} />)
    expect(html).toContain('월간 수익률이 계산될 만큼 기간이 길지 않습니다')
    expect(html).not.toContain('<b>')
  })

  it('correlation says a single asset has nothing to correlate with', () => {
    const html = renderToString(<CorrelationHeatmap {...base} />)
    expect(html).toContain('자산이 하나뿐이라 상관을 볼 수 없습니다')
  })

  it('correlation points to the wider scope when other portfolios hold more assets', () => {
    const other = bareResult({ portfolioId: 'p2', correlation: { assetIds: ['QQQ', 'GLD'], months: 12, matrix: [[1, 0.2], [0.2, 1]] } })
    const html = renderToString(<CorrelationHeatmap {...props({ results: [active, other], visibleResults: [active, other], activeResult: active })} />)
    expect(html).toContain('비교 중인 모든 자산')
    // Quoted as “ ” like every other pointer in the screen texts, not with straight quotes.
    expect(html).toContain('“비교 중인 모든 자산”을 고르면')
  })

  it('correlation reports an uncomputable matrix instead of drawing grey cells', () => {
    const flat = bareResult({ assetIds: ['A', 'B'], correlation: { assetIds: ['A', 'B'], months: 1, matrix: [[null, null], [null, null]] } })
    const html = renderToString(<CorrelationHeatmap {...props({ results: [flat], visibleResults: [flat], activeResult: flat })} />)
    expect(html).toContain('상관을 계산할 수 없습니다')
  })

  it('weights chart without rebalances names the rule instead of showing an empty table', () => {
    const html = renderToString(<WeightsChart {...base} />)
    expect(html).toContain('실행된 리밸런싱이 없습니다')
    expect(html).toContain('리밸런싱 없음')
  })

  it('passes the engine\'s actual-only start warning through to the reader', () => {
    const warned = bareResult({ warnings: [{ code: 'actual_only_start', message: '실제 구간 모드 안내 문구' }] })
    const html = renderToString(<MonthlyHeatmap {...props({ results: [warned], visibleResults: [warned], activeResult: warned })} />)
    expect(html).toContain('실제 구간 모드 안내 문구')
  })
})
