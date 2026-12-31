// Tests for ops/release-check.sh. Everything runs in a temp git repo with a local bare origin; gitleaks, npm, cargo and
// python are stubs on PATH that log their calls, so nothing real is installed, built or scanned.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitIn } from './git-fixture.mjs'
import { removeAtExit, tempDir } from './test-temp.mjs'

const script = fileURLToPath(new URL('release-check.sh', import.meta.url))
const versionsScript = fileURLToPath(new URL('tool-versions.sh', import.meta.url))
const versionsSource = readFileSync(versionsScript, 'utf8')
const pinned = (name) => versionsSource.match(new RegExp(`^${name}=(\\S+)$`, 'm'))[1]

/** A repo with the script in ops/, a tag `v1` on a pushed commit and one later commit. */
function repo() {
  const root = tempDir('release-check-')
  const bin = join(root, 'bin')
  const log = join(root, 'calls.log')
  mkdirSync(bin)
  const stub = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}`)
    chmodSync(join(bin, name), 0o755)
  }
  // Every call is logged with its working directory; STUB_FAIL names the one call that fails.
  const logged = (name) =>
    `echo "${name} $* @ $(pwd -P)" >> "${log}"\ncase "${name} $*" in "\${STUB_FAIL:-none}"*) exit "\${STUB_STATUS:-1}" ;; esac\n`
  stub('gitleaks', `case "$1" in version) echo "\${STUB_GITLEAKS_VERSION:-${pinned('gitleaks_version')}}"; exit 0 ;; esac\n${logged('gitleaks')}`)
  stub('cargo', `case "$1 $2" in "deny --version") echo "cargo-deny \${STUB_CARGO_DENY_VERSION:-${pinned('cargo_deny_version')}}"; exit 0 ;; esac\n${logged('cargo')}`)
  const seen = join(root, 'env.log')
  stub('npm', `${logged('npm')}if [ "$*" = "ci" ]; then env | grep -E '^(PBL_|GITLEAKS_|CARGO_TARGET_DIR=)' | sort > "${seen}"; git for-each-ref --format='%(refname)' > "${seen}.refs"; fi
if [ "$*" = "run check" ] && [ -n "\${STUB_REWRITES:-}" ]; then echo rewritten > a; fi
if [ "$*" = "run build:public" ] && [ -n "\${STUB_LEAVES_DATA:-}" ]; then mkdir -p dist/data; fi\n`)
  // `python -m venv .venv` makes a venv whose pip is a stub too.
  stub('python', `${logged('python')}mkdir -p .venv/bin\nprintf '#!/bin/sh\\necho "pip $*" >> "${log}"\\n' > .venv/bin/pip\nchmod +x .venv/bin/pip\n`)

  const env = {
    ...process.env, PATH: `${bin}:/usr/bin:/bin`, PBL_PYTHON: join(bin, 'python'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  }
  const git = gitIn(env)
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  git(root, 'init', '-q', '--bare', '-b', 'main', origin)
  git(root, 'clone', '-q', origin, work)
  git(work, 'checkout', '-q', '-b', 'main')
  mkdirSync(join(work, 'ops'))
  copyFileSync(script, join(work, 'ops', 'release-check.sh'))
  copyFileSync(versionsScript, join(work, 'ops', 'tool-versions.sh'))
  writeFileSync(join(work, 'a'), 'tagged\n')
  git(work, 'add', '.')
  git(work, 'commit', '-q', '-m', 'release')
  git(work, 'tag', 'v1')
  writeFileSync(join(work, 'a'), 'later\n')
  git(work, 'commit', '-q', '-am', 'later')
  git(work, 'push', '-q', 'origin', 'main')
  const check = (args, extra = {}) => {
    const r = spawnSync('bash', [join(work, 'ops', 'release-check.sh'), ...args], { cwd: work, encoding: 'utf8', env: { ...env, ...extra } })
    // a failed run keeps its work directory, in /tmp
    const kept = keptDir(r.stderr)
    // only the script's own mktemp pattern: this is a recursive delete of a path read from its output
    if (kept && /^(\/private)?\/tmp\/pbl-rel\.[A-Za-z0-9]+$/.test(kept)) removeAtExit(kept)
    return r
  }
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
  const read = (name) => readFileSync(join(root, name), 'utf8').trim().split('\n')
  return { work, origin, git, check, calls, cloneEnv: () => read('env.log'), cloneRefs: () => read('env.log.refs') }
}

test('shell syntax is valid and shellcheck is clean', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0)
  const r = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

const keptDir = (stderr) => stderr.match(/the work directory is kept: (\S+)/)?.[1]

test('it makes a fresh clone of the tag, scans it, runs every step there and removes it', () => {
  const r = repo()
  const p = r.check(['v1'])
  assert.equal(p.status, 0, p.stderr)
  const calls = r.calls()
  assert.deepEqual(calls.map((c) => c.split(' @ ')[0]), [
    'gitleaks git --redact --verbose --no-banner --gitleaks-ignore-path . .',
    'python -m venv .venv', 'pip install -q -r requirements.txt', 'npm ci', 'npm run check', 'npm run test:e2e',
    'cargo deny --locked check', 'npm run build:public',
  ])
  // The scan runs inside the clone, so an uncommitted config or ignore file in the working checkout cannot reach it.
  const clone = calls.find((c) => c.startsWith('npm ci')).split(' @ ')[1]
  assert.match(clone, /pbl-rel\.[^/]+\/repo$/)
  assert.equal(calls[0].split(' @ ')[1], clone)
  assert.ok(!existsSync(clone), 'the clone is removed after a pass')
  assert.match(p.stdout, new RegExp(`passed for v1 \\(${r.git(r.work, 'rev-parse', 'v1').slice(0, 12)}\\)`))
})

test('every ref of this repository reaches the scanned clone: other branches, remote ones and the stash', () => {
  const r = repo()
  r.git(r.work, 'branch', 'local-only', 'v1')
  r.git(r.work, 'push', '-q', 'origin', 'v1:refs/heads/remote-only')
  writeFileSync(join(r.work, 'a'), 'stashed\n')
  r.git(r.work, 'stash', 'push', '-q')
  assert.equal(r.check(['v1']).status, 0)
  const refs = r.cloneRefs()
  for (const ref of ['heads/local-only', 'remotes/origin/remote-only', 'stash', 'tags/v1']) {
    assert.ok(refs.includes(`refs/release-check/${ref}`), ref)
  }
})

test('the calling shell cannot steer the clone: its PBL_, GITLEAKS_ and cargo target variables are dropped', () => {
  const r = repo()
  const p = r.check(['v1'], {
    PBL_UPDATE_SHAPE: '1', PBL_REAL_DATA_DIR: '/x', PBL_E2E_REUSE: '1', PBL_E2E_PORT: '4173', GITLEAKS_CONFIG: '/x',
    CARGO_TARGET_DIR: '/x',
  })
  assert.equal(p.status, 0, p.stderr)
  // Its own port, not the original checkout's.
  assert.deepEqual(r.cloneEnv(), ['PBL_E2E_PORT=4273'])
})

test('a check that rewrites a tracked file fails the release check', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_REWRITES: '1' })
  assert.equal(p.status, 1)
  assert.match(p.stderr, / M a\n/)
  assert.match(p.stderr, /FAILED at 'no tracked file changed by the checks'/)
})

test('a tag that exists only on origin is fetched and checked', () => {
  const r = repo()
  r.git(r.origin, 'tag', 'v2', 'main')
  const p = r.check(['v2'])
  assert.equal(p.status, 0, p.stderr)
})

test('a failing step stops the check with status 1 and keeps the clone, checked out at the tag', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_FAIL: 'npm run test:e2e', STUB_STATUS: '2' })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /FAILED at 'npm run test:e2e' \(status 2\) for v1/)
  assert.ok(!r.calls().some((c) => c.startsWith('cargo deny') || c.startsWith('npm run build:public')))
  assert.equal(readFileSync(join(keptDir(p.stderr), 'repo', 'a'), 'utf8'), 'tagged\n')
})

test('a secret in the history stops the check before anything is installed or built', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_FAIL: 'gitleaks git' })
  assert.equal(p.status, 1)
  assert.equal(r.calls().length, 1)
})

test('data left in the public build fails the check', () => {
  const r = repo()
  const p = r.check(['v1'], { STUB_LEAVES_DATA: '1' })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /FAILED at 'no dist\/data after the public build'/)
})

test('an unknown ref, a missing argument or another tool version runs nothing', () => {
  const r = repo()
  assert.equal(r.check([]).status, 2)
  assert.match(r.check(['v9']).stderr, /no commit v9 here or on origin/)
  assert.match(r.check(['v1'], { STUB_GITLEAKS_VERSION: '0.0.0' }).stderr, /gitleaks is 0\.0\.0, not the pinned/)
  assert.match(r.check(['v1'], { STUB_CARGO_DENY_VERSION: '0.0.0' }).stderr, /cargo-deny is 0\.0\.0, not the pinned/)
  assert.deepEqual(r.calls(), [])
})
