// What each place says about placing by hand, for every mix of rows (#191): one sentence per kind of row, there exactly when
// such a row may be placed, and nothing that says to place a row that has its order (docs/CONTRACT.md §8.5 P13).

import { renderToString } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { httpGateway, type Account, type Leg, type Plan, type Status } from '../../api/gateway'
import { createMemoryGateway } from '../../api/memoryGateway'
import { examples } from '../../test-support/gatewayExamples'
import { screenText } from '../../test-support/screenText'
import { PhoneHomeView } from '../../phone/PhoneHomeView'
import { HomeView } from './HomeScreen'
import { placingOf } from './placing'
import { PlanMain, PlanSide } from './RebalanceScreen'
import { SessionContext } from './session'

const KINDS = ['none', 'different', 'matched', 'later-word'] as const
type Kind = (typeof KINDS)[number]

const CHECK = '내기 전에 토스 앱의 주문 목록에 같은 종목의 주문이 없는지 보세요. 같은 종목의 주문이 살아 있거나 이번 미국 장에서 체결됐으면 그 줄은 내지 않습니다.'
const WHOLE = '이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.'
const sentences = (funded: boolean): Record<Kind, string> => ({
  none: `“아직 안 냄”인 ${funded ? '' : '매도 '}줄은 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.`,
  different:
    '“토스 앱 주문과 수량이 다름”인 줄은 수량이 다른 주문이 이미 있으므로 다시 내지 않습니다. 모자란 몫은 다음 점검의 새 계획이 다룹니다.',
  matched: '묶인 줄은 다시 내지 않습니다.',
  'later-word': '이미 낸 것으로 보이는 줄은 다시 내지 않습니다.',
})

const NOW = new Date('2000-01-03T16:00:00.000Z')
const noop = (): void => {}
const nothing = async (): Promise<void> => {}

let status: Status
let account: Account
let base: Plan
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  const gateway = createMemoryGateway(examples)
  status = await gateway.getStatus()
  account = await gateway.getAccount()
  base = (await gateway.getPlansCurrent())!
})
afterAll(() => void vi.useRealTimers())

/** The rows that may be placed: all of a funded plan, the sells of a short one (its buy is there too, and never to be placed). */
function planOf(funded: boolean, mix: readonly Kind[]): Plan {
  const leg = (side: string, match: string, i: number): Leg => ({ ...base.legs[0]!, legNo: i + 1, symbol: `S${i}`, side, match })
  const rows = mix.map((match, i) => leg(funded && i % 2 === 1 ? 'BUY' : 'SELL', match, i))
  return { ...base, funded, legs: funded ? rows : [...rows, leg('BUY', 'none', rows.length)], alternatives: funded ? [] : [{ variant: 'sellsOnly', planId: '2', funded: true }] }
}

const wide = (plan: Plan): string => {
  const placing = placingOf(plan, { halted: false, doubt: false, held: false }, NOW)
  return renderToString(
    <>
      <PlanMain plan={plan} placing={placing} />
      <PlanSide gateway={httpGateway} plan={plan} placing={placing} halted={false} unread={false} onChanged={noop} />
    </>,
  )
}
const wideHome = (plan: Plan): string => {
  const html = renderToString(
    <SessionContext.Provider value={{ status, gateway: httpGateway, reload: nothing, refresh: nothing, unread: null, reading: false, expire: noop, signOut: nothing }}>
      <HomeView
        status={status}
        account={{ status: 'loading' }}
        plan={{ status: 'ready', data: plan }}
        now={NOW}
        target={{ status: 'loading' }}
        reload={{ account: noop, plan: noop, target: noop }}
        ui={{ confirmHalt: false, cancelFor: null, targetOpen: false, busy: false, problem: '' }}
        onOpenTab={noop}
        on={{ setConfirmHalt: noop, setCancelFor: noop, setTargetOpen: noop, halt: nothing, cancelTarget: nothing, signOut: nothing, proposed: noop }}
      />
    </SessionContext.Provider>,
  )
  return html.slice(html.indexOf('data-testid="home-status"'), html.indexOf('acct-cols'))
}
const phone = (plan: Plan): string =>
  renderToString(
    <PhoneHomeView status={status} account={{ status: 'ready', data: account }} plan={{ status: 'ready', data: plan }} gateway={httpGateway} reload={{ account: noop, plan: noop }} onOpenTarget={noop} onOpenMenu={noop} />,
  )
const from = (html: string, start: string, end: string): string => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)))

const PLACES: Record<string, (plan: Plan) => string> = {
  'the wide rebalance screen (the funded guide, the sells-first way)': wide,
  'the wide home': wideHome,
  'the phone card': (plan) => from(phone(plan), 'data-testid="home-status"', '</section>'),
  'the phone sheet': (plan) => from(phone(plan), 'data-testid="plan-sheet"', '</dialog>'),
}

/** Words that say to place something but name no row: where, by when, and the plan that comes after an exchange. */
const GENERAL = [
  /^이 앱은 주문을 내지 않습니다\.$/,
  /^토스 앱에서 직접 냅니다\.$/,
  /전에 냅니다\.$/,
  /새로 나온 계획을 오늘 안에 낼 수 있습니다\.$/,
  /새 계획을 오늘 안에 낼 수 있습니다\.$/,
]
const PLACING = /(?:냅니다|낼 수 있습니다)/

const two = KINDS.flatMap((a) => KINDS.map((b) => [a, b] as const))
const MIXES: (readonly Kind[])[] = [...two, ...two.flatMap((mix) => KINDS.map((c) => [...mix, c] as const))]

describe.each(Object.entries(PLACES))('%s', (_place, render) => {
  describe.each([true, false])('funded: %s', (funded) => {
    const words = sentences(funded)

    it.each(MIXES.map((mix) => [mix.join(' + '), mix] as const))('%s', (_name, mix) => {
      const shown = screenText(render(planOf(funded, mix))).replace(/\s+/g, ' ')
      const has = (kind: Kind): boolean => mix.includes(kind)
      const whole = mix.every((kind) => kind === 'none')
      // A row that may be placed: once, the check of the Toss app's order list (§8.5 P11, the late list); none without one.
      expect(shown.split(CHECK).length - 1, 'check first').toBe(has('none') ? 1 : 0)
      // Every row still to be placed: the words for the whole plan, as before.
      for (const kind of KINDS) expect(shown.includes(words[kind]), kind).toBe(!whole && has(kind))
      if (whole) return

      expect(shown).not.toContain(WHOLE)
      // In the one order.
      const at = KINDS.filter(has).map((kind) => shown.indexOf(words[kind]))
      expect(at).toEqual([...at].sort((a, b) => a - b))
      // Without the sentences for the rows that may be placed, nothing is left that says to place a row.
      const rest = shown.replaceAll(words.none, ' ')
      const said = (rest.match(/[^.]*?다\./g) ?? []).map((s) => s.trim()).filter((s) => PLACING.test(s) && !GENERAL.some((g) => g.test(s)))
      expect(said).toEqual([])
      // With no such row at all, not even the general words, but for the plan that comes after an exchange.
      if (!has('none')) expect(shown).not.toMatch(/직접 냅니다|전에 냅니다|까지 낼 수/)
    })
  })
})

// A plan short of dollars with no row to place: no sell at all, or sells with no sells-only plan open. Only the exchange and
// what it leads to is said (every row already says it is not placed now).
describe.each(Object.entries(PLACES))('%s: short with nothing to place', (_place, render) => {
  const row = (side: string, legNo: number): Leg => ({ ...base.legs[0]!, legNo, symbol: `S${legNo}`, side, match: 'none' })
  it.each([
    ['one buy', ['BUY']],
    ['two buys', ['BUY', 'BUY']],
    ['a sell and a buy, no sells-only plan open', ['SELL', 'BUY']],
  ])('%s', (_name, sides) => {
    const plan: Plan = { ...base, funded: false, legs: sides.map((side, i) => row(side, i + 1)), alternatives: [] }
    const shown = screenText(render(plan)).replace(/\s+/g, ' ')
    expect(shown).not.toContain(CHECK)
    expect(shown).not.toContain(sentences(false).none)
    expect(shown).not.toMatch(/직접 냅니다|전에 냅니다|까지|낼 수 있습니다(?<!새로 나온 계획을 오늘 안에 낼 수 있습니다)(?<!새 계획을 오늘 안에 낼 수 있습니다)|“매도만” 계획|매도만 먼저|두 가지 길/)
    expect(shown).toContain('환전')
  })
})

