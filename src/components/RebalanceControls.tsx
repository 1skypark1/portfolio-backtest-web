// The rebalancing rule editor, used for the common rule and for per-portfolio overrides, with the timing written out.

import { useId, useState } from 'react'
import type { BandPolicy, RebalanceRule } from '../engine/types'
import { ALL_RULE_TIMINGS, RULE_CHOICES, choiceOf, ruleFromChoice, ruleHasBand, ruleLabel, ruleTiming, type RuleChoice, type RuleTiming } from '../lib/rules'
import { useStore } from '../state/store'
import { NumberField, Segmented } from './controls'
import { HelpTip } from './HelpTip'

const BAND_PRESETS = [3, 5] as const
const INHERIT = 'inherit'

interface RuleEditorProps {
  rule: RebalanceRule | undefined
  /** With this set, "follow the common rule" is offered and an unset rule means it. */
  inheritedRule?: RebalanceRule
  onChange(rule: RebalanceRule | undefined): void
  label: string
}

export function RuleEditor({ rule, inheritedRule, onChange, label }: RuleEditorProps) {
  const id = useId()
  const current = rule ?? inheritedRule ?? { kind: 'none' as const }
  const value = rule ? choiceOf(rule) : INHERIT
  // Kept apart from the value: typing 3 on the way to 3.5 must not turn the field back into the ±3 preset.
  const [customChosen, setCustomChosen] = useState(false)
  const hasBand = rule !== undefined && ruleHasBand(rule)
  const isPreset = hasBand && BAND_PRESETS.includes(rule.bandPct as 3 | 5)
  // A saved or imported custom value opens in custom mode too, or typing 3 on the way to 3.2 would close the field.
  if (hasBand && !isPreset && !customChosen) setCustomChosen(true)
  if (!hasBand && customChosen) setCustomChosen(false)
  const custom = customChosen || !isPreset

  return (
    <div className="rule-editor">
      <div className="field">
        <label htmlFor={id} className="field__label">
          {label}
        </label>
        <select
          id={id}
          className="select"
          value={value}
          data-testid="rule-select"
          onChange={(e) => {
            const next = e.currentTarget.value
            onChange(next === INHERIT ? undefined : ruleFromChoice(next as RuleChoice, current))
          }}
        >
          {inheritedRule ? <option value={INHERIT}>공통 규칙 따르기 ({ruleLabel(inheritedRule)})</option> : null}
          {RULE_CHOICES.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      </div>
      {rule?.kind === 'interval' ? <NumberField label="주기(개월)" value={rule.months} integer min={1} max={240} suffix="개월" onCommit={(months) => onChange({ kind: 'interval', months })} /> : null}
      {rule && ruleHasBand(rule) ? (
        <>
          <div className="rule-editor__band">
            <Segmented
              label="허용범위"
              value={custom ? 'custom' : String(rule.bandPct)}
              options={[...BAND_PRESETS.map((b) => ({ id: String(b), label: `±${b}%p` })), { id: 'custom', label: '직접 입력' }]}
              onChange={(next) => {
                setCustomChosen(next === 'custom')
                if (next !== 'custom') onChange({ ...rule, bandPct: Number(next) })
              }}
            />
            {custom ? <NumberField label="허용범위(±%p)" hideLabel value={rule.bandPct} max={100} decimals={2} suffix="%p" onCommit={(bandPct) => onChange({ ...rule, bandPct })} /> : null}
          </div>
          <Segmented<BandPolicy>
            label="이탈했을 때"
            value={rule.policy}
            options={[
              { id: 'full', label: '전체 복원' },
              { id: 'partial', label: '이탈 자산만 조정' },
            ]}
            onChange={(policy) => onChange({ ...rule, policy })}
          />
        </>
      ) : null}
    </div>
  )
}

/** What the chosen rule does and when, for the "?" beside 「리밸런싱」 (#42). */
const timingParagraphs = (timing: RuleTiming): string[] => [`실행 시점: ${timing.execution}`, `비용 반영: ${timing.cost}`]

function Timing({ timing }: { timing: RuleTiming }) {
  return (
    <dl className="timing">
      <dt>실행 시점</dt>
      <dd>{timing.execution}</dd>
      <dt>비용 반영</dt>
      <dd>{timing.cost}</dd>
    </dl>
  )
}

export function RebalanceControls() {
  const { state, dispatch } = useStore()
  const [showAll, setShowAll] = useState(false)
  const rule = state.settings.rebalance
  return (
    <section className="plate panel" aria-labelledby="rebalance-title" data-testid="rebalance-controls">
      <div className="title-tip">
        <h2 className="panel__title" id="rebalance-title">리밸런싱</h2>
        <HelpTip title="리밸런싱" paragraphs={timingParagraphs(ruleTiming(rule, state.settings.contributionPolicy))} />
      </div>
      <RuleEditor rule={rule} label="공통 규칙" onChange={(next) => next && dispatch({ type: 'setSettings', patch: { rebalance: next } })} />
      <button type="button" className="btn btn--quiet btn--block" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
        {showAll ? '규칙별 설명 닫기' : '모든 규칙의 시점 비교'}
      </button>
      {showAll ? (
        <div className="timing-all">
          {ALL_RULE_TIMINGS.map(({ label, timing }) => (
            <div key={label}>
              <h3 className="timing-all__name">{label}</h3>
              <Timing timing={timing} />
            </div>
          ))}
          <p className="note">포트폴리오 카드에서 그 포트폴리오만의 규칙을 따로 지정할 수 있습니다. 지정하면 공통 규칙보다 우선합니다.</p>
        </div>
      ) : null}
    </section>
  )
}
