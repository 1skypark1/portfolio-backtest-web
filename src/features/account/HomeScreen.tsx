// Home: what to do now, and where the account stands. Read only; the two things the phone may do are stopping orders
// (resuming is Mac-only, docs/CONTRACT.md §8.10 H4) and proposing or cancelling a target change.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { focusIfLost, focusNowIfLost, useAfterDrawn } from '../../components/focus'
import { HelpTip } from '../../components/HelpTip'
import { requestCancel, requestHalt, waitingChange, type Waiting } from '../../phone/flight'
import { useFlight } from '../../phone/useFlight'
import { sameChange, type Account, type Plan, type Status, type TargetState, type TargetView } from '../../api/gateway'
import { askedAfter } from '../../api/reads'
import { changeMoved } from './accountActions'
import { HALT_QUESTION, HALT_SENDING_TEXT, HALT_TAKEN_TITLE, HALTED_TITLE, NO_NEW_PLAN_TEXT, ORDERS_STAY_TEXT, RESUME_ON_MAC, haltTakenDetail } from './haltMessage'
import { UNKNOWN, homeValues, priceKnown, weightKnown, weightVerdict, type HomeValues } from './homeValues'
import { BLOCKED_TITLE, blockedText, checkCodeOf } from './blocked'
import { PushToggle } from './PushToggle'
import { HaltCodes, RangeBar } from './parts'
import { bandLabel, haltedByText, ledgerOk } from './labels'
import { kst, kstLong, krw, pctText, usd } from './money'
import { CHECK_FIRST_TEXT, CUTOFF_PASSED_TEXT, SHORT_PLAN_TEXT, placingOf, rowText, toPlace, whichRows } from './placing'
import { TargetDialog } from './TargetDialog'
import { ValueTrend } from './ValueTrend'
import { Card, Columns, ErrorBox, Loaded, SlowRetry, errorText, useFocusKept } from './ui'
import { useResource, type Resource } from './useResource'
import { useNow } from './useNow'
import { useReread } from './useReread'
import { useSession } from './session'

type HomeState = 'halted' | 'short' | 'plan' | 'executing' | 'idle' | 'unknown'

/** `plan` is undefined until the plan has been read (or could not be): then the answer is "not known", never "nothing to do". */
export function homeState(status: Status, plan: Plan | null | undefined): HomeState {
  if (status.halted) return 'halted'
  if (plan === undefined) return 'unknown'
  if (plan && plan.state === 'PROPOSED') return plan.funded ? 'plan' : 'short'
  if (plan && plan.state === 'EXECUTING') return 'executing'
  return 'idle'
}

/** `help` is the part of the line that explains how it ends (not a fact about now): it opens from a "?" after the line. */
const STATE_TEXT: Record<HomeState, { glyph: string; title: string; detail: string; help?: readonly string[] }> = {
  halted: { glyph: '■', title: HALTED_TITLE, detail: `${NO_NEW_PLAN_TEXT} ${RESUME_ON_MAC}` },
  short: { glyph: '!', title: '달러 부족', detail: `${SHORT_PLAN_TEXT} 리밸런스 탭에서 두 가지 길을 확인하세요.` },
  plan: { glyph: '●', title: '계획 있음', detail: '검토할 계획이 있습니다. 리밸런스 탭에서 확인하고 토스 앱에서 직접 냅니다.' },
  executing: { glyph: '◐', title: '실행 중', detail: '모든 다리가 묶였습니다.', help: ['묶인 주문이 모두 체결되고 대사가 이상 없으면 완료됩니다. 그동안 새 계획은 나오지 않습니다.'] },
  idle: { glyph: '✓', title: '할 일 없음', detail: '지금 검토할 계획이 없습니다.' },
  unknown: { glyph: '…', title: '확인하는 중', detail: '계획을 읽는 중이거나 읽지 못했습니다. 읽지 못했다면 오류 메시지의 “다시 시도” 버튼을 누르세요.' },
}

/** Why the wide home has nothing to place and still does not say that all is well. */
function neutralDetail(account: Resource<Account>['status'], weights: { known: boolean; out: number }): string {
  if (account === 'loading') return '계좌를 읽는 중이라 비중은 아직 알 수 없습니다.'
  if (!weights.known) return '비중을 알 수 없습니다.'
  return weights.out > 0 ? `${weights.out}종목이 허용 범위 밖입니다.` : '지금 검토할 계획이 없습니다.'
}

/** What an open plan asks for now, where the line of its state would say more than may be done; null when that line holds. */
function planDetail(plan: Plan, now: Date): string | null {
  const placing = placingOf(plan, { halted: false, doubt: false, held: false }, now)
  if (placing === 'passed') return `계획의 ${CUTOFF_PASSED_TEXT}`
  if (placing === 'unfunded') return `${SHORT_PLAN_TEXT} 리밸런스 탭에서 환전하는 길을 확인하세요.`
  const check = placing === 'may' && toPlace(plan) ? ` ${CHECK_FIRST_TEXT}` : ''
  if (whichRows(plan) === 'all') return check ? `${STATE_TEXT[plan.funded ? 'plan' : 'short'].detail}${check}` : null
  const what = plan.funded ? '검토할 계획이 있습니다.' : SHORT_PLAN_TEXT
  return `${what} 리밸런스 탭에서 줄마다 확인하세요. ${rowText(plan)}${check}`
}

export function HomeScreen({ onOpenTab }: { onOpenTab(tab: 'rebalance' | 'log'): void }) {
  const session = useSession()
  const { status, gateway } = session
  // A halt on its way, and one the gateway took that the status on the screen does not have yet (flight.ts).
  const flight = useFlight()
  const { halt, sending, cancelled } = flight
  // A cancel on its way: nothing promises to keep the change it names meanwhile. A slow one can be sent again.
  const cancels = flight.asks.filter((ask) => ask.what === 'cancel')
  const account = useResource((signal, gw) => gw.getAccount(signal), [])
  const plan = useResource((signal, gw) => gw.getPlansCurrent(signal), [])
  // Why there is no plan is in the last check's log row (#190).
  const check = useResource((signal, gw) => gw.getLog({ kind: 'CHECK' }, signal), [status.ledger.headSeq])
  // Read again whenever the ledger has moved (a change proposed, cancelled or made effective), so the card never shows a past
  // one, and after a cancel also when the status cannot be read.
  const target = useResource((signal, gw) => gw.getTarget(signal), [status.ledger.headSeq, status.targetPending?.effectiveAt, flight.changeAnswered])
  const readAgain = (): void => {
    account.reload()
    plan.reload()
    target.reload()
    check.reload()
  }
  // `AccountScreen` reads the status again at the same times.
  useReread(readAgain)
  const now = useNow()
  const [confirmHalt, setConfirmHalt] = useState(false)
  // A taken halt answers the question: it is not open again if the state is read as not halted later.
  useEffect(() => {
    if (halt || status.halted) setConfirmHalt(false)
  }, [halt, status.halted])
  // The confirmation belongs to the waiting change it was opened for, which the cancel then names.
  const [cancelFor, setCancelFor] = useState<TargetView | null>(null)
  const [targetOpen, setTargetOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const afterDrawn = useAfterDrawn()
  const focusCard = (testId: 'target-cancel' | 'target-keep' | 'target-open'): void => afterDrawn(() => focusNowIfLost(`[data-testid="${testId}"]`))
  /** What waits is not the change the confirmation was opened for: the confirmation closes and says so. */
  const moved = (waiting: boolean): void => {
    setCancelFor(null)
    setProblem(changeMoved(waiting))
    focusCard(waiting ? 'target-cancel' : 'target-open')
  }
  const read = target.state.status === 'ready' ? target.state.data : null
  const waits = waitingChange(flight, status, read)
  const cancelling = cancels.length > 0 ? { slow: cancels.every((ask) => ask.slow), shown: cancels.some((ask) => !ask.change || (waits?.view && sameChange(ask.change, waits.view))) } : null
  const isCancelled = (change: TargetView): boolean => cancelled.some((one) => sameChange(one, change))
  useEffect(() => {
    if ((cancelling && !cancelling.slow) || !read || cancelFor === null || isCancelled(cancelFor) || (read.pending && sameChange(read.pending, cancelFor))) return
    moved(read.pending !== null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read])
  // It was cancelled, by this press or an earlier one that answered late: there is nothing to confirm any more. Before the
  // paint, so that the focus goes to the button and not to where a control that went away leaves it (useFocusKept).
  useLayoutEffect(() => {
    if (cancelFor === null || !isCancelled(cancelFor)) return
    setCancelFor(null)
    setProblem('')
    focusCard('target-open')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cancelled])
  // Whether this screen can still say how a cancel ended.
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])

  // An expired session ends in `session` (the login screen takes over), so a failure shown here is any other one.
  const act = async (run: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setProblem('')
    try {
      await run()
      await session.reload()
    } catch (e) {
      setProblem(errorText(e))
    }
    setBusy(false)
  }

  return (
    <HomeView
      status={status}
      taken={status.halted ? null : halt}
      sending={sending}
      account={account.state}
      plan={plan.state}
      checkCode={check.state.status === 'ready' ? checkCodeOf(check.state.data) : null}
      unsure={session.reading || plan.reading || session.unread !== null}
      unread={session.unread !== null}
      waits={waits}
      cancelling={cancelling}
      targetStale={target.reading || (read !== null && session.unread !== null && !askedAfter(read, session.unread))}
      reading={session.reading || plan.reading}
      onRetry={() => {
        void session.refresh()
        readAgain()
      }}
      now={now}
      target={target.state}
      reload={{ account: account.reload, plan: plan.reload, target: target.reload }}
      ui={{ confirmHalt, cancelFor, targetOpen, busy, problem }}
      onOpenTab={onOpenTab}
      on={{
        setConfirmHalt,
        setCancelFor: (change) => {
          setCancelFor(change)
          focusCard(change ? 'target-keep' : 'target-cancel')
        },
        setTargetOpen,
        // The same way as on the phone: what becomes of it is kept and said by `flight.ts`, wherever the owner goes.
        halt: () => requestHalt(gateway),
        cancelTarget: async (shown) => {
          setProblem('')
          const out = await requestCancel(gateway, shown, () => here.current)
          if (!out || out.ok) return
          if (out.moved) moved(out.moved.waiting)
          else setProblem(out.message)
        },
        signOut: () => act(session.signOut),
        proposed: () => {
          // A read that fails keeps the screen: the window stays with what it says about the proposal.
          void session.refresh()
          target.reload()
        },
      }}
    />
  )
}

export interface HomeViewProps {
  status: Status
  /** A halt taken and not read back: nothing says what there is to do until it is. */
  taken?: { unread: boolean } | null
  /** A halt on its way; `slow` once it may be sent again. */
  sending?: { slow: boolean } | null
  account: Resource<Account>
  plan: Resource<Plan | null>
  /** The status or the plan is being read again, or the status could not be: what there is to do is not known. */
  unsure?: boolean
  /** The code of the last check; null while it is not read. */
  checkCode?: string | null
  /** One of the two is being read; `onRetry` asks again for everything. */
  reading?: boolean
  onRetry?(): void
  /** `status` is from an earlier read: what it says of a waiting change may no longer hold (#189). */
  unread?: boolean
  /** The change that waits (flight.ts), or null when none does. */
  waits?: Waiting | null
  /** A cancel on its way; `slow` once it may be sent again, `shown` when it is for the change on the screen. */
  cancelling?: { slow: boolean; shown: boolean } | null
  /** `target` is being read again, or was asked for before the newest status read that failed: it is not current. */
  targetStale?: boolean
  now: Date
  target: Resource<TargetState>
  reload: { account(): void; plan(): void; target(): void }
  ui: { confirmHalt: boolean; /** The change whose cancel is being confirmed. */ cancelFor: TargetView | null; targetOpen: boolean; busy: boolean; problem: string }
  onOpenTab(tab: 'rebalance' | 'log'): void
  on: {
    setConfirmHalt(v: boolean): void
    setCancelFor(v: TargetView | null): void
    setTargetOpen(v: boolean): void
    halt(): Promise<void>
    cancelTarget(shown: TargetView): Promise<void>
    signOut(): Promise<void>
    proposed(): void
  }
}

/** What Home shows for the data it was given. No gateway in here, so a test renders it from any answers it likes. */
export function HomeView({ status, taken = null, sending = null, account, plan, checkCode = 'OK', unsure = false, reading = false, unread = false, waits = null, cancelling = null, targetStale = false, onRetry, now, target, reload, ui, onOpenTab, on }: HomeViewProps) {
  // A taken halt leaves the plan unused, so no word to place, no refusal and no "nothing to do" comes before it.
  const current = plan.status === 'ready' && !unsure && !taken ? plan.data : undefined
  const state = homeState(status, current)
  const detail = current && (state === 'plan' || state === 'short') ? planDetail(current, now) : null
  const blocked = state === 'idle' ? blockedText(account.status === 'ready' ? account.data.positions : null, checkCode) : null
  const values: HomeValues | null = account.status === 'ready' ? homeValues(account.data) : null
  const weights = weightVerdict(account.status === 'ready' ? account.data : null, values)
  // Green only when the last check was read and every weight is known and inside its range.
  const neutral = state === 'idle' && !blocked && (checkCode === null || !weights.inside)
  const text = taken
    ? { glyph: STATE_TEXT.unknown.glyph, title: HALT_TAKEN_TITLE, detail: haltTakenDetail(taken.unread), help: undefined }
    : blocked
    ? { glyph: '!', title: BLOCKED_TITLE, detail: blocked }
    : neutral
      ? { glyph: '–', title: '지금 낼 계획 없음', detail: neutralDetail(account.status, weights) }
      : detail === null ? STATE_TEXT[state] : { ...STATE_TEXT[state], detail }
  // What a read takes away here hands the focus to the line that says what there is to do.
  const kept = useFocusKept('[data-testid="home-status"]')
  const pendingView = waits?.view ?? null
  const healthy = ledgerOk(status)
  // Gone only where it is known that there is nothing to halt, as in the phone's menu (docs/CONTRACT.md §8.10 H2).
  const haltable = !taken && !(status.halted && !unread)
  const waiting = sending !== null && !sending.slow
  const cancelWaits = cancelling !== null && !cancelling.slow

  return (
    <div className="acct-stack" data-testid="home" {...kept}>
      <h1 className="acct-h1">홈</h1>

      <div className="acct-state" data-state={blocked ? 'blocked' : neutral ? 'quiet' : state} data-testid="home-status" data-says={taken ? 'halt' : undefined} role="status" tabIndex={-1}>
        <span className="acct-state__glyph" aria-hidden="true">
          {text.glyph}
        </span>
        <div>
          <p className="acct-state__title">{text.title}</p>
          <p className="acct-state__detail">
            {text.detail}
            {text.help ? <> <HelpTip title={text.title} paragraphs={text.help} /></> : null}
          </p>
          {state === 'unknown' && (reading || (taken !== null && !taken.unread)) && onRetry ? <SlowRetry onRetry={onRetry} /> : null}
          {/* The notice above the screen gives way to this card (AccountScreen), so the retry is here. */}
          {taken?.unread && !reading && onRetry ? (
            <button type="button" className="btn" onClick={onRetry} data-testid="halt-reread">
              다시 시도
            </button>
          ) : null}
        </div>
      </div>

      {status.halted ? (
        <div className="acct-notice acct-notice--stop" data-testid="halted-note">
          <p>
            정지한 쪽: {haltedByText(status.haltedBy)} · {kst(status.haltedAt)} (한국 시간)
          </p>
          <HaltCodes codes={status.haltCodes} className="acct-codes" />
          {/* That only the Mac resumes is said once, in the state line above. The three cards are drawn only when the account was read,
              so a note that names them is shown only then: while it is read or could not be, there is no value to call the last read one. */}
          {account.status === 'ready' ? <p>“평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다.</p> : null}
        </div>
      ) : null}

      <Columns
        main={
          account.status === 'ready' && values ? (
            <>
              <Card testId="home-total">
                <p className="acct-label">평가액</p>
                <p className="acct-big">{values.usd ? usd(account.data.totalUsd) : UNKNOWN}</p>
                <p className="acct-value">
                  {values.krw ? krw(account.data.totalKrw) : `원화 ${UNKNOWN}`} <span className="acct-muted">· 환율 {values.fx ? account.data.fxUsdKrw : UNKNOWN}</span>
                </p>
                <p className="acct-value" data-testid="home-cash">
                  현금(달러) {values.cash ? <>{usd(account.data.cashUsd)} <span className="acct-muted">· {krw(account.data.cashKrw)}</span></> : UNKNOWN}
                </p>
                {values.why ? <p className="acct-muted" data-testid="home-unknown">{values.why}</p> : null}
                {account.data.asOf === null ? null : status.halted || account.data.stale ? (
                  <p className="acct-stale">마지막으로 읽은 값 · {kst(account.data.asOf)} (한국 시간)</p>
                ) : (
                  <p className="acct-muted">{kst(account.data.asOf)} 기준 (한국 시간)</p>
                )}
              </Card>

              <Card title="평가액 추이">
                <ValueTrend curve={account.data.curve} note="입출금 포함" />
              </Card>
            </>
          ) : (
            <Loaded resource={account} reload={reload.account} what="계좌">
              {() => null}
            </Loaded>
          )
        }
        side={
          <>
            {account.status === 'ready' && values ? (
              <Card title="비중과 밴드">
                {account.data.positions.length === 0 ? <p className="acct-muted">보유 종목이 없습니다.</p> : null}
                <ul className="acct-list">
                  {account.data.positions.map((p) => {
                    // A band computed from a weight that is not known says nothing.
                    const known = p.band === 'untracked' || weightKnown(p, values)
                    const priced = priceKnown(p, values)
                    return (
                    <li className="acct-position" key={p.symbol} data-testid="position-row" data-symbol={p.symbol} data-band={known ? p.band : 'unknown'}>
                      <div className="acct-position__head">
                        <span className="acct-position__symbol">{p.symbol}</span>
                        <span className="title-tip">
                          <span className="acct-position__band" data-band={known ? p.band : 'unknown'}>
                            {known ? bandLabel(p.band) : UNKNOWN}
                          </span>
                          {p.band === 'untracked' ? <HelpTip title={`${p.symbol} ${bandLabel(p.band)}`} align="end" paragraphs={['목표에 없는 보유입니다. 계획은 이 종목을 사거나 팔지 않습니다.']} /> : null}
                        </span>
                      </div>
                      <p className="acct-value">
                        {p.qty}주 · {priced || p.qty === 0 ? usd(p.valueUsd) : UNKNOWN} <span className="acct-muted">· 현재가 {priced ? usd(p.priceUsd) : UNKNOWN}</span>
                      </p>
                      {p.band === 'untracked' ? null : (
                        <>
                          {known ? <RangeBar position={p} /> : null}
                          <p className="acct-muted acct-position__nums">
                            현재 {known ? pctText(p.weightPct) : UNKNOWN} ·{' '}
                            {p.upperPct > p.lowerPct ? `범위 ${pctText(p.lowerPct)}–${pctText(p.upperPct)}` : '범위 폭 0(밴드가 없거나 폭이 0)'} · 목표 {pctText(p.targetPct)}
                          </p>
                        </>
                      )}
                    </li>
                    )
                  })}
                </ul>
              </Card>
            ) : null}

            <Card title="상태">
              <dl className="acct-facts">
                <div>
                  <dt>마지막 관측</dt>
                  <dd>{kst(status.lastSnapshotAt)}</dd>
                </div>
                <div>
                  <dt>시세 경과</dt>
                  <dd>{status.quoteAgeSec === null ? '없음' : `${status.quoteAgeSec}초`}</dd>
                </div>
                <div>
                  <dt>다음 점검</dt>
                  <dd>{status.halted ? HALTED_TITLE : kst(status.nextCheckAt)}</dd>
                </div>
                <div>
                  <dt>미체결 주문</dt>
                  <dd>{status.liveOrders}건</dd>
                </div>
                <div>
                  <dt>장부</dt>
                  <dd data-testid="home-ledger">
                    {healthy ? '정상' : '확인 필요'} <span className="acct-muted">· #{status.ledger.headSeq}</span>
                  </dd>
                </div>
              </dl>
              <button type="button" className="btn btn--quiet acct-btn acct-btn--link" onClick={() => onOpenTab('log')}>
                기록 보기
              </button>
              {waits ? (
                <div className="acct-pending" data-testid="target-pending">
                  <p>
                    목표 변경이 대기 중입니다. {kstLong(waits.from)} (한국 시간)부터 적용됩니다.
                  </p>
                  {/* While the status is unread, only a target asked for later that is current says what waits now (#189). */}
                  {unread && (!waits.later || targetStale) ? <p className="acct-stale">마지막으로 읽은 값입니다. 지금도 대기 중인지는 알 수 없습니다.</p> : null}
                  {pendingView ? <TargetSummary view={pendingView} /> : null}
                  {/* A change that could not be read cannot be named, so it is not offered for a cancel. */}
                  {pendingView === null ? null : ui.cancelFor && sameChange(ui.cancelFor, pendingView) ? (
                    <div className="acct-actions acct-actions--stacked">
                      {/* Keeping stands where the press that asked was, so a second press there cancels nothing.
                          It promises nothing while the cancel is on its way. */}
                      <button type="button" className="btn acct-btn" data-testid="target-keep" aria-disabled={cancelling?.shown ?? false} onClick={() => (cancelling?.shown ? undefined : on.setCancelFor(null))}>
                        그대로 두기
                      </button>
                      {/* Kept focusable while it waits, so that the focus is not lost with the press. */}
                      <button
                        type="button"
                        className="btn btn--strong acct-btn"
                        aria-disabled={cancelWaits}
                        onClick={() => (cancelWaits ? undefined : void on.cancelTarget(pendingView))}
                        data-testid="target-cancel-confirm"
                      >
                        대기 중인 변경 취소
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="btn acct-btn" aria-disabled={cancelWaits} onClick={() => (cancelWaits ? undefined : on.setCancelFor(pendingView))} data-testid="target-cancel">
                      변경 취소…
                    </button>
                  )}
                </div>
              ) : null}
            </Card>

            <Card title="조작">
              {ui.problem ? (
                <p className="acct-notice" role="alert" data-testid="action-error">
                  {ui.problem}
                </p>
              ) : null}
              {haltable ? (
                ui.confirmHalt ? (
                  // The question takes the focus, not its button: Enter pressed twice on 주문 정지… must not halt.
                  <div className="acct-confirm" role="group" aria-label="주문 정지 확인" tabIndex={-1}>
                    <p>{HALT_QUESTION}</p>
                    <p>
                      {ORDERS_STAY_TEXT} {RESUME_ON_MAC}
                    </p>
                    {sending ? (
                      <p role="status" data-testid="halt-state" data-says="halt-sending">
                        {HALT_SENDING_TEXT}
                      </p>
                    ) : null}
                    <div className="acct-actions">
                      {/* Kept focusable while it waits, so that the focus stays where the press was. */}
                      <button
                        type="button"
                        className="btn btn--strong btn--danger acct-btn"
                        aria-disabled={waiting}
                        onClick={() => (waiting ? undefined : void on.halt())}
                        data-testid="halt-confirm"
                        data-resends=""
                      >
                        {sending && !waiting ? '다시 보내기' : '지금 정지'}
                      </button>
                      <button
                        type="button"
                        className="btn acct-btn"
                        onClick={() => {
                          on.setConfirmHalt(false)
                          focusIfLost('[data-testid="halt-button"]')
                        }}
                      >
                        {sending ? '닫기' : '취소'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn--danger acct-btn acct-btn--block"
                    onClick={() => {
                      on.setConfirmHalt(true)
                      focusIfLost('[aria-label="주문 정지 확인"]')
                    }}
                    data-testid="halt-button"
                  >
                    주문 정지…
                  </button>
                )
              ) : null}
              <button type="button" className="btn acct-btn acct-btn--block" onClick={() => on.setTargetOpen(true)} data-testid="target-open">
                목표 변경…
              </button>
              <PushToggle />
              <button type="button" className="btn btn--quiet acct-btn acct-btn--block" onClick={() => void on.signOut()} disabled={ui.busy || cancelWaits} data-testid="logout">
                로그아웃
              </button>
            </Card>
          </>
        }
      />

      {plan.status === 'error' ? <ErrorBox error={plan.error} onRetry={reload.plan} /> : null}
      {target.status === 'error' ? <ErrorBox error={target.error} onRetry={reload.target} /> : null}

      <TargetDialog
        open={ui.targetOpen}
        onClose={() => on.setTargetOpen(false)}
        onProposed={on.proposed}
      />
    </div>
  )
}

/** The contents of a target in a few lines: weights, limits and the rule in words. */
export function TargetSummary({ view }: { view: TargetView }) {
  return (
    <ul className="acct-codes" data-testid="target-summary">
      {view.assets.map((a) => (
        <li key={a.symbol}>
          <strong>{a.symbol}</strong> {bpText(a.weightBp)}
          {a.lowerBp !== undefined || a.upperBp !== undefined ? ` (${a.lowerBp === undefined ? '밴드' : bpText(a.lowerBp)}–${a.upperBp === undefined ? '밴드' : bpText(a.upperBp)})` : ''}
        </li>
      ))}
      <li>{ruleText(view)}</li>
    </ul>
  )
}

export const bpText = (bp: number): string => `${(bp / 100).toFixed(2)}%`

export function ruleText(view: TargetView): string {
  const r = view.rule
  switch (r.kind) {
    case 'none':
      return '규칙: 리밸런싱 없음(추가 자금만)'
    case 'calendar':
      return `규칙: 달력(${{ monthly: '매월', quarterly: '분기', semiannual: '반기', annual: '매년' }[r.period]})`
    case 'interval':
      return `규칙: ${r.months}개월마다(${r.startMonth}부터)`
    case 'band':
      return `규칙: 밴드 ${bpText(r.bandBp)}p, ${r.policy === 'full' ? '전체를 목표로' : '이탈 종목만 목표로'}`
    case 'composite':
      return `규칙: 복합, 밴드 ${bpText(r.bandBp)}p, ${r.policy === 'full' ? '전체를 목표로' : '이탈 종목만 목표로'}`
  }
}
