import { describe, expect, it } from 'vitest'
import { groupWhileTyping } from './numberInput'

// `caret` is where the caret sits in `next`, after the browser applied the edit.
const cases: { name: string; prev: string; next: string; caret: number; text: string; caretAt: number }[] = [
  { name: 'first digit', prev: '', next: '1', caret: 1, text: '1', caretAt: 1 },
  { name: 'fourth digit adds the first comma', prev: '123', next: '1234', caret: 4, text: '1,234', caretAt: 5 },
  { name: 'seventh digit at the end', prev: '123,456', next: '123,4567', caret: 8, text: '1,234,567', caretAt: 9 },
  { name: 'insert in the middle keeps the caret after the new digit', prev: '1,234', next: '1,9234', caret: 3, text: '19,234', caretAt: 2 },
  { name: 'insert that moves a comma ahead of the caret', prev: '999', next: '9899', caret: 2, text: '9,899', caretAt: 3 },
  { name: 'delete a digit regroups', prev: '1,234', next: '1,24', caret: 3, text: '124', caretAt: 2 },
  { name: 'backspace right after a comma removes the digit before it', prev: '1,234', next: '1234', caret: 1, text: '234', caretAt: 0 },
  { name: 'backspace after a comma in a long number', prev: '1,234,567', next: '1,234567', caret: 5, text: '123,567', caretAt: 3 },
  { name: 'paste with commas', prev: '', next: '1,000,000', caret: 9, text: '1,000,000', caretAt: 9 },
  { name: 'paste without commas', prev: '', next: '1000000', caret: 7, text: '1,000,000', caretAt: 9 },
  { name: 'overwrite after select all', prev: '1,234', next: '5', caret: 1, text: '5', caretAt: 1 },
  { name: 'clearing the field', prev: '5', next: '', caret: 0, text: '', caretAt: 0 },
  { name: 'decimal part is not grouped', prev: '1,234', next: '1,234.5', caret: 7, text: '1,234.5', caretAt: 7 },
  { name: 'text that is not a number is left alone', prev: '12', next: '12a', caret: 3, text: '12a', caretAt: 3 },
]

describe('groupWhileTyping with forward delete', () => {
  it('delete before a comma removes the digit after it', () => {
    expect(groupWhileTyping('1,234', '1234', 1, 'forward')).toEqual({ text: '134', caret: 1 })
  })
})

describe('groupWhileTyping', () => {
  it.each(cases)('$name', ({ prev, next, caret, text, caretAt }) => {
    expect(groupWhileTyping(prev, next, caret)).toEqual({ text, caret: caretAt })
  })
})
