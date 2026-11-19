const DAY_MS = 86_400_000
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/

export function generatedAtTime(generatedAt: string): number {
  const time = Date.parse(generatedAt)
  // Date.parse can normalize impossible dates, so also compare the parsed calendar fields with the input.
  if (!UTC_TIMESTAMP.test(generatedAt) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== generatedAt.slice(0, 19)) return NaN
  return time
}

// Like market.json's staleAfterTradingDays, the cutoff is three days. File generation runs on weekends and
// holidays too, so this warning measures elapsed calendar days from the timestamp, independent of market sessions.
export function staleGeneratedAge(generatedAt: string, now = Date.now()): number | null {
  const age = now - generatedAtTime(generatedAt)
  return age > 3 * DAY_MS ? Math.floor(age / DAY_MS) : null
}
