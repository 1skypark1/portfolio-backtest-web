import type { Status } from '../../api/gateway'

// Words for the codes and enumerations the gateway sends. A code this table does not know is shown as the code itself,
// so a new one is never hidden.

const CODES: Record<string, string> = {
  OWNER_HALT: '폰이나 Mac에서 정지함',
  IP_NOT_ALLOWED: '허용되지 않은 IP(읽기도 멈춤)',
  AUTH_INVALID: '토큰이 거부됨(읽기도 멈춤)',
  CLOCK_SKEW: '시계가 어긋남',
  LEDGER_CHAIN_BROKEN: '장부 체인이 깨짐',
  LEDGER_ANCHOR_MISMATCH: '장부 앵커가 맞지 않음',
  LEDGER_WRITE_FAILED: '장부 쓰기 실패',
  RECONCILE_MISMATCH: '대사가 맞지 않음',
  UNKNOWN_ORDER: '구별할 수 없는 주문',
  POSITION_UNEXPLAINED: '보유 변화를 설명할 수 없음',
  PLAN_INVARIANT: '계획 검사를 통과하지 못함',
  UNCLASSIFIED_RESPONSE: '분류표에 없는 응답',
  MARKET_CLOSED: '장이 닫혀 있음',
  PAST_CUTOFF: '컷오프가 지남',
  STALE_QUOTE: '시세가 오래됨',
  SNAPSHOT_INCONSISTENT: '관측이 서로 맞지 않음',
  OPEN_ORDERS_PRESENT: '미체결 주문이 있음',
  RECONCILE_STALE: '대사가 오래됨',
  TARGET_PENDING: '목표 변경 대기 중',
  CAP_EXCEEDED: '상한 초과(표시만)',
  RATE_LIMITED: '요청 제한으로 미룸',
  BROKER_UNAVAILABLE: '증권사 응답 없음으로 미룸',
  OK: '이상 없음',
  EXTERNAL: '외부 주문',
  MATCHED: '수동 주문과 묶임',
  RESUME: '재개',
  HALT: '정지',
  PROPOSED: '검토 대기',
  EXECUTING: '실행 중',
  SKIPPED: '건너뜀',
  DONE: '완료',
  EXPIRED: '만료',
  SUPERSEDED: '새 계획으로 대체',
  PLAN_READY: '검토할 계획 알림',
  ATTENTION: '확인 알림',
  band: '밴드 이탈',
  calendar: '정기 리밸런싱',
  contribution: '추가 자금',
}

export const codeLabel = (code: string): string => CODES[code] ?? code

const KINDS: Record<string, string> = {
  GENESIS: '장부 시작',
  CONFIG_SET: '설정',
  TARGET_PROPOSED: '목표 변경 제안',
  TARGET_EFFECTIVE: '목표 적용',
  TARGET_CANCELED: '목표 변경 취소',
  SNAPSHOT: '관측',
  RECONCILE: '대사',
  CHECK: '점검',
  PLAN_PROPOSED: '계획',
  PLAN_STATE: '계획 상태',
  ORDER_OBSERVED: '주문 관측',
  FILL_OBSERVED: '체결',
  MANUAL_MATCHED: '수동 주문 묶임',
  EXTERNAL_ORDER: '외부 주문',
  HALT: '정지',
  RESUME: '재개',
  POSITION_ACK: '보유 확인',
  ORDER_ACK: '주문 확인',
  PASSKEY_ENROLLED: '패스키 등록',
  PASSKEY_REVOKED: '패스키 폐기',
  SESSIONS_REVOKED: '세션 폐기',
  NOTIFY_SENT: '알림 보냄',
  ERROR: '오류',
}

export const kindLabel = (kind: string): string => KINDS[kind] ?? kind

/** The kinds the log can be filtered by: the M6 kinds of docs/CONTRACT.md §8.11 L10. */
export const LOG_KINDS: readonly string[] = [
  'CHECK',
  'PLAN_PROPOSED',
  'PLAN_STATE',
  'RECONCILE',
  'SNAPSHOT',
  'FILL_OBSERVED',
  'ORDER_OBSERVED',
  'MANUAL_MATCHED',
  'EXTERNAL_ORDER',
  'HALT',
  'RESUME',
  'TARGET_PROPOSED',
  'TARGET_EFFECTIVE',
  'TARGET_CANCELED',
  'NOTIFY_SENT',
  'ERROR',
]

export const BAND_LABEL: Record<string, string> = {
  inside: '범위 안',
  above: '위로 이탈',
  below: '아래로 이탈',
  untracked: '목표 밖 보유',
}

export const bandLabel = (band: string): string => BAND_LABEL[band] ?? band

export const VARIANT_LABEL: Record<string, string> = {
  full: '전체 복원',
  sellsOnly: '매도만',
  buysOnly: '매수만(추가 자금)',
}

export const MATCH_LABEL: Record<string, string> = {
  none: '아직 안 냄',
  matched: '토스 앱 주문과 묶임',
  different: '토스 앱 주문과 수량이 다름',
}

export const sideLabel = (side: string): string => (side === 'BUY' ? '매수' : side === 'SELL' ? '매도' : side)
export const sideTone = (side: string): 'up' | 'down' | 'flat' => (side === 'BUY' ? 'up' : side === 'SELL' ? 'down' : 'flat')

export const TIF_LABEL: Record<string, string> = {
  CLS: '종가 지정가(CLS)',
  DAY: '당일 지정가(DAY)',
}

const HALTED_BY_LABEL: Record<string, string> = {
  'owner-phone': '폰',
  'owner-mac': 'Mac',
  system: '시스템',
}

export const haltedByText = (haltedBy: string | null): string => (haltedBy ? (HALTED_BY_LABEL[haltedBy] ?? haltedBy) : '알 수 없음')

/** The ledger is in order: its chain holds and the last reconciliation found nothing (one not made yet is no fault). */
export const ledgerOk = (status: Status): boolean => status.ledger.chainOk && status.ledger.reconcileOk !== false
