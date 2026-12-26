import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'

describe('the shared phone pieces', () => {
  it('writes the big number with its name and note', () => {
    const html = renderToString(<BigNumber label="평가액" value="$1.00" note="₩1,300" />)
    for (const text of ['평가액', '$1.00', '₩1,300']) expect(html).toContain(text)
  })

  it('makes a row a button only when it opens something', () => {
    const html = renderToString(
      <CardList label="목록">
        <CardRow title="열기" onOpen={() => {}} />
        <CardRow title="장부" value="정상" />
      </CardList>,
    )
    expect(html.match(/<button/g)).toHaveLength(1)
    expect(html).toContain('정상')
  })
})
