// The market tab on a phone (#160): a period, a short list per kind (prices, 금리, 빅테크·버크셔) and a sheet per asset with
// its price, graph and 52주 위치. From 768 it is MarketView as it is. Every number and word comes from src/features/market.

import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { HelpTip } from '../components/HelpTip'
import { MarketChart } from '../features/market/MarketChart'
import { DIVIDEND_NOTE_IDS, MarketFrame, MarketView, RangeBar } from '../features/market/MarketScreen'
import { AsOfLine, PeriodChips, PRICE_HELP, RATE_HELP } from '../features/market/MarketSummary'
import { periodCloses } from '../features/market/periodCloses'
import { Sparkline } from '../features/market/Sparkline'
import { dayText, STOCK_GROUP, stockQuotes, type StockQuote } from '../features/market/stockModel'
import { STOCK_HELP, usdChange } from '../features/market/StockQuotes'
import { asOfMix, changeLook, changeText, DEFAULT_PERIOD, lookClass, periodKey, summarizeByPeriod, type MarketPeriod } from '../features/market/summaryModel'
import { plain, signedPct } from '../lib/format'
import { summarizeMarketAsset, type MarketFile, type MarketRow, type MarketSeries } from '../lib/market'
import { BigNumber } from './BigNumber'
import { CardList, CardRow } from './CardList'
import { Sheet } from '../components/Sheet'
import './market.css'

export function PhoneMarket({ state, phone }: ComponentProps<typeof MarketView> & { phone: boolean }) {
  if (!phone) return <MarketView state={state} />
  return (
    <MarketFrame state={state} className="pmkt" staleIcon titleInHead>
      {(file) => <Lists file={file} />}
    </MarketFrame>
  )
}

/** One line of a list. `flags` are the facts said under the name. */
interface Line {
  id: string
  name: string
  series: MarketSeries | null
  row: MarketRow | null
  flags: string[]
  /** A fact of the same line that warns of nothing. */
  note?: string
  quote?: StockQuote
}

/** The phone says the periods in words. */
const PERIOD_WORDS: Record<MarketPeriod, string> = { '1D': '1일', '1W': '1주', '1M': '1개월', '3M': '3개월', YTD: '올해', '1Y': '1년' }

const reviewReason = (row: MarketRow): string => `확인 필요: ${row.check.reasons.join(', ') || '시장 검사에 걸렸습니다.'}`
/** The reason is in the sheet; a row without a close opens none, so it says the reason itself. */
const reviewFlag = (row: MarketRow): string[] => (row.check.state !== 'needsReview' ? [] : [row.last === null ? reviewReason(row) : '확인 필요'])
const monthDay = (date: string): string => date.slice(5)
const levelWithUnit = (row: MarketRow, value: number): string => (row.kind === 'rate' ? `${plain(value, 2)}%` : `${plain(value, 2)} ${row.currency}`)

function Lists({ file }: { file: MarketFile }) {
  const [period, setPeriod] = useState<MarketPeriod>(DEFAULT_PERIOD)
  const [openId, setOpenId] = useState<string | null>(null)
  const today = new Date().toISOString().slice(0, 10)
  const marketRows = useMemo(() => file.assets.map(summarizeMarketAsset).filter((r) => r.group !== STOCK_GROUP), [file])
  const mix = useMemo(() => asOfMix(marketRows), [marketRows])
  const blocks = summarizeByPeriod(marketRows, period)
  const seriesOf = (id: string) => file.assets.find((s) => s.id === id) ?? null

  const marketLine = ({ row }: { row: MarketRow }): Line => {
    const other = row.asOf !== null && row.asOf !== mix.latest
    return {
      id: row.id,
      name: row.name,
      series: seriesOf(row.id),
      row,
      flags: [...(other ? [`다른 날짜 ${monthDay(row.asOf!)}`] : []), ...reviewFlag(row)],
      note: DIVIDEND_NOTE_IDS.includes(row.id) ? '배당 제외' : undefined,
    }
  }
  const stockLine = (quote: StockQuote): Line => ({
    id: quote.id,
    name: quote.ticker,
    series: seriesOf(quote.id),
    row: quote.row,
    flags: [...(quote.daysBehind === null ? [] : [`${quote.daysBehind}거래일 지남`]), ...(quote.older ? ['이전 날짜'] : []), ...(quote.row ? reviewFlag(quote.row) : [])],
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
      <div className={quiet ? 'visually-hidden' : 'pmkt__head'}>
        <h2 className="mkt__section-title">{title}</h2>
        {quiet ? null : help}
      </div>
      <CardList label={title}>
        {lines.map((line) => (
          <CardRow
            key={line.id}
            testId={`phone-market-row-${line.id}`}
            title={line.name}
            chevron={false}
            detail={line.flags.length > 0 || line.note ? <Marks line={line} /> : undefined}
            value={<Value line={line} period={period} />}
            onOpen={line.series && line.row?.last != null ? () => setOpenId(line.id) : undefined}
          />
        ))}
      </CardList>
    </section>
  )

  return (
    <>
      <div className="pmkt__bar">
        <PeriodChips period={period} onPeriod={setPeriod} labels={PERIOD_WORDS} />
        <div className="pmkt__asof">
          <AsOfLine mix={mix} price={prices.length > 0 ? PRICE_HELP : undefined} />
        </div>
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
        {opened?.series && opened.row ? <Detail key={opened.id} line={opened} series={opened.series} row={opened.row} period={period} /> : null}
      </Sheet>
    </>
  )
}

/** The class of a change, by the app's one colour rule: a price's sign, neutral for a rate, none for a failed check. */
const changeClass = (row: MarketRow, period: MarketPeriod): string => lookClass(changeLook(row[periodKey(period)] as number | null, row))

/** What is said under a name: the warnings in their colour, then what only describes the line. */
function Marks({ line }: { line: Line }) {
  return (
    <span>
      {line.flags.length > 0 ? <span className="pmkt__flags">{line.flags.join(' · ')}</span> : null}
      {line.flags.length > 0 && line.note ? ' · ' : null}
      {line.note ? <span className="pmkt__note">{line.note}</span> : null}
    </span>
  )
}

function Value({ line, period }: { line: Line; period: MarketPeriod }) {
  const { row, series } = line
  if (row === null || series === null || row.last === null) return <span className="pmkt__none">자료 없음</span>
  const closes = periodCloses(series, period)
  return (
    <span className="pmkt__value">
      <span className="pmkt__spark">{closes.length > 1 ? <Sparkline values={closes} label={`${PERIOD_WORDS[period]} 종가 추이`} /> : null}</span>
      <span className={`pmkt__change ${changeClass(row, period)}`} data-testid={`phone-market-change-${line.id}`}>
        {changeText(row[periodKey(period)] as number | null, row.kind)}
      </span>
    </span>
  )
}

function Detail({ line, series, row, period }: { line: Line; series: MarketSeries; row: MarketRow; period: MarketPeriod }) {
  const { quote } = line
  const rate = row.kind === 'rate'
  const unit = rate ? '%' : ''
  const fromHigh = (value: number | null, date: string | null) => (value === null ? '—' : `${signedPct(value)} (${date})`)
  return (
    <div className="pmkt__detail">
      <BigNumber
        value={quote ? `$${plain(row.last!, 2)}` : levelWithUnit(row, row.last!)}
        note={
          <>
            <span className={changeClass(row, period)}>{changeText(row[periodKey(period)] as number | null, row.kind)}</span>
            {` ${PERIOD_WORDS[period]} · 기준일 ${row.asOf}`}
          </>
        }
      />
      {quote ? (
        <p className="pmkt__fact">
          <span className={changeClass(row, '1D')}>{quote.change === null ? '—' : `${usdChange(quote.change)} (${changeText(row.change1d, row.kind)})`}</span>
          {` · ${dayText(row.asOf!)} 종가${quote.previousDate === null ? '' : ` · ${dayText(quote.previousDate)} 대비`}`}
        </p>
      ) : null}
      {line.flags.length > 0 || line.note ? <p className="pmkt__marks"><Marks line={line} /></p> : null}
      {row.check.state === 'needsReview' ? <p className="pmkt__flags">{reviewReason(row)}</p> : null}
      <MarketChart phone period="ALL" series={series} />
      <CardList label="52주">
        <CardRow title="52주 위치" detail={row.low52 === null || row.high52 === null ? undefined : `최저 ${plain(row.low52, 2)}${unit} · 최고 ${plain(row.high52, 2)}${unit}`} value={<RangeBar row={row} />} />
        {rate ? null : <CardRow title="52주 고점 대비" value={fromHigh(row.fromHigh52, row.high52Date)} />}
        {rate ? null : <CardRow title="전고점 대비" value={fromHigh(row.fromPeak, row.peakDate)} />}
      </CardList>
    </div>
  )
}
