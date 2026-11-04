// The current comparison run, shared with everything that reads results.

import { createContext, useContext } from 'react'
import type { LoadedData } from '../data/loadData'
import type { Money } from '../lib/format'
import type { BacktestView } from '../state/useBacktest'

export interface RunContextValue {
  view: BacktestView
  money: Money
  data: LoadedData
}

export const RunContext = createContext<RunContextValue | null>(null)

export function useRun(): RunContextValue {
  const value = useContext(RunContext)
  if (!value) throw new Error('useRun must be used inside RunContext')
  return value
}
