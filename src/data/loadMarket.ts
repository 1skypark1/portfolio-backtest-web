// Reads market.json (docs/CONTRACT.md §9). It is a file of its own, apart from dataset.json and manifest.json: the lab
// never reads it, and the market tab reads nothing else. A missing file is an expected state (first run, public build).

import { marketFileError, type MarketFile } from '../lib/market'
import { dataBaseUrl } from './loadData'

export type MarketLoad =
  | { status: 'ready'; file: MarketFile }
  /** No file there: the update has not written one yet, or this is a build without data. */
  | { status: 'empty' }
  /** A file or answer that could not be used. `message` is Korean, ready to show. */
  | { status: 'unreadable'; message: string }

/** Never rejects: whatever goes wrong comes back as a state the screen can show. */
export async function loadMarket(baseUrl = dataBaseUrl(), fetcher: typeof fetch = fetch): Promise<MarketLoad> {
  const url = `${baseUrl}market.json`
  let response: Response
  try {
    response = await fetcher(url)
  } catch {
    return { status: 'unreadable', message: `${url}에 연결하지 못했습니다.` }
  }
  if (response.status === 404) return { status: 'empty' }
  if (!response.ok) return { status: 'unreadable', message: `${url}: 응답 코드 ${response.status}` }
  let body: string
  try {
    body = await response.text()
  } catch {
    return { status: 'unreadable', message: `${url}를 받는 중에 연결이 끊겼습니다.` }
  }
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    // A static host often answers a missing path with its index.html and a 200: that is a missing file, not a damaged one.
    return body.trimStart().startsWith('<') ? { status: 'empty' } : { status: 'unreadable', message: `${url}: JSON으로 읽지 못했습니다. 파일이 잘렸거나 손상됐을 수 있습니다.` }
  }
  const problem = marketFileError(value)
  return problem ? { status: 'unreadable', message: problem } : { status: 'ready', file: value as MarketFile }
}
