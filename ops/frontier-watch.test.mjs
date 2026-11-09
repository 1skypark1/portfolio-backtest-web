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
 * Runs the watcher with a gh stub. `rounds[i]` is what the i-th snapshot reads: `{ tickets, run }` as gh prints them
 * (`run` lists the completed main CI runs, newest first, as `<id> <conclusion>` lines; empty for none), or `'fail'` for a
 * gh error. The last round repeats. Every gh call is logged to `<root>/gh.log`.
 */
function watch(rounds, args = ['12', '--interval', '0', '--timeout', '2']) {
  const root = mkdtempSync(join(tmpdir(), 'frontier-watch-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  rounds.forEach((round, i) => {
    if (round === 'fail') writeFileSync(join(root, `fail.${i}`), '')
    else {
      writeFileSync(join(root, `tickets.${i}`), round.tickets)
      writeFileSync(join(root, `run.${i}`), round.run)
    }
  })
  const last = rounds.length - 1
  // The round number advances on each sub_issues call; the run list read in the same round uses the same number.
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/bash
echo "$*" >> "${root}/gh.log"
n=$(cat "${root}/n" 2>/dev/null || echo -1)
case "$*" in *sub_issues*) n=$((n + 1)); [ "$n" -gt ${last} ] && n=${last}; echo "$n" > "${root}/n" ;; esac
[ -e "${root}/fail.$n" ] && exit 1
case "$*" in *sub_issues*) cat "${root}/tickets.$n" ;; *) cat "${root}/run.$n" ;; esac
`,
  )
  chmodSync(join(bin, 'gh'), 0o755)
  const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } })
  return { ...r, gh: existsSync(join(root, 'gh.log')) ? readFileSync(join(root, 'gh.log'), 'utf8') : '' }
}

const open = { tickets: '#13 open\n#14 open\n', run: '1 success\n' }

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

// CI runs weekly and on demand (#27): a green run says nothing new, a run that is not green needs a fix session, and the
// next green run after it means main is green again.
test('a new green main CI run does not end the watch', () => {
  const r = watch([open, { ...open, run: '2 success\n' }], ['12', '--interval', '0', '--timeout', '1'])
  assert.equal(r.status, 3, r.stdout)
})

test('a main CI run that is not green ends the watch', () => {
  const r = watch([open, { ...open, run: '2 failure\n1 success\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'was: main CI green\nchanged: main CI 2 failure\n')
  assert.match(r.gh, /^run list --workflow ci\.yml --branch main --status completed /m)
})

test('a cancelled main CI run is passed over for the run before it', () => {
  const quiet = watch([open, { ...open, run: '2 cancelled\n1 success\n' }], ['12', '--interval', '0', '--timeout', '1'])
  assert.equal(quiet.status, 3, quiet.stdout)
  const r = watch([open, { ...open, run: '3 cancelled\n2 failure\n1 success\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'was: main CI green\nchanged: main CI 2 failure\n')
})

test('main CI turning green again ends the watch', () => {
  const r = watch([{ ...open, run: '2 failure\n' }, { ...open, run: '3 success\n' }])
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'was: main CI 2 failure\nchanged: main CI green\n')
})

test('no completed main CI run counts as green', () => {
  const r = watch([{ ...open, run: '' }, { ...open, run: '1 success\n' }], ['12', '--interval', '0', '--timeout', '1'])
  assert.equal(r.status, 3, r.stdout)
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
