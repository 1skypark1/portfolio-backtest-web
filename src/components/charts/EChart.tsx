// Thin ECharts wrapper. Loaded through React.lazy by ChartFrame, so the library stays out of the main chunk.

import { useEffect, useRef } from 'react'
import type { EChartsOption } from 'echarts'
import { echarts } from '../../lib/echarts'

export type EChartInstance = ReturnType<typeof echarts.init>
export type EChartEvents = Record<string, (params: unknown) => void>

export interface EChartProps {
  option: EChartsOption
  /** `series` is replaced rather than merged, so a removed portfolio really leaves the chart. */
  onEvents?: EChartEvents
  onReady?: (instance: EChartInstance | null) => void
  ariaLabel: string
}

export default function EChart({ option, onEvents, onReady, ariaLabel }: EChartProps) {
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<EChartInstance | null>(null)
  const notifyReady = useRef(onReady)
  notifyReady.current = onReady

  useEffect(() => {
    const element = host.current
    if (!element) return
    const instance = echarts.init(element, undefined, { renderer: 'canvas' })
    chart.current = instance
    notifyReady.current?.(instance)
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (rect && (rect.width === 0 || rect.height === 0)) return
      if (element.clientWidth === 0 || element.clientHeight === 0) return
      instance.resize()
    })
    observer.observe(element)
    // ECharts cancels every wheel event over a grid with an inside dataZoom, even one set to zoom only with Ctrl, which
    // traps page scrolling on the chart. A plain wheel is the page's, so it never reaches ECharts. A trackpad pinch
    // arrives as Ctrl+wheel and still zooms.
    const passPlainWheel = (event: Event): void => {
      if (!(event as WheelEvent).ctrlKey) event.stopPropagation()
    }
    const wheelEvents = ['wheel', 'mousewheel']
    for (const name of wheelEvents) element.addEventListener(name, passPlainWheel, { capture: true, passive: true })
    return () => {
      for (const name of wheelEvents) element.removeEventListener(name, passPlainWheel, { capture: true })
      observer.disconnect()
      notifyReady.current?.(null)
      chart.current = null
      instance.dispose()
    }
  }, [])

  useEffect(() => {
    // An option without a slider has to remove the old one: a plain merge keeps it, drawn over the axis labels.
    chart.current?.setOption(option, { replaceMerge: option.dataZoom ? ['series'] : ['series', 'dataZoom'], lazyUpdate: true })
  }, [option])

  useEffect(() => {
    const instance = chart.current
    if (!instance || !onEvents) return
    const entries = Object.entries(onEvents)
    for (const [name, handler] of entries) instance.on(name, handler)
    return () => {
      // The instance effect above cleans up first on unmount, and a disposed instance has nothing to detach.
      if (instance.isDisposed()) return
      for (const [name, handler] of entries) instance.off(name, handler)
    }
  }, [onEvents])

  return <div ref={host} className="echart" role="img" aria-label={ariaLabel} />
}
