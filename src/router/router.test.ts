import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { encodeShareHash } from '../state/config'
import { defaultState } from '../state/defaults'
import { configFrom } from '../state/store'
import { hashForRoute, initialTab, openTab, routeFromHash, startRouter } from './router'
import { ACCOUNT_TAB_IDS, DEFAULT_TAB, PHONE_DEFAULT_TAB, TAB_DEFS, TAB_IDS, defaultTab, isAccountTab, phoneLabelOf, phoneTabOf } from './tabs'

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
    expect(TAB_IDS).toEqual(['home', 'market', 'rebalance', 'lab', 'forecast', 'log'])
    expect(TAB_DEFS.find((t) => t.id === 'market')?.label).toBe('시장')
  })

  it('says in one place which tabs are the account (#26)', () => {
    expect(ACCOUNT_TAB_IDS).toEqual(['home', 'rebalance', 'log'])
    expect(TAB_IDS.filter(isAccountTab)).toEqual(ACCOUNT_TAB_IDS)
    expect(Object.fromEntries(TAB_DEFS.map((t) => [t.id, t.kind]))).toEqual({ home: 'account', market: 'market', rebalance: 'account', lab: 'lab', forecast: 'forecast', log: 'account' })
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

  it('hands over a share link the page opened with, and drops it from the address', () => {
    const addr = fakeAddress(`#/market?config=${body}`)
    const shares: string[] = []
    const tabs: string[] = []
    startRouter({ onTab: (t) => tabs.push(t), onShare: (h) => shares.push(h) })
    expect(shares).toEqual([share])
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

describe('the address as the shell uses it (#26)', () => {
  afterEach(() => vi.unstubAllGlobals())
  const address = (initial: string) => {
    const loc = { hash: initial }
    vi.stubGlobal('window', { location: loc })
    vi.stubGlobal('location', loc)
    return loc
  }

  it('opens on the tab the address names, and on the lab for the bare address or an unknown path', () => {
    address('#/rebalance')
    expect(initialTab()).toBe('rebalance')
    address('')
    expect(initialTab()).toBe(DEFAULT_TAB)
    address('#/nowhere')
    expect(initialTab()).toBe(DEFAULT_TAB)
  })

  it('writes a chosen tab into the address, once', () => {
    const loc = address('')
    openTab('log')
    expect(loc.hash).toBe('#/log')
    let writes = 0
    Object.defineProperty(loc, 'hash', { get: () => '#/log', set: () => (writes += 1) })
    openTab('log')
    expect(writes).toBe(0)
  })
})

describe('the phone (#157)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('has a bar of four tabs, and every screen belongs to one of them (#182)', () => {
    const bar = TAB_IDS.filter((id) => phoneTabOf(id) === id)
    expect(bar).toEqual(['home', 'market', 'lab', 'forecast'])
    expect(bar.map(phoneLabelOf)).toEqual(['홈', '시장', '백테스트', '전망'])
    expect(Object.fromEntries(TAB_IDS.map((id) => [id, phoneTabOf(id)]))).toEqual({ home: 'home', market: 'market', rebalance: 'home', lab: 'lab', forecast: 'forecast', log: 'home' })
  })

  it('starts at home for the bare address, and in the lab from 768', () => {
    expect(defaultTab(true)).toBe(PHONE_DEFAULT_TAB)
    expect(defaultTab(false)).toBe(DEFAULT_TAB)
    vi.stubGlobal('window', { location: { hash: '' } })
    expect(initialTab(PHONE_DEFAULT_TAB)).toBe('home')
    vi.stubGlobal('window', { location: { hash: '#/rebalance' } })
    expect(initialTab(PHONE_DEFAULT_TAB)).toBe('rebalance')
    vi.stubGlobal('window', { location: { hash: share } })
    expect(initialTab(PHONE_DEFAULT_TAB), 'a share link is for the lab').toBe('lab')
  })

  it('opens home for the bare address, and keeps the lab named when a share link is opened on it', () => {
    const listeners: Array<() => void> = []
    const loc = { hash: '', pathname: '/', search: '' }
    vi.stubGlobal('location', loc)
    vi.stubGlobal('history', { replaceState: (_s: unknown, _t: string, url: string) => (loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '') })
    vi.stubGlobal('window', { addEventListener: (_: string, fn: () => void) => listeners.push(fn), removeEventListener: () => {} })
    const tabs: string[] = []
    startRouter({ onTab: (t) => tabs.push(t), onShare: () => {}, defaultTab: () => PHONE_DEFAULT_TAB })
    expect(tabs).toEqual(['home'])
    loc.hash = '#/lab'
    listeners.forEach((f) => f())
    loc.hash = share
    listeners.forEach((f) => f())
    expect(loc.hash).toBe('#/lab')
  })

  it('opens the lab for a share link with no tab path, from whichever screen is showing (#161)', () => {
    const listeners: Array<() => void> = []
    const loc = { hash: '', pathname: '/', search: '' }
    vi.stubGlobal('location', loc)
    vi.stubGlobal('history', { replaceState: (_s: unknown, _t: string, url: string) => (loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '') })
    vi.stubGlobal('window', { addEventListener: (_: string, fn: () => void) => listeners.push(fn), removeEventListener: () => {} })
    const tabs: string[] = []
    startRouter({ onTab: (t) => tabs.push(t), onShare: () => {}, defaultTab: () => PHONE_DEFAULT_TAB })
    for (const from of ['', '#/market', '#/forecast']) {
      loc.hash = from
      listeners.forEach((f) => f())
      loc.hash = share
      listeners.forEach((f) => f())
      expect(tabs.at(-1), `from ${from || 'home'}`).toBe('lab')
      expect(loc.hash, `from ${from || 'home'}`).toBe('#/lab')
    }
    // A link that names a tab stays on the tab it names, on a phone as elsewhere.
    loc.hash = `#/market?config=${body}`
    listeners.forEach((f) => f())
    expect(tabs.at(-1)).toBe('market')
    expect(loc.hash).toBe('#/market')
  })
})
