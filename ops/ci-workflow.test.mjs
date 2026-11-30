// Tests for .github/workflows/ci.yml (#27, F19): CI runs by hand only, on a release tag before the owner installs it and
// after a merge that changes the workflow. The local gate is the merge gate, so nothing here runs on a schedule, a push or
// a pull request. The pinned shellcheck must be the version the local gate requires (F15).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const workflow = readFileSync(fileURLToPath(new URL('../.github/workflows/ci.yml', import.meta.url)), 'utf8')
const lines = workflow.split('\n')

/** The lines of a block that starts at `header` and runs while lines are blank or indented deeper than `header`. */
function block(header) {
  const start = lines.indexOf(header)
  assert.notEqual(start, -1, `ci.yml has no line ${JSON.stringify(header)}`)
  const indent = header.length - header.trimStart().length
  const body = []
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== '' && l.length - l.trimStart().length <= indent) break
    body.push(l)
  }
  return body
}

test('ci.yml runs by hand only', () => {
  const on = block('on:').filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim().replace(/:.*/, ''))
  assert.deepEqual(on, ['workflow_dispatch'])
  assert.doesNotMatch(workflow, /^\s+(schedule|push|pull_request|cron):/m)
})

test('the checks are one job with no skip condition', () => {
  const jobs = block('jobs:').filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim())
  assert.deepEqual(jobs, ['verify:'])
  const keys = block('  verify:').filter((l) => /^ {4}\S/.test(l)).map((l) => l.trim().replace(/:.*/, ''))
  assert.ok(!keys.includes('needs') && !keys.includes('if'), 'verify has no needs or job-level if')
})

test('CI puts the shellcheck version the local gate requires first on PATH, hash-checked and in the tool cache key', () => {
  const ops = readFileSync(fileURLToPath(new URL('ops.test.mjs', import.meta.url)), 'utf8')
  const required = ops.match(/const shellcheckVersion = '([^']+)'/)[1]
  assert.match(workflow, new RegExp(`releases/download/v${required}/shellcheck-v${required}\\.linux\\.x86_64\\.tar\\.xz`))
  assert.match(workflow, /echo "[0-9a-f]{64} {2}\$tarball" \| sha256sum -c -\n\s+mkdir -p "\$RUNNER_TEMP\/shellcheck"/)
  assert.match(workflow, new RegExp(`grep -qx 'version: ${required.replace(/\./g, '\\.')}'`))
  assert.match(workflow, /echo "\$RUNNER_TEMP\/shellcheck" >> "\$GITHUB_PATH"/)
  assert.match(workflow, new RegExp(`TOOLS_CACHE_KEY: \\S*-shellcheck-${required.replace(/\./g, '\\.')}-[0-9a-f]{8}-`))
  // The PATH entry must exist before `npm run check` runs the shellcheck tests.
  assert.ok(workflow.indexOf('name: shellcheck ') < workflow.indexOf('run: npm run check'))
})

test('the local gate pins the gitleaks and cargo-deny versions CI pins', () => {
  const lock = readFileSync(fileURLToPath(new URL('merge-lock.sh', import.meta.url)), 'utf8')
  const gitleaks = lock.match(/^gitleaks_version=(\S+)$/m)[1]
  const cargoDeny = lock.match(/^cargo_deny_version=(\S+)$/m)[1]
  assert.match(workflow, new RegExp(`gitleaks/releases/download/v${gitleaks}/gitleaks_${gitleaks}_linux_x64\\.tar\\.gz`))
  assert.match(workflow, new RegExp(`tool: cargo-deny@${cargoDeny},`))
  assert.match(workflow, new RegExp(`grep -qx 'cargo-deny ${cargoDeny}'`))
})
