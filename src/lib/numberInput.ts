// Thousands separators while typing. A pure function so the caret rules can be tested without a browser.

export interface TypedText {
  text: string
  caret: number
}

const NUMBER_SHAPE = /^\d*(\.\d*)?$/

export function withCommas(plain: string): string {
  const [whole, ...rest] = plain.split('.')
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return rest.length > 0 ? `${grouped}.${rest.join('.')}` : grouped
}

/**
 * `prev` is the text before the edit, `next` the text the browser produced, `caret` where the caret sits in `next`.
 * Returns the text with commas and the caret placed after the same number of digits as before. Backspace or delete
 * on a comma removes the neighbouring digit instead of the comma, which would otherwise be put straight back;
 * `deleting` says which key it was (the text alone cannot tell them apart).
 * Text that is not a plain number is returned as typed, so the field can report it.
 */
export function groupWhileTyping(prev: string, next: string, caret: number, deleting: 'backward' | 'forward' = 'backward'): TypedText {
  let plain = next.replace(/,/g, '')
  let before = next.slice(0, caret).replace(/,/g, '').length
  const removedComma = prev.length === next.length + 1 && prev[caret] === ',' && prev.slice(0, caret) + prev.slice(caret + 1) === next
  if (removedComma && deleting === 'forward') {
    plain = plain.slice(0, before) + plain.slice(before + 1)
  } else if (removedComma && before > 0) {
    plain = plain.slice(0, before - 1) + plain.slice(before)
    before -= 1
  }
  if (!NUMBER_SHAPE.test(plain)) return { text: next, caret }
  const text = withCommas(plain)
  let seen = 0
  let position = 0
  while (position < text.length && seen < before) {
    if (text[position] !== ',') seen += 1
    position += 1
  }
  return { text, caret: position }
}
