// The phone's home (#158): the total, what there is to do, the weights against their ranges, a small trend. A quiet day is
// one short card; a plan, a short of dollars, a halt or old values take that same place and grow.

import { useEffect, useRef, useState } from 'react'
import type { Account, Gateway, Plan, Position, Status } from '../api/gateway'
import { HelpTip } from '../components/HelpTip'
import { RESUME_ON_MAC } from '../features/account/haltMessage'
import { homeState } from '../features/account/HomeScreen'
import { bandLabel, codeLabel, haltedByText } from '../features/account/labels'
import { kst, kstLong, krw, pctText, usd } from '../features/account/money'
import { HaltCodes, RangeBar } from '../features/account/parts'
import { ErrorBox, Loaded } from '../features/account/ui'
import type { Resource } from '../features/account/useResource'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'
import { focusIfLost } from './focus'
import { PhoneHomeCurve } from './PhoneHomeCurve'
import { LegRows, PlanSheet, ShortNote } from './PhoneHomePlan'
import { Sheet } from './Sheet'
import './home.css'

export interface PhoneHomeViewProps {
  status: Status
  account: Resource<Account>
  plan: Resource<Plan | null>
  gateway: Gateway
  reload: { account(): void; plan(): void }
  /** The menu's target sheet, and the menu itself, for what the home only points at. */
  onOpenTarget(): void
  onOpenMenu(): void
}

export function PhoneHomeView({ status, account, plan, gateway, reload, onOpenTarget, onOpenMenu }: PhoneHomeViewProps) {
  const [planOpen, setPlanOpen] = useState(false)
  const [symbol, setSymbol] = useState<string | null>(null)
  const data = account.status === 'ready' ? account.data : null
  const current = plan.status === 'ready' ? plan.data : null
  const ledgerOk = status.ledger.chainOk && status.ledger.reconcileOk !== false
  const position = data?.positions.find((p) => p.symbol === symbol) ?? null
  const old = status.halted || data?.stale === true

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
  const closePlan = (): void => {
    setPlanOpen(false)
    focusIfLost('[data-testid="home-status"]')
  }

  return (
    <div className="phome" data-testid="home">
      <h1 className="visually-hidden">홈</h1>

      {data ? (
        <div className="phome__total">
          <BigNumber
            label="평가액"
            value={usd(data.totalUsd)}
            testId="home-total"
            note={
              <>
                {krw(data.totalKrw)} · 환율 {data.fxUsdKrw}
                <span className="phome__line" data-testid="home-cash">
                  현금(달러) {usd(data.cashUsd)} · {krw(data.cashKrw)}
                </span>
                <span className={old ? 'phome__line phome__old' : 'phome__line'} data-testid="home-asof">
                  {old ? `마지막으로 읽은 값 · ${kst(data.asOf)} (한국 시간)` : `${kst(data.asOf)} 기준 (한국 시간)`}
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

      <StateCard status={status} account={data} plan={plan} reload={reload.plan} onOpenPlan={() => setPlanOpen(true)} />

      {status.targetPending ? (
        <button type="button" className="phome__notice" data-testid="home-target-pending" onClick={onOpenTarget}>
          목표 변경 대기 중 · {kstLong(status.targetPending.effectiveAt)} (한국 시간)부터 적용 <span aria-hidden="true">›</span>
        </button>
      ) : null}
      {ledgerOk ? null : (
        <button type="button" className="phome__notice" data-testid="home-ledger" onClick={onOpenMenu}>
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
                  value={p.band === 'untracked' ? '' : pctText(p.weightPct)}
                  onOpen={() => setSymbol(p.symbol)}
                />
              ))}
            </CardList>
          )}
          <section className="phome__trend" aria-label="평가액 추이">
            <h2 className="phome__subtitle">평가액 추이</h2>
            <p className="acct-muted">입금과 출금이 섞인 값입니다.</p>
            <PhoneHomeCurve curve={data.curve} />
          </section>
        </>
      ) : null}

      <PlanSheet open={planOpen} onClose={closePlan} onSkipped={closeSkipped} plan={current} halted={status.halted} gateway={gateway} onChanged={reload.plan} />
      <Sheet open={position !== null} onClose={() => setSymbol(null)} title={position?.symbol ?? ''} testId="position-sheet">
        {position ? <PositionDetails position={position} /> : null}
      </Sheet>
    </div>
  )
}

const rangeText = (p: Position): string => (p.upperPct > p.lowerPct ? `범위 ${pctText(p.lowerPct)}–${pctText(p.upperPct)}` : '범위 폭 0(밴드가 없거나 폭이 0)')

function PositionLine({ position }: { position: Position }) {
  if (position.band === 'untracked') return <span className="phome__band" data-band="untracked">{bandLabel(position.band)}</span>
  return (
    <>
      <RangeBar position={position} />
      <span className="phome__line">
        {rangeText(position)}
        {position.band === 'inside' ? null : (
          <span className="phome__band" data-band={position.band}>
            {' · '}
            {bandLabel(position.band)}
          </span>
        )}
      </span>
    </>
  )
}

function PositionDetails({ position }: { position: Position }) {
  const untracked = position.band === 'untracked'
  return (
    <>
      {untracked ? (
        <p className="acct-value">목표에 없는 보유입니다. 계획은 이 종목을 사거나 팔지 않습니다.</p>
      ) : (
        <>
          <BigNumber label="현재 비중" value={pctText(position.weightPct)} note={`${rangeText(position)} · ${bandLabel(position.band)}`} />
          <RangeBar position={position} />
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

const GLYPH: Record<Tone, string> = { halted: '■', short: '!', plan: '●', executing: '◐', idle: '✓', stale: '!', unknown: '…' }

/** The one place that says what there is to do. A halt is inverted ink, never red (red means a rising price). */
function StateCard({ status, account, plan, reload, onOpenPlan }: { status: Status; account: Account | null; plan: Resource<Plan | null>; reload(): void; onOpenPlan(): void }) {
  const current = plan.status === 'ready' ? plan.data : null
  const state = homeState(status, plan.status === 'ready' ? plan.data : undefined)
  const tone: Tone = state === 'idle' && account?.stale ? 'stale' : state
  const orders = current && (current.state === 'PROPOSED' || current.state === 'EXECUTING') ? current : null
  const inside = account !== null && account.positions.some((p) => p.band !== 'untracked') && account.positions.every((p) => p.band === 'inside' || p.band === 'untracked')

  let title: string
  let detail: string
  switch (tone) {
    case 'halted':
      title = '주문 정지됨'
      detail = `새 계획을 내지 않습니다. ${RESUME_ON_MAC}`
      break
    case 'short':
      title = '달러 부족'
      detail = orders ? `${kst(orders.cutoffAt)}(한국 시간)까지` : ''
      break
    case 'plan':
      title = orders ? `주문 ${orders.legs.length}건` : '계획 있음'
      detail = orders ? `${kst(orders.cutoffAt)}(한국 시간)까지 낼 수 있습니다` : ''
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
        {GLYPH[tone]}
      </span>
      <span className="phome__head-text">
        <span className="phome__title">{title}</span>
        <span className="phome__detail">
          {detail}
          {/* Only where the head is not a button: a "?" cannot sit inside one. */}
          {tone === 'idle' && !current ? (
            <>
              {' '}
              <HelpTip title="계획이 나오는 때" paragraphs={['밴드를 벗어나거나 정해진 날이 오면, 장이 열려 있는 동안 계획이 나옵니다. 추가 자금은 내 메뉴에서 미리 계산해 볼 수 있습니다.']} />
            </>
          ) : null}
        </span>
      </span>
      {current ? (
        <span className="phome__chevron" aria-hidden="true">
          ›
        </span>
      ) : null}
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
          <p>
            정지한 쪽: {haltedByText(status.haltedBy)} · {kst(status.haltedAt)} (한국 시간)
          </p>
          <HaltCodes codes={status.haltCodes} className="acct-codes" />
          {orders ? <p>화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다.</p> : null}
        </div>
      ) : null}
      {orders ? (
        <div className="phome__orders">
          <LegRows plan={orders} />
          {orders.funded ? null : <ShortNote plan={orders} />}
          {orders.state === 'PROPOSED' ? (
            <p className="phome__nobot" data-testid="home-no-orders-note">
              이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다. 마감(컷오프) {kst(orders.cutoffAt)} (한국 시간).
            </p>
          ) : null}
        </div>
      ) : null}
      {account?.stale && tone !== 'stale' ? (
        <p className="phome__stale-note" data-testid="home-stale">
          오래된 데이터입니다. {kst(account.asOf)} (한국 시간)에 읽은 값입니다.
        </p>
      ) : null}
      {plan.status === 'error' ? <ErrorBox error={plan.error} onRetry={reload} /> : null}
    </section>
  )
}
