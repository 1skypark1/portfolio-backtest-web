// The estimated tax paid over the whole plan (CONTRACT 10.10 item 5), and what it does not cover (10.19). Explanations and
// the official sources of the default rates sit behind "?"; the facts that change how to read the numbers stay visible.

import { HelpTip } from '../../components/HelpTip'
import type { ForecastResult, LifePlan, TaxPaid } from '../../engine/forecastTypes'
import { compactAmount } from '../../lib/format'
import type { Unit } from './resultModel'
import { StatusIcon } from '../../components/controls'

export const TAX_HELP = [
  '기본공제, 지방소득세, 연금 원천징수 조문은 2026-12-24에 국가법령정보센터의 현행 조문(시행 2026-07-01)으로 확인했습니다. 양도 22%는 실험실이 쓰는 값이고, 분배금 원천징수 15%는 한미 조세조약의 일반 세율입니다. 모두 고칠 수 있습니다.',
  '해외 주식·ETF 양도차익: 이동평균 원가, 한 해 안에서 통산(손실은 다음 해로 넘기지 않음), 기본공제 250만원(소득세법 제103조 제1항 제2호), 22%(지방소득세 2% 포함, 지방세법 제103조의3 제1항 제12호 나목). 실험실의 한국 세제 추정과 같은 식입니다.',
  '연금계좌에서 연금으로 받을 때: 70세 미만 5%, 70~79세 4%, 80세 이상 3%(소득세법 제129조 제1항 제5호의2)에 지방소득세 10%(지방세법 제103조의13 제1항)를 더해 5.5%, 4.4%, 3.3%입니다. 세율은 하나만 쓰므로 가장 높은 5.5%가 기본입니다.',
  '그 연금소득이 한 해 1,500만원 이하면 분리과세로 끝나고(소득세법 제14조 제3항 제9호 다목), 넘으면 종합과세나 15%(지방소득세를 더하면 16.5%)를 고릅니다(제64조의4). 퇴직금을 연금으로 받는 몫은 세율이 다릅니다(제129조 제1항 제5호의3).',
  '분배금 원천징수(기본 15%)는 분배가 있는 달에 경로에서 뺍니다. 연금 안의 분배에도 같이 뺍니다. 고정 수익률 자산과 현금은 세후 금리를 적으므로 세금이 없습니다.',
  '세금은 판 달에 내고(실제 신고·납부는 다음 해 5월), 첫 해의 공제는 전액 남아 있다고 봅니다.',
]

/** What the tax estimate leaves out; these stay visible. */
const NOT_COUNTED = [
  '금융소득종합과세와 건강보험료는 계산하지 않습니다. 지출 항목으로 직접 넣을 수 있습니다.',
  '연금 세율은 하나만 씁니다. 실제로는 나이에 따라 낮아지고, 연금소득이 한 해 1,500만원을 넘으면 종합과세나 16.5%를 골라야 하며(소득세법 제14조 제3항 제9호 다목, 제64조의4), 퇴직금을 연금으로 받는 몫은 세율이 다릅니다(제129조 제1항 제5호의3).',
  '연금 납입의 세액공제와 과세 제외분, 세법 변경은 계산하지 않습니다. 세무 자문이 아닙니다.',
  '분배금은 다시 산 뒤 팔아 쓰는 것으로 계산해, 배당을 그대로 쓰는 것보다 양도세가 조금 많게 나옵니다. 세금은 판 달에 내고(실제는 다음 해 5월), 첫 해의 공제는 전액 남아 있다고 봅니다.',
  '분배금 원천징수를 경로에서 뺍니다. 표시만 하는 실험실의 세금 추정과 다릅니다.',
]

const ROWS: readonly [keyof TaxPaid, string][] = [
  ['withholdingKrw', '분배금 원천징수'],
  ['capitalGainsTaxKrw', '양도세'],
  ['pensionTaxKrw', '연금 인출세'],
  ['totalKrw', '합계'],
]

interface Props {
  result: ForecastResult
  plan: LifePlan
  unit: Unit
}

export function TaxPanel({ result, plan, unit }: Props) {
  const { main, lowered } = result.base
  if (!main.tax || !lowered.tax) return null
  const money = (value: number) => `${compactAmount(value, 'KRW')}원`
  const total = main.tax[unit].totalKrw
  const assumed = result.base.warnings.find((w) => w.code === 'cost_basis_assumed')
  return (
    <section className="plate panel" aria-label="낸 세금(추정)" data-testid="forecast-tax">
      <h2 className="panel__title">
        낸 세금(추정, {unit === 'real' ? '오늘 구매력' : '명목'})
        <HelpTip title="세금 추정" paragraphs={TAX_HELP} />
      </h2>
      <div className="scroll-x" tabIndex={0} role="region" aria-label="낸 세금 표">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">{plan.endAge}세까지 합</th>
              <th scope="col">입력한 가정</th>
              <th scope="col">−2%p</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(([key, label]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{money(main.tax![unit][key].p50)}</td>
                <td>{money(lowered.tax![unit][key].p50)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note" data-testid="forecast-tax-range">
        경로별 합의 가운데 값이라 세 가지를 더해도 합계와 다를 수 있습니다. 합계의 하위 5%~상위 5%: {money(total.p5)}~{money(total.p95)}
      </p>
      {assumed ? (
        <p className="note forecast-warning" data-testid="forecast-tax-basis">
          <StatusIcon kind="warning" /> {assumed.message}
        </p>
      ) : null}
      <ul className="note forecast-limits">
        {NOT_COUNTED.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  )
}
