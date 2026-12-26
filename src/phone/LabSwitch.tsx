// The phone's lab tab holds two screens: the past (the backtest lab) and the future (the forecast). This picks one; the
// addresses stay `#/lab` and `#/forecast`. The shell keeps one of these mounted across both, so the focus stays on it.

import type { TabId } from '../router/tabs'
import './lab-switch.css'

const MODES: readonly { id: 'lab' | 'forecast'; label: string }[] = [
  { id: 'lab', label: '과거' },
  { id: 'forecast', label: '미래' },
]

export function LabSwitch({ tab, onSelect }: { tab: TabId; onSelect(tab: 'lab' | 'forecast'): void }) {
  return (
    <div className="psub" role="group" aria-label="실험실" data-testid="lab-switch">
      {MODES.map((m) => (
        <button key={m.id} type="button" className="psub__btn" aria-pressed={tab === m.id} data-testid={`lab-switch-${m.id}`} onClick={() => onSelect(m.id)}>
          {m.label}
        </button>
      ))}
    </div>
  )
}
