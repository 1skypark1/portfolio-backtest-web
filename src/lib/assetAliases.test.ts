import { describe, expect, it } from 'vitest'
import { assetMatches } from '../components/AssetSearch'
import type { AssetMeta } from '../data/types'
import { aliasesOf, normalizeSearch } from './assetAliases'

function meta(id: string, nameKo: string): AssetMeta {
  return { id, ticker: id, nameKo, displayName: nameKo, index: '', productType: 'ETF', selectable: true } as unknown as AssetMeta
}

describe('asset search words', () => {
  it('meets "s&p 500" and "에스앤피" with the same assets', () => {
    expect(normalizeSearch('S&P 500')).toBe(normalizeSearch('s&p500'))
    expect(assetMatches(meta('SPY', 'SPDR S&P 500 ETF 트러스트'), '에스앤피')).toBe(true)
    expect(assetMatches(meta('VOO', '뱅가드 S&P 500 ETF'), '에스앤피 500')).toBe(true)
  })

  it('finds the Nasdaq funds by 나스닥, including the ones whose Korean name lacks it', () => {
    expect(assetMatches(meta('QQQ', '인베스코 QQQ 트러스트'), '나스닥')).toBe(true)
    expect(assetMatches(meta('QLD', '프로셰어즈 울트라 QQQ'), '나스닥')).toBe(true)
  })

  it('does not match an unrelated asset', () => {
    expect(assetMatches(meta('GLDM', 'SPDR 골드 미니셰어즈'), '나스닥')).toBe(false)
    expect(assetMatches(meta('GLDM', 'SPDR 골드 미니셰어즈'), 'S&P')).toBe(false)
    expect(aliasesOf('UNKNOWN')).toEqual([])
  })
})
