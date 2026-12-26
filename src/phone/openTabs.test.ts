import { describe, expect, it } from 'vitest'
import { openTabsText } from './openTabs'

const none = { market: false, lab: false, forecast: false }

describe('openTabsText', () => {
  it('says nothing when no tab holds what it needs', () => {
    expect(openTabsText(none)).toBeNull()
  })

  it('names only the tabs that hold their data now', () => {
    expect(openTabsText({ ...none, market: true })).toBe('시장은 연결 없이도 볼 수 있습니다.')
    expect(openTabsText({ ...none, lab: true })).toBe('백테스트는 연결 없이도 볼 수 있습니다.')
    expect(openTabsText({ ...none, forecast: true })).toBe('전망은 연결 없이도 볼 수 있습니다.')
    expect(openTabsText({ ...none, market: true, lab: true })).toBe('시장과 백테스트는 연결 없이도 볼 수 있습니다.')
    expect(openTabsText({ ...none, lab: true, forecast: true })).toBe('백테스트와 전망은 연결 없이도 볼 수 있습니다.')
    expect(openTabsText({ market: true, lab: true, forecast: true })).toBe('시장, 백테스트, 전망은 연결 없이도 볼 수 있습니다.')
  })
})
