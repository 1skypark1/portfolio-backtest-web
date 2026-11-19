const DAY_MS = 86_400_000

// Like market.json's staleAfterTradingDays, the cutoff is three days. File generation runs on weekends and
// holidays too, so this warning measures elapsed calendar days from the timestamp, independent of market sessions.
export function staleGeneratedAge(generatedAt: string, now = Date.now()): number | null {
  const age = now - Date.parse(generatedAt)
  return age > 3 * DAY_MS ? Math.floor(age / DAY_MS) : null
}
