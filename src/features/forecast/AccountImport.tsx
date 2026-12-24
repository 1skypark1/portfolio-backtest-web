// 계좌에서 가져오기 (docs/CONTRACT.md §10.21): the owner presses, sees what would go in and as of when, and confirms. What
// goes in is an ordinary edit of the form, so it shows as not saved. The preview goes away with the session, with the tab
// and with a form that is replaced or wiped (the panel around it is keyed by `generation`).

import { useEffect, useState } from 'react'
import type { Account, Status } from '../../api/gateway'
import { errorText } from '../../api/gatewaySession'
import { HelpTip } from '../../components/HelpTip'
import { StatusIcon, SelectField, Switch } from '../../components/controls'
import { ruleLabel } from '../../lib/rules'
import { codeLabel, HALTED_BY_LABEL } from '../account/labels'
import { kstLong, krw, usd } from '../account/money'
import { applyImport, importTarget, readValuation, type ImportChoice, type Valuation } from './accountImport'
import { tickerIn, type AssetChoice } from './ForecastInputs'
import { monthOf, portfolioSummary, type ForecastForm } from './planModel'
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
          계좌 평가액을 넣었습니다. {BASIS_TEXT} 저장은 「저장」을 눌러야 합니다.
        </p>
      ) : null}
    </div>
  )
}

const BASIS_TEXT = '취득가는 계좌에서 받지 못하므로 「취득가 합」은 직접 넣으세요.'

const UNKNOWN_TEXT: Record<Extract<Valuation, { kind: 'unknown' }>['reason'], string> = {
  'never-read': '게이트웨이가 아직 계좌를 읽지 못해 평가액을 모릅니다. 잠시 뒤에 다시 시도하세요.',
  'no-value': '평가액을 알 수 없습니다(시세나 환율이 빠졌습니다). 잠시 뒤에 다시 시도하세요.',
  'too-large': '평가액이 인생 계획이 담을 수 있는 금액(10조 원)을 넘습니다.',
}

interface PreviewProps {
  account: Account
  status: Status
  form: ForecastForm
  planMonth: string
  choices: readonly AssetChoice[]
  onCancel(): void
  onConfirm(choice: ImportChoice): void
}

/** What would go in, from the answers it is given. */
export function ImportPreview({ account, status, form, planMonth, choices, onCancel, onConfirm }: PreviewProps) {
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [withWeights, setWithWeights] = useState(false)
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
          <StatusIcon kind="warning" /> {UNKNOWN_TEXT[valuation.reason]}
        </p>
        <div className="forecast-actions">{cancel}</div>
      </div>
    )
  }
  const { amountKrw, rounded, weights } = valuation
  const taking = withWeights && weights.kind === 'ready' ? Object.fromEntries(weights.rows.map((r) => [r.assetId, r.weightPct])) : null
  // a read with no time is unknown above, so there is one here
  const accountMonth = monthOf(new Date(account.asOf!))
  const shown = krw(String(amountKrw))
  return (
    <div className="forecast-item" role="group" aria-label="계좌에서 가져올 값" data-testid="fc-account-preview">
      <p>
        투자자산에 넣을 금액 <b data-testid="fc-account-amount">{shown}</b>
      </p>
      <p className="note" data-testid="fc-account-asof">
        {kstLong(account.asOf)} (한국 시간) 기준 · 평가액 {usd(account.totalUsd)}, 환율 {account.fxUsdKrw}로 게이트웨이가 원화로 바꾼 값 {krw(account.totalKrw)}
        {rounded ? '(1원 미만은 반올림해 넣습니다)' : ''}
      </p>
      {account.stale ? (
        <p className="note forecast-warning" data-testid="fc-account-stale">
          <StatusIcon kind="warning" /> 계좌 값이 오래됐습니다. 마지막으로 읽은 값입니다.
        </p>
      ) : null}
      {status.halted ? (
        <div className="note forecast-warning" data-testid="fc-account-halted">
          <p>
            <StatusIcon kind="warning" /> 거래가 정지된 상태입니다. 마지막으로 읽은 값입니다. 정지한 쪽: {status.haltedBy ? (HALTED_BY_LABEL[status.haltedBy] ?? status.haltedBy) : '알 수 없음'}
          </p>
          <ul className="forecast-limits">
            {status.haltCodes.map((code) => (
              <li key={code}>
                <code>{code}</code> {codeLabel(code) === code ? '' : `— ${codeLabel(code)}`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="note" data-testid="fc-account-cash">
        달러 현금 {usd(account.cashUsd)}는 이 금액에 들어 있고, 원화 현금 {krw(account.cashKrw)}은 들어 있지 않습니다. 「현금」 칸{investments.length > 1 ? '과 다른 투자자산' : ''}은 바꾸지 않으니 같은 돈이 두 번 들어가지 않게 확인하세요.
      </p>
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
{' '}
        예금, 연금 등 다른 항목은 바꾸지 않습니다.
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
                '달러 현금은 비중에 넣지 않아, 가져온 금액 전부를 이 비중으로 굴리는 것으로 계산합니다.',
              ]}
            />
            {weights.dropped.length > 0 ? ` ${weights.dropped.join(', ')}은 0.01%가 안 되어 뺍니다.` : ''}
          </p>
          {taking ? (
            <p className="note" data-testid="fc-account-rule">
              {target?.growthKind === 'portfolio' && target.portfolio ? `지금 비중(${portfolioSummary(target.portfolio, tickerOf)})을 덮어씁니다. ` : ''}
              리밸런싱 규칙은 “{ruleLabel(target?.portfolio?.rebalance ?? { kind: 'none' })}”입니다. 상하한은 가져오지 않습니다.
            </p>
          ) : null}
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
      </p>
      <div className="forecast-actions">
        <button type="button" className="btn" data-testid="fc-account-confirm" onClick={() => onConfirm({ targetId: target?.id ?? null, amountKrw, weights: taking })}>
          넣기
        </button>
        {cancel}
      </div>
    </div>
  )
}
