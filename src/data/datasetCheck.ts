// The page's check of a dataset it has just read. The rules live in one place, the Rust engine (`PreparedDataset`,
// docs/CONTRACT.md §4 "데이터셋 검사"): this asks it to validate the JSON and keeps nothing, so the page can never
// accept a dataset the engine would later refuse, and the Korean messages are the engine's own.
//
// A dataset that passes is deep-frozen. The engine worker holds its own copy of the values it checked, so an in-place
// edit of this object would be silently ignored by every later run; frozen, the edit throws instead. To change values,
// pass a new object (for example `structuredClone`). A dataset that fails stays editable.
//
// "The dataset is bad" (a string result) and "the engine could not check it" (an EngineUnavailableError) are different
// outcomes: a wasm file that failed to load or a trap inside the checker says nothing about the data, so the page must
// never tell the user their data file is corrupt in that case.

import { loadWasm } from '../engine-client/wasm'

/** The engine itself failed (the wasm module did not load, or the checker trapped), as opposed to the data being invalid. */
export class EngineUnavailableError extends Error {
  constructor(detail: string) {
    super(`계산 엔진을 불러오지 못했습니다. 데이터 파일의 문제가 아닐 수 있습니다. 페이지를 새로 고쳐도 같으면 다른 브라우저로 열어 보세요. (${detail})`)
    this.name = 'EngineUnavailableError'
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** True when loading the wasm module failed due to a transient network/fetch/abort error rather than an incompatible engine. */
export function isWasmNetworkError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true
  if (error instanceof TypeError) return true
  const message = describe(error).toLowerCase()
  return /failed to fetch|network|err_connection|load failed|aborted|timeout/.test(message)
}

export function deepFreeze(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
}

/**
 * Why the engine cannot use this value as a dataset (Korean, ready to show), or null.
 * Rejects with `EngineUnavailableError` when the engine could not do the check at all.
 */
export async function datasetShapeError(dataset: unknown): Promise<string | null> {
  let json: string | undefined
  try {
    json = JSON.stringify(dataset)
  } catch {
    return '데이터셋을 JSON으로 바꾸지 못했습니다.'
  }
  if (json === undefined) return '데이터셋이 객체가 아닙니다.'
  let wasm
  try {
    wasm = await loadWasm()
  } catch (error) {
    throw new EngineUnavailableError(describe(error))
  }
  let problem: string | undefined
  try {
    problem = wasm.validateDataset(json)
  } catch (error) {
    // A trap (`unreachable`, out of memory) is the engine failing, not a verdict on the data.
    throw new EngineUnavailableError(`데이터셋을 검사하던 중 엔진이 멈췄습니다: ${describe(error)}`)
  }
  if (problem !== undefined) return problem
  deepFreeze(dataset)
  return null
}
