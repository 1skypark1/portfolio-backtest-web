// The "?" beside a control's name or a chart's title (#42): the explanation is not in the markup until the "?" is pressed, the "?" is a button
// named "<what it explains> 설명", and what stays on the screen (a fact about what is drawn, the caption for a screen reader) still is.
// Server rendering shows the closed state; opening, Esc and the focus are checked in the browser (e2e/help-tips.spec.ts).

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChartFrame } from './charts/ChartFrame'
import { NumberField, Segmented, SelectField, Switch } from './controls'

const help = { title: '이름', paragraphs: ['설명 문장입니다.'] }

describe('a control with a "?"', () => {
  it.each([
    ['NumberField', <NumberField key="n" label="월 납입금" value={0} onCommit={() => {}} help={help} />],
    ['SelectField', <SelectField key="s" label="방식" value="a" options={[{ id: 'a', label: 'A' }]} onChange={() => {}} help={help} />],
    ['Segmented', <Segmented key="g" label="통화" value="a" options={[{ id: 'a', label: 'A' }]} onChange={() => {}} help={help} />],
    ['Switch', <Switch key="w" label="재투자" checked onChange={() => {}} help={help} />],
  ])('%s keeps the explanation out of the markup and shows a button named after it', (_name, element) => {
    const html = renderToString(element)
    expect(html).toContain('aria-label="이름 설명"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('설명 문장입니다.')
  })

  it('shows no "?" without help, and none beside a hidden label', () => {
    expect(renderToString(<NumberField label="월 납입금" value={0} onCommit={() => {}} />)).not.toContain('tip__btn')
    expect(renderToString(<NumberField label="월 납입금" hideLabel value={0} onCommit={() => {}} help={help} />)).not.toContain('tip__btn')
    expect(renderToString(<Segmented label="통화" hideLabel value="a" options={[{ id: 'a', label: 'A' }]} onChange={() => {}} help={help} />)).not.toContain('tip__btn')
  })

  it('keeps a note that is a fact or a warning on the screen', () => {
    expect(renderToString(<Switch label="재투자" checked onChange={() => {}} note="지금 꺼 둔 이유입니다." help={help} />)).toContain('지금 꺼 둔 이유입니다.')
  })
})

describe('a chart frame', () => {
  const frame = (props: { compact?: boolean; shown?: string; more?: string[] }) =>
    renderToString(<ChartFrame title="연도별 수익률" explanation="달력연도별 수익률입니다." option={null} {...props} />)

  it('opens the explanation from a "?" beside the title, not as a line under it', () => {
    const html = frame({ more: ['더 읽는 법입니다.'] })
    expect(html).toContain('aria-label="연도별 수익률 설명"')
    expect(html).not.toContain('달력연도별 수익률입니다.')
    expect(html).not.toContain('더 읽는 법입니다.')
  })

  it('keeps a fact about what is drawn on the screen', () => {
    expect(frame({ shown: '지금 보여 주는 포트폴리오: A' })).toContain('지금 보여 주는 포트폴리오: A')
  })

  it('leaves the pinned display as it was: the explanation stays in its disclosure and there is no "?"', () => {
    const html = frame({ compact: true })
    expect(html).not.toContain('tip__btn')
    expect(html).toContain('달력연도별 수익률입니다.')
  })
})
