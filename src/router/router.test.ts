import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeShareHash } from '../state/config'
import { defaultState } from '../state/defaults'
import { configFrom } from '../state/store'
import { hashForRoute, routeFromHash, startRouter } from './router'
import { TAB_DEFS, TAB_IDS } from './tabs'

const share = encodeShareHash(configFrom(defaultState())) // '#config=...'
const body = share.slice('#config='.length)

describe('routeFromHash', () => {
  it('reads a tab path alone', () => {
    expect(routeFromHash('#/rebalance')).toEqual({ tab: 'rebalance', share: null, empty: false })
    expect(routeFromHash('#/market/')).toEqual({ tab: 'market', share: null, empty: false })
  })

  it('reads a share link alone, with no tab', () => {
    expect(routeFromHash(share)).toEqual({ tab: null, share: share, empty: false })
  })

  it('reads a tab path and a share link together', () => {
    const r = routeFromHash(`#/rebalance?config=${body}`)
    expect(r.tab).toBe('rebalance')
    expect(r.share).toBe(share)
  })

  it('treats the bare address as empty and an unknown path as nothing', () => {
    expect(routeFromHash('')).toEqual({ tab: null, share: null, empty: true })
    expect(routeFromHash('#')).toEqual({ tab: null, share: null, empty: true })
    expect(routeFromHash('#/nowhere')).toEqual({ tab: null, share: null, empty: false })
  })

  it('writes a tab back as its address, and no tab as the bare address', () => {
    expect(hashForRoute('home')).toBe('#/home')
    expect(hashForRoute(null)).toBe('')
  })
})

describe('the tab list', () => {
  it('is one list in the order of the navigation', () => {
    expect(TAB_IDS).toEqual(['home', 'market', 'rebalance', 'lab', 'log'])
    expect(TAB_DEFS.find((t) => t.id === 'market')?.label).toBe('시장')
  })

  it('covers every link the service worker opens', () => {
    const text = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')
    const links = [...text.matchAll(/'\/#(\/[a-z]+)'/g)].map((m) => `#${m[1]}`)
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) expect(routeFromHash(link).tab, link).not.toBeNull()
  })
})

describe('startRouter', () => {
  function fakeAddress(initial: string) {
    const listeners: Array<() => void> = []
    const loc = { hash: initial, pathname: '/', search: '' }
    vi.stubGlobal('location', loc)
    vi.stubGlobal('history', { replaceState: (_s: unknown, _t: string, url: string) => (loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '') })
    vi.stubGlobal('window', { addEventListener: (_: string, fn: () => void) => listeners.push(fn), removeEventListener: () => {} })
    return { loc, change: (hash: string) => { loc.hash = hash; listeners.forEach((f) => f()) } }
  }
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the tab a notification opened after a share link is opened on top of it', () => {
    const addr = fakeAddress('#/rebalance')
    const tabs: string[] = []
    const shares: string[] = []
    startRouter({ onTab: (t) => tabs.push(t), onShare: (h) => shares.push(h) })
    addr.change(`#/rebalance?config=${body}`)
    expect(shares).toEqual([share])
    expect(addr.loc.hash).toBe('#/rebalance')
    expect(tabs.at(-1)).toBe('rebalance')
  })

  it('does not apply twice a share link the page opened with (the store took it), but drops it from the address', () => {
    const addr = fakeAddress(`#/market?config=${body}`)
    const shares: string[] = []
    const tabs: string[] = []
    startRouter({ onTab: (t) => tabs.push(t), onShare: (h) => shares.push(h) })
    expect(shares).toEqual([])
    expect(addr.loc.hash).toBe('#/market')
    expect(tabs).toEqual(['market'])
  })

  it('opens the lab for the bare address, and leaves the tab alone for a share link without one', () => {
    const addr = fakeAddress('#/home')
    const tabs: string[] = []
    const shares: string[] = []
    startRouter({ onTab: (t) => tabs.push(t), onShare: (h) => shares.push(h) })
    addr.change('')
    expect(tabs.at(-1)).toBe('lab')
    addr.change(share)
    expect(tabs).toEqual(['home', 'lab'])
    expect(shares).toEqual([share])
    expect(addr.loc.hash).toBe('')
  })

  it('keeps the current tab in the address when a share link with no tab is opened on it', () => {
    const addr = fakeAddress('#/home')
    startRouter({ onTab: () => {}, onShare: () => {} })
    addr.change(share)
    expect(addr.loc.hash).toBe('#/home')
  })
})
