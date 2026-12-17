// Tests for .githooks/pre-commit and the branch rules of .githooks/pre-push (friction log F18, F31, F34; #85). Everything
// runs in temp git repos with a stub gitleaks on PATH; ops/push-guard.test.mjs tests the leak check behind pre-push.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const hooksDir = fileURLToPath(new URL('../.githooks', import.meta.url))

/** A work clone with a bare origin and both hooks on. develop is on origin; claude/a is one commit ahead of it. */
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'git-hooks-'))
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(bin, 'gitleaks'), 0o755)
  const env = {
    ...process.env, PATH: `${bin}:/usr/bin:/bin`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
    // The pre-push hook also reads the owner's word list; these tests must not depend on it (#79).
    PBL_PUSH_BLOCKLIST: join(root, 'no-word-list.txt'),
  }
  const run = (cwd, cmd, args, extra = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...env, ...extra } })
  const git = (cwd, ...args) => {
    const r = run(cwd, 'git', args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  git(root, 'init', '-q', '--bare', '-b', 'develop', origin)
  git(root, 'clone', '-q', origin, work)
  git(work, 'checkout', '-q', '-b', 'develop')
  writeFileSync(join(work, 'a'), '1\n')
  git(work, 'add', 'a')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'push', '-q', 'origin', 'develop')
  git(work, 'checkout', '-q', '-b', 'claude/a')
  writeFileSync(join(work, 'b'), 'b\n')
  git(work, 'add', 'b')
  git(work, 'commit', '-q', '-m', 'b')
  git(work, 'checkout', '-q', 'develop')
  git(work, 'config', 'core.hooksPath', hooksDir)
  const push = (...args) => run(work, 'git', ['push', ...args])
  return { root, origin, work, run, git, push }
}

test('shell syntax is valid and shellcheck is clean', () => {
  const files = ['pre-push', 'pre-commit', 'push-leak-check.sh'].map((f) => join(hooksDir, f))
  for (const f of files) assert.equal(spawnSync('bash', ['-n', f]).status, 0, f)
  const sc = spawnSync('shellcheck', ['-x', ...files], { encoding: 'utf8', cwd: join(hooksDir, '..') })
  assert.equal(sc.status, 0, sc.stdout + sc.stderr)
})

test('the pre-push hook refuses every push to develop and lets other branches through', () => {
  const r = repo()
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  // The override of the old merge lock opens nothing now: develop changes only through a pull request.
  for (const extra of [{}, { PBL_MERGE_LOCK_PUSH: '1' }]) {
    const direct = r.run(r.work, 'git', ['push', 'origin', 'develop'], extra)
    assert.notEqual(direct.status, 0)
    assert.match(direct.stderr, /pull request/)
  }
  assert.notEqual(r.push('origin', 'claude/a:develop').status, 0)
  assert.equal(r.push('origin', 'claude/a').status, 0)
})

test('the pre-push hook lets main move only forward to a tagged commit on origin/develop, and neither branch is deleted', () => {
  const r = repo()
  const early = r.push('origin', 'claude/a:main')
  assert.notEqual(early.status, 0)
  assert.match(early.stderr, /already on origin\/develop/)
  // As a pull request merge leaves origin: the commit is on develop.
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  r.git(r.work, 'push', '-q', '--no-verify', 'origin', 'develop')
  const untagged = r.push('origin', 'develop:main')
  assert.notEqual(untagged.status, 0)
  assert.match(untagged.stderr, /only to a release tag/)
  r.git(r.work, 'tag', 'v0', 'develop~1')
  r.git(r.work, 'tag', 'v1', 'develop')
  const released = r.push('origin', 'develop:main')
  assert.equal(released.status, 0, released.stderr)
  assert.equal(r.git(r.origin, 'rev-parse', 'main'), r.git(r.origin, 'rev-parse', 'develop'))
  const rewind = r.push('--force', 'origin', 'v0:refs/heads/main')
  assert.notEqual(rewind.status, 0)
  assert.match(rewind.stderr, /only forward/)
  assert.equal(r.git(r.origin, 'rev-parse', 'main'), r.git(r.work, 'rev-parse', 'v1'))
  for (const branch of ['main', 'develop']) {
    const gone = r.push('origin', `:${branch}`)
    assert.notEqual(gone.status, 0)
    assert.match(gone.stderr, /not deleted/)
  }
})

test('the pre-commit hook refuses a commit on develop or main, a concluded merge included, and lets branches through (F34)', () => {
  const r = repo()
  writeFileSync(join(r.work, 'c'), 'c\n')
  r.git(r.work, 'add', 'c')
  const direct = r.run(r.work, 'git', ['commit', '-q', '-m', 'c'])
  assert.notEqual(direct.status, 0)
  assert.match(direct.stderr, /pull request/)
  r.git(r.work, 'checkout', '-q', '-b', 'main')
  assert.match(r.run(r.work, 'git', ['commit', '-q', '-m', 'c']).stderr, /pull request/)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/c')
  r.git(r.work, 'commit', '-q', '-m', 'c')
  // A conflicting merge into develop is concluded with `git commit`, which runs the hook with MERGE_HEAD present.
  r.git(r.work, 'checkout', '-q', 'develop')
  writeFileSync(join(r.work, 'c'), 'other\n')
  r.git(r.work, 'add', 'c')
  r.git(r.work, 'commit', '-q', '--no-verify', '-m', 'other')
  assert.notEqual(r.run(r.work, 'git', ['merge', '-q', '--no-edit', 'claude/c']).status, 0)
  r.git(r.work, 'add', 'c')
  assert.notEqual(r.run(r.work, 'git', ['commit', '-q', '--no-edit']).status, 0)
})
