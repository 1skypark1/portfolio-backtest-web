// Rebalance: the current plan, how to place it by hand in the Toss app, what is short in dollars, and the extra-funds
// calculator. This build places, approves and arms nothing (M6 is read only): the only actions are skipping a plan
// and the calculator, which reads.

import { useState } from 'react'
import type { Contribution, Gateway, Plan } from '../../api/gateway'
import { HelpTip } from '../../components/HelpTip'
import { useFlight } from '../../phone/useFlight'
import { RESUME_ON_MAC } from './haltMessage'
import { calculateContribution, skipPlan } from './accountActions'
import { BLOCKED_TITLE, blockedText, checkCodeOf } from './blocked'
import { MATCH_LABEL, TIF_LABEL, VARIANT_LABEL, codeLabel, sideLabel, sideTone } from './labels'
import { kst, pctText, usd } from './money'
import { CHECK_FIRST_TEXT, WHOLE_PLAN_TEXT, placedText, placingOf, rowSentences, sellsFirst, sellsOnlyStart, toPlace, whichRows, type Placing, UNFUNDED_TEXT } from './placing'
import { Card, Columns, Loaded, PlanUnread, SlowRetry, useFocusKept } from './ui'
import { useNow } from './useNow'
import { useReread } from './useReread'
import { useResource } from './useResource'
import { useSession } from './session'

export function RebalanceScreen() {
  const session = useSession()
  const { status, gateway } = session
  const plan = useResource((signal, gw) => gw.getPlansCurrent(signal), [], { keep: true })
  // `AccountScreen` reads the status again at the same times.
  useReread(plan.reload)
  // Why there is no plan is in the last check's log row (#190).
  const check = useResource((signal, gw) => gw.getLog({ kind: 'CHECK' }, signal), [session.status.ledger.headSeq])
  const now = useNow()
  // A halt the gateway took and the status on the screen does not have yet: nothing is to be placed from then on.
  const { halt } = useFlight()
  const taken = status.halted ? null : halt
  const halted = status.halted || taken !== null
  const shown = plan.state.status === 'ready' ? plan.state.data : null
  const held = session.reading || plan.reading
  const placing = shown ? placingOf(shown, { halted, doubt: session.unread !== null || plan.unread !== null, held }, now) : null

  // What a read takes away here hands the focus to the title, unless a part of the screen knows better (`ManualGuide`).
  const kept = useFocusKept('[data-testid="rebalance-title"]')

  return (
    <div className="acct-stack" data-testid="rebalance" {...kept}>
      <h1 className="acct-h1" tabIndex={-1} data-testid="rebalance-title">
        리밸런스
      </h1>
      {status.halted ? <HaltedNote planShown={shown !== null} /> : null}
      {taken ? <HaltTakenNote unread={taken.unread} reading={session.reading} onRetry={() => void session.refresh()} /> : null}
      {plan.unread ? <PlanUnread error={plan.unread} onRetry={plan.reload} /> : null}
      {held && plan.state.status === 'ready' ? (
        <div data-testid="rebalance-reading">
          <p className="acct-muted" role="status">
            상태와 계획을 다시 읽는 중입니다.
          </p>
          <SlowRetry
            onRetry={() => {
              void session.refresh()
              plan.reload()
            }}
          />
        </div>
      ) : null}
      {/* One Columns for every state, with the form always second in the side column: moving it when the plan arrives would
          build it again, and drop the focus and the keys of someone typing in it. */}
      <Columns
        main={
          shown && placing ? (
            <PlanMain plan={shown} placing={placing} />
          ) : (
            <Loaded resource={plan.state} reload={plan.reload} what="계획">
              {() => (
                <NoPlanCard checkCode={check.state.status === 'ready' ? checkCodeOf(check.state.data) : null} />
              )}
            </Loaded>
          )
        }
        side={
          <>
            {shown && placing ? <PlanSide gateway={gateway} plan={shown} placing={placing} halted={halted} unread={plan.unread !== null} onChanged={plan.reload} /> : null}
            <ContributionForm gateway={gateway} />
          </>
        }
      />
    </div>
  )
}

export function NoPlanCard({ checkCode }: { checkCode: string | null }) {
  const blocked = blockedText(null, checkCode)
  return (
    <Card testId="no-plan">
      {blocked ? (
        <>
          <p className="acct-value">{BLOCKED_TITLE}</p>
          <p className="acct-muted">{blocked}</p>
        </>
      ) : (
        <p className="acct-value">
          지금 검토할 계획이 없습니다. <HelpTip title="계획이 나오는 때" paragraphs={['밴드를 벗어나거나 정해진 날이 오면, 장이 열려 있는 동안 계획이 나옵니다. 추가 자금은 미리 계산해 볼 수 있습니다.']} />
        </p>
      )}
    </Card>
  )
}

/**
 * The warning while orders are halted: it stays on the screen. It says the plan is from before the halt only when a plan is drawn, and
 * names it as the plan "on the screen" (the plan card has no title of its own: its first line is the plan's state, which changes), never
 * by where it sits (#49, the wording #47 gave the home halt note). The sentence about resuming is said once, here.
 */
export function HaltedNote({ planShown }: { planShown: boolean }) {
  return (
    <div className="acct-notice acct-notice--stop" data-testid="rebalance-halted">
      정지 중입니다. {planShown ? '화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다. ' : ''}{RESUME_ON_MAC}
    </div>
  )
}

/**
 * A halt taken and not read back, said first. It has the retry: the notice for a status that was not read again gives way
 * to it (AccountScreen).
 */
function HaltTakenNote({ unread, reading, onRetry }: { unread: boolean; reading: boolean; onRetry(): void }) {
  return (
    <div className="acct-notice" data-testid="rebalance-halt-taken" data-says="halt" role="status" tabIndex={-1}>
      <p>정지 요청은 받아들여졌습니다. {unread ? '상태를 다시 읽지 못했습니다.' : '상태를 읽는 중입니다.'}</p>
      {unread && !reading ? (
        <button type="button" className="btn" onClick={onRetry} data-testid="halt-reread">
          다시 시도
        </button>
      ) : (
        <SlowRetry onRetry={onRetry} />
      )}
    </div>
  )
}

// The note under the weights after a plan, opened from the "?" on the card (#42).
export const AFTER_PLACING_HELP = [
  '낸 뒤 다음 점검에서 주문이 이 계획과 맞으면 “묶임”으로 바뀝니다. 수량이 다르면 “수량이 다름”으로 보입니다.',
  '모든 다리가 묶이면 계획은 “실행 중”이 되고, 컷오프가 지나도 만료되지 않습니다. 묶인 주문이 모두 체결되고 대사가 이상 없으면 완료됩니다. 종가에 체결되면 마감 뒤 점검에서 완료됩니다.',
  '묶인 주문이 체결되지 않거나 일부만 체결된 채 끝나면, 또는 컷오프까지 일부 다리만 묶이면 계획은 만료됩니다. 실행 중에는 새 계획이 나오지 않습니다.',
] as const

export const AFTER_WEIGHTS_HELP = '계획을 만든 시세에서, 목표 종목 평가액에 계획에 쓰는 현금을 더한 값을 100%로 잰 비중입니다. 홈의 현재 비중(현금 제외)과는 분모가 달라 그대로 비교할 수 없습니다.'

/**
 * One plan as the gateway shows it: proposed, executing (every leg bound, §8.5 P11, P13), or done or skipped today. The main
 * column: the plan, its dollars and the weights after it. `PlanSide` follows it in the one-column order (see Columns).
 * Words that say to place its orders are shown only when `placing` is `may`.
 */
export function PlanMain({ plan, placing }: { plan: Plan; placing: Placing }) {
  const open = plan.state === 'PROPOSED'
  const executing = plan.state === 'EXECUTING'
  const sellsOnly = sellsFirst(plan)

  return (
    <>
      <Card>
        <div className="acct-plan" data-testid="plan" data-funded={String(plan.funded)} data-state={plan.state}>
          <div className="acct-plan__head">
            <p className="acct-plan__state" data-testid="plan-state">
              {codeLabel(plan.state)}
              {executing ? <> <HelpTip title={codeLabel(plan.state)} paragraphs={[`컷오프(${kst(plan.cutoffAt)}, 한국 시간)가 지나도 만료되지 않습니다. 묶인 주문이 모두 체결되고 대사가 이상 없으면 완료되고, 체결되지 않거나 일부만 체결된 채 끝나면 만료됩니다.`]} /></> : null}
            </p>
            <p className="acct-muted">
              {VARIANT_LABEL[plan.variant] ?? plan.variant} · {codeLabel(plan.reason)} · 해시 {plan.planHashPrefix}
            </p>
          </div>
          {executing ? (
            <p className="acct-muted" data-testid="plan-executing">
              모든 다리가 묶였습니다.
            </p>
          ) : placing === 'may' && whichRows(plan) === 'all' ? (
            <p className="acct-muted">
              {kst(plan.createdAt)}에 만들었고, 컷오프 <strong>{kst(plan.cutoffAt)}</strong>까지 낼 수 있습니다 (한국 시간).
            </p>
          ) : (
            <p className="acct-muted">
              {kst(plan.createdAt)}에 만들었습니다. 컷오프는 {kst(plan.cutoffAt)}입니다 (한국 시간).
            </p>
          )}
        </div>

        <ul className="acct-list" aria-label="주문 목록">
          {plan.legs.map((leg) => (
            <li className="acct-leg" key={leg.legNo} data-testid="leg-row" data-match={leg.match}>
              <div className="acct-leg__head">
                <span className="acct-leg__symbol">{leg.symbol}</span>
                <span className={`acct-leg__side tone-${sideTone(leg.side) === 'flat' ? 'flat' : sideTone(leg.side)}`}>{sideLabel(leg.side)}</span>
                <span className="acct-leg__qty">{leg.qty}주</span>
              </div>
              <p className="acct-value">
                지정가 {usd(leg.limitPriceUsd)} <span className="acct-muted">· 예상 금액 {usd(leg.estNotionalUsd)}</span>
              </p>
              <p className="acct-muted">
                {leg.orderType === 'LIMIT' ? '지정가' : leg.orderType} · {TIF_LABEL[leg.timeInForce] ?? leg.timeInForce}
              </p>
              <p className="acct-leg__match" data-match={leg.match}>
                {MATCH_LABEL[leg.match] ?? leg.match}
              </p>
              {/* A label on every buy row, like the match label above it: the sentences about the short are said once, in the
                  dollars card and the manual steps (#44). */}
              {!plan.funded && leg.side === 'BUY' ? (
                <p className="acct-leg__warn" data-testid="leg-unfunded">
                  달러 부족 · 지금 내지 않음
                </p>
              ) : null}
            </li>
          ))}
        </ul>

        <dl className="acct-facts">
          <div>
            <dt>매도 합계</dt>
            <dd>{usd(plan.totals.sellUsd)}</dd>
          </div>
          <div>
            <dt>매수 합계</dt>
            <dd>{usd(plan.totals.buyUsd)}</dd>
          </div>
          <div>
            <dt>수수료 추정</dt>
            <dd>{usd(plan.totals.feeUsd)}</dd>
          </div>
          <div>
            <dt>슬리피지 추정</dt>
            <dd>{usd(plan.totals.slippageUsd)}</dd>
          </div>
        </dl>
      </Card>

      <Card title="달러" testId="plan-dollars">
        <dl className="acct-facts">
          <div>
            <dt>쓸 수 있는 달러</dt>
            <dd>{usd(plan.dollars.haveUsd)}</dd>
          </div>
          <div>
            <dt>매수에 필요한 달러</dt>
            <dd>{usd(plan.dollars.needUsd)}</dd>
          </div>
          {!plan.funded ? (
            <div>
              <dt>부족</dt>
              <dd className="acct-short">{usd(plan.dollars.shortUsd)}</dd>
            </div>
          ) : null}
        </dl>
        {!plan.funded && open ? (
          <div className="acct-funding" data-testid="plan-funding">
            <p className="acct-funding__title">달러 부족 — 이 계획의 매수는 지금 충당되지 않습니다</p>
            {placing === 'may' || placing === 'placed' || placing === 'unfunded' ? (
              <ol className="acct-steps">
                <li>
                  <strong>환전하기.</strong> 달러를 채우면 다음 점검에서 계획을 다시 계산합니다. 같은 날 처리되면 다시 계산되어 새로 나온 계획을 오늘 안에 낼 수 있습니다.
                </li>
                {placing === 'placed' || placing === 'unfunded' ? null : (
                  <li>
                    <strong>매도만 먼저.</strong>{' '}
                    {sellsOnly
                      ? `매도만 하는 계획이 따로 있습니다(${sellsOnly.funded ? '충당됨' : '충당 안 됨'}). 내는 법은 “토스 앱에서 직접 내기”에 있습니다. 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다.`
                      : '매도만 하는 계획은 지금 없습니다. 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다.'}
                  </li>
                )}
              </ol>
            ) : null}
          </div>
        ) : null}
      </Card>

      {plan.after.length > 0 ? (
        <Card title="변경 후 비중" testId="plan-after" help={{ title: '변경 후 비중', paragraphs: [AFTER_WEIGHTS_HELP] }}>
          <ul className="acct-list">
            {plan.after.map((a) => (
              <li className="acct-after" key={a.symbol}>
                <span className="acct-after__symbol">{a.symbol}</span>
                <span className="acct-value">{pctText(a.weightPct)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  )
}

/** What becomes of the buys of a plan short of dollars. */

/** Why the plan's orders are not to be placed now, where the steps to place them would be. */
function notNowText(plan: Plan, placing: Exclude<Placing, 'may'>): string {
  switch (placing) {
    case 'held':
      return '다시 읽기 전에는 내지 마세요.'
    case 'placed':
      return placedText(plan)
    case 'unfunded':
      return `${UNFUNDED_TEXT} 할 수 있는 일은 “달러” 카드에 있습니다.`
    case 'halted':
      return '주문 정지 중입니다. 이 계획의 주문을 내지 마세요.'
    case 'unread':
      return '상태나 계획을 다시 읽지 못해 지금 내도 되는지 알 수 없습니다. 이 계획의 주문을 내지 마세요.'
    case 'passed':
      return `컷오프(${kst(plan.cutoffAt)}, 한국 시간)가 지났습니다. 지금 내지 마세요.`
    case 'closed':
      return plan.state === 'EXECUTING'
        ? '이 계획의 주문은 이미 모두 묶여 있습니다. 다시 내면 같은 주문이 한 번 더 나갑니다.'
        : `이 계획은 “${codeLabel(plan.state)}” 상태입니다. 이 계획의 주문을 내지 마세요.`
  }
}

/** The steps to place a plan by hand, or why not to. Orders already placed, or of an ended or halted plan, could be placed twice or against the halt (#169, #191). */
function ManualGuide({ plan, placing }: { plan: Plan; placing: Placing }) {
  // A read, a halt or the cutoff can take the steps away while a "?" in them has the focus: the reason they went takes it,
  // and gives it back when they are there again.
  const kept = useFocusKept('[data-testid="manual-not-now"], [data-testid="manual-guide"] button')
  if (placing === 'may') {
    return (
      <div style={{ display: 'contents' }} {...kept}>
        <ManualSteps plan={plan} />
      </div>
    )
  }
  return (
    <Card title="지금은 내지 않음">
      <p className="acct-value" tabIndex={-1} data-testid="manual-not-now" data-why={placing} {...kept}>
        {notNowText(plan, placing)}
      </p>
    </Card>
  )
}

function ManualSteps({ plan }: { plan: Plan }) {
  const sellsOnly = sellsFirst(plan)
  const all = whichRows(plan) === 'all'
  return (
    <Card title="토스 앱에서 직접 내기" testId="manual-guide" help={plan.funded ? { title: '낸 뒤에 일어나는 일', paragraphs: AFTER_PLACING_HELP } : undefined}>
      <p className="acct-value">이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다.</p>
      {toPlace(plan) ? <p className="acct-value" data-testid="check-first">{CHECK_FIRST_TEXT}</p> : null}
      <ol className="acct-steps">
        {/* Cards are named by their visible titles, not placed: from 1440 these steps sit beside the list and the dollars card (#40, #44). What the
            short leaves the owner to do (exchange, or the sells first, and when the buys come back) is said once, in the
            dollars card; these steps say what to place and what not to. */}
        {plan.funded ? (
          all ? <li>{WHOLE_PLAN_TEXT}</li> : null
        ) : (
          <li data-testid="manual-unfunded">{UNFUNDED_TEXT} 할 수 있는 일은 “달러” 카드에 있습니다.</li>
        )}
        {sellsOnly ? (
          <li data-testid="manual-sells-only">
            {sellsOnlyStart(all)}(여기 보이는 계획의 매도 줄에도 “묶임”으로 보입니다), 다 묶이면 그 계획이 실행 중이 되었다가 체결되고 대사가 이상 없으면 완료됩니다. 실행 중에는 새 계획이 나오지 않습니다.
          </li>
        ) : null}
        {rowSentences(plan).map(({ kind, text }) => (
          <li key={kind} data-rows={kind}>
            {text}
          </li>
        ))}
        <li>
          컷오프 {kst(plan.cutoffAt)}(한국 시간) 전에 냅니다. 컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다. <HelpTip title="컷오프" paragraphs={['컷오프는 정규장 마감보다 이르고, 조기 마감일은 이 시각에 이미 반영되어 있습니다.']} />
        </li>
      </ol>
    </Card>
  )
}

/** The side column of a plan: how to place it by hand, and skipping. `unread`: the plan is an earlier one that could not be read again, so it is not to be skipped. */
export function PlanSide({ gateway, plan, placing, halted, unread, onChanged }: { gateway: Gateway; plan: Plan; placing: Placing; halted: boolean; unread: boolean; onChanged(): void }) {
  // The confirmation belongs to the plan it was opened for: a plan read again after a refused skip does not inherit it (#151).
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  if (unread && confirmFor !== null) setConfirmFor(null)
  const confirm = confirmFor === plan.planId
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const open = plan.state === 'PROPOSED'

  const skip = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await skipPlan(gateway, plan.planId)
    if (outcome.ok) {
      setConfirmFor(null)
      onChanged()
    } else {
      setError(outcome.message)
      if (outcome.refresh) onChanged()
    }
    setBusy(false)
  }

  return (
    <>
      <ManualGuide plan={plan} placing={placing} />

      {/* What went wrong with a skip stays, also when the read after it failed. */}
      {open && !halted && (!unread || error) ? (
        <Card title="건너뛰기" help={{ title: '건너뛰기', paragraphs: ['이번 계획을 내지 않기로 하면 건너뜁니다. 같은 이유와 같은 이탈 종목이면 다시 알리지 않고, 이탈 종목이 바뀌거나 정기 리밸런싱일이 오면 다시 알립니다.'] }}>
          {error ? (
            <p className="acct-notice" role="alert" data-testid="skip-error">
              {error}
            </p>
          ) : null}
          {unread ? null : confirm ? (
            <div className="acct-actions">
              <button type="button" className="btn btn--strong acct-btn" disabled={busy} onClick={() => void skip()} data-testid="skip-confirm">
                이번 계획 건너뛰기
              </button>
              <button type="button" className="btn acct-btn" onClick={() => setConfirmFor(null)}>
                취소
              </button>
            </div>
          ) : (
            <button type="button" className="btn acct-btn acct-btn--block" onClick={() => setConfirmFor(plan.planId)} data-testid="skip-button">
              건너뛰기…
            </button>
          )}
        </Card>
      ) : null}
    </>
  )
}

const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/

export function ContributionForm({ gateway }: { gateway: Gateway }) {
  const [text, setText] = useState('')
  const [result, setResult] = useState<Contribution | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const valid = AMOUNT.test(text.trim()) && /[1-9]/.test(text)

  const run = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await calculateContribution(gateway, text.trim())
    if (outcome.ok) setResult(outcome.value)
    else {
      setResult(null)
      setError(outcome.message)
    }
    setBusy(false)
  }

  return (
    <form
      className="acct-card"
      data-testid="contribution-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) void run()
      }}
    >
      <div className="acct-card__head">
        <div className="title-tip">
          <h2 className="acct-card__title">추가 자금 계산</h2>
          <HelpTip title="추가 자금 계산" paragraphs={['넣을 달러로 무엇을 몇 주 살지 미리 계산합니다. 목표보다 덜 가진 종목부터 채우는 부족분 우선(shortfall) 방식이고, 마지막 관측을 쓰며 주문을 내지는 않습니다.']} />
        </div>
      </div>
      {/* The one fragment of the explanation that says what this does not do stays on the screen (an order is never placed here). */}
      <p className="acct-muted">주문을 내지는 않습니다.</p>
      <label className="field">
        <span className="field__label">추가할 달러</span>
        <span className="field__box acct-input">
          <span className="field__suffix">$</span>
          <input
            className="field__input acct-input__el"
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              setResult(null)
            }}
            inputMode="decimal"
            autoComplete="off"
            data-testid="contribution-usd"
          />
        </span>
      </label>
      <button type="submit" className="btn acct-btn" disabled={!valid || busy} data-testid="contribution-submit">
        계산
      </button>
      {error ? (
        <p className="acct-notice" role="alert">
          {error}
        </p>
      ) : null}
      {result ? (
        <div className="acct-contrib" data-testid="contribution-result">
          {result.legs.length === 0 ? (
            <p className="acct-value">
              이 금액으로 살 수 있는 주문이 없습니다. <HelpTip title="주문이 없는 이유" paragraphs={['정지 중이거나, 금액이 한 주 값과 수수료에 못 미치거나, 관측이 없을 수 있습니다.']} />
            </p>
          ) : (
            <ul className="acct-list">
              {result.legs.map((leg) => (
                <li className="acct-after" key={leg.symbol}>
                  <span className="acct-after__symbol">{leg.symbol}</span>
                  <span className="acct-value">
                    {leg.qty}주 · 비용 {usd(leg.costUsd)} <span className="acct-muted">· 산 뒤 비중 {pctText(leg.weightAfterPct)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="acct-muted">입력한 금액 {usd(result.usd)} 기준</p>
          <p className="acct-value">
            남는 돈 {usd(result.leftUsd)} <span className="acct-muted">· {kst(result.asOf)} 관측 기준</span>
          </p>
        </div>
      ) : null}
    </form>
  )
}
