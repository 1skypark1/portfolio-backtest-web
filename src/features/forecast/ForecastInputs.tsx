// The input panel: the ages, and the lists of incomes, expenses and assets that make up the life plan. Every list can be
// added to, edited and deleted here; the reasons a value cannot be used are shown under the field it belongs to.

import { useId, type ReactNode } from 'react'
import { HelpTip } from '../../components/HelpTip'
import { NumberField, SelectField, StatusIcon, Switch } from '../../components/controls'
import type { LabPortfolios } from '../../state/types'
import { DEFAULT_TAX, TAX_FIELDS,
  copyPortfolio,
  appliesAtAnotherAge,
  DEFAULT_INCOME_NAMES,
  fieldKey,
  neverApplies,
  newAsset,
  newExpense,
  newIncome,
  newScenario,
  EPISODES,
  MAX_SCENARIOS,
  portfolioSummary,
  type ScenarioDraft,
  type AssetDraft,
  type BoundDraft,
  type FlowDraft,
  type ForecastForm,
  type GrowthKind,
  type IncomeKind,
  type TaxDraft,
  stayKey,
  tickerIn,
  TAX_HELP,
  type AssetChoice,
} from './planModel'
import { HOUSING_HELP, StayList } from './HousingFields'
import { newStay, type StayDraft } from './housingModel'

export interface FieldErrors {
  /** The reason under a field, or `null`. */
  of(key: string): string | null
  /** A field the owner emptied, so that its blankness is reported even before the first result. */
  touch(key: string): void
  /** Why the engine could not compute a scenario, by scenario id. */
  scenario(id: string): string | null
  /** Drop what was remembered about an item that is deleted: the next one added may take its id. */
  forget(prefix: string): void
}

interface Props {
  form: ForecastForm
  onChange(patch: Partial<ForecastForm> | ((form: ForecastForm) => Partial<ForecastForm>)): void
  errors: FieldErrors
  lab: LabPortfolios | null
  choices: readonly AssetChoice[]
  /** 계좌에서 가져오기, at the top of the assets. */
  accountImport?: ReactNode
  /** The results show the condition a crash is read under, so this side may point at it. */
  crashRead?: boolean
}

const FIXED_WARNING = '고정 수익률의 한계는 결과의 「재료와 한계」에 있습니다.'
const PROXY_WARNING = '대체 가정: 데이터가 없는 자산을 고른 ETF 하나로 대신해 계산합니다.'

const INCOME_KINDS: readonly { id: IncomeKind; label: string }[] = [
  { id: 'work', label: '근로소득(은퇴하면 멈춤)' },
  { id: 'pension', label: '국민연금·연금 수령' },
  { id: 'other', label: '그 밖의 소득' },
]

const GROWTH_KINDS: readonly { id: GrowthKind; label: string }[] = [
  { id: 'portfolio', label: '백테스트 포트폴리오' },
  { id: 'proxy', label: '대체 ETF 하나' },
  { id: 'fixed', label: '고정 수익률(예금 등)' },
]

export function Inputs({ form, onChange, errors, lab, choices, accountImport, crashRead = false }: Props) {
  const tickerOf = tickerIn(choices)
  const investments = form.assets.filter((a) => a.kind === 'investment')
  const list =
    <T extends { id: string }>(key: 'assets' | 'incomes' | 'expenses') =>
    ({
      change: (id: string, patch: Partial<T>) => onChange((f) => ({ [key]: (f[key] as unknown as T[]).map((item) => (item.id === id ? { ...item, ...patch } : item)) })),
      remove: (id: string) => {
        errors.forget(fieldKey(key === 'assets' ? 'asset' : key === 'incomes' ? 'income' : 'expense', id, ''))
        onChange((f) => ({ [key]: (f[key] as unknown as T[]).filter((item) => item.id !== id) }))
      },
    })
  const assets = list<AssetDraft>('assets')
  const incomes = list<FlowDraft>('incomes')
  const expenses = list<FlowDraft>('expenses')

  return (
    <>
      <section className="plate panel" aria-label="나이">
        <h2 className="panel__title">나이</h2>
        <div className="forecast-grid">
          <NumberField label="지금 나이" suffix="세" integer max={119} value={form.currentAge} onCommit={(v) => onChange({ currentAge: v })} onClear={() => { errors.touch('currentAge'); onChange({ currentAge: null }) }} error={errors.of('currentAge')} testId="fc-current-age" />
          <NumberField
            label="지난 개월"
            suffix="개월"
            integer
            max={11}
            value={form.currentAgeMonths}
            onCommit={(v) => onChange({ currentAgeMonths: v })}
            testId="fc-current-months"
            help={{ title: '지난 개월', paragraphs: ['이번 달 말에 만 나이가 된 뒤 지난 달 수입니다. 모르면 0으로 둡니다.'] }}
          />
          <NumberField label="은퇴 나이" suffix="세" integer max={120} value={form.retirementAge} onCommit={(v) => onChange({ retirementAge: v })} onClear={() => { errors.touch('retirementAge'); onChange({ retirementAge: null }) }} error={errors.of('retirementAge')} testId="fc-retirement-age" />
          <NumberField label="끝 나이" suffix="세" integer min={1} max={120} value={form.endAge} onCommit={(v) => onChange({ endAge: v })} error={errors.of('endAge')} testId="fc-end-age" />
        </div>
      </section>

      <section className="plate panel" aria-label="소득">
        <h2 className="panel__title">
          소득
          <HelpTip
            title="소득"
            paragraphs={[
              '세금을 뺀 뒤의 월 금액을 오늘 금액으로 적습니다. 인상률을 비우면 물가와 같이 오릅니다.',
              '근로소득은 끝 나이와 상관없이 은퇴하면 멈춥니다. 국민연금은 조회한 월액을 받기 시작하는 나이부터 넣습니다.',
              '끝에 적은 나이는 그 생일 전 달까지입니다.',
            ]}
          />
        </h2>
        {form.incomes.map((item) => (
          <FlowCard
            key={item.id}
            list="income"
            item={item}
            form={form}
            errors={errors}
            onChange={(patch) => incomes.change(item.id, patch)}
            onRemove={() => incomes.remove(item.id)}
          />
        ))}
        <button type="button" className="btn" data-testid="fc-add-income" onClick={() => onChange((f) => ({ incomes: [...f.incomes, newIncome(f.incomes)] }))}>
          소득 추가
        </button>
      </section>

      <section className="plate panel" aria-label="지출">
        <h2 className="panel__title">
          지출
          <HelpTip
            title="지출"
            paragraphs={[
              '오늘 금액의 월 지출입니다. 인상률을 비우면 물가와 같이 오릅니다.',
              '나이 구간마다 다르게 쓰려면 항목을 나눠 시작과 끝을 적습니다. 끝에 적은 나이는 그 생일 전 달까지입니다.',
            ]}
          />
        </h2>
        {form.expenses.map((item) => (
          <FlowCard key={item.id} list="expense" item={item} form={form} errors={errors} onChange={(patch) => expenses.change(item.id, patch)} onRemove={() => expenses.remove(item.id)} />
        ))}
        <button type="button" className="btn" data-testid="fc-add-expense" onClick={() => onChange((f) => ({ expenses: [...f.expenses, newExpense(f.expenses)] }))}>
          지출 추가
        </button>
      </section>

      <section className="plate panel" aria-label="주택" data-testid="fc-housing">
        <h2 className="panel__title">
          주택
          <HelpTip title="주택" paragraphs={HOUSING_HELP} />
        </h2>
        <p className="note" data-testid="fc-housing-note">
          월세, 대출 상환, 보유비용은 여기에 적고 지출 항목에는 넣지 않습니다.
          {form.stays.length === 0 ? ' 사는 곳을 넣지 않으면 주거비는 지출에 적은 대로만 계산합니다.' : ''}
        </p>
        <StayList stays={form.stays} onChange={(stays) => onChange({ stays })} errors={errors} keyOf={(stay, field) => fieldKey('stay', stay.id, field)} testId="fc-stay" />
      </section>

      <section className="plate panel" aria-label="자산">
        <h2 className="panel__title">
          자산
          <HelpTip
            title="자산과 인출 순서"
            paragraphs={[
              '돈이 모자라면 현금, 투자자산(적은 순서), 꺼낼 수 있게 된 연금(적은 순서) 차례로 씁니다.',
              '연금자산은 꺼낼 수 있는 나이가 되기 전에는 불어나지만 지출에 쓰지 못합니다.',
              '포트폴리오는 고를 때의 비중과 리밸런싱 규칙을 복사해 둡니다. 백테스트에서 나중에 고쳐도 전망은 바뀌지 않습니다.',
            ]}
          />
        </h2>
        {accountImport}
        {form.assets.map((item) => (
          <AssetCard
            key={item.id}
            item={item}
            endAge={form.endAge}
            taxOn={form.tax.on}
            errors={errors}
            lab={lab}
            choices={choices}
            tickerOf={tickerOf}
            onChange={(patch) => assets.change(item.id, patch)}
            onRemove={() => {
              assets.remove(item.id)
              // The next item added may take this id; it must not inherit the choice.
              if (form.surplusAssetId === item.id) onChange({ surplusAssetId: null })
            }}
          />
        ))}
        <div className="forecast-actions">
          <button type="button" className="btn" data-testid="fc-add-asset" onClick={() => onChange((f) => ({ assets: [...f.assets, newAsset(f.assets, 'investment')] }))}>
            투자자산 추가
          </button>
          <button type="button" className="btn" data-testid="fc-add-pension" onClick={() => onChange((f) => ({ assets: [...f.assets, newAsset(f.assets, 'pension')] }))}>
            연금자산 추가
          </button>
        </div>
      </section>

      <section className="plate panel" aria-label="투자와 현금">
        <h2 className="panel__title">투자와 현금</h2>
        <NumberField
          label="월 투자액"
          suffix="원"
          grouped
          integer
          max={1e13}
          placeholder="남는 돈 전부"
          value={form.monthlyInvestmentKrw}
          onCommit={(v) => onChange({ monthlyInvestmentKrw: v })}
          onClear={() => onChange({ monthlyInvestmentKrw: null })}
          error={errors.of('monthlyInvestment.amountKrw')}
          testId="fc-monthly-investment"
          help={{
            title: '월 투자액',
            paragraphs: [
              '달마다 투자자산에 넣는 상한입니다. 오늘 금액이고 인상률을 비우면 물가와 같이 오릅니다. 넘는 돈은 현금에 쌓입니다. 비우면 남는 돈을 모두 투자합니다.',
              '차트와 표에서 “투자 원금”은 넣은 돈이고, “투자자산”은 그것의 평가액입니다.',
            ],
          }}
        />
        {form.monthlyInvestmentKrw !== null ? (
          <NumberField
            label="월 투자액 인상률"
            suffix="%/년"
            placeholder="물가와 같이"
            min={-50}
            max={50}
            decimals={2}
            value={form.monthlyInvestmentGrowthPct}
            onCommit={(v) => onChange({ monthlyInvestmentGrowthPct: v })}
            onClear={() => onChange({ monthlyInvestmentGrowthPct: null })}
            error={errors.of('monthlyInvestment.growthPct')}
            testId="fc-monthly-investment-growth"
          />
        ) : null}
        {investments.length === 0 ? (
          <p className="note forecast-warning" data-testid="fc-no-investment">
            <StatusIcon kind="warning" /> 투자자산이 없어 월 투자액은 쓰이지 않습니다. 남는 돈은 연금 납입이 있으면 그 뒤에 모두 현금에 쌓입니다.
          </p>
        ) : null}
        {investments.length > 1 ? (
          <SelectField
            label="남는 돈을 넣을 투자자산"
            value={investments.some((a) => a.id === form.surplusAssetId) ? form.surplusAssetId! : investments[0]!.id}
            options={investments.map((a, i) => ({ id: a.id, label: `${i + 1}. ${a.name}` }))}
            onChange={(id) => onChange({ surplusAssetId: id })}
            testId="fc-surplus"
          />
        ) : null}
        <div className="forecast-grid">
          <NumberField label="현금" suffix="원" grouped integer max={1e13} value={form.cashKrw} onCommit={(v) => onChange({ cashKrw: v })} onClear={() => { errors.touch('cash.amountKrw'); onChange({ cashKrw: null }) }} error={errors.of('cash.amountKrw')} testId="fc-cash" />
          <NumberField label="현금 금리(세후)" suffix="%/년" min={-50} max={50} decimals={2} value={form.cashRatePct} onCommit={(v) => onChange({ cashRatePct: v })} testId="fc-cash-rate" />
        </div>
      </section>

      <TaxSection tax={form.tax} errors={errors} onChange={(patch) => onChange((f) => ({ tax: { ...f.tax, ...patch } }))} />

      <section className="plate panel" aria-label="시나리오" data-testid="fc-scenarios">
        <h2 className="panel__title">
          시나리오
          <HelpTip title="시나리오" paragraphs={SCENARIO_HELP} />
        </h2>
        <p className="note">폭락이나 다른 거주 방식을 붙여 기본 계획과 같은 경로에서 비교합니다.{crashRead ? ' 폭락을 읽는 법은 결과의 「시나리오 비교」에 있습니다.' : ''}</p>
        {form.scenarios.map((item) => (
          <ScenarioCard
            key={item.id}
            item={item}
            // said once, however many crashes are typed in
            exemptNote={item.id === form.scenarios.find((s) => s.crashOn && s.crashKind === 'custom')?.id}
            baseStays={form.stays}
            errors={errors}
            onChange={(patch) => onChange((f) => ({ scenarios: f.scenarios.map((s) => (s.id === item.id ? { ...s, ...patch } : s)) }))}
            onRemove={() => {
              errors.forget(fieldKey('scenario', item.id, ''))
              onChange((f) => ({ scenarios: f.scenarios.filter((s) => s.id !== item.id) }))
            }}
          />
        ))}
        {form.scenarios.length < MAX_SCENARIOS ? (
          <button type="button" className="btn" data-testid="fc-add-scenario" onClick={() => onChange((f) => ({ scenarios: [...f.scenarios, newScenario(f.scenarios)] }))}>
            시나리오 추가
          </button>
        ) : (
          <p className="note">기본 계획과 함께 비교하는 시나리오는 {MAX_SCENARIOS}개까지입니다.</p>
        )}
      </section>

      <section className="plate panel" aria-label="가정">
        <h2 className="panel__title">가정</h2>
        <NumberField label="물가상승률" suffix="%/년" min={-50} max={50} decimals={2} value={form.inflationPct} onCommit={(v) => onChange({ inflationPct: v })} testId="fc-inflation" />
        <NumberField
          label="기대수익률 조정"
          suffix="%p"
          min={-20}
          max={20}
          decimals={2}
          value={form.returnAdjustPct}
          onCommit={(v) => onChange({ returnAdjustPct: v })}
          testId="fc-adjust"
          help={{ title: '기대수익률 조정', paragraphs: ['과거에서 뽑은 수익률에 연 배수로 곱합니다. 연 8%에서 −2를 넣으면 6%가 아니라 5.84%가 됩니다. 초단기 국채(SGOV), 고정 수익률, 현금에는 적용하지 않습니다.'] }}
        />
        <NumberField
          label="은퇴 가능 판정 확률"
          suffix="%"
          min={0.1}
          max={100}
          decimals={1}
          value={form.successThresholdPct}
          onCommit={(v) => onChange({ successThresholdPct: v })}
          error={errors.of('successThresholdPct')}
          testId="fc-threshold"
          help={{ title: '은퇴 가능 판정 확률', paragraphs: ['끝 나이까지 돈이 떨어지지 않은 경로가 이 비율 이상인 가장 이른 은퇴 나이를 은퇴 가능 시점으로 봅니다.'] }}
        />
        <NumberField
          label="경제적 자유 배수"
          suffix="배"
          min={0.1}
          max={1000}
          decimals={1}
          value={form.fiMultiple}
          onCommit={(v) => onChange({ fiMultiple: v })}
          error={errors.of('fiMultiple')}
          testId="fc-fi-multiple"
          help={{ title: '경제적 자유 배수', paragraphs: ['투자자산이 연 지출의 몇 배에 닿는 때를 이정표로 볼지 정합니다.'] }}
        />
      </section>
    </>
  )
}

const SCENARIO_HELP = [
  '시나리오는 기본 계획에서 바꾼 것만 담습니다. 기본 계획을 고치면 시나리오에도 반영됩니다. 거주 방식을 바꾼 시나리오는 사는 곳 전체를 갈아 끼우므로, 기본 계획의 사는 곳을 고쳐도 따라오지 않습니다.',
  '“은퇴할 때”는 은퇴 나이를 따라 움직입니다. 은퇴 가능 시점을 찾을 때도 후보 나이마다 그 나이에 폭락이 옵니다.',
  '폭락은 정한 나이의 첫 달부터 그 기간의 달을 덮어씁니다. 지금 나이를 적으면 첫 달부터이고, 지금보다 어린 나이는 받지 않습니다.',
]

const CRASH_KINDS: readonly { id: ScenarioDraft['crashKind']; label: string }[] = [
  { id: 'historical', label: '실제 위기를 끼워 넣기' },
  { id: 'custom', label: '하락률 직접 정하기' },
]

const CRASH_TIMES: readonly { id: ScenarioDraft['at']['mode']; label: string }[] = [
  { id: 'retirement', label: '은퇴할 때' },
  { id: 'age', label: '나이 지정' },
]

const FX_CHOICES: readonly { id: ScenarioDraft['fx']; label: string }[] = [
  { id: 'actual', label: '환율 실제대로' },
  { id: 'flat', label: '환율 변화 없음' },
]

interface ScenarioCardProps {
  item: ScenarioDraft
  exemptNote: boolean
  /** What "other homes" starts from. */
  baseStays: readonly StayDraft[]
  errors: FieldErrors
  onChange(patch: Partial<ScenarioDraft>): void
  onRemove(): void
}

function ScenarioCard({ item, exemptNote, baseStays, errors, onChange, onRemove }: ScenarioCardProps) {
  const key = (field: string) => fieldKey('scenario', item.id, field)
  const testId = `fc-scenario-${item.id}`
  const failure = errors.scenario(item.id)
  const clear = (field: string, patch: Partial<ScenarioDraft>) => () => {
    errors.touch(key(field))
    onChange(patch)
  }
  return (
    <div className="forecast-item" role="group" aria-label={item.name || '시나리오'} data-testid={testId}>
      <ItemHead name={item.name} onName={(name) => onChange({ name })} onRemove={onRemove} testId={testId} />
      <Switch label="폭락 넣기" checked={item.crashOn} onChange={(crashOn) => onChange({ crashOn })} testId={`${testId}-crash-on`} />
      {item.crashOn ? null : <p className="note">폭락을 끈 채 저장하면 폭락 설정은 남지 않습니다.</p>}
      {item.crashOn ? (
        <>
          <SelectField label="폭락 방식" value={item.crashKind} options={CRASH_KINDS} onChange={(crashKind) => onChange({ crashKind })} testId={`${testId}-kind`} />
          <SelectField label="시점" value={item.at.mode} options={CRASH_TIMES} onChange={(mode) => onChange({ at: { mode, age: item.at.age } })} testId={`${testId}-when`} />
          {item.at.mode === 'age' ? (
            <NumberField
              label="폭락 나이"
              suffix="세"
              integer
              max={120}
              value={item.at.age}
              onCommit={(age) => onChange({ at: { mode: 'age', age } })}
              onClear={clear('at', { at: { mode: 'age', age: null } })}
              error={errors.of(key('at'))}
              testId={`${testId}-age`}
            />
          ) : null}
          {item.crashKind === 'historical' ? (
            <>
              <SelectField
                label="구간"
                value={item.episode ?? ''}
                options={item.episode === null ? [{ id: '' as const, label: '구간 고르기' }, ...EPISODES] : EPISODES}
                onChange={(episode) => onChange({ episode: episode || null })}
                testId={`${testId}-episode`}
              />
              {errors.of(key('episode')) ? (
                <p className="field__problem" role="alert">
                  {errors.of(key('episode'))}
                </p>
              ) : null}
              <SelectField label="환율" value={item.fx} options={FX_CHOICES} onChange={(fx) => onChange({ fx })} testId={`${testId}-fx`} />
            </>
          ) : (
            <>
              <div className="forecast-grid">
                <NumberField
                  label="하락률"
                  suffix="%"
                  min={0.1}
                  max={99.9}
                  decimals={1}
                  value={item.dropPct}
                  onCommit={(dropPct) => onChange({ dropPct })}
                  onClear={clear('dropPct', { dropPct: null })}
                  error={errors.of(key('dropPct'))}
                  testId={`${testId}-drop`}
                />
                <NumberField
                  label="걸리는 개월"
                  suffix="개월"
                  integer
                  min={1}
                  max={120}
                  value={item.months}
                  onCommit={(months) => onChange({ months })}
                  onClear={clear('months', { months: null })}
                  error={errors.of(key('months'))}
                  testId={`${testId}-months`}
                />
              </div>
              {exemptNote ? <p className="note">초단기 국채(SGOV), 고정 수익률 자산, 현금에는 적용하지 않습니다.</p> : null}
            </>
          )}
        </>
      ) : null}
      <Switch
        label="거주 방식 바꾸기"
        checked={item.stays !== null}
        onChange={(on) => onChange({ stays: !on ? null : baseStays.length > 0 ? baseStays.map((stay) => ({ ...stay })) : [newStay([])] })}
        testId={`${testId}-housing-on`}
      />
      {item.stays !== null ? (
        <StayList stays={item.stays} onChange={(stays) => onChange({ stays: stays.length > 0 ? stays : null })} errors={errors} keyOf={(stay, field) => key(stayKey(stay, field))} testId={`${testId}-stay`} />
      ) : null}
      {!item.crashOn && item.stays === null ? (
        <p className="note" data-testid={`${testId}-nothing`}>
          바꾼 것이 없어 비교하지 않습니다.
        </p>
      ) : null}
      {failure ? (
        <p className="field__problem" role="alert" data-testid={`${testId}-failure`}>
          {failure}
        </p>
      ) : null}
    </div>
  )
}

const TAX_RATE_FIELDS = [
  ['capitalGainsPct', '양도세율', 'fc-tax-gains'],
  ['withholdingPct', '분배금 원천징수율', 'fc-tax-withholding'],
  ['pensionPct', '연금 세율', 'fc-tax-pension'],
] as const

function TaxSection({ tax, errors, onChange }: { tax: TaxDraft; errors: FieldErrors; onChange(patch: Partial<TaxDraft>): void }) {
  const clear = (field: keyof TaxDraft) => () => {
    errors.touch(`tax.${field}`)
    onChange({ [field]: null })
  }
  return (
    <section className="plate panel" aria-label="세금" data-testid="fc-tax">
      <h2 className="panel__title">
        세금(추정)
        <HelpTip title="세금 추정" paragraphs={TAX_HELP} />
      </h2>
      <Switch label="세금 계산" checked={tax.on} onChange={(on) => onChange({ on })} testId="fc-tax-on" />
      {tax.on ? (
        <div className="forecast-grid">
          {TAX_RATE_FIELDS.map(([field, label, testId]) => (
            <NumberField
              key={field}
              label={label}
              suffix="%"
              min={0}
              max={99.99}
              decimals={2}
              value={tax[field]}
              onCommit={(v) => onChange({ [field]: v })}
              onClear={clear(field)}
              error={errors.of(`tax.${field}`)}
              testId={testId}
            />
          ))}
          <NumberField
            label="양도세 기본공제(연)"
            suffix="원"
            grouped
            integer
            max={1e13}
            value={tax.deductionKrw}
            onCommit={(v) => onChange({ deductionKrw: v })}
            onClear={clear('deductionKrw')}
            error={errors.of('tax.deductionKrw')}
            testId="fc-tax-deduction"
          />
        </div>
      ) : (
        <p className="note">
          세금을 빼지 않고 계산합니다.{TAX_FIELDS.some(([field]) => tax[field] !== DEFAULT_TAX[field]) ? ' 고친 세율과 공제는 세금을 끈 채 저장하면 남지 않습니다.' : ''}
        </p>
      )}
    </section>
  )
}

function ItemHead({ name, onName, onRemove, testId }: { name: string; onName(name: string): void; onRemove(): void; testId: string }) {
  return (
    <div className="forecast-item__head">
      <input className="card__name-input forecast-item__name" aria-label="항목 이름" value={name} autoComplete="off" data-testid={`${testId}-name`} onChange={(e) => onName(e.currentTarget.value)} />
      <button type="button" className="btn btn--quiet btn--destroy" aria-label={`${name || '항목'} 삭제`} data-testid={`${testId}-remove`} onClick={onRemove}>
        삭제
      </button>
    </div>
  )
}

function BoundField({ side, bound, onChange, onTouch, error, testId }: { side: 'from' | 'to'; bound: BoundDraft; onChange(bound: BoundDraft): void; onTouch(): void; error: string | null; testId: string }) {
  const label = side === 'from' ? '시작' : '끝'
  const id = useId()
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="select" value={bound.mode} data-testid={`${testId}-mode`} onChange={(e) => onChange({ mode: e.currentTarget.value as BoundDraft['mode'], age: bound.age })}>
        <option value="none">{side === 'from' ? '처음부터' : '끝까지'}</option>
        <option value="retirement">{side === 'from' ? '은퇴부터' : '은퇴 때까지'}</option>
        <option value="age">나이 지정</option>
      </select>
      {bound.mode === 'age' ? (
        <NumberField
          label={`${label} 나이`}
          hideLabel
          suffix="세"
          integer
          max={120}
          value={bound.age}
          onCommit={(v) => onChange({ mode: 'age', age: v })}
          onClear={() => {
            onTouch()
            onChange({ mode: 'age', age: null })
          }}
          error={error}
          testId={testId}
        />
      ) : error ? (
        <p className="field__problem" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function FlowCard({ list, item, form, errors, onChange, onRemove }: { list: 'income' | 'expense'; item: FlowDraft; form: ForecastForm; errors: FieldErrors; onChange(patch: Partial<FlowDraft>): void; onRemove(): void }) {
  const key = (field: string) => fieldKey(list, item.id, field)
  const testId = `fc-${list}-${item.id}`
  const amount = errors.of(key('monthlyKrw'))
  return (
    <div className="forecast-item" role="group" aria-label={item.name || (list === 'income' ? '소득' : '지출')} data-testid={testId}>
      <ItemHead name={item.name} onName={(name) => onChange({ name })} onRemove={onRemove} testId={testId} />
      {list === 'income' ? (
        <SelectField
          label="종류"
          value={item.kind}
          options={INCOME_KINDS}
          onChange={(kind) => onChange({ kind, ...(Object.values(DEFAULT_INCOME_NAMES).includes(item.name) ? { name: DEFAULT_INCOME_NAMES[kind] } : {}) })}
          testId={`${testId}-kind`}
        />
      ) : null}
      <NumberField
        label={list === 'income' ? '월 금액(세후)' : '월 금액'}
        suffix="원"
        grouped
        integer
        max={1e13}
        value={item.monthlyKrw}
        onCommit={(v) => onChange({ monthlyKrw: v })}
        onClear={() => {
          errors.touch(key('monthlyKrw'))
          onChange({ monthlyKrw: null })
        }}
        error={amount}
        testId={`${testId}-amount`}
      />
      <NumberField
        label="인상률(명목)"
        suffix="%/년"
        placeholder="물가와 같이"
        min={-50}
        max={50}
        decimals={2}
        value={item.growthPct}
        onCommit={(v) => onChange({ growthPct: v })}
        onClear={() => onChange({ growthPct: null })}
        error={errors.of(key('growthPct'))}
        testId={`${testId}-growth`}
      />
      <div className="forecast-grid">
        <BoundField side="from" bound={item.from} onChange={(from) => onChange({ from })} onTouch={() => errors.touch(key('from'))} error={errors.of(key('from'))} testId={`${testId}-from`} />
        <BoundField side="to" bound={item.to} onChange={(to) => onChange({ to })} onTouch={() => errors.touch(key('to'))} error={errors.of(key('to'))} testId={`${testId}-to`} />
      </div>
      {neverApplies(item, form) ? (
        <p className="note forecast-warning" data-testid={`${testId}-empty`}>
          <StatusIcon kind="warning" />{' '}
          {appliesAtAnotherAge(item, form)
            ? '정한 은퇴 나이로는 해당하는 달이 없어 그 확률에 들어가지 않습니다. 은퇴를 옮기는 은퇴 가능 시점과 경제적 자유에는 들어갈 수 있습니다.'
            : '지금 나이, 은퇴 나이, 끝 나이로는 해당하는 달이 없어 계산에 들어가지 않습니다.'}
        </p>
      ) : null}
    </div>
  )
}

interface AssetCardProps {
  item: AssetDraft
  endAge: number
  /** The cost basis only matters with tax. */
  taxOn: boolean
  errors: FieldErrors
  lab: LabPortfolios | null
  choices: readonly AssetChoice[]
  tickerOf(id: string): string
  onChange(patch: Partial<AssetDraft>): void
  onRemove(): void
}

function AssetCard({ item, endAge, taxOn, errors, lab, choices, tickerOf, onChange, onRemove }: AssetCardProps) {
  const key = (field: string) => fieldKey('asset', item.id, field)
  const testId = `fc-asset-${item.id}`
  const portfolios = lab?.portfolios ?? []
  const portfolioError = errors.of(key('portfolio'))
  const proxyError = errors.of(key('proxy'))
  return (
    <div className="forecast-item" role="group" aria-label={item.name || '자산'} data-testid={testId}>
      <ItemHead name={item.name} onName={(name) => onChange({ name })} onRemove={onRemove} testId={testId} />
      <p className="forecast-item__kind">{item.kind === 'pension' ? '연금자산' : '투자자산'}</p>
      <NumberField
        label="지금 금액"
        suffix="원"
        grouped
        integer
        max={1e13}
        value={item.amountKrw}
        onCommit={(v) => onChange({ amountKrw: v })}
        onClear={() => {
          errors.touch(key('amountKrw'))
          onChange({ amountKrw: null })
        }}
        error={errors.of(key('amountKrw'))}
        testId={`${testId}-amount`}
      />
      <SelectField label="굴리는 방식" value={item.growthKind} options={GROWTH_KINDS} onChange={(growthKind) => onChange({ growthKind })} testId={`${testId}-growth`} />
      {item.growthKind === 'portfolio' ? (
        <div className="field">
          <select
            className="select"
            aria-label="백테스트 포트폴리오 복사"
            aria-invalid={portfolioError !== null}
            value=""
            data-testid={`${testId}-portfolio`}
            onChange={(e) => {
              const draft = portfolios.find((p) => p.id === e.currentTarget.value)
              if (draft && lab) onChange({ portfolio: copyPortfolio(draft, lab.commonRule) })
            }}
          >
            <option value="">{portfolios.length > 0 ? '백테스트 포트폴리오 복사' : '백테스트에 포트폴리오가 없습니다'}</option>
            {portfolios.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {item.portfolio ? (
            <p className="note" data-testid={`${testId}-portfolio-copy`}>
              <b>{item.portfolio.name}</b> — {portfolioSummary(item.portfolio, tickerOf)}
            </p>
          ) : null}
          {portfolioError ? (
            <p className="field__problem" role="alert">
              {portfolioError}
            </p>
          ) : null}
        </div>
      ) : item.growthKind === 'proxy' ? (
        <>
          <div className="field">
            <select className="select" aria-label="대체할 ETF" aria-invalid={proxyError !== null} value={item.proxyId ?? ''} data-testid={`${testId}-proxy`} onChange={(e) => onChange({ proxyId: e.currentTarget.value || null })}>
              <option value="">대체할 ETF 고르기</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.ticker}
                </option>
              ))}
            </select>
            {proxyError ? (
              <p className="field__problem" role="alert">
                {proxyError}
              </p>
            ) : null}
          </div>
          <p className="note forecast-warning" data-testid={`${testId}-warning`}>
            <StatusIcon kind="warning" /> {PROXY_WARNING}
          </p>
        </>
      ) : (
        <>
          <NumberField
            label="연 수익률(세후)"
            suffix="%/년"
            min={-50}
            max={50}
            decimals={2}
            value={item.ratePct}
            onCommit={(v) => onChange({ ratePct: v })}
            onClear={() => {
              errors.touch(key('ratePct'))
              onChange({ ratePct: null })
            }}
            error={errors.of(key('ratePct'))}
            testId={`${testId}-rate`}
          />
          <p className="note forecast-warning" data-testid={`${testId}-warning`}>
            <StatusIcon kind="warning" /> {FIXED_WARNING}
          </p>
        </>
      )}
      {item.kind === 'investment' && taxOn && item.growthKind !== 'fixed' ? (
        <>
          <NumberField
            label="취득가 합"
            suffix="원"
            grouped
            integer
            max={1e13}
            placeholder="지금 금액(차익 없음)"
            value={item.costBasisKrw}
            onCommit={(v) => onChange({ costBasisKrw: v })}
            onClear={() => onChange({ costBasisKrw: null })}
            error={errors.of(key('costBasisKrw'))}
            testId={`${testId}-basis`}
            help={{ title: '취득가 합', paragraphs: ['지금 가진 것을 산 원화 금액의 합입니다. 팔 때 양도차익을 계산합니다. 비우면 지금 금액이 취득가라서 지금까지의 차익은 없다고 봅니다.'] }}
          />
          {item.amountKrw === 0 ? (
            <p className="note" data-testid={`${testId}-basis-unused`}>
              지금 금액이 0원이라 취득가 합은 쓰이지 않습니다.
            </p>
          ) : null}
        </>
      ) : null}
      {item.kind === 'pension' ? (
        <>
          <NumberField
            label="꺼낼 수 있는 나이"
            suffix="세"
            integer
            max={120}
            value={item.accessAge}
            onCommit={(v) => onChange({ accessAge: v })}
            onClear={() => {
              errors.touch(key('accessAge'))
              onChange({ accessAge: null })
            }}
            error={errors.of(key('accessAge'))}
            testId={`${testId}-access`}
          />
          {item.accessAge !== null && item.accessAge >= endAge ? (
            <p className="note forecast-warning" data-testid={`${testId}-never-opens`}>
              <StatusIcon kind="warning" /> 끝 나이({endAge}세) 이상이라 이 연금은 지출에 쓰이지 않습니다.
            </p>
          ) : null}
          <NumberField
            label="은퇴 전까지 월 납입"
            suffix="원"
            grouped
            integer
            max={1e13}
            placeholder="없음"
            value={item.contributionKrw}
            onCommit={(v) => onChange({ contributionKrw: v })}
            onClear={() => onChange({ contributionKrw: null })}
            error={errors.of(key('contributionKrw'))}
            testId={`${testId}-contribution`}
          />
          {item.contributionKrw ? (
            <div className="forecast-grid">
              <SelectField
                label="누가 내나"
                value={item.contributionSource}
                options={[
                  { id: 'household', label: '본인(남는 돈에서)' },
                  { id: 'employer', label: '회사(월급 밖)' },
                ]}
                onChange={(contributionSource) => onChange({ contributionSource })}
                testId={`${testId}-source`}
              />
              <NumberField
                label="납입 인상률"
                suffix="%/년"
                placeholder="물가와 같이"
                min={-50}
                max={50}
                decimals={2}
                value={item.contributionGrowthPct}
                onCommit={(v) => onChange({ contributionGrowthPct: v })}
                onClear={() => onChange({ contributionGrowthPct: null })}
                testId={`${testId}-contribution-growth`}
              />
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}
