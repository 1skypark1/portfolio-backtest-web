// What the home says of the other tabs while the Mac is out of reach: only those that hold their data now. A tab reads its
// file when it is first opened, so one that was never opened may not open at all.

export interface Held {
  market: boolean
  lab: boolean
  /** A saved plan is on the forecast's screen. */
  forecast: boolean
}

export function openTabsText({ market, lab, forecast }: Held): string | null {
  const names = [market ? '시장' : null, lab ? '백테스트' : null, forecast ? '전망' : null].filter((name) => name !== null)
  if (names.length === 0) return null
  // 백테스트 alone of the three ends in a vowel.
  const after = (name: string, closed: string, open: string): string => (name === '백테스트' ? open : closed)
  const list = names.length === 2 ? `${names[0]}${after(names[0]!, '과', '와')} ${names[1]}` : names.join(', ')
  return `${list}${after(names[names.length - 1]!, '은', '는')} 연결 없이도 볼 수 있습니다.`
}

// Only the forecast's screen knows whether a saved plan is on it, and the home reads this to say so.
let forecast = false
const listeners = new Set<() => void>()

export const forecastHeld = (): boolean => forecast

export function subscribeForecastHeld(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setForecastHeld(held: boolean): void {
  if (forecast === held) return
  forecast = held
  listeners.forEach((listener) => listener())
}
