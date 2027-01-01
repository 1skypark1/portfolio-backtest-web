// The table of what the two homes say there is to do, for every combination of what they were given (#240). The expected
// files were written from the screens as they were before the judgment moved into one module, so a difference is a change
// of what an owner reads. One line is a halt, an account and a plan; one cell of it is a check code, a failed read and a
// taken halt, in the order the head of the file lists them. A cell is the key of a card listed under the lines.

import { renderToString } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GatewayError, httpGateway, type Account, type Plan, type Position, type Status } from '../api/gateway'
import { HomeView } from '../features/account/HomeScreen'
import { SessionContext, type SessionValue } from '../features/account/session'
import type { Resource } from '../features/account/useResource'
import { PhoneHomeView } from './PhoneHomeView'

const taken = vi.hoisted(() => ({ halt: null as { unread: boolean } | null }))
vi.mock('./useFlight', () => ({ useFlight: () => ({ halt: taken.halt, sending: null }) }))
// A retry that shows after a while shows at once, so that a card says whether it has one.
// Only the card is read, and the table renders each home tens of thousands of times: what stands beside the card is left
// out, which a slow runner needs to finish in time.
vi.mock('../features/account/ValueTrend', () => ({ ValueTrend: () => null }))
vi.mock('../components/Sheet', () => ({ Sheet: () => null }))
vi.mock('../features/account/TargetDialog', () => ({ TargetDialog: () => null }))
vi.mock('../features/account/PushToggle', () => ({ PushToggle: () => null }))
vi.mock('./PhoneHomePlan', async (importOriginal) => ({ ...(await importOriginal<object>()), PlanSheet: () => null }))
vi.mock('./CardList', () => ({ CardList: () => null, CardRow: () => null }))
vi.mock('./BigNumber', () => ({ BigNumber: () => null }))
vi.mock('../features/account/ui', async (importOriginal) => ({ ...(await importOriginal<object>()), Columns: () => null, SlowRetry: () => <i data-slow-retry="">[slow retry]</i> }))

const NOW = new Date('2000-01-03T16:00:00.000Z')
const AS_OF = '2000-01-03T14:30:00.000Z'

const status: Status = {
  mode: 'read-only',
  liveOrders: 0,
  halted: false,
  haltCodes: [],
  haltedAt: null,
  haltedBy: null,
  lastSnapshotAt: AS_OF,
  quoteAgeSec: 1,
  nextCheckAt: '2000-01-04T14:30:00.000Z',
  ledger: { chainOk: true, headSeq: 3, headHashPrefix: 'abc', lastReconcileAt: null, reconcileOk: true },
  targetPending: null,
}
/** FNV-1a: a short name for a card, the same on every machine. */
const name = (text: string): string => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0').slice(0, 6)
}
const halted: Status = { ...status, halted: true, haltCodes: ['OWNER'], haltedAt: AS_OF, haltedBy: 'phone' }

const position: Position = { symbol: 'AAA', qty: 2, priceUsd: '10.00', valueUsd: '20.00', weightPct: 10, targetPct: 10, lowerPct: 5, upperPct: 15, band: 'inside' }
const base: Account = { asOf: AS_OF, stale: false, totalUsd: '1234.00', totalKrw: '1700000.00', fxUsdKrw: '1400.00', cashUsd: '10.00', cashKrw: '14000.00', positions: [position], curve: [], bandRule: true }
const withPosition = (over: Partial<Position>, rest: Partial<Account> = {}): Account => ({ ...base, ...rest, positions: [{ ...position, ...over }] })
const equal = { lowerPct: 10, upperPct: 10 }
const never: Partial<Account> = { asOf: null, totalUsd: '0.00', totalKrw: '0.00', fxUsdKrw: '0.00', cashUsd: '0.00', cashKrw: '0.00' }

/** `bandRule` true, false and absent, each with what changes a card. */
const ready: Record<string, Account> = {
  never: { ...base, ...never, stale: true },
  neverNotStale: { ...base, ...never },
  neverKorean: withPosition({ symbol: '005930' }, { ...never, stale: true }),
  inside: base,
  out: withPosition({ weightPct: 30, band: 'above' }),
  noRule: { ...base, bandRule: false },
  noRuleOut: withPosition({ weightPct: 30, band: 'above' }, { bandRule: false }),
  olderRange: { ...base, bandRule: undefined },
  olderOut: withPosition({ weightPct: 30, band: 'above' }, { bandRule: undefined }),
  olderEqual: withPosition(equal, { bandRule: undefined }),
  zeroWidth: withPosition(equal),
  zeroWidthOut: withPosition({ ...equal, weightPct: 9, band: 'below' }),
  unpriced: withPosition({ priceUsd: '0.00' }),
  korean: withPosition({ symbol: '005930' }),
  untracked: withPosition({ band: 'untracked' }),
  empty: { ...base, positions: [] },
}
const accounts: Record<string, Resource<Account>> = {
  loading: { status: 'loading' },
  failed: { status: 'error', error: new GatewayError(500, 'HTTP_500') },
}
for (const [name, data] of Object.entries(ready)) {
  accounts[name] = { status: 'ready', data }
  if (data.asOf !== null) accounts[`${name}Old`] = { status: 'ready', data: { ...data, stale: true } }
}

const plan: Plan = {
  planId: '1',
  planHashPrefix: '12345678',
  state: 'PROPOSED',
  variant: 'full',
  funded: true,
  reason: 'band',
  createdAt: AS_OF,
  cutoffAt: '2000-01-03T20:50:00.000Z',
  legs: [{ legNo: 1, symbol: 'AAA', side: 'BUY', qty: 3, orderType: 'LIMIT', timeInForce: 'CLS', limitPriceUsd: '10.00', estNotionalUsd: '30.00', match: 'none' }],
  totals: { sellUsd: '0.00', buyUsd: '30.00', feeUsd: '0.00', slippageUsd: '0.00' },
  dollars: { haveUsd: '50.00', needUsd: '30.00', shortUsd: '0.00' },
  after: [],
  alternatives: [],
}
const short: Plan = { ...plan, funded: false, dollars: { haveUsd: '10.00', needUsd: '30.00', shortUsd: '20.00' } }
const plans: Record<string, Resource<Plan | null>> = {
  loading: { status: 'loading' },
  failed: { status: 'error', error: new GatewayError(500, 'HTTP_500') },
  none: { status: 'ready', data: null },
  funded: { status: 'ready', data: plan },
  short: { status: 'ready', data: short },
  executing: { status: 'ready', data: { ...plan, state: 'EXECUTING', legs: [{ ...plan.legs[0]!, match: 'matched' }] } },
  done: { status: 'ready', data: { ...plan, state: 'DONE' } },
}

const codes = { unread: null, ok: 'OK', refused: 'CONFIG_INVALID' } as const
const halts = { no: null, reading: { unread: false }, unreadable: { unread: true } }
const out = (code = 500) => new GatewayError(code, code === 502 ? 'HTTP_502' : 'HTTP_500')
const phoneReads = {
  all: {},
  status: { status: out() },
  statusOut: { status: out(502) },
  plan: { plan: out() },
  account: { account: out() },
  nothing: { status: out(502), account: out(502), plan: out(502) },
}
const wideReads = { read: false, unsure: true }

/** The element with `data-testid="home-status"`: its marks and every word of it. */
function card(html: string): string {
  const at = html.indexOf('data-testid="home-status"')
  const start = html.lastIndexOf('<', at)
  const tag = /^<(\w+)/.exec(html.slice(start))![1]!
  const each = new RegExp(`<${tag}[\\s>]|</${tag}>`, 'g')
  each.lastIndex = start
  let depth = 0
  for (let found = each.exec(html); found; found = each.exec(html)) {
    depth += found[0].startsWith('</') ? -1 : 1
    if (depth === 0) return said(html.slice(start, found.index))
  }
  throw new Error('home-status is not closed')
}
const said = (html: string): string => {
  const marks = [...html.matchAll(/ (class|data-state|data-says|data-tone|aria-label)="([^"]*)"/g)].filter(([, name, value]) => name !== 'class' || /^(acct-state|phome__state|pstate|btn|pbtn)\b/.test(value!)).map(([, name, value]) => `${name}=${value}`)
  const words = html.replaceAll('<!-- -->', '').replace(/<[^>]*>/g, '|').replace(/\|+/g, '|')
  return `[${marks.join('; ')}] ${words}`
}

function wide(s: Status, account: Resource<Account>, current: Resource<Plan | null>, checkCode: string | null, unsure: boolean, halt: { unread: boolean } | null): string {
  const value: SessionValue = { status: s, gateway: httpGateway, reload: async () => {}, refresh: async () => {}, unread: null, reading: false, expire: () => {}, signOut: async () => {} }
  const noop = (): void => {}
  return card(
    renderToString(
      <SessionContext.Provider value={value}>
        <HomeView
          status={s}
          // As `HomeScreen` passes it: a halt that is read is no longer one that was only taken.
          taken={s.halted ? null : halt}
          account={account}
          plan={current}
          checkCode={checkCode}
          unsure={unsure}
          reading={unsure}
          onRetry={noop}
          now={NOW}
          target={{ status: 'loading' }}
          reload={{ account: noop, plan: noop, target: noop }}
          ui={{ confirmHalt: false, cancelFor: null, targetOpen: false, busy: false, problem: '' }}
          onOpenTab={noop}
          on={{ setConfirmHalt: noop, setCancelFor: noop, setTargetOpen: noop, halt: async () => {}, cancelTarget: async () => {}, signOut: async () => {}, proposed: noop }}
        />
      </SessionContext.Provider>,
    ),
  )
}

function phone(s: Status, account: Resource<Account>, current: Resource<Plan | null>, checkCode: string | null, unread: (typeof phoneReads)[keyof typeof phoneReads], halt: { unread: boolean } | null): string {
  taken.halt = halt
  return card(renderToString(<PhoneHomeView status={s} account={account} plan={current} gateway={httpGateway} reload={{ account: () => {}, plan: () => {} }} unread={unread} checkCode={checkCode} onRetry={() => {}} onOpenTarget={() => {}} onOpenMenu={() => {}} />))
}

function table<R>(reads: Record<string, R>, render: (s: Status, a: Resource<Account>, p: Resource<Plan | null>, code: string | null, read: R, halt: { unread: boolean } | null) => string): string {
  const cards = new Map<string, string>()
  const key = (text: string): string => {
    const id = name(text)
    const other = cards.get(id)
    if (other !== undefined && other !== text) throw new Error(`two cards under one key ${id}`)
    cards.set(id, text)
    return id
  }
  const lines: string[] = []
  for (const [haltName, s] of Object.entries({ running: status, halted }))
    for (const [accountName, account] of Object.entries(accounts))
      for (const [planName, current] of Object.entries(plans)) {
        const cells: string[] = []
        for (const code of Object.values(codes))
          for (const read of Object.values(reads)) for (const halt of Object.values(halts)) cells.push(key(render(s, account, current, code, read, halt)))
        lines.push(`${haltName} ${accountName} ${planName}: ${cells.join(' ')}`)
      }
  const head = `cells: checkCode (${Object.keys(codes).join(', ')}) × read (${Object.keys(reads).join(', ')}) × taken halt (${Object.keys(halts).join(', ')})`
  return [head, '', ...lines, '', ...[...cards].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, text]) => `${id} ${text}`), ''].join('\n')
}

/** A GitHub runner with the whole suite beside it renders these some twenty times slower than a Mac does. */
const SLOW_RUNNER = 240_000

describe('what each home says there is to do', () => {
  beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }))
  afterAll(() => void vi.useRealTimers())

  it('on a phone', async () => {
    await expect(table(phoneReads, phone)).toMatchFileSnapshot('./__fixtures__/homeWords.phone.txt')
  }, SLOW_RUNNER)

  it('from 768', async () => {
    taken.halt = null
    await expect(table(wideReads, wide)).toMatchFileSnapshot('./__fixtures__/homeWords.wide.txt')
  }, SLOW_RUNNER)
})
