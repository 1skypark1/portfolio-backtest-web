// The 시장 요약 (GLOSSARY): at the top of the tab, every market asset's change over the chosen period as ranked bars, with its 52주 위치.
// Prices and 금리 자산 are two blocks, each from the biggest rise to the biggest fall. Plain facts: no verdict, no signal. Explanations
// open from a "?" (HelpTip), they are not spread on the screen. The numbers come from summaryModel.ts, the same text the table uses.

import { useMemo, useRef, type KeyboardEvent } from 'react'
import { HelpTip } from '../../components/HelpTip'
import { plain } from '../../lib/format'
import type { MarketRow } from '../../lib/market'
import { asOfMix, lookClass, MARKET_PERIODS, summarizeByPeriod, USDKRW_STALE_DAYS, type AsOfMix, type MarketPeriod, type SummaryBlock, type SummaryEntry } from './summaryModel'
import './look.css'
import './summary.css'

const monthDay = (iso: string): string => iso.slice(5)

export function MarketSummary({ rows, period, onPeriod }: { rows: readonly MarketRow[]; period: MarketPeriod; onPeriod(period: MarketPeriod): void }) {
  const blocks = useMemo(() => summarizeByPeriod(rows, period), [rows, period])
  const mix = useMemo(() => asOfMix(rows), [rows])
  return (
    <section className="sum" aria-label="시장 요약" data-testid="market-summary">
      <h2 className="mkt__section-title">시장 요약</h2>
      <div className="sum__bar">
        <PeriodChips period={period} onPeriod={onPeriod} />
        <AsOfLine mix={mix} />
      </div>
      <div className="rk">
        {blocks.price.entries.length > 0 ? <Block block={blocks.price} mix={mix} period={period} /> : null}
        {blocks.rate.entries.length > 0 ? <Block block={blocks.rate} mix={mix} period={period} /> : null}
      </div>
    </section>
  )
}

export function PeriodChips({ period, onPeriod, labels }: { period: MarketPeriod; onPeriod(period: MarketPeriod): void; labels?: Record<MarketPeriod, string> }) {
  const group = useRef<HTMLDivElement>(null)
  // A radio group: one stop for Tab, the arrow keys move the choice.
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const at = MARKET_PERIODS.findIndex((p) => p.label === period)
    const to = (at + step + MARKET_PERIODS.length) % MARKET_PERIODS.length
    onPeriod(MARKET_PERIODS[to]!.label)
    requestAnimationFrame(() => group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus())
  }
  return (
    <div ref={group} className="chips" role="radiogroup" aria-label="기간" onKeyDown={onKeyDown}>
      {MARKET_PERIODS.map((p) => (
        <button key={p.label} type="button" role="radio" className="chip" aria-checked={p.label === period} tabIndex={p.label === period ? 0 : -1} data-testid={`market-period-${p.label}`} onClick={() => onPeriod(p.label)}>
          {labels?.[p.label] ?? p.label}
        </button>
      ))}
    </div>
  )
}

/** The fact stays on the screen ("기준일 2026-11-10 · 다른 날짜 9개"); the date-by-date count and what it means are behind the "?". */
/** `price` is the phone's: it says what the changes are made from under the same "?", not under a second one. */
export function AsOfLine({ mix, price }: { mix: AsOfMix; price?: readonly string[] }) {
  if (mix.latest === null) return null
  const dated =
    mix.otherCount > 0
      ? [
          '기준일은 자산마다 가장 최근 종가의 날짜입니다. 거래 시간과 휴장일, 갱신 주기가 달라 자산마다 다를 수 있습니다.',
          `${mix.others.map((o) => `${o.date}: ${o.count}개`).join(', ')}. 날짜가 다른 자산은 이름 옆에 그 날짜를 적었습니다.`,
        ]
      : []
  const paragraphs = [...dated, ...(mix.usdkrwBehind ? [USDKRW_HELP[mix.usdkrwBehind]] : []), ...(price ?? [])]
  return (
    <p className="sum__asof" data-testid="market-summary-asof">
      <span>
        기준일 <b>{mix.latest}</b>
        {mix.otherCount > 0 ? ` · 다른 날짜 ${mix.otherCount}개` : ''}
      </span>
      {paragraphs.length > 0 ? <HelpTip title={price ? '기준일과 가격 기준' : '기준일'} align="end" paragraphs={paragraphs} /> : null}
    </p>
  )
}

const USDKRW_SOURCE = '원/달러는 FRED의 뉴욕 정오 환율(DEXKOUS)입니다.'
export const USDKRW_HELP: Record<NonNullable<AsOfMix['usdkrwBehind']>, string> = {
  late: `${USDKRW_SOURCE} 한 주치를 모아 한 번에 발표해서 기준일이 며칠 늦는 것이 보통이고, 평일 ${USDKRW_STALE_DAYS}일을 넘게 밀리면 「확인 필요」로 표시합니다.`,
  review: `${USDKRW_SOURCE} 한 주치를 모아 한 번에 발표하지만, 지금은 보통의 지연(평일 ${USDKRW_STALE_DAYS}일)을 넘었거나 다른 검사에 걸려 「확인 필요」로 표시했습니다.`,
}
export const PRICE_HELP = ['분배금을 더하지 않은 종가의 변화(가격 기준)입니다. 배당이 큰 자산(SCHD 등)은 총수익보다 낮게 보입니다.']
export const RATE_HELP = ['금리 자산(미국 국채 금리, 금리차)은 수익률이 아니라 금리 수준의 변화를 bp(0.01%p)로 봅니다.', '금리가 오르내리는 것은 좋고 나쁨이 아니어서 빨강·파랑 대신 회색으로 그립니다.']

function Block({ block, mix, period }: { block: SummaryBlock; mix: AsOfMix; period: MarketPeriod }) {
  const rate = block.kind === 'rate'
  const name = rate ? '금리' : '가격'
  const title = `${name} · ${period} 높은 순`
  return (
    <section className="rk__block" aria-label={title} data-testid={`market-summary-block-${block.kind}`}>
      <h3 className="rk__title">
        <span>{title}</span>
        <HelpTip
          title={rate ? '금리 변화' : '가격 기준 변화'}
          align={rate ? 'end-wide' : 'start'}
          paragraphs={[
            ...(rate ? RATE_HELP : PRICE_HELP),
            block.scaleText === null
              ? '막대 길이는 이 기간에서 가장 크게 움직인 자산에 맞춥니다.'
              : `막대 길이는 이 기간에서 가장 크게 움직인 자산(±${block.scaleText})에 맞춘 길이입니다. 52주 위치 선은 왼쪽 끝이 저점, 오른쪽 끝이 고점입니다.`,
          ]}
        />
      </h3>
      <ul className="rk__rows">
        {block.entries.map((entry) => (
          <EntryRow key={entry.row.id} entry={entry} latest={mix.latest} />
        ))}
      </ul>
      <div className="rk__axis" aria-hidden="true">
        <span />
        {block.scaleText === null ? (
          <span />
        ) : (
          <span>
            <em>−{block.scaleText}</em>
            <em>0</em>
            <em>+{block.scaleText}</em>
          </span>
        )}
        <span />
        <span className="rk__axis-pos">52주</span>
      </div>
    </section>
  )
}

function EntryRow({ entry, latest }: { entry: SummaryEntry; latest: string | null }) {
  const { row } = entry
  const review = entry.look === 'review'
  const other = row.asOf !== null && row.asOf !== latest
  // The bar grows from the centre line: to the left for a fall, to the right for a rise. Half the track is a full scale.
  const share = entry.share
  const width = share === null ? 0 : Math.max(Math.abs(share) * 50, 0.4)
  const left = share !== null && share < 0 ? 50 - width : 50
  return (
    <li className="rk__row" data-testid={`market-summary-row-${row.id}`} data-kind={row.kind} data-look={entry.look}>
      <span className="rk__name">
        {row.name}
        {other ? (
          <span className="rk__date" title={`기준일 ${row.asOf}`}>
            {monthDay(row.asOf!)}
          </span>
        ) : null}
        {review ? (
          <span className="rk__flag" data-testid={`market-summary-flag-${row.id}`}>
            확인 필요
          </span>
        ) : null}
      </span>
      <span className="rk__track" aria-hidden="true">
        {share === null ? null : <span className="rk__bar" style={{ left: `${left.toFixed(2)}%`, width: `${width.toFixed(2)}%` }} />}
      </span>
      {/* A missing change is a dash, not a change of 0: its look comes from changeLook like any other (a price's dash is faded, a 확인 필요 or 금리 row's dash is that row's ink). */}
      <span className={`rk__val ${lookClass(entry.look)}`} data-testid={`market-summary-value-${row.id}`}>
        {entry.text}
      </span>
      <PositionMark position={entry.position} low={row.low52} high={row.high52} />
    </li>
  )
}

/** 52주 위치: a hairline with a mark, never coloured. Blank (a dashed line, no mark) when the series is too short; it is not estimated. */
function PositionMark({ position, low, high }: { position: number | null; low: number | null; high: number | null }) {
  if (position === null || low === null || high === null) {
    return <span className="rk__pos rk__pos--none" role="img" aria-label="52주 위치 없음" data-position="none" title="52주 위치가 없습니다(52주 시계열이 모자라거나 52주 고점과 저점이 같습니다)" />
  }
  const percent = Math.round(position * 100)
  return (
    <span className="rk__pos" role="img" aria-label={`52주 위치 ${percent}%`} data-position={percent} title={`52주 위치 ${percent}% (최저 ${plain(low, 2)} · 최고 ${plain(high, 2)})`}>
      <i style={{ left: `${(position * 100).toFixed(1)}%` }} />
    </span>
  )
}
