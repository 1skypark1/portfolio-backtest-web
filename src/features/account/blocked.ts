// Why no plan is made (#190). The status does not carry it: the last check's row in the log does, as CONFIG_INVALID, and a
// target with a Korean listing shows in the account too, which lists every target asset (docs/CONTRACT.md §8.4 T1, §8.5 P2).

import type { LogPage, Position } from '../../api/gateway'

export const BLOCKED_TITLE = '계획을 만들지 않습니다'
export const KOREAN_TARGET_TEXT = '목표에 국내 종목이 있어 계획을 만들지 않습니다. 목표에서 빼세요.'
export const REFUSED_TEXT = '설정이나 목표가 거절되었습니다. 목표 비중과 Mac의 서비스 설정을 확인하세요.'

/** The code of the last check, from the first page of its log. */
export const checkCodeOf = (page: LogPage): string => page.items[0]?.code ?? 'OK'

/** A Korean listing has a digit in its symbol and a US ticker has none (§8.3). */
export const isKorean = (symbol: string): boolean => /\d/.test(symbol)

/** `untracked` is held but not in the target. */
export function blockedText(positions: readonly Position[] | null, checkCode: string | null): string | null {
  if (positions?.some((p) => p.band !== 'untracked' && isKorean(p.symbol))) return KOREAN_TARGET_TEXT
  return checkCode === 'CONFIG_INVALID' ? REFUSED_TEXT : null
}
