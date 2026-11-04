// The page's check of a dataset it has just read. The rules live in one place, the Rust engine (`PreparedDataset`,
// docs/CONTRACT.md §4 "데이터셋 검사"): this asks it to validate the JSON and keeps nothing, so the page can never
// accept a dataset the engine would later refuse, and the Korean messages are the engine's own.
//
// A dataset that passes is deep-frozen. The engine worker holds its own copy of the values it checked, so an in-place
// edit of this object would be silently ignored by every later run; frozen, the edit throws instead. To change values,
// pass a new object (for example `structuredClone`). A dataset that fails stays editable.

import { loadWasm } from '../engine-client/wasm'

function deepFreeze(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
}

/** Why the engine cannot use this value as a dataset (Korean, ready to show), or null. */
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
    return `계산 엔진을 불러오지 못해 데이터셋을 검사하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`
  }
  const problem = wasm.validateDataset(json)
  if (problem !== undefined) return problem
  deepFreeze(dataset)
  return null
}
