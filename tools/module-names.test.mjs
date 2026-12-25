// Two modules whose paths differ only in the case of their letters are one file name to a bundler on a case-insensitive
// disk (macOS): it tries `.ts` before `.tsx`, so `./AccountImport` finds `accountImport.ts` (friction F65).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

test('no two module paths differ only in case', () => {
  const stems = new Map()
  for (const path of execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0')) {
    const module = /^(.*)\.(?:[cm]?[jt]sx?|json)$/.exec(path)
    if (!module) continue
    const key = module[1].toLowerCase()
    stems.set(key, (stems.get(key) ?? new Set()).add(module[1]))
  }
  assert.deepEqual([...stems.values()].filter((same) => same.size > 1).map((same) => [...same].sort()), [])
})
