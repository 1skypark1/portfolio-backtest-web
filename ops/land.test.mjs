// Tests for ops/land.sh and the develop rule of .githooks/pre-push. Everything runs in temp git repos: a bare origin, an
// original checkout on develop, and a worktree with the branch to land. npm, cargo, gitleaks and
// ops/original-checkout.sh are stubs that log their calls; ops/paths.sh and the hooks are the real ones.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'land-')))
  const [bin, origin, original, work] = ['bin', 'origin.git', 'original', 'work'].map((d) => join(root, d))
  const log = join(root, 'calls.log')
  const script = (path, body) => { writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`); chmodSync(path, 0o755) }
  mkdirSync(bin)
  writeFileSync(log, '')
  script(join(bin, 'gitleaks'), 'exit "${LEAK:-0}"')
  script(join(bin, 'npm'), 'echo "npm $*" >> "$LOG"; if [ "$2" = "${DURING:-}" ]; then eval "$DO"; fi; [ "$2" != "${FAIL:-none}" ]')
  script(join(bin, 'cargo'), 'echo "cargo $*" >> "$LOG"')
  const env = {
    ...process.env, PATH: `${bin}:/usr/bin:/bin`, LOG: log, PBL_LAND_POLL: '1', PBL_PUSH_BLOCKLIST: join(root, 'no-word-list.txt'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  }
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const commit = (cwd, files, message = 'change') => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', message)
  }
  git(root, 'init', '-q', '--bare', '-b', 'develop', origin)
  git(root, 'clone', '-q', origin, original)
  git(original, 'checkout', '-q', '-b', 'develop')
  mkdirSync(join(original, 'ops'))
  for (const f of ['land.sh', 'paths.sh']) copyFileSync(here(f), join(original, 'ops', f))
  script(join(original, 'ops/original-checkout.sh'), 'echo "original-checkout $*" >> "$LOG"; [ "$1" != "${FAIL:-none}" ]')
  commit(original, { 'docs/a.md': 'a\n' }, 'init')
  git(original, 'push', '-q', 'origin', 'develop')
  git(original, 'config', 'core.hooksPath', here('../.githooks'))
  git(original, 'worktree', 'add', '-q', '-b', 'claude/x', work)
  return {
    original, work, git, commit,
    common: join(original, '.git'),
    land: (extra = {}, args = [], cwd = work) => {
      const r = spawnSync('bash', [join(work, 'ops/land.sh'), ...args], { cwd, encoding: 'utf8', env: { ...env, ...extra } })
      return { status: r.status, out: r.stdout + r.stderr }
    },
    push: (...args) => spawnSync('git', ['push', ...args], { cwd: work, encoding: 'utf8', env }),
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    develop: () => git(origin, 'rev-parse', 'develop'),
    head: () => git(work, 'rev-parse', 'HEAD'),
    branches: () => git(origin, 'for-each-ref', '--format=%(refname:short)').split('\n'),
  }
}

test('shell syntax is valid and shellcheck is clean', () => {
  const sc = spawnSync('shellcheck', ['-x', 'ops/land.sh'], { encoding: 'utf8', cwd: here('..') })
  assert.equal(sc.status, 0, sc.stdout + sc.stderr)
})

test('a docs change merges the latest develop, runs no check, lands and updates the original checkout', () => {
  const r = repo()
  r.commit(r.work, { 'docs/b.md': 'b\n' })
  // Another landing moved develop after the branch was cut.
  r.git(r.original, 'checkout', '-q', '-b', 'claude/other')
  r.commit(r.original, { 'docs/c.md': 'c\n' })
  r.git(r.original, 'push', '-q', '--no-verify', 'origin', 'claude/other:develop')
  const other = r.develop()
  const landed = r.land()
  assert.equal(landed.status, 0, landed.out)
  assert.equal(r.develop(), r.head())
  r.git(r.work, 'merge-base', '--is-ancestor', other, 'HEAD')
  assert.deepEqual(r.calls(), ['original-checkout pull --wait 1800'])
  assert.deepEqual(r.branches(), ['develop'], 'the work branch is pushed only when check:data needs it')
  assert.ok(!existsSync(join(r.common, 'pbl-land.lock')))
  assert.match(r.land().out, /nothing to land/)
})

test('a code change runs the checks its paths need, and develop decides which those are', () => {
  const r = repo()
  r.commit(r.work, { 'src/ui/a.ts': 'a\n' })
  assert.equal(r.land().status, 0)
  assert.deepEqual(r.calls(), ['npm run test:tools', 'npm run typecheck', 'npm test', 'npm run build:public', 'npm run test:e2e', 'original-checkout pull --wait 1800'])
  const every = repo()
  every.commit(every.work, { 'ops/paths.sh': 'ci_checks() { :; }\ndata_path() { return 1; }\n' })
  assert.equal(every.land().status, 0)
  assert.deepEqual(every.calls().slice(0, -1), ['npm run test:tools', 'npm run typecheck', 'npm test', 'npm run test:py', 'npm run test:rust', 'cargo deny --locked check', 'npm run build:public', 'npm run test:e2e'])
})

test('a data or engine change needs check:data on its commit, once per tree', () => {
  const r = repo()
  r.commit(r.work, { 'pipeline/a.py': 'a\n' })
  const before = r.develop()
  const failed = r.land({ FAIL: 'check-data' })
  assert.equal(failed.status, 1)
  assert.match(failed.out, /check:data failed/)
  assert.equal(r.develop(), before)
  assert.ok(r.calls().includes(`original-checkout check-data ${r.head()} --wait 1800`))
  assert.ok(r.branches().includes('claude/x'), 'the status goes to a commit GitHub has')
  mkdirSync(join(r.common, 'pbl-gates'), { recursive: true })
  writeFileSync(join(r.common, 'pbl-gates', `${r.git(r.work, 'rev-parse', 'HEAD^{tree}')}.check-data`), '')
  assert.equal(r.land({ FAIL: 'check-data' }).status, 0, 'the tree already passed')
  assert.equal(r.develop(), r.head())
})

test('a failed check, a changed file, a moved branch or a moved develop lands nothing and gives the lock back', () => {
  const cases = [
    [{ FAIL: 'typecheck' }, /typecheck failed/],
    [{ DURING: 'typecheck', DO: 'echo x > left-over' }, /changed or left these files/],
    [{ DURING: 'typecheck', DO: 'git commit -q --allow-empty -m late' }, /the branch moved/],
    [{ DURING: 'typecheck', DO: 'git push -q --no-verify origin "$(git commit-tree -p origin/develop -m other "origin/develop^{tree}"):refs/heads/develop"' }, /develop moved/],
  ]
  for (const [extra, reason] of cases) {
    const r = repo()
    r.commit(r.work, { 'src/ui/a.ts': 'a\n' })
    const failed = r.land(extra)
    assert.equal(failed.status, 1, failed.out)
    assert.match(failed.out, reason)
    assert.notEqual(r.develop(), r.head())
    assert.ok(!existsSync(join(r.common, 'pbl-land.lock')))
    assert.ok(!r.calls().some((c) => c.includes('pull')))
  }
})

test('a conflict with develop is undone and reported', () => {
  const r = repo()
  r.commit(r.work, { 'docs/a.md': 'mine\n' })
  const head = r.head()
  r.git(r.original, 'checkout', '-q', '-b', 'claude/other')
  r.commit(r.original, { 'docs/a.md': 'theirs\n' })
  r.git(r.original, 'push', '-q', '--no-verify', 'origin', 'claude/other:develop')
  const failed = r.land()
  assert.equal(failed.status, 1)
  assert.match(failed.out, /does not merge cleanly/)
  assert.equal(r.head(), head)
  assert.equal(r.git(r.work, 'status', '--porcelain'), '')
})

test('it refuses develop, uncommitted files, bad arguments and a lock another landing holds', () => {
  const r = repo()
  assert.match(r.land({}, [], r.original).out, /not on 'develop'/)
  assert.equal(r.land({}, ['--wait', 'x']).status, 2)
  writeFileSync(join(r.work, 'new.txt'), 'x\n')
  assert.match(r.land().out, /commit or remove these first/)
  r.commit(r.work, {})
  const lock = join(r.common, 'pbl-land.lock')
  mkdirSync(lock)
  writeFileSync(join(lock, 'owner'), `claude/y pid ${process.pid}\n`)
  const held = r.land({}, ['--wait', '0'])
  assert.equal(held.status, 1)
  assert.ok(held.out.includes(`claude/y pid ${process.pid}`), held.out)
  assert.ok(existsSync(join(lock, 'owner')), 'another landing\'s lock is left alone')
  // Two, not one: `land.sh` counts whole seconds, so a second that turns over right after the start ends a wait of one
  // before the holder is named.
  const waited = r.land({}, ['--wait', '2'])
  assert.match(waited.out, /waiting for another landing \(claude\/y/)
  // A killed landing: reported at once, whatever --wait says, and not taken over.
  writeFileSync(join(lock, 'owner'), `claude/y pid ${spawnSync('true').pid}\n`)
  const start = Date.now()
  const dead = r.land()
  assert.match(dead.out, /no longer runs; nothing done.*rm -r/)
  assert.ok(Date.now() - start < 30000)
  assert.ok(existsSync(join(lock, 'owner')))
})

test('a leak refuses the landing, and so do hooks that are not turned on', () => {
  const r = repo()
  r.commit(r.work, { 'docs/b.md': 'b\n' })
  const before = r.develop()
  const leak = r.land({ LEAK: '1' })
  assert.equal(leak.status, 1)
  assert.match(leak.out, /the push was refused/)
  assert.equal(r.develop(), before)
  for (const args of [['core.hooksPath', join(r.original, 'gone')], ['--unset', 'core.hooksPath']]) {
    r.git(r.original, 'config', ...args)
    assert.match(r.land().out, /would skip the leak check/)
    assert.equal(r.develop(), before)
  }
})

test('a file name git would quote still counts, a commit without files lands, and the caller cannot narrow a check', () => {
  const r = repo()
  r.commit(r.work, { 'pipeline/a"b.py': 'a\n' })
  assert.equal(r.land({ FAIL: 'check-data' }).status, 1)
  const empty = repo()
  empty.git(empty.work, 'commit', '-q', '--allow-empty', '-m', 'Closes #1')
  assert.equal(empty.land().status, 0)
  assert.equal(empty.develop(), empty.head())
  const perf = repo()
  perf.commit(perf.work, { 'e2e/a.spec.ts': 'a\n' })
  assert.equal(perf.land({ PBL_PERF: '1', DURING: 'typecheck', DO: 'echo "perf=${PBL_PERF:-}" >> "$LOG"' }).status, 0)
  assert.ok(perf.calls().includes('perf='))
})

test('the pre-push hook takes develop only as a fast-forward to a commit with the landing stamp', () => {
  const r = repo()
  r.commit(r.work, { 'docs/b.md': 'b\n' })
  const direct = r.push('origin', 'HEAD:develop')
  assert.notEqual(direct.status, 0)
  assert.match(direct.stderr, /ops\/land\.sh/)
  assert.equal(r.land().status, 0)
  const stamp = (sha) => writeFileSync(join(r.common, 'pbl-gates', `${sha}.land`), '')
  const old = r.git(r.work, 'rev-parse', 'HEAD~1')
  stamp(old)
  const rewind = r.push('--force', 'origin', `${old}:refs/heads/develop`)
  assert.notEqual(rewind.status, 0)
  assert.match(rewind.stderr, /only forward/)
  assert.equal(r.develop(), r.head())
})
