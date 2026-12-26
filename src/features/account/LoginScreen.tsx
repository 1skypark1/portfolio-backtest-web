// Sign in with the passkey, or register this device with a one-time code issued on the Mac (docs/CONTRACT.md §8.12 W3).
// The code is typed exactly as the Mac prints it; the gateway counts wrong tries and burns the code after five. A registered
// passkey works only after the owner approves it on the Mac, comparing the fingerprint shown here with the one there (SEC2).

import { useState } from 'react'
import { GatewayError, authOptions, authVerify, enrollOptions, enrollVerify } from '../../api/gateway'
import { errorText } from './ui'
import { createPasskey, credentialFingerprint, isCancelled, passkeysSupported, signWithPasskey } from './webauthn'

function loginMessage(error: unknown): string {
  if (isCancelled(error)) return '패스키 확인을 취소했거나 시간이 지났습니다.'
  if (error instanceof GatewayError) {
    switch (error.code) {
      case 'CREDENTIAL_REVOKED':
        return '등록된 패스키가 없거나 폐기되었습니다. Mac에서 등록 코드를 받아 이 기기를 등록하세요.'
      case 'RATE_LIMITED':
        return '로그인 시도가 너무 많았습니다. 잠시 뒤에 다시 시도하세요.'
      case 'UV_REQUIRED':
        return '기기의 얼굴·지문·암호로 본인 확인을 해야 합니다.'
      case 'SESSION_REQUIRED':
        return '패스키를 확인하지 못했습니다. 다시 시도하세요.'
    }
  }
  return errorText(error)
}

function enrollMessage(error: unknown): string {
  if (isCancelled(error)) return '패스키 등록을 취소했거나 시간이 지났습니다.'
  if (error instanceof DOMException && error.name === 'InvalidStateError') return '이 기기에는 이미 패스키가 등록되어 있습니다. 로그인하세요.'
  if (error instanceof GatewayError && error.code === 'ENROLL_CODE_INVALID') {
    return '코드가 맞지 않거나 만료되었습니다(10분, 틀리면 5번까지). Mac에서 새 코드를 받으세요.'
  }
  return errorText(error)
}

/** `open` says what of the app works without signing in: a phone has other tabs than a wide screen. */
export function LoginScreen({ onSignedIn, notice = '', open = '백테스트는 로그인 없이 쓸 수 있습니다.' }: { onSignedIn(): void; notice?: string; open?: string }) {
  const [busy, setBusy] = useState<'login' | 'enroll' | null>(null)
  const [error, setError] = useState('')
  const [enrolled, setEnrolled] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const supported = passkeysSupported()

  const login = async (): Promise<void> => {
    setBusy('login')
    setError('')
    try {
      const options = await authOptions()
      await authVerify(await signWithPasskey(options), 'login')
      onSignedIn()
    } catch (e) {
      setError(loginMessage(e))
      setBusy(null)
    }
  }

  const enroll = async (): Promise<void> => {
    const typed = code.trim()
    if (typed === '') return
    setBusy('enroll')
    setError('')
    try {
      const options = await enrollOptions(typed)
      const credential = await createPasskey(options)
      await enrollVerify(typed, credential)
      setEnrolled(await credentialFingerprint(String(credential.rawId)))
      setCode('')
    } catch (e) {
      setError(enrollMessage(e))
    }
    setBusy(null)
  }

  return (
    <section className="acct-login" aria-labelledby="login-title" data-testid="login">
      <h1 className="acct-h1" id="login-title">
        로그인
      </h1>
      {notice ? (
        <p className="acct-notice" role="status" data-testid="login-expired">
          {notice}
        </p>
      ) : null}
      <div className="acct-login__card">
        <p className="acct-muted">실계좌 화면은 패스키로 로그인한 뒤에 열립니다. {open}</p>
        {!supported ? (
          <p className="acct-notice" role="alert" data-testid="no-passkeys">
            이 브라우저에서는 패스키를 쓸 수 없습니다. 홈 화면에 추가한 앱이나 최신 Safari·Chrome에서 여세요.
          </p>
        ) : null}
        <button type="button" className="btn btn--strong acct-btn acct-btn--block" onClick={() => void login()} disabled={busy !== null || !supported} data-testid="login-button">
          {busy === 'login' ? '확인하는 중…' : '패스키로 로그인'}
        </button>
      </div>

      <form
        className="acct-card acct-enroll"
        onSubmit={(event) => {
          event.preventDefault()
          void enroll()
        }}
      >
        <h2 className="acct-card__title">이 기기 등록</h2>
        <p className="acct-muted">처음이거나 기기를 바꿨다면, Mac에서 받은 1회 코드(10분 유효)를 넣어 패스키를 등록합니다.</p>
        <label className="field">
          <span className="field__label">등록 코드</span>
          <span className="field__box acct-input pfield">
            <input
              className="field__input acct-input__el"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              maxLength={64}
              data-testid="enroll-code"
            />
          </span>
        </label>
        <button type="submit" className="btn acct-btn" disabled={busy !== null || !supported || code.trim() === ''} data-testid="enroll-button">
          {busy === 'enroll' ? '등록하는 중…' : '패스키 등록'}
        </button>
        {enrolled ? (
          <p className="acct-ok" role="status" data-testid="enroll-done">
            등록을 요청했습니다. Mac에서 승인하세요. Mac 터미널의 지문이 <strong data-testid="enroll-fingerprint">{enrolled}</strong>와 같을 때만 yes를 입력합니다. 승인한 뒤 “패스키로 로그인”을 누르세요.
          </p>
        ) : null}
      </form>

      {error ? (
        <p className="acct-notice" role="alert" data-testid="login-error">
          {error}
        </p>
      ) : null}
    </section>
  )
}
