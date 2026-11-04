import { describe, expect, it } from 'vitest'
import { runErrorHint } from './RunStatus'

describe('runErrorHint', () => {
  it('points at the previous result only when there is one on screen', () => {
    expect(runErrorHint(true)).toContain('이전 결과입니다')
    expect(runErrorHint(false)).not.toContain('이전 결과입니다')
    expect(runErrorHint(false)).toContain('보여 줄 결과가 없습니다')
  })
})
