// Adds an asset by ticker, Korean name, English name or index. A combobox, because the list is short enough to browse
// and specific enough to search.

import { useId, useMemo, useRef, useState } from 'react'
import type { AssetMeta } from '../data/types'
import { aliasesOf, normalizeSearch } from '../lib/assetAliases'
import { assetColorVar } from '../lib/palette'

export function assetMatches(meta: AssetMeta, query: string): boolean {
  const needle = normalizeSearch(query)
  if (needle === '') return query.trim() === ''
  return [meta.id, meta.ticker, meta.nameKo, meta.displayName, meta.index, meta.productType, ...aliasesOf(meta.id)].some((text) => normalizeSearch(text).includes(needle))
}

/** What the search box shows while it is empty; the empty-portfolio note names the box by it. */
export const ASSET_SEARCH_PLACEHOLDER = '종목 추가: 티커, 이름, 지수로 검색'

interface AssetSearchProps {
  assets: readonly AssetMeta[]
  excluded: ReadonlySet<string>
  onPick(assetId: string): void
  testId?: string
}

export function AssetSearch({ assets, excluded, onPick, testId }: AssetSearchProps) {
  const listId = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  const matches = useMemo(() => assets.filter((meta) => !excluded.has(meta.id) && assetMatches(meta, query)), [assets, excluded, query])
  const safeCursor = Math.min(cursor, Math.max(matches.length - 1, 0))

  const pick = (assetId: string): void => {
    onPick(assetId)
    setQuery('')
    setCursor(0)
    setOpen(false)
    input.current?.focus()
  }

  return (
    <div className="asset-search">
      <input
        ref={input}
        className="asset-search__input"
        type="search"
        role="combobox"
        placeholder={ASSET_SEARCH_PLACEHOLDER}
        aria-label="종목 검색"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && matches[safeCursor] ? `${listId}-${matches[safeCursor].id}` : undefined}
        autoComplete="off"
        data-testid={testId}
        value={query}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          setQuery(e.currentTarget.value)
          setCursor(0)
          setOpen(true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
            setCursor(Math.min(safeCursor + 1, matches.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setCursor(Math.max(safeCursor - 1, 0))
          } else if (e.key === 'Enter' && open && matches[safeCursor]) {
            e.preventDefault()
            pick(matches[safeCursor].id)
          } else if (e.key === 'Escape') {
            setOpen(false)
          }
        }}
      />
      {open ? (
        <ul className="asset-search__list" id={listId} role="listbox" aria-label="검색 결과">
          {matches.length === 0 ? <li className="asset-search__empty">맞는 종목이 없습니다. 이미 담긴 종목은 목록에서 빠집니다.</li> : null}
          {matches.map((meta, index) => (
            <li
              key={meta.id}
              id={`${listId}-${meta.id}`}
              role="option"
              aria-selected={index === safeCursor}
              className={index === safeCursor ? 'asset-search__option asset-search__option--on' : 'asset-search__option'}
              onMouseEnter={() => setCursor(index)}
              // Mouse down, not click: the input's blur would close the list first.
              onMouseDown={(e) => {
                e.preventDefault()
                pick(meta.id)
              }}
            >
              <span className="asset-swatch" style={{ background: assetColorVar(meta.id) }} aria-hidden="true" />
              <span className="asset-search__ticker">{meta.ticker}</span>
              <span className="asset-search__name">{meta.nameKo}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
