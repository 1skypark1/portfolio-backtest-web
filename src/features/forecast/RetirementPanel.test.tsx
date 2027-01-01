// What the wide screen's retirement panel says when the search fails.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ChartTheme } from '../../lib/theme'
import { screenText } from '../../test-support/screenText'
import { RetirementPanel } from './RetirementPanel'

const shown = (error: string): string => screenText(renderToString(<RetirementPanel search={{ state: 'failed', last: null, message: error }} theme={{} as ChartTheme} />)).trim()

describe('a failed search on the wide screen', () => {
  it('is said without what a browser added', () => {
    expect(shown('계산 워커를 시작하지 못했습니다. (Load failed)')).toBe('계산 워커를 시작하지 못했습니다.')
    expect(shown('Failed to fetch')).toBe('계산하지 못했습니다. 페이지를 새로 고쳐 주세요.')
  })
})
