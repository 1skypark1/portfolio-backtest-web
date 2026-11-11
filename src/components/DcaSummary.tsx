// Keeps contributions from being read as returns: money put in, what it is worth, and the two return measures apart.

import { useStore } from '../state/store'
import { pct, signedPct } from '../lib/format'
import { seriesColorVar } from '../lib/palette'
import { HelpTip } from './HelpTip'
import { useRun } from './RunContext'

export function DcaSummary() {
  const { state } = useStore()
  const { view, money } = useRun()
  const { results, conversion } = view
  if (results.length === 0) return null
  const slotOf = new Map(state.portfolios.map((p) => [p.id, p.colorSlot]))

  // Without contributions the invested amount is the initial amount, so there is nothing to separate (V10).
  if (conversion.monthlyAmount <= 0) return null
  return (
    <section className="plate panel" aria-labelledby="dca-title" data-testid="dca-summary" data-mode="dca">
      <div className="title-tip">
        <h2 className="panel__title" id="dca-title">적립식 요약</h2>
        <HelpTip
          title="적립식 요약"
          paragraphs={[
            '평가액이 늘어난 데는 넣은 돈도 포함됩니다. TWR은 납입 시점과 무관한 포트폴리오 자체의 연 수익률이고, MWR은 언제 얼마를 넣었는지까지 반영한 내 돈의 연 수익률(XIRR)입니다.',
          ]}
        />
      </div>
      {/* With real returns on, the principal is not the sum paid in: a limit on reading the table, so it stays on the screen. */}
      {state.settings.real ? <p className="note">투자원금, 평가액, 평가손익은 모두 시작일 물가 기준으로 환산한 값이라 투자원금이 실제 납입 합계와 다릅니다.</p> : null}
      <div className="scroll-x" tabIndex={0} role="region" aria-label="적립식 요약">
        <table className="data-table data-table--sticky">
          <thead>
            <tr>
              <th scope="col">포트폴리오</th>
              <th scope="col">투자원금</th>
              <th scope="col">평가액</th>
              <th scope="col">평가손익</th>
              <th scope="col">TWR 연율</th>
              <th scope="col">MWR 연율</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.portfolioId}>
                <th scope="row">
                  <span className="series-dot" style={{ background: seriesColorVar(slotOf.get(r.portfolioId) ?? 0) }} aria-hidden="true" />
                  {r.portfolioName}
                </th>
                <td>{money.full(r.invested)}</td>
                <td>{money.full(r.finalValue)}</td>
                <td>{money.full(r.finalValue - r.invested)}</td>
                <td>{signedPct(r.metrics.cagr)}</td>
                <td title={r.metrics.mwr === null ? '납입과 평가액으로는 내부수익률의 근이 없습니다.' : undefined}>{r.metrics.mwr === null ? pct(null) : signedPct(r.metrics.mwr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
