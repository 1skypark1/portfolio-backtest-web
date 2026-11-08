// The share link that is waiting when the lab opens is applied once, by the store's own start (not by effect order).

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { encodeShareHash } from './config'
import { defaultState } from './defaults'
import { configFrom, StoreProvider, useStore } from './store'

function Name() {
  const { state } = useStore()
  return <p>{state.portfolios[0]!.name}</p>
}

const assets = new Set(defaultState().portfolios.flatMap((p) => p.assets.map((a) => a.id)))
const config = configFrom(defaultState())
const link = encodeShareHash({ ...config, portfolios: config.portfolios.map((p, i) => (i === 0 ? { ...p, name: '공유받은 구성' } : p)) })

describe('StoreProvider share', () => {
  it('starts from the share link that was waiting', () => {
    const html = renderToString(
      <StoreProvider knownAssets={assets} share={{ hash: link, seq: 1 }}>
        <Name />
      </StoreProvider>,
    )
    expect(html).toContain('공유받은 구성')
  })

  it('starts from saved or default state without one', () => {
    const html = renderToString(
      <StoreProvider knownAssets={assets}>
        <Name />
      </StoreProvider>,
    )
    expect(html).not.toContain('공유받은 구성')
  })
})
