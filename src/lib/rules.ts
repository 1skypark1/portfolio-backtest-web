// What each rebalancing rule does, in the words the screen uses. The timing follows docs/CONTRACT.md §4.

import type { RebalanceRule } from '../engine/types'
import type { ContributionPolicy } from '../state/types'

export type RuleChoice = 'none' | 'monthly' | 'quarterly' | 'semiannual' | 'annual' | 'interval' | 'band' | 'composite'

export const RULE_CHOICES: readonly { id: RuleChoice; label: string }[] = [
  { id: 'none', label: '없음' },
  { id: 'monthly', label: '매월' },
  { id: 'quarterly', label: '분기' },
  { id: 'semiannual', label: '반기' },
  { id: 'annual', label: '매년' },
  { id: 'interval', label: '사용자 지정 주기' },
  { id: 'band', label: '허용범위 이탈' },
  { id: 'composite', label: '복합(월말 점검 + 1·7월 복원)' },
]

export const DEFAULT_BAND_PCT = 5
export const DEFAULT_INTERVAL_MONTHS = 2

export function choiceOf(rule: RebalanceRule): RuleChoice {
  return rule.kind === 'calendar' ? rule.period : rule.kind
}

export function ruleFromChoice(choice: RuleChoice, current: RebalanceRule): RebalanceRule {
  switch (choice) {
    case 'none':
      return { kind: 'none' }
    case 'monthly':
    case 'quarterly':
    case 'semiannual':
    case 'annual':
      return { kind: 'calendar', period: choice }
    case 'interval':
      return { kind: 'interval', months: current.kind === 'interval' ? current.months : DEFAULT_INTERVAL_MONTHS }
    case 'band':
    case 'composite': {
      const hasBand = current.kind === 'band' || current.kind === 'composite'
      return { kind: choice, bandPct: hasBand ? current.bandPct : DEFAULT_BAND_PCT, policy: hasBand ? current.policy : 'full' }
    }
  }
}

export function ruleLabel(rule: RebalanceRule): string {
  switch (rule.kind) {
    case 'none':
      return '리밸런싱 없음'
    case 'calendar':
      return { monthly: '매월', quarterly: '분기', semiannual: '반기', annual: '매년' }[rule.period]
    case 'interval':
      return `${rule.months}개월마다`
    case 'band':
      return `허용범위 ±${rule.bandPct}%p, ${rule.policy === 'full' ? '전체 복원' : '이탈 자산만 조정'}`
    case 'composite':
      return `복합 ±${rule.bandPct}%p, ${rule.policy === 'full' ? '전체 복원' : '이탈 자산만 조정'}`
  }
}

const POLICY_TEXT = {
  full: '전체 종목을 목표 비중으로 되돌립니다.',
  partial: '벗어난 종목만 목표로 맞추고, 차액은 벗어나지 않은 종목에 평가액 비례로 나눕니다.',
}

export interface RuleTiming {
  /** When the decision is made and when the trade happens. */
  execution: string
  /** When the cost comes off. */
  cost: string
}

const COST_SAME_DAY = '체결금액 × (수수료 + 슬리피지) ÷ 10,000을 체결한 날 종가에서 뺍니다. 세금을 켰다면 같은 날 함께 뺍니다.'

function calendarExecution(when: string): string {
  return `${when}의 마지막 거래일 종가에 목표 비중으로 체결합니다. 휴장일 달력은 미리 아는 정보입니다. 데이터의 마지막 날에는 다음 거래일을 알 수 없어 실행하지 않습니다.`
}

function intervalExecution(every: string): string {
  return `시작 월을 첫 달로 세어 ${every}마다 그 달의 마지막 거래일 종가에 체결합니다. 데이터의 마지막 날에는 실행하지 않습니다.`
}

function bandExecution(band: string, policy: string): string {
  return `매 거래일 종가로 |비중 − 목표|가 ${band}를 넘는지 판정하고, 다음 거래일 종가에 체결합니다. 판정일의 종가로 그날 거래할 수는 없기 때문입니다. 체결 금액은 실행일 비중으로 다시 계산합니다. ${policy}`
}

function compositeExecution(band: string, policy: string): string {
  return `매월 마지막 거래일 종가로 ${band} 이탈을 판정해 다음 거래일 종가에 체결합니다. ${policy} 이와 별개로 1·7월 첫 거래일 종가에는 조건 없이 전체를 복원합니다. 같은 날 겹치면 전체 복원 한 건만 실행합니다.`
}

const NO_REBALANCE: RuleTiming = {
  execution: '시작일 매수 뒤에는 거래하지 않아 비중이 시장 움직임대로 흘러갑니다. 납입금은 그날 목표 비중대로 매수합니다.',
  cost: '시작일 매수와 납입 때의 거래비용만 듭니다. 리밸런싱 비용은 없습니다.',
}
const NO_REBALANCE_SHORTFALL: RuleTiming = {
  execution: '시작일 매수 뒤에는 거래하지 않아 비중이 시장 움직임대로 흘러갑니다. 납입금은 목표에 못 미친 종목부터 채워 매수합니다.',
  cost: '시작일 매수와 납입 때의 거래비용만 듭니다. 리밸런싱 비용은 없습니다.',
}
const COST_ON_EXECUTION = `${COST_SAME_DAY} 비용은 판정일이 아니라 실행일에 나갑니다.`

export function ruleTiming(rule: RebalanceRule, contributionPolicy: ContributionPolicy = 'target'): RuleTiming {
  switch (rule.kind) {
    case 'none':
      return contributionPolicy === 'shortfall' ? NO_REBALANCE_SHORTFALL : NO_REBALANCE
    case 'calendar':
      return { execution: calendarExecution({ monthly: '매달', quarterly: '3·6·9·12월', semiannual: '6·12월', annual: '12월' }[rule.period]), cost: COST_SAME_DAY }
    case 'interval':
      return { execution: intervalExecution(`${rule.months}개월`), cost: COST_SAME_DAY }
    case 'band':
      return { execution: bandExecution(`${rule.bandPct}%p`, POLICY_TEXT[rule.policy]), cost: COST_ON_EXECUTION }
    case 'composite':
      return { execution: compositeExecution(`${rule.bandPct}%p`, POLICY_TEXT[rule.policy]), cost: COST_ON_EXECUTION }
  }
}

/** Every rule family in general terms, for the side-by-side explanation. */
export const ALL_RULE_TIMINGS: readonly { label: string; timing: RuleTiming }[] = [
  { label: '없음', timing: NO_REBALANCE },
  { label: '매월, 분기, 반기, 매년', timing: { execution: calendarExecution('해당 기간(분기는 3·6·9·12월, 반기는 6·12월, 매년은 12월)'), cost: COST_SAME_DAY } },
  { label: '사용자 지정 주기', timing: { execution: intervalExecution('지정한 개월 수'), cost: COST_SAME_DAY } },
  {
    label: '허용범위 이탈',
    timing: { execution: bandExecution('허용범위', `전체 복원은 ${POLICY_TEXT.full} 이탈 자산만 조정은 ${POLICY_TEXT.partial}`), cost: COST_ON_EXECUTION },
  },
  { label: '복합', timing: { execution: compositeExecution('허용범위', '복원 방식은 허용범위 이탈과 같습니다.'), cost: COST_ON_EXECUTION } },
]

export function ruleHasBand(rule: RebalanceRule): rule is Extract<RebalanceRule, { kind: 'band' | 'composite' }> {
  return rule.kind === 'band' || rule.kind === 'composite'
}
