// The lab's past (backtest) on a phone (#161, #186): one number, one chart, two figures, the share of real record and the
// weights. Weights are edited in a
// panel that leaves the chart on screen; the conditions, the portfolios and the evidence are in sheets. It draws from the
// same store and run as the lab of the wide screens (LabTab keeps both mounted), and from 768 that lab is drawn unchanged.

import { useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, type CSSProperties, type RefObject, useId } from 'react'
import { LabTab, type LabScreenProps } from '../components/LabTab'
import { ResultChart } from '../components/Dashboard'
import { PeriodControls } from '../components/PeriodControls'
import { RuleEditor } from '../components/RebalanceControls'
import { AssetEvidence } from '../components/ReliabilityPanel'
import { useRun } from '../components/RunContext'
import { NoticeBar, RunStatus, runErrorHint } from '../components/RunStatus'
import { wholeFigures } from '../components/Day'
import { HelpTip } from '../components/HelpTip'
import { NumberField } from '../components/controls'
import { ENGINE_ERROR_LEAD, NO_RESULT_LEAD } from '../components/resultLine'
import { DataFreshness } from '../components/shell/DataFreshness'
import { NewDataNotice, StaleDataWarning } from '../components/shell/DataUpdateNotice'
import { compactAmount, createMoney, pct, sharePct, signedPct, tone, weightText } from '../lib/format'
import { actualShare, replacedShare } from '../lib/reliability'
import { ruleLabel, ruleTiming } from '../lib/rules'
import { assetColorVar } from '../lib/palette'
import { BUILTIN_PRESETS, newId } from '../state/defaults'
import { PERIOD_PRESETS } from '../state/period'
import { useStore } from '../state/store'
import { MAX_PORTFOLIOS, type PortfolioDraft, type PresetDefinition } from '../state/types'
import { isWeightValid, totalWeight } from '../state/weights'
import { BigNumber } from './BigNumber'
import { hiddenConditions, matchingPortfolio, shownResult, type Held, type Shown } from './PhoneLabPast.model'
import { Sheet } from '../components/Sheet'
import { useSheetDrag } from '../components/useSheetDrag'
import './kit.css'
import './lab-past.css'

export function PhoneLabPast({ phone, ...props }: ComponentProps<typeof LabTab> & { phone: boolean }) {
  return <LabTab {...props} screen={phone ? PastScreen : undefined} />
}

type Open = 'conditions' | 'picker' | 'evidence' | null
type ChartKind = 'growth' | 'drawdown'

const MAX_AMOUNT = 1_000_000_000_000
/** One element for every render: the chart would be drawn again for a new one. */
const DASH_NOTE = <p className="plab__dashnote">점선: 대체·합성 구간</p>
/** The padding of the card around the chart, both sides together: the plot is reckoned from it before it is drawn. */
const CARD_PADDING = 32

function PastScreen({ data, update }: LabScreenProps) {
  const { state } = useStore()
  const { view } = useRun()
  const { settings, portfolios } = state
  const draft = portfolios.find((p) => p.id === state.ui.activePortfolioId) ?? portfolios[0] ?? null
  const [chart, setChart] = useState<ChartKind>('growth')
  // Two layers: the weights panel stays under a sheet opened from the screen above it.
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState<Open>(null)
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const held = useRef<Held | null>(null)
  const { shown, last } = shownResult(view, draft, settings, held.current)
  useEffect(() => {
    held.current = last
  }, [last])

  // Another screen or a shared link: a modal sheet left open in a hidden pane would hold the whole page.
  useEffect(() => {
    const close = (): void => {
      setOpen(null)
      setEditing(false)
    }
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])

  const rowButton = (id: 'weights' | 'conditions' | 'picker'): void => root.current?.querySelector<HTMLButtonElement>(`[data-testid="phone-row-${id}"] button`)?.focus()
  // A sheet gives the focus back to what opened it. A button that leaves the screen once it has done its work hands the
  // focus to the row that holds the same thing.
  const [afterSheet, setAfterSheet] = useState<'picker' | null>(null)
  useEffect(() => {
    if (open !== null || afterSheet === null) return
    setAfterSheet(null)
    // Runs after the sheet's own close, which has already given the focus back to an opener that is still there.
    if (!root.current?.querySelector('[data-testid="phone-no-result"]')) rowButton(afterSheet)
  }, [open, afterSheet])

  const openWeights = (): void => {
    setEditing(true)
    scroller.current?.scrollTo({ top: 0 })
  }
  // The row that opened the panel is hidden while it is up, so the focus goes back once it is drawn again.
  const returnToRow = useRef(false)
  const closeWeights = (): void => {
    returnToRow.current = true
    setEditing(false)
  }
  useEffect(() => {
    if (editing || !returnToRow.current) return
    returnToRow.current = false
    rowButton('weights')
  }, [editing])

  const conditions = hiddenConditions(settings, portfolios, draft?.id ?? null)
  const rule = draft?.rebalance ?? settings.rebalance
  const period = settings.periodPreset === 'custom' ? '기간 직접 지정' : PERIOD_PRESETS.find((p) => p.id === settings.periodPreset)!.label
  const monthly = settings.monthlyAmount > 0 ? `매달 ${compactAmount(settings.monthlyAmount, settings.inputCurrency)}` : '매달 넣기 없음'

  return (
    <div
      ref={root}
      className="plab"
      data-testid="lab"
      data-editing={editing}
      data-stale={view.isStale}
      data-engine-mode={view.mode}
      data-runs={view.runs}
      data-round-trip-ms={view.roundTripMs ?? undefined}
      data-engine-ms={view.roundTripMs === null ? undefined : view.elapsedMs}
      onKeyDown={(event) => {
        // With a sheet open the Escape is the sheet's.
        if (event.key === 'Escape' && editing && open === null) closeWeights()
      }}
    >
      <h1 className="visually-hidden">백테스트</h1>
      <div ref={scroller} className="plab__scroll" data-testid="display">
        {data.origin === 'served' ? <StaleDataWarning generatedAt={data.manifest.generatedAt} /> : null}
        {update ? <NewDataNotice {...update} /> : null}
        <NoticeBar />
        <Result
          shown={shown}
          draft={draft}
          chart={chart}
          editing={editing}
          onChart={setChart}
          onEvidence={() => setOpen('evidence')}
          onWeights={openWeights}
          onPicker={() => {
            setAfterSheet('picker')
            setOpen('picker')
          }}
          onDataMode={() => rowButton('conditions')}
        />
        {/* A failure is said once, in the card above the chart. */}
        <RunStatus showNotice={false} showError={false} />
        {conditions.length > 0 ? (
          <p className="plab__conditions" data-testid="phone-hidden-conditions">
            결과에 반영 중: {conditions.join(' · ')}
          </p>
        ) : null}
        <div className="psec plab__mixhead">
          <h2>비중</h2>
        </div>
        <div className="pcard plab__mixcard" data-testid="phone-row-weights">
          {draft ? (
            <button type="button" className="plab__mixbutton" onClick={openWeights}>
              <span className="visually-hidden">비중 고치기</span>
              <Mix draft={draft} />
            </button>
          ) : (
            <p>구성이 없습니다</p>
          )}
        </div>
        <div className="pcard pcard--rows plab__nav" role="group" aria-label="바꿔 보기">
          <NavRow testId="phone-row-conditions" title="조건" detail={`${period} · 리밸런싱 ${ruleLabel(rule)} · ${monthly}`} onOpen={() => setOpen('conditions')} />
          <NavRow testId="phone-row-picker" title="구성" detail={draft ? draft.name : '프리셋에서 고르기'} onOpen={() => setOpen('picker')} />
        </div>
        <DataFreshness data={data} />
      </div>

      {editing && draft ? <Weights draft={draft} onClose={closeWeights} /> : null}

      <Sheet open={open === 'conditions'} onClose={() => setOpen(null)} title="조건" testId="phone-conditions">
        <Conditions draft={draft} />
      </Sheet>
      <Sheet open={open === 'picker'} onClose={() => setOpen(null)} title="구성 고르기" testId="phone-picker">
        <Picker activeId={draft?.id ?? null} open={open === 'picker'} onDone={() => setOpen(null)} />
      </Sheet>
      <Sheet open={open === 'evidence'} onClose={() => setOpen(null)} title="실제 ETF 기록" testId="phone-evidence">
        {open === 'evidence' && shown.kind === 'result' ? (
          <div ref={thinYears} className="pcard plab__evidence">
            <AssetEvidence result={shown.result} conversion={shown.conversion} />
          </div>
        ) : null}
      </Sheet>
    </div>
  )
}

interface ResultProps {
  shown: Shown
  draft: PortfolioDraft | null
  chart: ChartKind
  /** With the weights open the two statistics stand under the figure, where their card is out of sight. */
  editing: boolean
  onChart(chart: ChartKind): void
  onEvidence(): void
  onWeights(): void
  onPicker(): void
  /** The data mode's way back has been pressed, and is about to leave. */
  onDataMode(): void
}

/** The large figure under what was put in for it, the chart in its card, the two figures and the share of real record. */
function Result({ shown, draft, chart, editing, onChart, onEvidence, onWeights, onPicker, onDataMode }: ResultProps) {
  const { state, dispatch } = useStore()
  const { view } = useRun()
  const { settings } = state
  const conversion = shown.kind === 'result' ? shown.conversion : null
  const money = useMemo(() => (conversion ? createMoney(conversion.displayCurrency, conversion.factor) : null), [conversion])
  const error = view.error ? (
    <StateCard tone="stop" role="alert" testId="phone-lab-error">
      <b>{ENGINE_ERROR_LEAD}</b> <span>{wholeFigures(view.error)}</span>{' '}
      <span data-testid="run-error">{runErrorHint(view.runs > 0)}</span>
    </StateCard>
  ) : null
  // Weights that do not add to 100 are why nothing new is worked out: said as what to do about it.
  const short = draft && !isWeightValid(draft.assets) ? weightsNeeded(totalWeight(draft.assets)) : null

  if (shown.kind !== 'result' || !money) {
    return (
      <>
        {error}
        {shown.kind === 'computing' ? (
          <StateCard role="status" testId="phone-computing">
            <b>계산하는 중입니다.</b>
          </StateCard>
        ) : view.error ? null : (
          <StateCard tone="warn" role="status" testId="phone-no-result">
            <b>{NO_RESULT_LEAD}</b> <span>{wholeFigures(short ?? (shown.kind === 'none' && shown.reason ? shown.reason : draft ? '비중과 기간을 확인하세요.' : '구성이 없습니다.'))}</span>
            <span className="plab__actions">
              {draft ? (
                <button type="button" className="pbtn pbtn--primary" onClick={onWeights}>
                  비중 고치기
                </button>
              ) : (
                <button type="button" className="pbtn pbtn--primary" onClick={onPicker}>
                  프리셋 고르기
                </button>
              )}
              {settings.dataMode === 'actualOnly' ? (
                <button
                  type="button"
                  className="pbtn"
                  data-testid="actual-only-off"
                  onClick={() => {
                    onDataMode()
                    dispatch({ type: 'setSettings', patch: { dataMode: 'extended' } })
                  }}
                >
                  합성·대체 포함 장기 비교로 돌아가기
                </button>
              ) : null}
            </span>
          </StateCard>
        )}
      </>
    )
  }

  const { result } = shown
  const dim = shown.held || shown.stale
  const actual = actualShare(result)
  const replaced = replacedShare(result)
  // What this result was worked out from, which the settings may have left behind.
  const { inputCurrency, initialAmount, monthlyAmount } = shown.conversion
  const lead = growthLead(initialAmount, monthlyAmount, inputCurrency)
  const name = <span className="visually-hidden">{result.portfolioName}: </span>
  const [amount, unit] = splitUnit(money.compact(result.finalValue))
  return (
    <>
      {error}
      <div className="plab__figure" data-stale={dim}>
        {chart === 'growth' ? (
          <BigNumber
            testId="phone-final"
            label={<>{name}{lead}</>}
            value={<>{amount}{unit ? <small>{unit}</small> : null}</>}
            note={
              <>
                <span className="plab__nowrap">{result.start}</span> ~ <span className="plab__nowrap">{result.end}</span>
                {monthlyAmount > 0 ? <> · <span className="plab__nowrap">넣은 돈 {money.compact(result.invested)}</span></> : null}
              </>
            }
          />
        ) : (
          <BigNumber
            testId="phone-drawdown"
            label={<>{name}{result.metrics.mdd === 0 ? '최대 낙폭' : '가장 크게 떨어졌을 때'}</>}
            value={<span className={`tone-${tone(result.metrics.mdd)}`}>{pct(result.metrics.mdd)}</span>}
            note={result.metrics.mdd === 0 ? '떨어진 적이 없습니다' : <>저점 {wholeFigures(result.metrics.mddTroughDate)}</>}
          />
        )}
      </div>
      {editing ? (
        // One place for both, with the room of the longer kept from the start: nothing moves under a finger.
        <div className="plab__about">
          <p className="plab__mini" data-stale={dim} data-unused={shown.held} data-testid="phone-mini-stats">
            연평균 <b className={`tone-${tone(result.metrics.cagr)}`}>{signedPct(result.metrics.cagr)}</b> · 최대 낙폭 <b className={`tone-${tone(result.metrics.mdd)}`}>{pct(result.metrics.mdd)}</b>
          </p>
          {shown.held ? <Held words={short ?? shown.reason} /> : null}
          <div className="plab__room" aria-hidden="true">
            <Held words={weightsNeeded(99.99)} room />
          </div>
        </div>
      ) : shown.held ? (
        <Held words={short ?? shown.reason} />
      ) : null}
      <div className="pcard plab__chartcard">
        <div className="pseg" role="group" aria-label="그래프 고르기">
          <button type="button" aria-pressed={chart === 'growth'} data-testid="phone-chart-growth" onClick={() => onChart('growth')}>
            평가액
          </button>
          <button type="button" aria-pressed={chart === 'drawdown'} data-testid="phone-chart-drawdown" onClick={() => onChart('drawdown')}>
            낙폭
          </button>
        </div>
        <div className="plab__chart" data-stale={dim} data-testid="display-charts">
          <ResultChart result={result} money={money} kind={chart} phone padding={CARD_PADDING} aside={replaced > 0 ? DASH_NOTE : null} />
        </div>
      </div>
      <div className="pcard plab__stats" data-stale={dim}>
        <Stat label="연평균" value={signedPct(result.metrics.cagr)} valueTone={tone(result.metrics.cagr)} testId="phone-cagr" />
        <Stat label="최대 낙폭" value={pct(result.metrics.mdd)} valueTone={tone(result.metrics.mdd)} testId="phone-mdd" />
      </div>
      <div className="pcard pcard--rows">
        <button type="button" className="prow plab__share" data-testid="phone-actual-share" aria-haspopup="dialog" onClick={onEvidence}>
          <span>실제 ETF 기록</span>{' '}
          <span className="plab__shareend">
            <span>
              <b>{sharePct(actual, 0)}</b>
              {replaced > 0 ? `, 대체·합성 ${sharePct(replaced, 0)}` : ''}
            </span>
            <span className="plab__chevron" aria-hidden="true" />
          </span>
        </button>
      </div>
    </>
  )
}

const weightsNeeded = (total: number): string => `비중 합계가 ${weightText(total)}%입니다. 100%가 되면 다시 계산합니다.`

/** The last result is still up, dimmed, and why. `room` is the unseen copy that keeps its place. */
function Held({ words, room }: { words: string | null; room?: boolean }) {
  return (
    <StateCard tone="warn" role={room ? undefined : 'status'} testId={room ? undefined : 'phone-held'}>
      <b>마지막 결과를 흐리게 표시 중.</b> {words ? <span>{wholeFigures(words)}</span> : null}
    </StateCard>
  )
}

/** A final amount and its unit word, which the phone sets smaller. */
function splitUnit(text: string): [string, string] {
  const match = /^(.*?\d)(만원|억원|조원|원)$/.exec(text)
  return match ? [match[1]!, match[2]!] : [text, '']
}

/** What was put in, above the figure it became. */
function growthLead(initial: number, monthly: number, currency: 'KRW' | 'USD'): string {
  const word = (value: number): string => compactAmount(value, currency)
  // 원, 억, 만 and M end in a consonant when read out; K and a bare dollar figure do not.
  const object = (text: string): string => `${text}${/[원억만M]$/.test(text) ? '을' : '를'}`
  if (monthly <= 0) return `${object(word(initial))} 넣었다면`
  if (initial <= 0) return `매달 ${word(monthly)}씩 넣었다면`
  return `${object(word(initial))} 넣고 매달 ${word(monthly)}씩 더했다면`
}

function Stat({ label, value, valueTone, testId }: { label: string; value: string; valueTone: string; testId: string }) {
  return (
    <div className="plab__stat" data-testid={testId}>
      <span>{label}</span>
      <b className={`tone-${valueTone}`}>{value}</b>
    </div>
  )
}

/** The card of something to know or to do about the result: what it is, and what can be pressed about it. */
function StateCard({ tone: look, role, testId, children }: { tone?: 'warn' | 'stop'; role?: 'status' | 'alert'; testId?: string; children: ReactNode }) {
  return (
    <div className={look ? `pcard pcard--${look} pstate pstate--${look} plab__state` : 'pcard pstate plab__state'} role={role} data-testid={testId} data-passing="">
      <span className="pstate__icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
          <path d={look ? 'M12 5v9M12 18.5v.01' : 'M5 12h.01M12 12h.01M19 12h.01'} />
        </svg>
      </span>
      <div className="plab__statewords">{children}</div>
    </div>
  )
}

function NavRow({ title, detail, onOpen, testId }: { title: string; detail: string; onOpen(): void; testId: string }) {
  return (
    <div className="plab__navrow" data-testid={testId}>
      <button type="button" className="prow" onClick={onOpen}>
        <span className="plab__navtext">
          <b>{title}</b>
          <span className="plab__detail">{detail}</span>
        </span>
        <span className="plab__chevron" aria-hidden="true" />
      </button>
    </div>
  )
}

/** The weights as one bar and one line each, inside a button (spans only). */
function Mix({ draft }: { draft: PortfolioDraft }): ReactNode {
  const { data } = useRun()
  const held = draft.assets.filter((a) => a.weight > 0)
  const ticker = (id: string): string => data.manifest.assets[id]?.ticker ?? id
  if (held.length === 0) return <span className="plab__mix plab__mixrow">비중 없음</span>
  return (
    <span className="plab__mix">
      <span className="pstack" aria-hidden="true">
        {held.map((a) => (
          <span key={a.id} style={{ flex: a.weight, background: assetColorVar(a.id) }} />
        ))}
      </span>
      {held.map((a) => (
        <span className="plab__mixrow" key={a.id}>
          <span className="pdot" style={{ background: assetColorVar(a.id) }} aria-hidden="true" />
          <span className="plab__ticker">{ticker(a.id)}</span>{' '}
          <b>{weightText(a.weight)}%</b>
          <span className="plab__chevron" aria-hidden="true" />
        </span>
      ))}
    </span>
  )
}

/**
 * The evidence's years at the width and text size in front of it: the first, the last, and every so-many-th between that
 * touches neither its neighbour nor an end. The sheet has no width until it opens, so this follows the axis's size.
 */
function thinYears(root: HTMLElement | null): (() => void) | undefined {
  const axis = root?.querySelector<HTMLElement>('.timeline__axis')
  if (!axis || typeof ResizeObserver === 'undefined') return undefined
  const thin = (): void => {
    const ticks = [...axis.querySelectorAll<HTMLElement>('.timeline__tick')]
    for (const tick of ticks) tick.hidden = false
    const boxes = ticks.map((tick) => tick.getBoundingClientRect())
    const last = ticks.length - 1
    const clear = (left: DOMRect, right: DOMRect): boolean => left.right + 4 <= right.left
    for (let step = 1; step <= last; step++) {
      const shown = boxes.map((_, i) => i).filter((i) => i === 0 || i === last || (i % step === 0 && clear(boxes[i]!, boxes[last]!)))
      if (step < last && !shown.every((i, at) => at === 0 || clear(boxes[shown[at - 1]!]!, boxes[i]!))) continue
      for (const [i, tick] of ticks.entries()) tick.hidden = !shown.includes(i)
      return
    }
  }
  const observer = new ResizeObserver(thin)
  observer.observe(axis)
  return () => observer.disconnect()
}

/** What a press is meant for: a control does its own thing, the chart is read, and a sheet or a "?" is its own place. */
const NOT_OUTSIDE = 'button, a, input, select, textarea, label, summary, dialog, .tip, .plab__chart'

/** A press on the screen around a panel that is not a modal closes it, a mouse drag from there to there included. A drag from
 *  the panel or the chart does not. */
function useCloseOnOutsidePress(panel: RefObject<HTMLElement | null>, onClose: () => void): void {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const outside = (target: EventTarget | null): boolean => target instanceof Element && target.isConnected && !panel.current?.contains(target) && !target.closest(NOT_OUTSIDE)
    // Only a press that started here counts, so the one that opened the panel and a drag from the chart do not.
    let pressed = false
    const down = (event: PointerEvent): void => void (pressed = outside(event.target))
    const click = (event: MouseEvent): void => {
      const was = pressed
      pressed = false
      if (was && outside(event.target)) close.current()
    }
    document.addEventListener('pointerdown', down)
    document.addEventListener('click', click)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('click', click)
    }
  }, [panel])
}

/** The field of the box that was pressed beside its figure: the digits alone are a few px wide. */
function besideField(event: ReactMouseEvent<HTMLElement>): HTMLInputElement | null {
  const input = (event.target as Element).closest('.field__box')?.querySelector('input') ?? null
  return event.target === input ? null : input
}

/** One asset: its name, −, the weight to type and +, and under them why what is typed is not used. */
function WeightRow({ draftId, asset, onSaid }: { draftId: string; asset: PortfolioDraft['assets'][number]; onSaid(words: string): void }) {
  const { dispatch } = useStore()
  const { data } = useRun()
  const [below, setBelow] = useState<HTMLDivElement | null>(null)
  const ticker = data.manifest.assets[asset.id]?.ticker ?? asset.id
  const set = (weight: number): void => dispatch({ type: 'setWeight', id: draftId, assetId: asset.id, weight })
  const nudge = (event: ReactMouseEvent<HTMLButtonElement>, by: number): void => {
    // Safari leaves the focus in the field on a press: taken here, so that the field shows the new weight.
    event.currentTarget.focus({ preventScroll: true })
    const next = Math.min(100, Math.max(0, Math.round((asset.weight + by) * 100) / 100))
    if (next === asset.weight) return
    set(next)
    onSaid(`${ticker} ${weightText(next)}%`)
  }
  return (
    <li className="prow" data-testid="asset-row" data-asset-id={asset.id} style={{ '--chars': String(asset.weight).length } as CSSProperties}>
      <span className="plab__asset">
        <span className="pdot" style={{ background: assetColorVar(asset.id) }} aria-hidden="true" />
        <b>{ticker}</b>
      </span>
      <div
        className="pstep plab__step"
        // The field keeps the focus it may already have, and takes it otherwise.
        onMouseDown={(event) => {
          if (besideField(event)) event.preventDefault()
        }}
        onClick={(event) => besideField(event)?.focus()}
      >
        <button type="button" aria-label={`${ticker} 비중 1%p 내리기`} aria-disabled={asset.weight <= 0} onClick={(e) => nudge(e, -1)}>
          −
        </button>
        <NumberField label={`${ticker} 비중`} hideLabel value={asset.weight} max={100} decimals={2} suffix="%" testId="weight-input" problemTo={below} onCommit={set} />
        <button type="button" aria-label={`${ticker} 비중 1%p 올리기`} aria-disabled={asset.weight >= 100} onClick={(e) => nudge(e, 1)}>
          +
        </button>
      </div>
      <div ref={setBelow} className="plab__problem" />
    </li>
  )
}

/** Not a modal: the number, the share of real record and the chart stay above it and follow each change. */
function Weights({ draft, onClose }: { draft: PortfolioDraft; onClose(): void }) {
  const { dispatch } = useStore()
  const panel = useRef<HTMLElement | null>(null)
  const drag = useSheetDrag(onClose)
  const attach = useCallback(
    (node: HTMLElement | null) => {
      panel.current = node
      return drag(node)
    },
    [drag],
  )
  useEffect(() => panel.current?.focus({ preventScroll: true }), [])
  useCloseOnOutsidePress(panel, onClose)
  const valid = isWeightValid(draft.assets)
  const total = totalWeight(draft.assets)
  const [said, setSaid] = useState('')
  return (
    <section ref={attach} tabIndex={-1} className="plab__editor" role="dialog" aria-labelledby="plab-weights" data-testid="phone-weights" data-sheet="">
      <header className="plab__editor-head pshead" data-sheet-handle="">
        <h2 id="plab-weights">비중</h2>
        <button type="button" className="settings__close plab__close" onClick={onClose}>
          닫기
        </button>
      </header>
      {draft.assets.length === 0 ? null : (
        <ul className="pcard pcard--rows plab__weights">
          {draft.assets.map((asset) => (
            <WeightRow key={asset.id} draftId={draft.id} asset={asset} onSaid={setSaid} />
          ))}
        </ul>
      )}
      <p className="note">{draft.assets.length === 0 ? '종목이 없습니다. ' : ''}종목을 더하고 빼는 일은 iPad와 Mac에서 합니다.</p>
      <p className="visually-hidden" aria-live="polite" data-testid="weight-said">
        {said}
      </p>
      {/* Stays at the foot of the panel while the rows scroll under it; with large text only the sum does. */}
      <footer className="plab__sum">
        <p className={valid ? 'plab__total' : 'plab__total plab__total--bad'} role="status" data-testid="weight-total">
          <span>
            합계 <b>{weightText(total)}%</b>
          </span>
          <span className="visually-hidden">, </span>
          <span>{total > 100 && !valid ? `${weightText(total - 100)}%p 초과` : `남은 비중 ${valid ? 0 : weightText(100 - total)}%p`}</span>
        </p>
        {draft.assets.length === 0 ? null : (
          <button
            type="button"
            className="pbtn pbtn--primary"
            data-testid="fill-remainder"
            disabled={valid}
            onClick={() => {
              // A disabled button gives up the focus: it stays in the panel, where Escape works.
              panel.current?.focus({ preventScroll: true })
              dispatch({ type: 'fillRemainder', id: draft.id })
            }}
          >
            남은 비중 맞추기
          </button>
        )}
      </footer>
    </section>
  )
}

function Conditions({ draft }: { draft: PortfolioDraft | null }) {
  const { state, dispatch } = useStore()
  const { settings } = state
  const own = draft?.rebalance
  return (
    <div className="plab__cond">
      <PeriodControls />
      <section className="plate panel" aria-label="리밸런싱" data-testid="rebalance-controls">
        <div className="title-tip">
          <h3 className="panel__title">리밸런싱</h3>
          <HelpTip title="리밸런싱" paragraphs={[`실행 시점: ${ruleTiming(own ?? settings.rebalance).execution}`, `비용 반영: ${ruleTiming(own ?? settings.rebalance).cost}`]} />
        </div>
        {/* A portfolio with its own rule ignores the common one, so the rule edited here is its own. */}
        <RuleEditor
          rule={own ?? settings.rebalance}
          inheritedRule={own ? settings.rebalance : undefined}
          label={own ? '이 구성의 리밸런싱' : '공통 규칙'}
          onChange={(rule) => {
            if (draft && own) dispatch({ type: 'setPortfolioRule', id: draft.id, rule })
            else if (rule) dispatch({ type: 'setSettings', patch: { rebalance: rule } })
          }}
        />
      </section>
      <section className="plate panel" aria-label="매달 넣기">
        <NumberField
          label="매달 넣는 금액"
          value={settings.monthlyAmount}
          max={MAX_AMOUNT}
          grouped
          suffix={settings.inputCurrency === 'KRW' ? '원' : '달러'}
          onCommit={(monthlyAmount) => dispatch({ type: 'setSettings', patch: { monthlyAmount } })}
          testId="monthly-amount"
        />
      </section>
    </div>
  )
}

/** A removed portfolio's row, at the place it had in the list. */
interface GoneRow {
  id: string
  name: string
  current: boolean
  place: number
}

/** A place in the list: a portfolio, `at` its turn among those left, or what was removed from there. */
type PickerRow = { removed: GoneRow } | { removed?: undefined; portfolio: PortfolioDraft; at: number; place: number }

/** A preset never replaces a portfolio: what was built on a wide screen stays, and the preset is added beside it. */
function Picker({ activeId, open, onDone }: { activeId: string | null; open: boolean; onDone(): void }) {
  const { state, dispatch } = useStore()
  const { portfolios, customPresets } = state
  const full = portfolios.length >= MAX_PORTFOLIOS
  const box = useRef<HTMLDivElement>(null)
  // A removed portfolio cannot be brought back, and here one press is easy to make by mistake: the row asks once more.
  // (A wide screen removes at once, as before.) Another row's button moves the question; closing the sheet drops it.
  const [asking, setAsking] = useState<string | null>(null)
  if (!open && asking !== null) setAsking(null)
  // A removed row keeps its place while the sheet is open: nothing moves up under the finger that removed it.
  const [gone, setGone] = useState<readonly GoneRow[]>([])
  if (!open && gone.length > 0) setGone([])
  const left = [...portfolios]
  const places = Array.from({ length: portfolios.length + gone.length }, (_, place): PickerRow => {
    const removed = gone.find((g) => g.place === place)
    return removed ? { removed } : { portfolio: left.shift()!, at: portfolios.length - left.length - 1, place }
  })
  const question = useId()
  const last = gone[gone.length - 1]
  const focusOn = (selector: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(selector)?.focus())
  const ask = (id: string): void => {
    setAsking(id)
    focusOn('[data-testid="pick-keep"]')
  }
  const keep = (at: number): void => {
    setAsking(null)
    focusOn(`[data-testid="pick-delete"][data-at="${at}"]`)
  }
  // The pressed button leaves with its row: the focus goes to the portfolio after it, or the one before it, or to the
  // presets when none is left. A press by a finger or a mouse does not scroll the sheet to it.
  const remove = (p: PortfolioDraft, at: number, place: number, pointer: boolean): void => {
    dispatch({ type: 'removePortfolio', id: p.id })
    setAsking(null)
    setGone((rows) => [...rows, { id: p.id, name: p.name, current: p.id === activeId, place }])
    requestAnimationFrame(() => {
      const rows = box.current?.querySelectorAll<HTMLButtonElement>('[data-testid="phone-pick-portfolio"] [data-pick-main]')
      const next = rows && rows.length > 0 ? rows[Math.min(at, rows.length - 1)] : box.current?.querySelector<HTMLButtonElement>('[data-testid="phone-pick-preset"] button')
      next?.focus({ preventScroll: pointer })
    })
  }
  const pick = (preset: PresetDefinition): void => {
    const same = matchingPortfolio(portfolios, preset)
    dispatch(same ? { type: 'setActive', id: same.id } : { type: 'addPortfolio', id: newId('p'), preset })
    onDone()
  }
  const presets: readonly { key: string; preset: PresetDefinition }[] = [
    ...BUILTIN_PRESETS.map((preset) => ({ key: `b:${preset.name}`, preset })),
    ...customPresets.map((preset) => ({ key: preset.id, preset })),
  ]
  return (
    <div ref={box} className="plab__picker">
      {/* There before anything is removed, so that the words are announced. Keyed: two of one name are two events. */}
      <p className="visually-hidden" role="status">
        {last ? <span key={gone.length}>{last.name} 지웠습니다.</span> : null}
      </p>
      {places.length > 0 ? (
        <>
          <div className="psec">
            <h2>지금 구성</h2>
          </div>
          <ul className="pcard pcard--rows plab__picks" aria-label="지금 구성">
            {places.map((row) => {
              if (row.removed) {
                const { id, name, current } = row.removed
                return (
                  <li key={id} className="plab__pick" data-testid="phone-pick-gone">
                    <PickShape name={name} current={current} />
                    <p className="plab__gone">
                      <span>
                        <span className="plab__gonename">{name}</span> 지웠습니다.
                      </span>
                    </p>
                  </li>
                )
              }
              const { portfolio: p, at, place } = row
              return (
                <li key={p.id} className="plab__pick" data-testid="phone-pick-portfolio">
                  {asking === p.id ? (
                    <>
                      <PickShape name={p.name} current={p.id === activeId} />
                      {/* 취소 is where 지우기 was, and the confirming 지우기 is over the name: a second press in either
                          place picks nothing. */}
                      <div className="plab__confirm">
                        <div className="plab__sure">
                          <p id={question}>
                            <span>{p.name}</span> 지울까요?
                          </p>
                          <button type="button" className="pbtn pbtn--danger" aria-label={`${p.name} 지우기`} onClick={(event) => remove(p, at, place, event.detail > 0)}>
                            지우기
                          </button>
                        </div>
                        <button type="button" className="plab__delete" data-testid="pick-keep" aria-describedby={question} onClick={() => keep(at)}>
                          취소
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="prow"
                        data-pick-main=""
                        aria-current={p.id === activeId ? 'true' : undefined}
                        onClick={() => {
                          dispatch({ type: 'setActive', id: p.id })
                          onDone()
                        }}
                      >
                        <PickName name={p.name} current={p.id === activeId} />
                      </button>
                      <button type="button" className="plab__delete" data-testid="pick-delete" data-at={at} aria-label={`${p.name} 지우기`} onClick={() => ask(p.id)}>
                        지우기
                      </button>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      ) : null}
      <div className="psec">
        <h2>프리셋</h2>
      </div>
      <p className="note">
        {full ? `구성이 ${MAX_PORTFOLIOS}개라 더 담을 수 없습니다. 지금 구성에서 지우면 담을 수 있습니다.` : '프리셋을 고르면 구성이 하나 더해지고, 지금 구성은 그대로 남습니다.'}
      </p>
      <ul className="pcard pcard--rows plab__presets" aria-label="프리셋">
        {presets.map(({ key, preset }) => (
          <li key={key} data-testid="phone-pick-preset">
            {full && !matchingPortfolio(portfolios, preset) ? (
              <div className="prow">{preset.name}</div>
            ) : (
              <button type="button" className="prow" onClick={() => pick(preset)}>
                <span>{preset.name}</span>
                <span className="plab__chevron" aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** An unseen row of the picker, which keeps its size under what stands over it. */
function PickShape({ name, current }: { name: string; current: boolean }) {
  return (
    <div className="plab__asked" aria-hidden="true">
      <div className="prow">
        <PickName name={name} current={current} />
      </div>
      <span className="plab__delete">지우기</span>
    </div>
  )
}

function PickName({ name, current }: { name: string; current: boolean }) {
  return (
    <span className="plab__navtext">
      <b>{name}</b>
      {current ? <span className="plab__current">✓ 보는 중</span> : null}
    </span>
  )
}
