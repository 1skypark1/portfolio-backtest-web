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
