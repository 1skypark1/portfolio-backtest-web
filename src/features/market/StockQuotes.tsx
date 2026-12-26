// The 「빅테크 · 버크셔」 block at the top of the 시장 tab (CONTRACT 9.8). Every stock is listed, a missing or old one saying so in words;
// the numbers come from stockModel.ts. A stock opens the same detail chart as a row of the table.

import { HelpTip } from '../../components/HelpTip'
import { plain } from '../../lib/format'
import { Sparkline } from './Sparkline'
import { dayText, type StockQuote } from './stockModel'
import { changeLook, changeText, lookClass } from './summaryModel'
import './look.css'
import './stocks.css'

export const STOCK_HELP = [
  '기준일의 USD 종가와 그 직전 종가에 대한 등락입니다. 분할은 조정하고 배당은 더하지 않은 가격 기준입니다.',
  '실시간 시세가 아닙니다. 데이터 업데이트가 마지막으로 받은 완료된 거래일의 값입니다.',
  '빠진 날이 있으면 비교한 날짜가 그만큼 앞섭니다.',
  '“자료 없음”은 시장 파일에 그 종목의 종가가 없다는 뜻입니다. 데이터 업데이트가 받아 오면 보입니다.',
]

/** "+$1.23" / "−$1.23" / "$0.00": the sign follows the cents as shown. */
export function usdChange(value: number): string {
  const body = plain(Math.abs(value), 2)
  const sign = /[1-9]/.test(body) ? (value > 0 ? '+' : '−') : ''
  return `${sign}$${body}`
}

export function StockQuotes({ quotes, openId, onOpen }: { quotes: readonly StockQuote[]; openId: string | null; onOpen(id: string): void }) {
  return (
    <section className="quotes" aria-labelledby="quotes-title" data-testid="market-quotes">
      <div className="quotes__head">
        <h2 id="quotes-title" className="mkt__section-title">
          빅테크 · 버크셔
        </h2>
        <HelpTip
          title="빅테크 · 버크셔"
          paragraphs={STOCK_HELP}
        />
        <p className="quotes__unit">USD 종가</p>
      </div>
      <ul className="quotes__list">
        {quotes.map((quote) => (
          <Quote key={quote.id} quote={quote} selected={quote.id === openId} onOpen={() => onOpen(quote.id)} />
        ))}
      </ul>
    </section>
  )
}

function Quote({ quote, selected, onOpen }: { quote: StockQuote; selected: boolean; onOpen(): void }) {
  const { row } = quote
  const { review } = quote
  const id = (
    <span className="quote__id">
      <span className="quote__ticker">{quote.ticker}</span>
      <span className="quote__company">{quote.company}</span>
    </span>
  )
  const why = review ? <HelpTip title={`${quote.ticker} 확인 필요 사유`} align="end" paragraphs={[quote.reasons.length === 0 ? '시장 검사에 걸렸습니다. 파일에 적힌 사유는 없습니다.' : `시장 검사에서 걸렸습니다: ${quote.reasons.join(', ')}.`]} /> : null

  if (row === null || row.last === null || row.asOf === null) {
    return (
      <li className="quote quote--missing" data-testid={`market-quote-${quote.id}`} data-status="missing">
        <div className="quote__body">
          {id}
          <span className="quote__none">자료 없음</span>
        </div>
        {review ? (
          <p className="quote__flags">
            <span>확인 필요</span>
            {why}
          </p>
        ) : null}
      </li>
    )
  }

  const look = changeLook(row.change1d, row)
  const flags = [
    ...(quote.daysBehind === null ? [] : [`${quote.daysBehind}거래일 지남`]),
    ...(quote.older ? ['이전 날짜'] : []),
    ...(review ? ['확인 필요'] : []),
  ]
  return (
    <li className="quote" data-testid={`market-quote-${quote.id}`} data-status={flags.length > 0 ? 'flagged' : 'ok'}>
      <button type="button" className="quote__body quote__open" data-testid={`market-quote-open-${quote.id}`} aria-pressed={selected} aria-controls="market-detail" onClick={onOpen}>
        {id}
        <span className="quote__spark">
          <Sparkline values={row.spark} />
          {/* The line has no axis: its ends are written as the file has them, when it has a year of them. */}
          {row.low52 === null || row.high52 === null ? null : (
            <span className="quote__range" data-testid={`market-quote-range-${quote.id}`}>
              <span>1년 최저 ${plain(row.low52, 2)}</span> <span>최고 ${plain(row.high52, 2)}</span>
            </span>
          )}
        </span>
        <span className="quote__price">{`$${plain(row.last, 2)}`}</span>
        <span className={`quote__chg ${lookClass(look)}`} data-look={look} data-testid={`market-quote-change-${quote.id}`}>
          {quote.change === null ? '—' : `${usdChange(quote.change)} (${changeText(row.change1d, row.kind)})`}
        </span>
        <span className="quote__date">
          {`${dayText(row.asOf)} 종가${quote.previousDate === null ? '' : ` · ${dayText(quote.previousDate)} 대비`}`}
        </span>
        <span className="visually-hidden">차트 {selected ? '닫기' : '열기'}</span>
      </button>
      {flags.length > 0 ? (
        <p className="quote__flags" data-testid={`market-quote-flags-${quote.id}`}>
          <span>{flags.join(' · ')}</span>
          {why}
        </p>
      ) : null}
    </li>
  )
}
