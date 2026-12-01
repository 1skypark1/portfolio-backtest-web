// Tests for ops/release-check.sh. Everything runs in a temp git repo with a local bare origin; gitleaks, npm, cargo and
// python are stubs on PATH that log their calls, so nothing real is installed, built or scanned.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('release-check.sh', import.meta.url))
const lockScript = fileURLToPath(new URL('merge-lock.sh', import.meta.url))
const lockSource = readFileSync(lockScript, 'utf8')
const pinned = (name) => lockSource.match(new RegExp(`^${name}=(\\S+)$`, 'm'))[1]

/** A repo with the script in ops/, a tag `v1` on a pushed commit and one later commit. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'release-check-'))
  const bin = join(root, 'bin')
  const log = join(root, 'calls.log')
  mkdirSync(bin)
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}`)
    chmodSync(join(bin, name), 0o755)
  }
  // Every call is logged with its working directory; STUB_FAIL names the one call that fails.
  const logged = (name) =>
    `echo "${name} $* @ $(pwd -P)" >> "${log}"\ncase "${name} $*" in "\${STUB_FAIL:-none}"*) exit 1 ;; esac\n`
  stub('gitleaks', `case "$1" in version) echo "\${STUB_GITLEAKS_VERSION:-${pinned('gitleaks_version')}}"; exit 0 ;; esac\n${logged('gitleaks')}`)
  stub('cargo', `case "$1 $2" in "deny --version") echo "cargo-deny \${STUB_CARGO_DENY_VERSION:-${pinned('cargo_deny_version')}}"; exit 0 ;; esac\n${logged('cargo')}`)
  stub('npm', `${logged('npm')}if [ "$*" = "run build:public" ] && [ -n "\${STUB_LEAVES_DATA:-}" ]; then mkdir -p dist/data; fi\n`)
  // `python -m venv .venv` makes a venv whose pip is a stub too.
  stub('python', `${logged('python')}mkdir -p .venv/bin\nprintf '#!/bin/sh\\necho "pip $*" >> "${log}"\\n' > .venv/bin/pip\nchmod +x .venv/bin/pip\n`)

  const env = {
    ...process.env, PATH: `${bin}:/usr/bin:/bin`, PBL_PYTHON: join(bin, 'python'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  }
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  git(root, 'init', '-q', '--bare', '-b', 'main', origin)
  git(root, 'clone', '-q', origin, work)
  git(work, 'checkout', '-q', '-b', 'main')
  mkdirSync(join(work, 'ops'))
  copyFileSync(script, join(work, 'ops', 'release-check.sh'))
  copyFileSync(lockScript, join(work, 'ops', 'merge-lock.sh'))
  writeFileSync(join(work, 'a'), 'tagged\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'release')
  git(work, 'tag', 'v1')
  writeFileSync(join(work, 'a'), 'later\n')
  git(work, 'commit', '-q', '-am', 'later')
  git(work, 'push', '-q', 'origin', 'main')
  const check = (args, extra = {}) =>
    spawnSync('bash', [join(work, 'ops', 'release-check.sh'), ...args], { cwd: work, encoding: 'utf8', env: { ...env, ...extra } })
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
  return { work, git, check, calls }
}

const keptClone = (stderr) => stderr.match(/the clone is kept in (\S+)/)?.[1]

test('shell syntax is valid and shellcheck is clean', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0)
  const r = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('it scans the whole history here, then runs every step in a fresh clone of the tag and removes it', () => {
  const r = repo()
  const p = r.check(['v1'])
  assert.equal(p.status, 0, p.stderr)
  const calls = r.calls()
  const names = calls.map((c) => c.split(' @ ')[0])
  const root = r.git(r.work, 'rev-parse', '--show-toplevel')
  assert.equal(names[0], `gitleaks git --redact --no-banner ${root}`)
  assert.deepEqual(names.slice(1), [
    'python -m venv .venv', 'pip install -q -r requirements.txt', 'npm ci', 'npm run check', 'npm run test:e2e',
    'cargo deny --locked check', 'npm run build:public',
  ])
  const clone = calls.find((c) => c.startsWith('npm ci')).split(' @ ')[1]
  assert.match(clone, /pbl-rel\.[^/]+\/repo$/)
  assert.ok(!existsSync(clone), 'the clone is removed after a pass')
  assert.match(p.stdout, new RegExp(`passed for v1 \\(${r.git(r.work, 'rev-parse', 'v1').slice(0, 12)}\\)`))
})

test('a failing step stops the check and keeps the clone, checked out at the tag', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_FAIL: 'npm run test:e2e' })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /FAILED at 'npm run test:e2e' for v1/)
  assert.ok(!r.calls().some((c) => c.startsWith('cargo deny') || c.startsWith('npm run build:public')))
  const clone = keptClone(p.stderr)
  assert.equal(readFileSync(join(clone, 'repo', 'a'), 'utf8'), 'tagged\n')
  rmSync(clone, { recursive: true, force: true })
})

test('a secret in the history stops the check before anything is cloned', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_FAIL: 'gitleaks git' })
  assert.equal(p.status, 1)
  assert.equal(r.calls().length, 1)
  rmSync(keptClone(p.stderr), { recursive: true, force: true })
})

test('data left in the public build fails the check', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_LEAVES_DATA: '1' })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /FAILED at 'no dist\/data after the public build'/)
  rmSync(keptClone(p.stderr), { recursive: true, force: true })
})

test('an unknown ref, a missing argument or another tool version runs nothing', () => {
  const r = repo()
  assert.equal(r.check([]).status, 2)
  assert.match(r.check(['v9']).stderr, /no commit v9 here/)
  assert.match(r.check(['v1'], { STUB_GITLEAKS_VERSION: '0.0.0' }).stderr, /gitleaks is 0\.0\.0, not the pinned/)
  assert.match(r.check(['v1'], { STUB_CARGO_DENY_VERSION: '0.0.0' }).stderr, /cargo-deny is 0\.0\.0, not the pinned/)
  assert.deepEqual(r.calls(), [])
})
