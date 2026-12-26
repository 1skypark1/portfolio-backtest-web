// The results below the first screen that answer "when": the success probability for every retirement age, and the
// milestone of 25 times a year's spending in investments (CONTRACT 10.12, 10.13).

import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import { HelpTip } from '../../components/HelpTip'
import type { FinancialIndependence, LifePlan, Probability } from '../../engine/forecastTypes'
import { sharePct } from '../../lib/format'
import type { ChartTheme } from '../../lib/theme'
import { arrivalText, earliestText, hasIndependenceBasis } from './resultModel'
import type { SearchView } from './useRetirementSearch'

const FI_HELP = [
  '투자자산(현금, 연금, 집은 빼고)이 그때 은퇴한다면 쓸 1년 지출의 정해 둔 배수에 처음 닿는 시점입니다. 소득은 빼지 않습니다.',
  '1년 지출에는 지출 항목과 함께 월세, 보유비용, 대출 상환이 듭니다.',
  '25배는 미국의 30년 은퇴를 기준으로 한 어림값이라 이른 은퇴에는 낙관적입니다.',
  '확률이 아니라 이정표입니다. 돈이 끝까지 버티는지는 성공 확률이 답합니다.',
]

const SEARCH_HELP = [
  '지금 나이부터 끝 나이 전까지 모든 나이를 은퇴 나이로 놓고, 같은 미래 경로로 끝까지 계산합니다.',
  '확률이 나이에 따라 늘기만 하는 것은 아닐 수 있어, 기준에 닿은 첫 나이를 말합니다. 그보다 늦은 나이가 기준에 못 미칠 수도 있습니다.',
  '기준에 닿았는지는 경로 수에서 오는 오차(95% 구간)를 보지 않고 확률만으로 정합니다.',
]

/** The error that comes from the number of paths (CONTRACT 10.11). */
const rangeText = (p: Probability): string => `${sharePct(p.low95, 1)}~${sharePct(p.high95, 1)}`
/** Two decimals: one would show 4,498 of 5,000 paths as "90.0%", which a threshold of 90 rejects. */
const ageRate = (p: Probability): string => sharePct(p.value, 2)
const rateText = (p: Probability): string => `${ageRate(p)} (${rangeText(p)})`

function searchTable(last: NonNullable<SearchView['last']>): ChartTable {
  return {
    columns: ['은퇴 나이', '입력한 가정', '95% 구간', '−2%p', '−2%p 95% 구간'],
    rows: last.main.byAge.map((candidate, i) => {
      const lowered = last.lowered.byAge[i]!.success
      return [`${candidate.age}세`, ageRate(candidate.success), rangeText(candidate.success), ageRate(lowered), rangeText(lowered)]
    }),
  }
}

function ageChart(last: NonNullable<SearchView['last']>, theme: ChartTheme): EChartsOption {
  const base = baseOption(theme)
  const [main, lowered] = [theme.series[0]!, theme.series[1]!]
  const ages = last.main.byAge.map((c) => `${c.age}세`)
  const percent = (v: number) => `${Math.round(v * 100)}%`
  return {
    ...base,
    grid: { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
    legend: { show: false },
    tooltip: {
      ...(base.tooltip as object),
      trigger: 'axis',
      axisPointer: crosshair(theme),
      formatter: (params: unknown) => {
        const index = (params as { dataIndex: number }[])[0]?.dataIndex
        if (index === undefined || !ages[index]) return ''
        return tooltipRows(
          `${ages[index]} 은퇴`,
          [
            { color: main, name: '입력한 가정', value: rateText(last.main.byAge[index]!.success) },
            { color: lowered, name: '−2%p', value: rateText(last.lowered.byAge[index]!.success) },
          ],
          theme,
        )
      },
    },
    xAxis: { type: 'category', boundaryGap: false, data: ages, ...timeAxisStyle(theme) },
    yAxis: { type: 'value', min: 0, max: 1, ...valueAxisStyle(theme), axisLabel: { ...valueAxisStyle(theme).axisLabel, formatter: percent } },
    series: [
      {
        id: 'main',
        name: '입력한 가정',
        type: 'line',
        symbol: 'none',
        data: last.main.byAge.map((c) => c.success.value),
        lineStyle: { color: main, width: 2 },
        itemStyle: { color: main },
        markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { type: 'dotted' }, data: [{ yAxis: last.main.thresholdPct / 100 }] },
      },
      { id: 'lowered', name: '−2%p', type: 'line', symbol: 'none', data: last.lowered.byAge.map((c) => c.success.value), lineStyle: { color: lowered, width: 2, type: 'dashed' }, itemStyle: { color: lowered } },
    ],
  } as EChartsOption
}

export function RetirementPanel({ search, theme }: { search: SearchView; theme: ChartTheme }) {
  const { last } = search
  const option = useMemo(() => (last ? ageChart(last, theme) : null), [last, theme])
  return (
    <div className="forecast-search" data-testid="forecast-search" data-stale={search.stale}>
      {search.error ? (
        <p className="field__problem" role="alert">
          {search.error}
        </p>
      ) : null}
      {last ? (
        <ChartFrame
          title="은퇴 나이별 성공 확률"
          testId="forecast-age-chart"
          option={option}
          height={220}
          explanation="세로축은 끝 나이까지 돈이 떨어지지 않은 경로의 비율입니다."
          shown={`실선 입력한 가정 · 점선 −2%p · 가로 점선 기준 ${last.main.thresholdPct}%`}
          table={searchTable(last)}
          exportName="전망-은퇴-나이"
        />
      ) : search.error ? null : (
        <p className="plate panel note" role="status">
          모든 은퇴 나이를 계산하는 중입니다.
        </p>
      )}
    </div>
  )
}

/** The milestone of the run on screen; it is not the answer to "can I retire". */
export function IndependencePanel({ fi, lowered, plan }: { fi: FinancialIndependence; lowered: FinancialIndependence; plan: LifePlan }) {
  const rows: [string, keyof FinancialIndependence][] = [
    ['25%', 'p25Step'],
    ['절반', 'p50Step'],
    ['75%', 'p75Step'],
  ]
  return (
    <section className="plate panel" aria-label="경제적 자유" data-testid="forecast-fi">
      <h2 className="panel__title">
        경제적 자유 이정표(연 지출의 {fi.multiple}배)
        <HelpTip title="경제적 자유" paragraphs={FI_HELP} />
      </h2>
      {hasIndependenceBasis(plan) ? (
        <div className="scroll-x" tabIndex={0} role="region" aria-label="경제적 자유 표">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">닿은 경로</th>
                <th scope="col">입력한 가정</th>
                <th scope="col">−2%p</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, key]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>{arrivalText(fi[key], plan)}</td>
                  <td>{arrivalText(lowered[key], plan)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="note" data-testid="forecast-fi-nobasis">
          은퇴 뒤에 나가는 지출이 없어 연 지출의 배수라는 기준이 없습니다. 은퇴 뒤의 지출을 적으면 언제 닿는지 봅니다.
        </p>
      )}
    </section>
  )
}

/** The first line of the answer: the earliest retirement age that reaches the threshold, and with 2 %p less. */
export function EarliestAge({ search, stale, basis }: { search: SearchView; stale: boolean; /** Says the threshold beside the age, where its "?" is the only other place. */ basis?: boolean }) {
  const { last } = search
  return (
    <div className="forecast-answer" data-testid="forecast-answer" data-stale={stale || search.stale}>
      <span className="read__name">은퇴 가능 시점</span>
      <HelpTip title="은퇴 가능 시점" paragraphs={[...(last ? [`성공 확률이 ${last.main.thresholdPct}% 이상인 가장 이른 은퇴 나이입니다.`] : []), ...SEARCH_HELP]} />
      <strong className="forecast-answer__value" data-testid="forecast-earliest">
        {search.error ? '계산하지 못했습니다' : last ? earliestText(last.main, last.plan.currentAge) : '찾는 중'}
        {basis && last && !search.error ? <span className="forecast-answer__basis"> · {last.main.thresholdPct}% 기준</span> : null}
      </strong>
      {/* The line holds its place while the answer is being found, so that the chart below does not move. */}
      <span className="forecast-read__detail" data-testid="forecast-earliest-lowered">
        {last && !search.error ? (
          <>
            −2%p {earliestText(last.lowered, last.plan.currentAge)}
            <span className="forecast-answer__bar"> · 기준 {last.main.thresholdPct}%</span>
          </>
        ) : (
          '\u00a0'
        )}
      </span>
    </div>
  )
}
