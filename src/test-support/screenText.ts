// What the tests share when they read a screen's words: the words that point at a place, and the text of rendered markup.
// Pure TypeScript with no DOM and no test runner, so the unit tests, the source scan and the Playwright specs (e2e/) all import it.
//
// From 1440 the cards sit in two columns (#40), so a sentence that points at "the list above" or "the box below" can be wrong.
// A screen names what it points at by its visible title, button or label instead (docs/design/screen-structure.md,
// "설명과 사실·경고의 구분"). `PLACE_WORDS` is the one list of the words that do not.

/**
 * The words that point at a place on the screen: 위·아래 as a word of their own (위에, 위의, 위쪽, "아래 기간 버튼", …), 이 목록, 왼쪽,
 * 오른쪽. A Hangul letter before 위 or 아래 means it is the end of another word (범위, 허용범위), so those do not match.
 * Not matched on purpose: 아래로 and 위로 (the direction a price or a band moves), 위치, 위험.
 */
export const PLACE_WORDS: readonly RegExp[] = [/(?<![가-힣])(위|아래)(\s|에|의|쪽)/, /이 목록/, /왼쪽/, /오른쪽/]

/** Every place word found in `text`, as the matched snippets (empty when there is none). */
export function placeWordsIn(text: string): string[] {
  return PLACE_WORDS.flatMap((word) => [...text.matchAll(new RegExp(word.source, 'g'))].map((m) => m[0].trim()))
}

/** The text a reader sees in server-rendered markup: tags become line breaks and the entities React writes are decoded. */
export function screenText(html: string): string {
  return html
    .replace(/<[^>]+>/g, '\n')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** Count non-overlapping occurrences of a sentence or markup fragment. */
export function count(text: string, phrase: string): number {
  return text.split(phrase).length - 1
}
