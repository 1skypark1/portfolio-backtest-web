// Deterministic synthetic dataset.json + manifest.json for the E2E specs (docs/CONTRACT.md §3, schemaVersion 1).
// The numbers are made up from a seeded PRNG: the real data is never needed, so a clone without it can run the specs.
// Pure on purpose (no Node imports, so `npm run typecheck` covers it). `write-fixture.mjs` puts the two files on disk:
// Playwright does it in globalSetup, or run `node e2e/fixtures/write-fixture.mjs [outDir]` by hand.

type Level = 'ACTUAL_ETF' | 'OFFICIAL_INDEX' | 'BACKTESTED_INDEX' | 'PROXY_ASSET' | 'SYNTHETIC'
interface Segment { start: string; end: string; level: Level; sourceId: string; sourceLabel: string; note?: string }

export const FIXTURE_FIRST_DATE = '2000-01-03'
export const FIXTURE_LAST_DATE = '2014-12-31'

/** mulberry32: a small seeded generator, so every run builds the same bytes. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normal(rand: () => number): number {
  const u = Math.max(rand(), 1e-12)
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand())
}

const round8 = (x: number): number => Math.round(x * 1e8) / 1e8
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** Weekdays only, no holiday calendar: enough for a calendar the engine treats as given. */
function tradingDates(): string[] {
  const out: string[] = []
  const end = Date.parse(`${FIXTURE_LAST_DATE}T00:00:00Z`)
  for (let ms = Date.parse(`${FIXTURE_FIRST_DATE}T00:00:00Z`); ms <= end; ms += 86_400_000) {
    const day = new Date(ms).getUTCDay()
    if (day !== 0 && day !== 6) out.push(iso(ms))
  }
  return out
}

const lowerBound = (dates: readonly string[], date: string): number => dates.findIndex((d) => d >= date)

export interface Fixture {
  dataset: Record<string, unknown>
  manifest: Record<string, unknown>
}

export function buildFixture(): Fixture {
  const dates = tradingDates()
  const n = dates.length
  const rand = prng(20261105)
  const lastDate = dates[n - 1]!

  // One market factor drives the equity-like series, so they move together the way real ones do.
  const market = new Array<number>(n).fill(0)
  const tech = new Array<number>(n).fill(0)
  for (let i = 1; i < n; i++) {
    market[i] = 0.0004 + 0.010 * normal(rand)
    tech[i] = 0.0005 + 0.7 * (market[i]! - 0.0004) + 0.009 * normal(rand)
  }
  const gold = market.map((_, i) => (i === 0 ? 0 : 0.0003 + 0.009 * normal(rand)))
  const dividend = market.map((m, i) => (i === 0 ? 0 : 0.0003 + 0.8 * (m - 0.0004) + 0.004 * normal(rand)))
  const dividendAlt = dividend.map((d, i) => (i === 0 ? 0 : d + 0.002 * normal(rand)))
  // T-bill: a small positive daily rate drifting between 0.1% and 5% a year.
  const riskFreeDaily = dates.map((d) => {
    const year = Number(d.slice(0, 4))
    const annual = year <= 2001 ? 0.045 : year <= 2004 ? 0.015 : year <= 2007 ? 0.04 : 0.001
    return round8(annual / 252)
  })

  const clamp = (x: number): number => round8(Math.max(x, -0.5))
  const series = (values: readonly number[], noise = 0): (number | null)[] =>
    values.map((v, i) => (i === 0 ? null : clamp(v + (noise > 0 ? noise * normal(rand) : 0))))

  const spy = series(market)
  const qqq = series(tech)
  const qld = series(tech.map((t) => 2 * t - 0.00003))
  const schd = series(dividend)
  const schdAlt = series(dividendAlt)
  const sgov = riskFreeDaily.map((r, i) => (i === 0 ? null : clamp(r + 0.000001 * normal(rand))))
  const gldm = series(gold)
  const voo = spy.map((r) => (r === null ? null : clamp(r + 0.0003 * normal(rand))))
  const qqqm = qqq.map((r) => (r === null ? null : clamp(r + 0.0003 * normal(rand))))

  /** A segment boundary is written as the first trading date on or after `date`, so a segment never starts on a holiday. */
  const at = (date: string): string => dates[Math.max(lowerBound(dates, date), 0)]!
  const before = (date: string): string => dates[lowerBound(dates, date) - 1]!
  const actualSeg = (from: string | null, id: string, label: string): Segment[] => {
    const start = from === null ? dates[0]! : at(from)
    return [{ start, end: lastDate, level: 'ACTUAL_ETF', sourceId: id, sourceLabel: label }]
  }
  const withHistory = (from: string, prior: Segment, id: string, label: string): Segment[] => [
    { ...prior, start: dates[0]!, end: before(from) },
    ...actualSeg(from, id, label),
  ]

  const ETF = 'fixture-etf'
  const proxy = (sourceId: string, label: string, level: Level = 'PROXY_ASSET', note?: string): Segment => ({
    start: '', end: '', level, sourceId, sourceLabel: label, ...(note ? { note } : {}),
  })

  const segments: Record<string, Segment[]> = {
    SPY: actualSeg(null, ETF, '합성 픽스처 ETF'),
    QQQ: actualSeg(null, ETF, '합성 픽스처 ETF'),
    VOO: withHistory('2006-01-03', proxy('fixture-spy', '픽스처 SPY 대체'), ETF, '합성 픽스처 ETF'),
    QQQM: withHistory('2010-01-04', proxy('fixture-qqq', '픽스처 QQQ 대체'), ETF, '합성 픽스처 ETF'),
    QLD: withHistory('2006-06-21', proxy('synthetic:qld-fixture', '픽스처 2배 레버리지 합성', 'SYNTHETIC', '합성 픽스처: 실제보다 낙관적'), ETF, '합성 픽스처 ETF'),
    SCHD: withHistory('2005-01-03', proxy('fixture-fund', '픽스처 펀드 대체'), ETF, '합성 픽스처 ETF'),
    SCHD_ALT_DVY: [
      { ...proxy('fixture-fund', '픽스처 펀드 대체'), start: dates[0]!, end: before('2002-01-02') },
      { ...proxy('fixture-dvy', '픽스처 배당 지수', 'OFFICIAL_INDEX'), start: at('2002-01-02'), end: before('2005-01-03') },
      ...actualSeg('2005-01-03', ETF, '합성 픽스처 ETF'),
    ],
    SGOV: withHistory('2010-01-04', proxy('fixture-tbill', '픽스처 T-bill 환산', 'BACKTESTED_INDEX'), ETF, '합성 픽스처 ETF'),
    GLDM: withHistory('2009-01-05', proxy('fixture-gold', '픽스처 금 고시', 'OFFICIAL_INDEX'), ETF, '합성 픽스처 ETF'),
  }
  const actualFromOf = (id: string): string | null => {
    const seg = segments[id]!.find((s) => s.level === 'ACTUAL_ETF')
    return seg ? seg.start : null
  }

  /** A few sparse distributions: quarterly for the dividend payers, a little for a broad ETF. */
  const sparse = (first: number, every: number, y: number): { i: number[]; y: number[] } => {
    const i: number[] = []
    for (let k = first; k < n; k += every) i.push(k)
    return { i, y: i.map((_, j) => round8(y * (1 + 0.05 * (j % 3)))) }
  }
  const none = { i: [] as number[], y: [] as number[] }
  const returnsOf: Record<string, (number | null)[]> = { SPY: spy, QQQ: qqq, VOO: voo, QQQM: qqqm, QLD: qld, SCHD: schd, SCHD_ALT_DVY: schdAlt, SGOV: sgov, GLDM: gldm }
  const distributionsOf: Record<string, { i: number[]; y: number[] }> = {
    SPY: sparse(40, 63, 0.004),
    VOO: sparse(41, 63, 0.004),
    SCHD: sparse(42, 63, 0.008),
    SCHD_ALT_DVY: sparse(42, 63, 0.008),
    QQQ: none, QQQM: none, QLD: none, SGOV: none, GLDM: none,
  }

  const assets: Record<string, unknown> = {}
  for (const id of Object.keys(returnsOf)) {
    assets[id] = { returns: returnsOf[id], distributions: distributionsOf[id], segments: segments[id], actualFrom: actualFromOf(id) }
  }

  // Monthly CPI rising about 2% a year, covering every month of the calendar.
  const months: string[] = []
  const values: number[] = []
  for (let y = 2000, v = 170; y <= 2014; y++) {
    for (let m = 1; m <= 12; m++) {
      months.push(`${y}-${String(m).padStart(2, '0')}`)
      values.push(round8(v))
      v *= 1.0016
    }
  }
  // USD/KRW: a slow seeded walk around 1100.
  const fxRand = prng(7)
  let fx = 1100
  const usdkrw = dates.map((_, i) => {
    if (i > 0) fx = Math.min(Math.max(fx * (1 + 0.003 * normal(fxRand)), 800), 1600)
    return round8(fx)
  })

  const generatedAt = '2026-11-05T00:00:00Z'
  const dataset = {
    schemaVersion: 1,
    generatedAt,
    dates,
    assets,
    riskFree: { returns: riskFreeDaily.map((r, i) => (i === 0 ? null : r)), sourceId: 'fixture-tbill', sourceLabel: '합성 픽스처 T-bill' },
    fx: { usdkrw, sourceLabel: '합성 픽스처 환율' },
    cpi: { months, values, sourceLabel: '합성 픽스처 CPI', seasonallyAdjusted: true },
  }

  const meta = (id: string, ticker: string, nameKo: string, index: string, productType: string, inception: string, sources: string[], selectable = true, note?: string) => ({
    id, ticker, nameKo, displayName: `${ticker} (픽스처)`, index, productType, expenseRatioPct: 0.1, inceptionDate: inception, provider: '합성 픽스처', dataSources: sources, selectable, ...(note ? { note } : {}),
  })
  const manifest = {
    schemaVersion: 1,
    generatedAt,
    dataThrough: lastDate,
    firstDate: dates[0]!,
    dataMode: 'local',
    assets: {
      SPY: meta('SPY', 'SPY', 'S&P 500 ETF', 'S&P 500', 'ETF', dates[0]!, [ETF]),
      QQQ: meta('QQQ', 'QQQ', '나스닥 100 ETF', 'Nasdaq-100', 'ETF', dates[0]!, [ETF]),
      VOO: meta('VOO', 'VOO', 'S&P 500 ETF (VOO)', 'S&P 500', 'ETF', at('2006-01-03'), [ETF, 'fixture-spy']),
      QQQM: meta('QQQM', 'QQQM', '나스닥 100 ETF (QQQM)', 'Nasdaq-100', 'ETF', at('2010-01-04'), [ETF, 'fixture-qqq']),
      QLD: meta('QLD', 'QLD', '나스닥 100 2배 레버리지', 'Nasdaq-100 2x', 'ETF', at('2006-06-21'), [ETF, 'synthetic:qld-fixture']),
      SCHD: meta('SCHD', 'SCHD', '배당성장 ETF', 'Dividend Index', 'ETF', at('2005-01-03'), [ETF, 'fixture-fund']),
      SCHD_ALT_DVY: meta('SCHD_ALT_DVY', 'SCHD_ALT_DVY', '배당성장 ETF (대체지표)', 'Dividend Index', 'ETF', at('2005-01-03'), [ETF, 'fixture-fund', 'fixture-dvy'], false),
      SGOV: meta('SGOV', 'SGOV', '초단기 국채 ETF', 'T-bill', 'ETF', at('2010-01-04'), [ETF, 'fixture-tbill']),
      GLDM: meta('GLDM', 'GLDM', '금 ETF', 'Gold', 'ETF', at('2009-01-05'), [ETF, 'fixture-gold']),
    },
    assumptions: {
      qldSynthetic: { label: '합성 레버리지(픽스처)', value: '지수 일간 수익률의 2배에서 고정 비용을 뺀 값', note: '테스트용 가짜 수치' },
      tbillConversion: { label: 'T-bill 환산(픽스처)', value: '연율을 252로 나눈 일간 수익률' },
    },
    overlapReports: [
      { assetId: 'QLD', proxyLabel: '픽스처 2배 레버리지 합성', start: at('2006-06-21'), end: lastDate, days: n - lowerBound(dates, '2006-06-21'), annualizedTrackingErrorPct: 1.5, annualizedReturnGapPct: -1.2, correlation: 0.999, byYear: [{ year: 2007, actualPct: 5, proxyPct: 6 }] },
      { assetId: 'QQQM', proxyLabel: '픽스처 QQQ 대체', start: at('2010-01-04'), end: lastDate, days: n - lowerBound(dates, '2010-01-04'), annualizedTrackingErrorPct: 0.5, annualizedReturnGapPct: 0.1, correlation: 0.99, byYear: [{ year: 2010, actualPct: 10, proxyPct: 10 }] },
    ],
    sources: [ETF, 'fixture-spy', 'fixture-qqq', 'synthetic:qld-fixture', 'fixture-fund', 'fixture-dvy', 'fixture-tbill', 'fixture-gold'].map((id) => ({
      id, label: `합성 픽스처 ${id}`, url: 'https://example.invalid/fixture', retrievedAt: generatedAt, license: 'synthetic, no third-party data', rows: n, stale: false,
    })),
    validation: { passed: true, checkedAt: generatedAt, checks: [{ name: 'fixture.shape', passed: true, detail: 'synthetic fixture' }] },
  }
  return { dataset, manifest }
}
