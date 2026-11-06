// Text for the values the gateway gives. Money arrives as canonical decimal strings (docs/CONTRACT.md §8.3) and is shown
// as it came: only a thousands separator and a unit are added, nothing is parsed into a number, rounded or summed here.

const MISSING = '없음'
const MINUS = '−'
const DECIMAL = /^(-?)(\d+)(\.\d+)?$/

function grouped(text: string, unit: string): string {
  const m = DECIMAL.exec(text)
  if (!m) return MISSING
  const [, sign = '', whole = '', fraction = ''] = m
  return `${sign ? MINUS : ''}${unit}${whole.replace(/\B(?=(\d{3})+$)/g, ',')}${fraction}`
}

export const usd = (text: string): string => grouped(text, '$')
export const krw = (text: string): string => grouped(text, '₩')

/** A percentage the gateway gives as a number, for display only (a decision is never made from it). */
export function pctText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING
  return `${value.toFixed(2)}%`
}

/** With a sign, and no sign on something that rounds to zero. */
export function signedPctText(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING
  const body = Math.abs(value).toFixed(2)
  if (!/[1-9]/.test(body)) return `${body}%`
  return `${value < 0 ? MINUS : '+'}${body}%`
}

const seoul = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** A server UTC time as `MM/DD HH:mm` in Seoul time. */
export function kst(iso: string | null | undefined): string {
  if (!iso) return MISSING
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return MISSING
  const part = (type: string): string => seoul.formatToParts(at).find((p) => p.type === type)?.value ?? ''
  return `${part('month')}/${part('day')} ${part('hour')}:${part('minute')}`
}

/** Tone for a difference: up is red and down is blue (the app's convention), always next to a sign. */
export function diffTone(value: number | null | undefined): 'up' | 'down' | 'flat' {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'flat'
  const body = Math.abs(value).toFixed(2)
  if (!/[1-9]/.test(body)) return 'flat'
  return value > 0 ? 'up' : 'down'
}

const seoulLong = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** A server UTC time as `YYYY-MM-DD HH:mm` in Seoul time, for times that can be far from today. */
export function kstLong(iso: string | null | undefined): string {
  if (!iso) return MISSING
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return MISSING
  const parts = seoulLong.formatToParts(at)
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`
}
