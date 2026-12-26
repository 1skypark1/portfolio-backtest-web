// When money comes in and goes out (CONTRACT 10.14): the next twelve months, and every calendar year after them. Both
// tables keep to four columns, with two amounts to a cell, so that they fit a narrow pane without scrolling sideways.

import { useState } from 'react'
import { HelpTip } from '../../components/HelpTip'
import type { ForecastResult, LifePlan, NextMonth, YearRow } from '../../engine/forecastTypes'
import { compactAmount } from '../../lib/format'
import { coverageText, dividendTotal, dividendWindow, MARK_LABEL, PENSION_LEFT_OUT, pensionDividends, shownYears, unknownDividendNames } from './cashflowModel'
import type { Unit } from './resultModel'

const NEXT_HELP = [
  '배당은 재료의 마지막 12개월에 실제로 있었던 분배를, 같은 달끼리 맞춰 지금 보유액에 대입한 값입니다. 주식 수, 가격, 환율이 지금 그대로라고 봅니다. 뽑은 미래 경로와 기대수익률 조정은 배당을 바꾸지 않습니다.',
  '원천징수 뒤는 세금 설정의 분배금 원천징수율을 뺀 값입니다. 세금을 끄면 세전과 같습니다.',
  '분배가 없는 달과 분배가 없는 ETF는 0입니다. 고정 수익률 자산처럼 알 수 없는 것은 0으로 세지 않습니다.',
]

const YEARS_HELP = [
  '소득, 지출은 입력한 대로의 금액입니다. 돈이 떨어진 경로가 있어도 바뀌지 않습니다.',
  '주택을 넣으면 지출에 월세와 보유비용이 들고, 대출 상환(“대출”)과 보증금·집값으로 오간 돈(“집”)은 따로 적습니다. “집”이 음수면 돌려받은 돈입니다.',
  '배당(원천징수 뒤), 꺼낸 돈(투자자산과 연금에서 판 세전 금액, 현금과 리밸런싱은 제외), 세금은 경로마다 그 해의 합을 낸 뒤의 가운데 값입니다. 돈이 떨어진 경로는 떨어진 달부터 0으로 셉니다.',
  '덮는 비율은 배당을 지출로 나눈 값입니다. 대출 상환은 나누는 지출에 넣지 않습니다(경제적 자유의 연 지출에는 넣습니다).',
]

const money = (value: number) => compactAmount(value, 'KRW')

/** Loan payments and buying or selling a home, on their own lines; neither exists without a home in the plan. */
function Extras({ loanKrw, housingOneOffKrw }: { loanKrw: number; housingOneOffKrw: number }) {
  return (
    <>
      {loanKrw !== 0 ? <span className="forecast-cell__sub">대출 {money(loanKrw)}</span> : null}
      {housingOneOffKrw !== 0 ? <span className="forecast-cell__sub">집 {money(housingOneOffKrw)}</span> : null}
    </>
  )
}

type Pension = ReturnType<typeof pensionDividends>

function NextRow({ month, pension }: { month: NextMonth; pension: Pension }) {
  const dividend = dividendTotal(month)
  return (
    <tr>
      <th scope="row">{month.month.slice(2)}</th>
      <td>
        {pension === 'all' ? '—' : dividend ? money(dividend.grossKrw) : '모름'}
        <span className="forecast-cell__sub">{pension === 'all' ? PENSION_LEFT_OUT : dividend ? `뒤 ${money(dividend.netKrw)}${dividend.partial ? ' · 일부 모름' : ''}` : '\u00a0'}</span>
      </td>
      <td>{money(month.incomeKrw)}</td>
      <td>
        {money(month.spendingKrw)}
        <Extras {...month} />
      </td>
    </tr>
  )
}

function YearLine({ row, unit, pension }: { row: YearRow; unit: Unit; pension: Pension }) {
  const flows = row[unit]
  return (
    <tr data-testid={`forecast-year-${row.year}`}>
      <th scope="row">
        {row.year}
        {row.months < 12 ? <span className="forecast-cell__sub">{row.months}개월</span> : null}
        {row.marks.map((mark) => (
          <span key={mark} className="forecast-cell__mark">
            {MARK_LABEL[mark]}
          </span>
        ))}
        {row.failedPaths > 0 ? <span className="forecast-cell__sub">떨어진 경로 {row.failedPaths.toLocaleString('ko-KR')}</span> : null}
      </th>
      <td>
        {money(flows.incomeKrw)}
        <span className="forecast-cell__sub">{money(flows.spendingKrw)}</span>
        <Extras {...flows} />
      </td>
      <td>
        {/* an investment that starts at nothing can still grow into one that pays */}
        {pension === 'all' && !flows.dividendKrw ? '—' : flows.dividendKrw === null ? '모름' : money(flows.dividendKrw)}
        <span className="forecast-cell__sub">{coverageText(row, pension)}</span>
      </td>
      <td>
        {money(flows.withdrawalKrw)}
        <span className="forecast-cell__sub">{money(flows.taxKrw)}</span>
      </td>
    </tr>
  )
}

interface Props {
  result: ForecastResult
  plan: LifePlan
  unit: Unit
}

export function CashflowPanels({ result, plan, unit }: Props) {
  const [all, setAll] = useState(false)
  const { next12 } = result.base
  const { years } = result.base.main
  if (!next12 || !years) return null
  const unknown = unknownDividendNames(plan.assets, next12)
  const shown = shownYears(years, all)
  const pension = pensionDividends(plan.assets)
  return (
    <>
      <section className="plate panel" aria-label="앞으로 12개월" data-testid="forecast-next12">
        <h2 className="panel__title">
          앞으로 {next12.length}개월(명목)
          <HelpTip title="앞으로의 배당" paragraphs={NEXT_HELP} />
        </h2>
        <p className="note" data-testid="forecast-next12-window">
          {dividendWindow(result.material)}의 분배가 지금 보유액에 그대로 되풀이된다고 봅니다.
        </p>
        <div className="scroll-x" tabIndex={0} role="region" aria-label="앞으로 12개월 표">
          <table className="data-table forecast-flows">
            <thead>
              <tr>
                <th scope="col">달</th>
                <th scope="col">배당(세전·원천징수 뒤)</th>
                <th scope="col">소득</th>
                <th scope="col">지출</th>
              </tr>
            </thead>
            <tbody>
              {next12.map((month) => (
                <NextRow key={month.step} month={month} pension={pension} />
              ))}
            </tbody>
          </table>
        </div>
        {pension !== null ? (
          <p className="note" data-testid="forecast-pension-dividends">
            배당은 투자자산의 것만 셉니다. 연금 안 ETF의 분배는 「앞으로 12개월」과 「해마다 현금흐름」에 넣지 않았습니다.
          </p>
        ) : null}
        {unknown.length > 0 ? (
          <p className="note" data-testid="forecast-next12-unknown">
            배당을 알 수 없는 자산: {unknown.join(', ')}. 합계에 넣지 않았습니다.
          </p>
        ) : null}
      </section>

      <section className="plate panel" aria-label="해마다 현금흐름" data-testid="forecast-years">
        <h2 className="panel__title">
          해마다 현금흐름({unit === 'real' ? '오늘 구매력' : '명목'}, 입력한 가정)
          <HelpTip title="해마다 현금흐름" paragraphs={YEARS_HELP} />
        </h2>
        <div className="scroll-x" tabIndex={0} role="region" aria-label="해마다 현금흐름 표">
          <table className="data-table forecast-flows">
            <thead>
              <tr>
                <th scope="col">해</th>
                <th scope="col">소득 / 지출</th>
                <th scope="col">배당 / 덮음</th>
                <th scope="col">꺼냄 / 세금(추정)</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <YearLine key={row.year} row={row} unit={unit} pension={pension} />
              ))}
            </tbody>
          </table>
        </div>
        {years.length > shownYears(years, false).length ? (
          <button type="button" className="btn btn--quiet" aria-expanded={all} data-testid="forecast-years-all" onClick={() => setAll((v) => !v)}>
            {all ? '줄여 보기' : `모든 해 보기(${years.length}년)`}
          </button>
        ) : null}
        <p className="note">배당, 꺼낸 돈, 세금은 가운데 값이라 항목끼리 더하거나 빼도 합계와 맞지 않을 수 있습니다. 돈이 떨어진 경로가 있는 해는 소득·지출과 기준이 다릅니다.</p>
        {years.some((y) => y.dividendPartial) ? (
          <p className="note" data-testid="forecast-years-partial">
            고정 수익률 자산의 배당은 알 수 없어 빠졌습니다. ETF의 배당만 셉니다.
          </p>
        ) : null}
      </section>
    </>
  )
}
