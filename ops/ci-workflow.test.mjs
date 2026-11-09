// Tests for .github/workflows/ci.yml (#27): CI runs weekly and on demand only, and a scheduled run skips the checks when
// main has not moved since the last green run. The `changed` job's step script is cut out of the file and run with a
// `gh` stub, the way Actions runs a step with no `shell:` (bash -e), so nothing reaches GitHub.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const workflow = readFileSync(fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url)), 'utf8')
const lines = workflow.split('\n')

/** The lines of a block that starts at `header` and runs while lines are blank or indented deeper than `header`. */
function block(header, from = 0) {
  const start = lines.findIndex((l, i) => i >= from && l === header)
  assert.notEqual(start, -1, `ci.yml has no line ${JSON.stringify(header)}`)
  const indent = header.length - header.trimStart().length
  const body = []
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== '' && l.length - l.trimStart().length <= indent) break
    body.push(l)
  }
  return { start, body }
}

/** The `run: |` script of the step with `id: last`, dedented. */
function changedScript() {
  const id = lines.findIndex((l) => l.trim() === 'id: last')
  assert.notEqual(id, -1, 'ci.yml has no step with id: last')
  const run = lines.findIndex((l, i) => i > id && l.trim() === 'run: |')
  const { body } = block(lines[run], run)
  const cut = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length))
  return body.map((l) => l.slice(cut)).join('\n')
}

/** Runs the step for `event` at `sha`; `lastGreen` is what the gh stub prints, or `'fail'` for a gh error. */
function changed(event, sha, lastGreen) {
  const root = mkdtempSync(join(tmpdir(), 'ci-workflow-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  const log = join(root, 'gh.log')
  writeFileSync(
    join(bin, 'gh'),
    `#!/bin/sh\necho "$*" >> "${log}"\n${lastGreen === 'fail' ? 'exit 1' : `echo "${lastGreen}"`}\n`,
  )
  chmodSync(join(bin, 'gh'), 0o755)
  const script = join(root, 'step.sh')
  writeFileSync(script, changedScript())
  const output = join(root, 'output')
  writeFileSync(output, '')
  const r = spawnSync('bash', ['-e', script], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, EVENT: event, REPO: 'o/r', SHA: sha, GH_TOKEN: 'x', GITHUB_OUTPUT: output },
  })
  return { ...r, output: readFileSync(output, 'utf8'), gh: existsSync(log) ? readFileSync(log, 'utf8') : '' }
}

test('ci.yml runs on a weekly schedule and by hand only', () => {
  const on = block('on:').body.filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim().replace(/:.*/, ''))
  assert.deepEqual(on, ['schedule', 'workflow_dispatch'])
  const cron = block('  schedule:').body.filter((l) => l.includes('cron:'))
  assert.equal(cron.length, 1)
  // Once a week, Monday around 08:00 KST: Sunday 23:xx UTC, every day of the month and every month.
  const [minute, hour, day, month, weekday, ...rest] = cron[0].match(/cron: '([^']+)'/)[1].split(' ')
  assert.deepEqual([hour, day, month, weekday, rest.length], ['23', '*', '*', '0', 0])
  assert.match(minute, /^[0-5]?[0-9]$/)
  assert.doesNotMatch(workflow, /^\s+paths:/m, 'no push-only path filter is left')
})

test('the checks run only when the changed job says so', () => {
  const verify = block('  verify:').body.map((l) => l.trim())
  assert.ok(verify.includes('needs: changed'))
  assert.ok(verify.includes("if: needs.changed.outputs.verify == 'true'"))
})

test('a scheduled run on the commit of the last green run skips the checks', () => {
  const r = changed('schedule', 'abc123', 'abc123')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.output, 'verify=false\n')
  assert.match(r.gh, /actions\/workflows\/ci\.yml\/runs\?branch=main&status=success&per_page=1/)
})

test('a scheduled run on a newer commit, or with no green run yet, runs the checks', () => {
  assert.equal(changed('schedule', 'def456', 'abc123').output, 'verify=true\n')
  assert.equal(changed('schedule', 'def456', '').output, 'verify=true\n')
})

test('a scheduled run that cannot read the last green run runs the checks', () => {
  const r = changed('schedule', 'abc123', 'fail')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.output, 'verify=true\n')
})

test('the step script is shellcheck-clean', () => {
  const r = spawnSync('shellcheck', ['--shell=bash', '-'], { input: changedScript(), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})

test('a manual run always runs the checks and reads nothing', () => {
  const r = changed('workflow_dispatch', 'abc123', 'abc123')
  assert.equal(r.output, 'verify=true\n')
  assert.equal(r.gh, '')
})
