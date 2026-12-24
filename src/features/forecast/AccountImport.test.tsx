// What the preview of 계좌에서 가져오기 says (issue #139), rendered from the example answers. Every value is made up.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { readers, type Account, type Status } from '../../api/gateway'
import { screenText } from '../../test-support/screenText'
import { rawExamples } from '../../test-support/gatewayExamples'
import { AccountImport, ImportPreview } from './AccountImport'
import { newAsset, type ForecastForm } from './planModel'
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
    expect(text).toContain('달러 현금 $10.00는 이 금액에 들어 있고, 원화 현금 ₩100.00은 들어 있지 않습니다.')
    expect(text).toContain('「취득가 합」은 직접 넣으세요')
    expect(text).toContain('지금 적은 취득가 합 ₩111,111,111은 그대로 둡니다.')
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
