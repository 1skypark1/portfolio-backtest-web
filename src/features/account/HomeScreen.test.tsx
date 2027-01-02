// Home through the in-memory gateway built from the canonical API examples: the data comes from the adapter, the markup
// from the real screen. Server rendering is enough (as for the market tab): nothing here waits on the browser.

import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { GatewayError, type Account, type Gateway } from '../../api/gateway'
import { createGatewaySession, type Phase } from '../../api/gatewaySession'
import { createMemoryGateway } from '../../api/memoryGateway'
import { markAsked, nextOrdinal } from '../../api/reads'
import { readFlight, waitingChange } from '../../phone/flight'
import { examples, examplesNoPlan, rawExamples } from '../../test-support/gatewayExamples'
import { helpTips } from '../../test-support/helpTipMock'
import { count, placeWordsIn, screenText as text } from '../../test-support/screenText'
import { RESUME_ON_MAC } from './haltMessage'
import { AccountView } from './AccountScreen'
import { KOREAN_TARGET_TEXT, REFUSED_TEXT } from './blocked'
import { HomeView, type HomeViewProps } from './HomeScreen'
import { SessionContext, type SessionValue } from './session'

// With `helpTips.open` every "?" renders opened, so the sentences behind it are read like the rest of the screen (src/test-support/helpTipMock.tsx).
vi.mock('../../components/HelpTip', async (importOriginal) => (await import('../../test-support/helpTipMock')).mockHelpTip(await importOriginal()))

const noop = (): void => {}
/** Before the example plan's cutoff (2000-01-03T20:50Z). */
const BEFORE = new Date('2000-01-03T16:00:00.000Z')
const idle = { confirmHalt: false, cancelFor: null, targetOpen: false, busy: false, problem: '' }
const handlers: HomeViewProps['on'] = {
  setConfirmHalt: noop,
  setCancelFor: noop,
  setTargetOpen: noop,
  halt: async () => {},
  cancelTarget: async () => {},
  signOut: async () => {},
  proposed: noop,
}

/** Reads what Home reads, through the adapter, and renders Home from it. `planError` is a plan that could not be read. */
async function renderHome(
  gw: Gateway,
  ui: HomeViewProps['ui'] = idle,
  { planError = false, helpOpen = false, account: accountState = 'ready', unsure, unread, targetNewer, targetStale, now = BEFORE, checkCode }: { checkCode?: string | null; planError?: boolean; helpOpen?: boolean; account?: 'ready' | 'loading' | 'error'; unsure?: boolean; unread?: boolean; targetNewer?: boolean; targetStale?: boolean; now?: Date } = {},
): Promise<string> {
  const [status, account, plan, target] = await Promise.all([gw.getStatus(), gw.getAccount(), gw.getPlansCurrent(), gw.getTarget()])
  if (targetNewer) markAsked(target, nextOrdinal())
  const reload = { account: noop, plan: noop, target: noop }
  // The target dialog on the page reads through the session.
  const value: SessionValue = { status, gateway: gw, reload: async () => {}, refresh: async () => {}, unread: null, reading: false, expire: noop, signOut: async () => {} }
  helpTips.open = helpOpen
  try {
    return renderToString(
      <SessionContext.Provider value={value}>
        <HomeView
          status={status}
          account={accountState === 'ready' ? { status: 'ready', data: account } : accountState === 'loading' ? { status: 'loading' } : { status: 'error', error: new GatewayError(502, 'HTTP_502') }}
          plan={planError ? { status: 'error', error: new GatewayError(502, 'HTTP_502') } : { status: 'ready', data: plan }}
          unsure={unsure}
          unread={unread}
          waits={waitingChange(readFlight(), status, target)}
          targetStale={targetStale}
          checkCode={checkCode}
          now={now}
          target={{ status: 'ready', data: target }}
          reload={reload}
          ui={ui}
          onOpenTab={noop}
          on={handlers}
        />
      </SessionContext.Provider>,
    )
  } finally {
    helpTips.open = false
  }
}

const banner = (html: string): string => text(html.slice(html.indexOf('data-testid="home-status"'), html.indexOf('data-testid="home-status"') + 600))

describe('Home on the example answers', () => {
  it('shows the account, the bands, the waiting target and an unfunded plan', async () => {
    const html = await renderHome(createMemoryGateway(examples))
    expect(html).toContain('data-testid="home"')
    expect(html).toContain('data-state="short"') // the example plan is PROPOSED but not funded
    expect(html).toContain('data-testid="home-total"')
    expect(html).toContain('data-testid="position-row"')
    expect(html).toContain('data-testid="target-pending"')
    expect(html).toContain('data-testid="halt-button"')
  })

  it('puts the display (value, curve) in the main column and the bands, state and actions in the side column (#40)', async () => {
    const html = await renderHome(createMemoryGateway(examples))
    const main = html.indexOf('acct-col--main')
    const side = html.indexOf('acct-col--side')
    expect(main).toBeGreaterThan(-1)
    expect(side).toBeGreaterThan(main)
    // The state line and the heading come before both columns, so it spans them when they sit side by side.
    const statusAt = html.indexOf('data-testid="home-status"')
    expect(statusAt).toBeGreaterThan(-1)
    expect(statusAt).toBeLessThan(main)
    const inMain = html.slice(main, side)
    const inSide = html.slice(side)
    expect(inMain).toContain('data-testid="home-total"')
    expect(inMain).toContain('평가액 추이')
    expect(inMain).not.toContain('data-testid="position-row"')
    expect(inSide).toContain('data-testid="position-row"')
    expect(inSide).toContain('data-testid="home-ledger"')
    expect(inSide).toContain('data-testid="halt-button"')
  })

  it('keeps the loading line in the main column while the account is read, so the side column is not left next to a blank (#40)', async () => {
    const gw = createMemoryGateway(examples)
    const status = await gw.getStatus()
    const value: SessionValue = { status, gateway: gw, reload: async () => {}, refresh: async () => {}, unread: null, reading: false, expire: noop, signOut: async () => {} }
    const html = renderToString(
      <SessionContext.Provider value={value}>
        <HomeView status={status} account={{ status: 'loading' }} plan={{ status: 'loading' }} now={BEFORE} target={{ status: 'loading' }} reload={{ account: noop, plan: noop, target: noop }} ui={idle} onOpenTab={noop} on={handlers} />
      </SessionContext.Provider>,
    )
    const main = html.indexOf('acct-col--main')
    const side = html.indexOf('acct-col--side')
    expect(html.slice(main, side)).toContain('계좌')
    expect(html.slice(main, side)).toContain('읽는 중')
    expect(html.slice(side)).not.toContain('data-testid="position-row"')
  })

  it('says a plan is executing while its bound orders wait for their fills', async () => {
    const plan = structuredClone(rawExamples.plan)
    plan.plan.state = 'EXECUTING'
    const html = await renderHome(createMemoryGateway({ ...examples, plan }))
    expect(html).toContain('data-state="executing"')
    expect(html).toContain('실행 중')
    // The fact stays; how it ends opens from the "?" (#42).
    expect(html).toContain('모든 다리가 묶였습니다.')
    expect(html).toContain('실행 중 설명')
    expect(html).not.toContain('묶인 주문이 모두 체결되고')
  })

  it('keeps the one-line state descriptions that ask for something on the screen (#42)', async () => {
    const halted = createMemoryGateway(examples)
    await halted.postHalt()
    const haltedHtml = await renderHome(halted)
    expect(haltedHtml).toContain(RESUME_ON_MAC)
    expect(haltedHtml).toContain('“평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다.')
    expect(await renderHome(createMemoryGateway(examples))).toContain('리밸런스 탭에서 환전하는 길을 확인하세요.')
  })

  it('opens the note on a holding outside the target from a "?" beside its label, not as a line under it (#42)', async () => {
    const account = structuredClone(rawExamples.account)
    account.positions[0]!.band = 'untracked'
    const html = await renderHome(createMemoryGateway({ ...examples, account }))
    expect(html).toContain('목표 밖 보유')
    expect(html).toContain('목표 밖 보유 설명')
    expect(html).not.toContain('계획은 이 종목을 사거나 팔지 않습니다')
  })

  describe('with a target that has no allowed range (#207)', () => {
    const weights = async (bandRule: boolean | undefined, over: Partial<Account['positions'][number]>, more: Partial<Account> = {}): Promise<string> => {
      const gw = createMemoryGateway(examplesNoPlan)
      const read = await gw.getAccount()
      gw.getAccount = async () => ({ ...read, ...more, bandRule, positions: [{ ...read.positions[0]!, weightPct: 49.9, targetPct: 50, lowerPct: 50, upperPct: 50, band: 'inside', ...over }] })
      return renderHome(gw)
    }
    /** The card of the weights: its title, its rows and the words of its bars. */
    const card = (html: string): string => html.slice(html.lastIndexOf('<h2', html.indexOf('data-testid="position-row"')), html.indexOf('</ul>', html.indexOf('data-testid="position-row"')))
    const line = (html: string): string => text(html).replace(/\s+/g, ' ')

    it.each([
      ['no limits', {}],
      ['limits written on the asset that the rule does not judge', { lowerPct: 45, upperPct: 55 }],
    ])('says the target and no range with %s', async (_name, over) => {
      const html = await weights(false, over)
      expect(line(card(html))).toContain('비중과 목표')
      expect(line(card(html))).toContain('현재 49.90% · 목표 50.00%')
      expect(card(html)).toContain('aria-label="현재 49.90%, 목표 50.00%"')
      expect(card(html)).toContain('rbar__now')
      expect(card(html)).not.toContain('rbar__zone')
      expect(card(html)).not.toMatch(/범위|밴드|inside/)
      expect(html).toContain('data-state="idle"')
      expect(banner(html)).toContain('할 일 없음')
    })

    it('names the card of a halted home as it is titled', async () => {
      const gw = createMemoryGateway(examples)
      await gw.postHalt()
      const read = await gw.getAccount()
      gw.getAccount = async () => ({ ...read, bandRule: false })
      const html = await renderHome(gw)
      expect(html).toContain('“평가액”, “평가액 추이”, “비중과 목표”의 값은 마지막으로 읽은 값입니다.')
      expect(html).not.toContain('비중과 밴드')
    })

    it('keeps the verdict of a band of no width', async () => {
      const out = await weights(true, { band: 'below' })
      expect(line(card(out))).toContain('비중과 밴드')
      expect(line(card(out))).toContain('아래로 이탈')
      expect(line(card(out))).toContain('현재 49.90% · 범위 폭 0 · 목표 50.00%')
      expect(card(out)).toContain('aria-label="현재 49.90%, 범위 폭 0, 목표 50.00%, 아래로 이탈"')
      expect(out).not.toContain('밴드가 없거나')
      expect(banner(out)).toContain('1종목이 허용 범위 밖입니다.')
      expect(line(card(await weights(true, { weightPct: 50 })))).toContain('범위 안')
    })

    it('does not know from an older gateway whether equal limits are a range', async () => {
      const quiet = await weights(undefined, {})
      expect(card(quiet)).not.toMatch(/범위|밴드|inside/)
      expect(quiet).toContain('data-state="quiet"')
      expect(banner(quiet)).toContain('지금 검토할 계획이 없습니다.')
      const out = line(card(await weights(undefined, { band: 'below' })))
      expect(out).toContain('아래로 이탈')
      expect(out).toContain('현재 49.90% · 목표 50.00%')
      const ranged = await weights(undefined, { lowerPct: 45, upperPct: 55 })
      expect(card(ranged)).toContain('rbar__zone')
      expect(line(card(ranged))).toContain('범위 45.00%–55.00%')
      expect(ranged).toContain('data-state="idle"')
    })
  })

  it.each([
    ['only cash is held', []],
    ['a held target symbol has no price', [{ symbol: 'BBB', qty: 3 }]],
  ])('does not call a weight that was compared with nothing inside its range: %s (#241)', async (_name, others) => {
    const gw = createMemoryGateway(examplesNoPlan)
    const read = await gw.getAccount()
    const nothing = { ...read.positions[0]!, qty: 0, priceUsd: '0.00', valueUsd: '0.00', weightPct: 0, targetPct: 50, lowerPct: 45, upperPct: 55, band: 'inside' }
    gw.getAccount = async () => ({ ...read, bandRule: true, positions: [nothing, ...others.map((other) => ({ ...nothing, ...other }))] })
    const html = await renderHome(gw)
    const row = html.slice(html.indexOf('data-testid="position-row"'), html.indexOf('</li>', html.indexOf('data-testid="position-row"')))
    expect(text(row)).toContain('범위 45.00%–55.00%')
    expect(row).not.toMatch(/범위 안|inside/)
    expect(html).not.toContain('data-state="idle"')
    expect(banner(html)).not.toContain('할 일 없음')
  })

  it('puts the target window\'s how-it-works sentences behind "?" and keeps what it filled in on the screen (#42)', async () => {
    const html = await renderHome(createMemoryGateway(examples))
    expect(html).toContain('목표 변경 설명')
    expect(html).not.toContain('패스키 확인이 한 번 더 필요합니다')
  })

  it('says to place a plan only while its cutoff is ahead and it is not being read again (#169, #170)', async () => {
    const plan = structuredClone(rawExamples.plan)
    plan.plan.funded = true
    const gw = createMemoryGateway({ ...examples, plan })
    expect(await renderHome(gw)).toContain('토스 앱에서 직접 냅니다')
    const passed = await renderHome(gw, idle, { now: new Date('2000-01-03T20:50:00.000Z') })
    expect(passed).toContain('지금 내지 마세요')
    expect(passed).not.toContain('토스 앱에서 직접 냅니다')
    const unsure = await renderHome(gw, idle, { unsure: true })
    expect(unsure).toContain('data-state="unknown"')
    expect(unsure).not.toContain('토스 앱에서 직접 냅니다')
  })

  it('names only the rows not placed yet, and none when there are none (#191)', async () => {
    const home = async (funded: boolean, legs: [string, string][]): Promise<string> => {
      const plan = structuredClone(rawExamples.plan)
      plan.plan.funded = funded
      plan.plan.legs = legs.map(([side, match], i) => ({ ...rawExamples.plan.plan.legs[0]!, legNo: i + 1, side, match }))
      return renderHome(createMemoryGateway({ ...examples, plan }))
    }
    expect(await home(true, [['SELL', 'matched'], ['BUY', 'none']])).toContain('“아직 안 냄”인 줄은')
    const other = await home(true, [['SELL', 'matched'], ['BUY', 'different']])
    expect(other).toContain('수량이 다른 주문이 이미 있으므로 다시 내지 않습니다')
    expect(other).not.toContain('직접 냅니다')
    const none = await home(true, [['SELL', 'matched'], ['BUY', 'matched']])
    expect(none).toContain('묶인 줄은 다시 내지 않습니다')
    expect(none).not.toContain('직접 냅니다')
    expect(await home(false, [['SELL', 'none'], ['BUY', 'none']])).toContain('두 가지 길')
    expect(await home(false, [['SELL', 'matched'], ['BUY', 'none']])).not.toContain('두 가지 길')
  })

  it('says there is nothing to do when the gateway has no plan', async () => {
    const html = await renderHome(createMemoryGateway(examplesNoPlan))
    expect(html).toContain('data-state="idle"')
    expect(html).toContain('할 일 없음')
  })

  it('shows a halt, and no way to halt again, once the gateway is halted', async () => {
    const gw = createMemoryGateway(examples)
    await gw.postHalt()
    const html = await renderHome(gw)
    expect(html).toContain('data-state="halted"')
    expect(html).toContain('data-testid="halted-note"')
    expect(html).toContain('폰이나 Mac에서 정지함')
    expect(html).not.toContain('OWNER_HALT')
    expect(html).not.toContain('data-testid="halt-button"')
  })

  it('drops the waiting target card after the gateway cancelled it', async () => {
    const gw = createMemoryGateway(examples)
    await gw.deletePendingTarget((await gw.getTarget()).pending!)
    expect(await renderHome(gw)).not.toContain('data-testid="target-pending"')
  })

  it('asks to confirm a cancel only for the change it was opened for (#168)', async () => {
    const gw = createMemoryGateway(examples)
    const shown = (await gw.getTarget()).pending!
    expect(await renderHome(gw, { ...idle, cancelFor: shown })).toContain('data-testid="target-cancel-confirm"')
    // Cancelled and proposed again elsewhere with the same contents: another change.
    gw.setTarget({ pending: { ...shown, effectiveAt: '2000-01-07T14:30:00.000Z' } })
    const html = await renderHome(gw, { ...idle, cancelFor: shown })
    expect(html).not.toContain('data-testid="target-cancel-confirm"')
    expect(html).toContain('data-testid="target-cancel"')
  })

  it('says that a change waits but offers no cancel while what waits is not known (#168)', async () => {
    const gw = createMemoryGateway(examples)
    gw.setTarget({ pending: null })
    const html = await renderHome(gw)
    expect(html).toContain('data-testid="target-pending"')
    expect(html).not.toContain('data-testid="target-cancel"')
  })

  it('shows the confirmation, and an action failure as one Korean line', async () => {
    const html = await renderHome(createMemoryGateway(examples), { ...idle, confirmHalt: true, problem: 'Mac이 오류를 돌려주었습니다(INTERNAL).' })
    expect(html).toContain('data-testid="halt-confirm"')
    expect(html).toContain('data-testid="action-error"')
    expect(html).toContain('INTERNAL')
  })
})

describe('the wide home says that the values are old, as the phone does (#240)', () => {
  const old = async (more: Partial<Account>, position: Partial<Account['positions'][number]> = {}, options: Parameters<typeof renderHome>[2] = {}, plan = examplesNoPlan): Promise<string> => {
    const gw = createMemoryGateway(plan)
    const read = await gw.getAccount()
    gw.getAccount = async () => ({ ...read, stale: true, positions: read.positions.map((p) => ({ ...p, ...position })), ...more })
    return renderHome(gw, idle, options)
  }

  it.each([
    ['every weight inside', { band: 'inside' }],
    ['a weight outside its range', { band: 'above', weightPct: 30 }],
  ])('with %s', async (_name, position) => {
    const html = await old({}, position)
    expect(html).toContain('data-state="stale"')
    expect(banner(html)).toContain('데이터가 오래됨')
    expect(banner(html)).toContain('예정된 점검에서 계좌를 읽지 못했습니다. 계속되면 Mac의 인터넷 연결을 확인하세요.')
    expect(banner(html)).not.toContain('지금 낼 계획 없음')
    expect(html).toContain('마지막으로 읽은 값')
  })

  it('with weights not known and a plan of today that is over, but not of an account never read', async () => {
    const over = structuredClone(rawExamples.plan)
    over.plan.state = 'DONE'
    const done = { ...examples, plan: over }
    const html = await old({}, { priceUsd: '0.00' }, {}, done)
    expect(html).toContain('data-state="stale"')
    expect(banner(html)).toContain('데이터가 오래됨')
    const never = await old({ asOf: null }, {}, {}, done)
    expect(banner(never)).toContain('비중을 알 수 없습니다.')
    expect(never).not.toContain('데이터가 오래됨')
  })

  it('but never of an account that was never read', async () => {
    const html = await old({ asOf: null })
    expect(banner(html)).toContain('비중을 알 수 없습니다.')
    expect(html).not.toContain('데이터가 오래됨')
  })

  it('and what comes before old values stays first: weights not known, a plan, a refused target', async () => {
    expect(banner(await old({}, { priceUsd: '0.00' }))).toContain('비중을 알 수 없습니다.')
    expect(banner(await old({}, {}, {}, examples))).toContain('달러 부족')
    expect(banner(await old({}, {}, { checkCode: 'CONFIG_INVALID' }))).toContain(REFUSED_TEXT)
  })
})

describe('Home after the session expired (X5)', () => {
  async function expireDuring(act: (gw: Gateway) => Promise<void>): Promise<{ phase: Phase; html: string }> {
    const memory = createMemoryGateway(examples)
    const seen: { phase: Phase } = { phase: { kind: 'checking' } }
    const session = createGatewaySession(memory, (p) => (seen.phase = p))
    await session.load()
    memory.session = false
    await act(session.gateway).catch((e: unknown) => expect(e).toBeInstanceOf(GatewayError))
    const phase = seen.phase
    const value: SessionValue | null = phase.kind === 'authed' ? { status: phase.status, gateway: session.gateway, reload: session.load, refresh: session.load, unread: null, reading: false, expire: session.expire, signOut: session.signOut } : null
    const html = renderToString(
      <SessionContext.Provider value={value}>
        <AccountView tab="home" onOpenTab={noop} phase={phase} check={noop} value={value} />
      </SessionContext.Provider>,
    )
    return { phase, html }
  }

  it.each([
    ['halting', (gw: Gateway) => gw.postHalt()],
    ['cancelling the waiting target', (gw: Gateway) => gw.deletePendingTarget({ targetHashPrefix: '00000001', effectiveAt: '2000-01-06T14:30:00.000Z' })],
  ])('%s shows the login screen and its notice, not an error code', async (_name, act) => {
    const { phase, html } = await expireDuring(act)
    expect(phase).toEqual({ kind: 'anon', expired: true })
    expect(html).toContain('data-testid="login"')
    expect(html).toContain('data-testid="login-expired"')
    expect(html).toContain('로그인이 끝났습니다')
    expect(html).not.toContain('SESSION_REQUIRED')
    expect(html).not.toContain('data-testid="home"')
  })
})

describe('Home points at what is on the screen by name, never by where it sits (#46)', () => {
  // From 1440 the cards sit in two columns and the error box is no longer under the values it belongs to, so "above" and "below" can be wrong.
  const noWhere = (html: string, name: string) => expect(placeWordsIn(text(html)), name).toEqual([])

  it('says where to retry by the error message\'s own button, and that button is on the screen', async () => {
    const html = await renderHome(createMemoryGateway(examples), idle, { planError: true, helpOpen: true })
    expect(html).toContain('data-state="unknown"')
    expect(html).toContain('읽지 못했다면 오류 메시지의 “다시 시도” 버튼을 누르세요.')
    expect(html).toContain('data-testid="gateway-error"')
    expect(text(html)).toMatch(/다시 시도/)
    noWhere(html, 'unknown')
  })

  it('names the cards whose values are the last read ones when a halt is on, and those cards are on the screen', async () => {
    const halted = createMemoryGateway(examples)
    await halted.postHalt()
    const html = await renderHome(halted, idle, { helpOpen: true })
    expect(html).toContain('data-testid="halted-note"')
    expect(html).toContain('<p class="acct-label">평가액</p>')
    expect(html).toContain('>평가액 추이</h2>')
    expect(html).toContain('>비중과 밴드</h2>')
    noWhere(html, 'halted')
  })

  it('has no word of place in any other state either, the sentences behind every "?" included', async () => {
    const executing = structuredClone(rawExamples.plan)
    executing.plan.state = 'EXECUTING'
    const unfunded = structuredClone(rawExamples.plan)
    const funded = structuredClone(rawExamples.plan)
    funded.plan.funded = true
    for (const [name, plan] of [['executing', executing], ['short', unfunded], ['plan', funded]] as const) {
      noWhere(await renderHome(createMemoryGateway({ ...examples, plan }), idle, { helpOpen: true }), name)
    }
    noWhere(await renderHome(createMemoryGateway(examplesNoPlan), idle, { helpOpen: true }), 'idle')
  })
})

describe('A halt says each thing once, and points only at cards that are on the screen (#47)', () => {
  const note = (html: string) => html.slice(html.indexOf('data-testid="halted-note"'), html.indexOf('</div>', html.indexOf('data-testid="halted-note"')))
  const halted = async () => {
    const gw = createMemoryGateway(examples)
    await gw.postHalt()
    return gw
  }

  for (const account of ['ready', 'loading', 'error'] as const) {
    describe(`account ${account}`, () => {
      it('says that only the Mac resumes once on the screen, the sentences behind every "?" included', async () => {
        const html = await renderHome(await halted(), idle, { account, helpOpen: true })
        expect(count(text(html), RESUME_ON_MAC)).toBe(1)
      })

      it('keeps the note on the screen, not behind a "?", and names no place', async () => {
        const html = await renderHome(await halted(), idle, { account })
        expect(html).toContain('data-testid="halted-note"')
        expect(html).toContain('폰이나 Mac에서 정지함')
        expect(placeWordsIn(text(html))).toEqual([])
      })

      it('names only cards that are drawn: every quoted name in the note is a title on the screen', async () => {
        const html = await renderHome(await halted(), idle, { account })
        const named = [...text(note(html)).matchAll(/“([^”]+)”/g)].map((m) => m[1]!)
        for (const name of named) expect(html, name).toMatch(new RegExp(`(<p class="acct-label">|<h2[^>]*>)${name}</`))
        // Only a read account draws the three cards the note is about.
        expect(named).toEqual(account === 'ready' ? ['평가액', '평가액 추이', '비중과 밴드'] : [])
      })
    })
  }

  it('writes who halted and each code the same way as before they were shared with the forecast (#139)', async () => {
    const html = (await renderHome(await halted())).replace(/<!-- -->/g, '')
    expect(note(html)).toContain('<p>정지한 쪽: 폰 · ')
    expect(note(html)).toContain('<ul class="acct-codes"><li>폰이나 Mac에서 정지함</li></ul>')
  })

  it('keeps the note\'s sentence about the last read values as it was when the account is read (#46)', async () => {
    const html = await renderHome(await halted())
    expect(text(note(html))).toContain('“평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다.')
  })
})

describe('The waiting change is drawn from the newer of the two answers (#189)', () => {
  const LAST_READ = '마지막으로 읽은 값입니다. 지금도 대기 중인지는 알 수 없습니다.'
  /** A status and a target that disagree, as after a cancel or a proposal whose status read failed. */
  async function disagreeing({ status, target }: { status: boolean; target: boolean }): Promise<Gateway> {
    const gw = createMemoryGateway(examples)
    const [s, t] = await Promise.all([gw.getStatus(), gw.getTarget()])
    gw.getStatus = async () => ({ ...s, targetPending: status ? { effectiveAt: '2000-01-06T14:30:00.000Z' } : null })
    gw.getTarget = async () => ({ ...t, pending: target ? { ...t.pending!, effectiveAt: '2000-01-09T14:30:00.000Z' } : null })
    return gw
  }

  it('drops the card when the target, read later, has nothing waiting', async () => {
    const html = await renderHome(await disagreeing({ status: true, target: false }), idle, { unread: true, targetNewer: true })
    expect(html).not.toContain('data-testid="target-pending"')
  })

  it('draws the change of a target read later, though the status knows of none', async () => {
    const html = await renderHome(await disagreeing({ status: false, target: true }), idle, { unread: true, targetNewer: true })
    expect(text(html)).toContain('2000-01-09 23:30')
    expect(text(html)).not.toContain(LAST_READ)
  })

  it('does not call a change read later the last read one', async () => {
    const html = await renderHome(await disagreeing({ status: true, target: true }), idle, { unread: true, targetNewer: true })
    expect(text(html)).toContain('2000-01-09 23:30')
    expect(text(html)).not.toContain(LAST_READ)
  })

  it('calls a change of a target being read again, or older than the failed read, the last read one', async () => {
    const html = await renderHome(await disagreeing({ status: true, target: true }), idle, { unread: true, targetNewer: true, targetStale: true })
    expect(text(html)).toContain('2000-01-09 23:30')
    expect(text(html)).toContain(LAST_READ)
  })

  it('says it is the last read one when neither answer is newer than the failed read', async () => {
    const html = await renderHome(createMemoryGateway(examples), idle, { unread: true })
    expect(text(html)).toContain(LAST_READ)
  })

  it('takes the status for what waits while the target is the older answer', async () => {
    const html = await renderHome(await disagreeing({ status: false, target: true }))
    expect(html).not.toContain('data-testid="target-pending"')
  })
})

describe('Home with values the gateway does not know (§8.12)', () => {
  const lost = async (): Promise<Gateway> => {
    const gw = createMemoryGateway(examples)
    const account = await gw.getAccount()
    const first = account.positions[0]!
    return {
      ...gw,
      getAccount: async () => ({ ...account, totalUsd: '0.00', totalKrw: '0.00', positions: [{ ...first, qty: 3, priceUsd: '0.00', valueUsd: '0.00', weightPct: 0, band: 'below' }] }),
    }
  }

  it('says unknown, never $0.00, and no weight or 이탈 computed from it', async () => {
    const shown = text(await renderHome(await lost()))
    expect(shown).toContain('알 수 없음')
    expect(shown).toContain('시세나 환율을 몰라')
    for (const gone of ['$0.00', '₩0', '이탈']) expect(shown).not.toContain(gone)
    expect(shown).not.toContain('현재 0.00%')
  })
})


// #190: no plan is made for a target with a Korean listing, or for refused settings (§8.4 T1, §8.5 P2).
describe('a plan that is not made (#190)', () => {
  const noPlan = (): Gateway => createMemoryGateway(examplesNoPlan)

  it('says the settings or the target were refused', async () => {
    const html = await renderHome(noPlan(), idle, { checkCode: 'CONFIG_INVALID' })
    expect(html).toContain('data-state="blocked"')
    expect(banner(html)).toContain(REFUSED_TEXT)
    expect(banner(html)).not.toMatch(/할 일 없음|CONFIG_INVALID/)
  })

  it('names a Korean listing the account shows in the target', async () => {
    const gw = noPlan()
    const read = gw.getAccount.bind(gw)
    gw.getAccount = async () => {
      const a = await read()
      return { ...a, positions: a.positions.map((p, i) => (i === 0 ? { ...p, symbol: '005930' } : p)) }
    }
    const html = await renderHome(gw, idle, { checkCode: 'CONFIG_INVALID' })
    expect(banner(html)).toContain(KOREAN_TARGET_TEXT)
  })

  it('is not green before the last check was read', async () => {
    const html = await renderHome(noPlan(), idle, { checkCode: null })
    expect(banner(html)).toContain('지금 낼 계획 없음')
    expect(banner(html)).not.toContain('할 일 없음')
  })
})

// #184: green only when every weight is known and inside, on the wide home as on the phone.
describe('the wide home is green only for weights that are known and inside (#184)', () => {
  const withAccount = (change: (a: Account) => Account): Gateway => {
    const gw = createMemoryGateway(examplesNoPlan)
    const read = gw.getAccount.bind(gw)
    gw.getAccount = async () => change(await read())
    return gw
  }
  const bands = (band: string) => (a: Account): Account => ({ ...a, stale: false, positions: a.positions.map((p) => ({ ...p, band })) })

  it('is green with every weight inside', async () => {
    const html = await renderHome(withAccount(bands('inside')))
    expect(html).toContain('data-state="idle"')
    expect(banner(html)).toContain('할 일 없음')
  })

  it.each([
    ['holdings outside their range', bands('above'), '종목이 허용 범위 밖입니다.'],
    ['an unknown weight', (a: Account): Account => ({ ...bands('inside')(a), positions: a.positions.map((p) => ({ ...p, band: 'inside', priceUsd: '0.00', valueUsd: '0.00' })) }), '비중을 알 수 없습니다.'],
  ])('is neutral with %s', async (_name, change, said) => {
    const html = await renderHome(withAccount(change))
    expect(html).toContain('data-state="quiet"')
    expect(banner(html)).toContain('지금 낼 계획 없음')
    expect(banner(html)).toContain(said)
    expect(banner(html)).not.toContain('할 일 없음')
  })

  it.each([
    ['loading', '계좌를 읽는 중이라 비중은 아직 알 수 없습니다.'],
    ['error', '비중을 알 수 없습니다.'],
  ] as const)('is neutral while the account is %s', async (account, said) => {
    const html = await renderHome(createMemoryGateway(examplesNoPlan), idle, { account })
    expect(banner(html)).toContain(said)
    expect(banner(html)).not.toContain('할 일 없음')
  })
})
