// Writes the synthetic dataset.json and manifest.json (see make-fixture.ts) and a small market.json (CONTRACT §9). Plain JS so it needs no Node typings.
//   node e2e/fixtures/write-fixture.mjs [outDir]

import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFixture } from './make-fixture.ts'

export const DEFAULT_FIXTURE_DIR = resolve(fileURLToPath(new URL('../../node_modules/.cache/pbl-e2e-fixture', import.meta.url)))

/** About three years of weekday closes with a gentle wave, long enough for the period shortcuts of the detail chart. */
function longSeries() {
  const dates = []
  const levels = []
  for (let day = Date.UTC(2022, 0, 3), i = 0; day <= Date.UTC(2025, 2, 4); day += 86_400_000) {
    const weekday = new Date(day).getUTCDay()
    if (weekday === 0 || weekday === 6) continue
    dates.push(new Date(day).toISOString().slice(0, 10))
    levels.push(Math.round((2400 + i * 0.4 + 80 * Math.sin(i / 25)) * 100) / 100)
    i++
  }
  return { dates, levels }
}

/**
 * Five market assets with their own dates and currencies: a long one for the detail chart, one whose source could not be used (no numbers), one that
 * failed a check but still has its numbers, one that passed, and a 금리 자산 (a level in percent). The dates are in 2025, so the stale-data banner shows.
 */
export function buildMarketFixture() {
  const ran = ['source', 'empty', 'positive', 'dailyMove', 'freshness']
  const check = { state: 'ok', reasons: [], ran }
  const source = (id) => ({ id: `fixture:${id}`, label: `Fixture ${id}` })
  return {
    schemaVersion: 1,
    generatedAt: '2025-03-04T22:00:00+00:00',
    staleAfterTradingDays: 3,
    assets: [
      { id: 'SP500', name: 'S&P500', group: '지수', currency: 'USD', kind: 'price', annualizationDays: 252, source: source('SP500'), dates: ['2024-12-31', '2025-03-03', '2025-03-04'], levels: [5881.63, 5849.72, 5778.15], check },
      { id: 'KOSPI', name: '코스피', group: '지수', currency: 'KRW', kind: 'price', annualizationDays: 252, source: source('KOSPI'), ...longSeries(), check },
      { id: 'NDX', name: '나스닥100', group: '지수', currency: 'USD', kind: 'price', annualizationDays: 252, source: source('NDX'), dates: [], levels: [], check: { state: 'needsReview', reasons: ['원천 파일이 없음: yahoo/NDX.parquet'], ran: ['source'] } },
      { id: 'UST10Y', name: '미국 국채 10년', group: '금리', currency: 'USD', kind: 'rate', annualizationDays: 252, source: source('UST10Y'), dates: ['2024-12-31', '2025-03-03', '2025-03-04'], levels: [4.57, 4.17, 4.21], check: { state: 'ok', reasons: [], ran: ['source', 'empty', 'dailyMove', 'freshness'] } },
      { id: 'USDKRW', name: '원/달러', group: '환율', currency: 'KRW', kind: 'price', annualizationDays: 252, source: source('USDKRW'), dates: ['2024-12-31', '2025-02-28'], levels: [1472.5, 1456.03], check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음: 2025-02-28 +20.0%'], ran } },
    ],
  }
}

export function writeFixture(dir = DEFAULT_FIXTURE_DIR) {
  mkdirSync(dir, { recursive: true })
  const { dataset, manifest } = buildFixture()
  writeFileSync(join(dir, 'dataset.json'), JSON.stringify(dataset))
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'market.json'), JSON.stringify(buildMarketFixture()))
  return dir
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`fixture written to ${writeFixture(process.argv[2] ? resolve(process.argv[2]) : undefined)}`)
}
