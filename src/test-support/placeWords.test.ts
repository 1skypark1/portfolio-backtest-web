// No sentence the app shows points at a place on the screen (#49, on top of #44, #46, #47). From 1440 the cards sit in two columns,
// so "the box below" can be wrong; a sentence names what it points at by its visible title, button or label instead
// (docs/design/screen-structure.md, "설명과 사실·경고의 구분").
//
// The scan reads every source file under src/ that is not a test or a test helper, drops the comments, and fails on a place word in what is
// left. What is left is the words the screens show, since the code itself has no Korean outside its strings and JSX text. A place word that
// has to stay is listed in KEPT with the reason; a KEPT entry that no longer matches anything fails too, so the list cannot go stale.

import { describe, expect, it } from 'vitest'
import { placeWordsIn } from './screenText'

const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}', '!/src/test-support/**'], { query: '?raw', import: 'default', eager: true })

/** The place words that stay, each with the line it is on (a snippet of it) and why it is not a pointer at another element. */
const KEPT: readonly { file: string; snippet: string; reason: string }[] = [
  {
    file: '/src/components/charts/RiskReturnChart.tsx',
    snippet: '왼쪽 위일수록',
    reason: 'the direction on the chart\'s own axes (low volatility, high CAGR), the way a reader reads a scatter plot; it points at no other element',
  },
  {
    file: '/src/features/market/MarketSummary.tsx',
    snippet: '왼쪽 끝이 저점',
    reason: 'which end of the 52-week scale is the low and which is the high; the scale\'s own direction, not a place on the screen',
  },
]

/** The source with its comments blanked out, line numbers kept. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/[^\n]*/g, (_m, before: string) => before)
}

function found(): { file: string; line: number; text: string; words: string[] }[] {
  const out: { file: string; line: number; text: string; words: string[] }[] = []
  for (const [file, source] of Object.entries(sources)) {
    withoutComments(source)
      .split('\n')
      .forEach((text, i) => {
        const words = placeWordsIn(text)
        if (words.length > 0) out.push({ file, line: i + 1, text: text.trim(), words })
      })
  }
  return out
}

describe('place words', () => {
  it('matches the words that point at a place and not the words that only contain them', () => {
    for (const text of ['아래 기간 버튼은 확대만 합니다.', '위쪽 안내에서 확인하세요.', '위에서 고르면', '위의 안내대로', '위 목록에서', '이 목록', '왼쪽 위일수록', '오른쪽 선은', '(왼쪽 저점, 오른쪽 고점)']) {
      expect(placeWordsIn(text), text).not.toEqual([])
    }
    for (const text of ['허용범위 이탈', '범위 안', '52주 위치', '아래로 이탈', '위험은 작고', '순위 기준', '높은 순위']) {
      expect(placeWordsIn(text), text).toEqual([])
    }
  })

  it('scans the sources it means to', () => {
    const files = Object.keys(sources)
    expect(files.length).toBeGreaterThan(50)
    expect(files).toContain('/src/features/account/RebalanceScreen.tsx')
    expect(files).toContain('/src/components/ReliabilityPanel.tsx')
    expect(files.filter((f) => /\.test\./.test(f) || f.startsWith('/src/test-support/'))).toEqual([])
  })

  it('finds no place word in the words the screens show, except the ones listed in KEPT', () => {
    const left = found().filter((hit) => !KEPT.some((kept) => kept.file === hit.file && hit.text.includes(kept.snippet)))
    expect(left.map((hit) => `${hit.file}:${hit.line}: ${hit.words.join(', ')}: ${hit.text.slice(0, 120)}`)).toEqual([])
  })

  it('keeps no entry in KEPT that matches nothing any more', () => {
    const hits = found()
    for (const kept of KEPT) expect(hits.some((hit) => hit.file === kept.file && hit.text.includes(kept.snippet)), `${kept.file}: ${kept.snippet}`).toBe(true)
  })
})
