// Date arithmetic on `YYYY-MM-DD` strings, shared by the period and currency logic. No `Date` objects (docs/CONTRACT.md §4
// bans them for calendar logic: a time zone must never move a trading day). The engine keeps its own copy in Rust
// (crates/pbl-engine/src/calendar.rs); the two are not linked, and src/lib/dates.test.ts pins the values both must give.

/** Days since 1970-01-01 in the proleptic Gregorian calendar. */
export function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const mp = (month + 9) % 12
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}

export function dayNumberOf(date: string): number {
  return daysFromCivil(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)))
}

/** First index with `dates[i] >= date`, or `dates.length`. `dates` is sorted ascending. */
export function lowerBound(dates: readonly string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (dates[mid]! < date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** First index with `dates[i] > date`, or `dates.length`. `dates` is sorted ascending. */
export function upperBound(dates: readonly string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (dates[mid]! <= date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** The inverse of `daysFromCivil`: the `YYYY-MM-DD` of a day number. */
export function dateFromDayNumber(days: number): string {
  const z = days + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1
  const month = mp < 10 ? mp + 3 : mp - 9
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function addDays(date: string, days: number): string {
  return dateFromDayNumber(dayNumberOf(date) + days)
}

/** `date` moved back by whole months; a day the earlier month does not have becomes that month's last day (03-31 − 1 month = 02-28). */
export function subtractMonths(date: string, months: number): string {
  const total = Number(date.slice(0, 4)) * 12 + (Number(date.slice(5, 7)) - 1) - months
  const year = Math.floor(total / 12)
  const month = total - year * 12 + 1
  const last = daysFromCivil(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - daysFromCivil(year, month, 1)
  const day = Math.min(Number(date.slice(8, 10)), last)
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** A `YYYY-MM-DD` day as `M월 D일`. */
export function dayText(day: string, withYear: boolean): string {
  const [year, month, date] = day.split('-')
  return `${withYear ? `${year}년 ` : ''}${Number(month)}월 ${Number(date)}일`
}
