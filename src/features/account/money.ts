// Text for the values the gateway gives. Money arrives as canonical decimal strings (docs/CONTRACT.md §8.3) and is shown
// as it came: only a thousands separator and a unit are added, nothing is parsed into a number, rounded or summed here.

import { kstLong } from '../../lib/kst'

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

// Korea Standard Time has been fixed at UTC+9 with no DST since 1988.
const KST_OFFSET_MS = 9 * 3_600_000
const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

/** A server UTC time as `MM/DD HH:mm` in Seoul time. */
export function kst(iso: string | null | undefined): string {
  if (!iso) return MISSING
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return MISSING
  const at = new Date(ms + KST_OFFSET_MS)
  return `${pad2(at.getUTCMonth() + 1)}/${pad2(at.getUTCDate())} ${pad2(at.getUTCHours())}:${pad2(at.getUTCMinutes())}`
}

/** Tone for a difference: up is red and down is blue (the app's convention), always next to a sign. */
export function diffTone(value: number | null | undefined): 'up' | 'down' | 'flat' {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'flat'
  const body = Math.abs(value).toFixed(2)
  if (!/[1-9]/.test(body)) return 'flat'
  return value > 0 ? 'up' : 'down'
}

export { kstLong }
