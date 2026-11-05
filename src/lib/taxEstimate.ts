// Words and sums for the korea tax estimate table (docs/CONTRACT.md §4 해석 확정 14~17, "가정 목록"). The numbers come
// from `BacktestResult.taxEstimate`; nothing is computed here except column sums of what the engine reported.

import type { TaxEstimate } from '../engine/types'
import { fullAmount } from './format'

/** The assumptions of docs/CONTRACT.md "가정 목록", one line each. The screen must show them next to the table. */
export function taxAssumptions(estimate: Pick<TaxEstimate, 'deductionKrw'>): string[] {
  return [
    '이 포트폴리오의 실현손익만 계산합니다. 다른 계좌와 다른 종목의 양도차익은 무시합니다.',
    `매년 기본공제 ${fullAmount(estimate.deductionKrw, 'KRW')}을 전액 씁니다. 손실 이월공제는 없습니다.`,
    '수수료와 슬리피지를 양도차익에서 빼지 않습니다.',
    '분배금은 종합과세와 금융소득 종합과세를 반영하지 않습니다.',
    '기준환율 대신 거래일 종가 환율을 씁니다. 재투자한 분배금의 취득가는 분배일 종가 환율입니다.',
    '증권사 대행 신고와 납부 시점(다음 해 5월)은 모델링하지 않고 양도일에 낸 것으로 봅니다.',
    '세법 변경은 반영하지 않습니다. 세무 자문이 아닙니다.',
  ]
}

/** Q6: the withholding is shown but never enters the path, which flatters a portfolio that pays more distributions. */
export const WITHHOLDING_NOTE = '원천징수는 경로에 반영하지 않음: 분배가 많은 쪽이 유리하게 보입니다'

export const WITHHOLDING_LIMIT_NOTE = 'SGOV 같은 T-bill 이자 구간은 미국 원천징수가 면제될 수 있으나 확인하지 못해, 모든 분배금에 같은 비율을 일괄 적용했습니다.'

export const FIFO_NOTE = '선입선출은 같은 거래를 다시 계산한 참고 값입니다. 평가액 경로와 세금은 이동평균 기준 그대로입니다.'

export const BASIS_CLIPPED_NOTE = '음수 분배로 취득가가 0에서 멈춘 적이 있습니다. 이때 이동평균과 선입선출의 실현손익과 미실현손익 합은 서로 다를 수 있습니다.'

export const KRW_NOTE = '이 표의 금액은 표시 통화와 상관없이 그날 환율로 환산한 명목 원화입니다. 물가 보정(실질)도 하지 않습니다.'

/** Won with the engine's sign. A negative tax is a refund, so it is marked in words as well as by the minus. */
export function krwText(value: number, refundMark = false): string {
  const text = fullAmount(value, 'KRW')
  return refundMark && value < 0 && /[1-9]/.test(text) ? `${text} (환급)` : text
}

export interface TaxTotals {
  realizedGainKrw: number
  taxableKrw: number
  dividendKrw: number
  /** Present only when every year has the value: a partial sum would pass for a total. */
  fifoRealizedGainKrw: number | null
}

/** Column sums of the yearly rows. The engine reports totals of tax and withholding only. */
export function taxTotals(estimate: Pick<TaxEstimate, 'byYear'>): TaxTotals {
  let realized = 0
  let taxable = 0
  let dividend = 0
  let fifo: number | null = 0
  for (const row of estimate.byYear) {
    realized += row.realizedGainKrw
    taxable += row.taxableKrw
    dividend += row.dividendKrw
    fifo = fifo !== null && row.fifoRealizedGainKrw !== undefined ? fifo + row.fifoRealizedGainKrw : null
  }
  return { realizedGainKrw: realized, taxableKrw: taxable, dividendKrw: dividend, fifoRealizedGainKrw: fifo }
}
