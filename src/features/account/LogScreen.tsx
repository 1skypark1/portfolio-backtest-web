// Log: what the gateway did and saw, newest first, and how real fills compare with the slippage the plans assume.
// The rows carry codes and fixed words only (docs/CONTRACT.md §8.12): no order id, account number or ledger text.

import { useEffect, useRef, useState } from 'react'
import { GatewayError, getFillsSummary, getLog, type LogItem } from '../../api/gateway'
import { LOG_KINDS, codeLabel, kindLabel, sideLabel, sideTone } from './labels'
import { diffTone, kst, pctText, signedPctText, usd } from './money'
import { useSession } from './session'
import { Card, ErrorBox, Loaded } from './ui'
import { useResource } from './useResource'

export function LogScreen() {
  const session = useSession()
  const { status } = session
  const fills = useResource((signal) => getFillsSummary(signal), [])
  const ledgerOk = status.ledger.chainOk && status.ledger.reconcileOk !== false

  return (
    <div className="acct-stack" data-testid="log">
      <h1 className="acct-h1">기록</h1>

      <Card title="체결과 시뮬레이션 가정" testId="fills-summary">
        <Loaded resource={fills.state} reload={fills.reload} what="체결 요약">
          {(f) =>
            f.count === 0 ? (
              <p className="acct-muted">체결 기록이 아직 없습니다. 토스 앱에서 낸 주문이 체결되고 대사가 끝나면 여기에 쌓입니다.</p>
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
                <p className="acct-muted">평균 차이가 가정보다 늘 크면 백테스트의 거래 비용 가정이 낙관적이라는 뜻입니다. 양수는 불리한 쪽입니다(매수가 기준가보다 비싸거나 매도가 싸게 체결됨). 아래 체결 줄도 같은 부호입니다. 기준은 계획을 만든 시세이고, 종가와의 차이는 그날 종가가 정해진 뒤에 채워집니다.</p>
              </>
            )
          }
        </Loaded>
      </Card>

      <Card title="장부" testId="ledger-state">
        <p className="acct-value">
          {ledgerOk ? '정상' : '확인 필요'} <span className="acct-muted">· #{status.ledger.headSeq} · 해시 {status.ledger.headHashPrefix}</span>
        </p>
        <p className="acct-muted">
          마지막 대사 {kst(status.ledger.lastReconcileAt)} · {status.ledger.reconcileOk === null ? '아직 없음' : status.ledger.reconcileOk ? '이상 없음' : '이상 있음'} (한국 시간)
        </p>
      </Card>

      <Entries />
    </div>
  )
}

function Entries() {
  const session = useSession()
  const [kind, setKind] = useState('')
  const [items, setItems] = useState<LogItem[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'more' | 'error'>('loading')
  const [error, setError] = useState<unknown>(null)
  const [tick, setTick] = useState(0)
  const generation = useRef(0)

  const read = async (before: number | undefined, replace: boolean): Promise<void> => {
    const mine = (generation.current += 1)
    setState(replace ? 'loading' : 'more')
    try {
      const page = await getLog({ ...(kind ? { kind } : {}), ...(before !== undefined ? { before } : {}) })
      if (mine !== generation.current) return
      setItems((old) => (replace ? page.items : [...old, ...page.items]))
      setNext(page.next)
      setState('ready')
    } catch (e) {
      if (mine !== generation.current) return
      if (e instanceof GatewayError && e.status === 401) {
        session.expire()
        return
      }
      setError(e)
      if (replace) {
        setItems([])
        setNext(null)
      }
      setState('error')
    }
  }

  useEffect(() => {
    void read(undefined, true)
    return () => {
      generation.current += 1
    }
    // The first page is read again when the filter changes or the retry is pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, tick])

  return (
    <Card title="사건" testId="log-entries">
      <label className="field">
        <span className="field__label">종류</span>
        <select className="select acct-select" value={kind} onChange={(event) => setKind(event.target.value)} data-testid="log-kind">
          <option value="">전체</option>
          {LOG_KINDS.map((k) => (
            <option key={k} value={k}>
              {kindLabel(k)}
            </option>
          ))}
        </select>
      </label>
      {state === 'loading' ? <p className="acct-muted" role="status">기록을 읽는 중입니다.</p> : null}
      {state === 'error' ? <ErrorBox error={error} onRetry={() => setTick((t) => t + 1)} /> : null}
      {state !== 'loading' && state !== 'error' && items.length === 0 ? (
        <p className="acct-muted" data-testid="log-empty">
          기록이 없습니다.
        </p>
      ) : null}
      <ol className="acct-list acct-log">
        {items.map((item) => (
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
                    {!item.side ? '' : diffTone(item.diffPct) === 'up' ? ' (불리)' : diffTone(item.diffPct) === 'down' ? ' (유리)' : ''}
                  </span>
                ) : null}
                {/* A fill outside any plan has a close difference but no reference one, so this keys on the kind. */}
                {item.kind === 'FILL_OBSERVED' ? (
                  item.closeDiffPct !== undefined ? (
                    <span className={`tone-${diffTone(item.closeDiffPct)}`}>
                      {' '}
                      · 종가 대비 {signedPctText(item.closeDiffPct)}
                    </span>
                  ) : (
                    <span> · 종가 전</span>
                  )
                ) : null}
              </p>
            ) : null}
          </li>
        ))}
      </ol>
      {next !== null && state !== 'error' ? (
        <button type="button" className="btn acct-btn acct-btn--block" disabled={state === 'more'} onClick={() => void read(next, false)} data-testid="log-more">
          {state === 'more' ? '읽는 중…' : '더 보기'}
        </button>
      ) : null}
    </Card>
  )
}
