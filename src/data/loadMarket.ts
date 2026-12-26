// Reads market.json (docs/CONTRACT.md §9). It is a file of its own, apart from dataset.json and manifest.json: the lab
// never reads it, and the market tab reads nothing else. A missing file is an expected state (first run, public build).

import { marketFileError, type MarketFile } from '../lib/market'
import { generatedAtTime } from './generatedAge'
import { dataBaseUrl, fetchJson } from './loadData'

export type MarketLoad =
  | { status: 'ready'; file: MarketFile }
  /** No file there: the update has not written one yet, or this is a build without data. */
  | { status: 'empty' }
  /** The file was not received: no connection, or an error of the server. */
  | { status: 'unreached' }
  /** A file that could not be used. `message` is Korean, ready to show. */
  | { status: 'unreadable'; message: string }

/** Never rejects: whatever goes wrong comes back as a state the screen can show. */
export async function loadMarket(baseUrl = dataBaseUrl(), fetcher: typeof fetch = fetch): Promise<MarketLoad> {
  const fetched = await fetchJson(`${baseUrl}market.json`, fetcher)
  if ('problem' in fetched) {
    if (fetched.missing) return { status: 'empty' }
    return fetched.unreached ? { status: 'unreached' } : { status: 'unreadable', message: fetched.problem }
  }
  const problem = marketFileError(fetched.value)
  if (problem) return { status: 'unreadable', message: problem }
  const file = fetched.value as MarketFile
  if (!Number.isFinite(generatedAtTime(file.generatedAt))) return { status: 'unreadable', message: 'market.json의 생성 시각이 올바른 UTC 시각이 아닙니다.' }
  return { status: 'ready', file }
}
