// The 시장 tab: one row per market asset with the latest close, its 기준일 and the 1D and YTD price returns. The numbers
// come from the pure summary in src/lib/market.ts; this file only draws them. Plain facts: no signals, no advice.

import { useEffect, useMemo, useState } from 'react'
import '../account/account.css'
import './market.css'
import { loadMarket, type MarketLoad } from '../../data/loadMarket'
import { plain, signedPct, tone } from '../../lib/format'
import { marketStaleness, summarizeMarketAsset, type MarketRow } from '../../lib/market'

const UPDATE_COMMAND = '.venv/bin/python scripts/update_data.py --incremental'

/** Today as the screen counts it: the UTC date, like the freshness line of the lab, so the viewer's time zone cannot move a day. */
const utcToday = () => new Date().toISOString().slice(0, 10)

export function MarketScreen({ load = () => loadMarket() }: { load?: () => Promise<MarketLoad> }) {
  const [state, setState] = useState<MarketLoad | null>(null)
  useEffect(() => {
    let current = true
    void load().then((result) => {
      if (current) setState(result)
    })
    return () => {
      current = false
    }
    // Opened once per visit to the tab: the tab is unmounted when another one is chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return <MarketView state={state} />
}

/** The screen for one load state. Separate from the fetching so every state can be rendered without a network. */
export function MarketView({ state, today = utcToday() }: { state: MarketLoad | null; today?: string }) {
  const rows = useMemo(() => (state?.status === 'ready' ? state.file.assets.map(summarizeMarketAsset) : []), [state])
  const stale = state?.status === 'ready' ? marketStaleness(state.file, today) : null
  return (
    <div className="acct mkt" data-testid="market">
      <div className="acct__in">
        <h1 className="acct-h1">시장</h1>
        {stale === null ? null : (
          <p className="mkt__stale" role="status" data-testid="market-stale">
            {`가장 최근 기준일 ${stale.asOf}, ${stale.behind}거래일 지남(기준 ${stale.limit}거래일). 데이터 업데이트가 멈췄을 수 있습니다.`}
          </p>
        )}
        {state === null ? (
          <p className="acct-muted acct-splash" role="status">
            시장 시계열을 읽는 중입니다.
          </p>
        ) : state.status === 'empty' ? (
          <section className="mkt__notice" data-testid="market-empty">
            <p className="mkt__notice-title">시장 시계열 파일이 없습니다.</p>
            <p className="acct-muted">
              원본 체크아웃에서 <code>{UPDATE_COMMAND}</code>를 돌리면 <code>public/data/market.json</code>이 만들어집니다. 공개 빌드에는 이 파일이 들어 있지 않습니다.
            </p>
          </section>
        ) : state.status === 'unreadable' ? (
          <section className="mkt__notice mkt__notice--bad" role="alert" data-testid="market-unreadable">
            <p className="mkt__notice-title">시장 시계열 파일을 읽지 못했습니다.</p>
            <p className="acct-muted">{state.message}</p>
          </section>
        ) : rows.length === 0 ? (
          <p className="acct-muted" data-testid="market-no-assets">
            표시할 시장 자산이 없습니다.
          </p>
        ) : (
          <MarketTable rows={rows} />
        )}
      </div>
    </div>
  )
}

function MarketTable({ rows }: { rows: readonly MarketRow[] }) {
  return (
    <div className="mkt__table-wrap">
      <table className="data-table mkt__table" data-testid="market-table">
        <caption className="data-table__caption">모든 수익률은 가격 기준입니다(분배금을 더하지 않음). 줄마다 그 자산의 통화와 기준일로 보입니다.</caption>
        <thead>
          <tr>
            <th scope="col">자산</th>
            <th scope="col">현재가</th>
            <th scope="col" className="mkt__col-asof">
              기준일
            </th>
            <th scope="col">1D</th>
            <th scope="col">YTD</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <MarketRowView key={row.id} row={row} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="mkt__none" title="비교할 종가가 모자랍니다">—</span>
  return <span className={`tone-${tone(value)}`}>{signedPct(value)}</span>
}

function MarketRowView({ row }: { row: MarketRow }) {
  const review = row.check.state === 'needsReview'
  return (
    <tr data-testid={`market-row-${row.id}`} data-review={review ? 'true' : undefined}>
      <th scope="row" className="mkt__name">
        <span className="mkt__name-main">{row.name}</span>
        <span className="mkt__sub">{`${row.group} · ${row.currency}`}</span>
        {/* On a phone the 기준일 column is dropped to keep the numbers whole, and the date moves under the name. */}
        <span className="mkt__sub mkt__asof">{row.asOf === null ? '' : `기준일 ${row.asOf}`}</span>
        {review ? (
          <span className="mkt__flag" data-testid={`market-flag-${row.id}`}>
            {`확인 필요${row.check.reasons.length > 0 ? `: ${row.check.reasons.join(', ')}` : ''}`}
          </span>
        ) : null}
      </th>
      <td>
        {row.last === null ? (
          <span className="mkt__none">—</span>
        ) : (
          <>
            {plain(row.last, 2)}
            {review ? (
              <span className="mkt__badge" data-testid={`market-badge-${row.id}`} title={row.check.reasons.join(', ')}>
                확인 필요
              </span>
            ) : null}
          </>
        )}
      </td>
      <td className="mkt__col-asof">{row.asOf ?? <span className="mkt__none">—</span>}</td>
      <td>
        <Change value={row.change1d} />
      </td>
      <td>
        <Change value={row.ytd} />
      </td>
    </tr>
  )
}
