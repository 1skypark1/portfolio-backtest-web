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

const WHOLE = '이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.'
const sentences = (funded: boolean): Record<Kind, string> => ({
  none: `“아직 안 냄”인 ${funded ? '' : '매도 '}줄은 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.`,
  different:
    '“토스 앱 주문과 수량이 다름”인 줄은 토스 앱에서 그 주문을 먼저 봅니다. 이 계획의 주문이고 한 주라도 체결됐거나 아직 살아 있으면 다시 내지 않습니다. 체결 없이 취소했거나 다른 계획의 주문이면 이 줄을 적힌 수량대로 냅니다.',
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
        ui={{ confirmHalt: false, confirmCancel: false, targetOpen: false, busy: false, problem: '' }}
        onOpenTab={noop}
        on={{ setConfirmHalt: noop, setConfirmCancel: noop, setTargetOpen: noop, halt: nothing, cancelTarget: nothing, signOut: nothing, proposed: noop }}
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
      // Every row still to be placed: the words for the whole plan, as before.
      for (const kind of KINDS) expect(shown.includes(words[kind]), kind).toBe(!whole && has(kind))
      if (whole) return

      expect(shown).not.toContain(WHOLE)
      // In the one order.
      const at = KINDS.filter(has).map((kind) => shown.indexOf(words[kind]))
      expect(at).toEqual([...at].sort((a, b) => a - b))
      // Without the sentences for the rows that may be placed, nothing is left that says to place a row.
      const rest = shown.replaceAll(words.none, ' ').replaceAll(words.different, ' ')
      const said = (rest.match(/[^.]*?다\./g) ?? []).map((s) => s.trim()).filter((s) => PLACING.test(s) && !GENERAL.some((g) => g.test(s)))
      expect(said).toEqual([])
      // With no such row at all, not even the general words, but for the plan that comes after an exchange.
      if (!has('none') && !has('different')) expect(shown).not.toMatch(/직접 냅니다|전에 냅니다|까지 낼 수/)
    })
  })
})
