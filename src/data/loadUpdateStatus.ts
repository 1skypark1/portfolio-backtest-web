// Reads update-status.json (docs/CONTRACT.md §9.5): how the last scheduled update ended and when. ops/auto-update-run.sh
// writes it beside market.json, and it holds nothing else: the folder is served without a sign-in.

import { generatedAtTime } from './generatedAge'
import { dataBaseUrl, fetchJson } from './loadData'

/**
 * When the last scheduled update failed. null when it did not, or nothing usable says so (no file yet, a broken one);
 * undefined when no answer was received, so that what is already known stays. Never rejects.
 */
export async function loadUpdateFailure(fetcher: typeof fetch, baseUrl = dataBaseUrl()): Promise<string | null | undefined> {
  const fetched = await fetchJson(`${baseUrl}update-status.json`, fetcher)
  if ('problem' in fetched) return fetched.unreached ? undefined : null
  const { ok, finishedAt } = (fetched.value ?? {}) as { ok?: unknown; finishedAt?: unknown }
  return ok === false && typeof finishedAt === 'string' && Number.isFinite(generatedAtTime(finishedAt)) ? finishedAt : null
}

/** The failure is newer than the file that is shown: an update run by hand after it has already brought new data. */
export const failedSince = (failedAt: string | null, generatedAt: string): boolean => failedAt !== null && generatedAtTime(failedAt) > generatedAtTime(generatedAt)
