// A tab whose code did not arrive, or that threw while drawing, is that tab's own failure. Without this the error takes the
// whole app down, and with it the halt button and the warnings that are drawn on every tab.

import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react'

/**
 * A tab loaded on its first visit. A failed download is asked for once more on 다시 시도; after an upgrade the file an open
 * page asks for is gone for good, so 새로 고침 is offered beside it.
 */
export function lazyTab<P extends object>(load: () => Promise<ComponentType<P>>): ComponentType<P> {
  const make = () => lazy(async () => ({ default: await load() })) as unknown as ComponentType<P>
  const first = make()

  return class LazyTab extends Component<P, { failed: boolean; Screen: ComponentType<P> }> {
    state = { failed: false, Screen: first }

    static getDerivedStateFromError(): { failed: boolean } {
      return { failed: true }
    }

    // React keeps a failed import, so trying again needs a new lazy component.
    retry = (): void => this.setState({ failed: false, Screen: make() })

    render(): ReactNode {
      if (this.state.failed) return <TabFailed onRetry={this.retry} />
      const { Screen } = this.state
      return (
        <Suspense fallback={<div className="splash" role="status">화면을 불러오는 중입니다.</div>}>
          <Screen {...this.props} />
        </Suspense>
      )
    }
  }
}

export function TabFailed({ onRetry }: { onRetry(): void }) {
  return (
    <div className="splash" role="alert" data-testid="tab-load-error">
      <p>이 화면을 불러오지 못했습니다. 다른 탭은 그대로 쓸 수 있습니다.</p>
      <button type="button" className="btn" onClick={onRetry}>
        다시 시도
      </button>
      <button type="button" className="btn btn--quiet" onClick={() => location.reload()}>
        새로 고침
      </button>
    </div>
  )
}
