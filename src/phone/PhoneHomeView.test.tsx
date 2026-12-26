// The phone's home in each of its states, rendered from answers given by hand (the gateway's examples shapes).

import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError, httpGateway, type Account, type Plan, type Status } from '../api/gateway'
import type { Resource } from '../features/account/useResource'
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

function home(over: { status?: Partial<Status>; account?: Resource<Account>; plan?: Resource<Plan | null>; unread?: { status?: GatewayError; plan?: GatewayError } } = {}): string {
  return renderToString(
    <PhoneHomeView
      status={{ ...status, ...over.status }}
      account={over.account ?? ready(account)}
      plan={over.plan ?? ready(null)}
      gateway={httpGateway}
      reload={{ account: () => {}, plan: () => {} }}
      unread={over.unread}
      onOpenTarget={() => {}}
      onOpenMenu={() => {}}
    />,
  ).replaceAll('<!-- -->', '')
}
/** The state card only: the sheets, closed, are in the page too and are not what is on the screen. */
const card = (html: string): string => html.slice(html.indexOf('data-testid="home-status"'), html.indexOf('</section>'))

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
    const leg = (side: string, match: string, legNo: number) => ({ ...plan.legs[0]!, legNo, side, match })
    const some = home({ plan: ready({ ...plan, legs: [leg('SELL', 'matched', 1), leg('SELL', 'matched', 2), leg('BUY', 'none', 3)] }) })
    expect(card(some)).toContain('남은 주문 1건')
    expect(card(some)).toContain('“아직 안 냄”인 줄은 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다. 묶인 줄은 다시 내지 않습니다.')
    // The rows it names are marked with the same words.
    expect(card(some)).toContain('data-match="none">아직 안 냄')
    expect(some).not.toContain('이 계획의 종목, 방향, 수량, 지정가를 그대로')
    const none = home({ plan: ready({ ...plan, legs: [leg('SELL', 'matched', 1), leg('BUY', 'later-word', 2)] }) })
    expect(none).not.toContain('직접 냅니다')
    expect(none).not.toContain('05:50까지')
    expect(card(none)).toContain('묶인 줄은 다시 내지 않습니다. 이미 낸 것으로 보이는 줄은 다시 내지 않습니다.')
  })

  it('asks about a row with an order of another quantity, on the card and in the sheet, and does not call it placed (#191)', () => {
    const ask = '토스 앱에서 그 주문을 먼저 봅니다. 이 계획의 주문이고 한 주라도 체결됐거나 아직 살아 있으면 다시 내지 않습니다.'
    const leg = (side: string, match: string, legNo: number) => ({ ...plan.legs[0]!, legNo, side, match })
    for (const legs of [[leg('SELL', 'matched', 1), leg('BUY', 'different', 2)], [leg('SELL', 'different', 1), leg('BUY', 'none', 2)]]) {
      const html = home({ plan: ready({ ...plan, legs }) })
      expect(card(html)).toContain(ask)
      expect(card(html)).toContain('05:50까지')
      const guide = html.slice(html.indexOf('data-testid="manual-guide"'))
      for (const said of [ask, '전에 냅니다']) expect(guide).toContain(said)
      expect(html).not.toContain('이미 낸 주문이 있습니다')
      expect(html).not.toContain('남은 주문')
    }
    const short = { ...plan, funded: false, alternatives: [{ variant: 'sellsOnly', planId: '2', funded: true }], legs: [leg('SELL', 'different', 1), leg('BUY', 'none', 2)] }
    for (const said of [ask, '매도만 먼저']) expect(card(home({ plan: ready(short) }))).toContain(said)
  })

  it('has no skip button on a plan kept after a failed read (#191)', () => {
    expect(home({ plan: ready(plan) })).toContain('data-testid="skip-button"')
    expect(home({ plan: ready(plan), unread: { plan: new GatewayError(500, 'x') } })).not.toContain('건너뛰기')
    expect(home({ plan: ready(plan), unread: { status: new GatewayError(500, 'x') } })).toContain('data-testid="skip-button"')
  })

  it('leaves the sells-first way out once every sell has an order, and keeps the exchange (#191)', () => {
    const leg = (side: string, match: string, legNo: number) => ({ ...plan.legs[0]!, legNo, side, match })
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
    for (const text of ['달러 부족', '달러 부족 · 지금 내지 않음', '$25.00', '환전하기']) expect(alone).toContain(text)
    expect(alone).not.toContain('매도만')
    const both = card(home({ plan: ready({ ...short, alternatives: [{ variant: 'sellsOnly', planId: '2', funded: true }] }) }))
    for (const text of ['환전하기', '매도만 먼저', '충당됨']) expect(both).toContain(text)
  })

  it('says a halt, who and when, and when the values were read', () => {
    const html = home({ status: { halted: true, haltedBy: 'owner-phone', haltedAt: '2000-01-03T15:00:00.000Z', haltCodes: ['OWNER_HALT'] } })
    for (const text of ['data-state="halted"', '주문 정지됨', '정지한 쪽: 폰', '폰이나 Mac에서 정지함', 'Mac에서만', '마지막으로 읽은 값 · 01/03 23:30']) expect(html).toContain(text)
  })

  it('says old values and when they were read', () => {
    const html = home({ account: ready({ ...account, stale: true }) })
    expect(card(html)).toContain('데이터가 오래됨')
    expect(html).toContain('마지막으로 읽은 값 · 01/03 23:30')
    expect(card(home({ account: ready({ ...account, stale: true }), plan: ready(plan) }))).toContain('오래된 데이터입니다')
  })

  it('never says nothing to do while the plan is read or could not be', () => {
    const reading = home({ account: { status: 'loading' }, plan: { status: 'loading' } })
    expect(reading).toContain('계좌을(를) 읽는 중입니다.')
    expect(card(reading)).toContain('확인하는 중')
    const broken = home({ account: failed, plan: failed })
    expect(card(broken)).toContain('계획을 읽지 못함')
    expect(broken).toContain('다시 시도')
    expect(reading + broken).not.toContain('할 일 없음')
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
