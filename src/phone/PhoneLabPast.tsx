// The lab's past (backtest) on a phone (#161): one number, one chart, two figures and three rows. Weights are edited in a
// panel that leaves the chart on screen; the conditions, the portfolios and the evidence are in sheets. It draws from the
// same store and run as the lab of the wide screens (LabTab keeps both mounted), and from 768 that lab is drawn unchanged.

import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, useCallback, type RefObject, useId } from 'react'
import { LabTab, type LabScreenProps } from '../components/LabTab'
import { ResultChart } from '../components/Dashboard'
import { PeriodControls } from '../components/PeriodControls'
import { RuleEditor } from '../components/RebalanceControls'
import { AssetEvidence } from '../components/ReliabilityPanel'
import { useRun } from '../components/RunContext'
import { NoticeBar, RunStatus } from '../components/RunStatus'
import { ScaleSlider } from '../components/WeightBar'
import { HelpTip } from '../components/HelpTip'
import { NumberField } from '../components/controls'
import { ENGINE_ERROR_LEAD, NO_RESULT_LEAD } from '../components/resultLine'
import { DataFreshness } from '../components/shell/DataFreshness'
import { NewDataNotice, StaleDataWarning } from '../components/shell/DataUpdateNotice'
import { compactAmount, createMoney, pct, sharePct, signedPct, tone, weightText } from '../lib/format'
import { assetColorVar } from '../lib/palette'
import { actualShare, replacedShare } from '../lib/reliability'
import { ruleLabel, ruleTiming } from '../lib/rules'
import { BUILTIN_PRESETS, newId } from '../state/defaults'
import { PERIOD_PRESETS } from '../state/period'
import { useStore } from '../state/store'
import { MAX_PORTFOLIOS, type PortfolioDraft, type PresetDefinition } from '../state/types'
import { isWeightValid, totalWeight } from '../state/weights'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'
import { hiddenConditions, matchingPortfolio, shownResult, type Held, type Shown } from './PhoneLabPast.model'
import { Sheet } from '../components/Sheet'
import { useSheetDrag } from '../components/useSheetDrag'
import './lab-past.css'

export function PhoneLabPast({ phone, ...props }: ComponentProps<typeof LabTab> & { phone: boolean }) {
  return <LabTab {...props} screen={phone ? PastScreen : undefined} />
}

type Open = 'conditions' | 'picker' | 'evidence' | null
type ChartKind = 'growth' | 'drawdown'

const MAX_AMOUNT = 1_000_000_000_000
/** One element for every render: the chart would be drawn again for a new one. */
const DASH_NOTE = <p className="plab__dashnote">점선: 대체·합성 구간</p>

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
      <h1 className="visually-hidden">실험실 과거</h1>
      <div ref={scroller} className="plab__scroll" data-testid="display">
        {data.origin === 'served' ? <StaleDataWarning generatedAt={data.manifest.generatedAt} /> : null}
        {update ? <NewDataNotice {...update} /> : null}
        <NoticeBar />
        <Result
          shown={shown}
          draft={draft}
          chart={chart}
          editing={editing}
          onEvidence={() => setOpen('evidence')}
          onWeights={openWeights}
          onPicker={() => {
            setAfterSheet('picker')
            setOpen('picker')
          }}
          onDataMode={() => rowButton('conditions')}
        />
        {shown.kind === 'result' ? (
          <div className="plab__stats" role="group" aria-label="그래프 고르기" data-stale={shown.held || shown.stale}>
            <Stat label="연평균" value={signedPct(shown.result.metrics.cagr)} valueTone={tone(shown.result.metrics.cagr)} pressed={chart === 'growth'} onPress={() => setChart('growth')} testId="phone-stat-cagr" />
            <Stat label="최대 낙폭" value={pct(shown.result.metrics.mdd)} valueTone={tone(shown.result.metrics.mdd)} pressed={chart === 'drawdown'} onPress={() => setChart('drawdown')} testId="phone-stat-mdd" />
          </div>
        ) : null}
        <RunStatus showNotice={false} />
        {conditions.length > 0 ? (
          <p className="plab__conditions" data-testid="phone-hidden-conditions">
            결과에 반영 중: {conditions.join(' · ')}
          </p>
        ) : null}
        <div className="plab__mixcard" data-testid="phone-row-weights">
          {draft ? (
            <button type="button" className="plab__mixbutton" onClick={openWeights}>
              <span className="visually-hidden">비중 고치기</span>
              <Mix draft={draft} />
            </button>
          ) : (
            <p>구성이 없습니다</p>
          )}
        </div>
        <CardList label="바꿔 보기">
          <CardRow testId="phone-row-conditions" title="조건" detail={`${period} · 리밸런싱 ${ruleLabel(rule)} · ${monthly}`} onOpen={() => setOpen('conditions')} />
          <CardRow testId="phone-row-picker" title="구성" detail={draft ? draft.name : '프리셋에서 고르기'} onOpen={() => setOpen('picker')} />
        </CardList>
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
        {open === 'evidence' && shown.kind === 'result' ? <AssetEvidence result={shown.result} conversion={shown.conversion} /> : null}
      </Sheet>
    </div>
  )
}

interface ResultProps {
  shown: Shown
  draft: PortfolioDraft | null
  chart: ChartKind
  /** With the weights open the figure's note gives way to the two statistics, whose buttons are out of sight. */
  editing: boolean
  onEvidence(): void
  onWeights(): void
  onPicker(): void
  /** The data mode's way back has been pressed, and is about to leave. */
  onDataMode(): void
}

/** The large figure, what it is made of and how much of it really happened, and the chart. */
function Result({ shown, draft, chart, editing, onEvidence, onWeights, onPicker, onDataMode }: ResultProps) {
  const { state, dispatch } = useStore()
  const { view } = useRun()
  const { settings } = state
  const conversion = shown.kind === 'result' ? shown.conversion : null
  const money = useMemo(() => (conversion ? createMoney(conversion.displayCurrency, conversion.factor) : null), [conversion])
  const error = view.error ? (
    <p className="plab__status plab__status--bad" role="alert" data-testid="phone-lab-error">
      <b>{ENGINE_ERROR_LEAD}</b> {view.error}
    </p>
  ) : null

  if (shown.kind !== 'result' || !money) {
    return (
      <>
        {error}
        {shown.kind === 'computing' ? (
          <p className="plab__status" role="status" data-testid="phone-computing">
            계산하는 중입니다.
          </p>
        ) : view.error ? null : (
          <div className="plab__status plab__status--bad" role="status" data-testid="phone-no-result">
            <p>
              <b>{NO_RESULT_LEAD}</b> {shown.kind === 'none' && shown.reason ? shown.reason : draft ? '비중과 기간을 확인하세요.' : '구성이 없습니다.'}
            </p>
            <div className="plab__actions">
              {draft ? (
                <button type="button" className="btn" onClick={onWeights}>
                  비중 고치기
                </button>
              ) : (
                <button type="button" className="btn" onClick={onPicker}>
                  프리셋 고르기
                </button>
              )}
              {settings.dataMode === 'actualOnly' ? (
                <button
                  type="button"
                  className="btn"
                  data-testid="actual-only-off"
                  onClick={() => {
                    onDataMode()
                    dispatch({ type: 'setSettings', patch: { dataMode: 'extended' } })
                  }}
                >
                  합성·대체 포함 장기 비교로 돌아가기
                </button>
              ) : null}
            </div>
          </div>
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
  const initial = compactAmount(initialAmount, inputCurrency)
  const paid = monthlyAmount > 0 ? `, 매달 ${compactAmount(monthlyAmount, inputCurrency)} · 넣은 돈 ${money.compact(result.invested)}` : ''
  return (
    <>
      {error}
      <div className="plab__figure" data-stale={dim}>
        {chart === 'growth' ? (
          <BigNumber hideLabel testId="phone-final" label={result.portfolioName} value={money.compact(result.finalValue)} note={`${result.start} ~ ${result.end} · 처음 ${initial}${paid}`} />
        ) : (
          <BigNumber
            testId="phone-drawdown"
            label={result.portfolioName}
            value={<span className={`tone-${tone(result.metrics.mdd)}`}>{pct(result.metrics.mdd)}</span>}
            note={result.metrics.mdd === 0 ? '떨어진 적이 없습니다' : `가장 크게 떨어졌을 때 · 저점 ${result.metrics.mddTroughDate}`}
          />
        )}
      </div>
      {editing ? (
        <p className="plab__mini" data-stale={dim} data-testid="phone-mini-stats">
          연평균 <b className={`tone-${tone(result.metrics.cagr)}`}>{signedPct(result.metrics.cagr)}</b> · 최대 낙폭 <b className={`tone-${tone(result.metrics.mdd)}`}>{pct(result.metrics.mdd)}</b>
        </p>
      ) : null}
      {shown.held ? (
        <p className="plab__status" role="status" data-testid="phone-held">
          {/* With the panel open its sum says why. */}
          <b>마지막 결과를 흐리게 표시 중.</b> {editing ? null : shown.reason}
        </p>
      ) : null}
      <button type="button" className="plab__share" data-testid="phone-actual-share" aria-haspopup="dialog" onClick={onEvidence}>
        <span>
          실제 ETF 기록 <b>{sharePct(actual, 0)}</b>
          {replaced > 0 ? `, 대체·합성 ${sharePct(replaced, 0)}` : ''}
        </span>
        <span className="plab__chevron" aria-hidden="true" />
      </button>
      <div className="plab__chart" data-stale={dim} data-testid="display-charts">
        <ResultChart result={result} money={money} kind={chart} phone aside={replaced > 0 ? DASH_NOTE : null} />
      </div>
    </>
  )
}

function Stat({ label, value, valueTone, pressed, onPress, testId }: { label: string; value: string; valueTone: string; pressed: boolean; onPress(): void; testId: string }) {
  return (
    <button type="button" className="plab__stat" aria-pressed={pressed} onClick={onPress} data-testid={testId}>
      <span>{label}</span>
      <b className={`tone-${valueTone}`}>{value}</b>
    </button>
  )
}

/** The weights as one line each, inside a button (spans only). */
function Mix({ draft }: { draft: PortfolioDraft }): ReactNode {
  const { data } = useRun()
  const held = draft.assets.filter((a) => a.weight > 0)
  const ticker = (id: string): string => data.manifest.assets[id]?.ticker ?? id
  return (
    <span className="plab__mix">
      {held.length === 0 ? (
        <span className="plab__mixrow">비중 없음</span>
      ) : (
        held.map((a) => (
          <span className="plab__mixrow" key={a.id}>
            <span>{ticker(a.id)}</span>{' '}
            <b>{weightText(a.weight)}%</b>
            <span className="plab__chevron" aria-hidden="true" />
          </span>
        ))
      )}
    </span>
  )
}

/** What a press is meant for: a control does its own thing, the chart is read, and a sheet or a "?" is its own place. */
const NOT_OUTSIDE = 'button, a, input, select, textarea, label, summary, dialog, .tip, .plab__chart'

/** A press on the screen around a panel that is not a modal closes it. A drag, even one that ends outside, does not. */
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

/** Not a modal: the number, the share of real record and the chart stay above it and follow each change. */
function Weights({ draft, onClose }: { draft: PortfolioDraft; onClose(): void }) {
  const { dispatch } = useStore()
  const { data } = useRun()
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
  const assets = data.manifest.assets
  return (
    <section ref={attach} tabIndex={-1} className="plab__editor" role="dialog" aria-labelledby="plab-weights" data-testid="phone-weights" data-sheet="">
      <header className="plab__editor-head" data-sheet-handle="">
        <h2 id="plab-weights">비중</h2>
        <p className={valid ? 'plab__total visually-hidden' : 'plab__total plab__total--bad'} role="status" data-testid="weight-total">
          합계 <b>{weightText(total)}%</b>
          {valid ? '' : total > 100 ? `, ${weightText(total - 100)}%p 초과` : `, ${weightText(100 - total)}%p 부족`}
        </p>
        <button type="button" className="settings__close plab__close" onClick={onClose}>
          닫기
        </button>
        {valid || draft.assets.length === 0 ? null : (
          <button
            type="button"
            className="btn btn--block"
            data-testid="fill-remainder"
            onClick={() => {
              // The button leaves with the gap it filled; the focus stays in the panel, where Escape works.
              panel.current?.focus({ preventScroll: true })
              dispatch({ type: 'fillRemainder', id: draft.id })
            }}
          >
            남은 비중 맞추기
          </button>
        )}
      </header>
      <ul className="plab__weights">
        {draft.assets.map((asset) => {
          const ticker = assets[asset.id]?.ticker ?? asset.id
          const set = (weight: number): void => dispatch({ type: 'setWeight', id: draft.id, assetId: asset.id, weight })
          return (
            <li key={asset.id} data-testid="asset-row" data-asset-id={asset.id}>
              <span className="plab__asset">
                <span className="asset-swatch" style={{ background: assetColorVar(asset.id) }} aria-hidden="true" />
                <b>{ticker}</b> <span>{assets[asset.id]?.nameKo ?? ''}</span>
              </span>
              <ScaleSlider value={asset.weight} assetId={asset.id} label={`${ticker} 비중 슬라이더`} testId="weight-slider" onChange={set} />
              <NumberField label={`${ticker} 비중`} hideLabel value={asset.weight} max={100} decimals={2} suffix="%" testId="weight-input" onCommit={set} />
            </li>
          )
        })}
      </ul>
      <p className="note">{draft.assets.length === 0 ? '종목이 없습니다. ' : ''}종목을 더하고 빼는 일은 iPad와 Mac에서 합니다.</p>
    </section>
  )
}

function Conditions({ draft }: { draft: PortfolioDraft | null }) {
  const { state, dispatch } = useStore()
  const { settings } = state
  const own = draft?.rebalance
  return (
    <>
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
    </>
  )
}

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
  const question = useId()
  const focusOn = (selector: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(selector)?.focus())
  const ask = (id: string): void => {
    setAsking(id)
    focusOn('[data-testid="pick-keep"]')
  }
  const keep = (at: number): void => {
    setAsking(null)
    focusOn(`[data-testid="pick-delete"][data-at="${at}"]`)
  }
  // The pressed button leaves with its row: the focus goes to the portfolio that took its place, or the one before it, or
  // to the presets when none is left.
  const remove = (id: string, at: number): void => {
    dispatch({ type: 'removePortfolio', id })
    setAsking(null)
    requestAnimationFrame(() => {
      const rows = box.current?.querySelectorAll<HTMLButtonElement>('[data-testid="phone-pick-portfolio"] .plist__row')
      const next = rows && rows.length > 0 ? rows[Math.min(at, rows.length - 1)] : box.current?.querySelector<HTMLButtonElement>('[data-testid="phone-pick-preset"] button')
      next?.focus()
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
      {portfolios.length > 0 ? (
        <>
          <h3 className="subsection-title">지금 구성</h3>
          <CardList label="지금 구성">
            {portfolios.map((p, at) => (
              <CardRow
                key={p.id}
                testId="phone-pick-portfolio"
                title={p.name}
                value={p.id === activeId ? '보는 중' : undefined}
                onOpen={() => {
                  dispatch({ type: 'setActive', id: p.id })
                  onDone()
                }}
                detail={asking === p.id ? <span id={question}>지울까요?</span> : undefined}
                action={
                  asking === p.id ? (
                    <span className="plab__confirm">
                      <button type="button" className="plist__action plab__confirm-yes" aria-label={`${p.name} 지우기`} onClick={() => remove(p.id, at)}>
                        지우기
                      </button>
                      <button type="button" className="plist__action" data-testid="pick-keep" aria-describedby={question} onClick={() => keep(at)}>
                        취소
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="plist__action" data-testid="pick-delete" data-at={at} aria-label={`${p.name} 삭제`} onClick={() => ask(p.id)}>
                      삭제
                    </button>
                  )
                }
              />
            ))}
          </CardList>
        </>
      ) : null}
      <h3 className="subsection-title">프리셋</h3>
      <p className="note">
        {full ? `구성이 ${MAX_PORTFOLIOS}개라 더 담을 수 없습니다. 지금 구성에서 지우면 담을 수 있습니다.` : '프리셋을 고르면 구성이 하나 더해지고, 지금 구성은 그대로 남습니다.'}
      </p>
      <CardList label="프리셋">
        {presets.map(({ key, preset }) => (
          <CardRow key={key} testId="phone-pick-preset" title={preset.name} onOpen={full && !matchingPortfolio(portfolios, preset) ? undefined : () => pick(preset)} />
        ))}
      </CardList>
    </div>
  )
}
