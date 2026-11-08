// The single store. A share link wins over saved state, and importing one can be undone, because it replaces what was saved.

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type Dispatch, type ReactNode } from 'react'
import { decodeShareHash } from './config'
import { defaultState } from './defaults'
import { loadState, saveState } from './persist'
import { reducer } from './reducer'
import type { Action, AppConfig, AppState } from './types'

interface StoreValue {
  state: AppState
  dispatch: Dispatch<Action>
  /** Applies a shared-configuration link (`#config=...`) the router read from the address. */
  applyShare(hash: string): void
}

const StoreContext = createContext<StoreValue | null>(null)
const SAVE_DELAY_MS = 250

function shareMessage(warnings: readonly string[]): string {
  const base = '공유 링크의 설정을 불러왔습니다.'
  return warnings.length > 0 ? `${base} ${warnings.join(' ')}` : base
}

/** A share link the router read from the address. `seq` tells a newer link from one already applied. */
export interface ShareRequest {
  hash: string
  seq: number
}

function initialState({ knownAssets, share }: { knownAssets: ReadonlySet<string>; share: ShareRequest | null }): AppState {
  const base = defaultState()
  const saved = loadState()
  const fromSaved: AppState =
    saved.status === 'ok'
      ? { ...base, ...saved.config, ui: { ...saved.ui, lastEditedAsset: {} } }
      : saved.status === 'invalid'
        ? { ...base, notice: { kind: 'error', message: saved.message, canUndo: false } }
        : base

  // The link that is waiting when the lab opens is applied here, before its first render.
  const link = share?.hash ?? null
  const shared = link === null ? null : decodeShareHash(link, knownAssets)
  if (shared === null) return fromSaved
  if (!shared.ok) return { ...fromSaved, notice: { kind: 'error', message: `공유 링크를 적용하지 않았습니다: ${shared.errors[0]}`, canUndo: false } }
  return reducer(fromSaved, { type: 'importConfig', config: shared.config, message: shareMessage(shared.warnings) })
}

export function StoreProvider({ knownAssets, share = null, children }: { knownAssets: ReadonlySet<string>; share?: ShareRequest | null; children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, { knownAssets, share }, initialState)

  const applyShare = useCallback(
    (hash: string): void => {
      const shared = decodeShareHash(hash, knownAssets)
      if (shared === null) return
      if (shared.ok) dispatch({ type: 'importConfig', config: shared.config, message: shareMessage(shared.warnings) })
      else dispatch({ type: 'setNotice', notice: { kind: 'error', message: `공유 링크를 적용하지 않았습니다: ${shared.errors[0]}`, canUndo: false } })
    },
    [knownAssets],
  )

  // A link that arrives while the lab is open is applied once, by its sequence number; the one it opened with was taken above.
  const appliedSeq = useRef(share?.seq ?? 0)
  useEffect(() => {
    if (share === null || share.seq === appliedSeq.current) return
    appliedSeq.current = share.seq
    applyShare(share.hash)
  }, [share, applyShare])

  const latest = useRef(state)
  latest.current = state
  const saveFailureShown = useRef(false)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (saveState(latest.current) || saveFailureShown.current) return
      saveFailureShown.current = true
      dispatch({ type: 'setNotice', notice: { kind: 'error', message: '이 브라우저에 설정을 저장할 수 없어 다음 접속 때 복원되지 않습니다. 설정 JSON을 내보내 두세요.', canUndo: false } })
    }, SAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [state.portfolios, state.settings, state.customPresets, state.ui.activePortfolioId, state.ui.hiddenPortfolioIds, state.ui.collapsedPortfolioIds])
  useEffect(() => {
    const flush = (): void => void saveState(latest.current)
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [])

  const value = useMemo(() => ({ state, dispatch, applyShare }), [state, applyShare])
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext)
  if (!value) throw new Error('useStore must be used inside StoreProvider')
  return value
}

export function configFrom(state: AppState): AppConfig {
  return { portfolios: state.portfolios, settings: state.settings, customPresets: state.customPresets }
}
