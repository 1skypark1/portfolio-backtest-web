// The plan card through the in-memory gateway built from the canonical API examples, in each state the gateway shows
// (docs/CONTRACT.md §8.5 P11, P13; ADR 0002). Server rendering is enough: nothing here waits on the browser.

import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryGateway } from '../../api/memoryGateway'
import { examples, rawExamples } from '../../test-support/gatewayExamples'
import { helpTips } from '../../test-support/helpTipMock'
import { count, placeWordsIn, screenText } from '../../test-support/screenText'
import { RESUME_ON_MAC } from './haltMessage'
import { placingOf } from './placing'
import { REFUSED_TEXT } from './blocked'
import { HaltedNote, NoPlanCard, PlanMain, PlanSide, RebalanceScreen } from './RebalanceScreen'
import { Columns } from './ui'
import { SessionContext, type SessionValue } from './session'

// With `helpTips.open` every "?" renders opened, so the sentences behind it are read like the rest of the screen (src/test-support/helpTipMock.tsx).
vi.mock('../../components/HelpTip', async (importOriginal) => (await import('../../test-support/helpTipMock')).mockHelpTip(await importOriginal()))

type RawPlan = (typeof rawExamples.plan)['plan']
type RawLeg = RawPlan['legs'][number]
type PlanChange = (p: RawPlan) => void

const leg = (legNo: number, symbol: string, side: 'BUY' | 'SELL', qty: number): RawLeg => ({
  ...rawExamples.plan.plan.legs[0]!,
  legNo,
  symbol,
  side,
  qty,
})

/** The example plan in `state`, with every leg bound when it is executing (P13). */
const inState =
  (state: string, { funded = true, withSellsOnly = true }: { funded?: boolean; withSellsOnly?: boolean } = {}): PlanChange =>
  (p) => {
    p.state = state
    p.funded = funded
    if (!withSellsOnly) p.alternatives = []
    // A sells-only plan is made of the sells of the short one; without one there is no sell.
    else if (!funded) p.legs = [leg(1, 'AAA', 'BUY', 3), leg(2, 'CCC', 'SELL', 4)]
    if (state === 'EXECUTING') for (const l of p.legs) l.match = 'matched'
  }

/**
 * The three plans a short of dollars leads to (#44), from the canonical example: a full plan short of dollars with its
 * sells-only plan beside it, one with no sells (so no sells-only plan), and the sells-only plan itself once it is the plan shown.
 */
const SHORT_PLANS = {
  'short of dollars, with a sells-only plan': (p) => {
    p.legs = [leg(1, 'AAA', 'BUY', 3), leg(2, 'BBB', 'BUY', 2), leg(3, 'CCC', 'SELL', 4)]
  },
  'not funded, with no sells': (p) => {
    p.legs = [leg(1, 'AAA', 'BUY', 3), leg(2, 'BBB', 'BUY', 2)]
    p.alternatives = []
  },
  'sells only': (p) => {
    p.variant = 'sellsOnly'
    p.funded = true
    p.legs = [leg(1, 'CCC', 'SELL', 4)]
    p.alternatives = []
  },
} as const satisfies Record<string, PlanChange>

const CUTOFF = Date.parse(rawExamples.plan.plan.cutoffAt)

interface Seen {
  helpOpen?: boolean
  halted?: boolean
  doubt?: boolean
  held?: boolean
  unread?: boolean
  now?: Date
}

/** The plan card for the example plan changed by `change`, read through the adapter; an hour before its cutoff unless `now` is given. */
async function renderPlan(change: PlanChange, { helpOpen = false, halted = false, doubt = false, held = false, unread = false, now = new Date(CUTOFF - 3_600_000) }: Seen = {}): Promise<string> {
  const raw = structuredClone(rawExamples.plan)
  change(raw.plan)
  const gateway = createMemoryGateway({ ...examples, plan: raw })
  const plan = await gateway.getPlansCurrent()
  if (!plan) throw new Error('no plan')
  const placing = placingOf(plan, { halted, doubt, held }, now)
  helpTips.open = helpOpen
  try {
    return renderToString(
      <Columns main={<PlanMain plan={plan} placing={placing} />} side={<PlanSide gateway={gateway} plan={plan} placing={placing} halted={halted} unread={unread} onChanged={() => {}} />} />,
    )
  } finally {
    helpTips.open = false
  }
}

/** The sentences the screen shows (a "?" keeps its text out of the markup until it is opened), each ending in "다.". */
function sentences(html: string): string[] {
  return screenText(html)
    .split('\n')
    .flatMap((block) => block.match(/[^.]*?다\./g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
}

const repeated = (list: string[]): string[] => [...new Set(list.filter((s, i) => list.indexOf(s) !== i))]

describe('A plan short of dollars says each thing once and shows what to do (#44)', () => {
  for (const [name, change] of Object.entries(SHORT_PLANS)) {
    it(`no sentence appears twice: ${name}`, async () => {
      const html = await renderPlan(change)
      expect(sentences(html).length).toBeGreaterThan(3)
      expect(repeated(sentences(html))).toEqual([])
    })
  }
  for (const state of ['PROPOSED', 'EXECUTING']) {
    it(`no sentence appears twice on a funded plan: ${state}`, async () => {
      expect(repeated(sentences(await renderPlan(inState(state))))).toEqual([])
    })
  }

  it('says each part of the way out in one place: the dollars card has the two ways, the manual steps what to place', async () => {
    for (const [name, binds] of [['short of dollars, with a sells-only plan', 1], ['not funded, with no sells', 0]] as const) {
      const html = await renderPlan(SHORT_PLANS[name])
      // after the exchange, the next check computes the plan again
      expect(count(html, '다음 점검에서'), name).toBe(1)
      // the buys come as a new plan once the sale money can be used
      expect(count(html, '매도 대금을 쓸 수 있게 된 뒤'), name).toBe(binds)
      // sells placed in the Toss app bind to the sells-only plan, when there is one
      expect(count(html, '그 계획에 묶'), name).toBe(binds)
    }
  })

  it('short of dollars with a sells-only plan: each buy row, both ways out, and what to place and not to place', async () => {
    const html = await renderPlan(SHORT_PLANS['short of dollars, with a sells-only plan'])
    expect(count(html, 'data-testid="leg-unfunded"')).toBe(2)
    expect(count(html, '달러 부족 · 지금 내지 않음')).toBe(2)
    // the dollars card: the short and both ways out, and where the sells are placed
    for (const shown of ['달러 부족 — 이 계획의 매수는 지금 충당되지 않습니다', '환전하기.', '같은 날 처리되면 다시 계산되어 새로 나온 계획을 오늘 안에 낼 수 있습니다', '매도만 먼저.', '매도만 하는 계획이 따로 있습니다(충당됨)', '내는 법은 “토스 앱에서 직접 내기”에 있습니다', '매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다']) expect(html).toContain(shown)
    // the manual steps: what not to place and what it would do, what to place, and the way back to the two ways out
    for (const shown of ['이 계획의 매수 주문은 아직 내지 않습니다', '달러가 부족한 계획에는 아무 주문도 묶이지 않고, 이 계획은 컷오프 뒤 첫 점검에서 만료됩니다', '이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다', '할 수 있는 일은 “달러” 카드에 있습니다', '매도는 따로 있는 “매도만” 계획으로 토스 앱에서 낼 수 있습니다', '여기 보이는 계획의 매도 줄에도 “묶임”으로 보입니다', '실행 중에는 새 계획이 나오지 않습니다', '컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다']) expect(html).toContain(shown)
  })

  it('names what the exchange lets the owner place: the plan that is computed again, not this plan', async () => {
    for (const name of ['short of dollars, with a sells-only plan', 'not funded, with no sells'] as const) {
      const html = await renderPlan(SHORT_PLANS[name])
      // the dollars card says the next check computes the plan again and that the plan placed the same day is the new one
      expect(html, name).toContain('달러를 채우면 다음 점검에서 계획을 다시 계산합니다.')
      expect(html, name).not.toContain('같은 계획을 다시 계산')
      // this plan's buys stay unplaceable: they bind to no plan
      expect(html, name).toContain('이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다')
    }
  })

  it('not funded with no sells: each buy row, the exchange, no sells-only plan, and what not to place', async () => {
    const html = await renderPlan(SHORT_PLANS['not funded, with no sells'])
    expect(count(html, '달러 부족 · 지금 내지 않음')).toBe(2)
    for (const shown of ['환전하기.', '이 계획의 매수 주문은 아직 내지 않습니다', '할 수 있는 일은 “달러” 카드에 있습니다', 'data-why="unfunded"']) expect(html).toContain(shown)
    // Nothing of it is to be placed: no steps, no deadline to place by, and nothing about selling.
    for (const gone of ['data-testid="manual-guide"', '까지 낼 수', '전에 냅니다', '직접 냅니다', '매도만']) expect(html).not.toContain(gone)
    expect(html).not.toContain('data-testid="manual-sells-only"')
    expect(html).not.toContain('“토스 앱에서 직접 내기”에 있습니다')
  })

  it('sells only: place the list as it is, before the cutoff, and nothing about a short', async () => {
    const html = await renderPlan(SHORT_PLANS['sells only'])
    expect(html).toContain('이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다')
    expect(html).toContain('컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다')
    for (const absent of ['data-testid="plan-funding"', 'data-testid="leg-unfunded"', 'data-testid="manual-unfunded"']) expect(html).not.toContain(absent)
  })

  it('points at what is on the screen by name, never by where it sits: from 1440 the steps are beside the list, not under it (#40)', async () => {
    // every "?" is rendered opened, so the sentences behind it (the funded plan's "what happens after you place it") are read too
    const changes = [...Object.values(SHORT_PLANS), inState('PROPOSED'), inState('EXECUTING')]
    for (const change of changes) {
      const html = await renderPlan(change, { helpOpen: true })
      expect(html).toContain('data-testid="help-open"')
      for (const where of ['위 주문 목록', '이 목록', '아래', '왼쪽', '오른쪽']) expect(html).not.toContain(where)
    }
  })
})

describe('Says to place the orders only while they may be placed (#169)', () => {
  const PLACING_WORDS = ['data-testid="manual-guide"', '토스 앱에서', '낼 수 있습니다', '환전하기', '매도만 먼저']
  const STATES: [name: string, state: string, seen: Seen, why: string, says: string][] = [
    ['EXECUTING', 'EXECUTING', {}, 'closed', '이미 모두 묶여 있습니다'],
    ['DONE', 'DONE', {}, 'closed', '“완료” 상태입니다'],
    ['SKIPPED', 'SKIPPED', {}, 'closed', '“건너뜀” 상태입니다'],
    ['halted', 'PROPOSED', { halted: true }, 'halted', '주문 정지 중입니다'],
    ['at the cutoff', 'PROPOSED', { now: new Date(CUTOFF) }, 'passed', '지났습니다. 지금 내지 마세요'],
    ['past the cutoff', 'PROPOSED', { now: new Date(CUTOFF + 60_000) }, 'passed', '지났습니다. 지금 내지 마세요'],
    ['a status that was not read again', 'PROPOSED', { doubt: true }, 'unread', '알 수 없습니다'],
    ['being read again', 'PROPOSED', { held: true }, 'held', '다시 읽기 전에는 내지 마세요'],
  ]
  for (const funded of [true, false]) {
    const kind = funded ? 'funded' : 'short of dollars'
    it(`PROPOSED, ${kind}: shows the steps`, async () => {
      const html = await renderPlan(inState('PROPOSED', { funded }))
      expect(html).toContain('data-testid="manual-guide"')
      expect(html).toContain('까지 낼 수 있습니다')
      expect(html).not.toContain('data-testid="manual-not-now"')
    })
    for (const [name, state, seen, why, says] of STATES) {
      it(`${name}, ${kind}: says the state instead`, async () => {
        const html = await renderPlan(inState(state, { funded }), { ...seen, helpOpen: true })
        for (const word of PLACING_WORDS) expect(html).not.toContain(word)
        expect(html).toContain(`data-why="${why}"`)
        expect(screenText(html).replace(/\n/g, '')).toContain(says)
        expect(placeWordsIn(screenText(html))).toEqual([])
        expect(repeated(sentences(html))).toEqual([])
      })
    }
  }
})

// The sentence for each kind of row, over every mix of rows: placingWords.test.tsx.
describe('A plan with some rows placed (#191)', () => {
  const bound = (l: RawLeg, match: string): RawLeg => ({ ...l, match })
  const text = async (change: PlanChange): Promise<string> => screenText(await renderPlan(change, { helpOpen: true })).replace(/\n/g, '')

  it('a row of another quantity and none without an order is not placed again (#193)', async () => {
    const change: PlanChange = (p) => {
      p.funded = true
      p.legs = [bound(leg(1, 'AAA', 'SELL', 1), 'matched'), bound(leg(2, 'BBB', 'BUY', 2), 'different')]
    }
    const html = await renderPlan(change)
    const shown = await text(change)
    expect(html).not.toContain('data-testid="manual-guide"')
    for (const said of ['다시 내지 않습니다. 모자란 몫은 다음 점검의 새 계획이 다룹니다.', '묶인 줄은 다시 내지 않습니다']) expect(shown).toContain(said)
    for (const absent of ['전에 냅니다', '“아직 안 냄”인', '이 계획의 종목, 방향, 수량, 지정가를 그대로', '주문 목록에 같은 종목']) expect(shown).not.toContain(absent)
    expect(repeated(sentences(html))).toEqual([])
  })

  it('short of dollars with a sell of another quantity: the sells-first way is for a sell that has no order', async () => {
    const shown = await text((p) => {
      p.legs = [bound(leg(1, 'AAA', 'SELL', 1), 'different'), leg(2, 'BBB', 'SELL', 2), leg(3, 'CCC', 'BUY', 3)]
    })
    for (const said of ['매도만 먼저', '수량이 다른 주문이 이미 있으므로']) expect(shown).toContain(said)
  })

  it('a plan kept after a failed read has no skip button', async () => {
    const kept = await renderPlan(inState('PROPOSED'), { doubt: true, unread: true })
    expect(kept).not.toContain('data-testid="skip-button"')
    expect(kept).not.toContain('건너뛰기')
    // The status alone could not be read again: the plan is the current one.
    expect(await renderPlan(inState('PROPOSED'), { doubt: true })).toContain('data-testid="skip-button"')
  })

  it('a funded plan with no row left says not to place it again, and shows no steps', async () => {
    const html = await renderPlan((p) => {
      p.funded = true
      p.legs = [bound(leg(1, 'AAA', 'SELL', 1), 'matched'), bound(leg(2, 'BBB', 'BUY', 2), 'later-word')]
    })
    expect(html).toContain('data-why="placed"')
    for (const absent of ['data-testid="manual-guide"', '토스 앱에서 냅니다', '낼 수 있습니다']) expect(html).not.toContain(absent)
  })

  it('short of dollars with one of two sells placed: the sells-first way is for the sells not placed yet', async () => {
    const shown = await text((p) => {
      p.legs = [bound(leg(1, 'AAA', 'SELL', 1), 'matched'), leg(2, 'BBB', 'SELL', 2), leg(3, 'CCC', 'BUY', 3)]
    })
    expect(shown).toContain('매도만 먼저')
    expect(shown).toContain('“아직 안 냄”인 매도 줄은')
  })

  it('short of dollars with every sell placed: no sells-first way and no steps, but the exchange', async () => {
    const html = await renderPlan((p) => {
      p.legs = [bound(leg(1, 'AAA', 'SELL', 1), 'matched'), leg(3, 'CCC', 'BUY', 3)]
    })
    for (const absent of ['매도만 먼저', '“매도만” 계획', '매도만 하는 계획', 'data-testid="manual-guide"', '까지 낼 수 있습니다']) expect(html).not.toContain(absent)
    expect(html).toContain('환전하기.')
    expect(html).toContain('data-why="placed"')
    expect(repeated(sentences(html))).toEqual([])
  })
})

describe('The plan card', () => {
  it('shows an executing plan as executing, waiting for its fills past the cutoff, with nothing to skip', async () => {
    const html = await renderPlan(inState('EXECUTING'))
    expect(html).toContain('data-state="EXECUTING"')
    expect(html).toContain('실행 중')
    expect(html).toContain('data-testid="plan-executing"')
    expect(html).not.toContain('data-testid="skip-button"')
    expect(html).not.toContain('까지 낼 수 있습니다')
  })

  it('names the cutoff as the cutoff, never as the close', async () => {
    for (const state of ['PROPOSED', 'EXECUTING']) {
      // An executing plan names it behind the "?" beside its state.
      const html = await renderPlan(inState(state), { helpOpen: true })
      expect(html).toContain('컷오프')
      expect(html).not.toContain('마감 시각')
    }
  })

  it('tells the owner that an unfunded plan binds nothing, and that sells bind to the sells-only plan when there is one (#30)', async () => {
    // P13: only funded plans are binding candidates
    const html = await renderPlan(inState('PROPOSED', { funded: false }))
    expect(html).toContain('data-testid="manual-unfunded"')
    expect(html).toContain('아무 주문도 묶이지 않고')
    expect(html).toContain('어느 계획에도 묶이지 않습니다')
    expect(html).toContain('data-testid="manual-sells-only"')
    expect(html).toContain('“매도만” 계획')
    // the funded plan's binding steps do not apply to it: no "?" for them either
    expect(html).not.toContain('“묶임”으로 바뀝니다')
    expect(html).not.toContain('모든 다리가 묶이면 계획은')
    expect(html).not.toContain('낸 뒤에 일어나는 일 설명')

    // an unfunded plan with no sells (no `sellsOnly` is made): nothing about a sells-only plan
    const alone = await renderPlan(inState('PROPOSED', { funded: false, withSellsOnly: false }))
    expect(alone).toContain('아무 주문도 묶이지 않고')
    expect(alone).not.toContain('data-testid="manual-sells-only"')
    expect(alone).not.toContain('“매도만” 계획')

    // a funded plan has its binding steps, behind the "?" on the card (#42): the Toss instruction stays on the screen
    const funded = await renderPlan(inState('PROPOSED'))
    expect(funded).toContain('낸 뒤에 일어나는 일 설명')
    expect(funded).toContain('그대로 토스 앱에서 냅니다')
    expect(funded).not.toContain('“묶임”으로 바뀝니다')
    expect(funded).not.toContain('data-testid="manual-unfunded"')
  })

  it('keeps the explanations behind a "?" and the facts and warnings on the screen (#42)', async () => {
    const html = await renderPlan(inState('PROPOSED', { funded: false }))
    // behind a "?": the denominator of the weights, what skipping does, the early-close note of the cutoff
    for (const name of ['변경 후 비중 설명', '건너뛰기 설명', '컷오프 설명']) expect(html).toContain(name)
    for (const hidden of ['분모가 달라', '같은 이유와 같은 이탈 종목이면', '조기 마감일은']) expect(html).not.toContain(hidden)
    // on the screen: the warnings and the actions they ask for
    for (const shown of ['data-testid="leg-unfunded"', 'data-testid="plan-funding"', '달러 부족 — 이 계획의 매수는 지금 충당되지 않습니다', '이 앱은 주문을 내지 않습니다', '컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다']) expect(html).toContain(shown)
  })

  it('says only the fact on an executing plan and opens the rest from the "?" beside its state (#42)', async () => {
    const html = await renderPlan(inState('EXECUTING'))
    expect(html).toContain('모든 다리가 묶였습니다.')
    expect(html).toContain('실행 중 설명')
    expect(html).not.toContain('컷오프(')
    expect(html).not.toContain('체결되지 않거나 일부만 체결된 채 끝나면')
  })

  it('puts the plan, its dollars and the weights after it in the main column, and the manual steps, skip and the aside in the side column (#40)', async () => {
    const html = await renderPlan(inState('PROPOSED'))
    const main = html.indexOf('acct-col--main')
    const side = html.indexOf('acct-col--side')
    expect(main).toBeGreaterThan(-1)
    expect(side).toBeGreaterThan(main)
    const inMain = html.slice(main, side)
    const inSide = html.slice(side)
    expect(inMain).toContain('data-testid="plan"')
    expect(inMain).toContain('data-testid="plan-dollars"')
    expect(inMain).toContain('data-testid="plan-after"')
    expect(inSide).toContain('data-testid="manual-guide"')
    expect(inSide).toContain('data-testid="skip-button"')
    expect(inMain).not.toContain('data-testid="skip-button"')
    // One-column order: the main cards are the first ones, so the narrow layouts keep their order and reading order.
    const order = ['data-testid="plan"', 'data-testid="plan-dollars"', 'data-testid="plan-after"', 'data-testid="manual-guide"', 'data-testid="skip-button"'].map((t) => html.indexOf(t))
    expect(order).toEqual([...order].sort((x, y) => x - y))
  })

  it('shows a proposed plan with its cutoff and the skip button', async () => {
    const html = await renderPlan(inState('PROPOSED'))
    expect(html).toContain('검토 대기')
    expect(html).toContain('data-testid="skip-button"')
    expect(html).not.toContain('data-testid="plan-executing"')
  })
})

describe('The halt note names the plan by what is on the screen, never by where it sits (#49)', () => {
  it('says the plan is from before the halt only when a plan is drawn, and says nothing of a plan otherwise', () => {
    const drawn = screenText(renderToString(<HaltedNote planShown />))
    expect(drawn).toContain('정지 중입니다.')
    expect(drawn).toContain('화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다.')
    const none = screenText(renderToString(<HaltedNote planShown={false} />))
    expect(none).toContain('정지 중입니다.')
    expect(none).not.toContain('계획')
  })

  it('names no place and says that only the Mac resumes once, with or without a plan', () => {
    for (const planShown of [true, false]) {
      const text = screenText(renderToString(<HaltedNote planShown={planShown} />))
      expect(placeWordsIn(text), `planShown ${planShown}`).toEqual([])
      expect(count(text, RESUME_ON_MAC), `planShown ${planShown}`).toBe(1)
    }
  })

  it('is on the screen while halted, not behind a "?", and does not name a plan the server render has not drawn', async () => {
    const gateway = createMemoryGateway(examples)
    await gateway.postHalt()
    const status = await gateway.getStatus()
    const value: SessionValue = { status, gateway, reload: async () => {}, refresh: async () => {}, unread: null, reading: false, expire: () => {}, signOut: async () => {} }
    // A server render has not read the plan yet: no plan is drawn, so the note does not name one, and the one sentence about resuming is there.
    const html = renderToString(
      <SessionContext.Provider value={value}>
        <RebalanceScreen />
      </SessionContext.Provider>,
    )
    expect(html).toContain('data-testid="rebalance-halted"')
    const text = screenText(html)
    expect(text).not.toContain('화면에 보이는 계획')
    expect(count(text, RESUME_ON_MAC)).toBe(1)
    expect(placeWordsIn(text)).toEqual([])
    // With a plan, the card the note names is the one drawn.
    const plan = await renderPlan(inState('PROPOSED'))
    expect(plan).toContain('data-testid="plan"')
  })
})

describe('no plan, and why (#190)', () => {
  it('says that the settings or the target were refused, without the code', () => {
    const shown = screenText(renderToString(<NoPlanCard checkCode="CONFIG_INVALID" />))
    expect(shown).toContain('계획을 만들지 않습니다')
    expect(shown).toContain(REFUSED_TEXT)
    expect(shown).not.toContain('CONFIG_INVALID')
  })

  it('keeps the usual words for any other check', () => {
    expect(screenText(renderToString(<NoPlanCard checkCode="OK" />))).toContain('지금 검토할 계획이 없습니다')
  })
})
