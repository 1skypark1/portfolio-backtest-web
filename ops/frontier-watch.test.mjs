// Tests for ops/frontier-watch.sh. `gh` is a stub on PATH that answers from numbered files, so each call can see a
// different state and nothing reaches GitHub.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('frontier-watch.sh', import.meta.url))

/**
 * Runs the watcher with a gh stub. `rounds[i]` is what the i-th snapshot reads: `{ tickets }` as gh prints them, or
 * `'fail'` for a gh error. The last round repeats. Every gh call is logged to `<root>/gh.log`.
 */
function watch(rounds, args = ['12', '--interval', '0', '--timeout', '2']) {
  const root = mkdtempSync(join(tmpdir(), 'frontier-watch-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  rounds.forEach((round, i) => {
    if (round === 'fail') writeFileSync(join(root, `fail.${i}`), '')
    else writeFileSync(join(root, `tickets.${i}`), round.tickets)
  })
  const last = rounds.length - 1
  // The round number advances on each sub_issues call.
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/bash
echo "$*" >> "${root}/gh.log"
n=$(cat "${root}/n" 2>/dev/null || echo -1)
case "$*" in *sub_issues*) n=$((n + 1)); [ "$n" -gt ${last} ] && n=${last}; echo "$n" > "${root}/n" ;; esac
[ -e "${root}/fail.$n" ] && exit 1
cat "${root}/tickets.$n"
`,
  )
  chmodSync(join(bin, 'gh'), 0o755)
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } })
  return { ...r, gh: existsSync(join(root, 'gh.log')) ? readFileSync(join(root, 'gh.log'), 'utf8') : '' }
}

const open = { tickets: '#13 open\n#14 open\n' }

test('shell syntax is valid and shellcheck is clean', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0)
  const sc = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(sc.status, 0, sc.stdout + sc.stderr)
})

test('a ticket that closes ends the watch and is printed', () => {
  const r = watch([open, open, { ...open, tickets: '#13 closed\n#14 open\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'was: #13 open\nchanged: #13 closed\n')
})

// The watcher reads the tickets and nothing else: a failed run on develop is the orchestrator's to look at (F19, #85).
test('the watcher reads only the spec tickets, never workflow runs', () => {
  const r = watch([open, { tickets: '#13 closed\n#14 open\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.gh, /run list|actions/)
  assert.match(r.gh, /^api repos\/\{owner\}\/\{repo\}\/issues\/12\/sub_issues/m)
})

test('a failed gh read is skipped, not taken for a change', () => {
  const r = watch([open, 'fail', open, { ...open, tickets: '#13 open\n#14 closed\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'was: #14 open\nchanged: #14 closed\n')
})

test('no change before the timeout exits 3', () => {
  const r = watch([open], ['12', '--interval', '0', '--timeout', '1'])
  assert.equal(r.status, 3)
  assert.match(r.stderr, /no change for #12/)
})

test('a first read that fails exits 1, and a bad spec number is a usage error', () => {
  assert.equal(watch(['fail']).status, 1)
  assert.equal(watch([open], ['abc']).status, 2)
})

test('a ticket that disappears from the spec is printed as was', () => {
  const r = watch([open, { ...open, tickets: '#13 open\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'was: #14 open\n')
})

test('ten failed reads in a row exit 1 instead of waiting out the timeout', () => {
  const r = watch([open, 'fail'], ['12', '--interval', '0', '--timeout', '60'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /10 reads in a row failed/)
})
