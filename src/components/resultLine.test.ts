import { describe, expect, it } from 'vitest'
import { placeWordsIn } from '../test-support/screenText'
import { EDITOR_TAB_LABEL, EXCLUDED_TABLE_NOTE, REASON_IS_ON_THE_CARD, excludedSegment } from './resultLine'

describe('where a failed portfolio\'s reason is read (#60)', () => {
  it('points at the editor by the name its tab shows, not by a position', () => {
    expect(EDITOR_TAB_LABEL).toBe('구성')
    expect(REASON_IS_ON_THE_CARD).toBe('이유는 “구성”의 포트폴리오 카드에 있습니다.')
    for (const sentence of [REASON_IS_ON_THE_CARD, EXCLUDED_TABLE_NOTE, excludedSegment(['A'])]) expect(placeWordsIn(sentence)).toEqual([])
  })

  it('names the excluded portfolios once and gives no reason', () => {
    expect(excludedSegment(['A', 'B'])).toBe('제외 2개: A, B. 이유는 “구성”의 포트폴리오 카드에 있습니다.')
    expect(excludedSegment(['A'])).toBe('제외 1개: A. 이유는 “구성”의 포트폴리오 카드에 있습니다.')
  })

  it('says under the metrics table where the reason is, without repeating the names or the line\'s sentence', () => {
    expect(EXCLUDED_TABLE_NOTE).toBe('비교에서 제외된 포트폴리오의 이유는 “구성”의 포트폴리오 카드에 있습니다.')
    expect(EXCLUDED_TABLE_NOTE).not.toBe(REASON_IS_ON_THE_CARD)
  })
})
