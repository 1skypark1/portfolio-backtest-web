// The korea tax estimate (taxMode 'korea', M3): by year, the moving-average numbers the path uses next to the FIFO
// reference columns, with the withholding estimate. Everything here is an estimate and says so before anything else.

import { MISSING } from '../lib/format'
import { seriesColorVar } from '../lib/palette'
import { BASIS_CLIPPED_NOTE, FIFO_NOTE, KRW_NOTE, WITHHOLDING_LIMIT_NOTE, WITHHOLDING_NOTE, krwText, taxAssumptions, taxTotals } from '../lib/taxEstimate'
import { useStore } from '../state/store'
import { HelpTip } from './HelpTip'
import { useRun } from './RunContext'

/** A value the engine may leave out: a missing FIFO column is "없음", never a 0 that would read as a real result. */
const optional = (value: number | undefined, refundMark = false): string => (value === undefined ? MISSING : krwText(value, refundMark))

export function TaxEstimatePanel() {
  const { state } = useStore()
  const { view } = useRun()
  const { results } = view
  const active = results.find((r) => r.portfolioId === state.ui.activePortfolioId) ?? results[0] ?? null
  const estimate = active?.taxEstimate
  if (!active || !estimate) return null
  const draft = state.portfolios.find((p) => p.id === active.portfolioId)
  const totals = taxTotals(estimate)
  const others = results.filter((r) => r.taxEstimate && r.portfolioId !== active.portfolioId).length

  return (
    <section className="plate panel tax" aria-labelledby="tax-title" data-testid="tax-estimate">
      <header className="results__head">
        <div className="title-tip">
          <h2 className="panel__title" id="tax-title">
            <span className="series-dot" style={{ background: seriesColorVar(draft?.colorSlot ?? 0) }} aria-hidden="true" />
            세금 추정 <span className="tax__badge" data-testid="tax-badge">추정</span>
          </h2>
          <HelpTip
            title="세금 추정"
            paragraphs={[
              '세금이 음수인 칸은 환급입니다. 손실 매도로 같은 해 이미 낸 세금이 줄면 돌려받은 것으로 계산하며, 한 해의 세금 합은 그 해 연말 세액과 같습니다.',
              FIFO_NOTE,
            ]}
          />
        </div>
        <p className="results__period">{active.portfolioName}</p>
      </header>
      <p className="tax__lead" data-testid="tax-lead">
        <strong>추정입니다.</strong> 한국 양도소득세를 단순하게 따라 한 값이라 실제 신고 세액과 다릅니다. 양도세율 {estimate.ratePct}%, 연 공제 {krwText(estimate.deductionKrw)}, 분배금 원천징수 {estimate.withholdingPct}%로 계산했습니다.
      </p>
      {/* A limit on how to read every figure below (nominal won, no inflation adjustment): it stays on the screen. */}
      <p className="note">{KRW_NOTE}</p>

      <div className="scroll-x" tabIndex={0} role="region" aria-label="연도별 세금 추정">
        <table className="data-table data-table--sticky tax__table" data-testid="tax-table">
          <caption className="visually-hidden">{active.portfolioName}의 연도별 세금 추정(명목 원화)</caption>
          <thead>
            <tr className="tax__group">
              <td />
              <th scope="colgroup" colSpan={3}>
                이동평균 (평가액 경로에 반영)
              </th>
              <th scope="colgroup" colSpan={2}>
                선입선출 (참고)
              </th>
              <th scope="colgroup" colSpan={2}>
                분배금
              </th>
            </tr>
            <tr>
              <th scope="col">연도</th>
              <th scope="col">실현손익</th>
              <th scope="col">과세표준</th>
              <th scope="col">세금</th>
              <th scope="col">실현손익</th>
              <th scope="col">세금</th>
              <th scope="col">받은 분배금</th>
              <th scope="col">원천징수 추정</th>
            </tr>
          </thead>
          <tbody>
            {estimate.byYear.map((row) => (
              <tr key={row.year} data-testid="tax-row">
                <th scope="row">{row.year}</th>
                <td>{krwText(row.realizedGainKrw)}</td>
                <td>{krwText(row.taxableKrw)}</td>
                <td>{krwText(row.taxKrw, true)}</td>
                <td>{optional(row.fifoRealizedGainKrw)}</td>
                <td>{optional(row.fifoTaxKrw, true)}</td>
                <td>{krwText(row.dividendKrw)}</td>
                <td>{krwText(row.withholdingKrw)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-testid="tax-total">
              <th scope="row">합계</th>
              <td>{krwText(totals.realizedGainKrw)}</td>
              <td>{krwText(totals.taxableKrw)}</td>
              <td>{krwText(estimate.total.taxKrw, true)}</td>
              <td>{totals.fifoRealizedGainKrw === null ? MISSING : krwText(totals.fifoRealizedGainKrw)}</td>
              <td>{optional(estimate.total.fifoTaxKrw, true)}</td>
              <td>{krwText(totals.dividendKrw)}</td>
              <td>{krwText(estimate.total.withholdingKrw)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <dl className="tax__unrealized" data-testid="tax-unrealized">
        <dt>종료일 미실현손익 (자산 평가액 − 남은 취득가, 청산세 없음)</dt>
        <dd>
          이동평균 {krwText(estimate.unrealizedGainKrw.movingAverage)} · 선입선출 {optional(estimate.unrealizedGainKrw.fifo)}
        </dd>
      </dl>

      <p className="note tax__warn" data-testid="tax-withholding-note">
        {WITHHOLDING_NOTE}. {WITHHOLDING_LIMIT_NOTE}
      </p>
      {estimate.basisClipped ? (
        <p className="note tax__warn" data-testid="tax-basis-clipped">
          {BASIS_CLIPPED_NOTE}
        </p>
      ) : null}
      {others > 0 ? <p className="note">다른 포트폴리오 {others}개의 추정도 있습니다. 구성이나 비교 표에서 포트폴리오를 고르면 바뀝니다.</p> : null}

      <h3 className="subsection-title">추정의 가정</h3>
      <ul className="tax__assumptions" data-testid="tax-assumptions">
        {taxAssumptions(estimate).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  )
}
