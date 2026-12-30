// The share link that is waiting when the lab opens is applied once, by the store's own start (not by effect order).

import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeShareHash, HASH_KEY, serializeConfig } from './config'
import { defaultState } from './defaults'
import { parseStored, saveState, serializeState } from './persist'
import { reducer } from './reducer'
import { configFrom, shareAction, StoreProvider, useStore } from './store'
import type { AppState, CustomPreset } from './types'

function Summary() {
  const { state } = useStore()
  return (
    <div>
      <p data-name>{state.portfolios[0]!.name}</p>
      <p data-presets>{state.customPresets.map((p) => p.name).join(',')}</p>
    </div>
  )
}

function encodeRawShareHash(payload: unknown): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(JSON.stringify(payload))) binary += String.fromCharCode(byte)
  return `#${HASH_KEY}${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`
}

function installLocalStorage() {
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => void data.clear(),
  }
  vi.stubGlobal('localStorage', storage)
  return storage
}

const assets = new Set(defaultState().portfolios.flatMap((p) => p.assets.map((a) => a.id)))
const config = configFrom(defaultState())
const link = encodeShareHash({ ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '공유받은 구성' } : p)) })
const myPreset: CustomPreset = { id: 'mine-1', name: '내 프리셋', assets: [{ id: 'SPY', weight: 100 }] }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('StoreProvider share', () => {
  it('starts from the share link that was waiting', () => {
    const html = renderToString(
      <StoreProvider knownAssets={assets} share={{ hash: link, seq: 1 }}>
        <Summary />
      </StoreProvider>,
    )
    expect(html).toContain('공유받은 구성')
  })

  it('starts from saved or default state without one', () => {
    const html = renderToString(
      <StoreProvider knownAssets={assets}>
        <Summary />
      </StoreProvider>,
    )
    expect(html).not.toContain('공유받은 구성')
  })

  it('keeps recipient customPresets and persists them when opening a share link', () => {
    const storage = installLocalStorage()
    const saved: AppState = { ...defaultState(), customPresets: [myPreset] }
    storage.setItem('pbl.state', serializeState(saved))

    let captured: AppState | null = null
    function Capture() {
      const { state } = useStore()
      captured = state
      return <Summary />
    }

    const html = renderToString(
      <StoreProvider knownAssets={assets} share={{ hash: link, seq: 1 }}>
        <Capture />
      </StoreProvider>,
    )
    expect(html).toContain('공유받은 구성')
    expect(html).toContain('내 프리셋')
    expect(captured!.customPresets).toEqual([myPreset])
    expect(saveState(captured!)).toBe(true)

    const restored = parseStored(storage.getItem('pbl.state'))
    expect(restored.status).toBe('ok')
    if (restored.status === 'ok') {
      expect(restored.config.portfolios[0]!.name).toBe('공유받은 구성')
      expect(restored.config.customPresets).toEqual([myPreset])
    }
  })

  it('does not trust customPresets embedded in a crafted share link', () => {
    const storage = installLocalStorage()
    const saved: AppState = { ...defaultState(), customPresets: [myPreset] }
    storage.setItem('pbl.state', serializeState(saved))

    const crafted = encodeRawShareHash({
      ...serializeConfig({ ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '조작된 공유' } : p)) }),
      customPresets: [{ id: 'evil-1', name: '외부 프리셋', assets: [{ id: 'QQQM', weight: 100 }] }],
    })

    let captured: AppState | null = null
    function Capture() {
      const { state } = useStore()
      captured = state
      return <Summary />
    }

    renderToString(
      <StoreProvider knownAssets={assets} share={{ hash: crafted, seq: 1 }}>
        <Capture />
      </StoreProvider>,
    )
    expect(captured!.portfolios[0]!.name).toBe('조작된 공유')
    expect(captured!.customPresets).toEqual([myPreset])

    const undone = reducer(captured!, { type: 'undoImport' })
    expect(undone.customPresets).toEqual([myPreset])
    expect(undone.portfolios[0]!.name).toBe(saved.portfolios[0]!.name)
  })

  it('keeps recipient customPresets and persists them when a share link arrives while open', () => {
    const storage = installLocalStorage()
    const current: AppState = { ...defaultState(), customPresets: [myPreset] }
    const action = shareAction(link, assets)
    expect(action).not.toBeNull()
    const next = reducer(current, action!)
    expect(next.portfolios[0]!.name).toBe('공유받은 구성')
    expect(next.customPresets).toEqual([myPreset])
    expect(next.notice?.canUndo).toBe(true)
    expect(saveState(next)).toBe(true)

    const restored = parseStored(storage.getItem('pbl.state'))
    expect(restored.status).toBe('ok')
    if (restored.status === 'ok') {
      expect(restored.config.portfolios[0]!.name).toBe('공유받은 구성')
      expect(restored.config.customPresets).toEqual([myPreset])
    }

    const undone = reducer(next, { type: 'undoImport' })
    expect(undone.customPresets).toEqual([myPreset])
    expect(undone.portfolios[0]!.name).toBe(current.portfolios[0]!.name)
  })

  it('returns null for non-config hashes and reports broken links without changing presets', () => {
    expect(shareAction('', assets)).toBeNull()
    expect(shareAction('#section-2', assets)).toBeNull()

    const current: AppState = { ...defaultState(), customPresets: [myPreset] }
    const broken = shareAction('#config=@@@not-base64', assets)
    expect(broken).not.toBeNull()
    const next = reducer(current, broken!)
    expect(next.notice?.kind).toBe('error')
    expect(next.notice?.canUndo).toBe(false)
    expect(next.customPresets).toEqual([myPreset])
    expect(next.portfolios).toEqual(current.portfolios)
  })
})
