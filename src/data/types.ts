// Manifest types. docs/CONTRACT.md §3 is the source of truth. The dataset types live in src/engine/types.ts.

export interface AssetMeta {
  id: string
  ticker: string
  nameKo: string
  displayName: string
  index: string
  productType: string
  expenseRatioPct: number
  inceptionDate: string
  provider: string
  dataSources: string[]
  note?: string
  selectable: boolean
}

export interface OverlapReport {
  assetId: string
  proxyLabel: string
  start: string
  end: string
  days: number
  annualizedTrackingErrorPct: number
  annualizedReturnGapPct: number
  correlation: number
  byYear: { year: number; actualPct: number; proxyPct: number }[]
}

export interface ManifestSource {
  id: string
  label: string
  url: string
  retrievedAt: string
  license: string
  rows: number
  stale: boolean
}

export interface Manifest {
  schemaVersion: 1
  generatedAt: string
  dataThrough: string
  firstDate: string
  dataMode: 'local'
  assets: Record<string, AssetMeta>
  assumptions: Record<string, { label: string; value: string; note?: string }>
  overlapReports: OverlapReport[]
  sources: ManifestSource[]
  validation: { passed: boolean; checkedAt: string; checks: { name: string; passed: boolean; detail: string }[] }
}
