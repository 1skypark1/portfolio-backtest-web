// Rebalance: the current plan, how to place it by hand in the Toss app, what is short in dollars, and the extra-funds
// calculator. This build places, approves and arms nothing (M6 is read only): the only actions are skipping a plan
// and the calculator, which reads.

import { useState, type ReactNode } from 'react'
import type { Contribution, Gateway, Plan } from '../../api/gateway'
import { HelpTip } from '../../components/HelpTip'
import { RESUME_ON_MAC } from './haltMessage'
import { calculateContribution, skipPlan } from './accountActions'
import { MATCH_LABEL, TIF_LABEL, VARIANT_LABEL, codeLabel, sideLabel, sideTone } from './labels'
import { kst, pctText, usd } from './money'
import { Card, Columns, Loaded } from './ui'
import { useResource } from './useResource'
import { useSession } from './session'

export function RebalanceScreen() {
  const session = useSession()
  const { status, gateway } = session
  const plan = useResource((signal, gw) => gw.getPlansCurrent(signal), [])
  // Held here: the form moves to another place in the tree when the plan arrives or goes, and must not lose what was typed.
  const contributionState = useContribution(gateway)
  const contribution = <ContributionForm {...contributionState} />

  return (
    <div className="acct-stack" data-testid="rebalance">
      <h1 className="acct-h1">리밸런스</h1>
      {status.halted ? <HaltedNote planShown={plan.state.status === 'ready' && plan.state.data !== null} /> : null}
      {plan.state.status !== 'ready' ? (
        <Columns
          main={
            <Loaded resource={plan.state} reload={plan.reload} what="계획">
              {() => null}
            </Loaded>
          }
          side={contribution}
        />
      ) : plan.state.data ? (
        <PlanView gateway={gateway} plan={plan.state.data} halted={status.halted} onChanged={plan.reload} sideEnd={contribution} />
      ) : (
        <Columns
          main={
            <Card testId="no-plan">
              <p className="acct-value">
                지금 검토할 계획이 없습니다. <HelpTip title="계획이 나오는 때" paragraphs={['밴드를 벗어나거나 정해진 날이 오면, 장이 열려 있는 동안 계획이 나옵니다. 추가 자금은 미리 계산해 볼 수 있습니다.']} />
              </p>
            </Card>
          }
          side={contribution}
        />
      )}
    </div>
  )
}

/**
 * The warning while orders are halted: it stays on the screen. It says the plan is from before the halt only when a plan is drawn, and
 * names it as the plan "on the screen" (the plan card has no title of its own: its first line is the plan's state, which changes), never
 * by where it sits (#49, the wording #47 gave the home halt note). The sentence about resuming is said once, here.
 */
export function HaltedNote({ planShown }: { planShown: boolean }) {
  return (
    <div className="acct-notice" data-testid="rebalance-halted">
      정지 중입니다. {planShown ? '화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다. ' : ''}{RESUME_ON_MAC}
    </div>
  )
}

// The note under the weights after a plan, opened from the "?" on the card (#42).
const AFTER_PLACING_HELP = [
  '낸 뒤 다음 점검에서 주문이 이 계획과 맞으면 “묶임”으로 바뀝니다. 수량이 다르면 “수량이 다름”으로 보입니다.',
  '모든 다리가 묶이면 계획은 “실행 중”이 되고, 컷오프가 지나도 만료되지 않습니다. 묶인 주문이 모두 체결되고 대사가 이상 없으면 완료됩니다. 종가에 체결되면 마감 뒤 점검에서 완료됩니다.',
  '묶인 주문이 체결되지 않거나 일부만 체결된 채 끝나면, 또는 컷오프까지 일부 다리만 묶이면 계획은 만료됩니다. 실행 중에는 새 계획이 나오지 않습니다.',
] as const

const AFTER_WEIGHTS_HELP = '계획을 만든 시세에서, 목표 종목 평가액에 계획에 쓰는 현금을 더한 값을 100%로 잰 비중입니다. 홈의 현재 비중(현금 제외)과는 분모가 달라 그대로 비교할 수 없습니다.'

/**
 * One plan as the gateway shows it: proposed, executing (every leg bound, §8.5 P11, P13), or done or skipped today. Main column:
 * the plan, its dollars and the weights after it. Side column: how to place it by hand, skipping, and `sideEnd` (the extra-funds
 * calculator). The cards are in the one-column order, cut in two (see Columns).
 */
export function PlanView({ gateway, plan, halted, onChanged, sideEnd }: { gateway: Gateway; plan: Plan; halted: boolean; onChanged(): void; sideEnd?: ReactNode }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const open = plan.state === 'PROPOSED'
  const executing = plan.state === 'EXECUTING'
  const sellsOnly = plan.alternatives.find((a) => a.variant === 'sellsOnly')

  const skip = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const outcome = await skipPlan(gateway, plan.planId)
    if (outcome.ok) {
      setConfirm(false)
      onChanged()
    } else {
      setError(outcome.message)
      if (outcome.refresh) onChanged()
    }
    setBusy(false)
  }

  return (
    <Columns
      main={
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
              ) : open ? (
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
            {!plan.funded ? (
              <div className="acct-funding" data-testid="plan-funding">
                <p className="acct-funding__title">달러 부족 — 이 계획의 매수는 지금 충당되지 않습니다</p>
                <ol className="acct-steps">
                  <li>
                    <strong>환전하기.</strong> 달러를 채우면 다음 점검에서 계획을 다시 계산합니다. 같은 날 처리되면 다시 계산되어 새로 나온 계획을 오늘 안에 낼 수 있습니다.
                  </li>
                  <li>
                    <strong>매도만 먼저.</strong>{' '}
                    {sellsOnly
                      ? `매도만 하는 계획이 따로 있습니다(${sellsOnly.funded ? '충당됨' : '충당 안 됨'}). 내는 법은 “토스 앱에서 직접 내기”에 있습니다. 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다.`
                      : '매도만 하는 계획은 지금 없습니다. 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다.'}
                  </li>
                </ol>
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
      }
      side={
        <>
          <Card title="토스 앱에서 직접 내기" testId="manual-guide" help={plan.funded ? { title: '낸 뒤에 일어나는 일', paragraphs: AFTER_PLACING_HELP } : undefined}>
            <p className="acct-value">이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다.</p>
            <ol className="acct-steps">
              {/* Cards are named by their visible titles, not placed: from 1440 these steps sit beside the list and the dollars card (#40, #44). What the
                  short leaves the owner to do (exchange, or the sells first, and when the buys come back) is said once, in the
                  dollars card; these steps say what to place and what not to. */}
              {plan.funded ? (
                <li>이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.</li>
              ) : (
                <li data-testid="manual-unfunded">
                  이 계획의 매수 주문은 아직 내지 않습니다. 달러가 부족한 계획에는 아무 주문도 묶이지 않고, 이 계획은 컷오프 뒤 첫 점검에서 만료됩니다. 이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다. 할 수 있는 일은 “달러” 카드에 있습니다.
                </li>
              )}
              {!plan.funded && sellsOnly ? (
                <li data-testid="manual-sells-only">
                  매도는 따로 있는 “매도만” 계획으로 토스 앱에서 낼 수 있습니다. 매도는 그 계획에 묶이고(여기 보이는 계획의 매도 줄에도 “묶임”으로 보입니다), 다 묶이면 그 계획이 실행 중이 되었다가 체결되고 대사가 이상 없으면 완료됩니다. 실행 중에는 새 계획이 나오지 않습니다.
                </li>
              ) : null}
              <li>
                컷오프 {kst(plan.cutoffAt)}(한국 시간) 전에 냅니다. 컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다. <HelpTip title="컷오프" paragraphs={['컷오프는 정규장 마감보다 이르고, 조기 마감일은 이 시각에 이미 반영되어 있습니다.']} />
              </li>
            </ol>
          </Card>

          {open && !halted ? (
            <Card title="건너뛰기" help={{ title: '건너뛰기', paragraphs: ['이번 계획을 내지 않기로 하면 건너뜁니다. 같은 이유와 같은 이탈 종목이면 다시 알리지 않고, 이탈 종목이 바뀌거나 정기 리밸런싱일이 오면 다시 알립니다.'] }}>
              {error ? (
                <p className="acct-notice" role="alert" data-testid="skip-error">
                  {error}
                </p>
              ) : null}
              {confirm ? (
                <div className="acct-actions">
                  <button type="button" className="btn btn--strong acct-btn" disabled={busy} onClick={() => void skip()} data-testid="skip-confirm">
                    이번 계획 건너뛰기
                  </button>
                  <button type="button" className="btn acct-btn" onClick={() => setConfirm(false)}>
                    취소
                  </button>
                </div>
              ) : (
                <button type="button" className="btn acct-btn acct-btn--block" onClick={() => setConfirm(true)} data-testid="skip-button">
                  건너뛰기…
                </button>
              )}
            </Card>
          ) : null}

          {sideEnd}
        </>
      }
    />
  )
}

const AMOUNT = /^\d{1,9}(\.\d{1,2})?$/

function useContribution(gateway: Gateway) {
  const [text, setText] = useState('')
  const [result, setResult] = useState<Contribution | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const type = (next: string): void => {
    setText(next)
    setResult(null)
  }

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

  return { text, result, error, busy, type, run }
}

function ContributionForm({ text, result, error, busy, type, run }: ReturnType<typeof useContribution>) {
  const valid = AMOUNT.test(text.trim()) && /[1-9]/.test(text)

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
            onChange={(event) => type(event.target.value)}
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
