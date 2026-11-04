// Colour assignment. The values live in src/styles/tokens.css; this file only says which entity wears which token.

const ASSET_TOKENS: Record<string, string> = {
  SPY: '--asset-spy',
  VOO: '--asset-voo',
  QQQ: '--asset-qqq',
  QQQM: '--asset-qqqm',
  QLD: '--asset-qld',
  SCHD: '--asset-schd',
  SCHD_ALT_DVY: '--asset-schd-alt',
  VDIGX: '--asset-vdigx',
  GLD: '--asset-gld',
  GLDM: '--asset-gldm',
  SGOV: '--asset-sgov',
}

/** An asset from the user's own dataset has no assigned hue. It is grey with its label, never a generated colour. */
export const OTHER_ASSET_TOKEN = '--asset-other'

export function assetToken(assetId: string): string {
  return ASSET_TOKENS[assetId] ?? OTHER_ASSET_TOKEN
}

export function assetColorVar(assetId: string): string {
  return `var(${assetToken(assetId)})`
}

export function seriesColorVar(colorSlot: number): string {
  return `var(--series-${colorSlot + 1})`
}
