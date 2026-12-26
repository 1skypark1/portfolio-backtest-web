// The portfolio rack: up to eight cards, each with its own live result, so an edit shows its effect right where it is made.

import { memo, useId, useMemo } from 'react'
import type { AssetMeta } from '../data/types'
import { boundsHint, countBounds, targetPct } from '../lib/bounds'
import { pct, signedPct, weightText } from '../lib/format'
import { ruleHasBand, ruleLabel } from '../lib/rules'
import { assetColorVar, seriesColorVar } from '../lib/palette'
import { BUILTIN_PRESETS, newId } from '../state/defaults'
import { useStore } from '../state/store'
import { MAX_PORTFOLIOS } from '../state/types'
import type { Action, PortfolioDraft, PresetDefinition } from '../state/types'
import { isWeightValid, totalWeight } from '../state/weights'
import { ASSET_SEARCH_PLACEHOLDER, AssetSearch } from './AssetSearch'
import { NumberField, StatusIcon } from './controls'
import { RuleEditor } from './RebalanceControls'
import { useRun } from './RunContext'
import { ScaleSlider, WeightBar } from './WeightBar'
import type { RebalanceRule } from '../engine/types'

const BLANK = 'blank'

// The name the add-portfolio select shows when closed, and the empty-list note names it, so the two are one string.
const ADD_PORTFOLIO_LABEL = '포트폴리오 추가'
const BLANK_PORTFOLIO_LABEL = '빈 포트폴리오'

/** A preset select that resets after each pick, because it is an action rather than a value. */
function PresetSelect({ label, onPick, offerBlank, testId }: { label: string; onPick(preset: PresetDefinition | null): void; offerBlank?: boolean; testId?: string }) {
  const { state } = useStore()
  const id = useId()
  return (
    <div className="preset-select">
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <select
        id={id}
        className="select"
        value=""
        data-testid={testId}
        onChange={(e) => {
          const value = e.currentTarget.value
          if (value === BLANK) onPick(null)
          else if (value.startsWith('b:')) onPick(BUILTIN_PRESETS[Number(value.slice(2))]!)
          else if (value.startsWith('c:')) {
            const preset = state.customPresets.find((p) => p.id === value.slice(2))
            if (preset) onPick(preset)
          }
        }}
      >
        <option value="">{label}</option>
        {offerBlank ? <option value={BLANK}>{BLANK_PORTFOLIO_LABEL}</option> : null}
        <optgroup label="기본 프리셋">
          {BUILTIN_PRESETS.map((preset, index) => (
            <option key={preset.name} value={`b:${index}`}>
              {preset.name}
            </option>
          ))}
        </optgroup>
        {state.customPresets.length > 0 ? (
          <optgroup label="내 프리셋">
            {state.customPresets.map((preset) => (
              <option key={preset.id} value={`c:${preset.id}`}>
                {preset.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
    </div>
  )
}

/**
 * Optional min/max weight per asset, in absolute percent of the portfolio (Q3). They move the rebalance trigger of the
 * `band` and `composite` rules only; under any other rule the engine ignores them and warns `bounds_unused`.
 */
function BoundsEditor({ portfolio, effectiveRule, tickerOf, dispatch }: { portfolio: PortfolioDraft; effectiveRule: RebalanceRule; tickerOf(assetId: string): string; dispatch(action: Action): void }) {
  const { assets, bounds } = portfolio
  const total = totalWeight(assets)
  const count = countBounds(bounds)
  const used = ruleHasBand(effectiveRule)
  return (
    <details className="bounds" data-testid="bounds-editor">
      <summary>
        종목별 상하한 (선택){count > 0 ? <span className="bounds__count"> · {count}개 설정</span> : null}
      </summary>
      <div className="bounds__body">
        <p className="note">포트폴리오 안의 절대 비중(%)입니다. 비중이 이 범위를 벗어나면 목표 비중으로 되돌립니다. 비워 둔 쪽은 리밸런싱의 허용범위(±%p)를 씁니다.</p>
        {!used ? (
          <p className="note bounds__hint" role="status" data-testid="bounds-unused">
            <StatusIcon kind="warning" />
            <span>지금 리밸런싱 규칙({ruleLabel(effectiveRule)})은 상하한을 쓰지 않습니다. {count > 0 ? '입력한 상하한은 계산에 반영되지 않습니다. ' : ''}밴드나 복합 규칙을 고르면 적용됩니다.</span>
          </p>
        ) : null}
        {assets.length === 0 ? <p className="note">종목을 추가하면 입력할 수 있습니다.</p> : null}
        <ul className="bounds__rows">
          {assets.map((asset) => {
            const own = bounds?.[asset.id]
            const hint = boundsHint(asset.weight, total, own)
            const ticker = tickerOf(asset.id)
            const set = (side: 'minPct' | 'maxPct') => ({
              value: own?.[side] ?? null,
              onCommit: (value: number) => dispatch({ type: 'setBound', id: portfolio.id, assetId: asset.id, side, value }),
              onClear: () => dispatch({ type: 'setBound', id: portfolio.id, assetId: asset.id, side, value: undefined }),
            })
            return (
              <li key={asset.id} className="bounds__row" data-testid="bounds-row" data-asset-id={asset.id}>
                <span className="bounds__asset">
                  {ticker} <small>목표 {weightText(targetPct(asset.weight, total))}%</small>
                </span>
                <NumberField label={`${ticker} 하한`} max={100} decimals={2} suffix="%" placeholder="하한" testId="bound-min" {...set('minPct')} />
                <NumberField label={`${ticker} 상한`} max={100} decimals={2} suffix="%" placeholder="상한" testId="bound-max" {...set('maxPct')} />
                {hint ? (
                  <p className="field__problem bounds__problem" role="status" data-testid="bounds-hint">
                    {hint}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      </div>
    </details>
  )
}

interface CardProps {
  portfolio: PortfolioDraft
  active: boolean
  hidden: boolean
  collapsed: boolean
  canDuplicate: boolean
  commonRule: RebalanceRule
  selectable: readonly AssetMeta[]
  assets: Record<string, AssetMeta>
  dispatch(action: Action): void
  /** Live numbers, or the reason there are none. */
  cagr: number | null
  mdd: number | null
  problem: string | null
}

/** Memoized on plain props: dragging one slider must not re-render the seven other cards. */
const PortfolioCard = memo(function PortfolioCard({ portfolio, active, hidden, collapsed, canDuplicate, commonRule, selectable, assets, dispatch, cagr, mdd, problem }: CardProps) {
  const id = portfolio.id
  const valid = isWeightValid(portfolio.assets)
  const total = totalWeight(portfolio.assets)
  const held = useMemo(() => new Set(portfolio.assets.map((a) => a.id)), [portfolio.assets])
  const tickerOf = (assetId: string): string => assets[assetId]?.ticker ?? assetId
  const nameId = useId()

  return (
    <article
      className={active ? 'plate card card--active' : 'plate card'}
      data-testid="portfolio-card"
      data-portfolio-id={id}
      onFocusCapture={() => dispatch({ type: 'setActive', id })}
      onPointerDownCapture={() => dispatch({ type: 'setActive', id })}
    >
      <header className="card__head">
        <label className="series-toggle" title={hidden ? '그래프에 표시' : '그래프에서 숨기기'}>
          <input type="checkbox" checked={!hidden} aria-label={`${portfolio.name} 그래프에 표시`} onChange={() => dispatch({ type: 'toggleHidden', id })} />
          <span className="series-toggle__mark" style={{ '--mark': seriesColorVar(portfolio.colorSlot) } as React.CSSProperties} aria-hidden="true" />
        </label>
        <div className="card__name">
          <label htmlFor={nameId} className="visually-hidden">
            포트폴리오 이름
          </label>
          <input id={nameId} className="card__name-input" value={portfolio.name} maxLength={120} data-testid="portfolio-name" onChange={(e) => dispatch({ type: 'renamePortfolio', id, name: e.currentTarget.value })} onBlur={(e) => { if (e.currentTarget.value.trim() === '') dispatch({ type: 'restoreAutoName', id }) }} />
        </div>
        <dl className="card__live" data-testid="card-live">
          <div>
            <dt>CAGR</dt>
            <dd>{cagr === null ? '제외' : signedPct(cagr)}</dd>
          </div>
          <div>
            <dt>MDD</dt>
            <dd>{mdd === null ? '제외' : pct(mdd)}</dd>
          </div>
        </dl>
      </header>

      <WeightBar assets={portfolio.assets} label={portfolio.name} tickerOf={tickerOf} showKey={collapsed} />

      {problem ? (
        <p className="card__problem" role="status" data-testid="card-problem">
          <StatusIcon kind="critical" />
          <span>{problem}</span>
        </p>
      ) : null}

      {collapsed ? null : (
        <div className="card__body">
          {portfolio.assets.length === 0 ? <p className="note">“{ASSET_SEARCH_PLACEHOLDER}” 칸에서 종목을 추가하세요.</p> : null}
          <ul className="asset-rows">
            {portfolio.assets.map((asset) => {
              const meta = assets[asset.id]
              return (
                <li key={asset.id} className="asset-row" data-testid="asset-row" data-asset-id={asset.id}>
                  <span className="asset-swatch" style={{ background: assetColorVar(asset.id) }} aria-hidden="true" />
                  <div className="asset-row__picker">
                    <select
                      className="asset-row__select"
                      value={asset.id}
                      aria-label={`${tickerOf(asset.id)} 종목 바꾸기`}
                      title={meta?.nameKo ?? asset.id}
                      data-testid="asset-swap"
                      onChange={(e) => dispatch({ type: 'swapAsset', id, assetId: asset.id, nextAssetId: e.currentTarget.value })}
                    >
                      {meta ? null : <option value={asset.id}>{asset.id}</option>}
                      {selectable.map((option) => (
                        <option key={option.id} value={option.id} disabled={option.id !== asset.id && held.has(option.id)}>
                          {option.id === option.ticker ? option.ticker : option.nameKo}
                        </option>
                      ))}
                    </select>
                  </div>
                  <ScaleSlider value={asset.weight} assetId={asset.id} label={`${tickerOf(asset.id)} 비중`} testId="weight-slider" onChange={(weight) => dispatch({ type: 'setWeight', id, assetId: asset.id, weight })} />
                  <NumberField className="asset-row__weight" label={`${tickerOf(asset.id)} 비중`} hideLabel value={asset.weight} max={100} decimals={2} suffix="%" testId="weight-input" onCommit={(weight) => dispatch({ type: 'setWeight', id, assetId: asset.id, weight })} />
                  <button type="button" className="icon-btn" aria-label={`${tickerOf(asset.id)} 빼기`} onClick={() => dispatch({ type: 'removeAsset', id, assetId: asset.id })}>
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </button>
                </li>
              )
            })}
          </ul>

          <AssetSearch assets={selectable} excluded={held} onPick={(assetId) => dispatch({ type: 'addAsset', id, assetId })} testId="asset-search" />

          <div className={valid ? 'card__total' : 'card__total card__total--bad'} data-testid="weight-total">
            <StatusIcon kind={valid ? 'good' : 'critical'} />
            <span className="card__total-text">
              합계 <strong>{weightText(total)}%</strong>
              {valid ? '' : total > 100 ? `, ${weightText(total - 100)}%p 초과` : `, ${weightText(100 - total)}%p 부족`}
            </span>
            {valid || portfolio.assets.length === 0 ? null : (
              <button type="button" className="btn btn--strong" data-testid="fill-remainder" onClick={() => dispatch({ type: 'fillRemainder', id })}>
                남은 비중 맞추기
              </button>
            )}
          </div>

          <RuleEditor rule={portfolio.rebalance} inheritedRule={commonRule} label="이 포트폴리오의 리밸런싱" onChange={(rule) => dispatch({ type: 'setPortfolioRule', id, rule })} />
          <BoundsEditor portfolio={portfolio} effectiveRule={portfolio.rebalance ?? commonRule} tickerOf={tickerOf} dispatch={dispatch} />
        </div>
      )}

      <footer className="card__actions">
        <button type="button" className="btn btn--quiet" aria-expanded={!collapsed} onClick={() => dispatch({ type: 'toggleCollapsed', id })}>
          {collapsed ? '펼치기' : '접기'}
        </button>
        <PresetSelect label="프리셋 불러오기" onPick={(preset) => preset && dispatch({ type: 'applyPreset', id, preset })} />
        <span className="card__actions-gap" />
        <button type="button" className="btn btn--quiet" onClick={() => dispatch({ type: 'savePreset', id, presetId: newId('c') })}>
          내 프리셋으로 저장
        </button>
        <button type="button" className="btn btn--quiet" disabled={!canDuplicate} data-testid="duplicate-portfolio" onClick={() => dispatch({ type: 'duplicatePortfolio', id, newId: newId('p') })}>
          복제
        </button>
        <button type="button" className="btn btn--quiet btn--danger" data-testid="delete-portfolio" onClick={() => dispatch({ type: 'removePortfolio', id })}>
          삭제
        </button>
      </footer>
    </article>
  )
})

export function PortfolioEditor() {
  const { state, dispatch } = useStore()
  const { view, data } = useRun()
  const { portfolios, ui, settings, customPresets } = state
  const assets = data.manifest.assets
  const selectable = useMemo(() => Object.values(assets).filter((a) => a.selectable), [assets])
  const full = portfolios.length >= MAX_PORTFOLIOS

  const resultById = useMemo(() => new Map(view.results.map((r) => [r.portfolioId, r])), [view.results])
  const failureById = useMemo(() => new Map(view.failures.map((f) => [f.portfolioId, f])), [view.failures])

  return (
    <section className="rack" aria-labelledby="rack-title">
      <header className="rack__head">
        <h2 className="section-title" id="rack-title">
          포트폴리오 <span className="section-title__count">{portfolios.length}/{MAX_PORTFOLIOS}</span>
        </h2>
        <div className="rack__add">
          <PresetSelect label={full ? `${MAX_PORTFOLIOS}개까지 비교할 수 있습니다` : ADD_PORTFOLIO_LABEL} offerBlank testId="add-portfolio" onPick={(preset) => (full ? undefined : dispatch(preset ? { type: 'addPortfolio', id: newId('p'), preset } : { type: 'addPortfolio', id: newId('p') }))} />
        </div>
      </header>

      {portfolios.length === 0 ? (
        <div className="plate rack__empty">
          <p>비교할 포트폴리오가 없습니다. “{ADD_PORTFOLIO_LABEL}”에서 프리셋을 고르거나 “{BLANK_PORTFOLIO_LABEL}”를 고르세요.</p>
        </div>
      ) : null}

      <div className="rack__grid">
        {portfolios.map((portfolio) => {
          const result = resultById.get(portfolio.id)
          return (
            <PortfolioCard
              key={portfolio.id}
              portfolio={portfolio}
              active={ui.activePortfolioId === portfolio.id}
              hidden={ui.hiddenPortfolioIds.includes(portfolio.id)}
              collapsed={ui.collapsedPortfolioIds.includes(portfolio.id)}
              canDuplicate={!full}
              commonRule={settings.rebalance}
              selectable={selectable}
              assets={assets}
              dispatch={dispatch}
              cagr={result?.metrics.cagr ?? null}
              mdd={result?.metrics.mdd ?? null}
              problem={failureById.get(portfolio.id)?.message ?? null}
            />
          )
        })}
      </div>

      {customPresets.length > 0 ? (
        <details className="my-presets">
          <summary>내 프리셋 {customPresets.length}개</summary>
          <p className="note">고쳐서 같은 이름으로 다시 저장하면 덮어씁니다.</p>
          <ul>
            {customPresets.map((preset) => (
              <li key={preset.id}>
                <span>{preset.name}</span>
                <button type="button" className="btn btn--quiet btn--destroy" onClick={() => dispatch({ type: 'deletePreset', presetId: preset.id })}>
                  삭제
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}
