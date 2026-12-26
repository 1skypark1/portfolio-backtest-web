// The reads behind 계좌에서 가져오기 (§10.21): the account and the status, once, when the owner asks. Nothing is written
// anywhere, and what was read is held only while its preview is open.

import { useEffect, useState, useSyncExternalStore } from 'react'
import { GatewayError, httpGateway, type Account, type Gateway, type Status } from '../../api/gateway'
import { createLatest } from '../../api/gatewaySession'
import { forgetWarnings, noteRead, warningsMark } from '../../phone/warnings'

export type ImportState =
  | { kind: 'closed' }
  | { kind: 'reading' }
  | { kind: 'preview'; account: Account; status: Status }
  | { kind: 'login' }
  | { kind: 'failed'; error: GatewayError }

/** The two calls an import makes; both only read. */
export type ImportGateway = Pick<Gateway, 'getAccount' | 'getStatus'>

export function createImportReader(gateway: ImportGateway) {
  let state: ImportState = { kind: 'closed' }
  const listeners = new Set<() => void>()
  const latest = createLatest()
  const set = (next: ImportState) => {
    state = next
    listeners.forEach((listener) => listener())
  }
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    open() {
      const signal = latest.begin()
      set({ kind: 'reading' })
      // What is read here of a halt is as good as any screen's: the warnings hear it, in the order it was asked.
      const mark = warningsMark()
      Promise.all([gateway.getStatus(signal), gateway.getAccount(signal)]).then(
        ([status, account]) => {
          if (signal.aborted) return
          noteRead(mark, { halted: status.halted, stale: account.stale })
          set({ kind: 'preview', account, status })
        },
        (error: unknown) => {
          if (signal.aborted) return
          const failure = error instanceof GatewayError ? error : new GatewayError(0, 'unexpected')
          if (failure.status === 401) forgetWarnings()
          set(failure.status === 401 ? { kind: 'login' } : { kind: 'failed', error: failure })
        },
      )
    },
    close() {
      latest.abort()
      if (state.kind !== 'closed') set({ kind: 'closed' })
    },
  }
}

export function useAccountImport(gateway: ImportGateway = httpGateway) {
  const [reader] = useState(() => createImportReader(gateway))
  const state = useSyncExternalStore(reader.subscribe, reader.getState, reader.getState)
  useEffect(() => () => reader.close(), [reader])
  return { state, open: reader.open, close: reader.close }
}
