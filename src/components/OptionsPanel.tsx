// Amounts, currency, and calculation options, with the currency conversion written out in full.

import { compactAmount, fullAmount, fxRate, plain } from '../lib/format'
import { useStore } from '../state/store'
import type { Currency } from '../state/types'
import type { ContributionPolicy, TaxMode } from '../state/types'
import { NumberField, Segmented, SelectField, Switch } from './controls'
import { useRun } from './RunContext'

const CURRENCY_OPTIONS: readonly { id: Currency; label: string }[] = [
  { id: 'KRW', label: '원' },
  { id: 'USD', label: '달러' },
]

const CONTRIBUTION_OPTIONS: readonly { id: ContributionPolicy; label: string }[] = [
  { id: 'target', label: '목표 비중대로 나눠 사기' },
  { id: 'shortfall', label: '목표에 모자란 종목부터 사기' },
]

const TAX_MODE_OPTIONS: readonly { id: TaxMode; label: string }[] = [
  { id: 'simple', label: '단순 모델(평균단가, 공제 없음)' },
  { id: 'korea', label: '한국 세제(추정)' },
]

/** A typing slip beyond this is refused with a message instead of running as a real amount. */
const MAX_AMOUNT = 1_000_000_000_000

type Conversion = ReturnType<typeof useRun>['view']['conversion']

/** What the currency settings mean for the numbers, for the "?" beside 「환율 변동 반영」 (#42): the basis, and why the switch may be off. */
function fxHelp(c: Conversion): string[] {
  let basis: string
  if (c.displayCurrency === 'USD') {
    basis = '달러 기준으로 표시합니다. 수익률과 위험 지표는 모두 달러 수익률입니다.'
  } else if (c.fxApplied) {
    basis = '원화 기준입니다. 환율 변동을 반영해 원화 투자자가 실제로 겪는 평가액과 수익률을 보여 줍니다.'
  } else {
    basis = '시작일 환율로 고정해 원화로 바꿔 보여 줍니다. 수익률과 위험 지표는 달러 수익률과 같고 환율 변동은 들어가지 않습니다.'
  }
  return [
    basis,
    ...(c.monthlyAmount > 0 && c.fxApplied ? ['월 납입금은 시작일 환율로 정한 달러 고정액입니다. 그래서 원화 납입액은 그달 환율에 따라 달라지고, 투자원금도 그 금액으로 합산합니다.'] : []),
    ...(c.displayCurrency === 'USD' ? ['달러 표시에는 환율 변동이 없습니다. 원화 표시로 바꾸면 켤 수 있습니다.'] : []),
  ]
}

/** Shows the arithmetic: what was typed, the rate and date, and what the engine received. */
function ConversionReadout() {
  const { view } = useRun()
  const c = view.conversion
  const monthly = c.monthlyAmount > 0
  return (
    <div className="conversion" data-testid="conversion">
      <dl className="conversion__rows">
        <div>
          <dt>{c.startDate || '시작일'} 환율</dt>
          <dd>{fxRate(c.fxStart)}</dd>
        </div>
        <div>
          <dt>초기금</dt>
          <dd>
            {fullAmount(c.initialAmount, c.inputCurrency)}
            {c.inputCurrency === 'KRW' ? ` = ${fullAmount(c.initialUsd, 'USD')}` : c.fxStart !== null ? ` = ${fullAmount(c.initialUsd * c.fxStart, 'KRW')}` : ''}
          </dd>
        </div>
        {monthly ? (
          <div>
            <dt>월 납입금</dt>
            <dd>
              {fullAmount(c.monthlyAmount, c.inputCurrency)}
              {c.inputCurrency === 'KRW' ? ` = ${fullAmount(c.monthlyUsd, 'USD')}` : c.fxStart !== null ? ` = ${fullAmount(c.monthlyUsd * c.fxStart, 'KRW')}` : ''}
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  )
}

export function OptionsPanel() {
  const { state, dispatch } = useStore()
  const { settings } = state
  const set = (patch: Partial<typeof settings>): void => dispatch({ type: 'setSettings', patch })
  const { view } = useRun()
  const usdDisplay = settings.displayCurrency === 'USD'
  const korea = settings.taxMode === 'korea'

  return (
    <section className="plate panel" aria-labelledby="options-title" data-testid="options-panel">
      <h2 className="panel__title" id="options-title">
        금액과 계산 조건
      </h2>

      <div className="field-pair field-pair--amount">
        <NumberField label="초기 투자금" value={settings.initialAmount} max={MAX_AMOUNT} grouped suffix={settings.inputCurrency === 'KRW' ? '원' : '달러'} onCommit={(initialAmount) => set({ initialAmount })} testId="initial-amount" />
        <NumberField
          label="월 납입금"
          value={settings.monthlyAmount}
          max={MAX_AMOUNT}
          grouped
          suffix={settings.inputCurrency === 'KRW' ? '원' : '달러'}
          onCommit={(monthlyAmount) => set({ monthlyAmount })}
          testId="monthly-amount"
          help={settings.monthlyAmount <= 0 ? { title: '월 납입금', paragraphs: ['월 납입금을 넣으면 투자원금, 평가액, TWR, MWR을 나눠 보여 주는 적립식 요약이 결과 맨 위에 생깁니다.'] } : undefined}
        />
      </div>
      <p className="note amount-hint">
        {compactAmount(settings.initialAmount, settings.inputCurrency)}
        {settings.monthlyAmount > 0 ? `, 매월 ${compactAmount(settings.monthlyAmount, settings.inputCurrency)}` : ', 납입 없음'}
      </p>
      <div className="field-pair">
        <Segmented label="입력 통화" value={settings.inputCurrency} options={CURRENCY_OPTIONS} onChange={(inputCurrency) => set({ inputCurrency })} testId="input-currency" />
        <Segmented label="표시 통화" value={settings.displayCurrency} options={CURRENCY_OPTIONS} onChange={(displayCurrency) => set({ displayCurrency })} testId="display-currency" />
      </div>
      <Switch
        label="환율 변동 반영"
        checked={settings.fxApplied && !usdDisplay}
        disabled={usdDisplay}
        onChange={(fxApplied) => set({ fxApplied })}
        testId="fx-applied"
        help={{ title: '환율 변동 반영', paragraphs: fxHelp(view.conversion) }}
      />
      <ConversionReadout />
      <SelectField
        label="월 납입 방식"
        value={settings.contributionPolicy}
        options={CONTRIBUTION_OPTIONS}
        onChange={(contributionPolicy) => set({ contributionPolicy })}
        testId="contribution-policy"
        help={
          settings.contributionPolicy === 'shortfall'
            ? {
                title: '월 납입 방식',
                paragraphs: [`월 납입금으로 목표 비중에 가장 모자란 종목부터 사서 매도 없이 목표에 다가갑니다. 이미 목표를 넘은 종목은 사지 않을 뿐 팔지 않습니다. ${settings.monthlyAmount <= 0 ? '월 납입금이 0이면 달라지는 것이 없습니다.' : ''}`.trim()],
              }
            : undefined
        }
      />

      <div className="panel__rule" />

      <Switch label="분배금 재투자" checked={settings.reinvestDistributions} onChange={(reinvestDistributions) => set({ reinvestDistributions })} testId="reinvest" help={settings.reinvestDistributions ? undefined : { title: '분배금 재투자', paragraphs: ['분배금은 수익률 0인 현금으로 쌓였다가 리밸런싱 때 편입됩니다.'] }} />
      <Switch label="실질 수익률(물가 차감)" checked={settings.real} onChange={(real) => set({ real })} testId="real" help={settings.real ? { title: '실질 수익률', paragraphs: ['미국 CPI로 시작일 물가 기준으로 환산합니다. 원화 표시에서도 물가는 미국 기준입니다.'] } : undefined} />
      <SelectField label="세금 방식" value={settings.taxMode} options={TAX_MODE_OPTIONS} onChange={(mode) => dispatch({ type: 'setTaxMode', mode })} testId="tax-mode" />
      <div className="field-trio">
        <NumberField label="수수료" value={settings.feeBps} max={5000} decimals={2} suffix="bp" onCommit={(feeBps) => set({ feeBps })} testId="fee-bps" />
        <NumberField label="슬리피지" value={settings.slippageBps} max={5000} decimals={2} suffix="bp" onCommit={(slippageBps) => set({ slippageBps })} testId="slippage-bps" />
        <NumberField label={korea ? '양도세율' : '세율'} value={settings.taxRatePct} max={99} decimals={2} suffix="%" onCommit={(taxRatePct) => set({ taxRatePct })} testId="tax-rate" />
      </div>
      {korea ? (
        <div className="field-pair" data-testid="korea-fields">
          <NumberField label="연 기본공제" value={settings.taxDeductionKrw} max={MAX_AMOUNT} grouped suffix="원" onCommit={(taxDeductionKrw) => set({ taxDeductionKrw })} testId="tax-deduction" />
          <NumberField label="분배금 원천징수" value={settings.dividendWithholdingPct} max={99.99} decimals={2} suffix="%" onCommit={(dividendWithholdingPct) => set({ dividendWithholdingPct })} testId="dividend-withholding" />
        </div>
      ) : null}
      <p className="note">
        {settings.feeBps + settings.slippageBps > 0 ? `거래금액의 ${plain((settings.feeBps + settings.slippageBps) / 100, 2)}%를 비용으로 뺍니다. ` : '거래비용 0으로 계산합니다. '}
        {korea
          ? `한국 세제는 추정입니다. 매도 차익을 원화 이동평균 원가와 거래일 환율로 재고, 한 해 안에서 종목을 통산해 공제 ${plain(settings.taxDeductionKrw)}원을 뺀 뒤 ${plain(settings.taxRatePct, 2)}%를 매기며, 양도일에 냅니다. 손실 매도는 같은 해 이미 낸 세금을 돌려받는 것으로 계산합니다. 분배금 원천징수는 표시용 추정이라 평가액에 넣지 않습니다. 환율이 빈 구간은 계산하지 못합니다. 세무 자문이 아닙니다.`
          : settings.taxRatePct > 0
            ? '세금은 단순화 모델입니다. 매도 차익에 평균단가로 즉시 과세하고, 공제와 손익 상계, 최종 청산세는 없습니다.'
            : '세금은 제외했습니다. 세율을 넣으면 매도 차익에만 매기는 단순화 모델로 계산합니다.'}
      </p>
    </section>
  )
}
