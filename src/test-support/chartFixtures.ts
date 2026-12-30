import type { ChartProps } from '../components/charts/types'

export const chartTheme = {
  mode: 'light',
  font: 'sans-serif',
  surface: '#ffffff',
  text: '#16191c',
  textSecondary: '#444',
  textMuted: '#777',
  gridLine: '#eee',
  axisLine: '#ccc',
  axisText: '#666',
  series: ['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8'],
  assetColor: () => '#888888',
  diverging: { negative: '#d03b3b', mid: '#eceef0', positive: '#2a78d6' },
  neutral: '#999999',
} as unknown as ChartProps['theme']

export function chartProps(over: Partial<ChartProps>): ChartProps {
  return {
    results: [],
    visibleResults: [],
    activeResult: null,
    onSelectPortfolio: () => {},
    colorOf: () => '#000000',
    money: { currency: 'USD', factor: 1, toDisplay: (v: number) => v, full: (v: number) => `$${v}`, compact: (v: number) => `$${v}` },
    dataset: { assets: {} } as unknown as ChartProps['dataset'],
    manifest: { assets: {} } as unknown as ChartProps['manifest'],
    theme: chartTheme,
    ...over,
  }
}
