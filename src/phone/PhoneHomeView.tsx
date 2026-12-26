// The phone's home (#158): the total, what there is to do, the weights against their ranges, a small trend. A quiet day is
// one short card; a plan, a short of dollars, a halt or old values take that same place and grow.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Account, Gateway, GatewayError, Plan, Position, Status } from '../api/gateway'
import { StatusIcon } from '../components/controls'
import { HelpTip } from '../components/HelpTip'
import { skipPlan } from '../features/account/accountActions'
import { RESUME_ON_MAC } from '../features/account/haltMessage'
import { homeState } from '../features/account/HomeScreen'
import { bandLabel, codeLabel, haltedByText, ledgerOk } from '../features/account/labels'
import { kst, kstLong, krw, pctText, usd } from '../features/account/money'
import { RangeBar } from '../features/account/parts'
import { cutoffPassed, placingOf, rowText, whichRows } from '../features/account/placing'
import { ErrorBox, Loaded, SlowRetry } from '../features/account/ui'
import { useNow } from '../features/account/useNow'
import type { Resource } from '../features/account/useResource'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'
import { focusIfLost } from '../components/focus'
import { deadlineText, readText, roundWhole } from './homeText'
import { useFlight } from './useFlight'
import { PhoneHomeCurve } from './PhoneHomeCurve'
import { LegRows, PlanSheet, ShortNote } from './PhoneHomePlan'
import { Sheet } from '../components/Sheet'
import './home.css'

interface Unread {
  status?: GatewayError | null
  account?: GatewayError | null
  plan?: GatewayError | null
}

interface Reading {
  status?: boolean
  account?: boolean
  plan?: boolean
}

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
  /** Reads everything again. */
  onRetry?(): void
  /** The menu's target sheet, and the menu itself, for what the home only points at. */
  onOpenTarget(): void
  onOpenMenu(): void
}

export function PhoneHomeView({ status, account, plan, gateway, reload, unread = {}, reading = {}, planReads = 0, onRetry, onOpenTarget, onOpenMenu }: PhoneHomeViewProps) {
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
  const position = data?.positions.find((p) => p.symbol === symbol) ?? null
  const old = status.halted || data?.stale === true || Boolean(unread.status ?? unread.account)
  const doubt = Boolean(unread.status ?? unread.plan)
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

  return (
    <div
      className="phome"
      data-testid="home"
      onFocus={(event) => (focused.current = { node: event.target, sheet: event.target.closest('dialog')?.getAttribute('data-testid') ?? null })}
    >
      <h1 className="visually-hidden">홈</h1>

      {data ? (
        <div className="phome__total">
          <BigNumber
            label="평가액"
            hideLabel
            value={usd(roundWhole(data.totalUsd))}
            testId="home-total"
            note={
              <>
                <button type="button" className="phome__krw" data-testid="home-total-open" aria-haspopup="dialog" onClick={() => setTotalOpen(true)}>
                  {krw(roundWhole(data.totalKrw))}
                  <span className="visually-hidden">, 환율과 현금 보기</span>
                  <span className="phome__chevron" aria-hidden="true" />
                </button>
                {/* Short beside the won; values that are not current say it in full on a line of their own. */}
                <span className={old ? 'phome__line phome__old' : 'phome__read'} data-testid="home-asof">
                  {old ? `마지막으로 읽은 값 · ${kst(data.asOf)}` : `${readText(data.asOf ?? '')} 기준`}
                  <span className={old ? undefined : 'visually-hidden'}> (한국 시간)</span>
                  {reading.status || reading.account || reading.plan ? ' · 다시 읽는 중' : ''}
                </span>
              </>
            }
          />
        </div>
      ) : (
        <div className="phome__total">
          <Loaded resource={account} reload={reload.account} what="계좌">
            {() => null}
          </Loaded>
        </div>
      )}

      <StateCard taken={taken} now={now} status={status} account={data} plan={plan} reload={reload.plan} unread={unread} held={held} reading={held || Boolean(reading.account)} onRetry={onRetry} skipError={planOpen ? '' : skipError} onOpenPlan={() => setPlanOpen(true)} />

      {status.targetPending ? (
        <button type="button" className="phome__notice" data-testid="home-target-pending" onClick={onOpenTarget}>
          <StatusIcon kind="warning" />
          목표 변경 대기 중 · {kstLong(status.targetPending.effectiveAt)} (한국 시간)부터 적용 <span aria-hidden="true">›</span>
        </button>
      ) : null}
      {healthy ? null : (
        <button type="button" className="phome__notice" data-testid="home-ledger" onClick={onOpenMenu}>
          <StatusIcon kind="warning" />
          장부 확인 필요 <span aria-hidden="true">›</span>
        </button>
      )}

      {data ? (
        <>
          {data.positions.length === 0 ? (
            <p className="acct-muted">보유 종목이 없습니다.</p>
          ) : (
            <CardList label="비중과 허용 범위">
              {data.positions.map((p) => (
                <CardRow
                  key={p.symbol}
                  testId="position-row"
                  title={p.symbol}
                  detail={<PositionLine position={p} />}
                  value={
                    p.band === 'untracked' ? (
                      ''
                    ) : (
                      <span className="phome__pct" data-out={p.band !== 'inside'}>
                        {/* One decimal here; whether it is outside is the gateway's, and the sheet has both decimals. */}
                        {weightShort(p.weightPct)}
                        {p.band === 'inside' ? null : (
                          <span className="phome__band" data-band={p.band}>
                            {bandLabel(p.band)}
                          </span>
                        )}
                      </span>
                    )
                  }
                  onOpen={() => setSymbol(p.symbol)}
                />
              ))}
            </CardList>
          )}
          <section className="phome__trend" aria-label="평가액 추이">
            <h2 className="visually-hidden">평가액 추이</h2>
            <PhoneHomeCurve curve={data.curve} />
          </section>
        </>
      ) : null}

      <Sheet open={totalOpen && data !== null} onClose={() => setTotalOpen(false)} title="평가액" testId="total-sheet">
        {data ? (
          <dl className="acct-facts">
            <div>
              <dt>평가액</dt>
              <dd>{usd(data.totalUsd)}</dd>
            </div>
            <div>
              <dt>원화</dt>
              <dd>{krw(data.totalKrw)}</dd>
            </div>
            <div>
              <dt>환율</dt>
              <dd>{data.fxUsdKrw}</dd>
            </div>
            <div data-testid="home-cash">
              <dt>현금(달러)</dt>
              <dd>
                {usd(data.cashUsd)} · {krw(data.cashKrw)}
              </dd>
            </div>
            <div>
              <dt>{old ? '마지막으로 읽은 값' : '기준'}</dt>
              <dd>{kst(data.asOf)} (한국 시간)</dd>
            </div>
          </dl>
        ) : null}
      </Sheet>
      <PlanSheet open={planOpen} onClose={closePlan} plan={current} halted={status.halted || taken !== null} doubt={doubt} unread={Boolean(unread.plan)} held={held} onRetry={onRetry} now={now} skipping={{ busy: skipBusy, error: skipError, run: skip }} />
      <Sheet open={symbol !== null} onClose={closePosition} title={symbol ?? ''} testId="position-sheet">
        {symbol === null ? null : position ? (
          <PositionDetails position={position} readAt={old ? (data?.asOf ?? null) : undefined} />
        ) : (
          <p className="acct-value">이제 보유 목록에 없습니다.</p>
        )}
      </Sheet>
    </div>
  )
}

const weightShort = (value: number): string => (Number.isFinite(value) ? `${value.toFixed(1)}%` : pctText(value))

const rangeText = (p: Position): string => (p.upperPct > p.lowerPct ? `범위 ${pctText(p.lowerPct)}–${pctText(p.upperPct)}` : '범위 폭 0(밴드가 없거나 폭이 0)')

function PositionLine({ position }: { position: Position }) {
  if (position.band === 'untracked') return <span className="phome__band" data-band="untracked">{bandLabel(position.band)}</span>
  return (
    <>
      <RangeBar position={position} phone />
      {/* The bar shows the range; a range of no width has nothing to show. */}
      <span className={position.upperPct > position.lowerPct ? 'visually-hidden' : 'phome__line'}>{rangeText(position)}</span>
    </>
  )
}

/** `readAt` is given when the values are not current: a halt, old data or a read that failed. */
function PositionDetails({ position, readAt }: { position: Position; readAt?: string | null }) {
  const untracked = position.band === 'untracked'
  return (
    <>
      {readAt === undefined ? null : <p className="phome__old">마지막으로 읽은 값 · {kst(readAt)} (한국 시간)</p>}
      {untracked ? (
        <p className="acct-value">목표에 없는 보유입니다. 계획은 이 종목을 사거나 팔지 않습니다.</p>
      ) : (
        <>
          <BigNumber label="현재 비중" value={pctText(position.weightPct)} note={`${rangeText(position)} · ${bandLabel(position.band)}`} />
          <RangeBar position={position} phone />
        </>
      )}
      <dl className="acct-facts">
        <div>
          <dt>보유</dt>
          <dd>{position.qty}주</dd>
        </div>
        <div>
          <dt>평가액</dt>
          <dd>{usd(position.valueUsd)}</dd>
        </div>
        <div>
          <dt>현재가</dt>
          <dd>{usd(position.priceUsd)}</dd>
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

type Tone = 'halted' | 'short' | 'plan' | 'executing' | 'idle' | 'stale' | 'unknown'

const GLYPH: Record<Tone, ReactNode> = {
  halted: <path d="M8.5 6v12M15.5 6v12" strokeWidth="3.6" />,
  short: <path d="M12 3.5v17M16.3 7.6C15.5 6.3 14 5.8 12 5.8c-2.3 0-4.2 1-4.2 3 0 4.2 8.7 2 8.7 6.3 0 2.1-2 3.1-4.5 3.1-2.2 0-3.900-.7-4.7-2.2" strokeWidth="2.2" />,
  plan: <path d="M7 7h12m-4-4 4 4-4 4M17 17H5m4-4-4 4 4 4" strokeWidth="2.2" />,
  executing: <path d="M20 12a8 8 0 1 1-8-8" strokeWidth="2.8" />,
  idle: <path d="m5 12.5 4.5 4.5L19 7.5" strokeWidth="2.8" />,
  stale: <path d="M12 5v9M12 18.5v.01" strokeWidth="3.4" />,
  unknown: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.6" />,
}

interface StateProps {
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
  /** A halt taken and not read back, or null. */
  taken: { unread: boolean } | null
}

/** The card that says what there is to do. A halt is in the danger colours, with its own word and icon. */
function StateCard({ status, account, plan, reload, unread, held, reading, onRetry, skipError, now, onOpenPlan, taken }: StateProps) {
  if (taken)
    return (
      <section className="phome__state" data-state="unknown" data-testid="home-status" data-says="halt" tabIndex={-1} aria-label="할 일">
        <div className="phome__head" role="status">
          <span className="phome__glyph" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
              {GLYPH.unknown}
            </svg>
          </span>
          <span className="phome__head-text">
            <span className="phome__title">정지 요청은 받아들여졌습니다.</span>{' '}
            <span className="phome__detail">{taken.unread ? '상태를 다시 읽지 못했습니다.' : '상태를 읽는 중입니다.'}</span>
          </span>
        </div>
        {unread.status ? (
          <div className="phome__unread" data-testid="home-unread">
            <ErrorBox error={unread.status} onRetry={onRetry} />
          </div>
        ) : onRetry ? (
          <SlowRetry onRetry={onRetry} />
        ) : null}
      </section>
    )

  const current = plan.status === 'ready' ? plan.data : null
  const state = homeState(status, plan.status === 'ready' ? plan.data : undefined)
  // A status or a plan that was not read again cannot say what there is to do. A halt that was read stays said.
  const doubt = Boolean(unread.status ?? unread.plan)
  const failure = unread.status ?? unread.plan ?? unread.account
  const tone: Tone = state === 'halted' ? state : doubt ? 'unknown' : state === 'idle' && account?.stale ? 'stale' : state
  const orders = current && (current.state === 'PROPOSED' || current.state === 'EXECUTING') ? current : null
  // Words that say to place the plan's orders. While it is read again they are held back where they stand (`held`), so
  // the card does not jump on every return.
  const placing = orders === null ? 'closed' : placingOf(orders, { halted: status.halted, doubt, held: false }, now)
  const mayPlace = placing === 'may'
  // How many are left is known only when no row has an order of another quantity.
  const left = orders !== null && whichRows(orders) === 'left' && !orders.legs.some((leg) => leg.match === 'different') ? orders.legs.filter((leg) => leg.match === 'none').length : null
  let due = ''
  if (orders?.state === 'PROPOSED') {
    const at = deadlineText(orders.cutoffAt, now)
    if (placing === 'placed') due = orders.funded ? '지금 낼 줄이 없습니다' : ''
    else if (!cutoffPassed(orders, now)) due = `${at}까지`
    else due = Number.isNaN(Date.parse(orders.cutoffAt)) ? '컷오프 지남' : `컷오프 지남 · ${at}`
  }
  const inside =
    account !== null && !unread.account && account.positions.some((p) => p.band !== 'untracked') && account.positions.every((p) => p.band === 'inside' || p.band === 'untracked')

  let title: string
  let detail: string
  switch (tone) {
    case 'halted':
      title = '주문 정지됨'
      detail = RESUME_ON_MAC
      break
    case 'short':
      title = '달러 부족'
      detail = orders ? `부족한 달러 ${usd(orders.dollars.shortUsd)}${due ? ` · ${due}` : ''}` : ''
      break
    case 'plan':
      title = orders ? (left === null ? `주문 ${orders.legs.length}건` : `남은 주문 ${left}건`) : '계획 있음'
      detail = due
      break
    case 'executing':
      title = '실행 중'
      detail = '모든 다리가 묶였습니다.'
      break
    case 'stale':
      title = '데이터가 오래됨'
      detail = 'Mac이 켜져 있고 연결됐는지 확인하세요.'
      break
    case 'unknown':
      if (doubt) {
        title = '다시 읽지 못함'
        detail = orders ? '아래는 마지막으로 읽은 계획입니다. 다시 읽기 전에는 내지 마세요.' : '지금 할 일이 있는지 알 수 없습니다.'
        break
      }
      title = plan.status === 'error' ? '계획을 읽지 못함' : '확인하는 중'
      detail = plan.status === 'error' ? '할 일이 있는지 알 수 없습니다.' : '계획을 읽는 중입니다.'
      break
    default:
      title = '할 일 없음'
      detail = current ? `오늘의 계획: ${codeLabel(current.state)}` : inside ? '비중이 모두 범위 안입니다.' : '지금 검토할 계획이 없습니다.'
  }

  const head = (
    <>
      <span className="phome__glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          {GLYPH[tone]}
        </svg>
      </span>
      <span className="phome__head-text">
        <span className="phome__title">{title}</span>
        <span className="phome__detail">
          {detail}
          {held ? ' · 다시 읽는 중' : ''}
          {/* Only where the head is not a button: a "?" cannot sit inside one. */}
          {tone === 'idle' && !current ? (
            <>
              {' '}
              <HelpTip title="계획이 나오는 때" paragraphs={['밴드를 벗어나거나 정해진 날이 오면, 장이 열려 있는 동안 계획이 나옵니다. 추가 자금은 내 메뉴에서 미리 계산해 볼 수 있습니다.']} />
            </>
          ) : null}
        </span>
      </span>
      {current ? <span className="phome__chevron" aria-hidden="true" /> : null}
    </>
  )

  return (
    <section className="phome__state" data-state={tone} data-testid="home-status" tabIndex={-1} aria-label="할 일">
      <p className="visually-hidden" role="status">
        {title}
      </p>
      {current ? (
        <button type="button" className="phome__head" data-testid="plan-open" onClick={onOpenPlan}>
          {head}
        </button>
      ) : (
        <div className="phome__head">{head}</div>
      )}
      {status.halted ? (
        <div className="phome__halt" data-testid="halted-note">
          <p>새 계획을 내지 않습니다.</p>
          <p>
            정지한 쪽: {haltedByText(status.haltedBy)} · {kst(status.haltedAt)} (한국 시간)
          </p>
          {status.haltCodes.length === 0 ? null : (
            <p>
              {status.haltCodes.map((code) => codeLabel(code)).join(' · ')}{' '}
              <HelpTip title="정지 사유 코드" paragraphs={status.haltCodes.map((code) => `${code} — ${codeLabel(code)}`)} />
            </p>
          )}
          {orders ? <p>화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다.</p> : null}
        </div>
      ) : null}
      {orders ? (
        <div className="phome__orders">
          <LegRows plan={orders} tifInSheet={orders.state === 'PROPOSED'} />
          {orders.funded || !(mayPlace || placing === 'placed') ? null : <ShortNote plan={orders} held={held} />}
          {orders.state === 'PROPOSED' ? (
            <p className="phome__nobot" data-testid="home-no-orders-note">
              이 앱은 주문을 내지 않습니다.{mayPlace || placing === 'placed' ? <span className={held ? 'phome__held' : undefined}> {rowText(orders) || '토스 앱에서 직접 냅니다.'}</span> : null}
            </p>
          ) : null}
        </div>
      ) : null}
      {account?.stale && tone !== 'stale' ? (
        <p className="phome__stale-note" data-testid="home-stale">
          오래된 데이터입니다. {kst(account.asOf)} (한국 시간)에 읽은 값입니다.
        </p>
      ) : null}
      {skipError ? (
        <p className="acct-notice phome__skip-error" role="alert" data-testid="skip-error">
          건너뛰지 못했습니다. {skipError}
        </p>
      ) : null}
      {failure ? (
        <div className="phome__unread" data-testid="home-unread">
          <p>다시 읽지 못했습니다. 화면의 값은 마지막으로 읽은 것입니다.</p>
          <ErrorBox error={failure} onRetry={onRetry} />
        </div>
      ) : plan.status === 'error' ? (
        <ErrorBox error={plan.error} onRetry={reload} />
      ) : (reading || plan.status === 'loading') && onRetry ? (
        <SlowRetry onRetry={onRetry} />
      ) : null}
    </section>
  )
}
