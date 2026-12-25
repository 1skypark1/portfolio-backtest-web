// What Home and the account import of the forecast both say about a halt (issue #139): the words are in one place.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { haltedByText } from './labels'
import { HaltCodes } from './parts'

describe('who halted', () => {
  it('names the side, and keeps a value it has no word for', () => {
    expect(haltedByText('owner-phone')).toBe('폰')
    expect(haltedByText('system')).toBe('시스템')
    expect(haltedByText('someone-new')).toBe('someone-new')
    expect(haltedByText(null)).toBe('알 수 없음')
  })
})

describe('the halt codes', () => {
  it('lists each code with its words, and a code without words as itself', () => {
    const html = renderToString(<HaltCodes codes={['OWNER_HALT', 'NEW_CODE']} className="list" />)
    expect(html.replace(/<!-- -->/g, '')).toBe('<ul class="list"><li><code>OWNER_HALT</code> — 폰이나 Mac에서 정지함</li><li><code>NEW_CODE</code> </li></ul>')
  })
})
