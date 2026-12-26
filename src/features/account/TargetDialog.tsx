// Changing the target (docs/CONTRACT.md §8.4 T2, T3). The session alone is not enough: a fresh passkey signature
// (UV=1) for this purpose comes first, then the change itself within two minutes. The gateway applies the waiting time.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { TargetState } from '../../api/gateway'
import { Bracketed } from '../../components/Bracketed'
import { HelpTip } from '../../components/HelpTip'
import { recordOutcome } from '../../phone/flight'
import { proposeTarget } from './accountActions'
import { createLatest } from '../../api/gatewaySession'
import { useSession } from './session'
import { kstLong } from './money'
import { buildTarget, emptyForm, formFromTarget, sumBp, type FormAsset, type FormRule, type TargetForm } from './targetForm'
import { ErrorBox, SlowRetry } from './ui'
import { showSheet, useSheetDialog } from '../../components/useSheetDialog'
import { passkeysSupported, signWithPasskey } from './webauthn'

const PERIODS: readonly { id: FormRule['period']; label: string }[] = [
  { id: 'monthly', label: '매월' },
  { id: 'quarterly', label: '분기' },
  { id: 'semiannual', label: '반기' },
  { id: 'annual', label: '매년' },
]

const KINDS: readonly { id: FormRule['kind']; label: string }[] = [
  { id: 'none', label: '리밸런싱 없음(추가 자금만)' },
  { id: 'calendar', label: '달력: 기간 마지막 거래일' },
  { id: 'interval', label: '간격: 몇 개월마다' },
  { id: 'band', label: '밴드: 매 거래일 판정' },
  { id: 'composite', label: '복합: 월 첫 거래일 판정 + 1·7월 전체 복원' },
]

interface Props {
  open: boolean
  onClose(): void
  /** The change was accepted: the screen reads the status and the target again. */
  onProposed(): void
}

/** The window from 768: the proposal in a dialog of its own. A phone proposes inside 내 메뉴. */
export function TargetDialog({ open, onClose, onProposed }: Props) {
  const { node, props } = useSheetDialog(open, onClose)
  // Counts the openings, so each one starts anew. Counted while drawing: the form is built before the dialog is shown, and
  // the focus that showing it gives is not lost to a second build.
  const [opening, setOpening] = useState({ open: false, count: 0 })
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) })

  useEffect(() => {
    const dialog = node.current
    if (!dialog) return
    if (open && !dialog.open) showSheet(dialog)
    if (!open && dialog.open) dialog.close()
  }, [open, node])

  return (
    <dialog {...props} className="settings acct-dialog sheet-dialog" aria-labelledby="target-title" data-testid="target-dialog">
      <TargetProposal key={opening.count} open={open} onProposed={onProposed} onClose={onClose}>
        <span className="sheet-grab" data-sheet-handle="" aria-hidden="true" />
        <div className="title-tip" data-sheet-handle="">
          <h2 className="settings__title" id="target-title">
            목표 변경
          </h2>
          <HelpTip title="목표 변경" paragraphs={[proposalHelp('홈')]} />
        </div>
      </TargetProposal>
    </dialog>
  )
}

export const proposalHelp = (cancelPlace: string): string => `제안한 뒤 대기 시간이 지나야 적용됩니다(첫 목표는 바로 적용). 대기 중에는 ${cancelPlace}에서 취소할 수 있습니다. 제안할 때마다 패스키 확인이 한 번 더 필요합니다.`

interface ProposalProps {
  /** False while its window is closed: nothing is read. */
  open?: boolean
  onProposed(): void
  /** Draws a 닫기 button beside the submit, for a frame that has none of its own. */
  onClose?(): void
  /** The change was sent, after its passkey step; the returned function says that it answered, on screen or not. */
  onAsk?(): () => unknown
  /** The form differs from what it was filled with and nothing was proposed yet. */
  onDirty?(dirty: boolean): void
  /** The phone's form: the limits say what they are on their closed line, and the notices are the kit's cards. */
  phone?: boolean
  /** Goes at the end of the first words, which it explains. */
  help?: ReactNode
  children?: ReactNode
}

/**
 * The window reads the target again each time it opens and starts from what it read, so a screen left open for days
 * never fills it from a target that has since been replaced. What it read stays fixed while the window is open.
 */
export function TargetProposal({ open = true, onProposed, onClose, onAsk, onDirty, phone, help, children }: ProposalProps) {
  const { gateway } = useSession()
  const latest = useRef(createLatest())
  const drawn = useRef<HTMLFormElement>(null)
  const [form, setForm] = useState<TargetForm>(emptyForm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<string | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [read, setRead] = useState<TargetState | null>(null)
  const [readFailed, setReadFailed] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!open) return
    const signal = latest.current.begin()
    setRead(null)
    setReadFailed(null)
    gateway
      .getTarget(signal)
      .then((state) => {
        setRead(state)
        setForm(formFromTarget(state.current))
      })
      .catch((e: unknown) => {
        if (!signal.aborted) setReadFailed(e)
      })
    return () => latest.current.abort()
    // `gateway` is made once per signed-in session and does not change while the dialog exists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, attempt])

  const current = read?.current ?? null
  const pending = read?.pending ?? null
  // Without a target in force there is no rule to start from, so the owner chooses one and confirms the values.
  const needsAck = read !== null && current === null
  const built = buildTarget(form)
  const dirty = read !== null && done === null && (acknowledged || JSON.stringify(form) !== JSON.stringify(formFromTarget(read.current)))
  useEffect(() => {
    onDirty?.(dirty)
  }, [dirty, onDirty])
  const total = sumBp(form)
  // Any change to the form takes the confirmation back: it was given for the values as they were.
  const change = (update: (f: TargetForm) => TargetForm): void => {
    setForm(update)
    setAcknowledged(false)
  }
  const setAsset = (index: number, patch: Partial<FormAsset>): void => change((f) => ({ ...f, assets: f.assets.map((a, i) => (i === index ? { ...a, ...patch } : a)) }))
  const setRule = (patch: Partial<FormRule>): void => change((f) => ({ ...f, rule: { ...f.rule, ...patch } }))

  const submit = async (): Promise<void> => {
    if (!built.ok) return
    setBusy(true)
    setError('')
    const outcome = await proposeTarget(gateway, built.target, signWithPasskey, onAsk)
    // A form that was left (gone, or in a closed window) cannot say how it ended: the lines do.
    const left = !drawn.current || drawn.current.getClientRects().length === 0
    if (outcome.ok) {
      if (left) recordOutcome({ what: 'proposal', ok: true, text: '제안했습니다.', when: outcome.value.effectiveAt })
      setDone(outcome.value.effectiveAt)
      onProposed()
    } else {
      if (left) recordOutcome({ what: 'proposal', ok: false, text: `목표를 제안하지 못했습니다. ${outcome.message}` })
      setError(outcome.message)
    }
    setBusy(false)
  }

  return (
    <form
      ref={drawn}
      className="settings__in acct-dialog__in"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {children}
        {read === null && readFailed === null ? (
          <>
            <p className="acct-muted" role="status" data-testid="target-reading">
              지금 목표를 읽는 중입니다.
            </p>
            {open ? <SlowRetry onRetry={() => setAttempt((n) => n + 1)} /> : null}
          </>
        ) : null}
        {readFailed !== null ? <ErrorBox error={readFailed} onRetry={() => setAttempt((n) => n + 1)} /> : null}
        {read !== null && current ? (
          <p className="acct-muted" data-testid="target-from-current">
            지금 적용 중인 목표로 채웠습니다. 바꾸고 싶은 값만 고치세요. 상하한을 비우면 밴드 폭을 씁니다. {help}
          </p>
        ) : read !== null ? (
          <Warning phone={phone} testId="target-warning">
            아직 목표가 없습니다. 규칙을 직접 고르고, 비중과 상하한을 확인해야 보낼 수 있습니다. 예를 들어 “리밸런싱 없음”을 고르면 계획이 나오지 않습니다. {help}
          </Warning>
        ) : null}
        {pending && done === null ? (
          <Warning phone={phone} testId="target-replaces">
            이미 대기 중인 변경이 있습니다({kstLong(pending.effectiveAt)} 적용 예정). 새로 제안하면 그것을 대체합니다.
          </Warning>
        ) : null}

        <div className="acct-target-rows">
          {form.assets.map((asset, index) => (
            <div className="acct-target-row" key={index}>
              <label className="field">
                <span className="field__label">종목</span>
                <span className="field__box acct-input">
                  <input
                    className="field__input acct-input__el acct-input__el--left"
                    value={asset.symbol}
                    onChange={(e) => setAsset(index, { symbol: e.target.value })}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    maxLength={12}
                    data-testid="target-symbol"
                  />
                </span>
              </label>
              <label className="field">
                <span className="field__label">비중</span>
                <span className="field__box acct-input">
                  <input
                    className="field__input acct-input__el"
                    value={asset.weight}
                    onChange={(e) => setAsset(index, { weight: e.target.value })}
                    inputMode="decimal"
                    autoComplete="off"
                    data-testid="target-weight"
                  />
                  <span className="field__suffix">%</span>
                </span>
              </label>
              <button type="button" className="btn btn--quiet acct-btn acct-btn--icon" aria-label={`${asset.symbol || '이 종목'} 빼기`} onClick={() => change((f) => ({ ...f, assets: f.assets.filter((_, i) => i !== index) }))}>
                ×
              </button>
              <details className="acct-target-limits">
                <summary>{phone ? limitsLine(asset) : '상하한'}</summary>
                <div className="field-pair">
                  <label className="field">
                    <span className="field__label">하한</span>
                    <span className="field__box acct-input">
                      <input className="field__input acct-input__el" value={asset.lower} onChange={(e) => setAsset(index, { lower: e.target.value })} inputMode="decimal" data-testid="target-lower" />
                      <span className="field__suffix">%</span>
                    </span>
                  </label>
                  <label className="field">
                    <span className="field__label">상한</span>
                    <span className="field__box acct-input">
                      <input className="field__input acct-input__el" value={asset.upper} onChange={(e) => setAsset(index, { upper: e.target.value })} inputMode="decimal" data-testid="target-upper" />
                      <span className="field__suffix">%</span>
                    </span>
                  </label>
                </div>
              </details>
            </div>
          ))}
        </div>
        <div className="acct-actions">
          <button type="button" className="btn acct-btn" disabled={read === null} onClick={() => change((f) => ({ ...f, assets: [...f.assets, { symbol: '', weight: '', lower: '', upper: '' }] }))} data-testid="target-add">
            종목 더하기
          </button>
          <p className="acct-sum" data-ok={total === 10000} data-testid="target-sum">
            합계 {(total / 100).toFixed(2)}%{total === 10000 ? '' : ' · 100%가 되어야 합니다'}
          </p>
        </div>

        <label className="field">
          <span className="field__label">리밸런싱 규칙</span>
          <select className="select acct-select" value={form.rule.kind} onChange={(e) => setRule({ kind: e.target.value as FormRule['kind'] })} data-testid="target-rule">
            <option value="">선택하세요</option>
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {form.rule.kind === 'calendar' ? (
          <label className="field">
            <span className="field__label">주기</span>
            <select className="select acct-select" value={form.rule.period} onChange={(e) => setRule({ period: e.target.value as FormRule['period'] })}>
              {PERIODS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {form.rule.kind === 'interval' ? (
          <div className="field-pair">
            <label className="field">
              <span className="field__label">몇 개월마다</span>
              <span className="field__box acct-input">
                <input className="field__input acct-input__el" value={form.rule.months} onChange={(e) => setRule({ months: e.target.value })} inputMode="numeric" />
              </span>
            </label>
            <label className="field">
              <span className="field__label">시작 월(YYYY-MM)</span>
              <span className="field__box acct-input">
                <input className="field__input acct-input__el" value={form.rule.startMonth} onChange={(e) => setRule({ startMonth: e.target.value })} placeholder="2026-01" />
              </span>
            </label>
          </div>
        ) : null}
        {form.rule.kind === 'band' || form.rule.kind === 'composite' ? (
          <div className="field-pair">
            <label className="field">
              <span className="field__label">밴드 폭</span>
              <span className="field__box acct-input">
                <input className="field__input acct-input__el" value={form.rule.bandPct} onChange={(e) => setRule({ bandPct: e.target.value })} inputMode="decimal" data-testid="target-band" />
                <span className="field__suffix">%p</span>
              </span>
            </label>
            <label className="field">
              <span className="field__label">이탈했을 때</span>
              <select className="select acct-select" value={form.rule.policy} onChange={(e) => setRule({ policy: e.target.value as FormRule['policy'] })}>
                <option value="full">전체를 목표로</option>
                <option value="partial">이탈 종목만 목표로</option>
              </select>
            </label>
          </div>
        ) : null}
        {needsAck ? (
          <label className="acct-check">
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} data-testid="target-ack" />
            <span>규칙, 상하한, 비중이 보내려는 값 그대로인지 확인했습니다.</span>
          </label>
        ) : null}

        {!built.ok && form.assets.length > 0 && total === 10000 ? (
          <ul className="acct-problems" data-testid="target-problems">
            {built.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        ) : null}
        {!passkeysSupported() ? <p className="acct-notice">이 브라우저에서는 패스키를 쓸 수 없어 목표를 바꿀 수 없습니다.</p> : null}
        {error ? (
          <p className="acct-notice" role="alert" data-testid="target-error">
            <Bracketed>{error}</Bracketed>
          </p>
        ) : null}
        {done ? (
          <p className="acct-ok" role="status" data-testid="target-done">
            제안했습니다. {kstLong(done)} <span className="acct-when">(한국 시간)</span>부터 적용됩니다.
          </p>
        ) : null}
        <div className="acct-actions acct-actions--end">
          {onClose ? (
            <button type="button" className="btn acct-btn" onClick={onClose}>
              닫기
            </button>
          ) : null}
          <button type="submit" className="btn btn--strong acct-btn" disabled={busy || read === null || !built.ok || (needsAck && !acknowledged) || !passkeysSupported() || done !== null} data-testid="target-submit">
            {busy ? '확인하는 중…' : '패스키로 확인하고 제안'}
          </button>
        </div>
    </form>
  )
}

/** A notice of the form: the phone's is the kit's card with its mark, from 768 the boxed line. */
function Warning({ phone, testId, children }: { phone: boolean | undefined; testId: string; children: ReactNode }) {
  if (!phone)
    return (
      <p className="acct-notice" data-testid={testId}>
        {children}
      </p>
    )
  return (
    <div className="pcard pcard--warn pstate pstate--warn" data-testid={testId}>
      <span className="pstate__icon" aria-hidden="true">
        !
      </span>
      <p>{children}</p>
    </div>
  )
}

/** What the limits are, on the line that opens them: a side left empty follows the band width. */
function limitsLine(asset: FormAsset): string {
  if (!asset.lower && !asset.upper) return '허용 범위: 밴드 폭'
  const side = (value: string): string => (value ? `${value}%` : '밴드 폭')
  return `허용 범위: ${side(asset.lower)} – ${side(asset.upper)}`
}

