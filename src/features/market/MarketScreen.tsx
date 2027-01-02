// The 시장 tab: the 개별 주식 시세 (CONTRACT 9.8) on top, then the 시장 요약 (ranked bars of the chosen period), then one row per market asset with the latest close, its 기준일, the period returns,
// 고점 대비, the 52주 range, this year's 최대 낙폭, 3-month volatility and a 1-year sparkline. The numbers come from the pure summary in
// src/lib/market.ts; this file only draws them. Plain facts: no signals, no advice. Explanations open from a "?" (HelpTip).

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import '../account/account.css'
import './look.css'
import './market.css'
import type { MarketLoad } from '../../data/loadMarket'
import { failedSince } from '../../data/loadUpdateStatus'
import { kst } from '../account/money'
import { UnreachedRest, type Again } from '../../components/Unreached'
import { OUTAGE_TITLE } from '../../phone/PhoneHomeError'
import { StateHead } from '../../phone/StateHead'
import { StaleDataWarning } from '../../components/shell/DataUpdateNotice'
import { HelpTip } from '../../components/HelpTip'
import { StatusIcon } from '../../components/controls'
import { pct, plain, signedPct } from '../../lib/format'
import { MarketChart } from './MarketChart'
import { MarketSummary } from './MarketSummary'
import { Sparkline } from './Sparkline'
import { StockQuotes } from './StockQuotes'
import { STOCK_GROUP, stockQuotes } from './stockModel'
import { changeLook, changeText, DEFAULT_PERIOD, lookClass, MARKET_PERIODS, PERIOD_WORDS, periodKey, type MarketPeriod } from './summaryModel'
import { marketStaleness, sortMarketRows, summarizeMarketAsset, type MarketFile, type MarketRow, type MarketSeries, type MarketSortKey, type SortDirection } from '../../lib/market'

/**
 * The period chips of the 시장 요약 by the words on them (“1일”·“1주”·…). The same words head the table's columns, so the table's "?" names the
 * 시장 요약 (the defined term, GLOSSARY) with them: the group's own name "기간" is not drawn.
 */
const SUMMARY_PERIODS = MARKET_PERIODS.map((p) => `“${PERIOD_WORDS[p.label]}”`).join('·')

const UPDATE_COMMAND = '.venv/bin/python scripts/update_data.py --incremental'

/** Today as the screen counts it: the UTC date, like the freshness line of the lab, so the viewer's time zone cannot move a day. */
const utcToday = () => new Date().toISOString().slice(0, 10)

export function MarketView({ state, again, failedAt, today = utcToday() }: { state: MarketLoad | null; again: Again; failedAt?: string | null; today?: string }) {
  const rows = useMemo(() => (state?.status === 'ready' ? state.file.assets.map(summarizeMarketAsset) : []), [state])
  return (
    <MarketFrame state={state} again={again} failedAt={failedAt} today={today}>
      {(file) => <MarketBody rows={rows} series={file.assets} today={today} staleAfter={file.staleAfterTradingDays} />}
    </MarketFrame>
  )
}

/** The title, the warnings and the reading/absent/unreadable states around the screen's body, the same at every width. */
export function MarketFrame({ state, again, failedAt = null, today = utcToday(), className, phone, children }: { state: MarketLoad | null; again: Again; /** When the last scheduled update failed (useMarketData). */ failedAt?: string | null; today?: string; className?: string; /** The phone's: its head shows the title, its warning has an icon and no file is named. */ phone?: boolean; children(file: MarketFile): ReactNode }) {
  const stale = state?.status === 'ready' ? marketStaleness(state.file, today) : null
  return (
    <div className={className ? `acct mkt ${className}` : 'acct mkt'} data-testid="market">
      <div className="acct__in">
        {/* A phone's head shows the title (src/phone/PhoneHead). */}
        <h1 className={phone ? 'visually-hidden' : 'acct-h1'}>시장</h1>
        {state?.status === 'ready' ? <StaleDataWarning generatedAt={state.file.generatedAt} /> : null}
        {state?.status === 'ready' && failedAt !== null && failedSince(failedAt, state.file.generatedAt) ? (
          <p className="mkt__stale" role="status" data-testid="market-update-failed">
            {phone ? <StatusIcon kind="warning" /> : null}
            <span>{`데이터 업데이트가 실패했습니다(${kst(failedAt)}). 이전 데이터입니다.`}</span>
          </p>
        ) : null}
        {stale === null ? null : (
          <p className="mkt__stale" role="status" data-testid="market-stale">
            {phone ? <StatusIcon kind="warning" /> : null}
            {/* The bracket stays with the word before it; one piece, so that the icon's row does not split the words. */}
            <span>
              {`가장 최근 기준일 ${stale.asOf}, `}
              <span className="mkt__nowrap">{`${stale.behind}거래일 지남(기준`}</span>
              {` ${stale.limit}거래일)`}
            </span>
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
              {phone ? (
                'Mac에서 시장 자료를 갱신하면 여기에 보입니다. 공개 빌드에는 이 자료가 들어 있지 않습니다.'
              ) : (
                <>
                  원본 체크아웃에서 <code>{UPDATE_COMMAND}</code>를 돌리면 <code>public/data/market.json</code>이 만들어집니다. 공개 빌드에는 이 파일이 들어 있지 않습니다.
                </>
              )}
            </p>
          </section>
        ) : state.status === 'unreached' ? (
          <section className="mkt__notice mkt__notice--bad mkt__notice--unreached" role="alert" data-testid="market-unreached">
            <StateHead tone="warn">
              <p className="mkt__notice-title">{OUTAGE_TITLE}</p>
            </StateHead>
            <UnreachedRest again={again} />
          </section>
        ) : state.status === 'unreadable' ? (
          <section className="mkt__notice mkt__notice--bad" role="alert" data-testid="market-unreadable">
            <p className="mkt__notice-title">시장 시계열 파일을 읽지 못했습니다.</p>
            {/* The phone says no more: the message names files, fields and codes. */}
            {phone ? null : <p className="acct-muted">{state.message}</p>}
          </section>
        ) : (
          children(state.file)
        )}
      </div>
    </div>
  )
}

type TableSort = { key: MarketSortKey; direction: SortDirection } | null

/** Which asset's chart is open, and from where: the chart opens beside what opened it, and closing hands the focus back to it. */
type Opened = { id: string; from: 'quote' | 'table' } | null

/** The stock quotes, the summary and the table under it. The period chosen in the summary sorts the table high to low on that period; a column
 * header then sorts the table alone, and the period stays where it is (one direction: summary to table). */
function MarketBody({ rows, series, today, staleAfter }: { rows: readonly MarketRow[]; series: readonly MarketSeries[]; today: string; staleAfter: number }) {
  const [period, setPeriod] = useState<MarketPeriod>(DEFAULT_PERIOD)
  const [sort, setSort] = useState<TableSort>({ key: periodKey(DEFAULT_PERIOD), direction: 'desc' })
  const [opened, setOpened] = useState<Opened>(null)
  const choose = (next: MarketPeriod): void => {
    setPeriod(next)
    setSort({ key: periodKey(next), direction: 'desc' })
  }
  const quotes = useMemo(() => stockQuotes(series, today, staleAfter), [series, today, staleAfter])
  // The 시장 요약 is about the market as a whole: the single stocks have their own block above it (CONTRACT 9.8).
  const marketRows = useMemo(() => rows.filter((r) => r.group !== STOCK_GROUP), [rows])
  // Closing hands focus back to the button that opened the chart, which the chart's own controls would otherwise drop to the page.
  const close = (): void => {
    const from = opened
    setOpened(null)
    if (from !== null) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-testid="market-${from.from === 'quote' ? 'quote-' : ''}open-${from.id}"]`)?.focus())
  }
  // The same stock sits in the quotes and in the table: only the place that opened it is pressed and closes it; the other moves the chart to itself.
  const openIdIn = (from: 'quote' | 'table'): string | null => (opened?.from === from ? opened.id : null)
  const toggle = (id: string, from: 'quote' | 'table'): void => (openIdIn(from) === id ? close() : setOpened({ id, from }))
  const openedSeries = series.find((s) => s.id === opened?.id) ?? null
  const detail = openedSeries ? <Detail key={opened?.from} series={openedSeries} onClose={close} /> : null
  return (
    <>
      <StockQuotes quotes={quotes} openId={openIdIn('quote')} onOpen={(id) => toggle(id, 'quote')} />
      {opened?.from === 'quote' ? detail : null}
      {rows.length === 0 ? (
        <p className="acct-muted" data-testid="market-no-assets">
          표시할 시장 자산이 없습니다.
        </p>
      ) : (
        <>
          <MarketSummary rows={marketRows} period={period} onPeriod={choose} />
          {opened?.from === 'table' ? detail : null}
          <MarketTable rows={rows} period={period} sort={sort} onSort={setSort} openId={openIdIn('table')} onOpen={(id) => toggle(id, 'table')} />
        </>
      )}
    </>
  )
}

/** The detail chart of one asset. 닫기 or Escape closes it. */
function Detail({ series, onClose }: { series: MarketSeries; onClose(): void }) {
  const section = useRef<HTMLElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    section.current?.scrollIntoView?.({ block: 'nearest' })
  }, [series.id])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) onCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <section ref={section} id="market-detail" className="mkt__detail" data-testid="market-detail" aria-label={`${series.name} 상세 차트`}>
      <button type="button" className="btn btn--quiet mkt__detail-close" data-testid="market-detail-close" onClick={onClose}>
        닫기
      </button>
      <MarketChart series={series} />
    </section>
  )
}

/** Rows that carry a dividend note under the name: their price return leaves the dividends out and looks lower than the total return. */
export const DIVIDEND_NOTE_IDS: readonly string[] = ['SCHD']

interface Column {
  key: MarketSortKey
  label: string
}

const NUMBER_COLUMNS: readonly Column[] = [
  { key: 'change1d', label: PERIOD_WORDS['1D'] },
  { key: 'change1w', label: PERIOD_WORDS['1W'] },
  { key: 'change1m', label: PERIOD_WORDS['1M'] },
  { key: 'change3m', label: PERIOD_WORDS['3M'] },
  { key: 'ytd', label: PERIOD_WORDS.YTD },
  { key: 'change1y', label: PERIOD_WORDS['1Y'] },
  { key: 'fromPeak', label: '전고점 대비' },
  { key: 'fromHigh52', label: '52주 최고 대비' },
  { key: 'rangePosition', label: '52주 범위' },
  { key: 'ytdMaxDrawdown', label: '올해 최대 낙폭' },
  { key: 'volatility', label: '변동성 3개월' },
]

/** What the heading above the table says the order is: "1개월 높은 순", "52주 범위 낮은 순", or the config order. */
function sortText(sort: TableSort): string {
  if (sort === null) return '설정 순서'
  const label = NUMBER_COLUMNS.find((c) => c.key === sort.key)?.label ?? sort.key
  return `${label} ${sort.direction === 'desc' ? '높은' : '낮은'} 순`
}

function MarketTable({ rows, period, sort, onSort, openId, onOpen }: { rows: readonly MarketRow[]; period: MarketPeriod; sort: TableSort; onSort(sort: TableSort): void; openId: string | null; onOpen(id: string): void }) {
  const shown = useMemo(() => sortMarketRows(rows, sort?.key ?? null, sort?.direction ?? 'desc'), [rows, sort])
  // First press sorts high to low, the second low to high, the third returns to the config order.
  const press = (key: MarketSortKey): void => onSort(sort?.key !== key ? { key, direction: 'desc' } : sort.direction === 'desc' ? { key, direction: 'asc' } : null)
  const chosenKey = periodKey(period)
  const header = (column: Column) => {
    const active = sort?.key === column.key ? sort.direction : null
    return (
      <th key={column.key} scope="col" className={column.key === chosenKey ? 'is-period' : undefined} aria-sort={active === null ? 'none' : active === 'asc' ? 'ascending' : 'descending'}>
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
            <th scope="col" className="mkt__th-name">
              자산
            </th>
            <th scope="col" className="mkt__th-last">
              현재가
            </th>
            {NUMBER_COLUMNS.map(header)}
            <th scope="col" className="mkt__th-spark">
              1년 추이
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <MarketRowView key={row.id} row={row} chosenKey={chosenKey} selected={row.id === openId} onOpen={() => onOpen(row.id)} />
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

function MarketRowView({ row, chosenKey, selected, onOpen }: { row: MarketRow; chosenKey: MarketSortKey; selected: boolean; onOpen(): void }) {
  const review = row.check.state === 'needsReview'
  const reasons = row.check.reasons.join(', ')
  // The column of the period chosen in the summary is tinted, so the link from the chips to the table shows.
  const period = (key: MarketSortKey) => (key === chosenKey ? { className: 'is-period' } : {})
  return (
    <tr data-testid={`market-row-${row.id}`} data-review={review ? 'true' : undefined} data-selected={selected ? 'true' : undefined} className="mkt__row" onClick={onOpen}>
      <th scope="row" className="mkt__name">
        <button type="button" className="mkt__open" data-testid={`market-open-${row.id}`} aria-pressed={selected} aria-controls="market-detail" aria-label={`${row.name} 차트 ${selected ? '닫기' : '열기'}`}>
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
      <td data-label={PERIOD_WORDS['1D']} {...period('change1d')}><Change row={row} value={row.change1d} /></td>
      <td data-label={PERIOD_WORDS['1W']} {...period('change1w')}><Change row={row} value={row.change1w} /></td>
      <td data-label={PERIOD_WORDS['1M']} {...period('change1m')}><Change row={row} value={row.change1m} /></td>
      <td data-label={PERIOD_WORDS['3M']} {...period('change3m')}><Change row={row} value={row.change3m} /></td>
      <td data-label={PERIOD_WORDS.YTD} {...period('ytd')}><Change row={row} value={row.ytd} /></td>
      <td data-label={PERIOD_WORDS['1Y']} {...period('change1y')}><Change row={row} value={row.change1y} /></td>
      <td data-label="전고점 대비">{row.kind === 'rate' ? <NotForRate /> : <FromHigh value={row.fromPeak} date={row.peakDate} />}</td>
      <td data-label="52주 최고 대비">{row.kind === 'rate' ? <NotForRate /> : <FromHigh value={row.fromHigh52} date={row.high52Date} />}</td>
      <td data-label="52주 범위"><RangeBar row={row} /></td>
      <td data-label="올해 최대 낙폭">{row.kind === 'rate' ? <NotForRate /> : row.ytdMaxDrawdown === null ? <span className="mkt__none">—</span> : <span>{signedPct(row.ytdMaxDrawdown)}</span>}</td>
      <td data-label="변동성 3개월">{row.kind === 'rate' ? <NotForRate /> : row.volatility === null ? <span className="mkt__none" title="3개월 수익률이 모자랍니다">—</span> : pct(row.volatility, 1)}</td>
      <td data-label="1년 추이"><Sparkline values={row.spark} /></td>
    </tr>
  )
}
