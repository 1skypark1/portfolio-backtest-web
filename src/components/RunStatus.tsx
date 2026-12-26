// What this run did not do or changed, in words. A portfolio is never dropped from the comparison silently: its card says why it was
// left out and the reliability line names it (#60), so this row does not say it a third time.

import { useStore } from '../state/store'
import { StatusIcon } from './controls'
import { useRun } from './RunContext'

/** What happens next after a failed run. Without an earlier result there is no "previous result" on screen to point at. */
export function runErrorHint(hasPreviousResult: boolean): string {
  return hasPreviousResult ? '화면의 숫자는 이전 결과입니다. 설정을 바꾸면 다시 계산합니다.' : '아직 보여 줄 결과가 없습니다. 설정을 바꾸면 다시 계산합니다.'
}

/**
 * A notice's button takes the notice with it: the focus goes to the next thing on the screen (or the one before), so that
 * it is not lost to the page, where Escape no longer reaches an open panel. An undo can also take away a card that stands
 * only until there is a result (`data-passing`): what is in one is passed over then.
 */
function moveFocusOn(from: HTMLElement, undoing = false): void {
  const notice = from.closest('[data-testid="notice"]')
  if (!notice) return
  const others = [...document.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select, summary')].filter(
    (el) => !notice.contains(el) && !(undoing && el.closest('[data-passing]')) && el.getClientRects().length > 0,
  )
  const after = others.find((el) => notice.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
  ;(after ?? others[others.length - 1])?.focus({ preventScroll: true })
}

function NoticeRow() {
  const { state, dispatch } = useStore()
  const { notice } = state
  if (!notice) return null
  return (
    <div className={notice.kind === 'error' ? 'run-status__row run-status__row--critical' : 'run-status__row'} data-testid="notice">
      <StatusIcon kind={notice.kind === 'error' ? 'critical' : 'good'} />
      <p>{notice.message}</p>
      <div className="run-status__actions">
        {notice.canUndo ? (
          <button type="button" className="btn btn--quiet" onClick={(event) => {
              moveFocusOn(event.currentTarget, true)
              dispatch({ type: 'undoImport' })
            }}
          >
            이전 설정으로 되돌리기
          </button>
        ) : null}
        <button type="button" className="btn btn--quiet" onClick={(event) => {
            moveFocusOn(event.currentTarget)
            dispatch({ type: 'setNotice', notice: null })
          }}
        >
          닫기
        </button>
      </div>
    </div>
  )
}

/** The last action's outcome, for the panels, where the action was taken (a saved preset, an import). */
export function NoticeBar() {
  const { state } = useStore()
  if (!state.notice) return null
  return (
    <div className="run-status run-status--sticky" aria-live="polite">
      <NoticeRow />
    </div>
  )
}

export function RunStatus({ showNotice = true, showError = true }: { showNotice?: boolean; showError?: boolean }) {
  const { view } = useRun()
  const { state } = useStore()
  const notice = showNotice ? state.notice : null
  const error = showError && view.error
  if (!notice && !error && view.warnings.length === 0) return null
  return (
    <div className="run-status" data-testid="run-status" aria-live="polite">
      {notice ? <NoticeRow /> : null}
      {error ? (
        <div className="run-status__row run-status__row--critical" data-testid="run-error">
          <StatusIcon kind="critical" />
          {/* What failed and why is the reliability line's "계산하지 못했습니다. <error>", on the lab screen in every layout; said here
              too it would be the same sentence twice (#53). This row says what the screen shows now and what happens next. */}
          <p>{runErrorHint(view.runs > 0)}</p>
        </div>
      ) : null}
      {view.warnings.map((warning) => (
        <div key={`${warning.code}|${warning.message}`} className="run-status__row run-status__row--warning" data-testid="run-warning" data-code={warning.code}>
          <StatusIcon kind="warning" />
          <p>{warning.message}</p>
        </div>
      ))}
    </div>
  )
}
