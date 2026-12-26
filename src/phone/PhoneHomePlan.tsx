// The plan on the phone's home: the orders on the card, and the sheet with the totals, the dollars, how to place them by
// hand and skipping. The words that say what the app does not do and what is short stay on the card. Nothing here ticks an
// order off: what is matched is what the gateway says.

import { useRef, useState } from 'react'
import type { Leg, Plan } from '../api/gateway'
import { HelpTip } from '../components/HelpTip'
import { MATCH_LABEL, TIF_LABEL, VARIANT_LABEL, codeLabel, sideLabel, sideTone } from '../features/account/labels'
import { kst, pctText, usd } from '../features/account/money'
import { CHECK_FIRST_TEXT, WHOLE_PLAN_TEXT, partlyPlaced, placedText, placingOf, rowSentences, sellsFirst, sellsOnlyStart, toPlace, whichRows, UNFUNDED_TEXT } from '../features/account/placing'
import { AFTER_PLACING_HELP, AFTER_WEIGHTS_HELP } from '../features/account/RebalanceScreen'
import { SlowRetry } from '../features/account/ui'
import { focusIfLost } from '../components/focus'
import { Sheet } from '../components/Sheet'

/** The one time in force every leg has, said once under the list instead of on each row. */
export const sharedTif = (plan: Plan): string | null => (plan.legs.every((leg) => leg.timeInForce === plan.legs[0]?.timeInForce) ? (plan.legs[0]?.timeInForce ?? null) : null)

export function LegRows({ plan, tifInSheet }: { plan: Plan; tifInSheet?: boolean }) {
  // Once some rows have an order, the words about placing name the others by this label.
  const sayNone = plan.state === 'PROPOSED' && partlyPlaced(plan)
  return (
    <ul className="phome__legs" aria-label="주문 목록">
      {plan.legs.map((leg) => (
        <LegRow key={leg.legNo} leg={leg} tif={tifInSheet && sharedTif(plan) !== null ? null : leg.timeInForce} unfunded={!plan.funded && leg.side === 'BUY'} sayMatch={sayNone || leg.match !== 'none'} />
      ))}
    </ul>
  )
}

function LegRow({ leg, tif, unfunded, sayMatch }: { leg: Leg; tif: string | null; unfunded: boolean; sayMatch: boolean }) {
  return (
    <li className="phome__leg" data-testid="leg-row" data-match={leg.match} data-unfunded={unfunded}>
      <p className="phome__leg-main">
        <span className={`phome__side tone-${sideTone(leg.side)}`}>{sideLabel(leg.side)}</span>
        <span className="phome__symbol">{leg.symbol}</span>
        <span className="phome__price">
          <span className="visually-hidden">지정가 </span>
          {usd(leg.limitPriceUsd)}
        </span>
        <span className="phome__qty">{leg.qty}주</span>
      </p>
      {tif === null && !sayMatch ? null : (
        <p className="phome__leg-note">
          {tif === null ? '' : (TIF_LABEL[tif] ?? tif)}
          {!sayMatch ? null : (
            <span className="phome__match" data-match={leg.match}>
              {tif === null ? '' : ' · '}
              {MATCH_LABEL[leg.match] ?? leg.match}
            </span>
          )}
        </p>
      )}
      {unfunded ? (
        <p className="phome__leg-warn" data-testid="leg-unfunded">
          달러 부족 · 지금 내지 않음
        </p>
      ) : null}
    </li>
  )
}

/** What is short and the ways out. The sells-first way is named only when the gateway has that plan. */
export function ShortNote({ plan, held }: { plan: Plan; held?: boolean }) {
  const sellsOnly = sellsFirst(plan)
  return (
    <div className="phome__short" data-testid="plan-funding">
      <ul className={held ? 'phome__held' : undefined}>
        <li>
          <strong>환전하기.</strong> 달러를 채우면 다시 계산합니다.
        </li>
        {sellsOnly ? (
          <li data-testid="way-sells-only">
            <strong>매도만 먼저.</strong> 따로 있는 계획({sellsOnly.funded ? '충당됨' : '충당 안 됨'})
          </li>
        ) : null}
      </ul>
    </div>
  )
}

/** The two ways in full, in the plan's sheet. */
function WaysOut({ plan, held }: { plan: Plan; held: boolean }) {
  const sellsOnly = sellsFirst(plan)
  return (
    <section className="pcard phome__ways-card" data-testid="plan-ways">
      <h3 className="phome__subtitle">부족한 달러 {usd(plan.dollars.shortUsd)}</h3>
      <ul className={held ? 'phome__ways phome__held' : 'phome__ways'}>
        <li>
          <strong>환전하기.</strong> 달러를 채우면 다음 점검에서 계획을 다시 계산합니다. 같은 날 처리되면 새 계획을 오늘 안에 낼 수 있습니다.
        </li>
        {sellsOnly ? (
          <li>
            <strong>매도만 먼저.</strong> 매도만 하는 계획이 따로 있습니다({sellsOnly.funded ? '충당됨' : '충당 안 됨'}). 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다.
          </li>
        ) : null}
      </ul>
    </section>
  )
}

interface SheetProps {
  open: boolean
  plan: Plan | null
  /** When the account's values were read, and whether they are old; null while there are none. */
  read: { asOf: string; stale: boolean } | null
  halted: boolean
  /** The status or the plan could not be read again. */
  doubt: boolean
  /** The plan is an earlier one that could not be read again: it is not to be skipped. */
  unread: boolean
  /** The status or the plan is being read again. */
  held: boolean
  /** Reads everything again. */
  onRetry?(): void
  /** The time the home was drawn at, which the card goes by too. */
  now: Date
  skipping: Skipping
}

/** The skip of a plan, held by the home so that it outlives the closed sheet. `run` resolves true when the plan was skipped. */
export interface Skipping {
  busy: boolean
  error: string
  run(planId: string): Promise<boolean>
}

/** A plan that a later read no longer has leaves the sheet open and says so. */
export function PlanSheet({ onClose, ...props }: SheetProps & { onClose(): void }) {
  return (
    <Sheet open={props.open} onClose={onClose} title="주문 계획" testId="plan-sheet">
      {props.plan ? (
        <PlanDetails {...props} plan={props.plan} />
      ) : (
        <>
          <p className="acct-value">지금은 계획이 없습니다.</p>
          {props.open && props.skipping.error ? <SkipError message={props.skipping.error} /> : null}
        </>
      )}
    </Sheet>
  )
}

function SkipError({ message }: { message: string }) {
  return (
    <p className="acct-notice" role="alert" data-testid="skip-error">
      {message}
    </p>
  )
}

function PlanDetails({ open, plan, read, halted, doubt, unread, held, onRetry, now, skipping }: SheetProps & { plan: Plan }) {
  // The confirmation belongs to the plan it was opened for (#151); closing the sheet drops it too.
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  if ((!open || unread) && confirmFor !== null) setConfirmFor(null)
  const confirm = confirmFor === plan.planId
  const skippable = plan.state === 'PROPOSED' && !halted && !unread
  const all = whichRows(plan) === 'all'
  // The steps to place it by hand are for the rows of an open plan that have no order yet: any other could be placed a
  // second time or against the halt (docs/CONTRACT.md §8.10 H3). A read over them hides them where they stand (`held`).
  const placing = placingOf(plan, { halted, doubt, held: false }, now)
  const mayPlace = placing === 'may'
  const sellsOnly = sellsFirst(plan)
  const onCard = plan.state === 'PROPOSED' || plan.state === 'EXECUTING'
  // 「검토 대기」 only names a step inside the app, so it goes last. Any other state says what became of the plan.
  const state = (
    <div className="title-tip">
      <p className="phome__plan-state" data-testid="plan-state">
        {codeLabel(plan.state)}
      </p>
      {plan.state === 'EXECUTING' ? (
        <HelpTip title={codeLabel(plan.state)} paragraphs={[`컷오프(${kst(plan.cutoffAt)}, 한국 시간)가 지나도 만료되지 않습니다. 묶인 주문이 모두 체결되고 대사가 이상 없으면 완료되고, 체결되지 않거나 일부만 체결된 채 끝나면 만료됩니다. 그동안 새 계획은 나오지 않습니다.`]} />
      ) : null}
    </div>
  )
  // The button that had the focus is replaced by the next step, which takes it.
  const focusOn = (testId: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus())

  const skip = async (): Promise<void> => {
    const skipped = await skipping.run(plan.planId)
    setConfirmFor(null)
    if (!skipped) {
      focusOn('skip-button')
      focusIfLost('[data-testid="plan-sheet"] button')
    }
  }

  return (
    <div className="phome__plan" ref={box} data-testid="plan" data-state={plan.state} data-funded={String(plan.funded)}>
      {halted ? (
        <p className="phome__ref" data-testid="plan-reference">
          주문 정지 중이라 참고용입니다. 정지 전에 나온 계획입니다.
        </p>
      ) : doubt ? (
        <p className="phome__ref" data-testid="plan-reference">
          다시 읽지 못했습니다. 마지막으로 읽은 계획이니 다시 읽기 전에는 내지 마세요.
        </p>
      ) : placing === 'passed' ? (
        <p className="phome__ref" data-testid="plan-reference">
          컷오프가 지났습니다. 지금 내지 마세요.
        </p>
      ) : held && (mayPlace || placing === 'placed') ? (
        <>
          <p className="phome__ref" data-testid="plan-reference">
            다시 읽는 중입니다. 읽기 전에는 내지 마세요.
          </p>
          {open && onRetry ? <SlowRetry onRetry={onRetry} /> : null}
        </>
      ) : placing === 'placed' ? (
        <p className="phome__ref" data-testid="plan-reference">
          {placedText(plan)}
        </p>
      ) : placing === 'unfunded' ? (
        <p className="phome__ref" data-testid="plan-reference">
          {UNFUNDED_TEXT}
        </p>
      ) : null}
      {plan.state === 'PROPOSED' ? null : state}
      <p className="acct-muted">
        <span className="phome__nw">{kst(plan.createdAt)}에</span> 만들었습니다. 컷오프는 <span className="phome__nw">{kst(plan.cutoffAt)}입니다</span> <span className="phome__nw">(한국 시간).</span>
      </p>
      {read ? (
        <p className={read.stale ? 'phome__old' : 'acct-muted'} data-testid="plan-read-at">
          {read.stale ? '오래된 데이터입니다. ' : ''}계좌 값은 <span className="phome__nw">{kst(read.asOf)}</span> <span className="phome__nw">(한국 시간)에</span> 읽었습니다.
        </p>
      ) : null}
      {onCard ? null : (
        <div className="pcard">
          <LegRows plan={plan} />
        </div>
      )}
      {!onCard || sharedTif(plan) === null ? null : <p className="acct-muted">주문 방식: {TIF_LABEL[sharedTif(plan)!] ?? sharedTif(plan)}</p>}
      {plan.funded || !(mayPlace || placing === 'placed' || placing === 'unfunded') ? null : <WaysOut plan={plan} held={held} />}

      <dl className="acct-facts">
        <Fact term="매도 합계" value={usd(plan.totals.sellUsd)} />
        <Fact term="매수 합계" value={usd(plan.totals.buyUsd)} />
        <Fact term="수수료 추정" value={usd(plan.totals.feeUsd)} />
        <Fact term="슬리피지 추정" value={usd(plan.totals.slippageUsd)} />
        <Fact term="쓸 수 있는 달러" value={usd(plan.dollars.haveUsd)} />
        <Fact term="매수에 필요한 달러" value={usd(plan.dollars.needUsd)} />
        {plan.funded ? null : <Fact term="부족" value={usd(plan.dollars.shortUsd)} short />}
      </dl>

      <section data-testid="plan-amounts">
        <h3 className="phome__subtitle">주문별 예상 금액</h3>
        <ul className="acct-list">
          {plan.legs.map((leg) => (
            <li className="acct-after" key={leg.legNo}>
              <span className="acct-after__symbol">
                {sideLabel(leg.side)} {leg.symbol} {leg.qty}주
              </span>
              <span className="acct-value">{usd(leg.estNotionalUsd)}</span>
            </li>
          ))}
        </ul>
      </section>

      {plan.after.length > 0 ? (
        <section data-testid="plan-after">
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

      {mayPlace ? (
        <section className={held ? 'pcard phome__held' : 'pcard'} data-testid="manual-guide">
          <div className="title-tip">
            <h3 className="phome__subtitle">토스 앱에서 직접 내기</h3>
            {plan.funded ? <HelpTip title="낸 뒤에 일어나는 일" paragraphs={AFTER_PLACING_HELP} /> : null}
          </div>
          <p className="acct-value">이 앱은 주문을 내지 않습니다. 토스 앱에서 직접 냅니다.</p>
          {toPlace(plan) ? (
            <p className="acct-value phome__check" data-testid="check-first">
              {CHECK_FIRST_TEXT}
            </p>
          ) : null}
          <ol className="acct-steps">
            {plan.funded ? (
              all ? <li>{WHOLE_PLAN_TEXT}</li> : null
            ) : (
              <li data-testid="manual-unfunded">이 계획의 매수 주문은 아직 내지 않습니다. 달러가 부족한 계획에는 아무 주문도 묶이지 않고, 이 계획은 컷오프 뒤 첫 점검에서 만료됩니다. 이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다.</li>
            )}
            {sellsOnly ? (
              <li data-testid="manual-sells-only">{sellsOnlyStart(all)}, 다 묶이면 그 계획이 실행 중이 되었다가 체결되고 대사가 이상 없으면 완료됩니다. 실행 중에는 새 계획이 나오지 않습니다.</li>
            ) : null}
            {rowSentences(plan).map(({ kind, text }) => (
              <li key={kind}>{text}</li>
            ))}
            <li>
              컷오프 <span className="phome__nw">{kst(plan.cutoffAt)}</span><span className="phome__nw">(한국 시간)</span> 전에 냅니다. 컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다. <HelpTip title="컷오프" paragraphs={['컷오프는 정규장 마감보다 이르고, 조기 마감일은 이 시각에 이미 반영되어 있습니다.']} />
            </li>
          </ol>
        </section>
      ) : null}

      {open && skipping.error ? <SkipError message={skipping.error} /> : null}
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
            <button type="button" className="btn btn--strong acct-btn acct-btn--block" disabled={skipping.busy} onClick={() => void skip()} data-testid="skip-confirm">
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

      <footer className="phome__names">
        {plan.state === 'PROPOSED' ? state : null}
        <p className="acct-muted">
          {VARIANT_LABEL[plan.variant] ?? plan.variant} · {codeLabel(plan.reason)} · 해시 {plan.planHashPrefix}
        </p>
      </footer>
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
