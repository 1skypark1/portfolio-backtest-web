// A server's UTC time on the clock in Korea, for the screens that date something (the account's and the lab's).
// Korea Standard Time has been fixed at UTC+9 with no DST since 1988.

const KST_OFFSET_MS = 9 * 3_600_000
const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n))

/** A server UTC time as `YYYY-MM-DD HH:mm` in Seoul time, for times that can be far from today. */
export function kstLong(iso: string | null | undefined): string {
  if (!iso) return '없음'
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return '없음'
  const at = new Date(ms + KST_OFFSET_MS)
  return `${at.getUTCFullYear()}-${pad2(at.getUTCMonth() + 1)}-${pad2(at.getUTCDate())} ${pad2(at.getUTCHours())}:${pad2(at.getUTCMinutes())}`
}
