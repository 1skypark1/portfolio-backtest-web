// Small form controls shared across panels. Native inputs underneath, so keyboard and screen readers work for free.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { groupWhileTyping, withCommas } from '../lib/numberInput'
import { HelpTip, type HelpTipProps } from './HelpTip'

function parseNumber(text: string): number | null {
  const cleaned = text.replace(/,/g, '').trim()
  if (cleaned === '') return null
  const value = Number(cleaned)
  return Number.isFinite(value) ? value : null
}

export function groupedText(value: number): string {
  return withCommas(String(value))
}

interface NumberFieldProps {
  /** `null` is an empty field, which only a field with `onClear` allows. */
  value: number | null
  onCommit(value: number): void
  /** Makes the field optional: emptying it calls this instead of reporting a problem. */
  onClear?(): void
  placeholder?: string
  label: string
  /** Hide the visible label: the row around it already says what this is. */
  hideLabel?: boolean
  min?: number
  max?: number
  decimals?: number
  suffix?: string
  /** Show thousands separators, also while typing. */
  grouped?: boolean
  integer?: boolean
  testId?: string
  className?: string
  /** The explanation of the control's name, opened from a "?" beside the name (#42). `title` names what it explains. */
  help?: HelpTipProps
  /** Why the caller cannot use the committed value (or the empty field), shown under the field. */
  error?: string | null
  /** Where the message is drawn, for a field with no room for it beside it. It then stays after the field is left, until
   * something typed there is right: taking it away would move what is under it, under a finger. */
  problemTo?: HTMLElement | null
}

/**
 * Keeps what is typed as text and commits each valid value at once, so results follow the keystrokes. Text that does
 * not parse or is out of range stays on screen with a message, and the last valid value keeps running until blur.
 */
export function NumberField({ value, onCommit, onClear, placeholder, label, hideLabel, min = 0, max, decimals, suffix, grouped, integer, testId, className, help, error, problemTo }: NumberFieldProps) {
  const id = useId()
  const display = (v: number | null): string => (v === null ? '' : grouped ? groupedText(v) : String(v))
  const [text, setText] = useState(display(value))
  const [focused, setFocused] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // The field was left with the message up: it shows the last good value again, and the message stays as words.
  const [left, setLeft] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // The mouse button coming up moves the caret after focus has selected the text. That would leave the next keystroke
  // inside the old amount, so select again after it.
  const selectAll = useRef(false)
  // Where the caret goes after the grouped text is drawn; setting the value moves it to the end otherwise.
  const caret = useRef<number | null>(null)

  useEffect(() => {
    if (!focused) setText(display(value))
    // `display` only depends on `grouped`, which is listed.
  }, [value, focused, grouped])

  useLayoutEffect(() => {
    if (focused && selectAll.current) input.current?.select()
    else if (caret.current !== null && document.activeElement === input.current) input.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [focused, text])

  const bad = (problem !== null && !left) || !!error
  const check = (parsed: number | null): string | null => {
    if (parsed === null) return '숫자를 입력하세요.'
    if (parsed < min) return `${min} 이상이어야 합니다.`
    if (max !== undefined && parsed > max) return `${max} 이하여야 합니다.`
    if (integer && !Number.isInteger(parsed)) return '정수를 입력하세요.'
    return null
  }

  const change = (next: string): void => {
    setText(next)
    setLeft(false)
    const parsed = parseNumber(next)
    if (parsed === null && onClear && next.trim() === '') {
      setProblem(null)
      onClear()
      return
    }
    const error = check(parsed)
    setProblem(error)
    if (!error && parsed !== null) onCommit(decimals === undefined ? parsed : Number(parsed.toFixed(decimals)))
  }

  const message = problem ? `${problem} 지금은 ${value === null ? '값 없이' : `직전 값 ${display(value)}으로`} 계산합니다.` : error
  const said = message ? (
    <p className="field__problem" role={problem && left ? undefined : 'alert'} id={`${id}-problem`}>
      {message}
    </p>
  ) : null

  return (
    <div className={className ? `field ${className}` : 'field'}>
      {help && !hideLabel ? (
        <div className="title-tip">
          <label htmlFor={id} className="field__label">
            {label}
          </label>
          <HelpTip {...help} />
        </div>
      ) : (
        <label htmlFor={id} className={hideLabel ? 'visually-hidden' : 'field__label'}>
          {label}
        </label>
      )}
      <div className={bad ? 'field__box field__box--bad' : 'field__box'}>
        <input
          ref={input}
          id={id}
          className="field__input"
          type="text"
          inputMode={decimals === 0 || integer ? 'numeric' : 'decimal'}
          autoComplete="off"
          value={text}
          placeholder={placeholder}
          data-testid={testId}
          aria-invalid={bad}
          aria-describedby={message ? `${id}-problem` : undefined}
          onFocus={() => {
            selectAll.current = true
            setFocused(true)
          }}
          onMouseUp={(e) => {
            if (!selectAll.current) return
            selectAll.current = false
            e.preventDefault()
            e.currentTarget.select()
          }}
          onBlur={() => {
            selectAll.current = false
            caret.current = null
            setFocused(false)
            if (problemTo === undefined) setProblem(null)
            else setLeft(true)
          }}
          onChange={(e) => {
            selectAll.current = false
            const typed = e.currentTarget.value
            // Regrouping mid-composition would break an IME in the middle of a syllable.
            if (!grouped || (e.nativeEvent as InputEvent).isComposing) return change(typed)
            const forward = (e.nativeEvent as InputEvent).inputType === 'deleteContentForward'
            const result = groupWhileTyping(text, typed, e.currentTarget.selectionStart ?? typed.length, forward ? 'forward' : 'backward')
            caret.current = result.caret
            change(result.text)
          }}
        />
        {suffix ? <span className="field__suffix">{suffix}</span> : null}
      </div>
      {problemTo === undefined ? said : problemTo && createPortal(said, problemTo)}
    </div>
  )
}

interface SelectFieldProps<T extends string> {
  label: string
  value: T
  options: readonly { id: T; label: string }[]
  onChange(value: T): void
  testId?: string
  /** The explanation of the control's name, opened from a "?" beside the name (#42). `title` names what it explains. */
  help?: HelpTipProps
}

/** A labelled native select for a setting with a few named choices. */
export function SelectField<T extends string>({ label, value, options, onChange, testId, help }: SelectFieldProps<T>) {
  const id = useId()
  return (
    <div className="field">
      <div className="title-tip">
        <label htmlFor={id} className="field__label">
          {label}
        </label>
        {help ? <HelpTip {...help} /> : null}
      </div>
      <select id={id} className="select" value={value} data-testid={testId} onChange={(e) => onChange(e.currentTarget.value as T)}>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

interface SegmentedProps<T extends string> {
  label: string
  hideLabel?: boolean
  value: T | null
  options: readonly { id: T; label: string; disabled?: boolean }[]
  onChange(value: T): void
  wrap?: boolean
  testId?: string
  /** The explanation of the control's name, opened from a "?" beside the name (#42). `title` names what it explains. */
  help?: HelpTipProps
}

export function Segmented<T extends string>({ label, hideLabel, value, options, onChange, wrap, testId, help }: SegmentedProps<T>) {
  const name = useId()
  return (
    <fieldset className="segmented-group" data-testid={testId} aria-label={help && !hideLabel ? label : undefined}>
      <legend className={hideLabel ? 'visually-hidden' : 'field__label'}>
        {label}
        {help && !hideLabel ? <> <HelpTip {...help} /></> : null}
      </legend>
      <div className={wrap ? 'segmented segmented--wrap' : 'segmented'}>
        {options.map((option) => (
          <label key={option.id} className={option.disabled ? 'segmented__item segmented__item--off' : 'segmented__item'}>
            <input type="radio" name={name} checked={value === option.id} disabled={option.disabled} onChange={() => onChange(option.id)} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

interface SwitchProps {
  label: string
  checked: boolean
  onChange(checked: boolean): void
  disabled?: boolean
  /** The explanation of the control's name, opened from a "?" beside the name (#42). `title` names what it explains. */
  help?: HelpTipProps
  testId?: string
}

export function Switch({ label, checked, onChange, disabled, help, testId }: SwitchProps) {
  return (
    <div className="switch-row">
      <div className="title-tip">
        <label className={disabled ? 'switch switch--off' : 'switch'}>
          <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.currentTarget.checked)} data-testid={testId} />
          <span className="switch__track" aria-hidden="true" />
          <span className="switch__label">{label}</span>
        </label>
        {help ? <HelpTip {...help} /> : null}
      </div>
    </div>
  )
}

export type StatusKind = 'good' | 'warning' | 'critical'

const STATUS_ICON: Record<StatusKind, ReactNode> = {
  good: <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />,
  warning: <path d="M8 2.5l6 11H2l6-11zM8 6.5v3.5M8 11.6v.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />,
  critical: <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />,
}

/** A status colour never travels alone: always this icon, always words next to it. */
export function StatusIcon({ kind }: { kind: StatusKind }) {
  return (
    <svg className={`status-icon status-icon--${kind}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      {STATUS_ICON[kind]}
    </svg>
  )
}
