// The market tab on a phone (#160, #185): a period, a short list per kind (prices, 금리, 빅테크·버크셔) and a sheet per asset
// with its price, graph and 52주 range. From 768 it is MarketView as it is. Every number and word comes from src/features/market.

import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { HelpTip } from '../components/HelpTip'
import { Sheet } from '../components/Sheet'
import { axisUnit, levelText } from '../features/market/marketChartData'
import { MarketChart } from '../features/market/MarketChart'
import { DIVIDEND_NOTE_IDS, MarketFrame, MarketView } from '../features/market/MarketScreen'
import { AsOfLine, PRICE_HELP, RATE_HELP } from '../features/market/MarketSummary'
import { periodChange, periodCloses, type ChartPeriod } from '../features/market/periodCloses'
import { dayText as weekdayText, STOCK_GROUP, stockQuotes, type StockQuote } from '../features/market/stockModel'
import { STOCK_HELP, usdChange } from '../features/market/StockQuotes'
import { asOfMix, changeLook, changeText, DEFAULT_PERIOD, lookClass, MARKET_PERIODS, periodKey, summarizeByPeriod, type MarketPeriod } from '../features/market/summaryModel'
import { dayText } from '../lib/dates'
import { signedPct } from '../lib/format'
import { summarizeMarketAsset, type MarketFile, type MarketRow, type MarketSeries } from '../lib/market'
import { BigNumber } from './BigNumber'
import './market.css'

export function PhoneMarket({ state, phone }: ComponentProps<typeof MarketView> & { phone: boolean }) {
  if (!phone) return <MarketView state={state} />
  return (
    <MarketFrame state={state} className="pmkt" phone>
      {(file) => <Lists file={file} />}
    </MarketFrame>
  )
}

/** One line of a list. */
interface Line {
  id: string
  name: string
  series: MarketSeries | null
  row: MarketRow | null
  /** Its 기준일 when it is not the list's latest: a market that was closed, not a fault. */
  date: string | null
  /** The warnings: stale data and a failed check. */
  flags: string[]
  /** A fact of the same line that warns of nothing. */
  note?: string
  quote?: StockQuote
}

/** The phone says the periods in words. */
const PERIOD_WORDS: Record<MarketPeriod | ChartPeriod, string> = { '1D': '1일', '1W': '1주', '1M': '1개월', '3M': '3개월', YTD: '올해', '1Y': '1년', ALL: '전체' }
const LIST_PERIODS = MARKET_PERIODS.map((p) => p.label)
const SHEET_PERIODS: readonly ChartPeriod[] = ['1M', '3M', 'YTD', '1Y', 'ALL']

/** A check's reason as a reader takes it: without the name of the file it came from. */
const readable = (reason: string): string => reason.replace(/(:\s*)?[\w./-]+\.(parquet|csv|json)\b/g, '')
const reviewReason = (reasons: readonly string[]): string => `확인 필요: ${reasons.map(readable).join(', ') || '시장 검사에 걸렸습니다.'}`
/** The reason is in the sheet; a row without a close opens none, so it says the reason itself. */
const reviewFlag = (row: MarketRow): string[] => (row.check.state !== 'needsReview' ? [] : [row.last === null ? reviewReason(row.check.reasons) : '확인 필요'])

function Lists({ file }: { file: MarketFile }) {
  const [period, setPeriod] = useState<MarketPeriod>(DEFAULT_PERIOD)
  const [openId, setOpenId] = useState<string | null>(null)
  const today = new Date().toISOString().slice(0, 10)
  const marketRows = useMemo(() => file.assets.map(summarizeMarketAsset).filter((r) => r.group !== STOCK_GROUP), [file])
  const mix = useMemo(() => asOfMix(marketRows), [marketRows])
  const blocks = summarizeByPeriod(marketRows, period)
  const seriesOf = (id: string) => file.assets.find((s) => s.id === id) ?? null

  const marketLine = ({ row }: { row: MarketRow }): Line => ({
    id: row.id,
    name: row.name,
    series: seriesOf(row.id),
    row,
    date: row.asOf !== null && row.asOf !== mix.latest ? row.asOf : null,
    flags: reviewFlag(row),
    note: DIVIDEND_NOTE_IDS.includes(row.id) ? '배당 제외' : undefined,
  })
  const stockLine = (quote: StockQuote): Line => ({
    id: quote.id,
    name: quote.ticker,
    series: seriesOf(quote.id),
    row: quote.row,
    date: quote.older ? (quote.row?.asOf ?? null) : null,
    // Without a close there is no row to read the check from: the quote still says it.
    flags: quote.row ? [...(quote.daysBehind === null ? [] : [`${quote.daysBehind}거래일 지남`]), ...reviewFlag(quote.row)] : quote.review ? [reviewReason(quote.reasons)] : [],
    quote,
  })
  const prices = blocks.price.entries.map(marketLine)
  const rates = blocks.rate.entries.map(marketLine)
  const stocks = stockQuotes(file.assets, today, file.staleAfterTradingDays).map(stockLine)
  const opened = [...prices, ...rates, ...stocks].find((line) => line.id === openId) ?? null
  // Its asset left the data: the sheet is closed for good, not until the asset is back.
  if (openId !== null && opened === null) setOpenId(null)

  const list = (testId: string, title: string, help: ReactNode, lines: readonly Line[], quiet?: boolean) => (
    <section className="pmkt__group" data-testid={testId}>
      {/* The first list needs no heading over it: the title and the period say what it is. */}
      <div className={quiet ? 'visually-hidden' : 'psec'}>
        <h2>{title}</h2>
        {quiet ? null : help}
      </div>
      <ul className="pcard pcard--rows" aria-label={title}>
        {lines.map((line) => (
          <Row key={line.id} line={line} period={period} onOpen={() => setOpenId(line.id)} />
        ))}
      </ul>
    </section>
  )

  return (
    <>
      <Periods options={LIST_PERIODS} period={period} onPeriod={setPeriod} testId="market-period" />
      <div className="pmkt__asof">
        <AsOfLine mix={mix} price={prices.length > 0 ? PRICE_HELP : undefined} />
      </div>
      {marketRows.length === 0 ? (
        <p className="acct-muted" data-testid="market-no-assets">
          표시할 시장 자산이 없습니다.
        </p>
      ) : null}
      {prices.length > 0 ? list('phone-market-list', '등락', null, prices, true) : null}
      {rates.length > 0 ? list('phone-market-rates', '금리', <HelpTip title="금리 변화" paragraphs={RATE_HELP} />, rates) : null}
      {list('phone-market-stocks', '빅테크 · 버크셔', <HelpTip title="빅테크 · 버크셔" paragraphs={STOCK_HELP} />, stocks)}
      <Sheet open={opened !== null} onClose={() => setOpenId(null)} title={opened?.name ?? ''} testId="phone-market-sheet">
        {opened?.series && opened.row ? <Detail key={opened.id} line={opened} series={opened.series} row={opened.row} listPeriod={period} /> : null}
      </Sheet>
    </>
  )
}

/** A choice of one period: one stop for Tab, the arrow keys move the choice. Too wide for its line, it scrolls. */
function Periods<P extends MarketPeriod | ChartPeriod>({ options, period, onPeriod, testId }: { options: readonly P[]; period: NoInfer<P>; onPeriod(period: NoInfer<P>): void; testId: string }) {
  const group = useRef<HTMLDivElement>(null)
  // A row that scrolls opens on its lit choice. Watched, not read once: a sheet's row has no size until the sheet is shown.
  useLayoutEffect(() => {
    const row = group.current
    if (!row || typeof ResizeObserver === 'undefined') return
    const reveal = (): void => {
      const lit = row.querySelector('[aria-checked="true"]')
      if (!lit) return
      const box = row.getBoundingClientRect()
      const own = lit.getBoundingClientRect()
      // Only the row moves, never the page under it.
      if (own.right > box.right) row.scrollLeft += own.right - box.right + 3
      else if (own.left < box.left) row.scrollLeft -= box.left - own.left + 3
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(row)
    return () => observer.disconnect()
  }, [])
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const to = (options.indexOf(period) + step + options.length) % options.length
    onPeriod(options[to]!)
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus()
  }
  return (
    <div ref={group} className="pseg pseg--scroll" role="radiogroup" aria-label="기간" onKeyDown={onKeyDown}>
      {options.map((option) => (
        <button key={option} type="button" role="radio" aria-checked={option === period} tabIndex={option === period ? 0 : -1} data-testid={`${testId}-${option}`} onClick={() => onPeriod(option)}>
          {PERIOD_WORDS[option]}
        </button>
      ))}
    </div>
  )
}

/** The pill of a change, by the app's one colour rule: a price's sign, neutral for a rate, none for a failed check. */
function pillClass(value: number | null, row: MarketRow): string {
  const look = changeLook(value, row)
  return `ppill ppill--${look === 'up' || look === 'down' ? look : 'flat'} ${lookClass(look)}`
}

/** A name over what is said of it, then the price and the change. Without a close there is nothing to open. */
function Row({ line, period, onOpen }: { line: Line; period: MarketPeriod; onOpen(): void }) {
  const { row, series } = line
  const closed = row !== null && series !== null && row.last !== null ? row : null
  const value = closed === null ? null : (closed[periodKey(period)] as number | null)
  const content = (
    <>
      <span className="pmkt__name">
        <span className="pmkt__title">{line.name}</span>
        {line.date ? <span className="pmkt__cap">{dayText(line.date, false)}</span> : null}
        {line.flags.length > 0 ? <span className="pmkt__flags">{line.flags.join(' · ')}</span> : null}
        {line.note ? <span className="pmkt__note">{line.note}</span> : null}
      </span>
      <span className="prow__end pmkt__end">
        {closed === null ? (
          <span className="pmkt__flags">자료 없음</span>
        ) : (
          <>
            <span className="pmkt__price" data-testid={`phone-market-price-${line.id}`}>
              {levelText(closed.last!, closed.kind === 'rate')}
            </span>
            <span className={pillClass(value, closed)} data-testid={`phone-market-change-${line.id}`}>
              {changeText(value, closed.kind)}
            </span>
          </>
        )}
      </span>
    </>
  )
  return (
    <li data-testid={`phone-market-row-${line.id}`}>
      {closed ? (
        <button type="button" className="prow pmkt__row" onClick={onOpen}>
          {content}
        </button>
      ) : (
        <div className="prow pmkt__row">{content}</div>
      )}
    </li>
  )
}

/** The big price with its unit: dollars for what is bought with them, percent for a rate, won for the exchange rate, none for an index. */
function headline(series: MarketSeries, row: MarketRow): ReactNode {
  const unit = axisUnit(series)
  const text = levelText(row.last!, unit === 'rate')
  if (unit === 'USD') return `$${text}`
  if (series.group !== '환율' || series.currency !== 'KRW') return text
  return (
    <>
      {text}
      <small>원</small>
    </>
  )
}

function Detail({ line, series, row, listPeriod }: { line: Line; series: MarketSeries; row: MarketRow; listPeriod: MarketPeriod }) {
  // The list's period, when the sheet has it.
  const [period, setPeriod] = useState<ChartPeriod>(() => SHEET_PERIODS.find((p) => p === listPeriod) ?? '1M')
  const { quote } = line
  const rate = row.kind === 'rate'
  const change = periodChange(series, row, period)
  // The history starts after the period does: there is no change to give, and the chart shows all there is.
  const short = period !== 'ALL' && series.dates.length >= 2 && periodCloses(series, period).length === 0
  // Only dividend-paying kinds are held as prices: every stock and ETF here leaves the dividends out.
  const note = line.note ?? (series.group === 'ETF' || series.group === STOCK_GROUP ? '배당 제외' : undefined)
  const year = row.asOf!.slice(0, 4)
  /** A day of another year than the 기준일 is said with its year, or last November reads as a day to come. It may break after the year only. */
  const day = (date: string, before = '', after = ''): ReactNode =>
    date.startsWith(year) ? (
      <span>{`${before}${dayText(date, false)}${after}`}</span>
    ) : (
      <>
        <span>{`${before}${date.slice(0, 4)}년`}</span> <span>{`${dayText(date, false)}${after}`}</span>
      </>
    )
  const weekday = (date: string): string => (date.startsWith(year) ? weekdayText(date) : `${date.slice(0, 4)}-${weekdayText(date)}`)
  // The reason below says 확인 필요 itself.
  const flags = line.flags.filter((flag) => flag !== '확인 필요')
  const level = (value: number | null, date: string | null): ReactNode =>
    value === null || date === null ? (
      '—'
    ) : (
      <>
        <span>{levelText(value, rate)}</span> · {day(date)}
      </>
    )
  const facts: [string, ReactNode][] = [
    ['52주 최고', level(row.high52, row.high52Date)],
    ['52주 최저', level(row.low52, row.low52Date)],
    ...(rate
      ? []
      : ([
          // The 52-week high's day stands in its own row; the all-time peak's is said here.
          ['52주 고점 대비', row.fromHigh52 === null ? '—' : <span>{signedPct(row.fromHigh52)}</span>],
          [
            '전고점 대비',
            row.fromPeak === null || row.peakDate === null ? (
              '—'
            ) : (
              <>
                <span>{signedPct(row.fromPeak)}</span> {day(row.peakDate, '(', ')')}
              </>
            ),
          ],
        ] as [string, ReactNode][])),
  ]
  return (
    <div className="pmkt__detail">
      <BigNumber
        value={headline(series, row)}
        note={
          <span className="pmkt__since">
            <span className={`pmkt__delta ${lookClass(changeLook(change, row))}`}>{changeText(change, row.kind)}</span>
            {` ${PERIOD_WORDS[period]} · ${dayText(row.asOf!, false)} 종가`}
          </span>
        }
      />
      {quote ? (
        <p className="pmkt__fact">
          <span className={lookClass(changeLook(row.change1d, row))}>{quote.change === null ? '—' : `${usdChange(quote.change)} (${changeText(row.change1d, row.kind)})`}</span>
          {` · ${weekday(row.asOf!)} 종가${quote.previousDate === null ? '' : ` · ${weekday(quote.previousDate)} 대비`}`}
        </p>
      ) : null}
      {flags.length > 0 ? <p className="pmkt__flags">{flags.join(' · ')}</p> : null}
      {note ? <p className="pmkt__note">{note}</p> : null}
      {row.check.state === 'needsReview' ? <p className="pmkt__flags">{reviewReason(row.check.reasons)}</p> : null}
      <Periods options={SHEET_PERIODS} period={period} onPeriod={setPeriod} testId="phone-market-sheet-period" />
      {short ? <p className="pmkt__fact">자료가 이 기간보다 짧아 있는 만큼 그립니다.</p> : null}
      <div className="pcard">
        {/* A day picked on one period is not a day of another. */}
        <MarketChart key={period} phone period={period} series={series} />
      </div>
      <ul className="pcard pcard--rows" aria-label="52주">
        {facts.map(([label, value]) => (
          <li key={label}>
            <div className="prow pmkt__factrow">
              <span className="pmkt__label">{label}</span>
              <span className="prow__end pmkt__number">{value}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
