// Every sentence about halting, said the same wherever the halt was pressed or read (#197).

export const RESUME_ON_MAC = '재개는 Mac에서만 할 수 있습니다.'
/** The name of the state. */
export const HALTED_TITLE = '주문 정지됨'
/** A halt that was read, where there is no status to show. */
export const KNOWN_HALT_TEXT = `${HALTED_TITLE} · 마지막으로 읽은 값`

export const NO_NEW_PLAN_TEXT = '새 계획을 내지 않습니다.'
export const HALT_QUESTION = `주문을 정지할까요? ${NO_NEW_PLAN_TEXT}`
export const ORDERS_STAY_TEXT = '이미 낸 주문은 토스에 그대로 남습니다.'
export const HALT_SENDING_TEXT = '정지를 보내는 중입니다. 아직 답이 없습니다.'

/** Taken, and no status read since says it: the two halves stand apart where the first is a title. */
export const HALT_TAKEN_TITLE = '정지 요청은 받아들여졌습니다.'
export const haltTakenDetail = (unread: boolean): string => (unread ? '상태를 다시 읽지 못했습니다.' : '상태를 읽는 중입니다.')
export const haltTakenText = (unread: boolean): string => `${HALT_TAKEN_TITLE} ${haltTakenDetail(unread)}`
export const HALT_TAKEN_UNTIL_LOGIN = `${HALT_TAKEN_TITLE} 로그인하기 전에는 상태를 알 수 없습니다.`
/** From 768 the market, the backtest and the forecast have no session: nothing is on its way there. */
export const HALT_TAKEN_OPEN_HOME = `${HALT_TAKEN_TITLE} 홈을 열면 상태를 읽습니다.`
/** The status was not read, so nothing says whether orders are halted; the halt can still be sent. */
export const HALT_UNKNOWN_UNREAD = '상태를 읽기 전에는 주문 정지 여부를 알 수 없습니다. 정지 요청은 지금도 보낼 수 있습니다.'
/** Without a session nothing is known of a halt: that it is not halted is never said. */
export const HALT_KNOWN_AFTER_LOGIN = '주문이 정지됐는지는 로그인해야 알 수 있습니다.'

export const HALT_REFUSED = '정지하지 못했습니다. 로그인이 끝났습니다. 다시 로그인한 뒤 정지하세요.'
/** The refusal once another login is open: it was an earlier one's, and this one can send it. */
export const HALT_REFUSED_EARLIER = '앞선 로그인에서 보낸 정지는 되지 않았습니다.'
export const haltFailedText = (why: string): string => `주문 정지 요청이 실패했습니다. ${why} 정지 상태를 확인하세요.`

export const haltedNoteText = (planShown: boolean): string => `주문 정지 중입니다. ${planShown ? '화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다. ' : ''}${RESUME_ON_MAC}`

/** Over screens that keep an earlier status after a read of it failed. */
export const STATUS_UNREAD_TEXT = '상태를 다시 읽지 못했습니다. 정지 상태와 장부는 마지막으로 읽은 값입니다. 다시 읽기 전에는 주문을 내지 마세요.'
