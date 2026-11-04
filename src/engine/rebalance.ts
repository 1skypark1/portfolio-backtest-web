// Post-trade value solver. Trades are `a[i] * x - h[i]` where x is the post-trade value, so costs and tax
// are piecewise linear in x and the root can be found exactly rather than by iteration.

/**
 * Solves `x = V - c * sum|a[i] x - h[i]| - t * sum max(0, h[i] - a[i] x) * g[i]`.
 *
 * @param value V, the pre-trade total including cash
 * @param h current holdings
 * @param a post-trade allocation coefficients, summing to 1
 * @param g realised gain per unit sold for each asset (0 at or below cost)
 * @param c cost rate per unit traded
 * @param t tax rate
 * @param scratch work array with length of at least k
 */
export function solvePostTradeValue(
  value: number,
  h: Float64Array,
  a: Float64Array,
  g: Float64Array,
  c: number,
  t: number,
  k: number,
  scratch: Float64Array,
): number {
  if (c === 0 && t === 0) return value

  const residual = (x: number): number => {
    let sum = x - value
    for (let i = 0; i < k; i++) {
      const trade = a[i]! * x - h[i]!
      sum += trade >= 0 ? c * trade : -trade * (c + t * g[i]!)
    }
    return sum
  }

  // Breakpoints: the post-trade value at which each asset flips between selling and buying.
  let count = 0
  for (let i = 0; i < k; i++) {
    if (a[i]! <= 0) continue
    const bp = h[i]! / a[i]!
    let j = count++
    while (j > 0 && scratch[j - 1]! > bp) {
      scratch[j] = scratch[j - 1]!
      j--
    }
    scratch[j] = bp
  }

  // The residual has slope of at least 1 - c - t > 0, so the root sits in the first segment that crosses zero.
  let previous = -Infinity
  for (let b = 0; b < count; b++) {
    const bp = scratch[b]!
    if (residual(bp) >= 0) break
    previous = bp
  }

  // Assets with a breakpoint at or below `previous` are buying within this segment. The rest are selling.
  let slope = 1
  let intercept = value
  for (let i = 0; i < k; i++) {
    const ai = a[i]!
    const hi = h[i]!
    const buying = ai > 0 && hi / ai <= previous
    const rate = buying ? c : -(c + t * g[i]!)
    slope += rate * ai
    intercept += rate * hi
  }
  return intercept / slope
}
