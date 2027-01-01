// The lab's future: the forecast. Below 768 it is one card of answers, the earliest retirement ages, and one of the age to
// try with its chances and the range of assets by age (#162, #187). Living costs and income are changed in a sheet,
// saving has its own, and the limits of the material are one press away. From 768 it is the wide forecast. The forecast
// keeps the plan and the computations for both, so turning the phone loses nothing. It stays mounted once opened.

import { focusLost } from '../components/focus'
import { useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent } from 'react'
import { prefersLog } from '../components/charts/dataZones'
import { HelpTip } from '../components/HelpTip'
import { NumberField, StatusIcon } from '../components/controls'
import { DataFreshness } from '../components/shell/DataFreshness'
import { StaleDataWarning } from '../components/shell/DataUpdateNotice'
import { ForecastChart } from '../features/forecast/ForecastChart'
import { isOld, refusalOf } from '../features/forecast/forecastSession'
import { forecastProblem, ForecastScreen, LIMITS, METHOD, spyText, SUCCESS_HELP, type PlanViewProps } from '../features/forecast/ForecastScreen'
import { fieldKey, failureKey, portfolioSummary, type AssetDraft, type FlowDraft, type ForecastForm } from '../features/forecast/planModel'
import { SaveBar } from '../features/forecast/SaveBar'
import { saveStatus, noteText, showsUnsavedLine, unreadText, UNSAVED_TEXT } from '../features/forecast/saveText'
import { BAND_KEYS, buysHome, chartPoints, chartSeries, intervalText, logAxis, materialText, nothingToLower, plainError, probabilityText, shortfallText, spyAnnualReturn } from '../features/forecast/resultModel'
import { SEARCH_HELP } from '../features/forecast/RetirementPanel'
import { compactAmount } from '../lib/format'
import { useTheme } from '../lib/theme'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'
import { type NoPlan, answerWords, hiddenConditions, noPlan, paidForText, periodText, phoneIncomes, stayWords, steppedAge, taxWords, unusedFlows } from './PhoneLabFuture.model'
import { setForecastHeld } from './openTabs'
import { OUTAGE_SOON } from './PhoneHomeError'
import { Sheet } from '../components/Sheet'
import { StateHead } from './StateHead'
import './lab-future.css'

export function PhoneLabFuture({ phone, onLogin, ...props }: ComponentProps<typeof ForecastScreen> & { phone: boolean }) {
  // The button that was pressed goes away with the screen, so the focus goes to the tab it lands on.
  const login = (): void => {
    onLogin()
    if (phone) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="tab-home"]')?.focus())
  }
  return <ForecastScreen {...props} onLogin={login} screen={phone ? FutureScreen : undefined} />
}

type SheetId = 'assumptions' | 'save' | 'limits'

function FutureScreen({ data, saved, send, planState, view, search, month, onChange, onLogin }: PlanViewProps) {
  // A sheet belongs to the plan it was opened over: one taken off the screen (`wipes`) closes it in the same draw, so
  // that the modal is out of the way when the focus is moved.
  const [sheet, setSheet] = useState<{ id: SheetId; wipes: number } | null>(null)
  const open = sheet?.wipes === saved.wipes ? sheet.id : null
  const status = useRef<HTMLParagraphElement>(null)
  const { form } = saved
  const close = (): void => setSheet(null)
  const show = (id: SheetId): void => setSheet({ id, wipes: saved.wipes })

  // A screen that is left takes its sheet with it.
  useEffect(() => {
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])
  // The plan was taken off the screen. A focus that went with the figures or the sheet lands on the line that says so;
  // one elsewhere stays. The sheet's own effect has closed it by now, as a child's runs first.
  const wipes = useRef(saved.wipes)
  useEffect(() => {
    if (wipes.current === saved.wipes) return
    wipes.current = saved.wipes
    if (focusLost()) status.current?.focus()
  }, [saved.wipes])

  const none = noPlan(saved)
  const held = !none
  // The home names this tab among those that work without a connection while a plan is on it.
  useEffect(() => setForecastHeld(held), [held])

  return (
    <div
      className="pfut"
      data-stale={isOld(view)}
      data-computing={view.state === 'computing'}
      data-elapsed-ms={view.elapsedMs === null ? undefined : Math.round(view.elapsedMs)}
      data-testid="forecast"
    >
      <h1 className="visually-hidden">전망</h1>
      <div className="pfut__scroll">
        {data.origin === 'served' ? <StaleDataWarning generatedAt={data.manifest.generatedAt} /> : null}
        {none ? (
          <NoPlanYet none={none} tone={TONE_OF[saveStatus(saved).tone]} status={status} onLogin={onLogin} onRecheck={() => send({ type: 'check' })} />
        ) : (
          <Result data={data} saved={saved} view={view} search={search} month={month} onChange={onChange} onOpen={show} />
        )}
        <DataFreshness data={data} dateOnly />
      </div>

      <Sheet open={open === 'assumptions'} onClose={close} title="가정" testId="phone-assumptions">
        {open === 'assumptions' ? <Assumptions key={saved.generation} data={data} form={form} planState={planState} view={view} month={month} onChange={onChange} /> : null}
      </Sheet>
      <Sheet open={open === 'save'} onClose={close} title="저장" testId="phone-save">
        {open === 'save' ? (
          <Saving
            state={saved}
            send={send}
            // The sheet goes first: a modal left open keeps the tab bar out of the focus's reach.
            onLogin={() => {
              close()
              onLogin()
            }}
          />
        ) : null}
      </Sheet>
      <Sheet open={open === 'limits'} onClose={close} title="근거와 한계" testId="phone-limits">
        {open === 'limits' ? <Limits data={data} view={view} /> : null}
      </Sheet>
    </div>
  )
}

/** A failed or refused run stops; a wrong value warns; a value that is still to be typed is neither. */
const toneOfProblem = (view: PlanViewProps['view']): 'plain' | 'warn' | 'stop' =>
  view.state === 'failed' || refusalOf(view) ? 'stop' : (view.state === 'stale' || view.state === 'unavailable') && view.problem.kind === 'invalid' ? 'warn' : 'plain'

/** A card that says what there is to do, or why there is nothing to show. */
function StateCard({ tone, busy, testId, children, action }: { tone: 'plain' | 'warn' | 'stop'; busy?: boolean; testId?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className={tone === 'plain' ? 'pcard pfut__state' : `pcard pcard--${tone} pfut__state`} data-testid={testId}>
      <StateHead tone={tone} busy={busy ? <span className="pfut__spinner" /> : undefined}>
        {children}
      </StateHead>
      {action}
    </div>
  )
}

/** A state has one colour, on the tab and in the save sheet. */
const TONE_OF = { critical: 'stop', warning: 'warn', ok: 'plain', muted: 'plain' } as const

function NoPlanYet({ none, tone, status, onLogin, onRecheck }: { none: NoPlan; tone: 'plain' | 'warn' | 'stop'; status: React.RefObject<HTMLParagraphElement | null>; onLogin(): void; onRecheck(): void }) {
  return (
    <StateCard
      tone={tone}
      busy={none.busy}
      testId="phone-no-plan"
      action={
        none.action === 'login' ? (
          <button type="button" className="pbtn pbtn--primary" onClick={onLogin}>
            로그인
          </button>
        ) : none.action === 'recheck' || none.action === 'retry' ? (
          <button
            type="button"
            className="pbtn pbtn--primary"
            onClick={() => {
              // The button leaves when the answer arrives; the line above stays to say what it was.
              status.current?.focus()
              onRecheck()
            }}
          >
            {none.action === 'retry' ? '다시 시도' : '다시 확인'}
          </button>
        ) : null
      }
    >
      <p role="status" tabIndex={-1} ref={status} className="pfut__said">
        {none.text}
      </p>
      <p className="pfut__sub">{none.action === 'retry' ? OUTAGE_SOON : '인생 계획은 iPad나 Mac의 전망 탭에서 만들어 저장합니다. 저장하면 여기에서 봅니다.'}</p>
    </StateCard>
  )
}

/** A sentence with its "?": the mark stays on the line of the last word. */
function WithHelp({ text, title, paragraphs }: { text: string; title: string; paragraphs: ComponentProps<typeof HelpTip>['paragraphs'] }) {
  const cut = text.lastIndexOf(' ') + 1
  return (
    <p className="pfut__lead">
      {text.slice(0, cut)}
      <span className="pfut__tail">
        {text.slice(cut)} <HelpTip title={title} paragraphs={paragraphs} />
      </span>
    </p>
  )
}

/**
 * The two answers to "when": the earliest retirement age as entered and with 2%p less return. Each is one short line in the
 * same size whatever it says, so that nothing under the card moves. An answer of the conditions before the last change is
 * dimmed and its caption says so.
 */
function Earliest({ search, threshold }: { search: PlanViewProps['search']; threshold: number }) {
  const percent = search.last?.main.thresholdPct ?? threshold
  const old = search.state === 'stale'
  const answer = (which: 'main' | 'lowered', name: string, testId: string) => {
    const { short, full } = answerWords(search, which)
    return (
      <div>
        <dt>{name}</dt>
        <dd>
          <span data-testid={testId} aria-hidden={full !== short || undefined}>
            {short}
          </span>
          {full !== short ? <span className="visually-hidden">{full}</span> : null}
        </dd>
      </div>
    )
  }
  return (
    <section className="pcard pfut__earliest" data-testid="forecast-answer" data-stale={old} aria-label="은퇴 가능 시점" aria-live="polite">
      <WithHelp
        text={`은퇴 가능 시점 · 성공 확률 ${percent}% 기준`}
        title="은퇴 가능 시점"
        paragraphs={[`성공 확률이 ${percent}% 이상인 가장 이른 은퇴 나이입니다.`, '「없음」은 끝 나이 전의 어느 나이로도 이 기준에 닿지 않는다는 뜻입니다.', ...SEARCH_HELP]}
      />
      <dl className="pfut__two">
        {answer('main', old ? '기본 가정 · 이전 조건' : '기본 가정', 'forecast-earliest')}
        {answer('lowered', old ? '−2%p · 이전 조건' : '수익률 −2%p', 'forecast-earliest-lowered')}
      </dl>
    </section>
  )
}

type ResultProps = Pick<PlanViewProps, 'data' | 'saved' | 'view' | 'search' | 'month' | 'onChange'> & { onOpen(sheet: SheetId): void }

function Result({ saved, view, search, month, onChange, onOpen }: ResultProps) {
  const { form } = saved
  const { last } = view
  const { chartTheme } = useTheme()
  const result = last?.result ?? null
  // A phone draws one thing: the assets that can be spent, in today's money.
  const points = useMemo(() => (result ? chartPoints(result, 'real') : []), [result])
  const axis = useMemo(() => (prefersLog(points.map((p) => BAND_KEYS.map((k) => chartSeries(p, 'spendable').bands[k]))) ? logAxis(points, 'spendable') : null), [points])
  const problem = forecastProblem(view, false)
  const searchError = search.state === 'failed' ? plainError(search.message) : null
  const hidden = hiddenConditions(form)
  const unused = unusedFlows(form)
  // The list of limits already says what a fixed rate hides.
  const warnings = result?.base.warnings.filter((w) => w.code !== 'fixed_return') ?? []
  const fixed = form.assets.some((a) => a.growthKind === 'fixed')
  const save = saveStatus(saved)
  // That the plan was loaded is what "저장됨" already says.
  const note = saved.note?.kind === 'updated' || saved.note?.kind === 'reappeared' ? noteText(saved.note) : null
  const unread = unreadText(saved.unread)
  // Figures that are still up for conditions that have changed say so.
  const old = isOld(view) ? '이전 조건' : ''

  return (
    <>
      <Earliest search={search} threshold={form.successThresholdPct} />

      <section className="pcard pfut__mine" aria-label="내 은퇴 나이">
        <RetirementAge form={form} computing={view.state === 'computing'} onChange={onChange} />
        {last ? (
          <div className="pfut__chances" data-stale={isOld(view)} data-testid="forecast-readout" aria-live="polite">
            <WithHelp
              text={`${last.plan.retirementAge}세에 은퇴하면 ${last.plan.endAge}세까지 돈이 남을 확률`}
              title="성공 확률"
              paragraphs={[...SUCCESS_HELP, `이번 결과의 오차입니다. 기본 ${intervalText(last.result.base.main.success)}, 수익률 −2%p ${intervalText(last.result.base.lowered.success)}.`]}
            />
            <dl className="pfut__two">
              <div>
                <dt>기본</dt>
                <dd>
                  <BigNumber value={<span data-testid="forecast-success">{probabilityText(last.result.base.main.success)}</span>} note={intervalText(last.result.base.main.success)} hideNote />
                </dd>
              </div>
              <div>
                <dt>수익률 −2%p</dt>
                <dd>
                  <BigNumber value={<span data-testid="forecast-lowered">{probabilityText(last.result.base.lowered.success)}</span>} note={intervalText(last.result.base.lowered.success)} hideNote />
                </dd>
              </div>
            </dl>
            {/* What changes the meaning of the odds is said beside them; the whole of it is in the warnings below. */}
            {unread ? <Warning testId="phone-unread-short">저장본에 못 읽은 칸이 있습니다.</Warning> : null}
            {fixed ? <Warning testId="phone-fixed-short">고정 수익률 자산이 있어 위험이 작게 보입니다.</Warning> : null}
            {nothingToLower(last.plan.assets) ? <p className="pfut__cap">낮출 자산이 없습니다. −2%p 결과가 기본과 같습니다.</p> : null}
            {last.plan.housing && buysHome(last.plan.housing) ? (
              <p className="pfut__cap" data-testid="forecast-shortfall">
                자금 부족(집을 사는 달에 돈이 모자람): 경로의 <b>{shortfallText(last.result.base.main)}</b>. 기대수익률 −2%p에서는 {shortfallText(last.result.base.lowered)}.
              </p>
            ) : null}
          </div>
        ) : null}
        {form.asOf !== null && form.asOf !== month ? <p className="pfut__cap">금액과 나이는 {form.asOf} 말 기준입니다.</p> : null}
        {hidden.length > 0 ? (
          <p className="pfut__cap" data-testid="phone-hidden-conditions">
            결과에 반영 중: {hidden.join(' · ')}
          </p>
        ) : null}
        {result ? (
          <div className="pfut__plot" data-stale={isOld(view)}>
            {/* Another plan loaded drops the age that was pressed. */}
            <ForecastChart key={saved.generation} points={points} view="spendable" axis={axis} unit="real" theme={chartTheme} emptyMessage={null} phone={{ retirementAge: last!.plan.retirementAge, notice: old }} />
          </div>
        ) : null}
        {axis?.clippedFrom ? (
          <p className="pfut__cap" data-testid="forecast-clipped">
            {axis.clippedFrom}부터 {compactAmount(axis.min, 'KRW')} 아래(0원 포함)는 그리지 않습니다.
          </p>
        ) : null}
      </section>

      {/* Under the age, all of it: a card that comes and goes above the buttons would move them under a finger. */}
      {problem ? (
        <StateCard tone={toneOfProblem(view)}>{problem}</StateCard>
      ) : view.state === 'computing' && !view.last ? (
        <StateCard tone="plain" busy>
          <p className="pfut__said" role="status" data-testid="forecast-computing">
            계산하는 중입니다.
          </p>
        </StateCard>
      ) : null}
      {searchError || unread || unused.length > 0 || fixed || warnings.length > 0 ? (
        <section className="pcard pcard--warn pfut__notes" aria-label="경고">
          {searchError ? (
            <p className="pfut__warn" role="alert" data-testid="forecast-search-error">
              <StatusIcon kind="critical" />
              <span>은퇴 가능 시점: {searchError}</span>
            </p>
          ) : null}
          {unread ? <Warning testId="phone-unread">{unread}</Warning> : null}
          {unused.length > 0 ? (
            <ul className="pfut__unused" data-testid="phone-unused">
              {unused.map((flow) => (
                <li key={flow.id}>
                  <Warning>
                    「{flow.name}」:{' '}
                    {flow.atAnotherAge
                      ? '정한 은퇴 나이로는 해당하는 달이 없어 그 확률에 들어가지 않습니다. 은퇴 가능 시점에는 들어갈 수 있습니다.'
                      : '지금 나이, 은퇴 나이, 끝 나이로는 해당하는 달이 없어 계산에 들어가지 않습니다.'}
                  </Warning>
                </li>
              ))}
            </ul>
          ) : null}
          {fixed ? <Warning testId="phone-fixed">고정 수익률 자산은 오르내림이 없어 위험이 작게 보입니다.</Warning> : null}
          {warnings.length > 0 ? (
            <div data-testid="phone-warnings">
              {warnings.map((warning) => (
                <Warning key={warning.code}>{warning.message}</Warning>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      <CardList label="인생 계획">
        <CardRow
          title="가정"
          value={<span className="pfut__value">{flowSummary('생활비', form.expenses)}</span>}
          detail={<span className="visually-hidden">{flowSummary('소득', phoneIncomes(form))}</span>}
          onOpen={() => onOpen('assumptions')}
          testId="phone-row-assumptions"
        />
        <CardRow
          title="저장"
          detail={
            <>
              {save.tone === 'warning' || save.tone === 'critical' ? <StatusIcon kind={save.tone} /> : null} {save.text}
              {note ? ` · ${note}` : ''}
              {showsUnsavedLine(saved) ? ` ${UNSAVED_TEXT}` : ''}
            </>
          }
          onOpen={() => onOpen('save')}
          testId="phone-row-save"
        />
        <CardRow title="근거와 한계" detail={<span className="visually-hidden">{result ? materialText(result.material) : '재료와 계산의 한계'}</span>} onOpen={() => onOpen('limits')} testId="phone-row-limits" />
      </CardList>
    </>
  )
}

/** One warning: its mark and its words start on one line. */
function Warning({ testId, children }: { testId?: string; children: React.ReactNode }) {
  return (
    <p className="pfut__warn" data-testid={testId}>
      <StatusIcon kind="warning" />
      <span>{children}</span>
    </p>
  )
}

/** The retirement age with a step each way. A step past the plan's range does nothing; the button stays for the focus. */
function RetirementAge({ form, computing, onChange }: { form: ForecastForm; computing: boolean; onChange: PlanViewProps['onChange'] }) {
  const step = (delta: -1 | 1) => () => {
    // At the end of the range a press is no edit: the note of the last save stays.
    if (steppedAge(form, delta) === null) return
    onChange((previous) => ({ retirementAge: steppedAge(previous, delta) ?? previous.retirementAge }))
  }
  return (
    <div className="pfut__agerow" role="group" aria-label="은퇴 나이" data-testid="phone-age">
      <p>
        <b>내 은퇴 나이</b>
        {/* It takes no room of its own, so that the name and the buttons keep one row on a narrow phone. */}
        <span className="pfut__spinner" data-shown={computing}>
          <span className="visually-hidden">{computing ? '계산하는 중' : ''}</span>
        </span>
      </p>
      <div className="pstep">
        <button type="button" aria-label="은퇴 한 살 일찍" data-testid="phone-age-down" aria-disabled={steppedAge(form, -1) === null} onClick={step(-1)}>
          −
        </button>
        <b aria-live="polite">{form.retirementAge === null ? '—' : `${form.retirementAge}세`}</b>
        <button type="button" aria-label="은퇴 한 살 늦게" data-testid="phone-age-up" aria-disabled={steppedAge(form, 1) === null} onClick={step(1)}>
          +
        </button>
      </div>
    </div>
  )
}

const monthly = (flow: FlowDraft): string => (flow.monthlyKrw === null ? '비어 있음' : `월 ${compactAmount(flow.monthlyKrw, 'KRW')}`)

const growthText = (pct: number | null): string => (pct === null ? '물가만큼 인상' : `연 ${pct}% 인상`)

/** What an asset is, how it grows and, for a pension, when it opens and what goes in. */
function assetText(asset: AssetDraft, tickerOf: (id: string) => string, taxed: boolean): string {
  const amount = asset.amountKrw === null ? '비어 있음' : compactAmount(asset.amountKrw, 'KRW')
  const grows =
    asset.growthKind === 'portfolio'
      ? asset.portfolio
        ? portfolioSummary(asset.portfolio, tickerOf)
        : '포트폴리오 비어 있음'
      : asset.growthKind === 'proxy'
        ? asset.proxyId
          ? `대신 ${tickerOf(asset.proxyId)}`
          : '대신할 ETF 비어 있음'
        : asset.ratePct === null
          ? '고정 수익률 비어 있음'
          : `고정 연 ${asset.ratePct}%`
  if (asset.kind !== 'pension') return [amount, grows, paidForText(asset, taxed)].filter(Boolean).join(' · ')
  const opens = asset.accessAge === null ? '받는 나이 비어 있음' : `${asset.accessAge}세부터`
  const paid = asset.contributionKrw ? `월 ${compactAmount(asset.contributionKrw, 'KRW')} 납입(${asset.contributionSource === 'employer' ? '회사' : '본인'}, ${growthText(asset.contributionGrowthPct)})` : '납입 없음'
  return `${amount} · ${grows} · ${opens} · ${paid}`
}

/** Living costs or income at a glance, for the row that opens them. */
const flowSummary = (label: string, flows: readonly FlowDraft[]): string =>
  flows.length === 1 ? `${label} ${monthly(flows[0]!)}` : flows.length === 0 ? `${label} 없음` : `${label} ${flows.length}개`

type AssumptionsProps = Pick<PlanViewProps, 'data' | 'planState' | 'view' | 'month' | 'onChange'> & { form: ForecastForm }

function Assumptions({ data, form, planState, view, month, onChange }: AssumptionsProps) {
  const refusal = refusalOf(view)
  const failedAt = refusal ? failureKey(refusal.path, form) : null
  const errorOf = (key: string): string | null => planState.invalid[key] ?? planState.blank[key] ?? (key === failedAt ? refusal!.message : null)

  /** One item is changed here; several are only read, and are changed where each can be told apart. */
  const flows = (list: 'expense' | 'income', label: string, items: readonly FlowDraft[]) => {
    const only = items.length === 1 ? items[0]! : null
    const set = (patch: Partial<FlowDraft>) =>
      onChange((previous) => {
        const change = (item: FlowDraft) => (item.id === only!.id ? { ...item, ...patch } : item)
        return list === 'income' ? { incomes: previous.incomes.map(change) } : { expenses: previous.expenses.map(change) }
      })
    return (
      <section className="pfut__section" aria-label={label}>
        <h3 className="panel__title">{label}</h3>
        {only ? (
          <div className="pcard pfut__flow">
            <NumberField
              label={`${only.name || label}(월${list === 'income' ? ', 세후' : ''})`}
              suffix="원"
              grouped
              integer
              max={1e13}
              value={only.monthlyKrw}
              onCommit={(v) => set({ monthlyKrw: v })}
              onClear={() => set({ monthlyKrw: null })}
              error={errorOf(fieldKey(list, only.id, 'monthlyKrw'))}
              testId={`phone-${list}-amount`}
            />
            <p className="note">{[periodText(only), growthText(only.growthPct)].filter(Boolean).join(' · ')}</p>
          </div>
        ) : items.length === 0 ? (
          <p className="note">{list === 'income' ? '소득' : '지출'} 항목이 없습니다.</p>
        ) : (
          <>
            <Facts rows={items.map((item) => [item.name || label, [monthly(item), periodText(item), growthText(item.growthPct)].filter(Boolean).join(' · ')])} />
            <p className="note">{list === 'income' ? '소득' : '지출'} 항목이 여러 개라 폰에서는 읽기만 합니다.</p>
          </>
        )}
      </section>
    )
  }

  // A blank amount is said as blank: a sum of the ones filled in would pass for the whole.
  const total = (kind: AssetDraft['kind']): string => {
    const items = form.assets.filter((a) => a.kind === kind)
    return items.some((a) => a.amountKrw === null) ? '비어 있음' : compactAmount(items.reduce((sum, a) => sum + a.amountKrw!, 0), 'KRW')
  }
  const tickerOf = (id: string): string => data.manifest.assets[id]?.ticker ?? id
  const investments = form.assets.filter((a) => a.kind === 'investment')
  const surplus = investments.find((a) => a.id === form.surplusAssetId) ?? investments[0]
  const pensions = form.incomes.filter((income) => income.kind === 'pension')

  return (
    <>
      {flows('expense', '생활비', form.expenses)}
      {flows('income', '소득', phoneIncomes(form))}
      <section className="pfut__section" aria-label="나머지 가정">
        <h3 className="panel__title">나머지 가정</h3>
        <Facts
          rows={[
            ['금액 기준', `${form.asOf ?? month} 말`],
            ['지금 나이', form.currentAge === null ? '비어 있음' : `${form.currentAge}세 ${form.currentAgeMonths}개월`],
            ['끝 나이', `${form.endAge}세`],
            ['투자자산 합계', total('investment')],
            ['현금', form.cashKrw === null ? '비어 있음' : compactAmount(form.cashKrw, 'KRW')],
            ['현금 금리', `연 ${form.cashRatePct}%(세후)`],
            ['연금 자산 합계', total('pension')],
            ...form.assets.map((a, i): [string, string] => [a.name || `자산 ${i + 1}`, assetText(a, tickerOf, form.tax.on)]),
            ['월 투자액', form.monthlyInvestmentKrw === null ? '남는 돈 전부' : `${compactAmount(form.monthlyInvestmentKrw, 'KRW')} 한도 · ${growthText(form.monthlyInvestmentGrowthPct)}`],
            ...(investments.length > 1 && surplus ? [['남는 돈을 넣는 곳', surplus.name] as [string, string]] : []),
            ...pensions.map((p): [string, string] => [p.name || '연금', [monthly(p), periodText(p), growthText(p.growthPct)].filter(Boolean).join(' · ')]),
            ...(form.stays.length === 0 ? [['집', '계산하지 않음'] as [string, string]] : form.stays.map((stay, i): [string, string] => [i === 0 ? '집' : `이사 ${i}`, stayWords(stay, i === 0)])),
            ['세금', taxWords(form.tax)],
            ['물가상승률', `연 ${form.inflationPct}%`],
            ['기대수익률 조정', `${form.returnAdjustPct}%p`],
            ['은퇴 가능 기준', `${form.successThresholdPct}%`],
            ...(form.scenarios.length > 0 ? [['시나리오', `${form.scenarios.map((s) => s.name).join(', ')}(비교는 iPad와 Mac)`] as [string, string]] : []),
          ]}
        />
        <p className="note">자산, 연금, 집, 세금은 iPad와 Mac에서 고칩니다.</p>
      </section>
    </>
  )
}

function Facts({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <dl className="pfut__facts">
      {rows.map(([name, value], i) => (
        <div key={i}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The save area inside its sheet. Its buttons come and go with the answers, so a button that was pressed and is gone, or
 * can no longer be pressed, hands the focus on: to the question it asked, back from it, or to the line that says what
 * happened.
 */
function Saving({ state, send, onLogin }: { state: PlanViewProps['saved']; send: PlanViewProps['send']; onLogin(): void }) {
  const box = useRef<HTMLDivElement>(null)
  const pressed = useRef<string | null>(null)
  const [, setPresses] = useState(0)
  useEffect(() => {
    const id = pressed.current
    if (id === null) return
    // Only a focus that was lost is moved: one the reader has put elsewhere, such as on 닫기, stays.
    if (!focusLost() && !(document.activeElement as HTMLButtonElement).disabled) return
    const next = id === 'fc-delete' ? 'fc-delete-no' : id === 'fc-delete-no' ? 'fc-delete' : 'forecast-save-status'
    const target = box.current?.querySelector<HTMLElement>(`[data-testid="${next}"]`)
    if (!target) return
    target.tabIndex = next === 'forecast-save-status' ? -1 : 0
    target.focus()
  })
  // After the button's own handler (bubbling), so that what it changes is drawn when the focus is looked at.
  const note = (event: MouseEvent<HTMLDivElement>): void => {
    const button = (event.target as HTMLElement).closest('button')
    if (!button) return
    pressed.current = button.dataset.testid ?? null
    // Some presses change nothing outside the save area, which would leave the focus unchecked.
    setPresses((n) => n + 1)
  }
  return (
    <div className="pfut__save" ref={box} onClick={note}>
      <SaveBar key={state.wipes} state={state} send={send} onLogin={onLogin} bare />
    </div>
  )
}

function Limits({ data, view }: Pick<PlanViewProps, 'data' | 'view'>) {
  const last = view.last
  const material = last?.result.material ?? null
  const spy = material ? spyAnnualReturn(data.dataset, material) : null
  return (
    <div data-testid="forecast-limits">
      <div className="pcard pfut__limits">
        <WithHelp text={material ? materialText(material) : '미국 자산 중심의 약 27년 자료(2000년부터)를 다시 뽑아 계산합니다.'} title="계산 방법" paragraphs={METHOD} />
        <ul className="note forecast-limits">
          {LIMITS.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
          <li data-testid="forecast-spy">{spyText(material, spy)}</li>
        </ul>
        {last && !last.plan.tax ? <p className="note">세금 계산을 껐습니다. 결과는 세금을 내기 전 값입니다.</p> : null}
      </div>
    </div>
  )
}
