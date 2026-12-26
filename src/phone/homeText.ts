// The short words of the phone's first screen. The exact values and times stay in the sheets (money.ts).

/** A decimal string as a whole number, half away from zero. Text that is not a decimal is returned as it is. */
export function roundWhole(text: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text)
  if (!m) return text
  const [, sign = '', whole = '', fraction = ''] = m
  const rounded = BigInt(whole) + (fraction >= '5' ? 1n : 0n)
  return `${rounded === 0n ? '' : sign}${rounded}`
}

const seoul = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** A time in Seoul as `YYYY-MM-DD` and `HH:mm`. */
function inSeoul(at: Date): { day: string; time: string } {
  const parts = seoul.formatToParts(at)
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  return { day: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` }
}

/** A `YYYY-MM-DD` day as `M월 D일`. */
export function dayText(day: string, withYear: boolean): string {
  const [year, month, date] = day.split('-')
  return `${withYear ? `${year}년 ` : ''}${Number(month)}월 ${Number(date)}일`
}

/** A deadline by the calendar in Korea: today and tomorrow by name, any other day by its date. */
export function deadlineText(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '없음'
  const due = inSeoul(at)
  const today = inSeoul(now).day
  // Korea keeps no daylight saving, so a day is always 24 hours.
  const tomorrow = inSeoul(new Date(now.getTime() + 86_400_000)).day
  const day = due.day === today ? '오늘' : due.day === tomorrow ? '내일' : dayText(due.day, due.day.slice(0, 4) !== today.slice(0, 4))
  return `${day} ${due.time}`
}

/** When a value was read: the time today, with the date on any other day in Korea. */
export function readText(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '없음'
  const read = inSeoul(at)
  const today = inSeoul(now).day
  return read.day === today ? read.time : `${dayText(read.day, read.day.slice(0, 4) !== today.slice(0, 4))} ${read.time}`
}
