// The 시장 tab: the 시장 요약 (ranked bars of the chosen period) on top, then one row per market asset with the latest close, its 기준일, the period returns,
// 고점 대비, the 52주 range, this year's 최대 낙폭, 3-month volatility and a 1-year sparkline. The numbers come from the pure summary in
// src/lib/market.ts; this file only draws them. Plain facts: no signals, no advice. Explanations open from a "?" (HelpTip).

import { useEffect, useMemo, useRef, useState } from 'react'
import '../account/account.css'
import './look.css'
import './market.css'
import { loadMarket, type MarketLoad } from '../../data/loadMarket'
import { useForegroundRevalidation } from '../../data/useForegroundRevalidation'
import { StaleDataWarning } from '../../components/shell/DataUpdateNotice'
import { HelpTip } from '../../components/HelpTip'
import { pct, plain, signedPct } from '../../lib/format'
import { MarketChart } from './MarketChart'
import { MarketSummary } from './MarketSummary'
import { changeLook, changeText, DEFAULT_PERIOD, lookClass, MARKET_PERIODS, periodKey, type MarketPeriod } from './summaryModel'
import { marketStaleness, sortMarketRows, summarizeMarketAsset, type MarketRow, type MarketSeries, type MarketSortKey, type SortDirection } from '../../lib/market'

/**
 * The period chips of the 시장 요약 by the letters on them (“1D”·“1W”·…). The same letters head the table's columns, so the table's "?" names the
 * 시장 요약 (the defined term, GLOSSARY) with them: the group's own name "기간" is not drawn.
 */
const SUMMARY_PERIODS = MARKET_PERIODS.map((p) => `“${p.label}”`).join('·')

const UPDATE_COMMAND = '.venv/bin/python scripts/update_data.py --incremental'

/** Today as the screen counts it: the UTC date, like the freshness line of the lab, so the viewer's time zone cannot move a day. */
const utcToday = () => new Date().toISOString().slice(0, 10)

const readMarket = (fetcher?: typeof fetch) => loadMarket(undefined, fetcher)

export function MarketScreen({ load = readMarket }: { load?: typeof readMarket }) {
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
  useForegroundRevalidation(state?.status === 'ready', async (fetcher) => {
    const result = await load(fetcher)
    if (result.status !== 'ready') return
    setState((current) => current?.status === 'ready' && current.file.generatedAt !== result.file.generatedAt ? result : current)
  })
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
        {state?.status === 'ready' ? <StaleDataWarning generatedAt={state.file.generatedAt} /> : null}
        {stale === null ? null : (
          <p className="mkt__stale" role="status" data-testid="market-stale">
            {`가장 최근 기준일 ${stale.asOf}, ${stale.behind}거래일 지남(기준 ${stale.limit}거래일)`}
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
          <MarketBody rows={rows} series={state.file.assets} />
        )}
      </div>
    </div>
  )
}

type TableSort = { key: MarketSortKey; direction: SortDirection } | null

/** The summary and the table under it. The period chosen in the summary sorts the table high to low on that period; a column header then
 * sorts the table alone, and the period stays where it is (one direction: summary to table). */
function MarketBody({ rows, series }: { rows: readonly MarketRow[]; series: readonly MarketSeries[] }) {
  const [period, setPeriod] = useState<MarketPeriod>(DEFAULT_PERIOD)
  const [sort, setSort] = useState<TableSort>({ key: periodKey(DEFAULT_PERIOD), direction: 'desc' })
  const choose = (next: MarketPeriod): void => {
    setPeriod(next)
    setSort({ key: periodKey(next), direction: 'desc' })
  }
  return (
    <>
      <MarketSummary rows={rows} period={period} onPeriod={choose} />
      <MarketTable rows={rows} series={series} period={period} sort={sort} onSort={setSort} />
    </>
  )
}

/** Rows that carry a dividend note under the name: their price return leaves the dividends out and looks lower than the total return. */
const DIVIDEND_NOTE_IDS: readonly string[] = ['SCHD']

interface Column {
  key: MarketSortKey
  label: string
}

const NUMBER_COLUMNS: readonly Column[] = [
  { key: 'change1d', label: '1D' },
  { key: 'change1w', label: '1W' },
  { key: 'change1m', label: '1M' },
  { key: 'change3m', label: '3M' },
  { key: 'ytd', label: 'YTD' },
  { key: 'change1y', label: '1Y' },
  { key: 'fromPeak', label: '전고점 대비' },
  { key: 'fromHigh52', label: '52주 고점 대비' },
  { key: 'rangePosition', label: '52주 범위' },
  { key: 'ytdMaxDrawdown', label: '올해 최대 낙폭' },
  { key: 'volatility', label: '변동성 3M' },
]

/** What the heading above the table says the order is: "1M 높은 순", "52주 범위 낮은 순", or the config order. */
function sortText(sort: TableSort): string {
  if (sort === null) return '설정 순서'
  const label = NUMBER_COLUMNS.find((c) => c.key === sort.key)?.label ?? sort.key
  return `${label} ${sort.direction === 'desc' ? '높은' : '낮은'} 순`
}

function MarketTable({ rows, series, period, sort, onSort }: { rows: readonly MarketRow[]; series: readonly MarketSeries[]; period: MarketPeriod; sort: TableSort; onSort(sort: TableSort): void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const detail = useRef<HTMLElement>(null)
  const opened = series.find((s) => s.id === openId) ?? null
  useEffect(() => {
    if (openId) detail.current?.scrollIntoView?.({ block: 'nearest' })
  }, [openId])
  // Closing hands focus back to the row's name button, which the chart's own controls would otherwise drop to the page.
  const close = (): void => {
    const id = openId
    setOpenId(null)
    if (id !== null) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="market-open-${id}"]`)?.focus())
  }
  useEffect(() => {
    if (!opened) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])
  const shown = useMemo(() => sortMarketRows(rows, sort?.key ?? null, sort?.direction ?? 'desc'), [rows, sort])
  // First press sorts high to low, the second low to high, the third returns to the config order.
  const press = (key: MarketSortKey): void => onSort(sort?.key !== key ? { key, direction: 'desc' } : sort.direction === 'desc' ? { key, direction: 'asc' } : null)
  const chosenKey = periodKey(period)
  const header = (column: Column) => {
    const active = sort?.key === column.key ? sort.direction : null
    return (
      <th key={column.key} scope="col" className={column.key === chosenKey ? 'mkt__th is-period' : 'mkt__th'} aria-sort={active === null ? 'none' : active === 'asc' ? 'ascending' : 'descending'}>
        <button type="button" className={column.label.length <= 4 ? 'mkt__sort mkt__sort--short' : 'mkt__sort'} data-testid={`market-sort-${column.key}`} onClick={() => press(column.key)}>
          {column.label}
          <span aria-hidden="true" className="mkt__arrow">
            {active === 'desc' ? '▼' : active === 'asc' ? '▲' : ''}
          </span>
        </button>
      </th>
    )
  }
  return (
    <div className="mkt__table-wrap">
      {opened ? (
        <section ref={detail} id="market-detail" className="mkt__detail" data-testid="market-detail" aria-label={`${opened.name} 상세 차트`}>
          <button type="button" className="btn btn--quiet mkt__detail-close" data-testid="market-detail-close" onClick={close}>
            닫기
          </button>
          <MarketChart key={opened.id} series={opened} />
        </section>
      ) : null}
      <h2 className="mkt__tbl-head">
        <span>자산별 표</span>
        <small data-testid="market-table-order">{sortText(sort)}</small>
        <HelpTip
          title="자산별 표"
          paragraphs={[
            '가격 기준(분배금을 더하지 않은 종가의 변화)입니다. 줄마다 그 자산의 통화와 기준일로 보입니다.',
            `열 머리를 누르면 그 열로 정렬합니다(높은 순, 낮은 순, 원래 순서). 시장 요약의 기간 ${SUMMARY_PERIODS} 중 하나를 고르면 이 표도 그 기간 높은 순으로 바뀌고, 열 머리로 바꾼 정렬은 표에만 적용됩니다.`,
            '금리 자산(미국 국채 금리, 금리차)은 수준(%)과 변화(bp)로 보이고 고점 대비·최대 낙폭·변동성은 쓰지 않습니다.',
          ]}
        />
      </h2>
      <table className="data-table mkt__table" data-testid="market-table">
        <caption className="data-table__caption visually-hidden">
          <strong>가격 기준</strong>입니다(분배금을 더하지 않은 종가의 변화). 금리 자산(미국 국채 금리, 금리차)은 수준(%)과 변화(bp)로 보이고 고점 대비·최대 낙폭·변동성은 쓰지 않습니다. 줄마다 그 자산의 통화와 기준일로 보입니다. 열 머리를 누르면 정렬합니다.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="mkt__th mkt__th-name">
              자산
            </th>
            <th scope="col" className="mkt__th mkt__th-last">
              현재가
            </th>
            {NUMBER_COLUMNS.map(header)}
            <th scope="col" className="mkt__th mkt__th-spark">
              1년
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <MarketRowView key={row.id} row={row} chosenKey={chosenKey} selected={row.id === openId} onOpen={() => (row.id === openId ? close() : setOpenId(row.id))} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Change({ value, row }: { value: number | null; row: Pick<MarketRow, 'kind' | 'check'> }) {
  // The look comes from the rule the 시장 요약 uses (summaryModel.ts changeLook), a missing value included: a price's sign, a 금리 자산 neutral, a failed check uncoloured, a price's dash faded.
  const look = changeLook(value, row)
  return (
    <span className={`mkt__chg ${lookClass(look)}`} data-look={look} title={value === null ? '비교할 종가가 모자랍니다' : undefined}>
      {changeText(value, row.kind)}
    </span>
  )
}

/** A ratio of a level (고점 대비, 최대 낙폭, 변동성) means nothing for a 금리 자산: the cell says so instead of staying blank. */
function NotForRate() {
  return <span className="mkt__none" title="금리 자산에는 쓰지 않는 지표입니다">—</span>
}

/** 고점 대비 is never above 0, so a colour would be a standing verdict: it is plain text. */
function FromHigh({ value, date }: { value: number | null; date: string | null }) {
  if (value === null) return <span className="mkt__none" title="비교할 종가가 모자랍니다">—</span>
  return (
    <>
      <span>{signedPct(value)}</span>
      <span className="mkt__sub">{date}</span>
    </>
  )
}

/** The close's place between the 52-week low and high. A mark on a rule: no colour says good or bad. */
function RangeBar({ row }: { row: MarketRow }) {
  const unit = row.kind === 'rate' ? '%' : ''
  if (row.rangePosition === null || row.low52 === null || row.high52 === null) return <span className="mkt__none" title="52주 범위를 만들 종가가 모자랍니다">—</span>
  return (
    <span className="mkt__range" title={`52주 최저 ${plain(row.low52, 2)}${unit} · 최고 ${plain(row.high52, 2)}${unit}`}>
      <span className="mkt__range-bar" data-testid={`market-range-${row.id}`}>
        <span className="mkt__range-mark" style={{ left: `${(row.rangePosition * 100).toFixed(1)}%` }} />
      </span>
      <span className="mkt__sub">{`${(row.rangePosition * 100).toFixed(0)}%`}</span>
    </span>
  )
}

function Sparkline({ values }: { values: readonly number[] }) {
  if (values.length < 2) return <span className="mkt__none">—</span>
  const min = Math.min(...values)
  const span = Math.max(...values) - min
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(span === 0 ? 12 : 22 - ((v - min) / span) * 20).toFixed(2)}`).join(' ')
  return (
    <svg className="mkt__spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label="최근 1년 종가 추이">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

function MarketRowView({ row, chosenKey, selected, onOpen }: { row: MarketRow; chosenKey: MarketSortKey; selected: boolean; onOpen(): void }) {
  const review = row.check.state === 'needsReview'
  const reasons = row.check.reasons.join(', ')
  // The column of the period chosen in the summary is tinted, so the link from the chips to the table shows.
  const period = (key: MarketSortKey) => (key === chosenKey ? { className: 'is-period' } : {})
  return (
    <tr data-testid={`market-row-${row.id}`} data-review={review ? 'true' : undefined} data-selected={selected ? 'true' : undefined} className="mkt__row" onClick={onOpen}>
      <th scope="row" className="mkt__name">
        <button type="button" className="mkt__open mkt__name-main" data-testid={`market-open-${row.id}`} aria-pressed={selected} aria-controls="market-detail" aria-label={`${row.name} 차트 ${selected ? '닫기' : '열기'}`}>
          {row.name}
        </button>
        <span className="mkt__sub">{`${row.group} · ${row.currency}`}</span>
        <span className="mkt__sub">{row.asOf === null ? '' : `기준일 ${row.asOf}`}</span>
        {review ? (
          <span className="mkt__flag" data-testid={`market-flag-${row.id}`}>
            확인 필요
            <HelpTip
              title={`${row.name} 확인 필요 사유`}
              paragraphs={[
                reasons === '' ? '시장 검사에 걸렸습니다.' : `시장 검사에서 걸렸습니다: ${reasons}.`,
                '값은 그대로 보이지만 믿기 전에 확인이 필요합니다. 백테스트 데이터에는 영향이 없습니다.',
              ]}
            />
          </span>
        ) : null}
        {DIVIDEND_NOTE_IDS.includes(row.id) ? (
          <span className="mkt__sub" data-testid={`market-note-${row.id}`}>
            배당 제외
            <HelpTip title={`${row.name} 배당 제외`} paragraphs={['분배금을 더하지 않은 가격 기준이라 배당을 포함한 총수익보다 낮게 보입니다.']} />
          </span>
        ) : null}
      </th>
      <td data-label="현재가">
        {row.last === null ? (
          <span className="mkt__none">—</span>
        ) : (
          <>
            {row.kind === 'rate' ? `${plain(row.last, 2)}%` : plain(row.last, 2)}
            {review ? (
              <span className="mkt__badge" data-testid={`market-badge-${row.id}`} title={reasons}>
                확인 필요
              </span>
            ) : null}
          </>
        )}
      </td>
      <td data-label="1D"{...period('change1d')}><Change row={row} value={row.change1d} /></td>
      <td data-label="1W"{...period('change1w')}><Change row={row} value={row.change1w} /></td>
      <td data-label="1M"{...period('change1m')}><Change row={row} value={row.change1m} /></td>
      <td data-label="3M"{...period('change3m')}><Change row={row} value={row.change3m} /></td>
      <td data-label="YTD"{...period('ytd')}><Change row={row} value={row.ytd} /></td>
      <td data-label="1Y"{...period('change1y')}><Change row={row} value={row.change1y} /></td>
      <td data-label="전고점 대비">{row.kind === 'rate' ? <NotForRate /> : <FromHigh value={row.fromPeak} date={row.peakDate} />}</td>
      <td data-label="52주 고점 대비">{row.kind === 'rate' ? <NotForRate /> : <FromHigh value={row.fromHigh52} date={row.high52Date} />}</td>
      <td data-label="52주 범위"><RangeBar row={row} /></td>
      <td data-label="올해 최대 낙폭">{row.kind === 'rate' ? <NotForRate /> : row.ytdMaxDrawdown === null ? <span className="mkt__none">—</span> : <span>{signedPct(row.ytdMaxDrawdown)}</span>}</td>
      <td data-label="변동성 3M">{row.kind === 'rate' ? <NotForRate /> : row.volatility === null ? <span className="mkt__none" title="3개월 수익률이 모자랍니다">—</span> : pct(row.volatility, 1)}</td>
      <td data-label="1년"><Sparkline values={row.spark} /></td>
    </tr>
  )
}
