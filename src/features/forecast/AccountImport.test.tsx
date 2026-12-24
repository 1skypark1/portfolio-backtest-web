// What the preview of 계좌에서 가져오기 says (issue #139), rendered from the example answers. Every value is made up.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readers, type Account, type Status } from '../../api/gateway'
import { screenText } from '../../test-support/screenText'
import { rawExamples } from '../../test-support/gatewayExamples'
import { applyImport, readValuation } from './accountValuation'
import { AccountImport, ImportPreview } from './AccountImport'
import { newAsset, type AssetDraft, type ForecastForm } from './planModel'
import { FULL_FORM } from './planSample.testkit'
import type { Link } from './planSync'

const CHOICES = [
  { id: 'AAA', ticker: 'AAA' },
  { id: 'SPY', ticker: 'SPY' },
]
const account: Account = readers.account(rawExamples.account)
const status: Status = readers.status(rawExamples.status)
const running: Status = { ...status, halted: false, haltCodes: [] }

/** React splits a sentence around its values with comments; a reader sees one line. */
const read = (html: string) => screenText(html.replace(/<!-- -->/g, '')).replace(/\s+/g, ' ').trim()

const preview = (patch: { account?: Partial<Account>; status?: Status; form?: ForecastForm } = {}) =>
  read(
    renderToString(
      <ImportPreview account={{ ...account, ...patch.account }} status={patch.status ?? running} form={patch.form ?? FULL_FORM} planMonth={(patch.form ?? FULL_FORM).asOf ?? '2000-01'} choices={CHOICES} onCancel={() => {}} onConfirm={() => {}} />,
    ),
  )

describe('the preview before anything changes', () => {
  it('shows the amount, its time and how the gateway turned it into won', () => {
    const text = preview()
    expect(text).toContain('투자자산에 넣을 금액 ₩1,000')
    expect(text).toContain('2000-01-03 23:30 (한국 시간) 기준')
    expect(text).toContain('평가액 $100.00, 환율 10.00')
    expect(text).toContain('₩1,000.00')
  })

  it('says which value it overwrites, that other items stay, and that the cost is typed by hand', () => {
    const text = preview()
    expect(text).toContain('「투자자산」의 지금 값 ₩222,222,222을 덮어씁니다.')
    expect(text).toContain('예금, 연금 등 다른 항목은 바꾸지 않습니다.')
    expect(text).toContain('달러 매수 가능액 $10.00는 이 금액에 들어 있고, 원화 현금 ₩100.00은 들어 있지 않습니다.')
    expect(text).toContain('「취득가 합」은 직접 넣으세요(세금 계산을 켜고 고정 수익률이 아닐 때 나오는 칸).')
    // the amount holds the dollar buying power, so a cost without it would count that money as gain
    expect(text).toContain('달러 매수 가능액이 있으면 그 원화 값도 취득가에 더해야 차익이 부풀지 않습니다.')
    expect(text).toContain('지금 적은 취득가 합 ₩111,111,111은 그대로 둡니다.')
  })

  it('warns that an open order may leave the buying power and the holdings out of step', () => {
    expect(preview()).not.toContain('끝나지 않은 주문')
    expect(preview({ status: { ...running, liveOrders: 2 } })).toContain('아직 끝나지 않은 주문이 2건 있어, 금액에서 그 주문만큼이 빠져 있을 수 있습니다.')
  })

  it('refuses the amount when a Korean holding is in it, and names it', () => {
    const text = preview({ account: { positions: [...account.positions, { ...account.positions[0]!, symbol: '005930' }] } })
    expect(text).toContain('국내 종목(005930)')
    expect(text).not.toContain('넣기')
    expect(text).not.toContain('₩1,000')
  })

  it('does not say it overwrites a field nothing was typed into', () => {
    const form = { ...FULL_FORM, assets: [{ ...newAsset([], 'investment'), name: '새 항목' }] }
    const text = preview({ form })
    expect(text).toContain('「새 항목」의 지금 금액에 넣습니다.')
    expect(text).not.toContain('덮어씁니다')
  })

  it('offers the weights when every holding is known, and names the ones that are not', () => {
    expect(preview()).toContain('비중도 가져오기')
    expect(preview()).toContain('AAA $10.00 → 100%')
    const blocked = preview({ account: { positions: [...account.positions, { ...account.positions[0]!, symbol: 'ZZZ' }] } })
    expect(blocked).toContain('전망에 자료가 없는 종목(ZZZ)이 있어 비중은 가져오지 않고 금액만 가져옵니다.')
    expect(blocked).not.toContain('비중도 가져오기')
  })

  it('shows an old value and a halted account as they are', () => {
    expect(preview()).not.toContain('오래됐습니다')
    expect(preview()).not.toContain('정지')
    expect(preview({ account: { stale: true } })).toContain('계좌 값이 오래됐습니다.')
    const halted = preview({ status: { ...status, halted: true, haltCodes: ['OWNER_HALT'], haltedBy: 'owner-phone' } })
    expect(halted).toContain('거래가 정지된 상태입니다. 마지막으로 읽은 값입니다. 정지한 쪽: 폰')
    expect(halted).toContain('OWNER_HALT — 폰이나 Mac에서 정지함')
  })

  it('says once that the values are the last read ones, when the account is both old and halted', () => {
    const text = preview({ account: { stale: true }, status: { ...status, halted: true, haltCodes: ['OWNER_HALT'], haltedBy: 'owner-phone' } })
    expect(text).toContain('계좌 값이 오래됐습니다.')
    expect(text).toContain('거래가 정지된 상태입니다.')
    expect(text.split('마지막으로 읽은 값입니다.')).toHaveLength(2)
  })

  it('shows a halt although the value is not known', () => {
    const halted: Status = { ...status, halted: true, haltCodes: ['OWNER_HALT'], haltedBy: 'owner-mac' }
    const neverRead = preview({ account: { asOf: null, stale: true, totalKrw: '0.00' }, status: halted })
    expect(neverRead).toContain('거래가 정지된 상태입니다. 정지한 쪽: Mac')
    expect(neverRead).toContain('OWNER_HALT — 폰이나 Mac에서 정지함')
    // nothing has been read, so nothing is an old or a last read value
    expect(neverRead).not.toContain('마지막으로 읽은 값')
    expect(neverRead).not.toContain('오래됐습니다')

    const noValue = preview({ account: { stale: true, fxUsdKrw: '0.00' }, status: halted })
    expect(noValue).toContain('평가액을 알 수 없습니다')
    expect(noValue).toContain('거래가 정지된 상태입니다.')
    expect(noValue).toContain('계좌 값이 오래됐습니다.')
  })

  it('warns when the plan states another month', () => {
    expect(preview()).toContain('이 인생 계획의 금액은 2026-11 말 기준입니다. 가져오는 값은 2000-01의 값입니다.')
    // a plan that states no month is the current one, and here the read is of that month
    expect(preview({ form: { ...FULL_FORM, asOf: null } })).not.toContain('말 기준')
  })

  it('offers no amount when the value is not known', () => {
    const text = preview({ account: { asOf: null, totalKrw: '0.00' } })
    expect(text).toContain('평가액을 모릅니다')
    expect(text).not.toContain('넣기')
    expect(text).not.toContain('₩0')
  })
})

// Ticket #139: what 「비중도 가져오기」 changes is said before it is confirmed. Each row takes the form through `applyImport`,
// lists every field that came out different, and expects a sentence of the preview for each of them and for no other.
describe('every field the import changes is in the preview', () => {
  const made: Account = {
    ...account,
    positions: [['SPY', '2000.00'], ['AAA', '1000.00']].map(([symbol, valueUsd]) => ({ ...account.positions[0]!, symbol: symbol!, valueUsd: valueUsd! })),
  }
  const AFTER = 'SPY 66.67% · AAA 33.33%'
  const rule = { kind: 'band' as const, bandPct: 5, policy: 'full' as const }
  const owned = { name: '내 배분', weights: { SPY: 100 }, rebalance: rule, bounds: { SPY: { minPct: 10, maxPct: 70 }, AAA: { maxPct: 40 } } }
  const item = (patch: Partial<AssetDraft>): ForecastForm => ({ ...FULL_FORM, assets: [{ ...newAsset([], 'investment'), name: '내 투자', amountKrw: 5000, ...patch }] })
  const AMOUNT = '「내 투자」의 지금 값 ₩5,000을 덮어씁니다.'
  const NAME = '「계좌 보유 비중」'
  const NONE = '리밸런싱 규칙은 “리밸런싱 없음”입니다.'
  const LOST = '종목별 상하한(SPY 10% 이상 70% 이하, AAA 40% 이하)은 지워집니다.'
  const fresh = { 'portfolio.name': NAME, 'portfolio.weights': AFTER, 'portfolio.rebalance': NONE }

  const flat = (asset: AssetDraft): Record<string, unknown> => {
    const { portfolio, ...rest } = asset
    return { ...rest, ...Object.fromEntries(Object.entries(portfolio ?? {}).map(([key, value]) => [`portfolio.${key}`, value])) }
  }
  const changed = (before: ForecastForm, after: ForecastForm): string[] => {
    const rest = Object.keys({ ...before, ...after }).filter((key) => key !== 'assets' && JSON.stringify(before[key as keyof ForecastForm]) !== JSON.stringify(after[key as keyof ForecastForm]))
    const assets = after.assets.flatMap((next) => {
      const old = before.assets.find((a) => a.id === next.id)
      if (!old) return ['new item']
      const [a, b] = [flat(old), flat(next)]
      return Object.keys({ ...a, ...b }).filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
    })
    return [...rest, ...assets].sort()
  }

  it.each<[string, ForecastForm, Record<string, string>, boolean?]>([
    [
      'a fixed rate',
      item({ growthKind: 'fixed', ratePct: 3 }),
      { amountKrw: AMOUNT, growthKind: '굴리는 방식이 고정 수익률 3%/년에서 포트폴리오로 바뀝니다. 고정 수익률은 더 쓰지 않습니다.', ...fresh },
    ],
    [
      'a fixed rate not typed yet',
      item({ growthKind: 'fixed' }),
      { amountKrw: AMOUNT, growthKind: '굴리는 방식이 고정 수익률(아직 안 적음)에서 포트폴리오로 바뀝니다.', ...fresh },
    ],
    [
      'a proxy ETF',
      item({ growthKind: 'proxy', proxyId: 'SPY' }),
      { amountKrw: AMOUNT, growthKind: '굴리는 방식이 대체 ETF SPY에서 포트폴리오로 바뀝니다. 대체 ETF는 더 쓰지 않습니다.', ...fresh },
    ],
    [
      'a proxy not chosen yet',
      item({ growthKind: 'proxy' }),
      { amountKrw: AMOUNT, growthKind: '굴리는 방식이 대체 ETF(아직 안 고름)에서 포트폴리오로 바뀝니다.', ...fresh },
    ],
    [
      'a fixed rate over a portfolio chosen earlier',
      item({ growthKind: 'fixed', ratePct: 3, portfolio: owned }),
      {
        amountKrw: AMOUNT,
        growthKind: '고정 수익률 3%/년에서 포트폴리오로 바뀝니다.',
        'portfolio.name': '전에 골라 둔 포트폴리오 「내 배분」(SPY 100% · 허용범위 ±5%p, 전체 복원)을 덮어씁니다.',
        'portfolio.weights': AFTER,
        'portfolio.bounds': LOST,
      },
    ],
    [
      'a proxy over a portfolio chosen earlier',
      item({ growthKind: 'proxy', proxyId: 'SPY', portfolio: owned }),
      {
        amountKrw: AMOUNT,
        growthKind: '굴리는 방식이 대체 ETF SPY에서 포트폴리오로 바뀝니다.',
        'portfolio.name': '전에 골라 둔 포트폴리오 「내 배분」(SPY 100% · 허용범위 ±5%p, 전체 복원)을 덮어씁니다.',
        'portfolio.weights': AFTER,
        'portfolio.bounds': LOST,
      },
    ],
    [
      'a portfolio with bounds',
      item({ portfolio: owned }),
      { amountKrw: AMOUNT, 'portfolio.name': '지금 비중 「내 배분」(SPY 100% · 허용범위 ±5%p, 전체 복원)을 덮어씁니다.', 'portfolio.weights': AFTER, 'portfolio.bounds': LOST },
    ],
    [
      'a portfolio not chosen yet',
      item({}),
      { amountKrw: AMOUNT, 'portfolio.name': '포트폴리오를 아직 고르지 않았습니다. 「계좌 보유 비중」', 'portfolio.weights': AFTER, 'portfolio.rebalance': NONE },
    ],
    [
      'no amount yet',
      item({ amountKrw: null }),
      { amountKrw: '「내 투자」의 지금 금액에 넣습니다.', ...fresh },
    ],
    [
      'no investment',
      { ...FULL_FORM, assets: [{ ...newAsset([], 'pension'), amountKrw: 5 }], surplusAssetId: null },
      { 'new item': `투자자산 항목을 새로 만들어 넣습니다. 포트폴리오 「계좌 보유 비중」(${AFTER} · 리밸런싱 없음)으로 굴립니다. 남는 돈(월 투자액까지)은 이 항목에 투자합니다.` },
    ],
    ['the amount alone, over a fixed rate', item({ growthKind: 'fixed', ratePct: 3 }), { amountKrw: AMOUNT }, false],
    ['the amount alone, over a portfolio with bounds', item({ portfolio: owned }), { amountKrw: AMOUNT }, false],
  ])('%s', (_name, form, sentences, take = true) => {
    const valuation = readValuation(made, CHOICES)
    if (valuation.kind !== 'ready' || valuation.weights.kind !== 'ready') throw new Error('the made account is not readable')
    const weights = take ? Object.fromEntries(valuation.weights.rows.map((r) => [r.assetId, r.weightPct])) : null
    const after = applyImport(form, { targetId: null, amountKrw: valuation.amountKrw, weights })
    expect(changed(form, after)).toEqual(Object.keys(sentences).sort())

    const text = read(
      renderToString(<ImportPreview account={made} status={running} form={form} planMonth="2000-01" choices={CHOICES} takeWeights={take} onCancel={() => {}} onConfirm={() => {}} />),
    )
    for (const [field, sentence] of Object.entries(sentences)) expect(text, field).toContain(sentence)
    // and nothing is said to change that does not
    if (!('growthKind' in sentences)) expect(text).not.toContain('바뀝니다')
    if (!('portfolio.bounds' in sentences)) expect(text).not.toContain('지워집니다')
  })

  const shown = (form: ForecastForm, take: boolean) =>
    read(renderToString(<ImportPreview account={made} status={running} form={form} planMonth="2000-01" choices={CHOICES} takeWeights={take} onCancel={() => {}} onConfirm={() => {}} />))
  const COUNTS = '지금까지 쓰지 않던 이 값을 이제 세금 계산에 씁니다.'

  it('says that a cost basis left unused until now counts again: a fixed rate, or an amount of 0', () => {
    const fixed = item({ growthKind: 'fixed', ratePct: 3, costBasisKrw: 4000 })
    expect(shown(fixed, true)).toContain(`지금 적은 취득가 합 ₩4,000은 그대로 둡니다. ${COUNTS}`)
    expect(shown(fixed, false)).not.toContain(COUNTS)
    const empty = item({ amountKrw: 0, costBasisKrw: 4000 })
    expect(shown(empty, false)).toContain(COUNTS)
    expect(shown(empty, true)).toContain(COUNTS)
    expect(shown(item({ costBasisKrw: 4000 }), true)).not.toContain(COUNTS)
    expect(shown({ ...fixed, tax: { ...fixed.tax, on: false } }, true)).not.toContain(COUNTS)
  })

  it('says nothing of bounds that hold no limit', () => {
    const form = item({ portfolio: { ...owned, bounds: { SPY: {} } } })
    expect(shown(form, true)).not.toContain('지워집니다')
  })
})

describe('the button', () => {
  const button = (link: Link) =>
    read(
      renderToString(<AccountImport link={link} visible form={FULL_FORM} planMonth="2026-11" saved={false} choices={CHOICES} onChange={() => {}} onLogin={() => {}} onSessionEnded={() => {}} />),
    )

  it('says a login is needed without a session', () => {
    expect(button('anon')).toBe('계좌에서 가져오기(로그인 필요)')
    expect(button('expired')).toBe('계좌에서 가져오기(로그인 필요)')
  })

  it('is the plain action with one, and shows nothing of the account before it is pressed', () => {
    expect(button('ready')).toBe('계좌에서 가져오기')
  })
})
