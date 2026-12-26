// Below 768 the app is a phone, and AppShell says so with `data-phone`. The app's width can be a fraction, so a container
// query up to 767px leaves 767.5 without the phone's styles while the phone's screens are drawn (spec #156).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const FROM_768 = /\(\s*(?:min-width\s*:\s*768px|width\s*>=\s*768px|768px\s*<=\s*width)\s*\)/g
/** The container queries of a style sheet that name the phone's width in any way but "from 768px". */
const ownPhoneWidth = (css) => (css.replace(/\/\*[\s\S]*?\*\//g, '').match(/@container[^{]*/g) ?? [])
  .filter((query) => /\b76[78](?:\.\d+)?px|\b4[78](?:\.\d+)?r?em/.test(/\bnot\b/.test(query) ? query : query.replace(FROM_768, '')))

test('phone styles are scoped by data-phone, not by a container width of their own', () => {
  for (const query of ['(max-width: 767px)', '(max-width: 767.98px)', '(width < 768px)', '(400px <= width < 768px)', '(768px > width)', 'not (min-width: 768px)',
    '(max-inline-size: 767px)', '(max-width: 47.99rem)']) assert.equal(ownPhoneWidth(`@container app ${query} { a {} }`).length, 1, query)
  for (const query of ['(min-width: 768px)', '(width >= 768px)', '(min-width: 768px) and (max-width: 1023px)', '(max-width: 1023px)', '(min-width: 640px)'])
    assert.equal(ownPhoneWidth(`/* @container app (max-width: 767px) */ @container app ${query} { a {} }`).length, 0, query)
  const sheets = execFileSync('git', ['ls-files', '-z', 'src/*.css'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  assert.ok(sheets.length > 0)
  assert.deepEqual(sheets.flatMap((path) => ownPhoneWidth(readFileSync(`${root}${path}`, 'utf8')).map((query) => `${path}: ${query}`)), [], 'use [data-phone] instead')
})
