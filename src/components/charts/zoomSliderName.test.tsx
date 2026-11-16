// The zoom slider has a visible name, and an explanation calls the slider only by that name and only where one is drawn (#56).
// The pinned growth and drawdown charts never draw a slider, so their explanations do not mention one.
// Server rendering: the canvas itself is lazy-loaded client code, but the frame around it (with the name) is in the markup.
// Where the name sits against the slider, and that dragging its ends zooms, is checked in the browser (e2e/zoom-slider-name.spec.ts).

import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BacktestResult } from '../../engine/types'
import type { MarketSeries } from '../../lib/market'
import { StoreProvider } from '../../state/store'
import { helpTips } from '../../test-support/helpTipMock'
import { AnnualChart } from './AnnualChart'
import { ChartFrame } from './ChartFrame'
import { DrawdownChart } from './DrawdownChart'
import { GrowthChart } from './GrowthChart'
import { hasZoomSlider, zoomControls, ZOOM_SLIDER_NAME } from './chartBase'
import type { ChartProps } from './types'
import { MarketChart } from '../../features/market/MarketChart'

vi.mock('../HelpTip', async (importOriginal) => (await import('../../test-support/helpTipMock')).mockHelpTip(await importOriginal()))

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

vi.mock('../../lib/theme', async (importOriginal) => ({ ...(await importOriginal<object>()), useTheme: () => ({ chartTheme: theme }) }))

const NAME = '확대 범위'
const LABEL = 'data-testid="zoom-slider-name"'

/** Markup with every "?" opened, so the sentences behind them are in it. */
function opened(element: React.ReactElement): string {
  helpTips.open = true
  try {
    return renderToString(element)
  } finally {
    helpTips.open = false
  }
}

/** Every weekday from `from` through `to`, as ISO dates. */
function weekdays(from: string, to: string): string[] {
  const out: string[] = []
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).getUTCDay()
    if (day !== 0 && day !== 6) out.push(new Date(t).toISOString().slice(0, 10))
  }
  return out
}

function run(dates: string[], years: number): BacktestResult {
  const n = dates.length
  const first = Number(dates[0]!.slice(0, 4))
  return {
    status: 'ok',
    portfolioId: 'p1',
    portfolioName: 'A',
    start: dates[0],
    end: dates[n - 1],
    rebalanceRule: { kind: 'none' },
    assetIds: ['SPY'],
    targetWeights: [1],
    dates,
    value: Float64Array.from(dates, (_, i) => 100 + i),
    drawdown: new Float64Array(n),
    weights: new Float64Array(n).fill(1),
    cashWeight: new Float64Array(n),
    rebalances: [],
    totalTax: 0,
    monthlyReturns: [],
    annualReturns: Array.from({ length: years }, (_, k) => ({ period: String(first + k), return: 0.01 * k, partial: false })),
    correlation: { assetIds: ['SPY'], months: 0, matrix: [[1]] },
    metrics: { mdd: 0, mddTroughDate: dates[0] },
    warnings: [],
  } as unknown as BacktestResult
}

function props(results: BacktestResult[], over: Partial<ChartProps> = {}): ChartProps {
  return {
    results,
    visibleResults: results,
    activeResult: results[0] ?? null,
    onSelectPortfolio: () => {},
    colorOf: () => '#000000',
    money: { currency: 'USD', factor: 1, toDisplay: (v: number) => v, full: (v: number) => `$${v}`, compact: (v: number) => `$${v}` },
    dataset: { assets: {} } as unknown as ChartProps['dataset'],
    manifest: { assets: {} } as unknown as ChartProps['manifest'],
    theme,
    ...over,
  }
}

/** Server rendering has no window; a phone is a window whose pointer is coarse. */
function asTouchScreen(): void {
  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }) })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the zoom slider name', () => {
  it('is the name explanations use', () => {
    expect(ZOOM_SLIDER_NAME).toBe(NAME)
  })

  it('is drawn beside a chart that has a slider, and not beside one without', () => {
    const slider = { dataZoom: zoomControls(theme), series: [] }
    const insideOnly = { dataZoom: zoomControls(theme).filter((z) => z.type === 'inside'), series: [] }
    expect(hasZoomSlider(slider)).toBe(true)
    expect(hasZoomSlider(insideOnly)).toBe(false)
    expect(hasZoomSlider({ series: [] })).toBe(false)
    expect(hasZoomSlider(null)).toBe(false)

    const withSlider = renderToString(<ChartFrame title="연도별 수익률" explanation="설명입니다." option={slider} />)
    expect(withSlider).toContain(LABEL)
    expect(withSlider).toContain(`>${NAME}</span>`)
    // The accessible name is the visible text: no label of its own.
    expect(withSlider).not.toMatch(/zoom-slider-name"[^>]*aria-label/)
    expect(renderToString(<ChartFrame title="연도별 수익률" explanation="설명입니다." option={insideOnly} />)).not.toContain(LABEL)
    expect(renderToString(<ChartFrame title="연도별 수익률" explanation="설명입니다." option={null} emptyMessage="없습니다." />)).not.toContain(LABEL)
  })

  it('leaves the slider room for the name on its left', () => {
    const slider = zoomControls(theme).find((z) => z.type === 'slider')!
    expect(slider.left).toBeGreaterThanOrEqual(60)
  })
})

describe('the pinned growth chart, which draws no slider', () => {
  // 2000–2003 covers the 2000–2002 window, so the chart's period buttons are drawn.
  const withButtons = [run(weekdays('2000-01-03', '2003-12-31'), 4)]
  // 2015–2016 covers no window: no period buttons.
  const withoutButtons = [run(weekdays('2015-01-02', '2016-12-30'), 2)]

  it.each([
    ['a mouse, with period buttons', false, withButtons, '그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌리거나 차트의 기간 버튼으로 확대합니다.'],
    ['a mouse, without period buttons', false, withoutButtons, '그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌려 확대합니다.'],
    ['a touch screen, with period buttons', true, withButtons, '그래프를 끌면 구간을 옮기고, 차트의 기간 버튼으로 확대합니다.'],
  ])('with %s says only what that screen can do', (_name, touch, results, sentence) => {
    if (touch) asTouchScreen()
    const html = renderToString(<GrowthChart {...props(results, { compact: true })} />)
    expect(html).toContain(sentence)
    expect(html).not.toContain('막대')
    expect(html).not.toContain(NAME)
    expect(html).not.toContain(LABEL)
  })

  it('on a touch screen without period buttons says nothing about zooming or moving, since nothing there zooms', () => {
    asTouchScreen()
    const html = renderToString(<GrowthChart {...props(withoutButtons, { compact: true })} />)
    expect(html).toContain('눈금이라')
    expect(html).not.toContain('끌면')
    expect(html).not.toContain('확대')
    expect(html).not.toContain(NAME)
  })

  it('the pinned drawdown chart neither draws nor mentions a slider', () => {
    const html = renderToString(<DrawdownChart {...props([run(weekdays('2000-01-03', '2003-12-31'), 4)], { compact: true })} />)
    expect(html).toContain('차트의 기간 버튼은 확대만 하며')
    expect(html).not.toContain(NAME)
    expect(html).not.toContain(LABEL)
  })
})

describe('the annual chart', () => {
  const dates = weekdays('2000-01-03', '2000-01-14')
  const annual = (years: number) => opened(<StoreProvider knownAssets={new Set()}><AnnualChart {...props([run(dates, years)])} /></StoreProvider>)

  it('with more than twelve years draws the slider with its name and says to drag its ends', () => {
    const html = annual(15)
    expect(html).toContain(LABEL)
    expect(html).toContain(`“${NAME}”의 양 끝을 끌어 보이는 연도를 고릅니다.`)
  })

  it('with twelve years or fewer has no slider, no name and no sentence about it', () => {
    const html = annual(12)
    expect(html).not.toContain(LABEL)
    expect(html).not.toContain(NAME)
  })
})

describe('the market detail chart', () => {
  const series = (dates: string[]): MarketSeries =>
    ({
      id: 'KOSPI',
      name: '코스피',
      group: '지수',
      currency: 'KRW',
      kind: 'price',
      annualizationDays: 252,
      source: { id: 's', label: 's' },
      dates,
      levels: dates.map((_, i) => 100 + i),
      check: { status: 'ok' },
    }) as unknown as MarketSeries

  it('draws the slider with its name and says to drag its ends', () => {
    const html = opened(<MarketChart series={series(weekdays('2015-01-02', '2016-12-30'))} />)
    expect(html).toContain(LABEL)
    expect(html).toContain(`“${NAME}”의 양 끝을 끌어 확대합니다.`)
  })

  it('without a drawing has no name and no sentence about it', () => {
    const html = opened(<MarketChart series={series(['2015-01-02'])} />)
    expect(html).not.toContain(LABEL)
    expect(html).not.toContain(NAME)
  })
})
