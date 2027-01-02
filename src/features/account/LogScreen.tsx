// Log: what the gateway did and saw, newest first, and how real fills compare with the slippage the plans assume.
// The rows carry codes and fixed words only (docs/CONTRACT.md §8.12): no order id, account number or ledger text.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isKorean } from './blocked'
import { createLogFeed, type LogFeed, type LogFeedState } from './logFeed'
import { LOG_KINDS, codeLabel, kindLabel, sideLabel, sideTone, ledgerOk } from './labels'
import { diffTone, kst, pctText, signedPctText, usd } from './money'
import { useSession } from './session'
import { Card, Columns, ErrorBox, Loaded, SlowRetry } from './ui'
import { useResource } from './useResource'

/** What the fills card explains, behind the "?" on its title (#42): how to read the averages, or when the first fills appear. */
const FILLS_HELP = {
  empty: { title: '체결 기록', paragraphs: ['토스 앱에서 낸 주문이 체결되고 대사가 끝나면 여기에 쌓입니다.'] },
  filled: {
    title: '체결과 시뮬레이션 가정',
    paragraphs: [
      '평균 차이가 가정보다 늘 크면 백테스트의 거래 비용 가정이 낙관적이라는 뜻입니다. 양수는 불리한 쪽입니다(매수가 기준가보다 비싸거나 매도가 싸게 체결됨). “사건” 목록의 체결 줄도 같은 부호입니다. 기준은 계획을 만든 시세이고, 종가와의 차이는 그날 종가가 정해진 뒤에 채워집니다. 국내 종목은 종가와 비교하지 않습니다.',
    ],
  },
} as const

/** On a phone the frame has the title (PhoneHead), and the events come first. */
export function LogScreen({ phone = false }: { phone?: boolean }) {
  const session = useSession()
  const { status } = session
  const fills = useResource((signal, gw) => gw.getFillsSummary(signal), [])
  const healthy = ledgerOk(status)

  const summaries = (
    <>
    <Card title="체결과 시뮬레이션 가정" testId="fills-summary" help={fills.state.status === 'ready' ? FILLS_HELP[fills.state.data.count === 0 ? 'empty' : 'filled'] : undefined}>
      <Loaded resource={fills.state} reload={fills.reload} what="체결 요약">
        {(f) =>
          f.count === 0 ? (
            <p className="acct-muted">체결 기록이 아직 없습니다.</p>
          ) : (
            <>
              <dl className="acct-facts">
                <div>
                  <dt>체결</dt>
                  <dd>{f.count}건 <span className="acct-muted">· {f.since}부터</span></dd>
                </div>
                <div>
                  <dt>계획 가격 대비 평균 차이</dt>
                  <dd className={`tone-${diffTone(f.meanDiffPct)}`}>{signedPctText(f.meanDiffPct)}</dd>
                </div>
                {f.meanCloseDiffPct !== undefined ? (
                  <div>
                    <dt>종가 대비 평균 차이</dt>
                    <dd className={`tone-${diffTone(f.meanCloseDiffPct)}`}>{signedPctText(f.meanCloseDiffPct)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>계획이 가정한 슬리피지</dt>
                  <dd>{pctText(f.assumedSlipPct)}</dd>
                </div>
              </dl>
            </>
          )
        }
      </Loaded>
    </Card>

    <Card title="장부" testId="ledger-state">
      <p className="acct-value">
        {healthy ? '정상' : '확인 필요'} <span className="acct-muted">· #{status.ledger.headSeq} · 해시 {status.ledger.headHashPrefix}</span>
      </p>
      <p className="acct-muted">
        마지막 대사 <span className="acct-when">{kst(status.ledger.lastReconcileAt)}</span> · {status.ledger.reconcileOk === null ? '아직 없음' : status.ledger.reconcileOk ? '이상 없음' : '이상 있음'} <span className="acct-when">(한국 시간)</span>
      </p>
    </Card>
    </>
  )

  return (
    <div className="acct-stack" data-testid="log">
      {phone ? (
        <>
          <Entries />
          {summaries}
        </>
      ) : (
        <>
          <h1 className="acct-h1">기록</h1>
          <Columns main={summaries} side={<Entries />} />
        </>
      )}
    </div>
  )
}

const VIRTUAL_THRESHOLD = 80
const ESTIMATED_ROW_HEIGHT = 76
const OVERSCAN = 10

function findScrollParent(node: HTMLElement): HTMLElement | null {
  let parent = node.parentElement
  while (parent) {
    const overflowY = getComputedStyle(parent).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') return parent
    parent = parent.parentElement
  }
  return null
}

function Entries() {
  const { gateway } = useSession()
  const [view, setView] = useState<LogFeedState>({ phase: 'loading', items: [], next: null, error: null, kind: '' })
  const feed = useRef<LogFeed | null>(null)
  const [kind, setKind] = useState('')
  const [tick, setTick] = useState(0)
  const listRef = useRef<HTMLOListElement>(null)
  const rowHeightRef = useRef(ESTIMATED_ROW_HEIGHT)
  const [windowRange, setWindowRange] = useState({ start: 0, end: VIRTUAL_THRESHOLD })

  useEffect(() => {
    const created = createLogFeed(gateway, setView)
    feed.current = created
    return () => created.dispose()
  }, [gateway])

  // The first page is read again when the filter changes or the retry is pressed.
  useEffect(() => {
    void feed.current?.load(kind)
  }, [kind, tick, gateway])

  const { phase: state, items, next, error } = view
  const virtualized = items.length > VIRTUAL_THRESHOLD

  useLayoutEffect(() => {
    if (!virtualized) return
    const list = listRef.current
    if (!list) return
    const scroller = findScrollParent(list)
    let raf = 0

    const update = (): void => {
      raf = 0
      const listRect = list.getBoundingClientRect()
      const viewportTop = scroller ? scroller.getBoundingClientRect().top : 0
      const viewportHeight = scroller ? scroller.clientHeight : window.innerHeight
      const offsetTop = listRect.top - viewportTop
      const step = rowHeightRef.current
      const visibleTop = Math.max(0, -offsetTop)
      const visibleBottom = Math.max(0, viewportHeight - offsetTop)
      const start = Math.max(0, Math.floor(visibleTop / step) - OVERSCAN)
      const end = Math.min(items.length, Math.max(start + 1, Math.ceil(visibleBottom / step) + OVERSCAN))
      setWindowRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
    }

    const schedule = (): void => {
      if (!raf) raf = requestAnimationFrame(update)
    }

    update()
    // Refine the estimated row stride from the first rendered slice so scrollbars track closely.
    if (list.children.length >= 2) {
      const first = list.children[0] as HTMLElement
      const last = list.children[list.children.length - 1] as HTMLElement
      const span = last.offsetTop + last.offsetHeight - first.offsetTop
      const gap = parseFloat(getComputedStyle(list).rowGap) || 0
      const measured = (span + gap) / list.children.length
      if (measured > 16 && Math.abs(measured - rowHeightRef.current) > 4) {
        rowHeightRef.current = measured
        update()
      }
    }

    const scrollTarget: EventTarget = scroller ?? window
    scrollTarget.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      scrollTarget.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [virtualized, items.length])

  const start = virtualized ? Math.min(windowRange.start, Math.max(0, items.length - 1)) : 0
  const end = virtualized ? Math.min(Math.max(windowRange.end, start + 1), items.length) : items.length
  const visible = virtualized ? items.slice(start, end) : items
  const step = rowHeightRef.current
  const listStyle = virtualized ? { paddingTop: `${start * step}px`, paddingBottom: `${(items.length - end) * step}px` } : undefined

  return (
    <Card title="사건" testId="log-entries">
      <label className="field">
        <span className="field__label">종류</span>
        <span className="pfield">
          <select className="select acct-select" value={kind} onChange={(event) => setKind(event.target.value)} data-testid="log-kind">
            <option value="">전체</option>
            {LOG_KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel(k)}
              </option>
            ))}
          </select>
        </span>
      </label>
      {state === 'loading' ? (
        <>
          <p className="acct-muted" role="status">기록을 읽는 중입니다.</p>
          <SlowRetry onRetry={() => setTick((t) => t + 1)} />
        </>
      ) : null}
      {state === 'error' ? <ErrorBox error={error} onRetry={() => setTick((t) => t + 1)} /> : null}
      {state !== 'loading' && state !== 'error' && items.length === 0 ? (
        <p className="acct-muted" data-testid="log-empty">
          기록이 없습니다.
        </p>
      ) : null}
      <ol ref={listRef} className="acct-list acct-log" start={virtualized ? start + 1 : undefined} style={listStyle}>
        {visible.map((item) => (
          <li className="acct-log__row" key={item.seq} data-testid="log-row">
            <div className="acct-log__head">
              <span className="acct-log__kind">{kindLabel(item.kind)}</span>
              <span className="acct-muted">{kst(item.at)}</span>
            </div>
            <p className="acct-value">{codeLabel(item.code)}</p>
            {item.symbol || item.qty !== undefined || item.priceUsd || item.kind === 'FILL_OBSERVED' ? (
              <p className="acct-muted">
                {item.symbol ?? ''}
                {item.side ? <span className={`tone-${sideTone(item.side)}`}> {sideLabel(item.side)}</span> : null}
                {item.qty !== undefined ? ` ${item.qty}주` : ''}
                {item.priceUsd ? ` · ${usd(item.priceUsd)}` : ''}
                {item.diffPct !== undefined ? (
                  <span className={`tone-${diffTone(item.diffPct)}`}>
                    {' '}
                    · 기준가 대비 {signedPctText(item.diffPct)}
                    {/* Without a side the sign cannot be read as favourable or not. */}
                    {item.side && diffTone(item.diffPct) !== 'flat' ? (
                      <>
                        {' '}
                        <span className="acct-when">{diffTone(item.diffPct) === 'up' ? '(불리)' : '(유리)'}</span>
                      </>
                    ) : null}
                  </span>
                ) : null}
                {/* A fill outside any plan has a close difference but no reference one, so this keys on the kind. */}
                {item.kind === 'FILL_OBSERVED' ? (
                  item.closeDiffPct !== undefined ? (
                    <span className={`tone-${diffTone(item.closeDiffPct)}`}>
                      {' '}
                      · 종가 대비 {signedPctText(item.closeDiffPct)}
                    </span>
                  ) : // A Korean fill never gets one (docs/CONTRACT.md §8.9 R8).
                  isKorean(item.symbol ?? '') ? null : (
                    <span> · 종가 전</span>
                  )
                ) : null}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      {next !== null && state !== 'error' ? (
        <button type="button" className="btn acct-btn acct-btn--block" disabled={state === 'more'} onClick={() => void feed.current?.more()} data-testid="log-more">
          {state === 'more' ? '읽는 중…' : '더 보기'}
        </button>
      ) : null}
    </Card>
  )
}
