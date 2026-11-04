// Weight arithmetic. Everything is done in integer hundredths of a percent so that a total of 100 is exact enough
// for the engine's 1e-9 tolerance.

import type { AssetWeight } from './types'

const SCALE = 100

export function roundWeight(weight: number): number {
  return Math.round(weight * SCALE) / SCALE
}

export function totalWeight(assets: readonly AssetWeight[]): number {
  let hundredths = 0
  for (const asset of assets) hundredths += Math.round(asset.weight * SCALE)
  return hundredths / SCALE
}

/** Same test as the engine, on the rounded total. */
export function isWeightValid(assets: readonly AssetWeight[]): boolean {
  return assets.some((a) => a.weight > 0) && assets.every((a) => Number.isFinite(a.weight) && a.weight >= 0) && totalWeight(assets) === 100
}

function fromHundredths(assets: readonly AssetWeight[], hundredths: readonly number[]): AssetWeight[] {
  return assets.map((asset, i) => ({ id: asset.id, weight: hundredths[i]! / SCALE }))
}

/** Puts rounding drift on the largest entry so the total lands on exactly 100. */
function closeToHundred(hundredths: number[]): number[] {
  const drift = 100 * SCALE - hundredths.reduce((a, b) => a + b, 0)
  if (drift === 0) return hundredths
  let largest = 0
  hundredths.forEach((h, i) => {
    if (h > hundredths[largest]!) largest = i
  })
  const out = [...hundredths]
  out[largest] = out[largest]! + drift
  return out
}

/**
 * "남은 비중 맞추기": moves the total to 100 by spreading the remainder over the other assets in proportion to their
 * weights, leaving alone the one just edited. When the others cannot absorb it, every asset is rescaled, and when
 * nothing has weight yet the assets split evenly.
 */
export function fillRemainder(assets: readonly AssetWeight[], lastEditedId: string | undefined): AssetWeight[] {
  if (assets.length === 0) return []
  const current = assets.map((a) => Math.round(a.weight * SCALE))
  const total = current.reduce((a, b) => a + b, 0)
  const remainder = 100 * SCALE - total
  if (remainder === 0) return assets.map((a) => ({ ...a }))
  if (total === 0) {
    const even = Math.floor((100 * SCALE) / assets.length)
    return fromHundredths(assets, closeToHundred(assets.map(() => even)))
  }

  const fixed = assets.length > 1 ? assets.findIndex((a) => a.id === lastEditedId) : -1
  const others = current.map((_, i) => i).filter((i) => i !== fixed)
  const pool = others.reduce((sum, i) => sum + current[i]!, 0)
  const next = [...current]
  if (pool > 0 && pool + remainder >= 0) {
    for (const i of others) next[i] = Math.round(current[i]! + (remainder * current[i]!) / pool)
    // Absorb rounding within the assets allowed to move, so the edited one really stays put.
    const drift = 100 * SCALE - next.reduce((a, b) => a + b, 0)
    let largest = others[0]!
    for (const i of others) if (next[i]! > next[largest]!) largest = i
    next[largest] = next[largest]! + drift
    return fromHundredths(assets, next)
  }
  if (pool === 0 && remainder > 0) {
    const share = Math.floor(remainder / others.length)
    for (const i of others) next[i] = share
    next[others[0]!] = next[others[0]!]! + (remainder - share * others.length)
    return fromHundredths(assets, next)
  }
  return fromHundredths(assets, closeToHundred(current.map((h) => Math.round((h * 100 * SCALE) / total))))
}
