// The composition bar on a graduated scale: the app's one signature. A portfolio reads like a measurement against a
// ruler from 0 to 100, so being short of or over 100 shows as a physical gap or overrun.

import { assetColorVar } from '../lib/palette'
import { weightText } from '../lib/format'
import type { AssetWeight } from '../state/types'
import { totalWeight } from '../state/weights'

interface WeightBarProps {
  assets: readonly AssetWeight[]
  label: string
  /** Ticker per asset id. */
  tickerOf(assetId: string): string
  /** Show the ticker and weight key under the ruler. */
  showKey?: boolean
}

export function WeightBar({ assets, label, tickerOf, showKey }: WeightBarProps) {
  const held = assets.filter((a) => a.weight > 0)
  const total = totalWeight(assets)
  const span = Math.max(total, 100)
  const description = held.length === 0 ? '비중 없음' : held.map((a) => `${tickerOf(a.id)} ${weightText(a.weight)}%`).join(', ')
  return (
    <div className="weight-bar" data-testid="weight-bar">
      <div className="weight-bar__track" role="img" aria-label={`${label}: ${description}, 합계 ${total}%`}>
        {held.map((asset) => (
          <span key={asset.id} className="weight-bar__segment" title={`${tickerOf(asset.id)} ${weightText(asset.weight)}%`} style={{ width: `${(asset.weight / span) * 100}%`, background: assetColorVar(asset.id) }} />
        ))}
      </div>
      <div className="weight-bar__ruler" aria-hidden="true" style={{ width: `${(100 / span) * 100}%` }}>
        <span className="weight-bar__mark weight-bar__mark--start">0</span>
        <span className="weight-bar__mark weight-bar__mark--mid">50</span>
        <span className="weight-bar__mark weight-bar__mark--end">100</span>
      </div>
      {showKey && held.length > 0 ? (
        <ul className="asset-key">
          {held.map((asset) => (
            <li key={asset.id}>
              <span className="asset-swatch" style={{ background: assetColorVar(asset.id) }} aria-hidden="true" />
              <span className="asset-key__ticker">{tickerOf(asset.id)}</span>
              <span className="asset-key__weight">{weightText(asset.weight)}%</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

/** The weight slider: a needle on the same scale as the bar above it. */
export function ScaleSlider({ value, onChange, label, assetId, testId }: { value: number; onChange(value: number): void; label: string; assetId: string; testId?: string }) {
  const clamped = Math.max(0, Math.min(100, value))
  return (
    <div className="scale" style={{ '--frac': clamped / 100, '--fill': assetColorVar(assetId) } as React.CSSProperties}>
      <input type="range" className="scale__input" min={0} max={100} step={1} value={clamped} aria-label={label} aria-valuetext={`${weightText(value)}%`} data-testid={testId} onChange={(e) => onChange(Number(e.currentTarget.value))} />
    </div>
  )
}
