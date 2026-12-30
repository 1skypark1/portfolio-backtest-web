// Where the life plan is kept: save to the gateway, delete there, and export to or import from a file. What to offer is
// decided by the save state (planSync.ts); the two "are you sure" steps are the only state of this component.
// The export is the very bytes a save sends, so that a plan the gateway takes can also be imported again.

import { useRef, useState, type ChangeEvent } from 'react'
import { StatusIcon } from '../../components/controls'
import { downloadBlob } from '../../lib/export'
import { exportFilename, isTooLarge, MAX_PLAN_BYTES, parseDocumentText, type ReadOutcome } from './planDocument'
import { canSave, deletable, isUnsure, localText, mayReappear, replaceNeedsAsking, type SyncEvent, type SyncState } from './planSync'
import { noteText, saveStatus, showsUnsavedLine, TOO_LARGE_TEXT, UNSAVED_TEXT, unreadText } from './saveText'

interface Props {
  state: SyncState
  send(event: SyncEvent): void
  onLogin(): void
  /** Without its own heading and the file buttons: the phone's sheet (#162) has a title, and plan files are for iPad and Mac. */
  bare?: boolean
}

type Imported = Extract<ReadOutcome, { kind: 'form' }>

export function SaveBar({ state, send, onLogin, bare = false }: Props) {
  // the version the delete question was asked about; it is withdrawn when that version is not the one any more
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null)
  const [imported, setImported] = useState<Imported | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const importSeq = useRef(0)
  const current = saveStatus(state)
  const note = noteText(state.note)
  const unread = unreadText(state.unread)
  const { link, op, other } = state
  const version = deletable(state)
  const confirming = version !== null && confirmDelete === version
  // reading a file takes a moment; what is typed meanwhile counts
  const latest = useRef(state)
  latest.current = state
  const choosing = link === 'ready' && op === null && other !== null

  const text = localText(state)
  const exportFile = () => downloadBlob(new Blob([text], { type: 'application/json' }), exportFilename(new Date()))

  const replace = (outcome: Imported) => {
    setImported(null)
    setImportError(null)
    send({ type: 'replace', form: outcome.form, paths: outcome.paths })
  }

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    const seq = ++importSeq.current
    setImported(null)
    setImportError(null)
    let outcome: ReadOutcome
    if (file.size > MAX_PLAN_BYTES) outcome = { kind: 'refused', reason: 'too-large', paths: [] }
    else {
      let text: string
      try {
        text = await file.text()
      } catch {
        if (seq !== importSeq.current) return
        setImportError('파일을 읽지 못했습니다. 지금 입력은 그대로입니다.')
        return
      }
      if (seq !== importSeq.current) return
      outcome = parseDocumentText(text)
    }
    if (outcome.kind === 'refused') send({ type: 'importRefused', reason: outcome.reason, paths: outcome.paths })
    // what is on screen and not known to be kept elsewhere is replaced only after a yes
    else if (replaceNeedsAsking(latest.current)) setImported(outcome)
    else replace(outcome)
  }

  // The phone's sheet has its own buttons and washes a state to be acted on (docs/design/phone.md).
  // `danger` and `wash` are the two delete buttons, red on the wide screen as every delete button there is (#189).
  const button = (kind: 'primary' | 'danger' | 'wash' | 'plain', quiet = false) =>
    bare ? `pbtn${kind === 'plain' ? '' : ` pbtn--${kind}`}` : `btn${quiet ? ' btn--quiet' : ''}${kind === 'danger' || kind === 'wash' ? ' btn--destroy' : ''}`
  const rechecks = link === 'offline' || link === 'broken' || (link === 'ready' && op === null && (mayReappear(state) || isUnsure(state)))
  // Where the words ask for a check first, the check is the strong button; where they say to save again, 저장 is. While
  // there is a plan to take or to write over, that choice is what there is to do, and neither of them is.
  const taking = choosing && other.text !== null
  const checkFirst = rechecks && current.key !== 'unsure' && !taking
  const wash = !bare ? '' : current.tone === 'critical' ? ' pcard pcard--stop' : current.tone === 'warning' ? ' pcard pcard--warn' : ' pcard'

  return (
    <section className={bare ? 'forecast-save' : 'plate panel forecast-save'} aria-label="저장" data-testid="forecast-save" data-state={current.key}>
      {bare ? null : <h2 className="panel__title">저장</h2>}
      <p className={`forecast-save__status${wash}`} role="status" data-testid="forecast-save-status">
        {current.tone === 'warning' || current.tone === 'critical' ? <StatusIcon kind={current.tone} /> : null} {current.text}
      </p>
      {showsUnsavedLine(state) ? (
        <p className="note" data-testid="forecast-save-unsaved">
          {UNSAVED_TEXT}
        </p>
      ) : null}
      {note ? (
        <p className="note" data-testid="forecast-save-note" role={state.note?.kind === 'importRefused' ? 'alert' : undefined}>
          {note}
        </p>
      ) : null}
      {importError ? (
        <p className="note" data-testid="forecast-import-error" role="alert">
          {importError}
        </p>
      ) : null}
      {unread ? (
        <p className="note" data-testid="forecast-save-unread">
          {unread}
        </p>
      ) : null}
      {isTooLarge(text) ? (
        <p className="note" data-testid="forecast-save-too-large">
          {TOO_LARGE_TEXT}
        </p>
      ) : null}

      {choosing ? (
        <div className="forecast-actions" data-testid="forecast-save-choice">
          {other.text !== null ? (
            <button type="button" className={button('primary')} data-testid="fc-take" onClick={() => send({ type: 'take' })}>
              불러오기
            </button>
          ) : (
            <button type="button" className={button('plain')} data-testid="fc-keep" onClick={() => send({ type: 'keep' })}>
              저장하지 않기
            </button>
          )}
          <button type="button" className={button('plain')} data-testid="fc-overwrite" onClick={() => send({ type: 'overwrite' })}>
            {other.text !== null ? '덮어쓰기' : '다시 저장'}
          </button>
        </div>
      ) : null}

      <div className="forecast-actions">
        {link === 'anon' || link === 'expired' ? (
          <button type="button" className={button('primary')} data-testid="fc-login" onClick={onLogin}>
            로그인
          </button>
        ) : null}
        {rechecks ? (
          <button type="button" className={button(checkFirst ? 'primary' : 'plain')} data-testid="fc-recheck" onClick={() => send({ type: 'check' })}>
            다시 확인
          </button>
        ) : null}
        <button type="button" className={button(checkFirst || taking ? 'plain' : 'primary')} data-testid="fc-save" disabled={!canSave(state)} onClick={() => send({ type: 'save' })}>
          저장
        </button>
        {version !== null && !confirming ? (
          <button type="button" className={button('wash', true)} data-testid="fc-delete" onClick={() => setConfirmDelete(version)}>
            저장본 지우기
          </button>
        ) : null}
        {bare ? null : (
          <>
            <button type="button" className="btn btn--quiet" data-testid="fc-export" onClick={exportFile}>
              파일로 내보내기
            </button>
            <label className="btn btn--quiet forecast-save__file">
              파일에서 가져오기
              <input type="file" accept="application/json,.json" className="visually-hidden" data-testid="fc-import" onChange={(e) => void importFile(e)} />
            </label>
          </>
        )}
      </div>

      {confirming ? (
        <div className="forecast-save__confirm" data-testid="forecast-delete-confirm">
          <p className="note">Mac에 저장한 인생 계획을 지웁니다. 되돌릴 수 없습니다. 이 화면의 입력은 남습니다.</p>
          <div className="forecast-actions">
            <button
              type="button"
              className={button('danger')}
              data-testid="fc-delete-yes"
              onClick={() => {
                setConfirmDelete(null)
                send({ type: 'delete' })
              }}
            >
              지우기
            </button>
            <button type="button" className={button('plain', true)} data-testid="fc-delete-no" onClick={() => setConfirmDelete(null)}>
              취소
            </button>
          </div>
        </div>
      ) : null}

      {imported ? (
        <div className="forecast-save__confirm" data-testid="forecast-import-confirm">
          <p className="note">저장됐다고 확인되지 않은 입력이 있습니다. 파일 내용으로 바꿉니다.</p>
          <div className="forecast-actions">
            <button type="button" className="btn" data-testid="fc-import-yes" onClick={() => replace(imported)}>
              바꾸기
            </button>
            <button type="button" className="btn btn--quiet" data-testid="fc-import-no" onClick={() => setImported(null)}>
              취소
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
