// Below 768 the app is a phone, and AppShell says so with `data-phone`. The app's width can be a fraction, so a container
// query up to 767px leaves 767.5 without the phone's styles while the phone's screens are drawn (spec #156).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
/** The container queries of a style sheet that end at the phone's width instead of asking for `data-phone`. */
const ownPhoneWidth = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
  .match(/@container[^{]*?\(\s*(?:max-width\s*:|width\s*<=?)\s*76[78](?:\.\d+)?px\s*\)/g) ?? []

test('phone styles are scoped by data-phone, not by a container width of their own', () => {
  assert.equal(ownPhoneWidth('@container app (max-width: 767px) { a {} }').length, 1)
  assert.equal(ownPhoneWidth('@container app (width < 768px) { a {} }').length, 1)
  assert.equal(ownPhoneWidth('/* @container app (max-width: 767px) */ @container app (min-width: 768px) { a {} }').length, 0)
  const sheets = execFileSync('git', ['ls-files', '-z', 'src/*.css'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  assert.ok(sheets.length > 0)
  assert.deepEqual(sheets.flatMap((path) => ownPhoneWidth(readFileSync(`${root}${path}`, 'utf8')).map((query) => `${path}: ${query}`)), [], 'use [data-phone] instead')
})
