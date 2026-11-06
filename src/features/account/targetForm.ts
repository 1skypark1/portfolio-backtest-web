// The target-change form (docs/CONTRACT.md §8.3 Target, T1). Weights are typed as percent text and become integer basis
// points by reading the digits, never through a float. The gateway checks the target again; this is the first line only.

import type { Target, TargetRule } from '../../api/gateway'

export interface FormAsset {
  symbol: string
  weight: string
  lower: string
  upper: string
}

export interface FormRule {
  /** Empty only for a first target, which has no rule to start from; the owner chooses one. */
  kind: '' | 'none' | 'calendar' | 'interval' | 'band' | 'composite'
  period: 'monthly' | 'quarterly' | 'semiannual' | 'annual'
  months: string
  startMonth: string
  bandPct: string
  policy: 'full' | 'partial'
}

export interface TargetForm {
  assets: FormAsset[]
  rule: FormRule
  cooldownHours: string
}

export function emptyForm(): TargetForm {
  return {
    assets: [],
    rule: { kind: '', period: 'monthly', months: '3', startMonth: '', bandPct: '5', policy: 'full' },
    cooldownHours: '72',
  }
}

/** 1234 bp as `12.34`, 1250 as `12.5`, 6000 as `60`: the exact inverse of [`parsePercentBp`]. */
export function bpToPercentText(bp: number): string {
  const whole = Math.floor(bp / 100)
  const rest = bp % 100
  if (rest === 0) return String(whole)
  return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`
}

/**
 * The form as it stands for the target in force; for the first target (none yet) it is empty, with the rule unchosen and
 * the reserved cooldown at its first-target value of 72 (docs/CONTRACT.md T5: the screen never changes it).
 */
export function formFromTarget(current: Target | null): TargetForm {
  const form = emptyForm()
  if (!current) return form
  const rule = { ...form.rule }
  switch (current.rule.kind) {
    case 'none':
      rule.kind = 'none'
      break
    case 'calendar':
      rule.kind = 'calendar'
      rule.period = current.rule.period
      break
    case 'interval':
      rule.kind = 'interval'
      rule.months = String(current.rule.months)
      rule.startMonth = current.rule.startMonth
      break
    case 'band':
    case 'composite':
      rule.kind = current.rule.kind
      rule.bandPct = bpToPercentText(current.rule.bandBp)
      rule.policy = current.rule.policy
      break
  }
  return {
    assets: current.assets.map((a) => ({
      symbol: a.symbol,
      weight: bpToPercentText(a.weightBp),
      lower: a.lowerBp === undefined ? '' : bpToPercentText(a.lowerBp),
      upper: a.upperBp === undefined ? '' : bpToPercentText(a.upperBp),
    })),
    rule,
    cooldownHours: String(current.cooldownHours),
  }
}

/** `12.34` is 1234 bp. At most two decimals, 0 to 100 percent, nothing else. */
export function parsePercentBp(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!m) return null
  const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || '0')
  return bp <= 10000 ? bp : null
}

export function sumBp(form: TargetForm): number {
  return form.assets.reduce((sum, a) => sum + (parsePercentBp(a.weight) ?? 0), 0)
}

const SYMBOL = /^[A-Z0-9.-]{1,12}$/
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export type BuildResult = { ok: true; target: Target } | { ok: false; problems: string[] }

export function buildTarget(form: TargetForm): BuildResult {
  const problems: string[] = []
  const assets: Target['assets'] = []
  const seen = new Set<string>()
  if (form.assets.length === 0) problems.push('종목을 하나 이상 넣으세요.')
  for (const row of form.assets) {
    const symbol = row.symbol.trim().toUpperCase()
    if (!SYMBOL.test(symbol)) {
      problems.push(`종목 코드를 확인하세요: ${row.symbol.trim() || '비어 있음'}`)
      continue
    }
    if (seen.has(symbol)) {
      problems.push(`${symbol}이(가) 두 번 들어 있습니다.`)
      continue
    }
    seen.add(symbol)
    const weightBp = parsePercentBp(row.weight)
    if (weightBp === null || weightBp === 0) {
      problems.push(`${symbol}의 비중은 0보다 크고 100 이하여야 합니다.`)
      continue
    }
    const asset: Target['assets'][number] = { symbol, weightBp }
    for (const [key, text, name] of [['lowerBp', row.lower, '하한'], ['upperBp', row.upper, '상한']] as const) {
      if (text.trim() === '') continue
      const bp = parsePercentBp(text)
      if (bp === null) problems.push(`${symbol}의 ${name}을 확인하세요.`)
      else asset[key] = bp
    }
    if (asset.lowerBp !== undefined && asset.lowerBp > weightBp) problems.push(`${symbol}의 하한이 목표 비중보다 큽니다.`)
    if (asset.upperBp !== undefined && asset.upperBp < weightBp) problems.push(`${symbol}의 상한이 목표 비중보다 작습니다.`)
    assets.push(asset)
  }
  assets.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0))
  if (form.assets.length > 0 && sumBp(form) !== 10000) problems.push('비중의 합이 100%가 되어야 합니다.')

  const rule = buildRule(form.rule, problems)
  const hours = /^\d{1,10}$/.test(form.cooldownHours.trim()) && Number(form.cooldownHours.trim()) <= 4294967295 ? Number(form.cooldownHours.trim()) : null
  if (hours === null) problems.push('cooldownHours는 0 이상의 정수여야 합니다.')

  if (problems.length > 0 || !rule || hours === null) return { ok: false, problems }
  return { ok: true, target: { assets, rule, cooldownHours: hours } }
}

function buildRule(rule: FormRule, problems: string[]): TargetRule | null {
  switch (rule.kind) {
    case '':
      problems.push('리밸런싱 규칙을 고르세요.')
      return null
    case 'none':
      return { kind: 'none' }
    case 'calendar':
      return { kind: 'calendar', period: rule.period }
    case 'interval': {
      const months = /^\d{1,3}$/.test(rule.months.trim()) ? Number(rule.months.trim()) : 0
      if (months < 1) problems.push('간격은 1개월 이상이어야 합니다.')
      if (!MONTH.test(rule.startMonth.trim())) problems.push('시작 월은 YYYY-MM 형식이어야 합니다.')
      return months >= 1 && MONTH.test(rule.startMonth.trim()) ? { kind: 'interval', months, startMonth: rule.startMonth.trim() } : null
    }
    case 'band':
    case 'composite': {
      const bandBp = parsePercentBp(rule.bandPct)
      if (bandBp === null || bandBp === 0) {
        problems.push('밴드 폭은 0보다 크고 100 이하여야 합니다.')
        return null
      }
      return { kind: rule.kind, bandBp, policy: rule.policy }
    }
  }
}
