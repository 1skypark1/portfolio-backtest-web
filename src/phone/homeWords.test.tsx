// The table of what the two homes say there is to do (#240, #227). The phone's file was written from the screens as they
// were before the judgment moved into one module; the wide one differs from those only where it now says that old data is
// old. A difference is a change of what an owner reads. A line is a halt, an account and a plan; a cell of it is one of
// the inputs named at the head of its section, and holds the key of a card listed under the lines.
//
// A whole cross of the inputs is mostly one card again, so each section crosses only what can change one:
//   - a halt that is read comes first: only the account's age and read and the plan change its card, not its positions or
//     the check code. A halt also taken draws the same (homeTaken.test.tsx).
//   - a halt that was taken comes next: on a phone neither the code nor what the account and the plan hold changes the
//     card, only whether one of the two has answered. Where neither has and the status read failed, the card says what
//     failed instead of asking to try again, so a phone also crosses those two while they are loading or failed.
//   - under an open plan, or a plan that is not read, nothing of the weights or the code is said. A refused code and a
//     Korean target are kept among them, so that a plan they hid would show.
//   - with no plan, or one that is over, every account is crossed with every code.
// A phone's card is drawn 1,978 times and the wide one 592 (2027-01-01).

import { renderToString } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GatewayError, httpGateway, type Account, type Plan, type Position, type Status } from '../api/gateway'
import { HomeView } from '../features/account/HomeScreen'
import { SessionContext, type SessionValue } from '../features/account/session'
import type { Resource } from '../features/account/useResource'
import { PhoneHomeView } from './PhoneHomeView'

const taken = vi.hoisted(() => ({ halt: null as { unread: boolean } | null }))
vi.mock('./useFlight', () => ({ useFlight: () => ({ halt: taken.halt, sending: null }) }))
// Only the card is read: what stands beside it is left out, which makes a render several times cheaper.
vi.mock('../features/account/ValueTrend', () => ({ ValueTrend: () => null }))
vi.mock('../components/Sheet', () => ({ Sheet: () => null }))
vi.mock('../features/account/TargetDialog', () => ({ TargetDialog: () => null }))
vi.mock('../features/account/PushToggle', () => ({ PushToggle: () => null }))
vi.mock('./PhoneHomePlan', async (importOriginal) => ({ ...(await importOriginal<object>()), PlanSheet: () => null }))
vi.mock('./CardList', () => ({ CardList: () => null, CardRow: () => null }))
vi.mock('./BigNumber', () => ({ BigNumber: () => null }))
// A retry that shows after a while shows at once, so that a card says whether it has one.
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
const hashOf = (text: string): string => {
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
  // The gateway calls an account old that it never read (docs/CONTRACT.md §8.12), so there is none that is not.
  never: { ...base, ...never, stale: true },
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
const failedReads = {
  all: {},
  status: { status: out() },
  statusOut: { status: out(502) },
  plan: { plan: out() },
  account: { account: out() },
  nothing: { status: out(502), account: out(502), plan: out(502) },
}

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

/** What of the screen is being read again. */
interface Again {
  status?: boolean
  account?: boolean
  plan?: boolean
}
interface WideRead {
  unsure: boolean
  reading: boolean
}
interface PhoneRead {
  unread: { status?: GatewayError; account?: GatewayError; plan?: GatewayError }
  reading?: Again
}
type Halt = { unread: boolean } | null
type Render<R> = (s: Status, a: Resource<Account>, p: Resource<Plan | null>, code: string | null, read: R, halt: Halt) => string

function wide(s: Status, account: Resource<Account>, current: Resource<Plan | null>, checkCode: string | null, { unsure, reading }: WideRead, halt: Halt): string {
  const value: SessionValue = { status: s, gateway: httpGateway, reload: async () => {}, refresh: async () => {}, unread: null, reading: false, expire: () => {}, signOut: async () => {} }
  const noop = (): void => {}
  return card(
    renderToString(
      <SessionContext.Provider value={value}>
        <HomeView
          status={s}
          taken={halt}
          account={account}
          plan={current}
          checkCode={checkCode}
          unsure={unsure}
          reading={reading}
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

function phone(s: Status, account: Resource<Account>, current: Resource<Plan | null>, checkCode: string | null, { unread, reading }: PhoneRead, halt: Halt): string {
  taken.halt = halt
  return card(renderToString(<PhoneHomeView status={s} account={account} plan={current} gateway={httpGateway} reload={{ account: () => {}, plan: () => {} }} unread={unread} reading={reading} checkCode={checkCode} onRetry={() => {}} onOpenTarget={() => {}} onOpenMenu={() => {}} />))
}

interface Section<R> {
  title: string
  statuses: (keyof typeof statuses)[]
  accounts: string[]
  plans: (keyof typeof plans)[]
  codes: (keyof typeof codes)[]
  reads: Record<string, R>
  halts: (keyof typeof halts)[]
}

const statuses = { running: status, halted }
const every = Object.keys(accounts)
/** What can change a card that says nothing of the weights; `korean` would stop a plan if the order of the two changed. */
const few = ['loading', 'failed', 'never', 'inside', 'insideOld', 'korean']
const open: (keyof typeof plans)[] = ['loading', 'failed', 'funded', 'short', 'executing']

function sections<R>(reads: Record<string, R>, some: Record<string, R>, again: Record<string, R>, quiet: Record<string, R>): Section<R>[] {
  return [
    { title: 'no plan, or one that is over', statuses: ['running'], accounts: every, plans: ['none', 'done'], codes: ['unread', 'ok', 'refused'], reads, halts: ['no'] },
    { title: 'an open plan, or one not read', statuses: ['running'], accounts: few, plans: open, codes: ['refused'], reads, halts: ['no'] },
    { title: 'a halt that is read', statuses: ['halted'], accounts: ['loading', 'failed', 'never', 'inside', 'insideOld'], plans: Object.keys(plans), codes: ['ok'], reads, halts: ['no'] },
    { title: 'a halt that was taken', statuses: ['running'], accounts: ['loading', 'failed', 'inside'], plans: ['none', 'funded'], codes: ['ok'], reads: some, halts: ['reading', 'unreadable'] },
    { title: 'being read again', statuses: ['running', 'halted'], accounts: ['loading', 'inside', 'insideOld'], plans: ['loading', 'none', 'funded', 'done'], codes: ['ok'], reads: again, halts: ['no'] },
    { title: 'being read again after a halt was taken', statuses: ['running'], accounts: ['inside'], plans: ['funded'], codes: ['ok'], reads: quiet, halts: ['reading', 'unreadable'] },
  ]
}

function table<R>(all: Section<R>[], render: Render<R>): string {
  const cards = new Map<string, string>()
  const key = (text: string): string => {
    const id = hashOf(text)
    const other = cards.get(id)
    if (other !== undefined && other !== text) throw new Error(`two cards under one key ${id}`)
    cards.set(id, text)
    return id
  }
  const lines: string[] = []
  for (const { title, ...section } of all) {
    lines.push('', `# ${title} — checkCode (${section.codes.join(', ')}) × read (${Object.keys(section.reads).join(', ')}) × taken halt (${section.halts.join(', ')})`)
    for (const s of section.statuses)
      for (const account of section.accounts)
        for (const current of section.plans) {
          const cells: string[] = []
          for (const code of section.codes)
            for (const read of Object.values(section.reads))
              for (const halt of section.halts) cells.push(key(render(statuses[s], accounts[account]!, plans[current]!, codes[code], read, halts[halt])))
          lines.push(`${s} ${account} ${current}: ${cells.join(' ')}`)
        }
  }
  return [...lines.slice(1), '', ...[...cards].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, text]) => `${id} ${text}`), ''].join('\n')
}

const pick = <R,>(from: Record<string, R>, ...names: string[]): Record<string, R> => Object.fromEntries(names.map((n) => [n, from[n]!]))

const phoneFailed: Record<string, PhoneRead> = Object.fromEntries(Object.entries(failedReads).map(([n, unread]) => [n, { unread }]))
const phoneAgain: Record<string, PhoneRead> = Object.fromEntries(
  Object.entries({ status: { status: true }, account: { account: true }, plan: { plan: true }, all: { status: true, account: true, plan: true } }).flatMap(([which, reading]) =>
    (['all', 'status', 'plan', 'account'] as const).map((n) => [`${which} over ${n} failed`, { unread: failedReads[n], reading }]),
  ),
)
const wideReads: Record<string, WideRead> = { read: { unsure: false, reading: false }, unsure: { unsure: true, reading: true } }
/** Not read and not being read: nothing offers to ask again. */
const wideAgain: Record<string, WideRead> = { ...wideReads, 'unsure, nothing read': { unsure: true, reading: false } }

/**
 * A GitHub runner with the whole suite beside it renders these some twenty times slower than a Mac does or worse, and one
 * runner differs from another by more than twice: the file took 8.0, 8.4 and 16.1 seconds (runs 53096433444,
 * 53097514581 and 53098800180).
 */
const SLOW_RUNNER = 60_000

describe('what each home says there is to do', () => {
  beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }))
  afterAll(() => void vi.useRealTimers())

  it('on a phone', async () => {
    const unanswered: Section<PhoneRead> = { title: 'a halt that was taken, with neither the account nor the plan answered', statuses: ['running'], accounts: ['loading', 'failed'], plans: ['loading', 'failed'], codes: ['ok'], reads: phoneFailed, halts: ['reading', 'unreadable'] }
    const reads = table([...sections(phoneFailed, phoneFailed, phoneAgain, pick(phoneAgain, 'status over all failed', 'all over status failed')), unanswered], phone)
    await expect(reads).toMatchFileSnapshot('./__fixtures__/homeWords.phone.txt')
  }, SLOW_RUNNER)

  it('from 768', async () => {
    taken.halt = null
    await expect(table(sections(wideReads, wideReads, wideAgain, wideAgain), wide)).toMatchFileSnapshot('./__fixtures__/homeWords.wide.txt')
  }, SLOW_RUNNER)
})
