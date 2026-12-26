// Period presets and custom dates.

import { wholeFigures } from './Day'
import { useEffect, useId, useState } from 'react'
import { PERIOD_PRESETS, resolvePeriod } from '../state/period'
import { useStore } from '../state/store'
import type { PeriodPreset } from '../state/types'
import { Segmented } from './controls'
import { useRun } from './RunContext'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Commits only complete dates, so a half-typed year does not raise an engine error on each key. */
function DateField({ label, value, min, max, onCommit, testId }: { label: string; value: string; min: string; max: string; onCommit(value: string): void; testId: string }) {
  const id = useId()
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const unfinished = !ISO_DATE.test(text)
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      <span className={unfinished ? 'field__box field__box--bad' : 'field__box'}>
        <input
          id={id}
          className="field__input"
          type="date"
          value={text}
          min={min}
          max={max}
          data-testid={testId}
          onChange={(e) => {
            const next = e.currentTarget.value
            setText(next)
            if (ISO_DATE.test(next)) onCommit(next)
          }}
          onBlur={() => setText(value)}
        />
      </span>
      {unfinished ? (
        <p className="field__problem" role="alert">
          날짜를 입력하세요. {value ? `지금은 직전 값 ${value}로 계산합니다.` : ''}
        </p>
      ) : null}
    </div>
  )
}

export function PeriodControls() {
  const { state, dispatch } = useStore()
  const { data, view } = useRun()
  const { dates } = data.dataset
  const { settings } = state
  const first = dates[0]!
  const last = dates[dates.length - 1]!
  // With no result there is no applied range, only what was asked for.
  const requested = resolvePeriod(settings, dates)
  const applied = view.results.length > 0

  const choose = (preset: PeriodPreset): void => {
    if (preset === 'custom') {
      // Custom starts from what is on screen, not from blank fields.
      const current = resolvePeriod(settings, dates)
      dispatch({ type: 'setSettings', patch: { periodPreset: 'custom', customStart: current.start, customEnd: current.end } })
    } else {
      dispatch({ type: 'setSettings', patch: { periodPreset: preset } })
    }
  }

  return (
    <section className="plate panel" aria-labelledby="period-title" data-testid="period-controls">
      <h2 className="panel__title" id="period-title">
        기간
      </h2>
      <Segmented label="기간 선택" hideLabel wrap value={settings.periodPreset} options={PERIOD_PRESETS} onChange={choose} testId="period-presets" />
      {settings.periodPreset === 'custom' ? (
        <div className="field-pair">
          <DateField label="시작일" value={settings.customStart} min={first} max={last} testId="custom-start" onCommit={(customStart) => dispatch({ type: 'setSettings', patch: { customStart } })} />
          <DateField label="종료일" value={settings.customEnd} min={first} max={last} testId="custom-end" onCommit={(customEnd) => dispatch({ type: 'setSettings', patch: { customEnd } })} />
        </div>
      ) : null}
      <p className="period-readout" data-testid="period-readout">
        <span>{applied ? '적용 구간' : '요청 구간'}</span>
        <strong>
          {wholeFigures(applied ? view.start : requested.start)} ~ {wholeFigures(applied ? view.end : requested.end)}
        </strong>
      </p>
    </section>
  )
}
