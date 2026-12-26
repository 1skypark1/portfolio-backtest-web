// Smoke tests for the market tab's states. Server rendering is enough: nothing here waits on a chart or the network.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TABS } from '../../components/shell/Nav'
import type { MarketLoad } from '../../data/loadMarket'
import type { MarketFile, MarketSeries } from '../../lib/market'
import { hashForRoute, routeFromHash } from '../../router/router'
import { MarketView } from './MarketScreen'
import { US_STOCKS } from './stockModel'
import { MARKET_PERIODS, PERIOD_WORDS } from './summaryModel'

function series(over: Partial<MarketSeries> & Pick<MarketSeries, 'id'>): MarketSeries {
  return {
    name: over.id,
    group: '지수',
    currency: 'USD',
    kind: 'price',
    annualizationDays: 252,
    source: { id: 'yahoo:x', label: 'Yahoo Finance x' },
    dates: ['2024-12-31', '2025-01-02', '2025-01-03'],
    levels: [100, 102, 103.02],
    check: { state: 'ok', reasons: [], ran: ['source'] },
    ...over,
  }
}

/** Every weekday from `from` to `to`, both included. */
function weekdays(from: string, to: string): string[] {
  const out: string[] = []
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86_400_000) if (![0, 6].includes(new Date(day).getUTCDay())) out.push(new Date(day).toISOString().slice(0, 10))
  return out
}

/** The span the period tests use: more than a year of weekdays, so every period has a close to compare with. */
const YEAR_WEEKDAYS = weekdays('2023-12-01', '2025-01-03')

const ready = (assets: MarketSeries[]): MarketLoad => ({ status: 'ready', file: { schemaVersion: 1, generatedAt: '2025-01-03T22:00:00+00:00', staleAfterTradingDays: 3, assets } satisfies MarketFile })
const FRESH = '2025-01-03' // the day of the series' last close, so no banner unless a test asks for one

const again = { reading: false, read: () => {} }

describe('the tab itself', () => {
  it('sits between 홈 and 리밸런스, and opens from #/market', () => {
    expect(TABS.map((t) => t.id)).toEqual(['home', 'market', 'rebalance', 'lab', 'forecast', 'log'])
    expect(TABS.find((t) => t.id === 'market')?.label).toBe('시장')
    expect(routeFromHash('#/market').tab).toBe('market')
    expect(hashForRoute('market')).toBe('#/market')
  })
})

describe('MarketView states', () => {
  it('says it is reading while the file loads', () => {
    expect(renderToString(<MarketView again={again} state={null} today={FRESH} />)).toContain('읽는 중')
  })

  it('explains an absent file, and how to make one', () => {
    const html = renderToString(<MarketView again={again} state={{ status: 'empty' }} today={FRESH} />)
    expect(html).toContain('data-testid="market-empty"')
    expect(html).toContain('시장 시계열 파일이 없습니다')
    expect(html).toContain('update_data.py --incremental')
    expect(html).not.toContain('<table')
  })

  it('shows why a file could not be used', () => {
    const html = renderToString(<MarketView again={again} state={{ status: 'unreadable', message: 'market.json의 schemaVersion이 1이 아닙니다: 2' }} today={FRESH} />)
    expect(html).toContain('role="alert"')
    expect(html).toContain('schemaVersion이 1이 아닙니다')
  })

  it('says so when the file lists no market assets', () => {
    expect(renderToString(<MarketView again={again} state={ready([])} today={FRESH} />)).toContain('표시할 시장 자산이 없습니다')
  })

  it('draws one row per asset with its currency, 기준일, 1D and YTD', () => {
    const html = renderToString(
      <MarketView
        again={again}
        today={FRESH}
        state={ready([
          series({ id: 'SP500', name: 'S&P500' }),
          series({ id: 'USDKRW', name: '원/달러', group: '환율', currency: 'KRW', dates: ['2024-12-30', '2025-01-02'], levels: [1470, 1455.3] }),
        ])}
      />,
    )
    // S&P500: 103.02 against 102 is +1.00%, against 100 (last year's close) is +3.02%.
    expect(html).toMatch(/data-testid="market-row-SP500"[\s\S]*?2025-01-03[\s\S]*?103\.02[\s\S]*?\+1\.00%[\s\S]*?\+3\.02%/)
    // 원/달러 has its own 기준일 and currency: 1455.3 against 1470 is −1.00%, and it is also the YTD move.
    expect(html).toMatch(/data-testid="market-row-USDKRW"[\s\S]*?2025-01-02[\s\S]*?1,455\.30[\s\S]*?−1\.00%[\s\S]*?−1\.00%/)
    expect(html).toContain('환율 · KRW')
    expect(html).toContain('가격 기준')
    expect(html.match(/<tr/g)?.length).toBe(3) // header + two rows
  })

  it('gives each row a way to open its chart, and shows no chart until one is chosen', () => {
    const html = renderToString(<MarketView again={again} today={FRESH} state={ready([series({ id: 'SP500', name: 'S&P500' })])} />)
    expect(html).toContain('data-testid="market-open-SP500"')
    expect(html).toContain('S&amp;P500 차트 열기')
    expect(html).not.toContain('data-testid="market-detail"')
  })

  it('shows 확인 필요 with the reason on a row whose source could not be used, and no numbers for it', () => {
    const html = renderToString(
      <MarketView again={again} today={FRESH} state={ready([series({ id: 'NDX', name: '나스닥100', dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음: yahoo/NDX.parquet'], ran: ['source'] } })])} />,
    )
    expect(html).toContain('data-testid="market-flag-NDX"')
    expect(html).toMatch(/data-testid="market-flag-NDX"[^>]*>확인 필요/)
    expect(html).toContain('나스닥100 확인 필요 사유 설명') // the reason itself is behind the "?", not spread on the screen
    expect(html).not.toContain('원천 파일이 없음: yahoo/NDX.parquet')
    expect(html).not.toMatch(/\d\.\d\d%/)
    expect(html).not.toContain('data-testid="market-badge-NDX"') // no number to put it beside
  })

  it('shows 확인 필요 beside the numbers of a row that failed a check but still has them, with the reasons', () => {
    const check = { state: 'needsReview' as const, reasons: ['하루 변동이 상한 15%를 넘음: 2025-01-02 +20.0%', '기준일 2025-01-03에서 4거래일 지남(기준 3거래일)'], ran: ['source', 'empty', 'positive', 'dailyMove', 'freshness'] }
    const html = renderToString(<MarketView again={again} today={FRESH} state={ready([series({ id: 'SP500', name: 'S&P500', check })])} />)
    expect(html).toMatch(/data-testid="market-row-SP500" data-review="true"/)
    // The reasons are behind the "?" (and in the badge's title); the 확인 필요 mark itself stays on the row.
    expect(html).toContain('title="하루 변동이 상한 15%를 넘음: 2025-01-02 +20.0%, 기준일 2025-01-03에서 4거래일 지남(기준 3거래일)"')
    expect(html).toMatch(/data-testid="market-flag-SP500"[^>]*>확인 필요/)
    // The badge sits in the 현재가 cell, next to the number it qualifies, and the numbers are still drawn.
    expect(html).toMatch(/103\.02[\s\S]*?data-testid="market-badge-SP500"[^>]*>확인 필요</)
    expect(html).toMatch(/\+1\.00%/)
  })

  it('shows no badge and no flag on a row that passed', () => {
    const html = renderToString(<MarketView again={again} today={FRESH} state={ready([series({ id: 'SP500' })])} />)
    expect(html).not.toContain('확인 필요')
    expect(html).not.toContain('data-review')
  })

  it('shows — where a window is longer than the data', () => {
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'NEW', dates: ['2025-01-03'], levels: [5] })])} today={FRESH} />)
    expect(html.match(/mkt__none/g)?.length).toBe(4) // 52주 최고 대비, 52주 범위, 변동성, 스파크라인
    expect(tableRow(html, 'NEW').match(/data-look="none"/g)?.length).toBe(6) // 1D, 1W, 1M, 3M, YTD, 1Y: a period change's dash is drawn by the one colour rule
  })

  it('says what 기준 the numbers are on in the header (for a screen reader), and notes the dividend on the SCHD row only, behind a "?"', () => {
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'SCHD', group: 'ETF' }), series({ id: 'SP500' })])} today={FRESH} />)
    expect(html).toMatch(/<caption[^>]*><strong>가격 기준<\/strong>/)
    expect(html.match(/data-testid="market-note-/g)?.length).toBe(1)
    expect(html).toMatch(/market-row-SCHD[\s\S]*?market-note-SCHD[^>]*>배당 제외[\s\S]*?SCHD 배당 제외 설명[\s\S]*?market-row-SP500/)
    expect(html).toMatch(/<caption[^>]*visually-hidden/) // the caption stays for screen readers only
    expect(html).not.toContain('배당을 포함한 총수익보다') // the sentence opens only from the "?"

  })

  it('offers every metric column as a sort button and marks the default order: 1M, high to low', () => {
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'SP500' })])} today={FRESH} />)
    for (const key of ['change1d', 'change1w', 'change1m', 'change3m', 'ytd', 'change1y', 'fromPeak', 'fromHigh52', 'rangePosition', 'ytdMaxDrawdown', 'volatility']) expect(html).toContain(`data-testid="market-sort-${key}"`)
    expect(html.match(/aria-sort="descending"/g)?.length).toBe(1)
    expect(html).toMatch(/aria-sort="descending"[^>]*>\s*<button[^>]*data-testid="market-sort-change1m"/)
  })

  it('draws the 52-week range bar and the sparkline once the data has a year, and no colour verdict', () => {
    const dates = ['2024-01-02', '2024-06-03', '2024-09-02', '2025-03-04']
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'SP500', dates, levels: [50, 200, 100, 150] })])} today="2025-03-04" />)
    expect(html).toContain('data-testid="market-range-SP500"')
    expect(html).toMatch(/left:\s*50\.0%/) // (150 - 100) / (200 - 100): the 50 of 2024-01-02 is before the window
    expect(html).toContain('<polyline')
    // Only the up/down tones of a return may colour a number; 고점 대비 and 최대 낙폭 are plain, and a clean row has no warning marks.
    expect(html).not.toMatch(/mkt__flag|mkt__badge|mkt__stale/)
    expect(html).toMatch(/data-label="전고점 대비"><span>/)
    expect(html).toMatch(/data-label="올해 최대 낙폭"><span>/)
  })

  it("gives each cell of a row its own name, the sparkline's too: a narrow screen writes the names beside the numbers", () => {
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'SP500' })])} today={FRESH} />)
    const names = [...html.matchAll(/data-label="([^"]*)"/g)].map((found) => found[1])
    expect(names).toContain('1년 추이')
    expect(new Set(names).size).toBe(names.length)
  })

  it('has no buy or sell wording', () => {
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'SP500' })])} today={FRESH} />)
    for (const word of ['매수', '매도', '권고', '신호', '과열', '저평가']) expect(html).not.toContain(word)
  })
})

describe('the stale-data banner', () => {
  const twoAssets = ready([series({ id: 'SP500' }), series({ id: 'NDX', dates: ['2025-01-02'], levels: [5] })])

  it('is absent while the latest 기준일 is within the limit', () => {
    for (const today of ['2025-01-03', '2025-01-08']) expect(renderToString(<MarketView again={again} state={twoAssets} today={today} />)).not.toContain('data-testid="market-stale"')
  })

  it('names the latest 기준일 and how many trading days have passed, once past the limit', () => {
    // 2025-01-03 is a Friday: Mon 6th, Tue 7th, Wed 8th, Thu 9th are four trading days.
    const html = renderToString(<MarketView again={again} state={twoAssets} today="2025-01-09" />)
    expect(html).toContain('data-testid="market-stale"')
    expect(html).toContain('가장 최근 기준일 2025-01-03')
    expect(html).toContain('4거래일 지남')
    expect(html).toContain('role="status"')
    expect(html).toContain('data-testid="market-table"') // the table is still there under it
  })

  it('goes by the latest of the 기준일, not the earliest', () => {
    const html = renderToString(<MarketView again={again} state={ready([series({ id: 'OLD', dates: ['2024-12-20'], levels: [1] }), series({ id: 'NEW' })])} today="2025-01-09" />)
    expect(html).toContain('가장 최근 기준일 2025-01-03')
  })

  it('says nothing when no asset has values, and not while loading or without a file', () => {
    const none = ready([series({ id: 'X', dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음'], ran: ['source'] } })])
    for (const state of [none, null, { status: 'empty' } as MarketLoad]) expect(renderToString(<MarketView again={again} state={state} today="2030-01-01" />)).not.toContain('market-stale')
  })
})


/** The table's period columns, 1D to 1Y. */
const PERIODS = MARKET_PERIODS.map((p) => PERIOD_WORDS[p.label])
/** One table row's markup, up to its end. */
const tableRow = (html: string, id: string) => html.slice(html.indexOf(`data-testid="market-row-${id}"`)).split('</tr>')[0]!
/** The opening tag of the change inside one period cell of a row. */
const changeTag = (rowHtml: string, label: string) => new RegExp(`data-label="${label}"[^>]*>(<span[^>]*>)`).exec(rowHtml)?.[1]

describe('the colour of a period change in the table', () => {
  const risingSeries = (over: Partial<MarketSeries> & Pick<MarketSeries, 'id'>) => series({ dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map((_, i) => 100 + i), ...over })
  const view = (assets: MarketSeries[]) => renderToString(<MarketView again={again} state={ready(assets)} today={FRESH} />)

  it('draws a row that failed a market check without the colour of a rise or a fall, and keeps its 확인 필요 mark', () => {
    const flagged = risingSeries({ id: 'SP500', check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음'], ran: ['dailyMove'] } })
    const html = tableRow(view([flagged]), 'SP500')
    for (const label of PERIODS) {
      expect(changeTag(html, label), label).toContain('data-look="review"')
      expect(changeTag(html, label), label).not.toMatch(/tone-/)
    }
    expect(html).toContain('data-testid="market-flag-SP500"')
    expect(html).toContain('data-testid="market-badge-SP500"')
  })

  it('draws a failed check without colour on a 금리 자산 too: the check outranks the kind', () => {
    const flagged = risingSeries({ id: 'UST10Y', kind: 'rate', group: '금리', check: { state: 'needsReview', reasons: ['원천 파일이 없음'], ran: ['source'] } })
    for (const label of PERIODS) expect(changeTag(tableRow(view([flagged]), 'UST10Y'), label), label).toContain('data-look="review"')
  })

  it('still draws a sound price in the colour of its sign: a rise red, a fall blue, no change neutral', () => {
    const html = view([
      risingSeries({ id: 'UP' }),
      series({ id: 'DOWN', dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map((_, i) => 1000 - i) }),
      series({ id: 'SAME', dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map(() => 100) }),
    ])
    for (const label of PERIODS) {
      expect(changeTag(tableRow(html, 'UP'), label), label).toContain('tone-up')
      expect(changeTag(tableRow(html, 'DOWN'), label), label).toContain('tone-down')
      expect(changeTag(tableRow(html, 'SAME'), label), label).toContain('tone-flat')
    }
  })
})

describe('a 금리 자산 row', () => {
  const rate = series({ id: 'UST10Y', name: '미국 국채 10년', group: '금리', kind: 'rate', dates: ['2024-12-31', '2025-01-02', '2025-01-03'], levels: [4.2, 4.25, 4.38] })

  it('shows the level in percent and its changes in bp, and a dash where a ratio would stand', () => {
    const html = tableRow(renderToString(<MarketView again={again} state={ready([series({ id: 'SP500' }), rate])} today={FRESH} />), 'UST10Y')
    expect(html).toContain('4.38%')
    expect(html).toContain('+13bp') // 1D: 4.38 − 4.25
    expect(html).toContain('+18bp') // YTD: 4.38 − 4.20
    expect(html).not.toMatch(/tone-\w+">[+−]?[\d.]+%</) // no percent change is drawn for a 금리 자산
    expect(html).toContain('금리 자산에는 쓰지 않는 지표입니다') // 고점 대비 ×2, 최대 낙폭, 변동성
    expect((html.match(/금리 자산에는 쓰지 않는 지표입니다/g) ?? []).length).toBe(4)
  })

  it('draws every period change in the neutral look of the summary, never in the colour of a rise or a fall', () => {
    // A rate that rose every weekday for more than a year: every period is a rise, which a price would draw red.
    const risingRate = series({ id: 'UST10Y', name: '미국 국채 10년', group: '금리', kind: 'rate', dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map((_, i) => 4 + i * 0.01) })
    const html = tableRow(renderToString(<MarketView again={again} state={ready([series({ id: 'SP500' }), risingRate])} today={FRESH} />), 'UST10Y')
    for (const label of PERIODS) {
      expect(changeTag(html, label), label).toContain('data-look="rate"')
      expect(changeTag(html, label), label).not.toMatch(/tone-/)
    }
  })

  it('shows a fall as a minus and keeps its 52주 range', () => {
    const fell = series({ id: 'UST2Y', kind: 'rate', dates: ['2024-01-02', '2025-01-02', '2025-01-03'], levels: [3.0, 4.0, 3.9] })
    const html = renderToString(<MarketView again={again} state={ready([fell])} today={FRESH} />)
    expect(html).toContain('−10bp')
    expect(html).toContain('data-testid="market-range-UST2Y"')
  })
})

describe('the 시장 요약 above the table', () => {
  const rate = series({ id: 'UST10Y', name: '미국 국채 10년', group: '금리', kind: 'rate', levels: [4.2, 4.25, 4.38] })
  // Config order A, B, C; by 1D the order is C (+1.00%), A (0.00%), B (−1.00%).
  const A = series({ id: 'A', name: '에이', levels: [100, 100, 100] })
  const B = series({ id: 'B', name: '비', levels: [100, 102, 100.98] })
  const C = series({ id: 'C', name: '씨', levels: [100, 102, 103.02] })
  const view = (assets: MarketSeries[], today = FRESH) => renderToString(<MarketView again={again} state={ready(assets)} today={today} />)
  const summary = (html: string) => html.slice(html.indexOf('data-testid="market-summary"'), html.indexOf('data-testid="market-table"'))
  const rowOf = (html: string, id: string) => html.slice(html.indexOf(`data-testid="market-summary-row-${id}"`)).split('</li>')[0]!

  it('sits above the table with the six period chips, 1M chosen', () => {
    const html = view([C, A, B])
    expect(html.indexOf('data-testid="market-summary"')).toBeGreaterThan(0)
    expect(html.indexOf('data-testid="market-summary"')).toBeLessThan(html.indexOf('data-testid="market-table"'))
    for (const label of ['1D', '1W', '1M', '3M', 'YTD', '1Y']) expect(html).toContain(`data-testid="market-period-${label}"`)
    expect(html.match(/role="radio"[^>]*aria-checked="true"/g)?.length).toBe(1)
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="market-period-1M"/)
  })

  it('opens the table high to low on the chosen period (1M), not in the config order', () => {
    const dates = ['2024-11-01', '2024-12-02', '2025-01-03']
    // Config order A, B, C; 1M (against 2024-12-02) is 0.00%, −5.00%, +10.00%.
    const html = view([series({ id: 'A', dates, levels: [100, 100, 100] }), series({ id: 'B', dates, levels: [100, 100, 95] }), series({ id: 'C', dates, levels: [100, 100, 110] })])
    const table = html.slice(html.indexOf('data-testid="market-table"'))
    expect([...table.matchAll(/data-testid="market-row-(\w+)"/g)].map((m) => m[1])).toEqual(['C', 'A', 'B'])
    expect(html).toMatch(/aria-sort="descending"[^>]*>\s*<button[^>]*data-testid="market-sort-change1m"/)
    expect(html).toContain('1개월 높은 순')
  })

  it('draws every asset once, prices and 금리 자산 in two blocks, each in the table order for its period', () => {
    const html = view([A, B, C, rate])
    const s = summary(html)
    expect(s.match(/data-testid="market-summary-row-/g)?.length).toBe(4)
    expect(s.indexOf('market-summary-block-price')).toBeLessThan(s.indexOf('market-summary-block-rate'))
    expect(s.indexOf('market-summary-row-UST10Y')).toBeGreaterThan(s.indexOf('market-summary-block-rate'))
  })

  it("writes the same number as the same asset's 1M cell in the table, in percent for a price and bp for a 금리 자산", () => {
    // 1M reaches back to 2024-12-02 from 2025-01-03: 110 / 100 = +10.00%, 95 / 100 = −5.00%, 4.25 − 4.00 = +25bp.
    const dates = ['2024-11-01', '2024-12-02', '2025-01-03']
    const html = view([
      series({ id: 'UP', dates, levels: [100, 100, 110] }),
      series({ id: 'DOWN', dates, levels: [100, 100, 95] }),
      series({ id: 'NEW', dates: ['2025-01-03'], levels: [5] }),
      series({ id: 'UST10Y', kind: 'rate', group: '금리', dates, levels: [4.0, 4.0, 4.25] }),
    ])
    const inSummary = (id: string) => new RegExp(`data-testid="market-summary-value-${id}"[^>]*>([^<]*)<`).exec(html)?.[1]
    const inTable = (id: string) => new RegExp(`data-testid="market-row-${id}"[\\s\\S]*?data-label="1개월"[^>]*>(?:<span[^>]*>)?([^<]*)<`).exec(html)?.[1]
    for (const [id, text] of [['UP', '+10.00%'], ['DOWN', '−5.00%'], ['UST10Y', '+25bp'], ['NEW', '—']] as const) {
      expect(inSummary(id)).toBe(text)
      expect(inTable(id)).toBe(text)
    }
  })

  it('draws a price that did not change in the flat colour, as the table does, and a missing value as a faded dash', () => {
    // 1M reaches back to 2024-12-02 from 2025-01-03.
    const dates = ['2024-11-01', '2024-12-02', '2025-01-03']
    const html = view([
      series({ id: 'SAME', dates, levels: [100, 100, 100] }),
      series({ id: 'DOWN', dates, levels: [100, 100, 95] }),
      series({ id: 'UP', dates, levels: [100, 100, 110] }),
      series({ id: 'NEW', dates: ['2025-01-03'], levels: [5] }),
    ])
    expect(rowOf(html, 'SAME')).toContain('class="rk__val tone-flat"')
    expect(rowOf(html, 'DOWN')).toContain('class="rk__val tone-down"')
    expect(rowOf(html, 'UP')).toContain('class="rk__val tone-up"')
    expect(rowOf(html, 'NEW')).toContain('class="rk__val look-none"') // no change is not a change of 0: the dash is faded, not the flat of a real 0
  })

  it('keeps the ink of a 확인 필요 row and of a 금리 자산 on its dash, where there is no change to show, in the summary and the table alike', () => {
    const short = ['2025-01-03']
    const html = view([
      series({ id: 'SP500', dates: short, levels: [5], check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음'], ran: ['dailyMove'] } }),
      series({ id: 'UST10Y', kind: 'rate', group: '금리', dates: short, levels: [4] }),
    ])
    expect(rowOf(html, 'SP500')).toContain('class="rk__val look-review"')
    expect(rowOf(html, 'UST10Y')).toContain('class="rk__val look-rate"')
    expect(changeTag(tableRow(html, 'SP500'), '1개월')).toContain('look-review')
    expect(changeTag(tableRow(html, 'UST10Y'), '1개월')).toContain('look-rate')
  })

  it('writes every look in the same class as the table does: one rule for the number in both places', () => {
    const rising = (id: string, over: Partial<MarketSeries> = {}) => series({ id, dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map((_, i) => 100 + i), ...over })
    const html = view([
      rising('UP'),
      series({ id: 'DOWN', dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map((_, i) => 1000 - i) }),
      series({ id: 'SAME', dates: YEAR_WEEKDAYS, levels: YEAR_WEEKDAYS.map(() => 100) }),
      rising('UST10Y', { kind: 'rate', group: '금리' }),
      rising('SP500', { check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음'], ran: ['dailyMove'] } }),
    ])
    const summaryClass = (id: string) => new RegExp(`class="([^"]*)" data-testid="market-summary-value-${id}"`).exec(html)?.[1]
    const tableClass = (id: string) => /class="mkt__chg ?([^"]*)"/.exec(changeTag(tableRow(html, id), '1개월') ?? '')?.[1]
    const expected = { UP: 'tone-up', DOWN: 'tone-down', SAME: 'tone-flat', UST10Y: 'look-rate', SP500: 'look-review' }
    for (const [id, cls] of Object.entries(expected)) {
      expect(summaryClass(id), `summary ${id}`).toBe(`rk__val ${cls}`)
      expect(tableClass(id), `table ${id}`).toBe(cls)
    }
  })

  it('writes a missing change in the same class in the summary and the table, for a price, a 금리 자산 and a failed check', () => {
    const short = ['2025-01-03']
    const html = view([
      series({ id: 'NEW', dates: short, levels: [5] }),
      series({ id: 'UST10Y', kind: 'rate', group: '금리', dates: short, levels: [4] }),
      series({ id: 'SP500', dates: short, levels: [5], check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음'], ran: ['dailyMove'] } }),
    ])
    const summaryClass = (id: string) => new RegExp(`class="([^"]*)" data-testid="market-summary-value-${id}"`).exec(html)?.[1]
    const tableClass = (id: string) => /class="mkt__chg ?([^"]*)"/.exec(changeTag(tableRow(html, id), '1개월') ?? '')?.[1]
    for (const [id, cls] of Object.entries({ NEW: 'look-none', UST10Y: 'look-rate', SP500: 'look-review' })) {
      expect(summaryClass(id), `summary ${id}`).toBe(`rk__val ${cls}`)
      expect(tableClass(id), `table ${id}`).toBe(cls)
      expect(changeTag(tableRow(html, id), '1개월'), `table ${id}`).toContain('title="비교할 종가가 모자랍니다"')
    }
  })

  it('shows a 금리 자산 in bp and grey, never in the colour of a rise or a fall', () => {
    const html = view([A, rate], '2025-01-03')
    const row = rowOf(html, 'UST10Y')
    expect(row).toContain('data-look="rate"')
    expect(row).not.toMatch(/tone-(up|down)/)
  })

  it('marks a row that failed a market check 확인 필요 and takes the colour off its number', () => {
    const flagged = series({ id: 'SP500', name: 'S&P500', check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음'], ran: ['dailyMove'] } })
    const row = rowOf(view([flagged, A]), 'SP500')
    expect(row).toContain('data-look="review"')
    expect(row).toContain('data-testid="market-summary-flag-SP500"')
    expect(row).toContain('확인 필요')
    expect(row).not.toMatch(/tone-(up|down)/)
    expect(rowOf(view([flagged, A]), 'A')).not.toContain('확인 필요')
  })

  it('leaves 52주 위치 blank for a series shorter than 52 weeks, and marks it for one that has it', () => {
    const long = series({ id: 'LONG', dates: ['2024-01-02', '2024-06-03', '2024-09-02', '2025-03-04'], levels: [50, 200, 100, 150] })
    const html = renderToString(<MarketView again={again} state={ready([long, A])} today="2025-03-04" />)
    expect(rowOf(html, 'LONG')).toContain('data-position="50"')
    expect(rowOf(html, 'A')).toContain('data-position="none"')
    expect(rowOf(html, 'A')).toContain('52주 위치 없음')
  })

  it('says which 기준일 the summary is on and how many assets are on another, and keeps the per-date detail behind a "?"', () => {
    const old = series({ id: 'OLD', name: '옛', dates: ['2024-12-31', '2025-01-02'], levels: [100, 101] })
    const html = view([A, old])
    expect(html).toMatch(/기준일 <b[^>]*>2025-01-03<\/b> · 다른 날짜 1개/)
    expect(html).toContain('기준일 설명')
    expect(html).toMatch(/data-testid="market-summary-row-OLD"[\s\S]*?01-02/) // the other date next to the name
    expect(html).not.toContain('2025-01-02: 1개') // the count per date opens from the "?"
    expect(view([A, B])).not.toContain('다른 날짜')
  })

  it('keeps the explanations out of the screen until a "?" is pressed', () => {
    const html = view([A, B, C, rate, series({ id: 'SCHD', group: 'ETF' })])
    for (const sentence of ['배당을 포함한 총수익보다', '막대 길이는', '금리가 오르내리는 것은', '열 머리로 바꾼 정렬']) expect(html).not.toContain(sentence)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('role="dialog"')
  })

  it('says nothing of strong or weak, and no signal', () => {
    const html = view([A, B, C, rate])
    for (const word of ['강세', '약세', '매수', '매도', '신호', '과열']) expect(html).not.toContain(word)
  })
})

describe('the 빅테크 · 버크셔 quotes', () => {
  const stock = (id: string, over: Partial<MarketSeries> = {}) => series({ id, name: id, group: '미국 주식', dates: ['2025-01-02', '2025-01-03'], levels: [200, 201.5], ...over })
  const view = (assets: MarketSeries[], today = FRESH) => renderToString(<MarketView again={again} state={ready(assets)} today={today} />)
  const quote = (html: string, id: string) => html.slice(html.indexOf(`data-testid="market-quote-${id}"`)).split('</li>')[0]!

  it('sits on top and lists all eight, a stock the file does not carry saying so', () => {
    const html = view([stock('AAPL'), series({ id: 'SP500' })])
    expect(html.indexOf('data-testid="market-quotes"')).toBeLessThan(html.indexOf('data-testid="market-summary"'))
    expect([...html.matchAll(/data-testid="market-quote-([A-Z]+)"/g)].map((m) => m[1])).toEqual(US_STOCKS.map((s) => s.id))
    expect(quote(html, 'MSFT')).toContain('data-status="missing"')
    expect(quote(html, 'MSFT')).toContain('자료 없음')
    expect(quote(html, 'BRKB')).toContain('BRK.B')
  })

  it('shows the USD close, the change in dollars and percent, and both dates', () => {
    const q = quote(view([stock('AAPL')]), 'AAPL')
    expect(q).toContain('$201.50')
    expect(q).toContain('+$1.50 (+0.75%)')
    expect(q).toContain('01-03 (금) 종가 · 01-02 (목) 대비')
    expect(q).toContain('tone-up')
    expect(q).toContain('data-status="ok"')
  })

  it('writes a fall with a real minus, and takes the colour off a row that failed a check while keeping its numbers', () => {
    expect(quote(view([stock('TSLA', { levels: [200, 190] })]), 'TSLA')).toContain('−$10.00 (−5.00%)')
    const q = quote(view([stock('TSLA', { check: { state: 'needsReview', reasons: ['하루 변동이 상한을 넘음'], ran: ['dailyMove'] } })]), 'TSLA')
    expect(q).toContain('$201.50')
    expect(q).toContain('확인 필요')
    expect(q).toContain('look-review')
    expect(q).not.toMatch(/tone-(up|down)/)
  })

  it('says per stock how old it is, even while another asset keeps the banner away', () => {
    // 2025-01-09 is four trading days after Friday 01-03. 비트코인 closed that day, so the banner above stays silent.
    const html = view([stock('AAPL'), series({ id: 'BTC', dates: ['2025-01-09'], levels: [1] })], '2025-01-09')
    expect(html).not.toContain('data-testid="market-stale"')
    expect(quote(html, 'AAPL')).toContain('4거래일 지남')
  })

  it('marks a stock whose close is from an earlier date than the other stocks', () => {
    const html = view([stock('AAPL'), stock('MSFT', { dates: ['2024-12-31', '2025-01-02'], levels: [1, 2] })])
    expect(quote(html, 'MSFT')).toContain('이전 날짜')
    expect(quote(html, 'AAPL')).not.toContain('이전 날짜')
  })

  it('leaves the change a dash with a single close', () => {
    const q = quote(view([stock('AAPL', { dates: ['2025-01-03'], levels: [5] })]), 'AAPL')
    expect(q).toContain('$5.00')
    expect(q).toMatch(/data-testid="market-quote-change-AAPL"[^>]*>—</)
  })

  it('keeps the single stocks out of the 시장 요약 and in the table', () => {
    const html = view([stock('AAPL'), series({ id: 'SP500' })])
    expect(html).not.toContain('data-testid="market-summary-row-AAPL"')
    expect(html).toContain('data-testid="market-summary-row-SP500"')
    expect(html).toContain('data-testid="market-row-AAPL"')
  })
})
