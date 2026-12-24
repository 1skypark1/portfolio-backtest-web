// The 전망 tab: one investment portfolio, the monthly saving and the spending after retirement, and what the resampled
// history says about them. The frame is the lab's (a display that stays put, panel keys, a panel and the results), and so
// is the data: the tab opens the dataset the lab already reads. Nothing typed here is ever stored, put in the address,
// shared or exported; it lives in this component's state until the page is closed.

import { useMemo, useState } from 'react'
import './forecast.css'
import type { LoadedData, LoadResult } from '../../data/loadData'
import type { ForecastOutcome } from '../../engine/forecastTypes'
import { HelpTip } from '../../components/HelpTip'
import { MissingDataScreen } from '../../components/MissingDataScreen'
import { NumberField, Segmented, StatusIcon } from '../../components/controls'
import { DataFreshness } from '../../components/shell/DataFreshness'
import { StaleDataWarning } from '../../components/shell/DataUpdateNotice'
import { GearIcon } from '../../components/shell/icons'
import { BREAKPOINTS } from '../../components/shell/useAppWidth'
import { UnavailableScreen } from '../../components/UnavailableScreen'
import { useTheme } from '../../lib/theme'
import type { RebalanceRule } from '../../engine/types'
import type { PortfolioDraft } from '../../state/types'
import { ForecastChart, forecastTable } from './ForecastChart'
import { buildPlan, copyPortfolio, EMPTY_FORM, monthOf, portfolioSummary, type ForecastForm, type PlanState } from './planModel'
import { chartPoints, intervalText, materialText, nothingToLower, probabilityText, type ChartPoint, type Unit } from './resultModel'
import { useForecast, type ForecastView } from './useForecast'

/** The lab's portfolios, as the shell hands them over. */
export interface LabPortfolios {
  portfolios: readonly PortfolioDraft[]
  commonRule: RebalanceRule
}

interface Props {
  load: LoadResult | null
  onLoaded(data: LoadedData): void
  lab: LabPortfolios | null
  appWidth: number
  onOpenSettings(): void
}

export function ForecastScreen({ load, onLoaded, ...rest }: Props) {
  if (!load) {
    return (
      <div className="splash" role="status">
        데이터를 읽는 중입니다.
      </div>
    )
  }
  if (load.status === 'unavailable') return <UnavailableScreen kind={load.kind} message={load.message} />
  if (load.status === 'missing') return <MissingDataScreen baseUrl={load.baseUrl} problems={load.problems} invalid={load.invalid} onLoaded={onLoaded} />
  return <Workbench data={load.data} {...rest} />
}

const UNITS: readonly { id: Unit; label: string }[] = [
  { id: 'real', label: '오늘 구매력' },
  { id: 'nominal', label: '명목' },
]

const PANELS = [
  { id: 'input', label: '입력' },
  { id: 'result', label: '결과' },
] as const

type PanelId = (typeof PANELS)[number]['id']

const NOT_YET = '세금, 여러 소득·지출 항목, 시나리오는 아직 계산하지 않습니다.'

function Workbench({ data, lab, appWidth, onOpenSettings }: Omit<Props, 'load' | 'onLoaded'> & { data: LoadedData }) {
  const [form, setForm] = useState<ForecastForm>(EMPTY_FORM)
  const [asOf] = useState(() => monthOf(new Date()))
  const [unit, setUnit] = useState<Unit>('real')
  const [panel, setPanel] = useState<PanelId>('input')
  const { displayTheme } = useTheme()
  const planState = useMemo(() => buildPlan(form, asOf), [form, asOf])
  const view = useForecast(data.dataset, planState.status === 'ready' ? planState.plan : null)
  const result = view.outcome?.status === 'ok' ? view.outcome : null
  const points = useMemo(() => (result ? chartPoints(result, unit) : []), [result, unit])

  const sideBySide = appWidth >= BREAKPOINTS.wide
  const shown: PanelId = sideBySide ? 'input' : panel

  const onPanelKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (sideBySide || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next: PanelId = event.key === 'Home' ? 'input' : event.key === 'End' ? 'result' : panel === 'input' ? 'result' : 'input'
    setPanel(next)
    document.getElementById(`fc-key-${next}`)?.focus()
  }

  return (
    <div
      className="lab forecast"
      data-folded={!sideBySide && panel === 'result'}
      data-stale={view.computing}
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
        <Readout planState={planState} view={view} endAge={form.endAge} />
        <div className="display__charts" data-stale={view.computing}>
          <div className="display__chartbar">
            <Segmented<Unit> label="금액 단위" hideLabel value={unit} options={UNITS} onChange={setUnit} testId="forecast-unit" />
            <p className="forecast-legend" data-testid="forecast-legend">
              선 가운데 · 진한 띠 25~75% · 옅은 띠 5~95% · 점선 −2%p 가운데
            </p>
          </div>
          <div className="display-charts">
            <ForecastChart points={points} unit={unit} theme={displayTheme} />
          </div>
        </div>
      </section>

      <div className="panelbar" role="tablist" aria-label="전망 패널" data-testid="forecast-panelbar" onKeyDown={onPanelKey}>
        {PANELS.map((key) => (
          <button
            key={key.id}
            type="button"
            role="tab"
            id={`fc-key-${key.id}`}
            aria-selected={shown === key.id}
            tabIndex={shown === key.id ? 0 : -1}
            aria-controls={`fc-panel-${key.id}`}
            className="key"
            data-p={key.id === 'result' ? 'res' : key.id}
            onClick={() => setPanel(key.id)}
          >
            {key.label}
          </button>
        ))}
      </div>

      <div className="panels" hidden={!sideBySide && panel === 'result'}>
        <div className="panel-pane panel-pane--forecast" role="tabpanel" id="fc-panel-input" aria-labelledby="fc-key-input">
          <Inputs form={form} onChange={(patch) => setForm((previous) => ({ ...previous, ...patch }))} lab={lab} tickerOf={(id) => data.manifest.assets[id]?.ticker ?? id} />
        </div>
      </div>

      {sideBySide || panel === 'result' ? (
        <div className="lab-results" id="fc-panel-result" role={sideBySide ? undefined : 'tabpanel'} aria-labelledby={sideBySide ? undefined : 'fc-key-result'} data-testid="forecast-results">
          <div className="lab-results__in">
            <Details outcome={view.outcome} points={points} weights={form.portfolio?.weights ?? {}} unit={unit} />
          </div>
        </div>
      ) : null}
    </div>
  )
}

function Readout({ planState, view, endAge }: { planState: PlanState; view: ForecastView; endAge: number }) {
  const result = view.outcome?.status === 'ok' ? view.outcome : null
  const failure = view.outcome?.status === 'failure' ? view.outcome : null
  return (
    <div className="read forecast-read" data-testid="forecast-readout" aria-live="polite">
      <div className="read__who">
        <span className="read__name">돈이 떨어지지 않을 확률</span>
        <HelpTip
          title="성공 확률"
          paragraphs={[
            '끝 나이가 되는 생일까지 매달 나갈 돈을 쓸 수 있는 자산과 소득으로 감당한 경로의 비율입니다.',
            '95% 구간은 경로 수(5,000개)에서 오는 오차만 담습니다. 자료가 짧거나 가정이 틀려서 생기는 오차는 들어 있지 않습니다.',
            '“기대수익률 −2%p” 값은 모든 수익률을 연 2%p 낮춰(초단기 국채 SGOV 제외) 같은 경로로 다시 계산한 것입니다.',
          ]}
        />
        {result ? <span className="read__period">{endAge}세까지</span> : null}
      </div>
      {view.error !== null ? (
        <p className="forecast-read__problem" role="alert" data-testid="forecast-error">
          <StatusIcon kind="critical" /> {view.error}
        </p>
      ) : failure ? (
        <p className="forecast-read__problem" role="alert" data-testid="forecast-failure">
          <StatusIcon kind="critical" /> {failure.message}
        </p>
      ) : planState.status === 'invalid' ? (
        <p className="forecast-read__problem" role="alert" data-testid="forecast-invalid">
          <StatusIcon kind="warning" /> {planState.message}
        </p>
      ) : planState.status === 'incomplete' ? (
        <p className="read__none" data-testid="forecast-missing">
          {`${planState.missing.join(', ')}을(를) 채우면 계산합니다.`}
        </p>
      ) : result ? (
        <dl className="read__cells forecast-read__cells">
          <div className="read__cell">
            <dt className="read__label">입력한 가정</dt>
            <dd className="read__value" data-testid="forecast-success">
              {probabilityText(result.base.main.success)}
            </dd>
            <dd className="forecast-read__detail">{intervalText(result.base.main.success)}</dd>
          </div>
          <div className="read__cell">
            <dt className="read__label">기대수익률 −2%p</dt>
            <dd className="read__value" data-testid="forecast-lowered">
              {probabilityText(result.base.lowered.success)}
            </dd>
            <dd className="forecast-read__detail">{intervalText(result.base.lowered.success)}</dd>
          </div>
        </dl>
      ) : (
        <p className="read__none" role="status" data-testid="forecast-computing">
          계산하는 중입니다.
        </p>
      )}
    </div>
  )
}

function Inputs({ form, onChange, lab, tickerOf }: { form: ForecastForm; onChange(patch: Partial<ForecastForm>): void; lab: LabPortfolios | null; tickerOf(id: string): string }) {
  const portfolios = lab?.portfolios ?? []
  return (
    <>
      <p className="note" data-testid="forecast-not-yet">
        {NOT_YET}
      </p>
      <section className="plate panel" aria-label="나이">
        <h2 className="panel__title">나이</h2>
        <div className="forecast-grid">
          <NumberField label="지금 나이" suffix="세" integer max={119} value={form.currentAge} onCommit={(v) => onChange({ currentAge: v })} onClear={() => onChange({ currentAge: null })} testId="fc-current-age" />
          <NumberField
            label="지난 개월"
            suffix="개월"
            integer
            max={11}
            value={form.currentAgeMonths}
            onCommit={(v) => onChange({ currentAgeMonths: v })}
            testId="fc-current-months"
            help={{ title: '지난 개월', paragraphs: ['이번 달 말에 만 나이가 된 뒤 지난 달 수입니다. 모르면 0으로 둡니다.'] }}
          />
          <NumberField label="은퇴 나이" suffix="세" integer max={120} value={form.retirementAge} onCommit={(v) => onChange({ retirementAge: v })} onClear={() => onChange({ retirementAge: null })} testId="fc-retirement-age" />
          <NumberField label="끝 나이" suffix="세" integer min={1} max={120} value={form.endAge} onCommit={(v) => onChange({ endAge: v })} testId="fc-end-age" />
        </div>
      </section>
      <section className="plate panel" aria-label="돈">
        <h2 className="panel__title">돈</h2>
        <NumberField label="투자자산" suffix="원" grouped integer max={1e13} value={form.assetKrw} onCommit={(v) => onChange({ assetKrw: v })} onClear={() => onChange({ assetKrw: null })} testId="fc-asset" />
        <NumberField
          label="월 저축액"
          suffix="원"
          grouped
          integer
          max={1e13}
          value={form.monthlySavingKrw}
          onCommit={(v) => onChange({ monthlySavingKrw: v })}
          onClear={() => onChange({ monthlySavingKrw: null })}
          testId="fc-saving"
          help={{ title: '월 저축액', paragraphs: ['은퇴 전까지 달마다 투자자산에 더 넣는 돈입니다. 오늘 금액으로 적고, 물가와 같이 오릅니다.'] }}
        />
        <NumberField
          label="은퇴 후 월 생활비"
          suffix="원"
          grouped
          integer
          max={1e13}
          value={form.monthlyLivingKrw}
          onCommit={(v) => onChange({ monthlyLivingKrw: v })}
          onClear={() => onChange({ monthlyLivingKrw: null })}
          testId="fc-living"
          help={{ title: '은퇴 후 월 생활비', paragraphs: ['은퇴한 달부터 달마다 쓰는 돈입니다. 오늘 금액으로 적고, 물가와 같이 오릅니다. 은퇴 전 생활비는 저축액에 이미 반영된 것으로 봅니다.'] }}
        />
      </section>
      <section className="plate panel" aria-label="포트폴리오">
        <h2 className="panel__title">
          포트폴리오
          <HelpTip
            title="포트폴리오 복사"
            paragraphs={['실험실에서 고른 비중과 리밸런싱 규칙을 복사해 둡니다. 실험실에서 나중에 고쳐도 전망은 바뀌지 않습니다. 다시 고르면 새로 복사합니다.']}
          />
        </h2>
        <select
          className="select"
          aria-label="실험실 포트폴리오 복사"
          value=""
          data-testid="fc-portfolio"
          onChange={(e) => {
            const draft = portfolios.find((p) => p.id === e.currentTarget.value)
            if (draft && lab) onChange({ portfolio: copyPortfolio(draft, lab.commonRule) })
          }}
        >
          <option value="">{portfolios.length > 0 ? '실험실 포트폴리오 복사' : '실험실에 포트폴리오가 없습니다'}</option>
          {portfolios.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {form.portfolio ? (
          <p className="note" data-testid="fc-portfolio-copy">
            <b>{form.portfolio.name}</b> — {portfolioSummary(form.portfolio, tickerOf)}
          </p>
        ) : null}
      </section>
      <section className="plate panel" aria-label="가정">
        <h2 className="panel__title">가정</h2>
        <NumberField label="물가상승률" suffix="%/년" min={-50} max={50} decimals={2} value={form.inflationPct} onCommit={(v) => onChange({ inflationPct: v })} testId="fc-inflation" />
        <NumberField
          label="기대수익률 조정"
          suffix="%p"
          min={-20}
          max={20}
          decimals={2}
          value={form.returnAdjustPct}
          onCommit={(v) => onChange({ returnAdjustPct: v })}
          testId="fc-adjust"
          help={{ title: '기대수익률 조정', paragraphs: ['과거에서 뽑은 수익률에 연 %p를 더하거나 뺍니다. 초단기 국채(SGOV)에는 적용하지 않습니다.'] }}
        />
      </section>
    </>
  )
}

const LIMITS = [
  '자료보다 나쁜 시장 환경은 만들지 못합니다. 30년이 넘는 전망에는 같은 달이 여러 번 나옵니다.',
  '12개월씩 이어 뽑으므로 1년 넘게 이어진 하락은 통째로 되풀이되지 않습니다.',
  '자료 기간의 평균 수익률과 원/달러의 평균 변화가 앞으로도 되풀이된다고 봅니다.',
  '2006년 이전 QLD는 합성 자료라 낙관적일 수 있습니다.',
  '거래비용, 호가 차이, 환전 비용과 세금은 계산하지 않습니다.',
  '분배금은 받은 자산에 곧바로 재투자하고, 돈이 모자라면 팔아 씁니다. 리밸런싱은 월말에만 합니다.',
  '데이터가 갱신되면 같은 입력의 결과도 조금 바뀝니다.',
]

function Details({ outcome, points, weights, unit }: { outcome: ForecastOutcome | null; points: readonly ChartPoint[]; weights: Record<string, number>; unit: Unit }) {
  const result = outcome?.status === 'ok' ? outcome : null
  const table = result ? forecastTable(points) : null
  return (
    <>
      <section className="plate panel" aria-label="재료와 한계" data-testid="forecast-limits">
        <h2 className="panel__title">
          재료와 한계
          <HelpTip title="재료와 한계" paragraphs={LIMITS} />
        </h2>
        <p className="note">{result ? materialText(result.material) : '미국 자산 중심의 약 27년 자료(2000년부터)를 다시 뽑아 계산합니다.'}</p>
        {result?.base.warnings.map((warning) => (
          <p key={warning.code} className="note forecast-warning">
            <StatusIcon kind="warning" /> {warning.message}
          </p>
        ))}
        {result && nothingToLower(weights) ? <p className="note">낮출 자산이 없어 −2%p 결과가 입력한 가정과 같습니다.</p> : null}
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
