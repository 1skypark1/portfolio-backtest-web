// The gateway session: what the account screens see of the gateway. It owns the status read that opens a session, the
// answers' order (a late one is dropped), what a 401 means, and the Korean sentence for a gateway error. A screen is
// handed `gateway`, asks for what it needs, and never decides on its own what a 401 is.
//
// Not React: `session.tsx` hands this to the screens through context, and the tests drive it with the memory adapter.

import { GatewayError, httpGateway, type Gateway, type Status } from './gateway'
import { markAsked, nextOrdinal, statusRead } from './reads'
import { sessionOver } from './sessionEnd'

/** How long an answer may take before the screen offers a way on: a fetch has no time limit and may never answer. */
export const SLOW_MS = 8_000

export type Phase =
  | { kind: 'checking' }
  /** `expired` is true when a session that was open ended; false when there was none to begin with (or the owner signed out). */
  | { kind: 'anon'; expired: boolean }
  /** `unread` is set when a later read that keeps the session failed: `status` is then the last one that was read. */
  | { kind: 'authed'; status: Status; unread?: GatewayError }
  | { kind: 'error'; error: GatewayError }

export interface GatewaySession {
  /** The adapter, guarded: a 401 from a call that needs a session ends the session (the login screen takes over). */
  readonly gateway: Gateway
  /**
   * Reads the status. Only the newest read is reported. With `keep`, a failure that is not a 401 leaves an open session on
   * the last status, marked unread, instead of replacing the screens with the error.
   */
  load(options?: { keep?: boolean }): Promise<void>
  /** Marks the check as running again (after a login, or a retry), then reads. */
  restart(): Promise<void>
  /** A read or action came back 401: the session is over. */
  expire(): void
  signOut(): Promise<void>
  /** The screen went away: nothing more is reported. */
  dispose(): void
}

/** Calls whose 401 is about the passkey or the enrolment, never about an open session. */
const OPEN_CALLS = new Set<keyof Gateway>(['authOptions', 'authVerify', 'enrollOptions', 'enrollVerify', 'logout'])
const CALLS = Object.keys(httpGateway) as (keyof Gateway)[]

/**
 * A client-side word, not a §8.14 code: one rejected passkey signature of a target change. The gateway answers that with a
 * plain 401 SESSION_REQUIRED, which this module reads as the signature and not as the end of the session.
 */
export const SIGNATURE_REJECTED = 'SIGNATURE_REJECTED'

/** True only when the gateway itself says the session is gone; a failed or answered read leaves the question open. */
async function sessionEnded(adapter: Gateway): Promise<boolean> {
  try {
    await adapter.getStatus()
    return false
  } catch (error) {
    return error instanceof GatewayError && error.status === 401
  }
}

export function createGatewaySession(adapter: Gateway, onPhase: (phase: Phase) => void): GatewaySession {
  // `epoch` names one session: it moves when the session ends, begins, or the screen goes. A 401 only counts for the
  // session that sent the request. `readSeq` orders the status reads.
  let epoch = 0
  let readSeq = 0
  let statusController: AbortController | null = null
  let kind: Phase['kind'] = 'checking'
  /** The status of the last read that answered, while the session is open. */
  let lastStatus: Status | null = null
  let disposed = false

  const emit = (phase: Phase): void => {
    kind = phase.kind
    if (!disposed) onPhase(phase)
  }

  const expire = (): void => {
    epoch += 1
    readSeq += 1
    sessionOver()
    emit({ kind: 'anon', expired: true })
  }

  const gateway = {} as Record<string, unknown>
  for (const name of CALLS) {
    gateway[name] = async (...args: unknown[]): Promise<unknown> => {
      const mine = epoch
      try {
        return await (adapter[name] as (...a: unknown[]) => Promise<unknown>)(...args)
      } catch (error) {
        if (!(error instanceof GatewayError) || error.status !== 401) throw error
        if (OPEN_CALLS.has(name)) {
          // The fresh signature a target change needs. The gateway answers a rejected signature and a session that has
          // ended with the same plain 401, so the status is read once more to tell them apart: still open, it was the
          // one signature (the session stays); gone, the session is over and the login screen takes over.
          if (name === 'authVerify' && args[1] === 'target') {
            if (await sessionEnded(adapter)) {
              if (mine === epoch && !disposed) expire()
              throw error
            }
            throw new GatewayError(401, SIGNATURE_REJECTED)
          }
          throw error
        }
        if (mine === epoch && !disposed) expire()
        throw error
      }
    }
  }

  const load = async (options?: { keep?: boolean }): Promise<void> => {
    const mine = (readSeq += 1)
    const sent = nextOrdinal()
    statusController?.abort()
    const controller = new AbortController()
    statusController = controller
    try {
      const status = await adapter.getStatus(controller.signal)
      if (mine !== readSeq) return
      if (kind !== 'authed') epoch += 1
      lastStatus = markAsked(status, sent)
      emit({ kind: 'authed', status })
      statusRead(sent, status)
    } catch (error) {
      if (mine !== readSeq || controller.signal.aborted) return
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (error instanceof GatewayError && error.status === 401) {
        // Seen while signed in, the session ended since the last read: the owner is told. With none open, it is a plain login.
        const wasOpen = kind === 'authed'
        if (wasOpen) epoch += 1
        // Said with no session open here too: what another screen read while one was open is over with it.
        sessionOver()
        emit({ kind: 'anon', expired: wasOpen })
      }
      else {
        // Dated too: an answer asked for before this read failed is not current (#189).
        const failure = markAsked(error instanceof GatewayError ? error : new GatewayError(0, 'unexpected'), sent)
        if (options?.keep && kind === 'authed' && lastStatus) emit({ kind: 'authed', status: lastStatus, unread: failure })
        else emit({ kind: 'error', error: failure })
      }
      statusRead(sent, null)
    }
  }

  return {
    gateway: gateway as unknown as Gateway,
    load,
    async restart() {
      readSeq += 1
      emit({ kind: 'checking' })
      await load()
    },
    expire,
    async signOut() {
      try {
        await adapter.logout()
      } catch (error) {
        // 401 means there was nothing to end; any other failure leaves the session where it was.
        if (!(error instanceof GatewayError && error.status === 401)) throw error
      }
      epoch += 1
      readSeq += 1
      sessionOver()
      emit({ kind: 'anon', expired: false })
    },
    dispose() {
      disposed = true
      epoch += 1
      readSeq += 1
      statusController?.abort()
      statusController = null
    },
  }
}

/**
 * How a late answer is dropped, in two ways that are one rule for two kinds of reader.
 *
 * - The session (`createGatewaySession`) reads one thing, the status, and keeps its own counters (`readSeq`, `epoch`):
 *   it must also tell which *session* a 401 belongs to, and an AbortSignal cannot say that.
 * - A screen's resources (`useResource`, the log feed) read many calls with a signal handed to the request. They use this:
 *   each read takes a signal from `begin()`, which aborts the one before it (the request itself is cancelled, not only
 *   ignored). A reader checks `signal.aborted` after it awaits and, when set, does nothing with the answer. `abort()` is
 *   the screen going away.
 */
export function createLatest(): { begin(): AbortSignal; abort(): void } {
  let controller: AbortController | null = null
  return {
    begin() {
      controller?.abort()
      controller = new AbortController()
      return controller.signal
    },
    abort() {
      controller?.abort()
      controller = null
    },
  }
}

const NOT_REACHED_TEXT = 'Mac에 연결하지 못했습니다. Tailscale 연결과 Mac이 켜져 있는지 확인하세요.'

/** What a failed read or action means to the owner, in one line. */
export function errorText(error: unknown): string {
  if (!(error instanceof GatewayError)) return '예기치 않은 오류가 났습니다.'
  // The answer of a proxy with nothing behind it is the Mac not reached, as the phone's home titles it.
  if (error.status === 502) return NOT_REACHED_TEXT
  switch (error.code) {
    case 'network':
      return NOT_REACHED_TEXT
    case 'bad_response':
      return 'Mac의 답을 읽지 못했습니다. 이 주소가 Mac의 서비스를 가리키는지 확인하세요.'
    case 'RATE_LIMITED':
      return '요청이 많아 잠시 막혔습니다. 잠시 뒤에 다시 시도하세요.'
    case 'ORIGIN_MISMATCH':
      return '요청이 허용된 주소에서 오지 않았습니다. 홈 화면 앱의 주소를 확인하세요.'
    case SIGNATURE_REJECTED:
      return '패스키 서명이 받아들여지지 않았습니다. 로그인은 그대로입니다. 다시 시도하세요.'
    case 'SESSION_REQUIRED':
      return SESSION_ENDED_TEXT
    default:
      return `Mac이 오류를 돌려주었습니다(${error.code}).`
  }
}

/** Shown on the login screen when an open session ended. */
export const SESSION_ENDED_TEXT = '로그인이 끝났습니다. 다시 로그인하세요.'
