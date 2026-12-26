// 내 메뉴 on a phone (#159, #188): the log, the target, the extra-funds calculator, the notification, the settings, the
// ledger, halting orders and signing out. It opens from the button at the top right of every tab (#182). It is one sheet
// whose content changes: a screen opened from the list takes its place, with back, the title and close at the top.

import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { sameChange, type GatewayError, type Status, type TargetView } from '../api/gateway'
import { focusIfLost } from '../components/focus'
import { HelpTip } from '../components/HelpTip'
import { Sheet } from '../components/Sheet'
import { SettingsBody } from '../components/shell/SettingsDialog'
import { cancelChange, changeMoved } from '../features/account/accountActions'
import { RESUME_ON_MAC } from '../features/account/haltMessage'
import { bpText, ruleText } from '../features/account/HomeScreen'
import { codeLabel, haltedByText, ledgerOk } from '../features/account/labels'
import { kst, kstLong } from '../features/account/money'
import { PushToggle } from '../features/account/PushToggle'
import { ContributionForm } from '../features/account/RebalanceScreen'
import { SessionContext, useSession, type SessionValue } from '../features/account/session'
import { TargetProposal, proposalHelp } from '../features/account/TargetDialog'
import { ErrorBox, SlowRetry, errorText, useFocusKept } from '../features/account/ui'
import { useResource } from '../features/account/useResource'
import { CardList, CardRow } from './CardList'
import { dismissFailed, readFlight, requestHalt, subscribeFlight } from './flight'
import { SettingsData } from './settingsData'
import './menu.css'

type Sub = 'target' | 'contribution' | 'halt' | 'ledger' | 'settings'

/** `menu` is the list itself; `sub` is the screen in its place (the home opens the target screen without the list). */
export interface MenuState {
  menu: boolean
  sub: Sub | null
}

export const MENU_CLOSED: MenuState = { menu: false, sub: null }

/** The button that opens the menu, where the focus goes back to when what had it is gone. */
export const MENU_BUTTON = '[data-testid="phone-menu-open"]'

const SHEET = '[data-testid="phone-menu"]'
const TITLES: Record<Sub, string> = { target: '목표 비중', contribution: '추가 자금 계산', halt: '주문 정지', ledger: '장부', settings: '설정' }
const CHANGE_TITLE = '목표 변경'
const QUIET_CLOSE = 'btn acct-btn settings__close'

interface Props {
  state: MenuState
  onState(next: MenuState | ((now: MenuState) => MenuState)): void
  /** Null without a session: then only the settings are offered. */
  value: SessionValue | null
  /** Why there is no status though there may be a session: a failed read to retry (`error`), or the first one on its way. */
  unavailable?: { error: GatewayError | null; reading: boolean; onRetry(): void }
  onOpenLog(): void
  /** The gateway accepted the cancel of a waiting target change made here, whether or not the status can be read after it. */
  onCancelled(): void
}

export function PhoneMenu({ state, onState, value, unavailable, onOpenLog, onCancelled }: Props) {
  const { sub } = state
  const open = state.menu || sub !== null
  const settings = useContext(SettingsData)
  const flight = useSyncExternalStore(subscribeFlight, readFlight, readFlight)
  // The window that proposes a target is a screen of its own, one step under the target screen.
  const [changing, setChanging] = useState(false)
  // A request of this sheet that cannot be taken back is running (a halt says so itself, in `flight`).
  const [busy, setBusy] = useState(false)
  // What was asked for while a form had unsaved input: done if the reader throws the input away.
  const [ask, setAsk] = useState<(() => void) | null>(null)
  const dirty = useRef(false)
  const locked = busy || (sub === 'halt' && flight.halting)
  // The list's height when a screen took its place: the screen is as tall, so that no button of its own lands where the
  // list's lower rows were pressed.
  const [height, setHeight] = useState(0)
  const screen = useRef<HTMLDivElement>(null)
  // What was pressed when the question came up: the focus goes back there.
  const asked = useRef<HTMLElement | null>(null)

  if (!open && (changing || busy || ask || height)) {
    setChanging(false)
    setBusy(false)
    setAsk(null)
    setHeight(0)
  }
  if (sub !== 'target' && changing) setChanging(false)
  useEffect(() => {
    if (!open) dirty.current = false
  }, [open])

  const focusOn = (selector: string): void => void requestAnimationFrame(() => document.querySelector<HTMLElement>(`${SHEET} ${selector}`)?.focus())
  // A new screen starts at its top with the focus on its title, as a sheet does when it opens.
  const focusTitle = (): void =>
    void requestAnimationFrame(() => {
      const title = document.querySelector<HTMLElement>(`${SHEET} .settings__title`)
      if (!title) return
      title.closest('.settings__in')?.scrollTo(0, 0)
      title.tabIndex = -1
      title.focus({ preventScroll: true })
    })

  /** Whether what is on the screen would be lost: the target form, or an amount typed and not yet calculated. */
  const unsaved = (): boolean => {
    if (changing) return dirty.current
    if (sub !== 'contribution') return false
    const typed = screen.current?.querySelector<HTMLInputElement>('[data-testid="contribution-usd"]')?.value
    return Boolean(typed) && !screen.current?.querySelector('[data-testid="contribution-result"]')
  }

  const keep = (): void => {
    setAsk(null)
    const back = asked.current
    requestAnimationFrame(() => back?.focus())
  }

  const leave = (then: () => void): void => {
    if (locked) return
    // While the question is up only its own two buttons answer it.
    if (ask) return
    if (!unsaved()) return then()
    asked.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setAsk(() => then)
    focusOn('[data-testid="discard-keep"]')
  }

  const discard = (): void => {
    dirty.current = false
    const then = ask
    setAsk(null)
    then?.()
  }

  const enter = (next: Sub): void => {
    setHeight(screen.current?.offsetHeight ?? 0)
    onState({ menu: state.menu, sub: next })
    focusTitle()
  }

  const back = (): void =>
    leave(() => {
      if (changing) {
        setChanging(false)
        focusOn('[data-testid="target-open"]')
        return
      }
      onState((now) => ({ ...now, sub: null }))
      focusOn(`[data-testid="phone-menu-${sub}"] button`)
    })

  const close = (): void =>
    leave(() => {
      onState(MENU_CLOSED)
      // A screen opened without the list was opened from the home. A sheet that took the place of another (the status
      // came back, or went) has nothing to return the focus to by itself.
      focusIfLost(state.menu ? MENU_BUTTON : '[data-testid="home-status"]')
    })

  // Halted somewhere else while the question was open: there is nothing to ask any more. The row that opened it is gone
  // with it, so the focus goes to what took its place.
  const halted = value?.status.halted ?? false
  useEffect(() => {
    if (!halted || sub !== 'halt') return
    onState((now) => (now.sub === 'halt' ? { ...now, sub: null } : now))
    focusOn('[data-testid="menu-halted"]')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [halted, sub])

  const kept = useFocusHeld(screen)

  const title = changing ? CHANGE_TITLE : sub ? TITLES[sub] : '내 메뉴'
  const onBack = sub !== null && state.menu ? back : changing ? back : undefined
  // The screens of a session go by their old names, so that what reads them finds them.
  const testId = sub === 'settings' ? 'menu-settings-screen' : sub === 'target' ? (changing ? 'target-dialog' : 'target-sheet') : sub ? `${sub}-sheet` : 'menu-list'

  let body: ReactNode
  if (sub === 'settings') body = <SettingsBody data={settings} />
  else if (!value)
    body = (
      <>
        {unavailable ? <Unavailable {...unavailable} /> : null}
        <CardList label="설정">
          <CardRow title="설정" onOpen={() => enter('settings')} testId="phone-menu-settings" />
        </CardList>
      </>
    )
  else
    body = (
      <SessionContext.Provider value={value}>
        {sub === null ? (
          <MenuList onEnter={enter} onOpenLog={onOpenLog} onState={onState} onBusy={setBusy} busy={busy} />
        ) : sub === 'ledger' ? (
          <LedgerFacts status={value.status} ok={ledgerOk(value.status)} unread={value.unread !== null} />
        ) : sub === 'halt' ? (
          <HaltQuestion />
        ) : sub === 'contribution' ? (
          <div className="phmenu-contribution">
            <ContributionForm gateway={value.gateway} />
          </div>
        ) : (
          <TargetScreen
            changing={changing}
            onChange={() => {
              dirty.current = false
              setChanging(true)
              focusTitle()
            }}
            fromMenu={state.menu}
            onCancelled={onCancelled}
            onBusy={setBusy}
            onDirty={(is) => (dirty.current = is)}
          />
        )}
      </SessionContext.Provider>
    )

  return (
    <>
      <button type="button" className="phmenu__open" data-testid="phone-menu-open" aria-label="내 메뉴" aria-haspopup="dialog" onClick={() => onState({ menu: true, sub: null })}>
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
          <circle cx="12" cy="8.5" r="4" fill="currentColor" />
          <path d="M4.5 20a7.5 6.5 0 0 1 15 0z" fill="currentColor" />
        </svg>
      </button>
      <Sheet open={open} onClose={close} onBack={onBack} locked={locked} title={title} testId="phone-menu" className="settings phmenu" closeClassName={QUIET_CLOSE}>
        <div ref={screen} {...kept} className="phmenu__screen" data-testid={testId} style={sub && height ? { minHeight: height } : undefined}>
          {ask ? (
            <div className="phmenu__card phmenu__discard" role="alertdialog" aria-label="입력한 내용 버리기" data-testid="discard">
              <p>입력한 내용을 버릴까요?</p>
              <button type="button" className="pbtn pbtn--primary" onClick={keep} data-testid="discard-keep">
                계속 입력
              </button>
              <button type="button" className="pbtn" onClick={discard} data-testid="discard-confirm">
                버리기
              </button>
            </div>
          ) : null}
          {/* Kept mounted under the question, so that what was typed is there on the way back. */}
          <div className="phmenu__body" hidden={ask !== null}>
            {body}
          </div>
        </div>
      </Sheet>
      {flight.failed && !(open && sub === 'halt') ? <HaltFailed message={flight.failed.message} /> : null}
    </>
  )
}

/**
 * What a part of the sheet held, held again when an answer draws the part anew: the control of the same name, or the
 * title when there is none any more.
 */
function useFocusHeld(part: { current: HTMLElement | null }) {
  const held = useRef<{ node: Element; name: string | undefined } | null>(null)
  useLayoutEffect(() => {
    const was = held.current
    if (!was || was.node.isConnected) return
    held.current = null
    const again = was.name ? part.current?.querySelector<HTMLElement>(`[data-testid="${was.name}"] button, button[data-testid="${was.name}"]`) : null
    const lost = !document.activeElement || document.activeElement === document.body || document.activeElement.tagName === 'DIALOG'
    if (lost) (again ?? part.current?.closest('dialog')?.querySelector<HTMLElement>('.settings__title'))?.focus()
  })
  return {
    onFocus: (event: FocusEvent) => (held.current = { node: event.target, name: event.target.closest<HTMLElement>('[data-testid]:not(.phmenu__screen)')?.dataset.testid }),
    onBlur: (event: FocusEvent) => {
      // Removing what has the focus blurs it: that one stays remembered.
      if (event.relatedTarget) held.current = null
    },
  }
}

/** A halt that failed, said on whatever screen the reader is on by now. */
function HaltFailed({ message }: { message: string }) {
  const [shell, setShell] = useState<Element | null>(null)
  useEffect(() => setShell(document.querySelector('[data-testid="app"] .shell')), [])
  if (!shell) return null
  return createPortal(
    <div className="acct-notice phead__notice phmenu__failed" role="alert" data-testid="halt-failed">
      <p>주문 정지 요청이 실패했습니다. {message} 정지 상태를 확인하세요.</p>
      <button type="button" className="btn acct-btn" onClick={dismissFailed}>
        확인
      </button>
    </div>,
    shell,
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

interface ListProps {
  onEnter(sub: Sub): void
  onOpenLog(): void
  onState: Props['onState']
  onBusy(busy: boolean): void
  busy: boolean
}

function MenuList({ onEnter, onOpenLog, onState, onBusy, busy }: ListProps) {
  const session = useSession()
  const { status } = session
  const [problem, setProblem] = useState('')

  const signOut = async (): Promise<void> => {
    onBusy(true)
    setProblem('')
    try {
      await session.signOut()
      onState(MENU_CLOSED)
    } catch (e) {
      setProblem(errorText(e))
    }
    onBusy(false)
  }

  return (
    <>
      <CardList label="계좌">
        <CardRow title="기록" onOpen={onOpenLog} testId="phone-menu-log" />
        <CardRow title="목표 비중" onOpen={() => onEnter('target')} testId="phone-menu-target" />
        <CardRow title="추가 자금 계산" onOpen={() => onEnter('contribution')} testId="phone-menu-contribution" />
      </CardList>
      <div className="phmenu__group">
        <PushToggle />
        <CardList label="설정과 장부">
          <CardRow title="설정" onOpen={() => onEnter('settings')} testId="phone-menu-settings" />
          <CardRow
            title="장부"
            detail={session.unread !== null ? '마지막으로 읽은 값' : undefined}
            value={<span data-testid="menu-ledger">{ledgerOk(status) ? '정상' : '확인 필요'}</span>}
            onOpen={() => onEnter('ledger')}
            testId="phone-menu-ledger"
          />
        </CardList>
      </div>
      {status.halted ? (
        <div className="phmenu__card phmenu__halted" data-testid="menu-halted" tabIndex={-1}>
          <p className="phmenu__halted-title">주문 정지됨</p>
          <p>
            정지한 쪽: {haltedByText(status.haltedBy)} · <span className="phmenu__when">{kst(status.haltedAt)}</span> (한국 시간)
          </p>
          <ul className="phmenu__reasons">
            {status.haltCodes.map((code) => (
              <li key={code}>
                {codeLabel(code) === code ? null : `${codeLabel(code)} `}
                <code>{code}</code>
              </li>
            ))}
          </ul>
          <p>{RESUME_ON_MAC}</p>
        </div>
      ) : null}
      {problem ? (
        <p className="acct-notice" role="alert" data-testid="action-error">
          {problem}
        </p>
      ) : null}
      <CardList label="주문과 로그인">
        {status.halted ? null : <CardRow title="주문 정지" onOpen={() => onEnter('halt')} testId="phone-menu-halt" />}
        <CardRow title="로그아웃" chevron={false} onOpen={() => (busy ? undefined : void signOut())} testId="phone-menu-logout" />
      </CardList>
    </>
  )
}

function HaltQuestion() {
  const { gateway, reload } = useSession()
  const { halting, failed } = useSyncExternalStore(subscribeFlight, readFlight, readFlight)
  // Until the status that follows the answer has been read, so that the question is not asked again in between.
  const [sent, setSent] = useState(false)

  const halt = async (): Promise<void> => {
    setSent(true)
    await requestHalt(gateway)
    await reload()
    setSent(false)
  }

  return (
    <>
      <div className="phmenu__card phmenu__ask">
        <p>주문을 정지할까요? 새 계획을 내지 않습니다.</p>
        <p>이미 낸 주문은 토스에 그대로 남습니다. {RESUME_ON_MAC}</p>
      </div>
      {failed ? (
        <p className="acct-notice" role="alert" data-testid="action-error">
          {failed.message}
        </p>
      ) : null}
      <button type="button" className="pbtn pbtn--danger" disabled={halting || sent} onClick={() => void halt()} data-testid="halt-confirm">
        지금 정지
      </button>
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
          <dd><span className="phmenu__when">{kst(status.ledger.lastReconcileAt)}</span></dd>
        </div>
        <div>
          <dt>마지막 관측</dt>
          <dd><span className="phmenu__when">{kst(status.lastSnapshotAt)}</span></dd>
        </div>
        <div>
          <dt>시세 경과</dt>
          <dd>{status.quoteAgeSec === null ? '없음' : `${status.quoteAgeSec}초`}</dd>
        </div>
        <div>
          <dt>다음 점검</dt>
          <dd><span className="phmenu__when">{status.halted ? '정지 중' : kst(status.nextCheckAt)}</span></dd>
        </div>
        <div>
          <dt>미체결 주문</dt>
          <dd>{status.liveOrders}건</dd>
        </div>
      </dl>
    </section>
  )
}

/** One target as a table: the symbols and their weights and ranges in columns, the rule under them. */
function TargetTable({ view }: { view: TargetView }) {
  const bound = (value: number | undefined): string => (value === undefined ? '밴드' : bpText(value))
  return (
    <div className="phmenu__table" data-testid="target-summary">
      <table>
        <thead>
          <tr>
            <th scope="col">종목</th>
            <th scope="col">비중</th>
            <th scope="col">허용 범위</th>
          </tr>
        </thead>
        <tbody>
          {view.assets.map((a) => (
            <tr key={a.symbol}>
              <th scope="row">{a.symbol}</th>
              <td>{bpText(a.weightBp)}</td>
              <td>
                {a.lowerBp === undefined && a.upperBp === undefined ? (
                  '—'
                ) : (
                  // In large text the range breaks between its two ends, never inside a number.
                  <>
                    <span className="phmenu__when">{bound(a.lowerBp)}–</span>
                    <wbr />
                    <span className="phmenu__when">{bound(a.upperBp)}</span>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="acct-muted">{ruleText(view)}</p>
    </div>
  )
}

interface TargetProps {
  changing: boolean
  onChange(): void
  fromMenu: boolean
  onCancelled(): void
  onBusy(busy: boolean): void
  onDirty(dirty: boolean): void
}

/** The target in force, a waiting change with its cancel, and the way to propose a new one. */
function TargetScreen({ changing, onChange, fromMenu, onCancelled, onBusy, onDirty }: TargetProps) {
  const session = useSession()
  const { status, gateway } = session
  // Read again whenever the ledger has moved, so the screen never shows a past change.
  const target = useResource((signal, gw) => gw.getTarget(signal), [status.ledger.headSeq, status.targetPending?.effectiveAt])
  // The confirmation belongs to the waiting change it was opened for (the same case as #151).
  const [confirmFor, setConfirmFor] = useState<TargetView | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const data = target.state.status === 'ready' ? target.state.data : null
  const pending: TargetView | null = data?.pending ?? null
  // The target just read says what waits; the status says it only until there is such an answer.
  const effectiveAt = data && !target.reading ? pending?.effectiveAt : (pending?.effectiveAt ?? status.targetPending?.effectiveAt)
  const confirm = pending !== null && confirmFor !== null && sameChange(pending, confirmFor)
  const focusOn = (testId: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus())

  // A screen opened on a status read long ago reads it again.
  const readAgain = useEffectEvent(() => void session.refresh())
  useEffect(() => {
    readAgain()
  }, [])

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
    onBusy(true)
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
    onBusy(false)
  }

  if (changing)
    return (
      <div className="phmenu__change">
        <TargetProposal
          onBusy={onBusy}
          onDirty={onDirty}
          limitsSaid
          onProposed={() => {
            void session.reload()
            target.reload()
          }}
        >
          <p className="phmenu__help">
            제안과 대기 <HelpTip title="목표 변경" paragraphs={[proposalHelp(fromMenu ? '내 메뉴 › 목표 비중' : '홈 › 목표 비중')]} />
          </p>
        </TargetProposal>
      </div>
    )

  return (
    <div className="phmenu__target" ref={box}>
      {target.state.status === 'loading' ? (
        <>
          <p className="acct-muted" role="status">
            목표를 읽는 중입니다.
          </p>
          <SlowRetry onRetry={target.reload} />
        </>
      ) : null}
      {target.state.status === 'error' ? <ErrorBox error={target.state.error} onRetry={target.reload} /> : null}
      {data ? (
        data.current ? (
          <section className="phmenu__card" aria-label="적용 중인 목표">
            <p className="phmenu__label">적용 중</p>
            <TargetTable view={data.current} />
          </section>
        ) : (
          <p className="acct-muted">아직 목표가 없습니다.</p>
        )
      ) : null}
      {effectiveAt !== undefined ? (
        <div className="phmenu__card phmenu__pending" data-testid="target-pending">
          <p className="phmenu__label">대기 중</p>
          <p>
            목표 변경이 대기 중입니다. <span className="phmenu__when">{kstLong(effectiveAt)}</span> (한국 시간)부터 적용됩니다.
          </p>
          {pending ? <TargetTable view={pending} /> : null}
          {pending === null ? null : (
            <>
              {/* The confirm has its place before it is asked for, so nothing moves: keeping stands where the press that
                  asked was, and a second press there cancels nothing. */}
              {confirm ? (
                <button type="button" className="pbtn pbtn--danger" disabled={busy} onClick={() => void cancel(pending)} data-testid="target-cancel-confirm">
                  대기 중인 변경 취소
                </button>
              ) : (
                <span className="pbtn phmenu__slot" aria-hidden="true">
                  대기 중인 변경 취소
                </span>
              )}
              <button
                type="button"
                className="pbtn"
                key={confirm ? 'keep' : 'cancel'}
                data-testid={confirm ? 'target-keep' : 'target-cancel'}
                onClick={() => {
                  setConfirmFor(confirm ? null : pending)
                  focusOn(confirm ? 'target-cancel' : 'target-keep')
                }}
              >
                {confirm ? '그대로 두기' : '변경 취소…'}
              </button>
            </>
          )}
        </div>
      ) : null}
      {problem ? (
        <p className="acct-notice" role="alert" data-testid="action-error">
          {problem}
        </p>
      ) : null}
      <button type="button" className="pbtn" onClick={onChange} data-testid="target-open">
        목표 변경…
      </button>
    </div>
  )
}
