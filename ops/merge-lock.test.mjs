// Tests for ops/merge-lock.sh (friction log F18). Everything runs in temp git repos with a local bare origin.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('merge-lock.sh', import.meta.url))
const run = (cwd, cmd, args) => spawnSync(cmd, args, { cwd, encoding: 'utf8' })
const git = (cwd, ...args) => {
  const r = run(cwd, 'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}
const lock = (cwd, ...args) => run(cwd, 'bash', [script, ...args])

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'merge-lock-'))
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  git(root, 'init', '-q', '--bare', '-b', 'main', origin)
  git(root, 'clone', '-q', origin, work)
  git(work, 'checkout', '-q', '-b', 'main')
  writeFileSync(join(work, 'a'), '1\n')
  git(work, 'add', 'a')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'push', '-q', 'origin', 'main')
  return { work, origin, lockDir: join(work, '.git', 'm6-merge.lock') }
}

function commitOn(work, branch, file) {
  git(work, 'checkout', '-q', '-B', branch, 'main')
  writeFileSync(join(work, file), file + '\n')
  git(work, 'add', file)
  git(work, 'commit', '-q', '-m', file)
  git(work, 'checkout', '-q', 'main')
}

test('shell syntax is valid and shellcheck is clean', () => {
  assert.equal(spawnSync('bash', ['-n', script]).status, 0)
  // Required, not skipped: a missing shellcheck let Linux-only failures reach main (friction log F15).
  const sc = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' })
  assert.equal(sc.status, 0, 'shellcheck is not installed (macOS: brew install shellcheck)')
  const r = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('only the branch that took the lock can release it', () => {
  const { work, lockDir } = repo()
  assert.equal(lock(work, 'status').stdout.trim(), 'free')
  assert.equal(lock(work, 'acquire', 'claude/a').status, 0)
  assert.equal(lock(work, 'status').stdout.trim(), 'claude/a')

  const other = lock(work, 'acquire', 'claude/b')
  assert.equal(other.status, 1)
  assert.match(other.stderr, /held by claude\/a/)
  const steal = lock(work, 'release', 'claude/b')
  assert.equal(steal.status, 1)
  assert.ok(existsSync(lockDir), 'a failed release must leave the lock in place')

  assert.equal(lock(work, 'acquire', 'claude/a').status, 0, 'taking a lock you already hold is a no-op')
  assert.equal(lock(work, 'release', 'claude/a').status, 0)
  assert.ok(!existsSync(lockDir))
})

test('a lock without an owner file cannot be released by the helper', () => {
  const { work, lockDir } = repo()
  mkdirSync(lockDir)
  const r = lock(work, 'release', 'claude/a')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /unknown/)
  assert.ok(existsSync(lockDir))
})

test('push needs the lock and main checked out', () => {
  const { work } = repo()
  commitOn(work, 'claude/a', 'b')
  git(work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.match(lock(work, 'push', 'claude/a').stderr, /held by free/)

  assert.equal(lock(work, 'acquire', 'claude/a').status, 0)
  git(work, 'checkout', '-q', 'claude/a')
  assert.match(lock(work, 'push', 'claude/a').stderr, /main checked out/)
})

test('push refuses commits on main that did not come from the lock holder', () => {
  const { work, origin } = repo()
  commitOn(work, 'claude/other', 'x')
  commitOn(work, 'claude/a', 'b')
  git(work, 'merge', '-q', '--ff-only', 'claude/other')
  git(work, 'merge', '-q', '--no-edit', 'claude/a')
  assert.equal(lock(work, 'acquire', 'claude/a').status, 0)

  const r = lock(work, 'push', 'claude/a')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /not on claude\/a/)
  assert.match(r.stderr, / x$/m)
  assert.notEqual(git(origin, 'rev-parse', 'main'), git(work, 'rev-parse', 'main'))
})

test('push sends main when every new commit is on the lock holder branch', () => {
  const { work, origin } = repo()
  commitOn(work, 'claude/a', 'b')
  git(work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.equal(lock(work, 'acquire', 'claude/a').status, 0)

  const r = lock(work, 'push', 'claude/a')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(git(origin, 'rev-parse', 'main'), git(work, 'rev-parse', 'main'))
})
