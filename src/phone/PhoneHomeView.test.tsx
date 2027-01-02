// The phone's home in each of its states, rendered from answers given by hand (the gateway's examples shapes).

import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError, httpGateway, type Account, type Plan, type Position, type Status } from '../api/gateway'
import type { Resource } from '../features/account/useResource'
import { KOREAN_TARGET_TEXT, REFUSED_TEXT } from '../features/account/blocked'
import { helpTips } from '../test-support/helpTipMock'
import { UNFUNDED_TEXT } from '../features/account/placing'
import { PhoneHomeView } from './PhoneHomeView'

const status: Status = {
  mode: 'read-only',
  liveOrders: 0,
  halted: false,
  haltCodes: [],
  haltedAt: null,
  haltedBy: null,
  lastSnapshotAt: '2000-01-03T14:30:00.000Z',
  quoteAgeSec: 1,
  nextCheckAt: '2000-01-04T14:30:00.000Z',
  ledger: { chainOk: true, headSeq: 3, headHashPrefix: 'abc', lastReconcileAt: null, reconcileOk: true },
  targetPending: null,
}
const account: Account = {
  asOf: '2000-01-03T14:30:00.000Z',
  stale: false,
  totalUsd: '1234.00',
  totalKrw: '1700000.00',
  fxUsdKrw: '1400.00',
  cashUsd: '10.00',
  cashKrw: '14000.00',
  positions: [{ symbol: 'AAA', qty: 2, priceUsd: '10.00', valueUsd: '20.00', weightPct: 10, targetPct: 10, lowerPct: 5, upperPct: 15, band: 'inside' }],
  curve: [{ date: '2000-01-03', totalUsd: '1234.00' }],
}
const plan: Plan = {
  planId: '1',
  planHashPrefix: '12345678',
  state: 'PROPOSED',
  variant: 'full',
  funded: true,
  reason: 'band',
  createdAt: '2000-01-03T14:30:00.000Z',
  cutoffAt: '2000-01-03T20:50:00.000Z',
  legs: [{ legNo: 1, symbol: 'AAA', side: 'BUY', qty: 3, orderType: 'LIMIT', timeInForce: 'CLS', limitPriceUsd: '10.00', estNotionalUsd: '30.00', match: 'none' }],
  totals: { sellUsd: '0.00', buyUsd: '30.00', feeUsd: '0.00', slippageUsd: '0.00' },
  dollars: { haveUsd: '50.00', needUsd: '30.00', shortUsd: '0.00' },
  after: [],
  alternatives: [],
}

const ready = <T,>(data: T): Resource<T> => ({ status: 'ready', data })
const failed: Resource<never> = { status: 'error', error: new GatewayError(500, 'HTTP_500') }

function home(over: { status?: Partial<Status>; account?: Resource<Account>; plan?: Resource<Plan | null>; unread?: { status?: GatewayError; account?: GatewayError; plan?: GatewayError }; checkCode?: string | null } = {}): string {
  return renderToString(
    <PhoneHomeView
      status={{ ...status, ...over.status }}
      account={over.account ?? ready(account)}
      plan={over.plan ?? ready(null)}
      gateway={httpGateway}
      reload={{ account: () => {}, plan: () => {} }}
      unread={over.unread}
      checkCode={over.checkCode}
      onRetry={() => {}}
      onOpenTarget={() => {}}
      onOpenMenu={() => {}}
    />,
  ).replaceAll('<!-- -->', '')
}
// With `helpTips.open` every "?" renders opened (src/test-support/helpTipMock.tsx).
vi.mock('../components/HelpTip', async (importOriginal) => (await import('../test-support/helpTipMock')).mockHelpTip(await importOriginal()))

/** What is read, with the tags that keep a date or a bracket on one line taken out. */
const words = (html: string): string => html.replace(/<[^>]+>/g, '')
/** The state card only: the sheets, closed, are in the page too and are not what is on the screen. */
const card = (html: string): string => {
  const start = html.indexOf('data-testid="home-status"')
  const end = start >= 0 ? html.indexOf('</section>', start) : -1
  if (start < 0 || end < 0) throw new Error('home-status section not found in rendered HTML')
  return html.slice(start, end)
}

const leg = (side: string, match: string, legNo: number) => ({ ...plan.legs[0]!, legNo, side, match })
const sheet = (html: string): string => html.slice(html.indexOf('data-testid="plan-sheet"'), html.indexOf('</dialog>', html.indexOf('data-testid="plan-sheet"')))

describe('the phone home', () => {
  // Before the example plan's cutoff; what a passed one says is e2e/phone-cutoff.spec.ts's.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2000-01-03T16:00:00.000Z') }))
  afterEach(() => void vi.useRealTimers())

  it('is quiet on a day with nothing to do', () => {
    const html = home()
    expect(card(html)).toContain('할 일 없음')
    expect(card(html)).toContain('비중이 모두 범위 안입니다')
    // The first screen says whole dollars and won; the sheet keeps what the gateway gave.
    expect(html).toContain('>$1,234<')
    expect(html).toContain('$1,234.00')
    expect(html).not.toContain('phone-warning')
  })

  it('puts the orders on the card, with the deadline and that the app places none', () => {
    const page = home({ plan: ready(plan) })
    const html = card(page)
    for (const text of ['주문 1건', '매수', 'AAA', '지정가 </span>$10.00', '3주', '이 앱은 주문을 내지 않습니다. ', '오늘 05:50까지']) expect(html.replaceAll('<span>', '')).toContain(text)
    // The order type and the exact deadline in Korea are the sheet's.
    expect(html).not.toContain('CLS')
    for (const text of ['주문 방식: 종가 지정가(CLS)', '01/04 05:50', '(한국 시간)']) expect(page).toContain(text)
    expect(html).not.toContain('지금 내지 않음')
    expect(html, 'nothing is ticked off by the screen').not.toContain('묶임')
  })

  it('shows what the gateway matched', () => {
    const matched = { ...plan, legs: [{ ...plan.legs[0]!, match: 'different' }] }
    expect(card(home({ plan: ready(matched) }))).toContain('토스 앱 주문과 수량이 다름')
  })

  it('says to place only the rows that have no order yet (#191)', () => {
    const some = home({ plan: ready({ ...plan, legs: [leg('SELL', 'matched', 1), leg('SELL', 'matched', 2), leg('BUY', 'none', 3)] }) })
    expect(card(some)).toContain('남은 주문 1건')
    for (const said of ['“아직 안 냄”인 줄은 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.', '묶인 줄은 다시 내지 않습니다.', '내기 전에 토스 앱의 주문 목록에']) expect(card(some)).toContain(said)
    // The rows it names are marked with the same words.
    expect(card(some)).toContain('data-match="none">아직 안 냄')
    expect(some).not.toContain('이 계획의 종목, 방향, 수량, 지정가를 그대로')
    const none = home({ plan: ready({ ...plan, legs: [leg('SELL', 'matched', 1), leg('BUY', 'later-word', 2)] }) })
    expect(none).not.toContain('직접 냅니다')
    expect(none).not.toContain('05:50까지')
    expect(words(card(none))).toContain('묶인 줄은 다시 내지 않습니다.이미 낸 것으로 보이는 줄은 다시 내지 않습니다.')
    expect(none).not.toContain('주문 목록에 같은 종목')
  })

  it('does not place a row with an order of another quantity again, on the card or in the sheet (#193)', () => {
    const said = '수량이 다른 주문이 이미 있으므로 다시 내지 않습니다. 모자란 몫은 다음 점검의 새 계획이 다룹니다.'
    const all = home({ plan: ready({ ...plan, legs: [leg('SELL', 'matched', 1), leg('BUY', 'different', 2)] }) })
    expect(card(all)).toContain(said)
    for (const gone of ['직접 냅니다', '05:50까지', 'data-testid="manual-guide"', '남은 주문']) expect(all).not.toContain(gone)
    const some = home({ plan: ready({ ...plan, legs: [leg('SELL', 'different', 1), leg('BUY', 'none', 2)] }) })
    expect(card(some)).toContain('남은 주문 1건')
    expect(some.slice(some.indexOf('data-testid="manual-guide"'))).toContain(said)
  })

  it('has no skip button on a plan kept after a failed read (#191)', () => {
    expect(home({ plan: ready(plan) })).toContain('data-testid="skip-button"')
    expect(home({ plan: ready(plan), unread: { plan: new GatewayError(500, 'x') } })).not.toContain('건너뛰기')
    expect(home({ plan: ready(plan), unread: { status: new GatewayError(500, 'x') } })).toContain('data-testid="skip-button"')
  })

  it('leaves the sells-first way out once every sell has an order, and keeps the exchange (#191)', () => {
    const short = { ...plan, funded: false, alternatives: [{ variant: 'sellsOnly', planId: '2', funded: true }] }
    const some = home({ plan: ready({ ...short, legs: [leg('SELL', 'matched', 1), leg('SELL', 'none', 2), leg('BUY', 'none', 3)] }) })
    expect(card(some)).toContain('매도만 먼저')
    expect(card(some)).toContain('“아직 안 냄”인 매도 줄은')
    const none = home({ plan: ready({ ...short, legs: [leg('SELL', 'matched', 1), leg('BUY', 'none', 2)] }) })
    for (const gone of ['매도만 먼저', '“매도만” 계획', '직접 냅니다']) expect(none).not.toContain(gone)
    expect(card(none)).toContain('환전하기')
  })

  it('marks every buy when short, and names the sells-first way only when there is such a plan', () => {
    const short = { ...plan, funded: false, dollars: { haveUsd: '5.00', needUsd: '30.00', shortUsd: '25.00' } }
    const alone = card(home({ plan: ready(short) }))
    for (const text of ['달러 $25.00 부족', '달러 부족 · 지금 내지 않음', '환전하기', '주문 계획 보기']) expect(alone).toContain(text)
    expect(alone).not.toContain('매도만')
    const legs = [{ ...short.legs[0]!, side: 'SELL' }, { ...short.legs[0]!, legNo: 2 }]
    const both = card(home({ plan: ready({ ...short, legs, alternatives: [{ variant: 'sellsOnly', planId: '2', funded: true }] }) }))
    for (const text of ['환전하기', '매도만 먼저', '충당됨']) expect(both).toContain(text)
  })

  it('says a halt, who and when, and when the values were read', () => {
    const html = home({ status: { halted: true, haltedBy: 'owner-phone', haltedAt: '2000-01-03T15:00:00.000Z', haltCodes: ['OWNER_HALT'] } })
    for (const text of ['data-state="halted"', '주문 정지됨', '정지한 쪽: 폰', '폰이나 Mac에서 정지함', 'Mac에서만']) expect(html).toContain(text)
    expect(words(html)).toContain('마지막으로 읽은 값 · 01/03 23:30')
  })

  it('says old values and when they were read', () => {
    const html = home({ account: ready({ ...account, stale: true }) })
    expect(card(html)).toContain('데이터가 오래됨')
    expect(card(html)).toContain('예정된 점검에서 계좌를 읽지 못했습니다')
    expect(words(html)).toContain('마지막으로 읽은 값 · 01/03 23:30')
    expect(card(home({ account: ready({ ...account, stale: true }), plan: ready(plan) }))).toContain('오래된 데이터입니다')
  })

  describe('with a target that has no allowed range (#207)', () => {
    const one = account.positions[0]!
    const weights = (bandRule: boolean | undefined, over: Partial<Position>, more: Partial<Account> = {}): string =>
      home({ account: ready({ ...account, ...more, bandRule, positions: [{ ...one, weightPct: 49.9, targetPct: 50, lowerPct: 50, upperPct: 50, ...over }] }) })
    const row = (html: string): string => words(html.slice(html.indexOf('data-testid="position-row"'), html.indexOf('</li>', html.indexOf('data-testid="position-row"'))).replace(/^[^>]*>/, ''))

    it.each([
      ['no limits', {}],
      ['limits written on the asset that the rule does not judge', { lowerPct: 45, upperPct: 55 }],
    ])('says the target and no range with %s', (_name, over) => {
      const html = weights(false, over)
      expect(row(html)).toContain('목표 50%')
      expect(row(html)).toContain('49.9%')
      expect(html).not.toContain('rbar')
      expect(words(html)).toContain('현재 · 목표')
      // Nothing is unknown, so the day is as quiet as before; only the reason is another.
      expect(html).toContain('data-state="idle"')
      expect(words(card(html))).toContain('지금 검토할 계획이 없습니다.')
      expect(html).not.toMatch(/허용|범위/)
    })

    it('says so of values that are old or not known too', () => {
      expect(words(weights(false, {}, { stale: true }))).toContain('마지막으로 읽은 비중 · 목표')
      const lost = weights(false, { priceUsd: '0.00', valueUsd: '0.00', weightPct: 0 })
      expect(card(lost)).toContain('비중을 알 수 없음')
      expect(lost).not.toMatch(/허용|범위/)
    })

    it('keeps the verdict of a band of no width', () => {
      const out = weights(true, { band: 'below' })
      for (const said of ['범위 폭 0', '아래로 이탈']) expect(row(out)).toContain(said)
      expect(out).not.toContain('밴드가 없거나')
      expect(card(out)).toContain('1종목이 허용 범위 밖입니다.')
      expect(card(weights(true, { weightPct: 50 }))).toContain('비중이 모두 범위 안입니다.')
    })

    it('does not know from an older gateway whether equal limits are a range', () => {
      const quiet = weights(undefined, {})
      expect(row(quiet)).toContain('목표 50%')
      expect(quiet).toContain('data-state="quiet"')
      expect(quiet).not.toMatch(/허용|범위/)
      const out = weights(undefined, { band: 'below' })
      for (const said of ['목표 50%', '아래로 이탈']) expect(row(out)).toContain(said)
      const ranged = weights(undefined, { lowerPct: 45, upperPct: 55 })
      expect(row(ranged)).toContain('허용 45–55%')
      expect(ranged).toContain('rbar--phone')
      expect(card(ranged)).toContain('비중이 모두 범위 안입니다.')
    })
  })

  it.each([
    ['only cash is held', []],
    ['a held target symbol has no price', [{ symbol: 'BBB', qty: 3 }]],
  ])('does not call a weight that was compared with nothing inside its range: %s (#241)', (_name, others) => {
    const nothing = { ...account.positions[0]!, qty: 0, priceUsd: '0.00', valueUsd: '0.00', weightPct: 0, targetPct: 50, lowerPct: 45, upperPct: 55, band: 'inside' }
    const html = home({ account: ready({ ...account, bandRule: true, positions: [nothing, ...others.map((other) => ({ ...nothing, ...other }))] }) })
    expect(words(html)).toContain('허용 45–55%')
    expect(html).not.toMatch(/, 범위 안"|data-band="inside"/)
    expect(words(card(html))).not.toMatch(/범위 안입니다|할 일 없음/)
    expect(html).not.toContain('data-state="idle"')
  })

  it('never says nothing to do while the plan is read or could not be', () => {
    const reading = home({ account: { status: 'loading' }, plan: { status: 'loading' } })
    expect(reading).toContain('계좌를 읽는 중입니다.')
    expect(card(reading)).toContain('확인하는 중')
    const broken = home({ account: failed, plan: failed })
    expect(card(broken)).toContain('계획을 읽지 못함')
    expect(broken).toContain('다시 시도')
    expect(reading + broken).not.toContain('할 일 없음')
  })

  it('folds a plan away during a halt and says nothing to place (#184)', () => {
    const html = card(home({ status: { halted: true, haltedBy: 'owner-phone', haltedAt: '2000-01-03T15:00:00.000Z', haltCodes: [] }, plan: ready(plan) }))
    expect(html).toContain('정지 전 계획 보기')
    for (const gone of ['data-testid="leg-row"', 'data-testid="plan-open"', '냅니다', '낼 수']) expect(html).not.toContain(gone)
  })

  it('never writes an unknown value as 0, and keeps a real 0', () => {
    const lost: Account = { ...account, totalUsd: '0.00', totalKrw: '0.00', positions: [{ ...account.positions[0]!, priceUsd: '0.00', valueUsd: '0.00', weightPct: 0, band: 'below' }] }
    const html = home({ account: ready(lost) })
    for (const said of ['알 수 없음', 'AAA의 시세나 환율을 몰라', '비중을 알 수 없음']) expect(html).toContain(said)
    for (const gone of ['$0', '₩0', '0.0%', '아래로 이탈', '범위 안입니다']) expect(words(html)).not.toContain(gone)
    const never = home({ account: ready({ ...account, asOf: null, stale: true, totalUsd: '0.00', totalKrw: '0.00', fxUsdKrw: '0.00', cashUsd: '0.00', cashKrw: '0.00', positions: [], curve: [] }) })
    expect(words(never)).toContain('아직 계좌를 읽지 못했습니다.')
    for (const gone of ['$0', '₩0', '보유 종목이 없습니다']) expect(words(never)).not.toContain(gone)
    const empty = home({ account: ready({ ...account, totalUsd: '0.00', totalKrw: '0.00', cashUsd: '0.00', cashKrw: '0.00', positions: [], curve: [] }) })
    expect(words(empty)).toContain('$0')
    expect(words(empty)).toContain('보유 종목이 없습니다')
  })

  it('says that the service on the Mac does not answer when the status read itself is out', () => {
    const html = home({ plan: ready(plan), unread: { status: new GatewayError(0, 'network'), account: new GatewayError(502, 'HTTP_502'), plan: new GatewayError(502, 'HTTP_502') } })
    expect(card(html)).toContain('Mac에 연결하지 못했습니다')
    expect(card(html)).toContain('Mac의 서비스는 보통 1~2분 안에 다시 켜집니다. 그 뒤 다시 시도하세요.')
    expect(card(html)).toContain('마지막으로 읽은 계획 보기')
    expect(card(html)).not.toContain('data-testid="leg-row"')
    expect(words(html)).toContain('마지막으로 읽은 값')
  })

  it.each([
    ['account', { account: new GatewayError(502, 'HTTP_502') }, '계좌를 다시 읽지 못했습니다'],
    ['account, no connection', { account: new GatewayError(0, 'network') }, '계좌를 다시 읽지 못했습니다'],
    ['plan', { plan: new GatewayError(502, 'HTTP_502') }, '계획을 다시 읽지 못했습니다'],
    ['plan, no connection', { plan: new GatewayError(0, 'network') }, '계획을 다시 읽지 못했습니다'],
  ])('names the one request that failed, not the service: %s', (_name, unread, said) => {
    const html = home({ plan: ready(plan), unread })
    expect(card(html)).toContain(said)
    expect(html).not.toContain('Mac에 연결하지 못했습니다')
    expect(html).not.toContain('보통 1~2분 안에')
  })

  it('names the first read that failed too', () => {
    const out: Resource<never> = { status: 'error', error: new GatewayError(502, 'HTTP_502') }
    expect(home({ account: out })).toContain('계좌를 읽지 못했습니다')
    expect(home({ plan: out })).toContain('계획을 읽지 못했습니다')
    expect(home({ account: out }) + home({ plan: out })).not.toContain('다시 읽지 못했습니다')
    expect(home({ account: out }) + home({ plan: out })).not.toContain('Mac에 연결하지 못했습니다')
  })

  it('is green only when every weight is known and inside', () => {
    const at = (band: string, symbol = 'AAA') => ({ ...account.positions[0]!, symbol, band })
    expect(home()).toContain('data-state="idle"')
    const out = card(home({ account: ready({ ...account, positions: [at('above'), at('below', 'BBB'), at('inside', 'CCC')] }) }))
    for (const said of ['지금 낼 계획 없음', '2종목이 허용 범위 밖입니다', '계획이 나오는 때']) expect(out).toContain(said)
    expect(out).not.toContain('할 일 없음')
    const skipped = card(home({ plan: ready({ ...plan, state: 'SKIPPED' }), account: ready({ ...account, positions: [at('above')] }) }))
    expect(skipped).toContain('지금 낼 계획 없음')
    expect(card(home({ account: ready({ ...account, positions: [at('untracked')] }) }))).toContain('지금 낼 계획 없음')
  })

  it('has no green card under an account that could not be read', () => {
    const html = card(home({ account: failed }))
    expect(home({ account: failed })).toContain('data-state="quiet"')
    expect(html).toContain('지금 낼 계획 없음')
    expect(html).not.toContain('할 일 없음')
  })

  it('says when the values of the plan sheet were read, and that stale ones are old (#184)', () => {
    expect(words(sheet(home({ plan: ready(plan) })))).toContain('계좌 값은 01/03 23:30 (한국 시간)에 읽었습니다.')
    expect(words(sheet(home({ plan: ready(plan), account: ready({ ...account, stale: true }) })))).toContain('오래된 데이터입니다. 계좌 값은 01/03 23:30')
  })

  it('calls the weights the last read ones when the values are old', () => {
    expect(home()).toContain('현재 · 허용 범위')
    expect(home({ account: ready({ ...account, stale: true }) })).toContain('마지막으로 읽은 비중 · 허용 범위')
  })

  it('points at a waiting target change, a ledger that needs a look and a holding outside the target', () => {
    const outside = { ...account.positions[0]!, symbol: 'ZZZ', band: 'untracked' }
    const html = home({
      status: { targetPending: { effectiveAt: '2000-01-10T00:00:00.000Z' }, ledger: { ...status.ledger, reconcileOk: false } },
      account: ready({ ...account, positions: [outside] }),
    })
    for (const text of ['목표 변경 대기 중', '장부 확인 필요', '목표 밖 보유']) expect(html).toContain(text)
  })
})

// #190: no plan is made for a target with a Korean listing, or for refused settings (§8.4 T1, §8.5 P2).
describe('a plan that is not made (#190)', () => {
  const korean = ready<Account>({ ...account, positions: [{ ...account.positions[0]!, symbol: '005930' }] })
  const cases = [
    ['a Korean listing the account shows', { account: korean, checkCode: 'CONFIG_INVALID' }, KOREAN_TARGET_TEXT],
    ['a Korean listing before any check says so', { account: korean }, KOREAN_TARGET_TEXT],
    ['another refusal', { checkCode: 'CONFIG_INVALID' }, REFUSED_TEXT],
  ] as const
  for (const [name, over, text] of cases) {
    it(`says why and nothing about placing, for ${name}`, () => {
      const shown = card(home(over))
      expect(words(shown)).toContain('계획을 만들지 않습니다')
      expect(words(shown)).toContain(text)
      expect(home(over)).toContain('data-state="quiet"')
      expect(words(shown)).not.toMatch(/할 일 없음|CONFIG_INVALID|냅니다|낼 수/)
    })
  }

  it('does not name a Korean listing that is only held and not in the target', () => {
    const held = ready<Account>({ ...account, positions: [...account.positions, { ...account.positions[0]!, symbol: '005930', band: 'untracked' }] })
    expect(words(card(home({ account: held })))).toContain('할 일 없음')
  })

  it('is not green before the last check was read', () => {
    const shown = card(home({ checkCode: null }))
    expect(words(shown)).toContain('지금 낼 계획 없음')
    expect(words(shown)).not.toContain('할 일 없음')
  })
})

describe('last points of the audit (#184)', () => {
  const short = { ...plan, funded: false, cutoffAt: '2999-01-04T20:50:00.000Z', dollars: { haveUsd: '5.00', needUsd: '30.00', shortUsd: '25.00' } }

  it('says on the sheet of a short plan with no sell that nothing is to be placed', () => {
    expect(words(sheet(home({ plan: ready(short) })))).toContain(UNFUNDED_TEXT)
    expect(words(sheet(home({ plan: ready(plan) })))).not.toContain(UNFUNDED_TEXT)
  })

  it('keeps the Tailscale check and says it is not a halt, behind the "?"', () => {
    helpTips.open = true
    try {
      const html = home({ plan: ready(plan), unread: { status: new GatewayError(0, 'network'), account: new GatewayError(0, 'network'), plan: new GatewayError(0, 'network') } })
      expect(words(html)).toContain('주문 정지와는 다릅니다.')
      expect(words(html)).toContain('Tailscale 연결도 확인하세요')
    } finally {
      helpTips.open = false
    }
  })

  it.each([
    ['no connection', new GatewayError(0, 'network')],
    ['a server error', new GatewayError(500, 'HTTP_500')],
  ])('names the status when the others answered: %s', (_name, status) => {
    for (const unread of [{ status }, { status, account: status }, { status, plan: status }]) {
      const html = home({ plan: ready(plan), unread })
      expect(card(html)).toContain('상태를 다시 읽지 못했습니다')
      expect(html).not.toContain('Mac에 연결하지 못했습니다')
      expect(html).not.toContain('보통 1~2분 안에')
      expect(words(card(html))).not.toMatch(/냅니다|낼 수/)
      expect(words(card(html))).not.toContain('Mac이 켜져')
    }
  })

  it('has one strong button when the account or the plan is unread', () => {
    const out = new GatewayError(502, 'HTTP_502')
    const strong = (html: string): number => (card(html).match(/pbtn--primary/g) ?? []).length
    for (const over of [{ plan: ready(plan), unread: { account: out } }, { plan: ready(plan), unread: { plan: out } }]) {
      expect(strong(home(over))).toBe(1)
      expect(card(home(over))).toMatch(/class="pbtn "[^>]*data-testid="plan-open"/)
    }
    expect(card(home({ plan: ready(plan), account: failed }))).toMatch(/class="pbtn "[^>]*data-testid="plan-open"/)
    expect(card(home({ plan: ready(plan) }))).toMatch(/class="pbtn pbtn--primary"[^>]*data-testid="plan-open"/)
  })

  it('does not say the account could not be read while its first read runs', () => {
    const html = card(home({ account: { status: 'loading' } }))
    expect(words(html)).toContain('계좌를 읽는 중이라 비중은 아직 알 수 없습니다.')
    expect(html).not.toContain('읽지 못')
    expect(words(card(home({ account: failed })))).toContain('계좌를 읽지 못해 비중은 알 수 없습니다.')
  })
})
