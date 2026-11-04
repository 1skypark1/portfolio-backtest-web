// localStorage persistence. Storage can throw or come back empty in a private window, so every access is guarded and
// the app always works without it.

import { serializeConfig, validateConfig } from './config'
import type { AppConfig, AppState } from './types'

const STORAGE_KEY = 'pbl.state'
const STORAGE_VERSION = 1

interface StoredUi {
  activePortfolioId: string | null
  hiddenPortfolioIds: string[]
  collapsedPortfolioIds: string[]
}

export type LoadedState = { status: 'empty' } | { status: 'invalid'; message: string } | { status: 'ok'; config: AppConfig; ui: StoredUi }

function stringList(value: unknown, allowed: ReadonlySet<string>): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && allowed.has(x)) : []
}

export function parseStored(raw: string | null): LoadedState {
  if (raw === null) return { status: 'empty' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { status: 'invalid', message: '저장된 설정을 읽지 못해 기본 설정으로 시작합니다.' }
  }
  const stored = parsed as { version?: unknown; config?: unknown; ui?: Record<string, unknown> } | null
  if (stored?.version !== STORAGE_VERSION) return { status: 'invalid', message: '저장된 설정의 버전이 달라 기본 설정으로 시작합니다.' }
  const result = validateConfig(stored.config)
  if (!result.ok) return { status: 'invalid', message: `저장된 설정이 올바르지 않아 기본 설정으로 시작합니다: ${result.errors[0]}` }
  const ids = new Set(result.config.portfolios.map((p) => p.id))
  const active = stored.ui?.activePortfolioId
  return {
    status: 'ok',
    config: result.config,
    ui: {
      activePortfolioId: typeof active === 'string' && ids.has(active) ? active : (result.config.portfolios[0]?.id ?? null),
      hiddenPortfolioIds: stringList(stored.ui?.hiddenPortfolioIds, ids),
      collapsedPortfolioIds: stringList(stored.ui?.collapsedPortfolioIds, ids),
    },
  }
}

export function loadState(): LoadedState {
  try {
    return parseStored(localStorage.getItem(STORAGE_KEY))
  } catch {
    return { status: 'empty' }
  }
}

export function serializeState(state: AppState): string {
  return JSON.stringify({
    version: STORAGE_VERSION,
    config: serializeConfig(state),
    ui: {
      activePortfolioId: state.ui.activePortfolioId,
      hiddenPortfolioIds: state.ui.hiddenPortfolioIds,
      collapsedPortfolioIds: state.ui.collapsedPortfolioIds,
    },
  })
}

export function saveState(state: AppState): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, serializeState(state))
    return true
  } catch {
    return false
  }
}
