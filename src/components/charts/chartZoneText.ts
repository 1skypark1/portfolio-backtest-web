// Small shared pieces of the growth and drawdown options.

/** Sent when nothing is zoomed. Leaving the range out would keep whatever window the chart last had. */
export const FULL_RANGE = { start: 0, end: 100 }

/** Whose lines the zone list under a chart describes. */
export function zoneScope(names: readonly string[]): string {
  return names.length === 1 ? `「${names[0]}」` : `화면에 보이는 포트폴리오 ${names.length}개 전체`
}
