// The home beside the money: the share of the paths that could not pay for a purchase, and the net worth with the home
// next to the spendable assets without it (CONTRACT 10.9, 10.10). Figures only; which way to live is the owner's call.

import { HelpTip } from '../../components/HelpTip'
import type { ForecastResult, LifePlan } from '../../engine/forecastTypes'
import { compactAmount } from '../../lib/format'
import { buysHome, inUnit, shortfallText, type Unit } from './resultModel'

const HELP = [
  '자금 부족은 집을 사는 달에 현금과 꺼낼 수 있는 자산, 그달 소득을 다 써도 집값과 부대비용에서 대출을 뺀 돈이 모자란 경로입니다. 성공 확률에서는 실패로 셉니다.',
  '순자산은 현금과 모든 투자·연금자산, 보증금, 집값에서 대출 잔액을 뺀 값입니다. 쓸 수 있는 자산과 경제적 자유에는 집과 보증금이 들지 않습니다.',
  '돈이 떨어진 경로는 순자산도 0으로 셉니다. 두 줄은 각각의 가운데 값이라 서로 빼도 집값이 되지 않습니다.',
]

export function HousingPanel({ result, plan, unit }: { result: ForecastResult; plan: LifePlan; unit: Unit }) {
  if (!plan.housing) return null
  const { main, lowered } = result.base
  const points = [
    { label: '지금', row: main.rows[0]! },
    { label: `${plan.retirementAge}세`, row: main.rows.find((r) => r.ageMonths >= 12 * plan.retirementAge) ?? main.rows.at(-1)! },
    { label: `${plan.endAge}세`, row: main.rows.at(-1)! },
  ]
  return (
    <section className="plate panel" aria-label="집과 순자산" data-testid="forecast-housing">
      <h2 className="panel__title">
        집과 순자산({unit === 'real' ? '오늘 구매력' : '명목'})
        <HelpTip title="집과 순자산" paragraphs={HELP} />
      </h2>
      {buysHome(plan.housing) ? (
        <p className="note" data-testid="forecast-shortfall">
          자금 부족(집을 사는 달에 돈이 모자람): 경로의 <b>{shortfallText(main)}</b>. 기대수익률 −2%p에서는 {shortfallText(lowered)}.
        </p>
      ) : null}
      <div className="scroll-x" tabIndex={0} role="region" aria-label="집과 순자산 표">
        <table className="data-table forecast-flows">
          <thead>
            <tr>
              <th scope="col">나이</th>
              <th scope="col">쓸 수 있는 자산 가운데</th>
              <th scope="col">순자산 가운데(집·보증금 포함)</th>
            </tr>
          </thead>
          <tbody>
            {points.map(({ label, row }, i) => (
              <tr key={i}>
                <th scope="row">{label}</th>
                <td>{compactAmount(inUnit(row, row.spendableKrw.p50, unit), 'KRW')}</td>
                <td>{compactAmount(inUnit(row, row.netWorthKrw.p50, unit), 'KRW')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
