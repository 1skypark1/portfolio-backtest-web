// The phone's home (#184): the total, what there is to do, the weights against their ranges and the trend. A quiet day is
// one short card; a plan, a short of dollars, a halt or old values take that same place and grow. A value the gateway does
// not know is never written as 0 (homeValues.ts).

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Account, Gateway, GatewayError, Plan, Position, Status } from '../api/gateway'
import { StatusIcon } from '../components/controls'
import { HelpTip } from '../components/HelpTip'
import { skipPlan } from '../features/account/accountActions'
import { HALT_TAKEN_TITLE, HALTED_TITLE, NO_NEW_PLAN_TEXT, RESUME_ON_MAC, haltTakenDetail } from '../features/account/haltMessage'
import { homeNow, type HomeNow } from '../features/account/homeNow'
import { bandLabel, codeLabel, haltedByText, ledgerOk } from '../features/account/labels'
import { kst, kstLong, krw, pctText, usd } from '../features/account/money'
import { RangeBar, rangeWords } from '../features/account/parts'
import { CHECK_FIRST_TEXT, cutoffPassed, placingOf, rowSentences, toPlace, whichRows, BY_HAND_TEXT, HALTED_PLAN_TEXT, LAST_PLAN_TEXT, NO_ORDERS_TEXT } from '../features/account/placing'
import { SlowRetry } from '../features/account/ui'
import { useNow } from '../features/account/useNow'
import { hasRanges, weightRange, type WeightRange } from '../features/account/weightRange'
import type { Resource } from '../features/account/useResource'
import { assetColorVar } from '../lib/palette'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'
import { focusIfLost } from '../components/focus'
import { deadlineText, readText, roundWhole } from './homeText'
import { useFlight } from './useFlight'
import { ValueTrend } from '../features/account/ValueTrend'
import { Chevron, STATE_MARK, StateHead } from './StateHead'
import { OUTAGE_SOON, OUTAGE_TITLE, OutageHelp, ReadFailure, outage } from './PhoneHomeError'
import { UNKNOWN, homeValues, priceKnown, weightKnown, type HomeValues } from '../features/account/homeValues'
import { BLOCKED_TITLE } from '../features/account/blocked'
import { LegRows, PlanSheet, ShortNote } from './PhoneHomePlan'
import { sameSaid, saidNow, saidWhile, type Reading, type Unread } from './homeSaid'
import { Sheet } from '../components/Sheet'
import './home.css'

export interface PhoneHomeViewProps {
  status: Status
  account: Resource<Account>
  plan: Resource<Plan | null>
  gateway: Gateway
  reload: { account(): void; plan(): void }
  /** Set where the shown value is not from the last read, with why. */
  unread?: Unread
  /** Set where a read is on its way over what is shown. */
  reading?: Reading
  /** How many reads of the plan have answered. */
  planReads?: number
  /** The code of the last check; null while it is not read (#190). */
  checkCode?: string | null
  /** Reads everything again. */
  onRetry?(): void
  /** The menu's target sheet, and the menu itself, for what the home only points at. */
  onOpenTarget(): void
  /** What works without a connection, or null when nothing does (openTabs.ts). */
  openText?: string | null
  onOpenMenu(): void
}

export function PhoneHomeView({ status, account, plan, gateway, reload, unread = {}, reading = {}, planReads = 0, onRetry, onOpenTarget, onOpenMenu, checkCode = 'OK', openText = null }: PhoneHomeViewProps) {
  const [planOpen, setPlanOpen] = useState(false)
  const [symbol, setSymbol] = useState<string | null>(null)
  const [totalOpen, setTotalOpen] = useState(false)
  // The card says 「오늘」 and 「내일」 and stops saying to place orders at the cutoff, and the read time leaves today's date
  // out: a screen left open has to say all of it again.
  const now = useNow()
  // A halt the gateway took and the status on the screen does not have yet: nothing says what there is to do until it has.
  const { halt } = useFlight()
  const taken = status.halted ? null : halt
  const data = account.status === 'ready' ? account.data : null
  const current = plan.status === 'ready' ? plan.data : null
  const healthy = ledgerOk(status)
  const values = data ? homeValues(data) : null
  const against = data && hasRanges(data) ? '허용 범위' : '목표'
  const neverRead = data !== null && data.asOf === null
  const position = data?.positions.find((p) => p.symbol === symbol) ?? null
  const old = status.halted || data?.stale === true || Boolean(unread.status ?? unread.account)
  // While they are read again, what is said of failed reads does not change with every answer (homeSaid.ts).
  const known = saidNow(unread, reading, { account: data !== null, plan: plan.status === 'ready' })
  const [settled, setSettled] = useState(known)
  if (!reading.status && !reading.account && !reading.plan && !sameSaid(settled, known)) setSettled(known)
  const { unread: said, answered } = saidWhile(settled, known, reading)
  const doubt = Boolean(said.status ?? said.plan)
  // A status or a plan being read again may have changed already: nothing says to place an order until it has answered.
  const held = Boolean(reading.status || reading.plan)

  // After a skip the card says something else: the focus goes to it, once the sheet has closed (the sheet closes in an
  // effect of its own, which runs before this one).
  const skipped = useRef(false)
  useEffect(() => {
    if (planOpen || !skipped.current) return
    skipped.current = false
    document.querySelector<HTMLElement>('[data-testid="home-status"]')?.focus()
  }, [planOpen])
  const closeSkipped = (): void => {
    skipped.current = true
    setPlanOpen(false)
  }
  const [skipBusy, setSkipBusy] = useState(false)
  // A skip's failure belongs to its plan. It is kept while the sheet is closed, so one that comes back late is said on the
  // card; once a read no longer has that plan, it stays until the read after that one. Closing the sheet drops it.
  const [failed, setFailed] = useState<{ planId: string; message: string; goneAt: number | null } | null>(null)
  if (failed && plan.status === 'ready' && plan.data?.planId !== failed.planId) {
    if (failed.goneAt === null) setFailed({ ...failed, goneAt: planReads })
    else if (planReads > failed.goneAt) setFailed(null)
  }
  // Read again after an answer that was lost: it was skipped after all.
  if (failed && plan.status === 'ready' && plan.data?.planId === failed.planId && plan.data.state === 'SKIPPED') setFailed(null)
  const skipError = failed?.message ?? ''
  const openNow = useRef(planOpen)
  openNow.current = planOpen
  const closePlan = (): void => {
    setPlanOpen(false)
    setFailed(null)
    focusIfLost('[data-testid="home-status"]')
  }
  const skip = async (planId: string): Promise<boolean> => {
    setSkipBusy(true)
    setFailed(null)
    const outcome = await skipPlan(gateway, planId)
    setSkipBusy(false)
    if (outcome.ok) {
      reload.plan()
      if (openNow.current) closeSkipped()
      return true
    }
    setFailed({ planId, message: outcome.message, goneAt: null })
    if (outcome.refresh) reload.plan()
    return false
  }
  const closePosition = (): void => {
    setSymbol(null)
    focusIfLost('[data-testid="home-status"]')
  }

  // A read made again can take away what has the focus (a row, a notice, a button of a sheet): it goes to what held it.
  const focused = useRef<{ node: Element; sheet: string | null } | null>(null)
  useLayoutEffect(() => {
    const last = focused.current
    if (!last || last.node.isConnected) return
    focused.current = null
    focusIfLost(last.sheet ? `[data-testid="${last.sheet}"] .settings__close` : '[data-testid="home-status"]')
  })

  const title = <h1 className={data ? 'visually-hidden' : 'phome__h1'}>홈</h1>
  const again = reading.status || reading.account || reading.plan ? ' · 다시 읽는 중' : ''

  const total =
    data && values ? (
    <div className="phome__total">
      <BigNumber
        label="총 평가액"
        value={values.usd ? usd(roundWhole(data.totalUsd)) : UNKNOWN}
        testId="home-total"
        note={
          <>
            <button type="button" className="phome__krw" data-testid="home-total-open" aria-haspopup="dialog" onClick={() => setTotalOpen(true)}>
              {values.krw ? krw(roundWhole(data.totalKrw)) : `원화 ${UNKNOWN}`}
              <span className="visually-hidden">, 환율과 현금 보기</span>
              <Chevron />
            </button>
            {/* Short beside the won; values that are not current say it in full on a line of their own. */}
            {neverRead ? null : (
              <span className={old ? 'phome__line phome__old' : 'phome__read'} data-testid="home-asof">
                {old ? (
                  <>
                    마지막으로 읽은 값 · <span className="phome__nw">{kst(data.asOf)}</span> <span className="phome__nw">(한국 시간)</span>
                  </>
                ) : (
                  <>
                    <span className="phome__nw">{readText(data.asOf ?? '')} 기준</span>
                    <span className="visually-hidden"> (한국 시간)</span>
                  </>
                )}
                {again}
              </span>
            )}
            {values.why ? (
              <span className="phome__line phome__why" data-testid="home-unknown">
                {values.why}
              </span>
            ) : null}
          </>
        }
      />
    </div>
      ) : account.status === 'error' ? (
    <div className="pcard pcard--warn">
      <ReadFailure error={account.error} failed="account" first onRetry={reload.account} glyph />
    </div>
      ) : (
    <div className="pcard">
      <p className="acct-muted" role="status">
        계좌를 읽는 중입니다.
      </p>
      <SlowRetry onRetry={reload.account} />
    </div>
    )
  const first = homeNow({
    status,
    taken,
    account,
    plan,
    checkCode,
    unread: { status: Boolean(said.status), account: Boolean(said.account), plan: Boolean(said.plan) },
    // The service on the Mac is down only when the status read itself is out, and nothing else answered.
    serviceDown: outage(said.status) && !answered,
  })
  const todo = first.kind === 'taken' ? (
    <HaltTaken unread={first.unread} failure={said.status} answered={answered} onRetry={onRetry} />
  ) : (
    <StateCard first={first} answered={answered} accountFailed={account.status === 'error'} now={now} status={status} account={data} plan={plan} reload={reload.plan} unread={said} held={held} reading={held || Boolean(reading.account)} onRetry={onRetry} skipError={planOpen ? '' : skipError} onOpenPlan={() => setPlanOpen(true)} />
  )
  const slots = [<Fragment key="total">{total}</Fragment>, <Fragment key="todo">{todo}</Fragment>]

  return (
    <div
      className="phome"
      data-testid="home"
      onFocus={(event) => (focused.current = { node: event.target, sheet: event.target.closest('dialog')?.getAttribute('data-testid') ?? null })}
    >
      {title}

      {/* A taken halt stands before every card. The total is a number, so it stays on top; the account's cards do not. */}
      {taken && !(data && values) ? slots.reverse() : slots}

      {status.targetPending ? (
        <button type="button" className="phome__notice" data-testid="home-target-pending" onClick={onOpenTarget}>
          <StatusIcon kind="warning" />
          <span>
            목표 변경 대기 중 · <span className="phome__nw">{kstLong(status.targetPending.effectiveAt)}</span> <span className="phome__nw">(한국 시간)부터</span> 적용
          </span>
          <Chevron />
        </button>
      ) : null}
      {healthy ? null : (
        <button type="button" className="phome__notice" data-testid="home-ledger" onClick={onOpenMenu}>
          <StatusIcon kind="warning" />
          <span>장부 확인 필요</span>
          <Chevron />
        </button>
      )}

      {/* Before the first read there is nothing to weigh or draw; the total and the card say so. */}
      {data && values && !neverRead ? (
        <>
          <div className="psec">
            <h2>비중</h2>
            <span>{old ? '마지막으로 읽은 비중' : '현재'} · {against}</span>
          </div>
          {data.positions.length === 0 ? (
            <div className="pcard">
              <p className="acct-muted">보유 종목이 없습니다.</p>
            </div>
          ) : (
            <div className="pcard pcard--rows phome__weights">
              <Stack positions={data.positions} values={values} />
              <CardList label={`비중과 ${against}`}>
                {data.positions.map((p) => (
                  <CardRow
                    key={p.symbol}
                    testId="position-row"
                    chevron={false}
                    title={
                      <>
                        <span className="pdot" style={{ background: assetColorVar(p.symbol) }} aria-hidden="true" />
                        {p.symbol}
                      </>
                    }
                    detail={<PositionLine position={p} range={weightRange(data, p)} />}
                    value={p.band === 'untracked' ? '' : <Weight position={p} range={weightRange(data, p)} known={weightKnown(p, values)} />}
                    onOpen={() => setSymbol(p.symbol)}
                  />
                ))}
              </CardList>
            </div>
          )}
          <div className="psec">
            <h2>평가액 추이</h2>
            <span>입출금 포함</span>
          </div>
          <section className="pcard phome__trend" aria-label="평가액 추이" data-testid="home-trend">
            <ValueTrend curve={data.curve} />
            {values.usd || data.curve.length === 0 ? null : <p className="acct-muted">마지막 점은 지금 값이 아닙니다. 지금 평가액은 알 수 없습니다.</p>}
          </section>
        </>
      ) : null}
      {account.status === 'error' && openText ? <p className="phome__open">{openText}</p> : null}

      <Sheet open={totalOpen && data !== null} onClose={() => setTotalOpen(false)} title="평가액" testId="total-sheet">
        {data ? (
          <dl className="acct-facts">
            <div>
              <dt>평가액</dt>
              <dd>{values?.usd ? usd(data.totalUsd) : UNKNOWN}</dd>
            </div>
            <div>
              <dt>원화</dt>
              <dd>{values?.krw ? krw(data.totalKrw) : UNKNOWN}</dd>
            </div>
            <div>
              <dt>환율</dt>
              <dd>{values?.fx ? data.fxUsdKrw : UNKNOWN}</dd>
            </div>
            <div data-testid="home-cash">
              <dt>현금(달러)</dt>
              <dd>
                {values?.cash ? `${usd(data.cashUsd)} · ${krw(data.cashKrw)}` : UNKNOWN}
              </dd>
            </div>
            <div>
              <dt>{old && !neverRead ? '마지막으로 읽은 값' : '기준'}</dt>
              <dd>{neverRead ? UNKNOWN : `${kst(data.asOf)} (한국 시간)`}</dd>
            </div>
          </dl>
        ) : null}
        {values?.why ? <p className="acct-muted">{values.why}</p> : null}
      </Sheet>
      <PlanSheet open={planOpen} onClose={closePlan} plan={current} read={data && data.asOf !== null ? { asOf: data.asOf, stale: data.stale } : null} halted={status.halted || taken !== null} doubt={doubt} unread={Boolean(unread.plan)} held={held} onRetry={onRetry} now={now} skipping={{ busy: skipBusy, error: skipError, run: skip }} />
      <Sheet open={symbol !== null} onClose={closePosition} title={symbol ?? ''} testId="position-sheet">
        {symbol === null ? null : position ? (
          <PositionDetails position={position} range={weightRange(data!, position)} values={values!} readAt={old ? (data?.asOf ?? null) : undefined} />
        ) : (
          <p className="acct-value">이제 보유 목록에 없습니다.</p>
        )}
      </Sheet>
    </div>
  )
}

const weightShort = (value: number): string => (Number.isFinite(value) ? `${value.toFixed(1)}%` : pctText(value))
/** A number the gateway gave, without the zeros that say nothing: 5.00 reads 5. */
const trimmed = (value: number): string => (Number.isFinite(value) ? String(Number(value.toFixed(2))) : pctText(value))

const rangeText = (p: Position): string => rangeWords(p, (lower, upper) => `허용 ${trimmed(lower)}–${trimmed(upper)}%`)

/** Each target symbol's share of the whole, in its colour. Only a picture: every share is written in its row. */
function Stack({ positions, values }: { positions: readonly Position[]; values: HomeValues }) {
  const held = positions.filter((p) => p.band !== 'untracked' && p.weightPct > 0)
  if (!values.weights || held.length === 0) return null
  return (
    <div className="pstack" aria-hidden="true">
      {held.map((p) => (
        <i key={p.symbol} style={{ flexGrow: p.weightPct, background: assetColorVar(p.symbol) }} />
      ))}
    </div>
  )
}

function PositionLine({ position, range }: { position: Position; range: WeightRange }) {
  if (position.band === 'untracked') return <span className="phome__band" data-band="untracked">{bandLabel(position.band)}</span>
  return <span>{range.kind === 'range' ? rangeText(position) : `목표 ${trimmed(position.targetPct)}%`}</span>
}

/** The bar against the range, then the weight, with the word when it is outside. */
function Weight({ position, range, known }: { position: Position; range: WeightRange; known: boolean }) {
  if (!known) return <span className="phome__pct">{UNKNOWN}</span>
  const out = range.verdict === 'inside' ? null : range.verdict
  return (
    <span className="phome__weight" style={{ '--asset': assetColorVar(position.symbol) } as React.CSSProperties}>
      <RangeBar position={position} range={range} phone />
      <span className="phome__pct" data-out={out !== null}>
        {/* One decimal here; whether it is outside is the gateway's, and the sheet has both decimals. */}
        {weightShort(position.weightPct)}
        {out === null ? null : (
          <span className="phome__band" data-band={out}>
            {bandLabel(out)}
          </span>
        )}
      </span>
    </span>
  )
}

/** `readAt` is given when the values are not current: a halt, old data or a read that failed. */
function PositionDetails({ position, range, values, readAt }: { position: Position; range: WeightRange; values: HomeValues; readAt?: string | null }) {
  const untracked = position.band === 'untracked'
  const priced = priceKnown(position, values)
  const known = weightKnown(position, values)
  // Without a range the target stands in the list below, once.
  const note = [range.kind === 'range' ? rangeText(position) : null, known && range.verdict !== null ? bandLabel(range.verdict) : null].filter((part) => part !== null).join(' · ')
  return (
    <>
      {readAt === undefined ? null : <p className="phome__old">마지막으로 읽은 값 · {kst(readAt)} (한국 시간)</p>}
      {untracked ? (
        <p className="acct-value">목표에 없는 보유입니다. 계획은 이 종목을 사거나 팔지 않습니다.</p>
      ) : (
        <div className="pcard" style={{ '--asset': assetColorVar(position.symbol) } as React.CSSProperties}>
          <BigNumber label="현재 비중" value={known ? pctText(position.weightPct) : UNKNOWN} note={note} />
          {known ? <RangeBar position={position} range={range} phone /> : null}
        </div>
      )}
      <dl className="acct-facts">
        <div>
          <dt>보유</dt>
          <dd>{position.qty}주</dd>
        </div>
        <div>
          <dt>평가액</dt>
          {/* Nothing held is worth 0 whatever the price is. */}
          <dd>{priced || position.qty === 0 ? usd(position.valueUsd) : UNKNOWN}</dd>
        </div>
        <div>
          <dt>현재가</dt>
          <dd>{priced ? usd(position.priceUsd) : UNKNOWN}</dd>
        </div>
        {untracked ? null : (
          <div>
            <dt>목표</dt>
            <dd>{pctText(position.targetPct)}</dd>
          </div>
        )}
      </dl>
    </>
  )
}

/** `quiet`: nothing to place, but not all is known to be well. */
type Tone = 'halted' | 'short' | 'plan' | 'executing' | 'idle' | 'quiet' | 'stale' | 'unknown'

const GLYPH: Record<Tone, ReactNode> = {
  halted: STATE_MARK.halted,
  short: <path d="M12 3.5v17M16.3 7.6C15.5 6.3 14 5.8 12 5.8c-2.3 0-4.2 1-4.2 3 0 4.2 8.7 2 8.7 6.3 0 2.1-2 3.1-4.5 3.1-2.2 0-3.900-.7-4.7-2.2" strokeWidth="2.2" />,
  plan: <path d="M7 7h12m-4-4 4 4-4 4M17 17H5m4-4-4 4 4 4" strokeWidth="2.2" />,
  executing: <path d="M20 12a8 8 0 1 1-8-8" strokeWidth="2.8" />,
  idle: <path d="m5 12.5 4.5 4.5L19 7.5" strokeWidth="2.8" />,
  stale: STATE_MARK.warn,
  unknown: STATE_MARK.plain,
  quiet: <path d="M6 12h12" strokeWidth="3" />,
}

interface StateProps {
  /** What comes first (homeNow.ts); a taken halt has its own card. */
  first: Exclude<HomeNow, { kind: 'taken' }>
  status: Status
  account: Account | null
  plan: Resource<Plan | null>
  reload(): void
  unread: Unread
  /** The status or the plan is being read again. */
  held: boolean
  /** Any of what the home shows is. */
  reading: boolean
  onRetry?(): void
  /** A skip that failed after its sheet was closed. */
  skipError: string
  now: Date
  onOpenPlan(): void
  accountFailed: boolean
  /** The account or the plan answered, so the Mac was reached. */
  answered: boolean
}

/**
 * The card after a halt was taken and before a status says so. It stands in place of everything the state card would say:
 * no plan, no refusal, no outage and no "nothing to do" comes before it.
 */
function HaltTaken({ unread, failure, answered, onRetry }: { unread: boolean; failure?: GatewayError | null; answered: boolean; onRetry?(): void }) {
  return (
    <section className="phome__state pcard" data-state="unknown" data-testid="home-status" data-says="halt" tabIndex={-1} aria-label="할 일">
      <StateHead role="status" mark={GLYPH.unknown}>
        <span className="pstate__title phome__title">{HALT_TAKEN_TITLE}</span>{' '}
        <span className="pstate__detail">{haltTakenDetail(unread)}</span>
      </StateHead>
      {failure ? (
        <div className="phome__unread" data-testid="home-unread">
          <ReadFailure error={failure} failed="status" answered={answered} onRetry={onRetry} titled={false} />
        </div>
      ) : onRetry ? (
        <SlowRetry onRetry={onRetry} />
      ) : null}
    </section>
  )
}

interface Said {
  tone: Tone
  title: string
  detail: string
}

const NO_PLAN_TO_LOOK_AT = '지금 검토할 계획이 없습니다.'
const todays = (current: Plan | null, otherwise: string): string => (current ? `오늘의 계획: ${codeLabel(current.state)}` : otherwise)
const nothing = (current: Plan | null, known: string): Said => ({ tone: 'quiet', title: '지금 낼 계획 없음', detail: current ? `${known} ${todays(current, '')}` : known })
// The gateway answered, so the Mac is on: what is missing is its read of the account.
const OLD: Said = { tone: 'stale', title: '데이터가 오래됨', detail: '예정된 점검에서 계좌를 읽지 못했습니다. 계속되면 Mac의 인터넷 연결을 확인하세요.' }

/** What the words about the open plan need: the plan's orders, how many rows are left and by when. */
interface Orders {
  orders: Plan | null
  left: number | null
  due: string
}

/** The words and the tone of what comes first (homeNow.ts). */
function saidOf(first: StateProps['first'], { orders, left, due }: Orders): Said {
  switch (first.kind) {
    case 'halted':
      return { tone: 'halted', title: HALTED_TITLE, detail: RESUME_ON_MAC }
    case 'blocked':
      return { tone: 'quiet', title: BLOCKED_TITLE, detail: first.why }
    case 'unread':
      if (first.what === 'down') return { tone: 'unknown', title: OUTAGE_TITLE, detail: OUTAGE_SOON }
      return { tone: 'unknown', title: first.what === 'status' ? '상태를 다시 읽지 못했습니다' : '계획을 다시 읽지 못했습니다', detail: orders ? `아래는 ${LAST_PLAN_TEXT}` : '지금 할 일이 있는지 알 수 없습니다.' }
    case 'checking':
      return first.planFailed ? { tone: 'unknown', title: '계획을 읽지 못함', detail: '할 일이 있는지 알 수 없습니다.' } : { tone: 'unknown', title: '확인하는 중', detail: '계획을 읽는 중입니다.' }
    case 'short':
      return { tone: 'short', title: orders ? `달러 ${usd(orders.dollars.shortUsd)} 부족` : '달러 부족', detail: due }
    case 'plan':
      return { tone: 'plan', title: orders ? (left === null ? `주문 ${orders.legs.length}건` : `남은 주문 ${left}건`) : '계획 있음', detail: due }
    case 'executing':
      return { tone: 'executing', title: '실행 중', detail: '모든 다리가 묶였습니다.' }
    case 'neverRead':
      // Never read: the data is not only old. With a plan of today that is over, its words stay as for any account.
      if (first.current) return first.old ? OLD : { tone: 'idle', title: '할 일 없음', detail: todays(first.current, '') }
      return { tone: first.old ? 'stale' : 'idle', title: '계좌를 아직 읽지 못함', detail: 'Mac이 켜져 있고 연결됐는지 확인하세요.' }
    case 'unweighed':
      return { tone: 'unknown', title: '비중을 알 수 없음', detail: first.ranged ? '범위 안인지 판정할 수 없습니다.' : NO_PLAN_TO_LOOK_AT }
    case 'stale':
    case 'staleUnweighed':
      return OLD
    case 'idle':
      return { tone: 'idle', title: '할 일 없음', detail: todays(first.current, first.ranged ? '비중이 모두 범위 안입니다.' : NO_PLAN_TO_LOOK_AT) }
    case 'quiet':
      switch (first.weights) {
        case 'out':
          return nothing(first.current, `${first.out}종목이 허용 범위 밖입니다.`)
        case 'loading':
          return nothing(first.current, '계좌를 읽는 중이라 비중은 아직 알 수 없습니다.')
        case 'failed':
          return nothing(first.current, '계좌를 읽지 못해 비중은 알 수 없습니다.')
        default:
          return nothing(first.current, first.kept ? '비중은 마지막으로 읽은 값입니다.' : NO_PLAN_TO_LOOK_AT)
      }
  }
}

/** The card that says what there is to do. A halt is in the danger colours, with its own word and icon. */
function StateCard({ first, answered, status, account, plan, reload, unread, held, reading, onRetry, skipError, now, onOpenPlan, accountFailed }: StateProps) {
  const current = plan.status === 'ready' ? plan.data : null
  const doubt = Boolean(unread.status ?? unread.plan)
  const failure = unread.status ?? unread.plan ?? unread.account
  const failedRead = unread.status ? 'status' : unread.plan ? 'plan' : 'account'
  const down = first.kind === 'unread' && first.what === 'down'
  const orders = current && (current.state === 'PROPOSED' || current.state === 'EXECUTING') ? current : null
  // Words that say to place the plan's orders. While it is read again they are held back where they stand (`held`), so
  // the card does not jump on every return.
  const placing = orders === null ? 'closed' : placingOf(orders, { halted: status.halted, doubt, held: false }, now)
  const mayPlace = placing === 'may'
  const left = orders !== null && whichRows(orders) === 'left' ? orders.legs.filter((leg) => leg.match === 'none').length : null
  let due = ''
  if (orders?.state === 'PROPOSED') {
    const at = deadlineText(orders.cutoffAt, now)
    if (placing === 'unfunded') due = '지금 낼 줄이 없습니다'
    else if (placing === 'placed') due = orders.funded ? '지금 낼 줄이 없습니다' : ''
    else if (!cutoffPassed(orders, now)) due = `${at}까지`
    else due = Number.isNaN(Date.parse(orders.cutoffAt)) ? '컷오프 지남' : `컷오프 지남 · ${at}`
  }

  const { tone, title, detail } = saidOf(first, { orders, left, due })
  const [shownFor, setShownFor] = useState<string | null>(null)
  // A halted plan, or one kept through an outage, is folded away until asked for, each plan on its own.
  const unfolded = current !== null && shownFor === current.planId
  const wash = tone === 'halted' ? ' pcard--stop' : tone === 'short' || tone === 'stale' ? ' pcard--warn' : ''
  const sentences = orders ? rowSentences(orders) : []
  const planButton = (label: string, look: string) => (
    <button type="button" className={`pbtn ${look}`} data-testid="plan-open" aria-haspopup="dialog" onClick={onOpenPlan}>
      {label}
    </button>
  )
  const noOrders = (withWords: boolean) => (
    <div className="phome__nobot">
      <p data-testid="home-no-orders-note">
        {NO_ORDERS_TEXT}
        {withWords && sentences.length === 0 ? <span className={held ? 'phome__held' : undefined}> {BY_HAND_TEXT}</span> : null}
      </p>
      {withWords && sentences.length > 0 ? (
        <ul className={held ? 'phome__sentences phome__held' : 'phome__sentences'}>
          {sentences.map(({ kind, text }) => (
            <li key={kind}>{text}</li>
          ))}
        </ul>
      ) : null}
      {withWords && orders && mayPlace && toPlace(orders) ? (
        <p className={held ? 'phome__check phome__held' : 'phome__check'} data-testid="check-first">
          {CHECK_FIRST_TEXT}
        </p>
      ) : null}
    </div>
  )

  return (
    <section className={`phome__state pcard${wash}`} data-state={tone} data-testid="home-status" tabIndex={-1} aria-label="할 일">
      <p className="visually-hidden" role="status">
        {title}
      </p>
      <StateHead
        tone={tone === 'halted' ? 'stop' : tone === 'idle' ? 'good' : tone === 'quiet' || tone === 'unknown' || tone === 'executing' ? 'plain' : 'warn'}
        mark={GLYPH[tone]}
        end={down ? <OutageHelp /> : (tone === 'idle' || tone === 'quiet') && !current && first.kind !== 'blocked' ? (
          <HelpTip title="계획이 나오는 때" paragraphs={['밴드를 벗어나거나 정해진 날이 오면, 장이 열려 있는 동안 계획이 나옵니다. 추가 자금은 내 메뉴에서 미리 계산해 볼 수 있습니다.']} />
        ) : null}
      >
        <span className="pstate__title phome__title">{title}</span>
        <span className="pstate__detail">
          {detail}
          {held ? ' · 다시 읽는 중' : ''}
        </span>
      </StateHead>
      {status.halted ? (
        <div className="phome__halt" data-testid="halted-note">
          <p>{NO_NEW_PLAN_TEXT}</p>
          <p>
            정지한 쪽: {haltedByText(status.haltedBy)} · <span className="phome__nw">{kst(status.haltedAt)}</span> <span className="phome__nw">(한국 시간)</span>
          </p>
          {/* A code without words of its own stands as it is, so that it can be reported. */}
          {status.haltCodes.length === 0 ? null : <p>{status.haltCodes.map((code) => codeLabel(code)).join(' · ')}</p>}
        </div>
      ) : null}
      {down ? (
        <div className="phome__unread" data-testid="home-unread">
          {onRetry ? (
            <button type="button" className="pbtn pbtn--primary" onClick={onRetry} data-testid="retry">
              다시 시도
            </button>
          ) : null}
        </div>
      ) : null}
      {status.halted || down ? (
        <>
          {current ? (
            <button type="button" className="pbtn pbtn--text" data-testid="halt-plan-toggle" aria-expanded={unfolded} onClick={() => setShownFor(unfolded ? null : current.planId)}>
              {down ? '마지막으로 읽은 계획' : '정지 전 계획'} {unfolded ? '접기' : '보기'}
            </button>
          ) : null}
          {current && unfolded ? (
            <div className="phome__orders">
              <p className="phome__ref">{down ? LAST_PLAN_TEXT : HALTED_PLAN_TEXT}</p>
              {orders ? <LegRows plan={orders} tifInSheet={orders.state === 'PROPOSED'} /> : null}
              {planButton('계획 자세히 보기', '')}
            </div>
          ) : null}
          {orders ? noOrders(false) : null}
        </>
      ) : (
        <>
          {orders ? (
            <div className="phome__orders">
              <LegRows plan={orders} tifInSheet={orders.state === 'PROPOSED'} />
              {orders.funded || !(mayPlace || placing === 'placed' || placing === 'unfunded') ? null : <ShortNote plan={orders} held={held} />}
              {orders.state === 'PROPOSED' ? noOrders(mayPlace || placing === 'placed') : null}
            </div>
          ) : null}
          {current ? planButton(orders ? '주문 계획 보기' : '오늘의 계획 보기', orders && !failure && !accountFailed && plan.status !== 'error' ? 'pbtn--primary' : '') : null}
        </>
      )}
      {account?.stale && account.asOf !== null && tone !== 'stale' ? (
        <p className="phome__stale-note" data-testid="home-stale">
          오래된 데이터입니다. <span className="phome__nw">{kst(account.asOf)}</span> <span className="phome__nw">(한국 시간)에</span> 읽은 값입니다.
        </p>
      ) : null}
      {skipError ? (
        <p className="acct-notice phome__skip-error" role="alert" data-testid="skip-error">
          건너뛰지 못했습니다. {skipError}
        </p>
      ) : null}
      {down ? null : failure ? (
        <div className="phome__unread" data-testid="home-unread">
          <p>다시 읽지 못했습니다. 화면의 값은 마지막으로 읽은 것입니다.</p>
          <ReadFailure error={failure} failed={failedRead} answered={answered} onRetry={onRetry} titled={!(tone === 'unknown' && failedRead !== 'account')} />
        </div>
      ) : plan.status === 'error' ? (
        <ReadFailure error={plan.error} failed="plan" first onRetry={reload} />
      ) : (reading || plan.status === 'loading') && onRetry ? (
        <SlowRetry onRetry={onRetry} />
      ) : null}
    </section>
  )
}
