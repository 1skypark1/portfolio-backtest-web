// Loads dataset.json and manifest.json. The public build ships without data (docs/CONTRACT.md §6), so a missing file
// is an expected state with its own screen rather than an error.

import { datasetShapeError, deepFreeze, EngineUnavailableError } from './datasetCheck'
import { generatedAtTime } from './generatedAge'
import type { Dataset } from '../engine/types'
import type { Manifest } from './types'

export interface LoadedData {
  dataset: Dataset
  manifest: Manifest
  /** Where the data came from, for the freshness label. */
  origin: 'served' | 'local-file'
}

/**
 * `missing` also covers files that arrived but failed their checks: `invalid` tells the two apart. `unreached` is a file
 * that was not received (no connection, an error of the server): nothing is known of whether it is there.
 * `unavailable` is neither: the files may be fine, but the engine could not check them (`kind: 'engine'`), or something
 * unexpected broke while reading (`kind: 'unexpected'`). `message` is Korean, ready to show.
 */
export type LoadResult =
  | { status: 'ready'; data: LoadedData }
  | { status: 'missing'; baseUrl: string; problems: string[]; invalid: boolean }
  | { status: 'unreached' }
  | { status: 'unavailable'; kind: 'engine' | 'unexpected'; message: string }

/** The result of reading data the user picked: the data, the problems found in it, or an engine failure that says nothing about it. */
export type ParsedData = { data: { dataset: Dataset; manifest: Manifest } } | { problems: string[] } | { engineError: string }

function unavailable(error: unknown): { status: 'unavailable'; kind: 'engine' | 'unexpected'; message: string } {
  if (error instanceof EngineUnavailableError) return { status: 'unavailable', kind: 'engine', message: error.message }
  return { status: 'unavailable', kind: 'unexpected', message: `데이터를 여는 중에 예기치 않은 오류가 났습니다: ${error instanceof Error ? error.message : String(error)}` }
}

export function dataBaseUrl(env: { VITE_DATA_BASE_URL?: string; BASE_URL?: string } = import.meta.env): string {
  const configured = env.VITE_DATA_BASE_URL?.trim()
  const base = configured ? configured : `${env.BASE_URL ?? '/'}data/`
  return base.endsWith('/') ? base : `${base}/`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The checks the UI relies on. Korean message, or null when usable. */
export function manifestError(value: unknown): string | null {
  if (!isRecord(value)) return 'manifest.json이 JSON 객체가 아닙니다.'
  if (value.schemaVersion !== 1) return `manifest.json의 schemaVersion이 1이 아닙니다: ${String(value.schemaVersion)}`
  for (const field of ['generatedAt', 'dataThrough', 'firstDate'] as const) {
    if (typeof value[field] !== 'string') return `manifest.json에 ${field}가 없습니다.`
  }
  if (!isRecord(value.assets)) return 'manifest.json에 assets가 없습니다.'
  for (const [id, meta] of Object.entries(value.assets)) {
    if (!isRecord(meta) || typeof meta.ticker !== 'string' || typeof meta.nameKo !== 'string') {
      return `manifest.json의 자산 ${id}에 ticker나 nameKo가 없습니다.`
    }
  }
  if (!isRecord(value.assumptions)) return 'manifest.json에 assumptions가 없습니다.'
  if (!Array.isArray(value.overlapReports)) return 'manifest.json에 overlapReports가 없습니다.'
  if (!Array.isArray(value.sources)) return 'manifest.json에 sources가 없습니다.'
  if (!isRecord(value.validation) || typeof value.validation.passed !== 'boolean') return 'manifest.json에 validation이 없습니다.'
  return null
}

/** The manifest has to describe the dataset it came with, or every label on the page would be about other numbers. */
export function pairError(dataset: Dataset, manifest: Manifest): string | null {
  const first = dataset.dates[0]
  if (manifest.firstDate !== first) {
    return `dataset.json은 ${String(first)}부터인데 manifest.json은 ${manifest.firstDate}부터입니다. 같은 실행에서 만든 두 파일을 쓰세요.`
  }
  const last = dataset.dates[dataset.dates.length - 1]
  if (manifest.dataThrough !== last) {
    return `dataset.json은 ${String(last)}까지인데 manifest.json은 ${manifest.dataThrough}까지입니다. 같은 실행에서 만든 두 파일을 쓰세요.`
  }
  for (const id of Object.keys(dataset.assets)) {
    if (!manifest.assets[id]) return `dataset.json의 자산 ${id}가 manifest.json에 없습니다.`
  }
  return null
}

function generatedAtError(dataset: Dataset, manifest: Manifest, mismatchMessage: string): string | null {
  if (!Number.isFinite(generatedAtTime(manifest.generatedAt))) {
    return 'manifest.json의 생성 시각이 올바른 UTC 시각이 아닙니다.'
  }
  if (dataset.generatedAt !== manifest.generatedAt) {
    return mismatchMessage
  }
  return null
}

function validationFailureMessage(validation: Manifest['validation']): string {
  const failed = Array.isArray(validation.checks)
    ? validation.checks.filter((check) => isRecord(check) && check.passed === false)
    : []
  if (failed.length === 0) {
    return 'manifest.json의 데이터 검증이 실패했습니다(validation.passed=false). 데이터를 다시 만든 뒤 같은 실행의 두 파일을 쓰세요.'
  }
  const names = failed
    .map((check) => (typeof check.name === 'string' && check.name.length > 0 ? check.name : null))
    .filter((name): name is string => name !== null)
  const summary = names.length > 0 ? `: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` 외 ${names.length - 5}건` : ''}` : ''
  return `manifest.json의 데이터 검증이 ${failed.length}건 실패했습니다${summary}. 데이터를 다시 만든 뒤 같은 실행의 두 파일을 쓰세요.`
}

function dataCheckProblems(dataset: Dataset, manifest: Manifest, generatedMismatchMessage: string): string[] {
  const problems: string[] = []
  if (!manifest.validation.passed) problems.push(validationFailureMessage(manifest.validation))
  const mismatch = pairError(dataset, manifest)
  if (mismatch) problems.push(mismatch)
  const generatedProblem = generatedAtError(dataset, manifest, generatedMismatchMessage)
  if (generatedProblem) problems.push(generatedProblem)
  return problems
}

/** Shape-checks both documents (the dataset by the engine, which freezes it when it passes) and pairs them, or returns every problem found. */
export async function parseData(datasetValue: unknown, manifestValue: unknown): Promise<ParsedData> {
  const problems: string[] = []
  let datasetProblem: string | null
  try {
    datasetProblem = await datasetShapeError(datasetValue)
  } catch (error) {
    if (error instanceof EngineUnavailableError) return { engineError: error.message }
    throw error
  }
  if (datasetProblem) problems.push(`dataset.json: ${datasetProblem}`)
  const manifestProblem = manifestError(manifestValue)
  if (manifestProblem) problems.push(manifestProblem)
  if (problems.length > 0) return { problems }
  const dataset = datasetValue as Dataset
  const manifest = manifestValue as Manifest
  const checkProblems = dataCheckProblems(
    dataset,
    manifest,
    `dataset.json과 manifest.json의 생성 시각이 다릅니다(dataset.json: ${dataset.generatedAt}, manifest.json: ${manifest.generatedAt}). 같은 실행에서 만든 두 파일을 쓰세요.`,
  )
  if (checkProblems.length > 0) return { problems: checkProblems }
  return { data: { dataset, manifest } }
}

/**
 * One JSON file. `missing` marks a file that is simply not there (a 404, or a static host answering a missing path with its
 * index page and a 200), `corrupt` a file that arrived and is broken, `unreached` one that was not received.
 */
export type FetchedJson = { value: unknown } | { problem: string; corrupt?: boolean; missing?: boolean; unreached?: boolean }

export async function fetchJson(url: string, fetcher: typeof fetch): Promise<FetchedJson> {
  let response: Response
  try {
    response = await fetcher(url)
  } catch {
    return { problem: `${url}에 연결하지 못했습니다.`, unreached: true }
  }
  if (!response.ok) return { problem: `${url}: 응답 코드 ${response.status}`, ...(response.status === 404 ? { missing: true } : { unreached: true }) }
  let body: string
  try {
    body = await response.text()
  } catch {
    return { problem: `${url}를 받는 중에 연결이 끊겼습니다.`, unreached: true }
  }
  try {
    return { value: JSON.parse(body) }
  } catch {
    // A static host often answers a missing path with its index.html and a 200. Anything else did arrive, and is broken.
    return body.trimStart().startsWith('<') ? { problem: `${url}: JSON이 아닙니다.`, missing: true } : { problem: `${url}: JSON으로 읽지 못했습니다. 파일이 잘렸거나 손상됐을 수 있습니다.`, corrupt: true }
  }
}

/** Never rejects: whatever goes wrong comes back as a result the page can show, so the first screen cannot hang on its splash. */
export async function loadData(baseUrl = dataBaseUrl(), fetcher: typeof fetch = fetch): Promise<LoadResult> {
  try {
    return await readServedData(baseUrl, fetcher)
  } catch (error) {
    return unavailable(error)
  }
}

/**
 * Fast main-thread structural check for served datasets. Full Rust `PreparedDataset` validation runs once inside the
 * engine Worker on `load`, avoiding a duplicate 798 KB .wasm download and permanent main-thread WASM memory.
 */
function servedDatasetQuickError(value: unknown): string | null {
  if (!isRecord(value)) return 'dataset.json이 JSON 객체가 아닙니다.'
  if (value.schemaVersion !== 1) return `dataset.json: 지원하지 않는 schemaVersion입니다: ${String(value.schemaVersion)}`
  if (!Array.isArray(value.dates)) return 'dataset.json에 dates 배열이 없습니다.'
  if (!isRecord(value.assets)) return 'dataset.json에 assets 객체가 없습니다.'
  return null
}

async function readServedData(baseUrl: string, fetcher: typeof fetch): Promise<LoadResult> {
  const [dataset, manifest] = await Promise.all([fetchJson(`${baseUrl}dataset.json`, fetcher), fetchJson(`${baseUrl}manifest.json`, fetcher)])
  const problems: string[] = []
  if ('problem' in dataset) problems.push(dataset.problem)
  if ('problem' in manifest) problems.push(manifest.problem)
  if (!('value' in dataset) || !('value' in manifest)) {
    const has = (mark: 'corrupt' | 'unreached'): boolean => [dataset, manifest].some((file) => !('value' in file) && file[mark] === true)
    const invalid = has('corrupt')
    return !invalid && has('unreached') ? { status: 'unreached' } : { status: 'missing', baseUrl, problems, invalid }
  }
  const datasetProblem = servedDatasetQuickError(dataset.value)
  if (datasetProblem) problems.push(datasetProblem)
  const manifestProblem = manifestError(manifest.value)
  if (manifestProblem) problems.push(manifestProblem)
  if (problems.length > 0) return { status: 'missing', baseUrl, problems, invalid: true }
  const parsedDataset = dataset.value as Dataset
  const parsedManifest = manifest.value as Manifest
  // A publish can replace the two files between requests, even when the market cutoff stayed the same.
  const checkProblems = dataCheckProblems(
    parsedDataset,
    parsedManifest,
    'dataset.json과 manifest.json의 생성 시각이 다릅니다. 앱에 다시 돌아오면 서버 파일을 재확인합니다.',
  )
  if (checkProblems.length > 0) return { status: 'missing', baseUrl, problems: checkProblems, invalid: true }
  deepFreeze(parsedDataset)
  return { status: 'ready', data: { dataset: parsedDataset, manifest: parsedManifest, origin: 'served' } }
}

/** Reads the user's own files. They stay in this tab: nothing is uploaded or stored. Never rejects. */
export async function loadLocalFiles(files: readonly File[]): Promise<{ data: LoadedData } | { problems: string[] } | { engineError: string }> {
  try {
    return await readLocalFiles(files)
  } catch (error) {
    return { engineError: unavailable(error).message }
  }
}

async function readLocalFiles(files: readonly File[]): Promise<{ data: LoadedData } | { problems: string[] } | { engineError: string }> {
  const datasetFile = files.find((f) => f.name.toLowerCase().includes('dataset'))
  const manifestFile = files.find((f) => f.name.toLowerCase().includes('manifest'))
  const problems: string[] = []
  if (!datasetFile) problems.push('파일 이름에 dataset이 들어간 JSON을 찾지 못했습니다.')
  if (!manifestFile) problems.push('파일 이름에 manifest가 들어간 JSON을 찾지 못했습니다.')
  if (!datasetFile || !manifestFile) return { problems }
  const read = async (file: File): Promise<{ value: unknown } | { problem: string }> => {
    try {
      return { value: JSON.parse(await file.text()) }
    } catch {
      return { problem: `${file.name}: JSON으로 읽지 못했습니다.` }
    }
  }
  const [datasetValue, manifestValue] = await Promise.all([read(datasetFile), read(manifestFile)])
  if ('problem' in datasetValue) problems.push(datasetValue.problem)
  if ('problem' in manifestValue) problems.push(manifestValue.problem)
  if (!('value' in datasetValue) || !('value' in manifestValue)) return { problems }
  const parsed = await parseData(datasetValue.value, manifestValue.value)
  if ('problems' in parsed || 'engineError' in parsed) return parsed
  return { data: { ...parsed.data, origin: 'local-file' } }
}
