import { useEffect, useRef, useState } from 'react'
import { focusLost } from '../../components/focus'
import { HelpTip } from '../../components/HelpTip'
import { useSession } from './session'
import { errorText } from './ui'
import { PushError, enablePush, readPushState, type PushState } from './push'

const FAILURE_TEXT = {
  blocked: '알림이 차단되어 있습니다. 기기의 설정에서 이 앱의 알림을 허용한 뒤 다시 누르세요.',
  'no-key': 'Mac에 알림 키가 없습니다. 서비스를 설치한 Mac에서 키를 확인하세요.',
  unsupported: '이 기기에서는 알림을 쓸 수 없습니다. 홈 화면에 추가한 앱에서 여세요.',
  failed: '알림을 켜지 못했습니다. 다시 시도하세요.',
} as const

export function PushToggle() {
  const { gateway } = useSession()
  const [state, setState] = useState<PushState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const row = useRef<HTMLDivElement>(null)
  // Turning the notification on takes the button away: the focus stays on the row instead of falling to the page.
  const [pressed, setPressed] = useState(false)
  useEffect(() => {
    if (!pressed || busy) return
    setPressed(false)
    if (focusLost()) row.current?.focus()
  }, [pressed, busy])

  useEffect(() => {
    let current = true
    void readPushState().then((s) => {
      if (current) setState(s)
    })
    return () => {
      current = false
    }
  }, [])

  const turnOn = async (): Promise<void> => {
    setBusy(true)
    setPressed(true)
    setError('')
    let ok = false
    try {
      await enablePush(gateway)
      ok = true
    } catch (e) {
      setError(e instanceof PushError ? FAILURE_TEXT[e.reason] : errorText(e))
      if (e instanceof PushError && e.reason === 'blocked') setState('blocked')
      else if (e instanceof PushError && e.reason === 'unsupported') setState('unsupported')
      else setState('off')
    }
    if (ok) setState(await readPushState())
    setBusy(false)
  }

  const label = state === 'on' ? '켜짐' : state === 'blocked' ? '차단됨' : state === 'unsupported' ? '쓸 수 없음' : '꺼짐'

  return (
    <div className="acct-row" data-testid="push" data-state={state ?? 'reading'} ref={row} tabIndex={-1}>
      <div className="acct-row__text">
        <p className="acct-label">
          알림
          {state === 'on' ? <> <HelpTip title="알림 끄기" paragraphs={['끄려면 기기 설정에서 이 앱의 알림을 끄세요.']} /></> : null}
        </p>
        <p className="acct-value" data-testid="push-state">
          {state === null ? '확인하는 중' : label}
        </p>
      </div>
      {state === 'off' || state === 'blocked' ? (
        <button type="button" className="btn acct-btn" onClick={() => void turnOn()} disabled={busy} data-testid="push-toggle">
          알림 켜기
        </button>
      ) : null}
      {error ? (
        <p className="acct-notice acct-row__full" role="alert" data-testid="push-error">
          {error}
        </p>
      ) : null}
    </div>
  )
}
