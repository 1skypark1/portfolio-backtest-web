// What this run did not do or changed, in words. A portfolio is never dropped from the comparison silently.

import { useStore } from '../state/store'
import { StatusIcon } from './controls'
import { useRun } from './RunContext'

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
          <button type="button" className="btn btn--quiet" onClick={() => dispatch({ type: 'undoImport' })}>
            이전 설정으로 되돌리기
          </button>
        ) : null}
        <button type="button" className="btn btn--quiet" onClick={() => dispatch({ type: 'setNotice', notice: null })}>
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

export function RunStatus({ showNotice = true }: { showNotice?: boolean }) {
  const { view } = useRun()
  const { state } = useStore()
  const notice = showNotice ? state.notice : null
  if (!notice && view.failures.length === 0 && view.warnings.length === 0) return null
  return (
    <div className="run-status" data-testid="run-status" aria-live="polite">
      {notice ? <NoticeRow /> : null}
      {view.failures.map((failure) => (
        <div key={failure.portfolioId} className="run-status__row run-status__row--critical" data-testid="run-failure" data-reason={failure.reason}>
          <StatusIcon kind="critical" />
          <p>
            <strong>{failure.name}</strong>: {failure.message}
          </p>
        </div>
      ))}
      {view.warnings.map((warning) => (
        <div key={`${warning.code}|${warning.message}`} className="run-status__row run-status__row--warning" data-testid="run-warning" data-code={warning.code}>
          <StatusIcon kind="warning" />
          <p>{warning.message}</p>
        </div>
      ))}
    </div>
  )
}
