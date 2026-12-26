// The plan on the phone's home: the orders on the card, and the sheet with the totals, the dollars, how to place them by
// hand and skipping. The words that say what the app does not do and what is short stay on the card. Nothing here ticks an
// order off: what is matched is what the gateway says.

import { useRef, useState } from 'react'
import type { Gateway, Leg, Plan } from '../api/gateway'
import { HelpTip } from '../components/HelpTip'
import { skipPlan } from '../features/account/accountActions'
import { MATCH_LABEL, TIF_LABEL, VARIANT_LABEL, codeLabel, sideLabel, sideTone } from '../features/account/labels'
import { kst, pctText, usd } from '../features/account/money'
import { AFTER_PLACING_HELP, AFTER_WEIGHTS_HELP } from '../features/account/RebalanceScreen'
import { focusIfLost } from './focus'
import { Sheet } from './Sheet'

export const sellsOnlyOf = (plan: Plan): Plan['alternatives'][number] | undefined => plan.alternatives.find((a) => a.variant === 'sellsOnly')

export function LegRows({ plan }: { plan: Plan }) {
  return (
    <ul className="phome__legs" aria-label="주문 목록">
      {plan.legs.map((leg) => (
        <LegRow key={leg.legNo} leg={leg} unfunded={!plan.funded && leg.side === 'BUY'} />
      ))}
    </ul>
  )
}

function LegRow({ leg, unfunded }: { leg: Leg; unfunded: boolean }) {
  return (
    <li className="phome__leg" data-testid="leg-row" data-match={leg.match}>
      <p className="phome__leg-main">
        <span className={`phome__side tone-${sideTone(leg.side)}`}>{sideLabel(leg.side)}</span>
        <span className="phome__symbol">{leg.symbol}</span>
        <span className="phome__price">지정가 {usd(leg.limitPriceUsd)}</span>
        <span className="phome__qty">{leg.qty}주</span>
      </p>
      <p className="phome__leg-note">
        {TIF_LABEL[leg.timeInForce] ?? leg.timeInForce}
        {leg.match === 'none' ? null : (
          <span className="phome__match" data-match={leg.match}>
            {' · '}
            {MATCH_LABEL[leg.match] ?? leg.match}
          </span>
        )}
      </p>
      {unfunded ? (
        <p className="phome__leg-warn" data-testid="leg-unfunded">
          달러 부족 · 지금 내지 않음
        </p>
      ) : null}
    </li>
  )
}

/** What is short and the ways out. The sells-first way is named only when the gateway has that plan. */
export function ShortNote({ plan }: { plan: Plan }) {
  const sellsOnly = sellsOnlyOf(plan)
  return (
    <div className="phome__short" data-testid="plan-funding">
      <p className="phome__short-title">부족한 달러 {usd(plan.dollars.shortUsd)}</p>
      <ul>
        <li>
          <strong>환전하기.</strong> 달러를 채우면 다음 점검에서 계획을 다시 계산합니다. 같은 날 처리되면 새 계획을 오늘 안에 낼 수 있습니다.
        </li>
        {sellsOnly ? (
          <li data-testid="way-sells-only">
            <strong>매도만 먼저.</strong> 매도만 하는 계획이 따로 있습니다({sellsOnly.funded ? '충당됨' : '충당 안 됨'}). 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다.
          </li>
        ) : null}
      </ul>
    </div>
  )
}

/** `onSkipped` closes the sheet and takes the focus to the card, which says something else by then. */
export function PlanSheet({ open, onClose, onSkipped, plan, halted, gateway, onChanged }: { open: boolean; onClose(): void; onSkipped(): void; plan: Plan | null; halted: boolean; gateway: Gateway; onChanged(): void }) {
  return (
    <Sheet open={open && plan !== null} onClose={onClose} title="주문 계획" testId="plan-sheet">
      {plan ? <PlanDetails plan={plan} halted={halted} gateway={gateway} onChanged={onChanged} onSkipped={onSkipped} open={open} /> : null}
    </Sheet>
  )
}

function PlanDetails({ plan, halted, gateway, onChanged, onSkipped, open }: { plan: Plan; halted: boolean; gateway: Gateway; onChanged(): void; onSkipped(): void; open: boolean }) {
  // The confirmation belongs to the plan it was opened for (#151); closing the sheet drops it too.
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const box = useRef<HTMLDivElement>(null)
  if (!open && (confirmFor !== null || error !== '')) {
    setConfirmFor(null)
    setError('')
  }
  const confirm = confirmFor === plan.planId
  const skippable = plan.state === 'PROPOSED' && !halted
  const sellsOnly = sellsOnlyOf(plan)
  const onCard = plan.state === 'PROPOSED' || plan.state === 'EXECUTING'
  // The button that had the focus is replaced by the next step, which takes it.
  const focusOn = (testId: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus())

  const skip = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await skipPlan(gateway, plan.planId)
    setBusy(false)
    if (outcome.ok) {
      setConfirmFor(null)
      onChanged()
      onSkipped()
    } else {
      setError(outcome.message)
      setConfirmFor(null)
      if (outcome.refresh) onChanged()
      focusOn('skip-button')
      focusIfLost('[data-testid="plan-sheet"] button')
    }
  }

  return (
    <div className="phome__plan" ref={box} data-testid="plan" data-state={plan.state} data-funded={String(plan.funded)}>
      <div className="title-tip">
        <p className="phome__plan-state" data-testid="plan-state">
          {codeLabel(plan.state)}
        </p>
        {plan.state === 'EXECUTING' ? (
          <HelpTip title={codeLabel(plan.state)} paragraphs={[`컷오프(${kst(plan.cutoffAt)}, 한국 시간)가 지나도 만료되지 않습니다. 묶인 주문이 모두 체결되고 대사가 이상 없으면 완료되고, 체결되지 않거나 일부만 체결된 채 끝나면 만료됩니다. 그동안 새 계획은 나오지 않습니다.`]} />
        ) : null}
      </div>
      <p className="acct-muted">
        {VARIANT_LABEL[plan.variant] ?? plan.variant} · {codeLabel(plan.reason)} · 해시 {plan.planHashPrefix}
      </p>
      <p className="acct-muted">
        {kst(plan.createdAt)}에 만들었습니다. 컷오프는 {kst(plan.cutoffAt)}입니다 (한국 시간).
      </p>
      {onCard ? null : <LegRows plan={plan} />}

      <dl className="acct-facts">
        <Fact term="매도 합계" value={usd(plan.totals.sellUsd)} />
        <Fact term="매수 합계" value={usd(plan.totals.buyUsd)} />
        <Fact term="수수료 추정" value={usd(plan.totals.feeUsd)} />
        <Fact term="슬리피지 추정" value={usd(plan.totals.slippageUsd)} />
        <Fact term="쓸 수 있는 달러" value={usd(plan.dollars.haveUsd)} />
        <Fact term="매수에 필요한 달러" value={usd(plan.dollars.needUsd)} />
        {plan.funded ? null : <Fact term="부족" value={usd(plan.dollars.shortUsd)} short />}
      </dl>

      {plan.after.length > 0 ? (
        <section className="phome__after" data-testid="plan-after">
          <div className="title-tip">
            <h3 className="phome__subtitle">변경 후 비중</h3>
            <HelpTip title="변경 후 비중" paragraphs={[AFTER_WEIGHTS_HELP]} />
          </div>
          <ul className="acct-list">
            {plan.after.map((a) => (
              <li className="acct-after" key={a.symbol}>
                <span className="acct-after__symbol">{a.symbol}</span>
                <span className="acct-value">{pctText(a.weightPct)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section data-testid="manual-guide">
        <div className="title-tip">
          <h3 className="phome__subtitle">토스 앱에서 직접 내기</h3>
          {plan.funded ? <HelpTip title="낸 뒤에 일어나는 일" paragraphs={AFTER_PLACING_HELP} /> : null}
        </div>
        <p className="acct-value">이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다.</p>
        <ol className="acct-steps">
          {plan.funded ? (
            <li>이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.</li>
          ) : (
            <li data-testid="manual-unfunded">이 계획의 매수 주문은 아직 내지 않습니다. 달러가 부족한 계획에는 아무 주문도 묶이지 않고, 이 계획은 컷오프 뒤 첫 점검에서 만료됩니다. 이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다.</li>
          )}
          {!plan.funded && sellsOnly ? (
            <li data-testid="manual-sells-only">매도는 따로 있는 “매도만” 계획으로 토스 앱에서 낼 수 있습니다. 매도는 그 계획에 묶이고, 다 묶이면 그 계획이 실행 중이 되었다가 체결되고 대사가 이상 없으면 완료됩니다. 실행 중에는 새 계획이 나오지 않습니다.</li>
          ) : null}
          <li>
            컷오프 {kst(plan.cutoffAt)}(한국 시간) 전에 냅니다. 컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다. <HelpTip title="컷오프" paragraphs={['컷오프는 정규장 마감보다 이르고, 조기 마감일은 이 시각에 이미 반영되어 있습니다.']} />
          </li>
        </ol>
      </section>

      {error ? (
        <p className="acct-notice" role="alert" data-testid="skip-error">
          {error}
        </p>
      ) : null}
      {skippable ? (
        <div className="title-tip">
          <h3 className="phome__subtitle">건너뛰기</h3>
          <HelpTip title="건너뛰기" paragraphs={['이번 계획을 내지 않기로 하면 건너뜁니다. 같은 이유와 같은 이탈 종목이면 다시 알리지 않고, 이탈 종목이 바뀌거나 정기 리밸런싱일이 오면 다시 알립니다.']} />
        </div>
      ) : null}
      {skippable ? (
        confirm ? (
          <div className="phome__confirm" role="group" aria-label="건너뛰기 확인">
            <p className="acct-value">이번 계획을 건너뛸까요?</p>
            <button type="button" className="btn btn--strong acct-btn acct-btn--block" disabled={busy} onClick={() => void skip()} data-testid="skip-confirm">
              이번 계획 건너뛰기
            </button>
            <button
              type="button"
              className="btn acct-btn acct-btn--block"
              data-testid="skip-cancel"
              onClick={() => {
                setConfirmFor(null)
                focusOn('skip-button')
              }}
            >
              취소
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="btn acct-btn acct-btn--block"
            data-testid="skip-button"
            onClick={() => {
              setConfirmFor(plan.planId)
              focusOn('skip-cancel')
            }}
          >
            이번엔 건너뛰기…
          </button>
        )
      ) : null}
    </div>
  )
}

function Fact({ term, value, short }: { term: string; value: string; short?: boolean }) {
  return (
    <div>
      <dt>{term}</dt>
      <dd className={short ? 'acct-short' : undefined}>{value}</dd>
    </div>
  )
}
