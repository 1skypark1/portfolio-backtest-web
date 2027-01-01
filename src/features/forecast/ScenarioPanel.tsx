// The base plan beside its scenarios: when retirement is possible, how likely the money lasts, and how far the spendable
// assets spread, each with its difference from the base plan (CONTRACT 10.8, 10.10). What changes how to read the numbers
// stays on screen; the rest is behind "?".

import { useMemo, type CSSProperties, type ReactNode } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import { StatusIcon } from '../../components/controls'
import { HelpTip } from '../../components/HelpTip'
import type { ForecastRun, Probability, ScenarioRun } from '../../engine/forecastTypes'
import { compactAmount, fullAmount, signedPct } from '../../lib/format'
import type { ChartTheme } from '../../lib/theme'
import { BAND_LABEL, type Unit, buysHome, earliestText, inUnit, intervalParts, plainError, probabilityText, shortfallText } from './resultModel'
import { stayText } from './housingModel'
import { ageDifferenceText, amountDifferenceText, betterThanBaseNotice, crashText, CUSTOM_CRASH_NOTE, fxEffects, lastRow, pointsText, scenarioColumns } from './scenarioModel'
import type { ComparedAges, ComparisonView } from './forecastSession'

const HELP = [
  '기본 계획과 모든 시나리오는 같은 미래 경로를 씁니다. 폭락은 정한 나이의 달부터 그 기간의 달을 덮어쓰고, 그 앞뒤는 기본 계획과 같습니다.',
  '역사 구간은 그 기간의 실제 월간 수익률과 분배를 모든 ETF(초단기 국채 SGOV 포함)에 씁니다. 기대수익률 조정은 그 달에 걸지 않습니다. 환율을 “변화 없음”으로 두면 그 달의 원/달러 변화를 뺍니다.',
  '직접 정한 하락률은 원화 총수익 기준이고 환율을 더하지 않습니다. 초단기 국채(SGOV), 고정 수익률 자산, 현금에는 적용하지 않습니다.',
  '기본 계획에서 바꾼 것만 담으므로 기본 계획을 고치면 시나리오도 따라옵니다. 거주 방식을 바꾼 시나리오의 사는 곳은 따라오지 않습니다.',
]

const CONDITION = '폭락 시나리오는 “그 시점에 반드시 온다면”이라는 조건입니다. 기본 계획의 미래 경로에도 폭락이 이미 들어 있습니다.'

interface Column {
  key: string
  name: string
  /** `null` for a scenario that could not be computed. */
  run: ScenarioRun | null
}

const END_BANDS = ['p5', 'p50', 'p95'] as const

const amountAt = (run: ForecastRun, key: 'p5' | 'p50' | 'p95', unit: Unit): number => {
  const row = lastRow(run)
  return inUnit(row, row.spendableKrw[key], unit)
}

const netWorthAt = (run: ForecastRun, unit: Unit): number => {
  const row = lastRow(run)
  return inUnit(row, row.netWorthKrw.p50, unit)
}

/** What a run without retirement ages says in their place. */
const NO_AGE: Record<ComparedAges, string> = { found: '—', computing: '찾는 중', failed: '계산 못함', unavailable: '—' }

/** A comparison with figures to draw. */
type Figures = Extract<ComparisonView, { state: 'current' | 'stale' }>

interface PanelProps {
  view: ComparisonView
  unit: Unit
  theme: ChartTheme
}

export function ScenarioPanel({ view, unit, theme }: PanelProps) {
  const { last } = view
  const error = view.state === 'current' || view.state === 'stale' || view.state === 'failed' ? view.error : null
  const blocked = (
    <p className="note" role="status" data-testid="forecast-scenarios-blocked">
      기본 계획을 먼저 고쳐야 시나리오를 비교합니다.
    </p>
  )
  return (
    <section className="plate panel forecast-scenarios" aria-label="시나리오 비교" data-testid="forecast-scenarios" data-stale={view.state !== 'current' && view.state !== 'none'} data-searched={last?.searched ?? false}>
      <h2 className="panel__title">
        시나리오 비교
        <HelpTip title="시나리오" paragraphs={HELP} />
      </h2>
      {last?.scenarios.some((s) => s.changes.crash) ?? true ? (
        <p className="note" data-testid="forecast-scenario-condition">
          {CONDITION}
        </p>
      ) : null}
      {error !== null ? (
        <p className="field__problem" role="alert">
          {plainError(error)}
        </p>
      ) : null}
      {view.state === 'none' ? (
        <p className="note" role="status" data-testid="forecast-scenarios-incomplete">
          비교할 시나리오가 없습니다. 입력 화면에서 시나리오의 값을 마저 적거나 바꿀 것을 켜면 비교합니다.
        </p>
      ) : view.state === 'current' || view.state === 'stale' ? (
        <>
          {view.blocked ? blocked : null}
          <Comparison view={view} unit={unit} theme={theme} />
        </>
      ) : view.state === 'blocked' ? (
        blocked
      ) : view.state === 'computing' ? (
        <p className="note" role="status" data-testid="forecast-scenarios-computing">
          시나리오를 계산하는 중입니다.
        </p>
      ) : null}
    </section>
  )
}

/** The interval of `intervalText` with each figure kept whole: a narrow column breaks between them, never inside one. */
function Interval({ of }: { of: Probability }) {
  const [label, low, high] = intervalParts(of)
  return (
    <>
      {label}
      <span className="forecast-cell__figure">{low}</span>
      <wbr />
      <span className="forecast-cell__figure">{high}</span>
    </>
  )
}

function Comparison({ view, unit, theme }: PanelProps & { view: Figures }) {
  const { last, ages } = view
  const { result, plan } = last
  const base = result.base
  const asked = scenarioColumns(result, last.scenarios)
  const columns: Column[] = [
    { key: 'base', name: '기본 계획', run: base },
    ...asked.map(({ scenario, outcome }) => ({ key: scenario.id, name: scenario.name || '시나리오', run: outcome.status === 'ok' ? outcome : null })),
  ]
  const money = (value: number) => compactAmount(value, 'KRW')
  const homesOf = [plan.housing, ...asked.map(({ scenario }) => scenario.changes.housing)]
  const homes = homesOf.some((h) => h !== undefined)
  const failed = asked.filter(({ outcome }) => outcome.status === 'failure').map(({ scenario }) => scenario.name || '시나리오')
  const purchases = homesOf.some(buysHome)

  /** A row of the table; the base plan has no difference from itself. */
  const row = (label: string, value: (run: ScenarioRun) => string, detail: (run: ScenarioRun) => readonly ReactNode[], testId: string) => (
    <tr role="row" data-testid={testId}>
      <th scope="row" role="rowheader">
        {label}
      </th>
      {columns.map((column) => (
        <td key={column.key} role="cell">
          {column.run ? value(column.run) : '—'}
          {column.run
            ? detail(column.run).map((line, i) => (
                <span key={i} className="forecast-cell__sub">
                  {line}
                </span>
              ))
            : null}
        </td>
      ))}
    </tr>
  )
  const probabilityRow = (key: 'main' | 'lowered', label: string) =>
    row(
      label,
      (run) => probabilityText(run[key].success),
      // every probability with the error from the number of paths
      (run) => [...(run === base ? [] : [`기본과 ${pointsText(run[key].success.value, base[key].success.value)}`]), <Interval key="interval" of={run[key].success} />],
      `forecast-compare-success-${key}`,
    )
  const ageRow = (key: 'main' | 'lowered', label: string) =>
    row(
      label,
      (run) => (run[key].retirement ? earliestText(run[key].retirement!, plan.currentAge) : NO_AGE[ages]),
      (run) => [run === base || !run[key].retirement || !base[key].retirement ? '\u00a0' : ageDifferenceText(run[key].retirement!.earliestAge, base[key].retirement!.earliestAge)],
      `forecast-compare-age-${key}`,
    )

  return (
    <>
      {asked.map(({ scenario }) => (
        <p key={scenario.id} className="note" data-testid={`forecast-scenario-what-${scenario.id}`}>
          <b>{scenario.name || '시나리오'}</b> —{' '}
          {[
            scenario.changes.crash ? crashText(scenario.changes.crash) : null,
            scenario.changes.housing ? `사는 곳: ${scenario.changes.housing.stays.map(stayText).join(' → ')}` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          {scenario.changes.crash?.at === 'retirement' && plan.retirementAge >= plan.endAge
            ? '. 끝 나이까지 은퇴하지 않는 인생 계획이라 성공 확률과 금액에는 이 폭락이 오지 않습니다. 은퇴 가능 시점은 은퇴 나이를 옮겨 찾으므로 폭락이 들어갑니다.'
            : ''}
        </p>
      ))}
      <div className="scroll-x" tabIndex={0} role="region" aria-label="시나리오 비교 표">
        <table className="data-table forecast-compare" role="table" data-testid="forecast-compare" style={{ '--compare-columns': columns.length } as CSSProperties}>
          <thead role="rowgroup">
            <tr role="row">
              <th scope="col" role="columnheader">
                항목
              </th>
              {columns.map((column) => (
                <th key={column.key} scope="col" role="columnheader">
                  {column.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {probabilityRow('main', '성공 확률')}
            {probabilityRow('lowered', '성공 확률(−2%p)')}
            {ageRow('main', '은퇴 가능 시점')}
            {ageRow('lowered', '은퇴 가능 시점(−2%p)')}
            {END_BANDS.map((band) => (
              <tr key={band} role="row" data-testid={`forecast-compare-end-${band}`}>
                <th scope="row" role="rowheader">
                  {plan.endAge}세 {BAND_LABEL[band]}
                </th>
                {columns.map((column) => (
                  <td key={column.key} role="cell">
                    {column.run ? money(amountAt(column.run.main, band, unit)) : '—'}
                    {column.run && column.run !== base ? <span className="forecast-cell__sub">{amountDifferenceText(amountAt(column.run.main, band, unit), amountAt(base.main, band, unit))}</span> : null}
                  </td>
                ))}
              </tr>
            ))}
            {homes ? (
              <tr role="row" data-testid="forecast-compare-networth">
                <th scope="row" role="rowheader">{plan.endAge}세 순자산 가운데(집 포함)</th>
                {columns.map((column) => (
                  <td key={column.key} role="cell">
                    {column.run ? money(netWorthAt(column.run.main, unit)) : '—'}
                    {column.run && column.run !== base ? <span className="forecast-cell__sub">{amountDifferenceText(netWorthAt(column.run.main, unit), netWorthAt(base.main, unit))}</span> : null}
                  </td>
                ))}
              </tr>
            ) : null}
            {purchases ? row('자금 부족', (run) => shortfallText(run.main), (run) => [`−2%p ${shortfallText(run.lowered)}`], 'forecast-compare-shortfall') : null}
          </tbody>
        </table>
      </div>
      <p className="note">
        {plan.endAge}세 금액은 {homes ? '순자산 줄을 빼고 ' : ''}쓸 수 있는 자산({unit === 'real' ? '오늘 구매력' : '명목'} 원)입니다.
      </p>
      {failed.length > 0 ? (
        <p className="forecast-read__problem" role="alert" data-testid="forecast-scenario-failures">
          <StatusIcon kind="critical" /> {failed.join(', ')}: 계산하지 못했습니다.{view.state === 'stale' ? '' : ' 이유는 “입력”의 시나리오 카드에 있습니다.'}
        </p>
      ) : null}
      {asked.map(({ scenario, outcome }) => {
        if (outcome.status === 'failure') return null
        const better = betterThanBaseNotice(base, outcome, scenario)
        return better === null ? null : (
          <p key={scenario.id} className="note forecast-warning" data-testid={`forecast-scenario-better-${scenario.id}`}>
            <StatusIcon kind="warning" /> {scenario.name}: {better}
          </p>
        )
      })}
      {asked.some(({ scenario }) => scenario.changes.crash?.kind === 'custom') ? (
        <p className="note" data-testid="forecast-scenario-custom-note">
          {CUSTOM_CRASH_NOTE}
        </p>
      ) : null}
      {asked.map(({ scenario, outcome }) => {
        const crash = scenario.changes.crash
        if (outcome.status !== 'ok' || !outcome.crash || crash?.kind !== 'historical') return null
        return (
          <div key={scenario.id} data-testid={`forecast-crash-${scenario.id}`}>
            <h3 className="forecast-crash__title">{scenario.name}: 이 구간의 수익률</h3>
            <p className="note">
              원/달러 {signedPct(outcome.crash.fxChange, 1)}. 환율 효과는 원화 수익률에서 달러 수익률을 뺀 값이고, 양수면 원화 약세가 손실을 줄였다는 뜻입니다.
              {crash.fx === 'flat' ? ' 이 시나리오는 환율 변화를 넣지 않았지만, 표의 원화 값은 실제 환율로 낸 것입니다.' : ''}
            </p>
            {outcome.crash.assets.length === 0 ? (
              <p className="note">ETF 자산이 없어 구간 수익률이 없습니다.</p>
            ) : (
              <div className="scroll-x" tabIndex={0} role="region" aria-label={`${scenario.name} 구간 수익률 표`}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">자산</th>
                      <th scope="col">달러</th>
                      <th scope="col">원화</th>
                      <th scope="col">환율 효과</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fxEffects(outcome.crash).map((asset) => (
                      <tr key={asset.assetId}>
                        <th scope="row">{asset.assetId}</th>
                        <td>{signedPct(asset.usdReturn, 1)}</td>
                        <td>{signedPct(asset.krwReturn, 1)}</td>
                        <td>{`${signedPct(asset.effect, 1)}p`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )
      })}
      <SpendableChart columns={columns.filter((c): c is Column & { run: ScenarioRun } => c.run !== null)} unit={unit} theme={theme} />
    </>
  )
}

function SpendableChart({ columns, unit, theme }: { columns: (Column & { run: ScenarioRun })[]; unit: Unit; theme: ChartTheme }) {
  const { option, table } = useMemo(() => comparisonChart(columns, unit, theme), [columns, unit, theme])
  return (
    <ChartFrame
      title="나이별 쓸 수 있는 자산 비교"
      testId="forecast-compare-chart"
      option={option}
      height={240}
      explanation="실선은 경로의 가운데 값, 점선은 하위 5% 값입니다. 색은 기본 계획과 시나리오를 구분합니다."
      shown={columns.map((c) => c.name).join(' · ')}
      table={table}
      exportName="전망-시나리오"
    />
  )
}

function comparisonChart(columns: (Column & { run: ScenarioRun })[], unit: Unit, theme: ChartTheme): { option: EChartsOption; table: ChartTable } {
  const base = baseOption(theme)
  const rows = columns[0]!.run.main.rows
  const ages = rows.map((row) => (row.step === 0 ? '지금' : `${Math.floor(row.ageMonths / 12)}세`))
  const value = (run: ScenarioRun, i: number, band: 'p5' | 'p50' | 'p95') => {
    const row = run.main.rows[i]!
    return inUnit(row, row.spendableKrw[band], unit)
  }
  const series = columns.flatMap((column, c) => {
    const color = theme.series[c]!
    return END_BANDS.slice(0, 2).map((band) => ({
      id: `${column.key}-${band}`,
      name: `${column.name} ${BAND_LABEL[band]}`,
      type: 'line' as const,
      symbol: 'none',
      data: rows.map((_, i) => value(column.run, i, band)),
      lineStyle: { color, width: 2, type: band === 'p5' ? ('dashed' as const) : ('solid' as const) },
      itemStyle: { color },
    }))
  })
  const option = {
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
          ages[index],
          columns.flatMap((column, c) =>
            END_BANDS.slice(0, 2).map((band) => ({ color: theme.series[c]!, name: `${column.name} ${BAND_LABEL[band]}`, value: fullAmount(value(column.run, index, band), 'KRW') })),
          ),
          theme,
        )
      },
    },
    xAxis: { type: 'category', boundaryGap: false, data: ages, ...timeAxisStyle(theme) },
    yAxis: { type: 'value', ...valueAxisStyle(theme), axisLabel: { ...valueAxisStyle(theme).axisLabel, hideOverlap: true, formatter: (v: number) => compactAmount(v, 'KRW') } },
    series,
  } as EChartsOption
  const table: ChartTable = {
    columns: ['나이', ...columns.flatMap((c) => END_BANDS.map((band) => `${c.name} ${BAND_LABEL[band]}`))],
    rows: rows.map((_, i) => [ages[i]!, ...columns.flatMap((c) => END_BANDS.map((band) => compactAmount(value(c.run, i, band), 'KRW')))]),
  }
  return { option, table }
}
