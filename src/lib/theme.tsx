// Theme: system preference plus a persisted manual choice. index.html stamps the attribute before first paint.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { assetToken } from './palette'

export type ThemePreference = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'pbl.theme'

function readPreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return stored === 'light' || stored === 'dark' ? stored : 'system'
  } catch {
    return 'system'
  }
}

function writePreference(preference: ThemePreference): void {
  try {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // The choice then lasts for this visit only.
  }
}

function stamp(preference: ThemePreference): void {
  if (preference === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.setAttribute('data-theme', preference)
}

/** Everything a chart needs to paint, read from the CSS tokens so there is one source of colour. */
export interface ChartTheme {
  mode: ResolvedTheme
  font: string
  surface: string
  text: string
  textSecondary: string
  textMuted: string
  gridLine: string
  axisLine: string
  axisText: string
  /** The eight portfolio colours, index = PortfolioDraft.colorSlot. */
  series: readonly string[]
  assetColor(assetId: string): string
  /** Diverging scale for returns and correlations: negative, neutral midpoint, positive. */
  diverging: { negative: string; mid: string; positive: string }
  /** The grey for uninvested cash and anything without an identity colour. */
  neutral: string
  /** The phone's warning colour, for its mark on a chart. */
  phoneWarning: string
  /** The reader's own line on a phone chart. */
  accent: string
}

function readChartTheme(mode: ResolvedTheme, surface?: Element): ChartTheme {
  const style = getComputedStyle(surface ?? document.documentElement)
  const token = (name: string): string => style.getPropertyValue(name).trim()
  return {
    mode,
    font: token('--font-sans'),
    surface: token('--panel'),
    text: token('--ink'),
    textSecondary: token('--ink-2'),
    textMuted: token('--ink-3'),
    gridLine: token('--grid-line'),
    axisLine: token('--axis-line'),
    axisText: token('--axis-text'),
    series: [1, 2, 3, 4, 5, 6, 7, 8].map((slot) => token(`--series-${slot}`)),
    assetColor: (assetId) => token(assetToken(assetId)),
    diverging: { negative: token('--diverging-negative'), mid: token('--diverging-mid'), positive: token('--diverging-positive') },
    neutral: token('--asset-other'),
    phoneWarning: token('--phone-warning'),
    accent: token('--accent'),
  }
}

/** The always-dark display reads the same tokens through a probe that carries the dark surface attribute. */
function readDisplayTheme(): ChartTheme {
  const probe = document.createElement('div')
  probe.setAttribute('data-surface', 'dark')
  probe.hidden = true
  document.documentElement.appendChild(probe)
  try {
    return readChartTheme('dark', probe)
  } finally {
    probe.remove()
  }
}

interface ThemeValue {
  preference: ThemePreference
  setPreference(preference: ThemePreference): void
  resolved: ResolvedTheme
  chartTheme: ChartTheme
  /** Chart colours for the dark display, which does not follow the light or dark choice. */
  displayTheme: ChartTheme
}

const ThemeContext = createContext<ThemeValue | null>(null)

function systemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    const initial = readPreference()
    stamp(initial)
    return initial
  })
  const [system, setSystem] = useState<ResolvedTheme>(systemTheme)

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => setSystem(systemTheme())
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  const setPreference = useCallback((next: ThemePreference) => {
    // Stamp before the state update: the render it triggers reads the tokens this attribute selects.
    stamp(next)
    writePreference(next)
    setPreferenceState(next)
  }, [])

  const resolved = preference === 'system' ? system : preference
  const value = useMemo(
    () => ({ preference, setPreference, resolved, chartTheme: readChartTheme(resolved), displayTheme: readDisplayTheme() }),
    [preference, setPreference, resolved],
  )
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeValue {
  const value = useContext(ThemeContext)
  if (!value) throw new Error('useTheme must be used inside ThemeProvider')
  return value
}
