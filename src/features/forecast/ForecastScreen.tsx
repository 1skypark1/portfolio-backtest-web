// The 전망 tab: the life plan's incomes, expenses and assets, and what the resampled history says about them. The frame
// is the lab's (a display that stays put, panel keys, a panel and the results), and so is the data: the tab opens the
// dataset the lab already reads. The plan is never put in the browser's storage, the address or a share link. It lives in
// memory until the page is closed, and leaves only when the owner saves it to the gateway or exports it to a file
// (planSync.ts, SaveBar.tsx).

import { useCallback, useMemo, useState, type ComponentType } from 'react'
import './forecast.css'
import { AccountImport } from './AccountImport'
import type { LoadedData, LoadResult } from '../../data/loadData'
import { prefersLog } from '../../components/charts/dataZones'
import { HelpTip } from '../../components/HelpTip'
import { MissingDataScreen } from '../../components/MissingDataScreen'
import { Segmented, StatusIcon } from '../../components/controls'
import { DataFreshness } from '../../components/shell/DataFreshness'
import { StaleDataWarning } from '../../components/shell/DataUpdateNotice'
import { GearIcon } from '../../components/shell/icons'
import { BREAKPOINTS } from '../../components/shell/useAppWidth'
import { UnavailableScreen } from '../../components/UnavailableScreen'
import { UnreachedScreen, type Again } from '../../components/Unreached'
import { useTheme, type ChartTheme } from '../../lib/theme'
import type { LabPortfolios } from '../../state/types'
import { CashflowPanels } from './CashflowPanels'
import { ForecastChart, forecastTable } from './ForecastChart'
import { Inputs, type FieldErrors } from './ForecastInputs'
import { HousingPanel } from './HousingPanel'
import { buildPlan, failureKey, monthOf, moveToMonth, stayName, type ForecastForm, type PlanState } from './planModel'
import { isSaved, type SyncEvent, type SyncState } from './planSync'
import { SaveBar } from './SaveBar'
import { ScenarioPanel } from './ScenarioPanel'
import { chartPoints, chartSeries, intervalText, logAxis, materialText, nothingToLower, objectParticle, plainError, probabilityText, spyAnnualReturn, BAND_KEYS, type ChartPoint, type ChartView, type LogAxis, type Scale, type Unit } from './resultModel'
import { compactAmount, sharePct } from '../../lib/format'
import { EarliestAge, IndependencePanel, RetirementPanel } from './RetirementPanel'
import { TaxPanel } from './TaxPanel'
import { useForecast, type ForecastView } from './useForecast'
import { useRetirementSearch, type SearchView } from './useRetirementSearch'
import { useSavedPlan } from './useSavedPlan'
import { useScenarios, type ScenarioView } from './useScenarios'

interface Props {
  load: LoadResult | null
  again: Again
  onLoaded(data: LoadedData): void
  lab: LabPortfolios | null
  appWidth: number
  onOpenSettings(): void
  /** Whether the tab is the one on screen: the saved plan is read again each time it is shown. */
  visible: boolean
  /** Opens the screen that logs in. */
  onLogin(): void
  /** Draws the plan and its result in place of the wide screen (the phone's, #162). */
  screen?: ComponentType<PlanViewProps>
}

/** What a screen of the forecast draws from: the plan and its save state, and what was computed for it. */
export interface PlanViewProps {
  data: LoadedData
  saved: SyncState
  send(event: SyncEvent): void
  planState: PlanState
  view: ForecastView
  search: SearchView
  /** The current month, 'YYYY-MM'. */
  month: string
  onChange(update: (form: ForecastForm) => Partial<ForecastForm>): void
  onLogin(): void
}

export function ForecastScreen({ load, again, onLoaded, ...rest }: Props) {
  if (!load) {
    return (
      <div className="splash" role="status">
        데이터를 읽는 중입니다.
      </div>
    )
  }
  if (load.status === 'unavailable') return <UnavailableScreen kind={load.kind} message={load.message} />
  if (load.status === 'unreached') return <UnreachedScreen again={again} />
  if (load.status === 'missing') return <MissingDataScreen baseUrl={load.baseUrl} problems={load.problems} invalid={load.invalid} onLoaded={onLoaded} />
  return <Workbench data={load.data} {...rest} />
}

const UNITS: readonly { id: Unit; label: string }[] = [
  { id: 'real', label: '오늘 구매력' },
  { id: 'nominal', label: '명목' },
]

const VIEWS: readonly { id: ChartView; label: string }[] = [
  { id: 'spendable', label: '쓸 수 있는 자산' },
  { id: 'investment', label: '투자자산·원금' },
]

const SCALES: readonly { id: Scale; label: string }[] = [
  { id: 'log', label: '로그' },
  { id: 'linear', label: '선형' },
]

const LEGEND: Record<ChartView, string> = {
  spendable: '선 가운데 · 띠 25~75%, 5~95% · 점선 −2%p',
  investment: '선 가운데 · 띠 25~75%, 5~95% · 점선 투자 원금',
}

const PANELS = [
  { id: 'input', label: '입력' },
  { id: 'result', label: '결과' },
] as const

type PanelId = (typeof PANELS)[number]['id']

function Workbench({ data, lab, appWidth, onOpenSettings, visible, onLogin, screen: Screen }: Omit<Props, 'load' | 'again' | 'onLoaded'> & { data: LoadedData }) {
  const { state: saved, send } = useSavedPlan(visible)
  const { form, generation } = saved
  // Read on every render: the tab stays mounted, and an app left open over a month end must not keep the old month.
  const month = monthOf(new Date())
  // A saved or imported plan keeps the month its amounts are the values of.
  const asOf = form.asOf ?? month
  const [unit, setUnit] = useState<Unit>('real')
  const [panel, setPanel] = useState<PanelId>('input')
  const [chartView, setChartView] = useState<ChartView>('spendable')
  const [chosenScale, setChosenScale] = useState<Scale | null>(null)
  // Which emptied fields report their blankness; a plan loaded over the form starts again.
  const [emptied, setEmptied] = useState<{ generation: number; keys: ReadonlySet<string> }>({ generation: 0, keys: new Set() })
  const touched: ReadonlySet<string> = emptied.generation === generation ? emptied.keys : new Set()
  const setTouched = (change: (keys: ReadonlySet<string>) => ReadonlySet<string>) => setEmptied({ generation, keys: change(touched) })
  const { chartTheme, displayTheme } = useTheme()
  const choices = useMemo(() => Object.keys(data.dataset.assets).map((id) => ({ id, ticker: data.manifest.assets[id]?.ticker ?? id })), [data])
  const recheck = useCallback(() => send({ type: 'check' }), [send])
  const changeForm = (patch: Partial<ForecastForm> | ((form: ForecastForm) => Partial<ForecastForm>)) =>
    send({ type: 'edit', update: (previous) => ({ ...previous, ...(typeof patch === 'function' ? patch(previous) : patch) }) })
  const planState = useMemo(() => buildPlan(form, asOf), [form, asOf])
  const plan = planState.status === 'ready' ? planState.plan : null
  const view = useForecast(data.dataset, plan, saved.wipes)
  // Searched once the forecast has answered this very plan, so the first result never waits for it.
  const answered = view.last !== null && !view.stale && !view.computing && view.failure === null
  const search = useRetirementSearch(data.dataset, plan, answered, saved.wipes)
  // The scenarios follow the base plan: their figures after its first result, their retirement ages after its search.
  const scenarios = planState.status === 'ready' ? planState.scenarios : null
  const compared = useScenarios(data.dataset, plan, scenarios, answered, answered && search.last !== null && !search.stale, saved.wipes)
  const result = view.last?.result ?? null
  const points = useMemo(() => (result ? chartPoints(result, unit) : []), [result, unit])
  // Log once the values differ by enough to flatten the early decades, unless the owner chose.
  const scale: Scale = chosenScale ?? (prefersLog(points.map((p) => [...BAND_KEYS.map((k) => chartSeries(p, chartView).bands[k])])) ? 'log' : 'linear')
  const axis: LogAxis | null = useMemo(() => (scale === 'log' ? logAxis(points, chartView) : null), [points, chartView, scale])

  const failedAt = view.failure ? failureKey(view.failure.path, form) : null
  const errors: FieldErrors = {
    of: (key) =>
      planState.invalid[key] ??
      (view.last !== null || touched.has(key) ? planState.blank[key] : undefined) ??
      (key === failedAt ? view.failure!.message : null),
    touch: (key) => setTouched((previous) => (previous.has(key) ? previous : new Set(previous).add(key))),
    scenario: (id) => {
      const at = compared.last?.scenarios.findIndex((s) => s.id === id) ?? -1
      const outcome = at < 0 || compared.stale ? undefined : compared.last!.result.scenarios[at]
      if (outcome?.status !== 'failure') return null
      // a scenario has up to ten homes: the message alone does not say which one
      const home = /housing\.stays\[(\d+)\]/.exec(outcome.path ?? '')
      return home ? `${stayName(Number(home[1]))}: ${outcome.message}` : outcome.message
    },
    forget: (prefix) => setTouched((previous) => new Set([...previous].filter((key) => !key.startsWith(prefix)))),
  }
  // Why there is no drawing. A reason the readout already gives is not said twice.
  const emptyMessage = planState.status === 'incomplete' ? '입력을 모두 채우면 범위 차트가 나옵니다.' : null

  const sideBySide = appWidth >= BREAKPOINTS.wide
  const onPanelKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next: PanelId = event.key === 'Home' ? 'input' : event.key === 'End' ? 'result' : panel === 'input' ? 'result' : 'input'
    setPanel(next)
    document.getElementById(`fc-key-${next}`)?.focus()
  }

  if (Screen) return <Screen data={data} saved={saved} send={send} planState={planState} view={view} search={search} month={month} onChange={changeForm} onLogin={onLogin} />

  return (
    <div
      className="lab forecast"
      data-folded={!sideBySide && panel === 'result'}
      data-stale={view.stale}
      data-computing={view.computing}
      data-elapsed-ms={view.elapsedMs === null ? undefined : Math.round(view.elapsedMs)}
      data-testid="forecast"
    >
      <h1 className="visually-hidden">전망</h1>
      <section className="display" data-surface="dark" aria-label="전망 결과" data-testid="forecast-display">
        {data.origin === 'served' ? <StaleDataWarning generatedAt={data.manifest.generatedAt} /> : null}
        <div className="display__bar">
          <DataFreshness data={data} />
          <button type="button" className="display__gear" onClick={onOpenSettings} aria-label="설정 열기">
            <GearIcon />
          </button>
        </div>
        <div className="display__fixed" data-stale={view.stale}>
          <Readout planState={planState} view={view} search={search} month={month} />
        </div>
        <div className="display__charts" data-stale={view.stale}>
          <div className="display__chartbar">
            <Segmented<Unit> label="금액 단위" hideLabel value={unit} options={UNITS} onChange={setUnit} testId="forecast-unit" />
            <select className="select forecast-viewpick" aria-label="차트 내용" value={chartView} data-testid="forecast-view" onChange={(e) => setChartView(e.currentTarget.value as ChartView)}>
              {VIEWS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
            <Segmented<Scale> label="세로 눈금" hideLabel value={scale} options={SCALES} onChange={setChosenScale} testId="forecast-scale" />
            <p className="forecast-legend" data-testid="forecast-legend">
              {LEGEND[chartView]}
            </p>
          </div>
          <div className="display-charts">
            <ForecastChart points={points} view={chartView} axis={axis} unit={unit} theme={displayTheme} emptyMessage={emptyMessage} />
          </div>
          {axis?.clippedFrom ? (
            <p className="forecast-clipped" data-testid="forecast-clipped">
              {axis.clippedFrom}부터 {compactAmount(axis.min, 'KRW')} 아래(0원 포함)는 그리지 않습니다.
            </p>
          ) : null}
        </div>
      </section>

      {/* Side by side the inputs are the one panel beside the display: it has a heading, and tabs only where there are two. */}
      {sideBySide ? (
        <div className="panelbar" data-testid="forecast-panelbar">
          <h2 className="panelbar__title" id="fc-title-input">
            입력
          </h2>
        </div>
      ) : (
        <div className="panelbar" role="tablist" aria-label="전망 패널" data-testid="forecast-panelbar" onKeyDown={onPanelKey}>
          {PANELS.map((key) => (
            <button
              key={key.id}
              type="button"
              role="tab"
              id={`fc-key-${key.id}`}
              aria-selected={panel === key.id}
              tabIndex={panel === key.id ? 0 : -1}
              aria-controls={`fc-panel-${key.id}`}
              className="key"
              data-p={key.id === 'result' ? 'res' : key.id}
              onClick={() => setPanel(key.id)}
            >
              {key.label}
            </button>
          ))}
        </div>
      )}

      <div className="panels" hidden={!sideBySide && panel === 'result'}>
        <div className="panel-pane panel-pane--forecast" role={sideBySide ? 'region' : 'tabpanel'} id="fc-panel-input" aria-labelledby={sideBySide ? 'fc-title-input' : 'fc-key-input'}>
          {/* a confirm left open and a file picked before the session ended do not outlive it */}
          <SaveBar key={`save-${saved.wipes}`} state={saved} send={send} onLogin={onLogin} />
          {form.asOf !== null && form.asOf !== month ? (
            <section className="plate panel" aria-label="기준 달" data-testid="forecast-asof">
              <p className="note">금액과 나이는 {form.asOf} 말 기준입니다.</p>
              <button type="button" className="btn" data-testid="fc-asof-move" onClick={() => send({ type: 'edit', update: (f) => moveToMonth(f, month) })}>
                이번 달 기준으로 바꾸기(나이만 옮깁니다)
              </button>
              {form.stays.length > 0 || form.scenarios.some((s) => s.stays !== null) ? (
                <p className="note" data-testid="forecast-asof-homes">
                  이사하는 나이와 대출의 남은 잔액·개월은 옮기지 않습니다. 이미 한 이사와 갚은 대출은 직접 고치세요.
                </p>
              ) : null}
            </section>
          ) : null}
          <Inputs
            // the fields keep the text being typed; a form replaced from outside starts them over
            key={generation}
            form={form}
            onChange={changeForm}
            errors={errors}
            lab={lab}
            choices={choices}
            crashRead={form.scenarios.length > 0 && view.last !== null && compared.last?.scenarios.some((s) => s.changes.crash) === true}
            accountImport={
              <AccountImport link={saved.link} visible={visible} form={form} planMonth={asOf} saved={isSaved(saved)} choices={choices} onChange={changeForm} onLogin={onLogin} onSessionEnded={recheck} />
            }
          />
        </div>
      </div>

      {sideBySide || panel === 'result' ? (
        <div className="lab-results" id="fc-panel-result" role={sideBySide ? undefined : 'tabpanel'} aria-labelledby={sideBySide ? undefined : 'fc-key-result'} data-testid="forecast-results">
          <div className="lab-results__in">
            <Details
              last={view.last}
              points={points}
              unit={unit}
              search={search}
              searchStale={view.stale}
              theme={chartTheme}
              compared={form.scenarios.length > 0 ? compared : null}
              // the base plan itself has to be put right before anything is compared with it
              baseBlocked={planState.status !== 'ready' || view.failure !== null || view.error !== null}
              spyReturn={view.last ? spyAnnualReturn(data.dataset, view.last.result.material) : null}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Why the plan on screen has no result of its own, or `null`. A card with a mark of its own asks for none here. */
export function forecastProblem(planState: PlanState, view: ForecastView, mark = true) {
  return view.error !== null ? (
    <p className="forecast-read__problem" role="alert" data-testid="forecast-error">
      {mark ? <StatusIcon kind="critical" /> : null} {plainError(view.error)}
    </p>
  ) : view.failure ? (
    <p className="forecast-read__problem" role="alert" data-testid="forecast-failure">
      {mark ? <StatusIcon kind="critical" /> : null} {view.failure.message}
    </p>
  ) : planState.status === 'invalid' ? (
    <p className="forecast-read__problem" role="alert" data-testid="forecast-invalid">
      {mark ? <StatusIcon kind="warning" /> : null} {planState.message}
    </p>
  ) : planState.status === 'incomplete' ? (
    <p className="read__none" data-testid="forecast-missing">
      {`${planState.missing.join(', ')}${objectParticle(planState.missing.at(-1) ?? '')} 채우면 계산합니다.`}
    </p>
  ) : null
}

export const SUCCESS_HELP = [
  '끝 나이가 되는 생일까지 매달 나갈 돈을 쓸 수 있는 자산과 소득으로 감당한 경로의 비율입니다.',
  '95% 구간은 경로 수(5,000개)에서 오는 오차만 담습니다. 자료가 짧거나 가정이 틀려서 생기는 오차는 들어 있지 않습니다.',
  '“기대수익률 −2%p” 값은 기대수익률 조정에서 2를 더 빼고(초단기 국채 SGOV 제외) 같은 경로로 다시 계산한 것입니다.',
]

function Readout({ planState, view, search, month }: { planState: PlanState; view: ForecastView; search: SearchView; month: string }) {
  const last = view.last
  // the figures and the chart's "지금" are of that month, which a phone on the results tab would not otherwise see
  const since = last && last.plan.asOf !== month ? `${last.plan.asOf} 말 기준 · ` : ''
  const problem = forecastProblem(planState, view)
  return (
    <div className="read forecast-read" data-testid="forecast-readout" aria-live="polite">
      {last ? <EarliestAge search={search} stale={view.stale} /> : null}
      <div className="read__who">
        <span className="read__name">{last ? `${last.plan.retirementAge}세 은퇴 때 ` : ''}돈이 떨어지지 않을 확률</span>
        <HelpTip title="성공 확률" paragraphs={SUCCESS_HELP} />
        {last ? (
          <span className="read__period" data-testid="forecast-period">
            {since}
            {view.computing ? '계산하는 중' : `${last.plan.endAge}세까지`}
          </span>
        ) : null}
      </div>
      {problem}
      {last ? (
        <dl className="read__cells forecast-read__cells">
          <div className="read__cell">
            <dt className="read__label">입력한 가정</dt>
            <dd className="read__value" data-testid="forecast-success">
              {probabilityText(last.result.base.main.success)}
            </dd>
            <dd className="forecast-read__detail">{intervalText(last.result.base.main.success)}</dd>
          </div>
          <div className="read__cell">
            <dt className="read__label">기대수익률 −2%p</dt>
            <dd className="read__value" data-testid="forecast-lowered">
              {probabilityText(last.result.base.lowered.success)}
            </dd>
            <dd className="forecast-read__detail">{intervalText(last.result.base.lowered.success)}</dd>
          </div>
        </dl>
      ) : problem ? null : (
        <p className="read__none" role="status" data-testid="forecast-computing">
          계산하는 중입니다.
        </p>
      )}
    </div>
  )
}

/** What the screen has to say about reading the numbers (CONTRACT 10.19); these stay visible. */
export const LIMITS = [
  '자료보다 나쁜 시장 환경은 만들지 못합니다. 30년이 넘는 경로에는 같은 달이 여러 번 나오고, 자료의 끝에서 처음으로 이어 뽑는 자리는 실제로 이어진 적이 없습니다.',
  '2000년대 초의 대체·합성 구간도 재료에 들어 있습니다. 2006년 이전 QLD는 합성이고 낙관적일 가능성이 높습니다.',
  '자료 기간의 평균 수익률과 원/달러의 평균 변화가 되풀이된다고 봅니다. 원화가 약해진 기간이면 그만큼 원화 수익률이 높게 나옵니다.',
  // shown with tax off too: neither is a tax the switch leaves out
  '금융소득종합과세와 건강보험료는 계산하지 않습니다. 지출 항목으로 직접 넣을 수 있습니다.',
  '12개월씩 끊어 뽑으므로 1년 넘게 이어진 하락은 통째로 되풀이되지 않습니다.',
  '−2%p 결과는 ETF의 수익률만 낮춥니다. 초단기 국채(SGOV), 고정 수익률, 현금은 낮추지 않으므로 비중이 크면 덜 나빠 보입니다.',
  '고정 수익률 자산과 현금은 오르내림이 없어 위험이 작게 보입니다.',
  '집값의 오르내림, 대출 규제, 집을 팔 때의 양도세와 중개비, 전세대출, 보증금을 돌려받지 못하는 경우는 계산하지 않습니다.',
  '거래비용, 호가 차이, 환전 비용은 계산하지 않습니다.',
  '경제적 자유의 25배는 미국의 30년 은퇴를 기준으로 한 어림값이라 이른 은퇴에는 낙관적입니다.',
]

/** The assumption in one figure (CONTRACT 10.19). Without a result to take it from, it is stated with its period. */
export const spyText = (material: { firstMonth: string; lastMonth: string } | null, annual: number | null): string =>
  material && annual !== null
    ? `재료 기간(${material.firstMonth}~${material.lastMonth})의 SPY 성과(연 약 ${sharePct(annual, 1)}, 달러)가 되풀이된다고 가정하는 셈입니다.`
    : 'SPY의 2000-02~2026-11 성과(연 약 8.1%, 달러)가 되풀이된다고 가정하는 셈입니다.'

export const METHOD = [
  '분배금은 받은 자산에 곧바로 재투자하고, 돈이 모자라면 팔아 씁니다. 리밸런싱은 월말에만 합니다.',
  '데이터가 갱신되면 뽑는 달이 달라져 같은 입력의 결과도 조금 바뀝니다.',
]

interface DetailsProps {
  last: ForecastView['last']
  points: readonly ChartPoint[]
  unit: Unit
  search: SearchView
  searchStale: boolean
  theme: ChartTheme
  compared: ScenarioView | null
  baseBlocked: boolean
  spyReturn: number | null
}

function Details({ last, points, unit, search, searchStale, theme, compared, baseBlocked, spyReturn }: DetailsProps) {
  const result = last?.result ?? null
  const table = result ? forecastTable(points) : null
  // The tax panel states the assumption about cost beside the tax it affects, so it is not repeated here.
  // The list of limits already says what a fixed rate hides, so the engine's warning about it is not said twice.
  const warnings = result?.base.warnings.filter((w) => w.code !== 'fixed_return' && (w.code !== 'cost_basis_assumed' || !result.base.main.tax)) ?? []
  return (
    <>
      {last && result ? (
        <>
          {/* first, so that a purchase the money does not reach is seen before anything else */}
          <HousingPanel result={result} plan={last.plan} unit={unit} />
          {compared ? <ScenarioPanel view={compared} unit={unit} theme={theme} baseBlocked={baseBlocked} searchFailed={search.error !== null} /> : null}
          <RetirementPanel search={{ ...search, stale: search.stale || searchStale }} theme={theme} />
          <IndependencePanel fi={result.base.main.fi} lowered={result.base.lowered.fi} plan={last.plan} />
          <CashflowPanels result={result} plan={last.plan} unit={unit} />
          <TaxPanel result={result} plan={last.plan} unit={unit} />
        </>
      ) : null}
      <section className="plate panel" aria-label="재료와 한계" data-testid="forecast-limits">
        <h2 className="panel__title">
          재료와 한계
          <HelpTip title="계산 방법" paragraphs={METHOD} />
        </h2>
        <p className="note">{result ? materialText(result.material) : '미국 자산 중심의 약 27년 자료(2000년부터)를 다시 뽑아 계산합니다.'}</p>
        <ul className="note forecast-limits">
          {LIMITS.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
          <li data-testid="forecast-spy">{spyText(result?.material ?? null, spyReturn)}</li>
        </ul>
        {last && !last.plan.tax ? <p className="note">세금 계산을 껐습니다. 결과는 세금을 내기 전 값입니다.</p> : null}
        {warnings.map((warning) => (
          <p key={warning.code} className="note forecast-warning">
            <StatusIcon kind="warning" /> {warning.message}
          </p>
        ))}
        {last && nothingToLower(last.plan.assets) ? <p className="note">낮출 자산이 없습니다. −2%p 결과가 입력한 가정과 같습니다.</p> : null}
      </section>
      {table ? (
        <section className="plate panel" aria-label="나이별 결과">
          <h2 className="panel__title">나이별 결과({unit === 'real' ? '오늘 구매력' : '명목'} 원)</h2>
          <div className="scroll-x" tabIndex={0} role="region" aria-label="나이별 결과 표">
            <table className="data-table" data-testid="forecast-table">
              <thead>
                <tr>
                  {table.columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (c === 0 ? <th key={c} scope="row">{cell}</th> : <td key={c}>{cell}</td>))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  )
}
