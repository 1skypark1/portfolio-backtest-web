// 계좌에서 가져오기 (docs/CONTRACT.md §10.21): the owner presses, sees what would go in and as of when, and confirms. What
// goes in is an ordinary edit of the form, so it shows as not saved. The preview goes away with the session, with the tab
// and with a form that is replaced or wiped (the panel around it is keyed by `generation`).

import { useEffect, useState } from 'react'
import type { Account, Status } from '../../api/gateway'
import { errorText } from '../../api/gatewaySession'
import { HelpTip } from '../../components/HelpTip'
import { StatusIcon, SelectField, Switch } from '../../components/controls'
import { countBounds } from '../../lib/bounds'
import { weightText } from '../../lib/format'
import { ruleLabel } from '../../lib/rules'
import type { Bounds } from '../../engine/types'
import { haltedByText } from '../account/labels'
import { kstLong, krw, usd } from '../account/money'
import { HaltCodes } from '../account/parts'
import { applyImport, importTarget, readValuation, type ImportChoice, type Valuation } from './accountValuation'
import { tickerIn, type AssetChoice } from './ForecastInputs'
import { monthOf, portfolioSummary, type AssetDraft, type ForecastForm, type PortfolioCopy } from './planModel'
import type { Link } from './planSync'
import { useAccountImport } from './useAccountImport'

interface Props {
  link: Link
  /** Whether the forecast tab is the one on screen. */
  visible: boolean
  form: ForecastForm
  /** The month the amounts of the life plan are values of. */
  planMonth: string
  /** Whether the gateway holds what is on screen. */
  saved: boolean
  choices: readonly AssetChoice[]
  onChange(update: (form: ForecastForm) => Partial<ForecastForm>): void
  onLogin(): void
  /** A read answered that there is no session: the save state has to learn it too. */
  onSessionEnded(): void
}

export function AccountImport({ link, visible, form, planMonth, saved, choices, onChange, onLogin, onSessionEnded }: Props) {
  const { state, open, close } = useAccountImport()
  const [added, setAdded] = useState(false)
  const loggedOut = link === 'anon' || link === 'expired'

  useEffect(() => {
    if (!visible || loggedOut) {
      close()
      setAdded(false)
    }
  }, [visible, loggedOut, close])
  // once saved, the reminder to save has nothing left to say
  useEffect(() => {
    if (saved) setAdded(false)
  }, [saved])
  useEffect(() => {
    if (state.kind === 'login') onSessionEnded()
  }, [state.kind, onSessionEnded])

  const needsLogin = loggedOut || state.kind === 'login'
  return (
    <div className="forecast-import" data-testid="fc-account">
      {needsLogin ? (
        <button type="button" className="btn" data-testid="fc-account-login" onClick={onLogin}>
          계좌에서 가져오기(로그인 필요)
        </button>
      ) : state.kind === 'closed' || state.kind === 'failed' ? (
        <button
          type="button"
          className="btn"
          data-testid="fc-account-open"
          onClick={() => {
            setAdded(false)
            open()
          }}
        >
          계좌에서 가져오기
        </button>
      ) : null}
      {needsLogin ? null : state.kind === 'reading' ? (
        <p className="note" role="status" data-testid="fc-account-reading">
          계좌를 읽는 중입니다.
        </p>
      ) : state.kind === 'failed' ? (
        <p className="note forecast-warning" role="alert" data-testid="fc-account-failed">
          <StatusIcon kind="warning" /> {errorText(state.error)}
        </p>
      ) : state.kind === 'preview' ? (
        <ImportPreview
          account={state.account}
          status={state.status}
          form={form}
          planMonth={planMonth}
          choices={choices}
          onCancel={close}
          onConfirm={(choice) => {
            onChange((f) => applyImport(f, choice))
            setAdded(true)
            close()
          }}
        />
      ) : null}
      {added && !needsLogin ? (
        <p className="note" role="status" data-testid="fc-account-added">
          계좌 평가액을 넣었습니다. {BASIS_TEXT}
          {/* the same value as the saved one leaves nothing to save */}
          {saved ? '' : ' 저장은 「저장」을 눌러야 합니다. 저장하지 않은 입력은 로그아웃해도 이 화면에 남습니다.'}
        </p>
      ) : null}
    </div>
  )
}

// the field is drawn only with tax on and a growth that is not a fixed rate, so the sentence says when it is there
const BASIS_TEXT =
  '취득가는 계좌에서 받지 못하므로 「취득가 합」은 직접 넣으세요(세금 계산을 켜고 고정 수익률이 아닐 때 나오는 칸). 달러 매수 가능액이 있으면 그 원화 값도 취득가에 더해야 차익이 부풀지 않습니다.'

function unknownText(valuation: Extract<Valuation, { kind: 'unknown' }>): string {
  switch (valuation.reason) {
    case 'never-read':
      return '게이트웨이가 아직 계좌를 읽지 못해 평가액을 모릅니다. 잠시 뒤에 다시 시도하세요.'
    case 'no-value':
      return '평가액을 알 수 없습니다(시세나 환율이 빠졌거나 게이트웨이가 값을 내지 못했습니다). 잠시 뒤에 다시 시도하세요.'
    case 'too-large':
      return '평가액이 인생 계획이 담을 수 있는 금액(10조 원)을 넘습니다.'
    case 'won-holding':
      return `국내 종목(${valuation.symbols.join(', ')})이 있어 게이트웨이의 평가액을 쓸 수 없습니다(원화 시세를 달러로 더합니다). 「지금 금액」을 직접 넣으세요.`
  }
}

/** The halt and the age of the values. `shown` says that there are values on screen to call the last read ones. */
function AccountState({ account, status, shown }: { account: Account; status: Status; shown: boolean }) {
  // nothing read yet is not an old value
  const outdated = account.stale && account.asOf !== null
  const lastRead = shown ? ' 마지막으로 읽은 값입니다.' : ''
  return (
    <>
      {outdated ? (
        <p className="note forecast-warning" data-testid="fc-account-stale">
          <StatusIcon kind="warning" /> 계좌 값이 오래됐습니다.{lastRead}
        </p>
      ) : null}
      {status.halted ? (
        <div className="note forecast-warning" data-testid="fc-account-halted">
          <p>
            <StatusIcon kind="warning" /> 거래가 정지된 상태입니다.{outdated ? '' : lastRead} 정지한 쪽: {haltedByText(status.haltedBy)}
          </p>
          <HaltCodes codes={status.haltCodes} className="forecast-limits" />
        </div>
      ) : null}
    </>
  )
}

const boundsText = (bounds: Record<string, Bounds>, tickerOf: (id: string) => string) =>
  Object.entries(bounds)
    .filter(([, { minPct, maxPct }]) => minPct !== undefined || maxPct !== undefined)
    .map(([id, { minPct, maxPct }]) =>
      [tickerOf(id), minPct === undefined ? '' : `${weightText(minPct)}% 이상`, maxPct === undefined ? '' : `${weightText(maxPct)}% 이하`].filter(Boolean).join(' '),
    )
    .join(', ')

const portfolioText = (copy: PortfolioCopy, tickerOf: (id: string) => string) => `「${copy.name}」(${portfolioSummary(copy, tickerOf)})`

/** The way an item grows now, when it is not a portfolio, and what of it stops being used. */
function otherGrowth(item: AssetDraft, tickerOf: (id: string) => string): { from: string; unused: string } {
  if (item.growthKind === 'proxy') {
    return item.proxyId === null ? { from: '대체 ETF(아직 안 고름)', unused: '' } : { from: `대체 ETF ${tickerOf(item.proxyId)}`, unused: ' 대체 ETF는 더 쓰지 않습니다.' }
  }
  return item.ratePct === null ? { from: '고정 수익률(아직 안 적음)', unused: '' } : { from: `고정 수익률 ${item.ratePct}%/년`, unused: ' 고정 수익률은 더 쓰지 않습니다.' }
}

/**
 * What taking the weights does to an investment that is there already. `after` is what `applyImport` will write, so the
 * sentences say the same thing as the confirm does.
 */
function WeightsEffect({ before, after, tickerOf }: { before: AssetDraft; after: PortfolioCopy; tickerOf: (id: string) => string }) {
  const previous = before.portfolio
  const other = before.growthKind === 'portfolio' ? null : otherGrowth(before, tickerOf)
  return (
    <div data-testid="fc-account-rule">
      {other ? (
        <p className="note forecast-warning">
          <StatusIcon kind="warning" /> 굴리는 방식이 {other.from}에서 포트폴리오로 바뀝니다.{other.unused}
        </p>
      ) : null}
      <p className="note">
        {previous
          ? `${other ? '전에 골라 둔 포트폴리오' : '지금 비중'} ${portfolioText(previous, tickerOf)}을 덮어씁니다. `
          : other
            ? ''
            : '포트폴리오를 아직 고르지 않았습니다. '}
        {portfolioText(after, tickerOf)}이 됩니다.
      </p>
      {previous?.bounds && countBounds(previous.bounds) > 0 ? (
        <p className="note forecast-warning">
          <StatusIcon kind="warning" /> 「{previous.name}」의 종목별 상하한({boundsText(previous.bounds, tickerOf)})은 지워집니다.
        </p>
      ) : null}
      <p className="note">리밸런싱 규칙은 “{ruleLabel(after.rebalance)}”입니다. 상하한은 가져오지 않습니다.</p>
    </div>
  )
}

interface PreviewProps {
  account: Account
  status: Status
  form: ForecastForm
  planMonth: string
  choices: readonly AssetChoice[]
  /** Whether 「비중도 가져오기」 starts on. Set by tests, which render without a click. */
  takeWeights?: boolean
  onCancel(): void
  onConfirm(choice: ImportChoice): void
}

/** What would go in, from the answers it is given. */
export function ImportPreview({ account, status, form, planMonth, choices, takeWeights = false, onCancel, onConfirm }: PreviewProps) {
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [withWeights, setWithWeights] = useState(takeWeights)
  const valuation = readValuation(account, choices)
  const tickerOf = tickerIn(choices)
  const investments = form.assets.filter((a) => a.kind === 'investment')
  const target = importTarget(form, chosenId)
  const cancel = (
    <button type="button" className="btn btn--quiet" data-testid="fc-account-cancel" onClick={onCancel}>
      취소
    </button>
  )
  if (valuation.kind === 'unknown') {
    return (
      <div className="forecast-item" data-testid="fc-account-preview">
        <p className="note forecast-warning" data-testid="fc-account-unknown">
          <StatusIcon kind="warning" /> {unknownText(valuation)}
        </p>
        <AccountState account={account} status={status} shown={false} />
        <div className="forecast-actions">{cancel}</div>
      </div>
    )
  }
  const { amountKrw, rounded, weights } = valuation
  const taking = withWeights && weights.kind === 'ready' ? Object.fromEntries(weights.rows.map((r) => [r.assetId, r.weightPct])) : null
  // a read with no time is unknown above, so there is one here
  const accountMonth = monthOf(new Date(account.asOf!))
  const shown = krw(String(amountKrw))
  const choice: ImportChoice = { targetId: target?.id ?? null, amountKrw, weights: taking }
  // the portfolio the confirm would write, taken from the same step that writes it
  const after = taking ? importTarget(applyImport(form, choice), choice.targetId)!.portfolio! : null
  // a fixed rate and an amount of 0 leave a cost basis unused (10.18 items 22 and 26)
  const basisCountsNow =
    form.tax.on && target !== null && amountKrw > 0 && (taking !== null || target.growthKind !== 'fixed') && (target.growthKind === 'fixed' || target.amountKrw === 0)
  return (
    <div className="forecast-item" role="group" aria-label="계좌에서 가져올 값" data-testid="fc-account-preview">
      <p>
        투자자산에 넣을 금액 <b data-testid="fc-account-amount">{shown}</b>
      </p>
      <p className="note" data-testid="fc-account-asof">
        {kstLong(account.asOf)} (한국 시간) 기준 · 평가액 {usd(account.totalUsd)}, 환율 {account.fxUsdKrw}로 게이트웨이가 원화로 바꾼 값 {krw(account.totalKrw)}
        {rounded ? '(1원 미만은 반올림해 넣습니다)' : ''}
      </p>
      <AccountState account={account} status={status} shown />
      <p className="note" data-testid="fc-account-cash">
        달러 매수 가능액 {usd(account.cashUsd)}는 이 금액에 들어 있고, 원화 현금 {krw(account.cashKrw)}은 들어 있지 않습니다. 「현금」 칸{investments.length > 1 ? '과 다른 투자자산' : ''}은 바꾸지 않으니 같은 돈이 두 번 들어가지 않게 확인하세요.
      </p>
      {status.liveOrders > 0 ? (
        <p className="note forecast-warning" data-testid="fc-account-orders">
          <StatusIcon kind="warning" /> 아직 끝나지 않은 주문이 {status.liveOrders}건 있어, 금액에서 그 주문만큼이 빠져 있을 수 있습니다.
        </p>
      ) : null}
      {planMonth !== accountMonth ? (
        <p className="note forecast-warning" data-testid="fc-account-month">
          <StatusIcon kind="warning" /> 이 인생 계획의 금액은 {planMonth} 말 기준입니다. 가져오는 값은 {accountMonth}의 값입니다.
        </p>
      ) : null}
      {investments.length > 1 && target ? (
        <SelectField
          label="넣을 투자자산"
          value={target.id}
          options={investments.map((a, i) => ({ id: a.id, label: `${i + 1}. ${a.name}` }))}
          onChange={setChosenId}
          testId="fc-account-target"
        />
      ) : null}
      <p className="note" data-testid="fc-account-effect">
        {target === null
          ? '투자자산 항목을 새로 만들어 넣습니다.'
          : target.amountKrw === null
            ? `「${target.name}」의 지금 금액에 넣습니다.`
            : `「${target.name}」의 지금 값 ${krw(String(target.amountKrw))}을 덮어씁니다.`}

        {target === null && after ? ` 포트폴리오 ${portfolioText(after, tickerOf)}으로 굴립니다.` : ''}
        {/* with no investment the left-over money went to cash (10.18 item 17) */}
        {target === null ? ' 남는 돈(월 투자액까지)은 이 항목에 투자합니다.' : ''} 예금, 연금 등 다른 항목은 바꾸지 않습니다.
      </p>
      {weights.kind === 'ready' ? (
        <>
          <Switch label="비중도 가져오기" checked={withWeights} onChange={setWithWeights} testId="fc-account-weights" />
          <ul className="note forecast-limits" data-testid="fc-account-rows">
            {weights.rows.map((r) => (
              <li key={r.symbol}>
                {r.symbol} {usd(r.valueUsd)} → {r.weightPct}%
              </li>
            ))}
          </ul>
          <p className="note">
            보유 종목의 평가액으로 나눈 비중
            <HelpTip
              title="계좌의 비중"
              paragraphs={[
                '같은 시각에 읽은 보유 종목의 달러 평가액으로 나눕니다.',
                '달러 매수 가능액은 비중에 넣지 않아, 가져온 금액 전부를 이 비중으로 굴리는 것으로 계산합니다.',
              ]}
            />
            {weights.dropped.length > 0 ? ` ${weights.dropped.join(', ')}은 0.01%가 안 되어 뺍니다.` : ''}
          </p>
          {target && after ? <WeightsEffect before={target} after={after} tickerOf={tickerOf} /> : null}
        </>
      ) : (
        <p className="note forecast-warning" data-testid="fc-account-no-weights">
          <StatusIcon kind="warning" />{' '}
          {weights.kind === 'blocked'
            ? `전망에 자료가 없는 종목(${weights.symbols.join(', ')})이 있어 비중은 가져오지 않고 금액만 가져옵니다.`
            : '보유 종목이 없어 금액만 가져옵니다.'}
        </p>
      )}
      {!taking && target?.growthKind === 'fixed' ? (
        <p className="note forecast-warning" data-testid="fc-account-fixed">
          <StatusIcon kind="warning" /> 「{target.name}」은 고정 수익률로 굴립니다. 굴리는 방식은 바꾸지 않습니다.
        </p>
      ) : null}
      <p className="note" data-testid="fc-account-basis">
        {BASIS_TEXT}
        {target && target.costBasisKrw !== null ? ` 지금 적은 취득가 합 ${krw(String(target.costBasisKrw))}은 그대로 둡니다.` : ''}
        {basisCountsNow && target?.costBasisKrw !== null ? ' 지금까지 쓰지 않던 이 값을 이제 세금 계산에 씁니다.' : ''}
      </p>
      <div className="forecast-actions">
        <button type="button" className="btn" data-testid="fc-account-confirm" onClick={() => onConfirm(choice)}>
          넣기
        </button>
        {cancel}
      </div>
    </div>
  )
}
