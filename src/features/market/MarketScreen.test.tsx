// Smoke tests for the market tab's states. Server rendering is enough: nothing here waits on a chart or the network.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TABS } from '../../components/shell/Nav'
import type { MarketLoad } from '../../data/loadMarket'
import type { MarketFile, MarketSeries } from '../../lib/market'
import { hashForTab, tabFromHash } from '../account/route'
import { MarketView } from './MarketScreen'

function series(over: Partial<MarketSeries> & Pick<MarketSeries, 'id'>): MarketSeries {
  return {
    name: over.id,
    group: '지수',
    currency: 'USD',
    kind: 'price',
    source: { id: 'yahoo:x', label: 'Yahoo Finance x' },
    dates: ['2024-12-31', '2025-01-02', '2025-01-03'],
    levels: [100, 102, 103.02],
    check: { state: 'ok', reasons: [], ran: ['source'] },
    ...over,
  }
}

const ready = (assets: MarketSeries[]): MarketLoad => ({ status: 'ready', file: { schemaVersion: 1, generatedAt: '2025-01-03T22:00:00+00:00', assets } satisfies MarketFile })

describe('the tab itself', () => {
  it('sits between 홈 and 리밸런스, and opens from #/market', () => {
    expect(TABS.map((t) => t.id)).toEqual(['home', 'market', 'rebalance', 'lab', 'log'])
    expect(TABS.find((t) => t.id === 'market')?.label).toBe('시장')
    expect(tabFromHash('#/market')).toBe('market')
    expect(hashForTab('market')).toBe('#/market')
  })
})

describe('MarketView states', () => {
  it('says it is reading while the file loads', () => {
    expect(renderToString(<MarketView state={null} />)).toContain('읽는 중')
  })

  it('explains an absent file, and how to make one', () => {
    const html = renderToString(<MarketView state={{ status: 'empty' }} />)
    expect(html).toContain('data-testid="market-empty"')
    expect(html).toContain('시장 시계열 파일이 없습니다')
    expect(html).toContain('update_data.py --incremental')
    expect(html).not.toContain('<table')
  })

  it('shows why a file could not be used', () => {
    const html = renderToString(<MarketView state={{ status: 'unreadable', message: 'market.json의 schemaVersion이 1이 아닙니다: 2' }} />)
    expect(html).toContain('role="alert"')
    expect(html).toContain('schemaVersion이 1이 아닙니다')
  })

  it('says so when the file lists no market assets', () => {
    expect(renderToString(<MarketView state={ready([])} />)).toContain('표시할 시장 자산이 없습니다')
  })

  it('draws one row per asset with its currency, 기준일, 1D and YTD', () => {
    const html = renderToString(
      <MarketView
        state={ready([
          series({ id: 'SP500', name: 'S&P500' }),
          series({ id: 'USDKRW', name: '원/달러', group: '환율', currency: 'KRW', dates: ['2024-12-30', '2025-01-02'], levels: [1470, 1455.3] }),
        ])}
      />,
    )
    // S&P500: 103.02 against 102 is +1.00%, against 100 (last year's close) is +3.02%.
    expect(html).toMatch(/data-testid="market-row-SP500"[\s\S]*?103\.02[\s\S]*?2025-01-03[\s\S]*?\+1\.00%[\s\S]*?\+3\.02%/)
    // 원/달러 has its own 기준일 and currency: 1455.3 against 1470 is −1.00%, and it is also the YTD move.
    expect(html).toMatch(/data-testid="market-row-USDKRW"[\s\S]*?1,455\.30[\s\S]*?2025-01-02[\s\S]*?−1\.00%[\s\S]*?−1\.00%/)
    expect(html).toContain('환율 · KRW')
    expect(html).toContain('가격 기준')
    expect(html.match(/<tr/g)?.length).toBe(3) // header + two rows
  })

  it('shows 확인 필요 with the reason on a row whose source could not be used, and no numbers for it', () => {
    const html = renderToString(
      <MarketView state={ready([series({ id: 'NDX', name: '나스닥100', dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음: yahoo/NDX.parquet'], ran: ['source'] } })])} />,
    )
    expect(html).toContain('data-testid="market-flag-NDX"')
    expect(html).toContain('확인 필요: 원천 파일이 없음: yahoo/NDX.parquet')
    expect(html).not.toMatch(/\d\.\d\d%/)
  })

  it('shows — where a window is longer than the data', () => {
    const html = renderToString(<MarketView state={ready([series({ id: 'NEW', dates: ['2025-01-03'], levels: [5] })])} />)
    expect(html.match(/mkt__none/g)?.length).toBe(2) // 1D and YTD
  })

  it('has no buy or sell wording', () => {
    const html = renderToString(<MarketView state={ready([series({ id: 'SP500' })])} />)
    for (const word of ['매수', '매도', '권고', '신호', '과열', '저평가']) expect(html).not.toContain(word)
  })
})
