import { renderToString } from 'react-dom/server'
import type { Component } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { lazyTab } from './TabBoundary'

// Server rendering knows no error boundary, so the class is driven by hand; e2e/tab-gates.spec.ts drives it in a browser.
type Boundary = Component<object, { failed: boolean; Screen: unknown }> & { retry(): void }
interface BoundaryClass {
  new (props: object): Boundary
  getDerivedStateFromError(error: unknown): { failed: boolean }
}

describe('a tab whose code cannot be loaded', () => {
  it('says so in its own place and asks for the file again on retry', () => {
    const Tab = lazyTab(async () => () => null) as unknown as BoundaryClass
    const tab = new Tab({})
    const first = tab.state.Screen
    tab.setState = vi.fn((next: object) => {
      tab.state = { ...tab.state, ...next }
    }) as never
    tab.setState(Tab.getDerivedStateFromError(new TypeError('Failed to fetch dynamically imported module')))
    const said = renderToString(tab.render())
    expect(said).toContain('role="alert"')
    expect(said).toContain('다른 탭은 그대로 쓸 수 있습니다')
    tab.retry()
    expect(tab.state.failed).toBe(false)
    expect(tab.state.Screen).not.toBe(first)
  })
})
