// 내 메뉴 on a phone (#159, #188): the log, the target, the extra-funds calculator, the notification, the settings, the
// ledger, halting orders and signing out. It opens from the button at the top right of every tab (#182). It is one sheet
// whose content changes: a screen opened from the list takes its place, with back, the title and close at the top.

import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { sameChange, type Gateway, type GatewayError, type ShownChange, type Status, type TargetView } from '../api/gateway'
import { Bracketed } from '../components/Bracketed'
import { focusIfLost } from '../components/focus'
import { HelpTip } from '../components/HelpTip'
import { Sheet } from '../components/Sheet'
import { SettingsBody } from '../components/shell/SettingsDialog'
import { cancelChange, changeMoved } from '../features/account/accountActions'
import { HALT_KNOWN_AFTER_LOGIN, HALT_QUESTION, HALT_SENDING_TEXT, HALT_UNKNOWN_UNREAD, HALTED_TITLE, ORDERS_STAY_TEXT, RESUME_ON_MAC, haltTakenText } from '../features/account/haltMessage'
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
import { beginAsk, recordCancelled, recordOutcome, requestHalt, settleAsks, signOutMark } from './flight'
import { useFlight } from './useFlight'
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
  /**
   * Why there is no status though there may be a session: a failed read to retry (`error`), or the first one on its way.
   * A halt can be sent through `gateway` all the same.
   */
  unavailable?: { error: GatewayError | null; reading: boolean; onRetry(): void; gateway: Gateway }
  onOpenLog(): void
  /** Given when there is no session: the menu then says so and leads to the login. */
  onLogin?(): void
}

export function PhoneMenu({ state, onState, value, unavailable, onOpenLog, onLogin }: Props) {
  const { sub } = state
  const open = state.menu || sub !== null
  const settings = useContext(SettingsData)
  const flight = useFlight()
  // The window that proposes a target is a screen of its own, one step under the target screen.
  const [changing, setChanging] = useState(false)
  // What was asked for while a form had unsaved input: done if the reader throws the input away.
  const [ask, setAsk] = useState<(() => void) | null>(null)
  const dirty = useRef(false)
  // A request that cannot be taken back holds the sheet until it answers or is slow. A halt never does: it can always be
  // sent again, and what became of it is said wherever the owner goes (RequestLines).
  const locked = flight.asks.some((ask) => !ask.slow)
  // The list's height when a screen took its place: the screen is as tall, so that no button of its own lands where the
  // list's lower rows were pressed.
  const [height, setHeight] = useState(0)
  const screen = useRef<HTMLDivElement>(null)
  // What was pressed when the question came up: the focus goes back there.
  const asked = useRef<HTMLElement | null>(null)

  if (!open && (changing || ask || height)) {
    setChanging(false)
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
      // The row that opened the screen; the title where there is none any more (an accepted halt has taken its place).
      const row = `${SHEET} [data-testid="phone-menu-${sub}"] button`
      requestAnimationFrame(() => (document.querySelector<HTMLElement>(row) ? focusOn(`[data-testid="phone-menu-${sub}"] button`) : focusTitle()))
    })

  const close = (): void =>
    leave(() => {
      onState(MENU_CLOSED)
      // A screen opened without the list was opened from the home. A sheet that took the place of another (the status
      // came back, or went) has nothing to return the focus to by itself.
      focusIfLost(state.menu ? MENU_BUTTON : '[data-testid="home-status"]')
    })

  // Halted somewhere else while the question was open: there is nothing to ask any more. The row that opened it is gone
  // with it, so the focus goes to what took its place. A status that was not read again cannot say that: the question stays.
  const halted = value ? value.status.halted && value.unread === null : false
  const toHalted = useRef(false)
  useEffect(() => {
    if (!halted || sub !== 'halt') return
    toHalted.current = true
    onState((now) => (now.sub === 'halt' ? { ...now, sub: null } : now))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [halted, sub])
  // Only once the list is drawn: a frame asked for with the change can come before it, and the card is not there yet.
  useEffect(() => {
    if (sub === 'halt') return
    if (sub === null && toHalted.current) focusOn('[data-testid="menu-halted"]')
    toHalted.current = false
  }, [sub])

  const kept = useFocusHeld(screen)

  const title = changing ? CHANGE_TITLE : sub ? TITLES[sub] : '내 메뉴'
  const onBack = sub !== null && state.menu ? back : changing ? back : undefined
  // The screens of a session go by their old names, so that what reads them finds them.
  const testId = sub === 'settings' ? 'menu-settings-screen' : sub === 'target' ? (changing ? 'target-dialog' : 'target-sheet') : sub ? `${sub}-sheet` : 'menu-list'

  let body: ReactNode
  if (sub === 'settings') body = <SettingsBody data={settings} />
  else if (!value && unavailable && sub === 'halt') body = <HaltQuestion gateway={unavailable.gateway} reading={unavailable.reading} onRead={unavailable.onRetry} />
  else if (!value)
    body = (
      <>
        {unavailable ? (
          <>
            <Unavailable {...unavailable} />
            {flight.halt ? (
              <HaltAccepted unread={flight.halt.unread} reading={unavailable.reading} onRead={unavailable.onRetry} />
            ) : (
              <CardList label="주문">
                <CardRow title="주문 정지" onOpen={() => enter('halt')} testId="phone-menu-halt" />
              </CardList>
            )}
          </>
        ) : onLogin ? (
          <div className="pcard phmenu__state" data-testid="menu-anon">
            {/* What was known of the account is forgotten with the session: it is not said to be running. */}
            <p>
              로그인이 필요합니다. {HALT_KNOWN_AFTER_LOGIN}
            </p>
            <button
              type="button"
              className="pbtn pbtn--primary"
              data-testid="menu-login"
              onClick={() => {
                onState(MENU_CLOSED)
                onLogin()
                // Where the login is already drawn, its button; on the other tabs the screen is not there yet, and the focus
                // goes to the tab it is on, as from the forecast's own login button.
                requestAnimationFrame(() => (document.querySelector<HTMLElement>('[data-testid="login-button"]') ?? document.querySelector<HTMLElement>('[data-testid="tab-home"]'))?.focus())
              }}
            >
              로그인
            </button>
          </div>
        ) : null}
        <CardList label="설정">
          <CardRow title="설정" onOpen={() => enter('settings')} testId="phone-menu-settings" />
        </CardList>
      </>
    )
  else
    body = (
      <SessionContext.Provider value={value}>
        {sub === null ? (
          <MenuList onEnter={enter} onOpenLog={onOpenLog} />
        ) : sub === 'ledger' ? (
          <LedgerFacts status={value.status} ok={ledgerOk(value.status)} unread={value.unread !== null} />
        ) : sub === 'halt' ? (
          <HaltQuestion gateway={value.gateway} reading={value.reading} onRead={() => void value.refresh()} />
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
        <div className="pcard pcard--warn phmenu__state" role="alert" data-testid="menu-unread">
          <div className="pstate pstate--warn">
            <span className="pstate__icon" aria-hidden="true">
              !
            </span>
            <p>
              <Bracketed>{errorText(error)}</Bracketed> {HALT_UNKNOWN_UNREAD}
            </p>
          </div>
          {/* Kept focusable while it reads, so that the focus does not drop out of the sheet. */}
          <button type="button" className="pbtn pbtn--primary" aria-disabled={reading} onClick={() => (reading ? undefined : onRetry())} data-testid="menu-retry">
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
}

interface Reread {
  reading: boolean
  /** Reads the status again. */
  onRead(): void
}

/** What a halt took and no status read has confirmed yet: said where the question and its row were. */
function HaltAccepted({ unread, reading, onRead }: Reread & { unread: boolean }) {
  return (
    <div className="phmenu__card phmenu__accepted" data-says="halt" data-testid="menu-halt-accepted">
      <p role="status">{haltTakenText(unread)}</p>
      {unread ? (
        <button type="button" className="pbtn" aria-disabled={reading} onClick={() => (reading ? undefined : onRead())} data-testid="accepted-retry">
          {reading ? '다시 읽는 중' : '다시 시도'}
        </button>
      ) : (
        <SlowRetry onRetry={onRead} />
      )}
    </div>
  )
}

function MenuList({ onEnter, onOpenLog }: ListProps) {
  const session = useSession()
  const { status } = session
  const flight = useFlight()
  const outs = flight.asks.filter((ask) => ask.what === 'logout')
  // While log out runs nothing else opens: its end takes the screens away. A slow one holds nothing back any more.
  const waiting = outs.some((ask) => !ask.slow)
  const go = (then: () => void) => (): void => (waiting ? undefined : then())

  const signOut = async (): Promise<void> => {
    const done = beginAsk('logout')
    const failed = signOutMark()
    try {
      await session.signOut()
    } catch (e) {
      failed(errorText(e))
    }
    done()
  }

  return (
    <>
      <CardList label="계좌">
        <CardRow title="기록" onOpen={go(onOpenLog)} testId="phone-menu-log" />
        <CardRow title="목표 비중" onOpen={go(() => onEnter('target'))} testId="phone-menu-target" />
        <CardRow title="추가 자금 계산" onOpen={go(() => onEnter('contribution'))} testId="phone-menu-contribution" />
      </CardList>
      <div className="phmenu__group">
        <PushToggle />
        <CardList label="설정과 장부">
          <CardRow title="설정" onOpen={go(() => onEnter('settings'))} testId="phone-menu-settings" />
          <CardRow
            title="장부"
            detail={session.unread !== null ? '마지막으로 읽은 값' : undefined}
            value={<span data-testid="menu-ledger">{ledgerOk(status) ? '정상' : '확인 필요'}</span>}
            onOpen={go(() => onEnter('ledger'))}
            testId="phone-menu-ledger"
          />
        </CardList>
      </div>
      {status.halted ? (
        <div className="phmenu__card phmenu__halted" data-testid="menu-halted" tabIndex={-1}>
          <p className="phmenu__halted-title">{HALTED_TITLE}</p>
          {session.unread !== null ? <p>마지막으로 읽은 값</p> : null}
          <p>
            정지한 쪽: {haltedByText(status.haltedBy)} · <span className="acct-when">{kst(status.haltedAt)}</span> <span className="acct-when">(한국 시간)</span>
          </p>
          <ul className="phmenu__reasons">
            {status.haltCodes.map((code) => (
              // A code without words of its own is shown as it is, so that it can be reported.
              <li key={code}>{codeLabel(code) === code ? <code>{code}</code> : codeLabel(code)}</li>
            ))}
          </ul>
          <p>{RESUME_ON_MAC}</p>
        </div>
      ) : flight.halt ? (
        <HaltAccepted unread={flight.halt.unread} reading={session.reading} onRead={() => void session.refresh()} />
      ) : null}
      <CardList label="주문과 로그인">
        {/* Gone only where it is known that there is nothing to halt; a value that was not read again does not say so, and
            sending it once more is safe (docs/CONTRACT.md §8.10 H2). */}
        {flight.halt || (status.halted && session.unread === null) ? null : <CardRow title="주문 정지" onOpen={go(() => onEnter('halt'))} testId="phone-menu-halt" />}
        <CardRow title="로그아웃" detail={outs.length > 0 ? '로그아웃하는 중' : undefined} chevron={false} onOpen={go(() => void signOut())} testId="phone-menu-logout" />
      </CardList>
    </>
  )
}

/** It needs no status: only the gateway to send through. */
function HaltQuestion({ gateway, reading, onRead }: Reread & { gateway: Gateway }) {
  const { sending, halt } = useFlight()
  // Taken and not read back: the question is not asked again.
  if (halt) return <HaltAccepted unread={halt.unread} reading={reading} onRead={onRead} />
  const waiting = sending !== null && !sending.slow

  return (
    <>
      <div className="phmenu__card phmenu__ask">
        {/* The question and, while a halt is on its way, what is known of it, in one room that is as tall as the taller of
            the two: the button under the card stays where it was pressed. */}
        <div className="phmenu__swap">
          <p aria-hidden={sending !== null}>{HALT_QUESTION}</p>
          <p aria-hidden="true">{HALT_SENDING_TEXT}</p>
          <p role="status" data-testid="halt-state" data-says={sending ? 'halt-sending' : undefined}>
            {sending ? HALT_SENDING_TEXT : ''}
          </p>
        </div>
        <p>
          {ORDERS_STAY_TEXT} {RESUME_ON_MAC}
        </p>
      </div>
      {/* Kept focusable while it waits, so that the focus stays where the press was. */}
      <button type="button" className="pbtn pbtn--danger" aria-disabled={waiting} onClick={() => (waiting ? undefined : void requestHalt(gateway))} data-testid="halt-confirm" data-resends="">
        {sending && !waiting ? '다시 보내기' : '지금 정지'}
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
          <dd><span className="acct-when">{kst(status.ledger.lastReconcileAt)}</span></dd>
        </div>
        <div>
          <dt>마지막 관측</dt>
          <dd><span className="acct-when">{kst(status.lastSnapshotAt)}</span></dd>
        </div>
        <div>
          <dt>시세 경과</dt>
          <dd>{status.quoteAgeSec === null ? '없음' : `${status.quoteAgeSec}초`}</dd>
        </div>
        <div>
          <dt>다음 점검</dt>
          <dd><span className="acct-when">{status.halted ? HALTED_TITLE : kst(status.nextCheckAt)}</span></dd>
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
                    <span className="acct-when">{bound(a.lowerBp)}–</span>
                    <wbr />
                    <span className="acct-when">{bound(a.upperBp)}</span>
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
  onDirty(dirty: boolean): void
}

/** The target in force, a waiting change with its cancel, and the way to propose a new one. */
function TargetScreen({ changing, onChange, fromMenu, onDirty }: TargetProps) {
  const session = useSession()
  const { status, gateway } = session
  // Read again whenever the ledger has moved, so the screen never shows a past change.
  const target = useResource((signal, gw) => gw.getTarget(signal), [status.ledger.headSeq, status.targetPending?.effectiveAt])
  // The confirmation belongs to the waiting change it was opened for (the same case as #151).
  const [confirmFor, setConfirmFor] = useState<TargetView | null>(null)
  const [problem, setProblem] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const flight = useFlight()
  // A cancel on its way: nothing promises to keep the change meanwhile. A slow one can also be sent again.
  const cancels = flight.asks.filter((ask) => ask.what === 'cancel')
  const sending = cancels.length > 0
  const waiting = cancels.some((ask) => !ask.slow)
  // A change the gateway took the cancel of is not waiting, whatever an older answer still says.
  const [cancelled, setCancelled] = useState<ShownChange | null>(null)
  const taken = [cancelled, flight.cancel?.change].filter((change) => change != null)
  const data = target.state.status === 'ready' ? target.state.data : null
  const read = data?.pending ?? null
  const pending: TargetView | null = read && !taken.some((change) => sameChange(read, change)) ? read : null
  // The status on the screen is from before an accepted cancel until a read sent after it is in: it says nothing here.
  const fromStatus = flight.cancel ? undefined : status.targetPending?.effectiveAt
  // The target just read says what waits; the status says it only until there is such an answer.
  const effectiveAt = data && !target.reading ? pending?.effectiveAt : (pending?.effectiveAt ?? fromStatus)
  const confirm = pending !== null && confirmFor !== null && sameChange(pending, confirmFor)
  const focusOn = (testId: string): void => void requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus())

  // A screen opened on a status read long ago reads it again.
  const readAgain = useEffectEvent(() => void session.refresh())
  useEffect(() => {
    readAgain()
  }, [])

  // What is waiting is not what the confirmation was opened for: the confirmation closes and says so.
  useEffect(() => {
    if (waiting || !data || confirmFor === null || (data.pending && sameChange(data.pending, confirmFor))) return
    setConfirmFor(null)
    setProblem(changeMoved(data.pending !== null))
    focusIfLost(data.pending ? '[data-testid="target-cancel"]' : '[data-testid="target-open"]')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const cancel = async (shown: TargetView): Promise<void> => {
    const answered = beginAsk('cancel')
    setProblem('')
    const out = await cancelChange(gateway, shown)
    // Sent again while the first had not answered: once one is taken, what the other says is nothing.
    if (!answered()) return
    // A screen that was left cannot say how it ended: the lines do.
    const left = !box.current || box.current.getClientRects().length === 0
    if (out.ok) {
      settleAsks('cancel')
      recordCancelled(shown)
      if (left) recordOutcome({ what: 'cancel', ok: true, text: '목표 변경을 취소했습니다.' })
      setCancelled(shown)
      setConfirmFor(null)
      focusOn('target-open')
      // A read that fails keeps the screen: what was taken is said over it.
      await session.refresh()
      target.reload()
    } else {
      if (left) recordOutcome({ what: 'cancel', ok: false, text: `목표 변경을 취소하지 못했습니다. ${out.message}` })
      setProblem(out.message)
      if (out.moved) {
        setConfirmFor(null)
        focusOn(out.moved.waiting ? 'target-cancel' : 'target-open')
        await session.refresh()
        target.reload()
      }
    }
  }

  if (changing)
    return (
      <div className="phmenu__change">
        <TargetProposal
          onAsk={() => beginAsk('proposal')}
          onDirty={onDirty}
          phone
          onProposed={() => {
            void session.refresh()
            target.reload()
          }}
          help={<HelpTip title="목표 변경" paragraphs={[proposalHelp(fromMenu ? '내 메뉴 › 목표 비중' : '홈 › 목표 비중')]} />}
        />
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
            목표 변경이 대기 중입니다. <span className="acct-when">{kstLong(effectiveAt)}</span> <span className="acct-when">(한국 시간)</span>부터 적용됩니다.
          </p>
          {pending ? <TargetTable view={pending} /> : null}
          {pending === null ? null : (
            <>
              {/* Keeping stands where the press that asked was, so a second press there cancels nothing; the confirm comes
                  under it. While the cancel is on its way neither takes a press. */}
              <button
                type="button"
                className="pbtn"
                key={confirm ? 'keep' : 'cancel'}
                data-testid={confirm ? 'target-keep' : 'target-cancel'}
                aria-disabled={confirm ? sending : waiting}
                onClick={() => {
                  if (confirm ? sending : waiting) return
                  setConfirmFor(confirm ? null : pending)
                  focusOn(confirm ? 'target-cancel' : 'target-keep')
                }}
              >
                {confirm ? '그대로 두기' : '변경 취소…'}
              </button>
              {confirm ? (
                <button type="button" className="pbtn pbtn--danger" aria-disabled={waiting} onClick={() => (waiting ? undefined : void cancel(pending))} data-testid="target-cancel-confirm">
                  대기 중인 변경 취소
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      {problem ? (
        <p className="acct-notice" role="alert" data-testid="action-error">
          <Bracketed>{problem}</Bracketed>
        </p>
      ) : null}
      {/* It gives its room to the confirm, so that nothing above moves when that is asked for. */}
      {confirm ? null : (
        <button type="button" className="pbtn" onClick={onChange} data-testid="target-open">
          목표 변경…
        </button>
      )}
    </div>
  )
}
