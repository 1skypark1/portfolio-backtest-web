// A server's UTC time on the clock in Korea, for the screens that date something (the account's and the lab's).

const seoulLong = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** A server UTC time as `YYYY-MM-DD HH:mm` in Seoul time, for times that can be far from today. */
export function kstLong(iso: string | null | undefined): string {
  if (!iso) return '없음'
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '없음'
  const parts = seoulLong.formatToParts(at)
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`
}
