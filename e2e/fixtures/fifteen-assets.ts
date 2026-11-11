// Fifteen market assets for the 시장 요약 specs, in the shape of the real market.json (ten prices, five 금리 자산).

/** Fifteen market assets in the shape of the real file (ten prices, five 금리 자산), a year and a half of weekday closes ending 2026-11-10. */
export function fifteenAssets() {
  const dates: string[] = []
  for (let day = Date.UTC(2025, 9, 1); day <= Date.UTC(2026, 10, 10); day += 86_400_000) {
    const weekday = new Date(day).getUTCDay()
    if (weekday !== 0 && weekday !== 6) dates.push(new Date(day).toISOString().slice(0, 10))
  }
  const ran = ['source', 'empty', 'positive', 'dailyMove', 'freshness']
  const make = (id: string, name: string, group: string, kind: 'price' | 'rate', currency: string, base: number, drift: number, drop = 0) => {
    const used = dates.slice(0, dates.length - drop)
    const levels = used.map((_, i) => Math.round((base * (1 + drift * i + 0.04 * Math.sin(i / 17 + base))) * 100) / 100)
    return { id, name, group, currency, kind, annualizationDays: 252, source: { id: `fixture:${id}`, label: id }, dates: used, levels, check: { state: 'ok', reasons: [], ran } }
  }
  return [
    make('SCHD', 'SCHD', 'ETF', 'price', 'USD', 30, 0.0004),
    make('USDKRW', '원/달러', '환율', 'price', 'KRW', 1380, 0.0001, 3),
    make('DXY', '달러인덱스', '환율', 'price', 'USD', 100, 0.00005),
    make('SP500', 'S&P500', '지수', 'price', 'USD', 6000, 0.0003),
    make('GOLD', '금', '원자재', 'price', 'USD', 3000, 0.0006),
    make('BTC', '비트코인', '가상자산', 'price', 'USD', 90000, 0.0001, 1),
    make('NDX', '나스닥100', '지수', 'price', 'USD', 20000, 0.0004),
    make('SILVER', '은', '원자재', 'price', 'USD', 35, 0.0009),
    make('KOSPI', '코스피', '지수', 'price', 'KRW', 3000, 0.0008, 1),
    make('KOSDAQ', '코스닥', '지수', 'price', 'KRW', 800, 0.0001, 1),
    make('T10Y2Y', '10y − 2y 금리차', '금리', 'rate', 'USD', 0.5, 0.002, 1),
    make('UST2Y', '미국 국채 2년', '금리', 'rate', 'USD', 4, 0.0001, 1),
    make('UST5Y', '미국 국채 5년', '금리', 'rate', 'USD', 4.1, 0.0001, 1),
    make('UST10Y', '미국 국채 10년', '금리', 'rate', 'USD', 4.3, 0.0001, 1),
    make('UST30Y', '미국 국채 30년', '금리', 'rate', 'USD', 4.6, 0.0001, 1),
  ]
}
