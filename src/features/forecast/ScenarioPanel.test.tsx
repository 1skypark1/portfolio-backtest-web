// What the wide screen's scenario comparison says when it cannot be computed.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ChartTheme } from '../../lib/theme'
import { screenText } from '../../test-support/screenText'
import { ScenarioPanel } from './ScenarioPanel'

const shown = (error: string): string =>
  screenText(renderToString(<ScenarioPanel view={{ last: null, error, stale: false, none: false }} unit="real" theme={{} as ChartTheme} baseBlocked={false} searchFailed={false} />))

describe('a failed comparison on the wide screen', () => {
  it('is said without what a browser added', () => {
    expect(shown('계산 워커를 시작하지 못했습니다. (Load failed)')).toContain('계산 워커를 시작하지 못했습니다.')
    expect(shown('계산 워커를 시작하지 못했습니다. (Load failed)')).not.toContain('Load failed')
    expect(shown('Failed to fetch')).toContain('계산하지 못했습니다. 페이지를 새로 고쳐 주세요.')
    expect(shown('Failed to fetch')).not.toContain('Failed to fetch')
  })
})
