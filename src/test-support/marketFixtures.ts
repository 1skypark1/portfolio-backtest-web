import type { MarketSeries } from '../lib/market'

export function series(over: Partial<MarketSeries> & Pick<MarketSeries, 'id'>): MarketSeries {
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
