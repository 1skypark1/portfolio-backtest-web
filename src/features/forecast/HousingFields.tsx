// The homes of a plan or of a scenario (CONTRACT 10.9): the home of today first, then each move. Used by both, so that a
// scenario is edited the way the plan is.

import { NumberField, SelectField, Switch } from '../../components/controls'
import type { FieldErrors } from './ForecastInputs'
import { FIELD_LABEL, HOME_KINDS, MAX_STAYS, newStay, type StayDraft, type StayField } from './housingModel'
import { stayName } from './planModel'

export const HOUSING_HELP = [
  '월세, 대출 상환, 보유비용은 여기에만 적습니다. 지출 항목에도 적으면 두 번 셉니다.',
  '전세와 월세의 보증금은 묶여 있다가 이사하는 달에 돌아옵니다. 계약은 2년마다 갱신하고, 인상률을 비우면 물가와 같이 오릅니다.',
  '집값은 오늘 금액으로 적고, 상승률을 비우면 물가와 같이 오릅니다. 대출은 원리금균등이고 갚는 금액은 오르지 않습니다.',
  '집을 사는 달에는 집값과 부대비용에서 대출을 뺀 돈을 냅니다. 대출액은 그때까지 집값과 같은 비율로 커집니다.',
  '이사하는 달에는 옛 집의 월세·상환·보유비용을 내고, 새 집의 것은 다음 달부터 냅니다. 자가에서 이사하면 그 집을 팔아 남은 대출을 갚습니다.',
  '주거비가 없는 곳(부모 집처럼)은 보증금과 월세가 0원인 월세로 적습니다. 관리비가 있는 전세는 월세를 고르고 월세 칸에 관리비를 적습니다.',
  '집과 보증금은 쓸 수 있는 자산과 경제적 자유에 들지 않고, 순자산에는 듭니다.',
]

type Errors = Pick<FieldErrors, 'of' | 'touch' | 'forget'>

interface ListProps {
  stays: StayDraft[]
  onChange(stays: StayDraft[]): void
  errors: Errors
  /** The key of a field, for its reason; `''` as the field is the prefix of one home's keys. */
  keyOf(stay: StayDraft, field: string): string
  testId: string
}

export function StayList({ stays, onChange, errors, keyOf, testId }: ListProps) {
  return (
    <>
      {stays.map((stay, index) => (
        <StayCard
          key={stay.id}
          stay={stay}
          index={index}
          errors={errors}
          keyOf={(field) => keyOf(stay, field)}
          onChange={(patch) => onChange(stays.map((s) => (s.id === stay.id ? { ...s, ...patch } : s)))}
          onRemove={() => {
            errors.forget(keyOf(stay, ''))
            onChange(stays.filter((s) => s.id !== stay.id))
          }}
          testId={`${testId}-${stay.id}`}
          // without it the next home would become the one of today, which is already paid for
          removable={index > 0 || stays.length === 1}
        />
      ))}
      {stays.length < MAX_STAYS ? (
        <button type="button" className="btn" data-testid={`${testId}-add`} onClick={() => onChange([...stays, newStay(stays)])}>
          {stays.length === 0 ? '지금 사는 곳 넣기' : '이사 추가'}
        </button>
      ) : (
        <p className="note">사는 곳은 {MAX_STAYS}개까지입니다.</p>
      )}
    </>
  )
}

interface CardProps {
  stay: StayDraft
  index: number
  errors: Errors
  keyOf(field: string): string
  onChange(patch: Partial<StayDraft>): void
  onRemove(): void
  testId: string
  removable: boolean
}

type NumberKey = Exclude<keyof StayDraft, 'id' | 'kind' | 'hasLoan'>

function StayCard({ stay, index, errors, keyOf, onChange, onRemove, testId, removable }: CardProps) {
  const first = index === 0
  const name = stayName(index)
  /** A field a home cannot be computed without reports its blankness once emptied. */
  const required = (field: StayField & NumberKey) => ({
    value: stay[field],
    onCommit: (v: number) => onChange({ [field]: v }),
    onClear: () => {
      errors.touch(keyOf(field))
      onChange({ [field]: null })
    },
    error: errors.of(keyOf(field)),
  })
  /** One that may be left empty. */
  const optional = (field: NumberKey) => ({
    value: stay[field],
    onCommit: (v: number) => onChange({ [field]: v }),
    onClear: () => onChange({ [field]: null }),
    error: errors.of(keyOf(field)),
  })
  return (
    <div className="forecast-item" role="group" aria-label={name} data-testid={testId}>
      <div className="forecast-item__head">
        <h3 className="forecast-item__title">{name}</h3>
        <button type="button" className="btn btn--quiet btn--destroy" aria-label={`${name} 삭제`} data-testid={`${testId}-remove`} disabled={!removable} onClick={onRemove}>
          삭제
        </button>
      </div>
      {removable ? null : <p className="note">지금 사는 곳은 이사를 모두 지운 뒤에 지울 수 있습니다.</p>}
      {first ? null : <NumberField label={FIELD_LABEL.from} suffix="세" integer max={120} {...required('from')} testId={`${testId}-from`} />}
      <SelectField label="거주 방식" value={stay.kind} options={HOME_KINDS} onChange={(kind) => onChange({ kind })} testId={`${testId}-kind`} />
      {stay.kind === 'own' ? (
        <>
          <NumberField label={first ? '지금 시세' : '집값(오늘 기준)'} suffix="원" grouped integer max={1e13} {...required('priceKrw')} testId={`${testId}-price`} />
          <NumberField label="집값 상승률" suffix="%/년" placeholder="물가와 같이" min={-50} max={50} decimals={2} {...optional('priceGrowthPct')} testId={`${testId}-price-growth`} />
          <div className="forecast-grid">
            {first ? null : (
              <NumberField
                label={FIELD_LABEL.acquisitionCostPct}
                suffix="%"
                min={0}
                max={100}
                decimals={2}
                {...required('acquisitionCostPct')}
                testId={`${testId}-acquisition`}
                help={{ title: '취득 부대비용', paragraphs: ['취득세, 중개비처럼 살 때 드는 돈을 집값의 비율로 적습니다.'] }}
              />
            )}
            <NumberField
              label="보유비용"
              suffix="%/년"
              min={0}
              max={100}
              decimals={2}
              {...required('holdingCostPct')}
              testId={`${testId}-holding`}
              help={{ title: '보유비용', paragraphs: ['재산세, 수선비, 관리비처럼 갖고 있는 동안 해마다 드는 돈을 집값의 비율로 적습니다. 매달 나눠 냅니다.'] }}
            />
          </div>
          <Switch label="대출" checked={stay.hasLoan} onChange={(hasLoan) => onChange({ hasLoan })} testId={`${testId}-loan`} />
          {stay.hasLoan ? (
            <>
              <NumberField label={first ? '남은 대출 잔액' : '대출액(오늘 집값 기준)'} suffix="원" grouped integer max={1e13} {...required('loanKrw')} testId={`${testId}-loan-amount`} />
              <div className="forecast-grid">
                <NumberField label={FIELD_LABEL.loanRatePct} suffix="%/년" min={0} max={50} decimals={2} {...required('loanRatePct')} testId={`${testId}-loan-rate`} />
                <NumberField label={first ? '남은 개월' : FIELD_LABEL.loanMonths} suffix="개월" integer min={1} max={600} {...required('loanMonths')} testId={`${testId}-loan-months`} />
              </div>
            </>
          ) : null}
          {first ? <p className="note">이미 산 집이라 들어가는 돈은 없고, 보유비용과 대출 상환만 냅니다.</p> : null}
        </>
      ) : (
        <>
          <NumberField label={FIELD_LABEL.depositKrw} suffix="원" grouped integer max={1e13} {...required('depositKrw')} testId={`${testId}-deposit`} />
          {stay.kind === 'monthlyRent' ? <NumberField label="월세(월)" suffix="원" grouped integer max={1e13} {...required('monthlyRentKrw')} testId={`${testId}-rent`} /> : null}
          <NumberField label="보증금·월세 인상률" suffix="%/년" placeholder="물가와 같이" min={-50} max={50} decimals={2} {...optional('growthPct')} testId={`${testId}-growth`} />
          {first ? <p className="note">이미 낸 보증금이라 현금에는 넣지 않습니다.</p> : null}
        </>
      )}
    </div>
  )
}
