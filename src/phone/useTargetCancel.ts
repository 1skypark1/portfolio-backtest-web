// The question about cancelling the waiting target change, the same at every width: which change it was opened for, what
// becomes of it as answers arrive, and what is said. The order of the requests is in flight.ts; a screen has only its
// buttons, its layout and the place its focus goes.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { sameChange, type ShownChange, type TargetState, type TargetView } from '../api/gateway'
import { changeMoved } from '../features/account/accountActions'
import { useSession } from '../features/account/session'
import { useResource } from '../features/account/useResource'
import { cancelOnItsWay, requestCancel, waitingChange, wasCancelled, type CancelOnItsWay, type Waiting } from './flight'
import { useFlight } from './useFlight'

/**
 * Why the question closed: the change was cancelled, the target that was read says that it does not wait, or the gateway
 * refused the cancel because it does not.
 */
export type Closed = 'cancelled' | 'moved' | 'refused'

interface Options {
  /** The screen is the target's own (`waitingChange`). */
  own?: boolean
  /** Whether the screen can still say how a cancel ended, asked when the answer comes. */
  onScreen(): boolean
  /** What the screen says about the last cancel; empty when there is nothing to say. */
  say(problem: string): void
  /** The question closed; `next` is the button that is there now. The state is set, and not drawn yet. */
  closed(why: Closed, next: 'target-cancel' | 'target-open'): void
}

export interface TargetCancel {
  target: ReturnType<typeof useResource<TargetState>>
  /** The target that was read, or null. */
  read: TargetState | null
  waits: Waiting | null
  cancelling: CancelOnItsWay | null
  /** A cancel was only just sent: until it answers or is slow, none is asked for or sent. */
  cancelWaits: boolean
  /** The change whose cancel is being asked about: a cancel names that one. */
  cancelFor: TargetView | null
  /** Opens the question about a change, or closes it with null. */
  setCancelFor(change: TargetView | null): void
  /** Cancels the change that was shown. */
  cancel(shown: TargetView): Promise<void>
}

const waitsIn = (target: TargetState, change: ShownChange): boolean => target.pending !== null && sameChange(target.pending, change)

export function useTargetCancel({ own = false, onScreen, say, closed }: Options): TargetCancel {
  const { status, gateway } = useSession()
  const flight = useFlight()
  // Read again whenever the ledger has moved (a change proposed, cancelled or made effective), so that no screen shows a
  // past change, and after a cancel also when the status cannot be read.
  const target = useResource((signal, gw) => gw.getTarget(signal), [status.ledger.headSeq, status.targetPending?.effectiveAt, flight.changeAnswered])
  const read = target.state.status === 'ready' ? target.state.data : null
  // Kept when a later read fails: what it said of a change that no longer waits still holds.
  const lastRead = useRef(read)
  if (read) lastRead.current = read
  const [cancelFor, setCancelFor] = useState<TargetView | null>(null)
  const waits = waitingChange(flight, status, read, own ? { reading: target.reading } : undefined)
  // Nothing promises to keep a change while its cancel is on its way. A slow one can be sent again.
  const cancelling = cancelOnItsWay(flight, waits?.view ?? null)
  const cancelWaits = cancelling !== null && !cancelling.slow
  const gone = cancelFor !== null && wasCancelled(flight, cancelFor)

  /** `change` does not wait, though nothing here cancelled it: its question closes, and that is said. */
  const moved = (why: Closed, change: ShownChange, waiting: boolean): void => {
    // The question may be about the change that took its place by now.
    setCancelFor((asked) => (asked && sameChange(asked, change) ? null : asked))
    say(changeMoved(waiting))
    closed(why, waiting ? 'target-cancel' : 'target-open')
  }

  useEffect(() => {
    if (cancelWaits || !read || cancelFor === null || gone || waitsIn(read, cancelFor)) return
    moved('moved', cancelFor, read.pending !== null)
    // Also when the wait ends: a change that was replaced under a cancel on its way is then said.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, cancelWaits])

  // It was cancelled, by this press or an earlier one that answered late: there is nothing to ask any more. Before the
  // paint, so that the focus goes to the button and not to where a control that went away leaves it.
  useLayoutEffect(() => {
    if (!gone) return
    setCancelFor(null)
    say('')
    closed('cancelled', 'target-open')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone])

  const cancel = async (shown: TargetView): Promise<void> => {
    say('')
    const out = await requestCancel(gateway, shown, onScreen)
    if (!out || out.ok) return
    if (out.moved) return moved('refused', shown, out.moved.waiting)
    // A request that was lost does not take away that the change was read to wait no longer, whichever is noticed first.
    const last = lastRead.current
    if (last && !waitsIn(last, shown)) moved('moved', shown, last.pending !== null)
    else say(out.message)
  }

  return { target, read, waits, cancelling, cancelWaits, cancelFor, setCancelFor, cancel }
}
