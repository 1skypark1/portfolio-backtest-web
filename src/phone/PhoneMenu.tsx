// 내 메뉴 on a phone (#159): the log, the target, the extra-funds calculator, the notification, the settings, the ledger,
// halting orders and signing out. It opens from the button at the top right of every tab (#182). The sheets that stack on the
// menu are its siblings, not its children, so each gives the focus back to the row that opened it.

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { sameChange, type GatewayError, type Status, type TargetView } from '../api/gateway'
import { cancelChange, changeMoved } from '../features/account/accountActions'
import { RESUME_ON_MAC } from '../features/account/haltMessage'
import { TargetSummary } from '../features/account/HomeScreen'
import { haltedByText, ledgerOk } from '../features/account/labels'
import { kst, kstLong } from '../features/account/money'
import { HaltCodes } from '../features/account/parts'
import { PushToggle } from '../features/account/PushToggle'
import { ContributionForm } from '../features/account/RebalanceScreen'
import { SessionContext, useSession, type SessionValue } from '../features/account/session'
import { TargetDialog } from '../features/account/TargetDialog'
import { ErrorBox, SlowRetry, errorText, useFocusKept } from '../features/account/ui'
import { useResource } from '../features/account/useResource'
import { CardList, CardRow } from './CardList'
import { focusIfLost } from '../components/focus'
import { Sheet } from '../components/Sheet'
import './menu.css'

/** `menu` is the menu itself; `sub` is what stacks on it (the home opens the target sheet on its own). */
export interface MenuState {
  menu: boolean
  sub: 'target' | 'contribution' | 'halt' | 'ledger' | null
}

export const MENU_CLOSED: MenuState = { menu: false, sub: null }

/** The button that opens the menu, where the focus goes back to when what had it is gone. */
export const MENU_BUTTON = '[data-testid="phone-menu-open"]'

interface Props {
  state: MenuState
  onState(next: MenuState | ((now: MenuState) => MenuState)): void
  /** Null without a session: then only the settings are offered. */
  value: SessionValue | null
  /** Why there is no status though there may be a session: a failed read to retry (`error`), or the first one on its way. */
  unavailable?: { error: GatewayError | null; reading: boolean; onRetry(): void }
  onOpenLog(): void
  onOpenSettings(): void
  /** The gateway accepted a halt made here, whether or not the status can be read after it. */
  onHalted(): void
  /** The same for the cancel of a waiting target change. */
  onCancelled(): void
}

const QUIET_CLOSE = 'btn acct-btn settings__close'

export function PhoneMenu({ state, onState, value, unavailable, onOpenLog, onOpenSettings, onHalted, onCancelled }: Props) {
  // A menu that took the place of another (the status came back, or went) has nothing to return the focus to by itself.
  const close = (): void => {
    onState(MENU_CLOSED)
    focusIfLost(MENU_BUTTON)
  }
  return (
    <>
      <button type="button" className="phmenu__open" data-testid="phone-menu-open" aria-label="내 메뉴" aria-haspopup="dialog" onClick={() => onState({ menu: true, sub: null })}>
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
          <circle cx="12" cy="8.5" r="4" fill="currentColor" />
          <path d="M4.5 20a7.5 6.5 0 0 1 15 0z" fill="currentColor" />
        </svg>
      </button>
      {value ? (
        <SessionContext.Provider value={value}>
          <SignedInMenu state={state} onState={onState} onOpenLog={onOpenLog} onOpenSettings={onOpenSettings} onHalted={onHalted} onCancelled={onCancelled} />
        </SessionContext.Provider>
      ) : (
        <Sheet open={state.menu} onClose={close} title="내 메뉴" testId="phone-menu" className="settings phmenu" closeClassName={QUIET_CLOSE}>
          {unavailable ? <Unavailable {...unavailable} /> : null}
          <CardList label="설정">
            <CardRow title="설정" onOpen={onOpenSettings} testId="phone-menu-settings" />
          </CardList>
        </Sheet>
      )}
    </>
  )
}

/**
 * Without the status there is no knowing whether orders are halted, and nothing to halt them with. A read can also neither
 * answer nor fail; once it is slow it can be asked again, and the newest read counts.
 */
function Unavailable({ error, reading, onRetry }: NonNullable<Props['unavailable']>) {
  // The button of a slow read goes when the read ends: the focus on it goes to the retry that stays.
  const focus = useFocusKept('[data-testid="menu-retry"]')
  return (
    <div className="phmenu__unavailable" {...focus}>
      {error ? (
        <div className="acct-error" role="alert" data-testid="menu-unread">
          <p className="acct-error__text">{errorText(error)} 상태를 읽기 전에는 주문 정지 여부를 알 수 없고, 여기에서 정지할 수 없습니다.</p>
          {/* Kept focusable while it reads, so that the focus does not drop out of the sheet. */}
          <button type="button" className="btn" aria-disabled={reading} onClick={() => (reading ? undefined : onRetry())} data-testid="menu-retry">
            {reading ? '다시 읽는 중' : '다시 시도'}
          </button>
        </div>
      ) : (
        <p className="acct-muted" role="status">
          상태를 읽는 중입니다.
        </p>
      )}
      {!error || reading ? <SlowRetry onRetry={onRetry} /> : null}
    </div>
  )
}

function SignedInMenu({ state, onState, onOpenLog, onOpenSettings, onHalted, onCancelled }: Omit<Props, 'value' | 'unavailable'>) {
  const session = useSession()
  const { status, gateway } = session
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  // Set by a halt made here, until the menu has drawn what took the row's place.
  const justHalted = useRef(false)
  // A sheet puts away only itself: by the time it reports a close, a quick second press may have opened another one.
  const back = (sub: MenuState['sub']) => (): void => onState((now) => (now.sub === sub ? { ...now, sub: null } : now))
  const open = (sub: MenuState['sub']): void => {
    setProblem('')
    onState({ menu: state.menu, sub })
  }

  // Halted somewhere else while the question was open: there is nothing to ask any more.
  useEffect(() => {
    if (status.halted && state.sub === 'halt') back('halt')()
    // The row that opened the question is gone; the focus goes to what took its place, once the question has closed.
    else if (status.halted && justHalted.current) {
      justHalted.current = false
      document.querySelector<HTMLElement>('[data-testid="menu-halted"]')?.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.halted, state.sub])

  const halt = async (): Promise<void> => {
    setBusy(true)
    setProblem('')
    try {
      await gateway.postHalt()
      onHalted()
      justHalted.current = true
      await session.reload()
    } catch (e) {
      setProblem(errorText(e))
    }
    setBusy(false)
  }

  const signOut = async (): Promise<void> => {
    setBusy(true)
    setProblem('')
    try {
      await session.signOut()
      onState(MENU_CLOSED)
    } catch (e) {
      setProblem(errorText(e))
    }
    setBusy(false)
  }

  const healthy = ledgerOk(status)

  return (
    <>
      <Sheet
        open={state.menu}
        onClose={() => {
          onState(MENU_CLOSED)
          focusIfLost(MENU_BUTTON)
        }}
        title="내 메뉴" testId="phone-menu" className="settings phmenu" closeClassName={QUIET_CLOSE}>
        <CardList label="계좌">
          <CardRow title="기록" onOpen={onOpenLog} testId="phone-menu-log" />
          <CardRow title="목표 비중" onOpen={() => open('target')} testId="phone-menu-target" />
          <CardRow title="추가 자금 계산" onOpen={() => open('contribution')} testId="phone-menu-contribution" />
        </CardList>
        <div className="phmenu__group">
          <PushToggle />
          <CardList label="설정과 장부">
            <CardRow title="설정" onOpen={onOpenSettings} testId="phone-menu-settings" />
            <CardRow
              title="장부"
              detail={session.unread !== null ? '마지막으로 읽은 값' : undefined}
              value={<span data-testid="menu-ledger">{healthy ? '정상' : '확인 필요'}</span>}
              onOpen={() => open('ledger')}
              testId="phone-menu-ledger"
            />
          </CardList>
        </div>
        {status.halted ? (
          <div className="phmenu__card phmenu__halted" data-testid="menu-halted" tabIndex={-1}>
            <p className="phmenu__halted-title">주문 정지됨</p>
            <p>
              정지한 쪽: {haltedByText(status.haltedBy)} · {kst(status.haltedAt)} (한국 시간)
            </p>
            <HaltCodes codes={status.haltCodes} className="acct-codes" />
            <p>{RESUME_ON_MAC}</p>
          </div>
        ) : null}
        {problem && state.sub !== 'halt' ? (
          <p className="acct-notice" role="alert" data-testid="action-error">
            {problem}
          </p>
        ) : null}
        <CardList label="주문과 로그인">
          {status.halted ? null : <CardRow title="주문 정지" onOpen={() => open('halt')} testId="phone-menu-halt" />}
          <CardRow title="로그아웃" onOpen={() => (busy ? undefined : void signOut())} testId="phone-menu-logout" />
        </CardList>
      </Sheet>

      <Sheet open={state.sub === 'ledger'} onClose={back('ledger')} title="장부" testId="ledger-sheet" closeClassName={QUIET_CLOSE}>
        <LedgerFacts status={status} ok={healthy} unread={session.unread !== null} />
      </Sheet>

      <Sheet open={state.sub === 'halt'} onClose={back('halt')} title="주문 정지" testId="halt-sheet" closeClassName={QUIET_CLOSE}>
        <p className="acct-value">주문을 정지할까요? 새 계획을 내지 않습니다.</p>
        <p className="acct-value">이미 낸 주문은 토스에 그대로 남습니다. {RESUME_ON_MAC}</p>
        {problem ? (
          <p className="acct-notice" role="alert" data-testid="action-error">
            {problem}
          </p>
        ) : null}
        <button type="button" className="btn btn--strong btn--danger acct-btn" disabled={busy} onClick={() => void halt()} data-testid="halt-confirm">
          지금 정지
        </button>
      </Sheet>

      <Sheet open={state.sub === 'contribution'} onClose={back('contribution')} title="추가 자금 계산" testId="contribution-sheet" className="settings phmenu phmenu-contribution" closeClassName={QUIET_CLOSE}>
        <ContributionForm gateway={gateway} />
      </Sheet>

      <TargetSheet open={state.sub === 'target'} onClose={back('target')} onCancelled={onCancelled} />
    </>
  )
}

function LedgerFacts({ status, ok, unread }: { status: Status; ok: boolean; unread: boolean }) {
  return (
    <section className="phmenu__card" aria-label="장부 상태">
      {unread ? <p className="acct-muted">상태를 다시 읽지 못했습니다. 마지막으로 읽은 값입니다.</p> : null}
      <dl className="acct-facts">
        <div>
          <dt>장부</dt>
          <dd>
            {ok ? '정상' : '확인 필요'} <span className="acct-muted">· #{status.ledger.headSeq}</span>
          </dd>
        </div>
        <div>
          <dt>마지막 대사</dt>
          <dd>{kst(status.ledger.lastReconcileAt)}</dd>
        </div>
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
          <dd>{status.halted ? '정지 중' : kst(status.nextCheckAt)}</dd>
        </div>
        <div>
          <dt>미체결 주문</dt>
          <dd>{status.liveOrders}건</dd>
        </div>
      </dl>
    </section>
  )
}

/** The target in force, a waiting change with its cancel, and the window that proposes a new one. */
function TargetSheet({ open, onClose, onCancelled }: { open: boolean; onClose(): void; onCancelled(): void }) {
  const session = useSession()
  const { status, gateway } = session
  // Read again whenever the ledger has moved, so the sheet never shows a past change.
  const target = useResource((signal, gw) => gw.getTarget(signal), [status.ledger.headSeq, status.targetPending?.effectiveAt])
  const [dialog, setDialog] = useState(false)
  // The confirmation belongs to the waiting change it was opened for (the same case as #151).
  const [confirmFor, setConfirmFor] = useState<TargetView | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // Put away with the sheet, however it closed: the window that proposes a change does not outlive it.
  if (!open && (confirmFor !== null || problem !== '' || dialog)) {
    setConfirmFor(null)
    setProblem('')
    setDialog(false)
  }
  const data = target.state.status === 'ready' ? target.state.data : null
  const pending: TargetView | null = data?.pending ?? null
  const effectiveAt = pending?.effectiveAt ?? status.targetPending?.effectiveAt
  const confirm = pending !== null && confirmFor !== null && sameChange(pending, confirmFor)
  const focusOn = (testId: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus())

  // A sheet opened on a screen read long ago reads both again.
  const readAgain = useEffectEvent(() => {
    void session.refresh()
    target.reload()
  })
  useEffect(() => {
    if (open) readAgain()
  }, [open])

  // What is waiting is not what the confirmation was opened for: the confirmation closes and says so.
  useEffect(() => {
    if (busy || !data || confirmFor === null || (data.pending && sameChange(data.pending, confirmFor))) return
    setConfirmFor(null)
    setProblem(changeMoved(data.pending !== null))
    focusIfLost(data.pending ? '[data-testid="target-cancel"]' : '[data-testid="target-open"]')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const cancel = async (shown: TargetView): Promise<void> => {
    setBusy(true)
    setProblem('')
    const out = await cancelChange(gateway, shown)
    if (out.ok) {
      onCancelled()
      await session.reload()
      target.reload()
      setConfirmFor(null)
      focusOn('target-open')
    } else {
      setProblem(out.message)
      if (out.moved) {
        setConfirmFor(null)
        focusOn(out.moved.waiting ? 'target-cancel' : 'target-open')
        await session.refresh()
        target.reload()
      }
    }
    setBusy(false)
  }

  return (
    <>
      <Sheet
        open={open}
        onClose={() => {
          onClose()
          focusIfLost('[data-testid="home-status"]')
        }}
        title="목표 비중"
        testId="target-sheet"
        closeClassName={QUIET_CLOSE}
      >
        <div className="phmenu__target" ref={box}>
          {target.state.status === 'loading' ? (
            <>
              <p className="acct-muted" role="status">목표를 읽는 중입니다.</p>
              <SlowRetry onRetry={target.reload} />
            </>
          ) : null}
          {target.state.status === 'error' ? <ErrorBox error={target.state.error} onRetry={target.reload} /> : null}
          {data ? (
            data.current ? (
              <section aria-label="적용 중인 목표">
                <p className="acct-label">적용 중</p>
                <TargetSummary view={data.current} />
              </section>
            ) : (
              <p className="acct-muted">아직 목표가 없습니다.</p>
            )
          ) : null}
          {effectiveAt !== undefined ? (
            <div className="acct-pending" data-testid="target-pending">
              <p>목표 변경이 대기 중입니다. {kstLong(effectiveAt)} (한국 시간)부터 적용됩니다.</p>
              {pending ? <TargetSummary view={pending} /> : null}
              {pending === null ? null : confirm ? (
                <>
                  <button type="button" className="btn btn--strong acct-btn" disabled={busy} onClick={() => void cancel(pending)} data-testid="target-cancel-confirm">
                    대기 중인 변경 취소
                  </button>
                  <button
                    type="button"
                    className="btn acct-btn"
                    data-testid="target-keep"
                    onClick={() => {
                      setConfirmFor(null)
                      focusOn('target-cancel')
                    }}
                  >
                    그대로 두기
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn acct-btn"
                  data-testid="target-cancel"
                  onClick={() => {
                    setConfirmFor(pending)
                    focusOn('target-keep')
                  }}
                >
                  변경 취소…
                </button>
              )}
            </div>
          ) : null}
          {problem ? (
            <p className="acct-notice" role="alert" data-testid="action-error">
              {problem}
            </p>
          ) : null}
          <button type="button" className="btn acct-btn acct-btn--block" onClick={() => setDialog(true)} data-testid="target-open">
            목표 변경…
          </button>
        </div>
      </Sheet>
      <TargetDialog
        open={dialog}
        onClose={() => setDialog(false)}
        cancelPlace="내 메뉴 › 목표 비중"
        onProposed={() => {
          void session.reload()
          target.reload()
        }}
      />
    </>
  )
}
