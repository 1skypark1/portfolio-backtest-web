// Tests for ops/merge-lock.sh, ops/gate-stamp.sh and .githooks/pre-push (friction log F18, F31). Everything runs in temp
// git repos with a local bare origin. gitleaks, npm, cargo and cargo-deny are stubs on PATH that log their calls, so
// nothing real runs and the tests work where those tools are missing.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('merge-lock.sh', import.meta.url))
const stampScript = fileURLToPath(new URL('gate-stamp.sh', import.meta.url))
const pathsScript = fileURLToPath(new URL('paths.sh', import.meta.url))
const hooksDir = fileURLToPath(new URL('../.githooks', import.meta.url))

// The pinned versions, read from merge-lock.sh so moving a pin there needs no edit here.
const lockSource = readFileSync(script, 'utf8')
const pinned = (name) => lockSource.match(new RegExp(`^${name}=(\\S+)$`, 'm'))[1]

function stubs(root, tools) {
  const bin = join(root, 'bin')
  const log = join(root, 'calls.log')
  mkdirSync(bin)
  for (const tool of tools) {
    const name = tool.toUpperCase().replace('-', '_')
    // `gitleaks version` and `cargo deny --version` print the pinned version unless STUB_<TOOL>_VERSION says otherwise.
    const versionLine = {
      gitleaks: `case "$1" in version) echo "\${STUB_GITLEAKS_VERSION:-${pinned('gitleaks_version')}}"; exit 0 ;; esac\n`,
      cargo: `case "$1 $2" in "deny --version") echo "cargo-deny \${STUB_CARGO_DENY_VERSION:-${pinned('cargo_deny_version')}}"; exit 0 ;; esac\n`,
    }[tool] ?? ''
    writeFileSync(join(bin, tool), `#!/bin/sh\n${versionLine}echo "${tool} $*" >> "${log}"\nexit "\${STUB_${name}_EXIT:-0}"\n`)
    chmodSync(join(bin, tool), 0o755)
  }
  return { bin, log }
}

function repo(tools = ['gitleaks', 'npm', 'cargo', 'cargo-deny']) {
  const root = mkdtempSync(join(tmpdir(), 'merge-lock-'))
  const { bin, log } = stubs(root, tools)
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
  delete env.PBL_MERGE_LOCK_PUSH
  // The pre-push hook also reads the owner's word list; these tests must not depend on it (#79).
  env.PBL_PUSH_BLOCKLIST = join(root, 'no-word-list.txt')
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
  const lock = (...args) => run(work, 'bash', [script, ...args])
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  const stamp = (gate) => {
    mkdirSync(join(work, '.git', 'pbl-gates'), { recursive: true })
    writeFileSync(join(work, '.git', 'pbl-gates', `${git(work, 'rev-parse', 'HEAD^{tree}')}.${gate}`), 'x\n')
  }
  const commitOn = (branch, file, base = 'develop') => {
    git(work, 'checkout', '-q', '-B', branch, base)
    mkdirSync(join(work, file, '..'), { recursive: true })
    writeFileSync(join(work, file), file + '\n')
    git(work, 'add', file)
    git(work, 'commit', '-q', '-m', file)
    git(work, 'checkout', '-q', 'develop')
  }
  return { root, bin, work, origin, run, git, lock, calls, stamp, commitOn, lockDir: join(work, '.git', 'm6-merge.lock') }
}

/** A repo whose develop is one ff-merged commit ahead of origin, with the lock held by claude/a. */
function ahead(file, tools) {
  const r = repo(tools)
  r.commitOn('claude/a', file)
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.equal(r.lock('acquire', 'claude/a').status, 0)
  return r
}

test('shell syntax is valid and shellcheck is clean', () => {
  for (const f of [script, stampScript, pathsScript, join(hooksDir, 'pre-push'), join(hooksDir, 'pre-commit')]) {
    assert.equal(spawnSync('bash', ['-n', f]).status, 0, f)
  }
  // Required, not skipped: a missing shellcheck let Linux-only failures reach main (friction log F15).
  const sc = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' })
  assert.equal(sc.status, 0, 'shellcheck is not installed (macOS: brew install shellcheck)')
  const r = spawnSync('shellcheck', ['-x', script, stampScript, pathsScript, join(hooksDir, 'pre-push'), join(hooksDir, 'pre-commit')], { encoding: 'utf8', cwd: join(hooksDir, '..') })
  assert.equal(r.status, 0, r.stdout)
})

test('only the branch that took the lock can release it', () => {
  const { lock, lockDir } = repo()
  assert.equal(lock('status').stdout.trim(), 'free')
  assert.equal(lock('acquire', 'claude/a').status, 0)
  assert.equal(lock('status').stdout.trim(), 'claude/a')

  const other = lock('acquire', 'claude/b')
  assert.equal(other.status, 1)
  assert.match(other.stderr, /held by claude\/a/)
  assert.equal(lock('release', 'claude/b').status, 1)
  assert.ok(existsSync(lockDir), 'a failed release must leave the lock in place')

  assert.equal(lock('acquire', 'claude/a').status, 0, 'taking a lock you already hold is a no-op')
  assert.equal(lock('release', 'claude/a').status, 0)
  assert.ok(!existsSync(lockDir))
})

test('a lock without an owner file cannot be released by the helper', () => {
  const { lock, lockDir } = repo()
  mkdirSync(lockDir)
  const r = lock('release', 'claude/a')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /unknown/)
  assert.ok(existsSync(lockDir))
})

test('push needs the lock and develop checked out', () => {
  const r = repo()
  r.commitOn('claude/a', 'b')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.match(r.lock('push', 'claude/a').stderr, /held by free/)

  assert.equal(r.lock('acquire', 'claude/a').status, 0)
  r.git(r.work, 'checkout', '-q', 'claude/a')
  assert.match(r.lock('push', 'claude/a').stderr, /develop checked out/)
})

test('push refuses commits on develop that did not come from the lock holder', () => {
  const r = repo()
  r.commitOn('claude/other', 'x')
  r.commitOn('claude/a', 'b')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/other')
  r.git(r.work, 'merge', '-q', '--no-edit', 'claude/a')
  assert.equal(r.lock('acquire', 'claude/a').status, 0)

  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 1)
  assert.match(p.stderr, /not on claude\/a/)
  assert.match(p.stderr, / x$/m)
  assert.notEqual(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
})

test('a code push needs a check stamp for the tree being pushed', () => {
  const r = ahead('src/app.ts')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 1)
  assert.match(p.stderr, /no passing `npm run check`/)
  assert.notEqual(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
})

test('a code push with a check stamp runs gitleaks, e2e, cargo-deny and the public build, then pushes', () => {
  const r = ahead('src/app.ts')
  r.stamp('check')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 0, p.stderr)
  assert.match(r.calls(), /^gitleaks git --redact --no-banner --log-opts=origin\/develop\.\.develop \.$/m)
  assert.match(r.calls(), /^npm run test:e2e$/m)
  assert.match(r.calls(), /^cargo deny --locked check$/m)
  assert.match(r.calls(), /^npm run build:public$/m)
  assert.equal(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
})

test('a data push also needs a check:data stamp', () => {
  const r = ahead('pipeline/sources/fred.py')
  r.stamp('check')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 1)
  assert.match(p.stderr, /no passing `npm run check:data`/)
  r.stamp('check-data')
  assert.equal(r.lock('push', 'claude/a').status, 0)
})

test('a docs-only push runs gitleaks and needs no stamp, e2e or cargo-deny', () => {
  const r = ahead('docs/log.md')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 0, p.stderr)
  assert.match(p.stdout, /docs-only push/)
  assert.match(r.calls(), /^gitleaks /m)
  assert.doesNotMatch(r.calls(), /^(npm|cargo) /m)
})

test('docs/CONTRACT.md counts as a code push, since pytest reads it', () => {
  const r = ahead('docs/CONTRACT.md')
  assert.match(r.lock('push', 'claude/a').stderr, /no passing `npm run check`/)
})

test('a gitleaks finding or a failing e2e stops the push', () => {
  const r = ahead('src/app.ts')
  r.stamp('check')
  const leak = r.run(r.work, 'bash', [script, 'push', 'claude/a'], { STUB_GITLEAKS_EXIT: '1' })
  assert.equal(leak.status, 1)
  assert.match(leak.stderr, /gitleaks found a secret/)
  const e2e = r.run(r.work, 'bash', [script, 'push', 'claude/a'], { STUB_NPM_EXIT: '1' })
  assert.equal(e2e.status, 1)
  assert.match(e2e.stderr, /e2e failed/)
  assert.notEqual(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
})

test('a public build that leaves dist/data behind stops the push (#27)', () => {
  const r = ahead('src/app.ts')
  r.stamp('check')
  // dist/ is gitignored in the real repo; here it stays out of git status through the clone's exclude file.
  writeFileSync(join(r.work, '.git', 'info', 'exclude'), 'dist/\n')
  writeFileSync(join(r.bin, 'npm'), `#!/bin/sh\n[ "$2" = build:public ] && mkdir -p dist/data && touch dist/data/dataset.json\nexit 0\n`)
  const left = r.lock('push', 'claude/a')
  assert.equal(left.status, 1)
  assert.match(left.stderr, /dist\/data/)
  assert.notEqual(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))

  r.run(r.work, 'rm', ['-rf', 'dist'])
  writeFileSync(join(r.bin, 'npm'), `#!/bin/sh\n[ "$2" = build:public ] && exit 1\nexit 0\n`)
  const broken = r.lock('push', 'claude/a')
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /public build failed/)
})

test('the pre-push hook refuses a direct push to develop and lets the helper and branches through', () => {
  const r = ahead('docs/log.md')
  r.git(r.work, 'config', 'core.hooksPath', hooksDir)
  const direct = r.run(r.work, 'git', ['push', 'origin', 'develop'])
  assert.notEqual(direct.status, 0)
  assert.match(direct.stderr, /ops\/merge-lock\.sh push/)
  assert.equal(r.run(r.work, 'git', ['push', 'origin', 'claude/a']).status, 0)
  assert.equal(r.lock('push', 'claude/a').status, 0)
  assert.equal(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
})

test('the pre-push hook lets main move only forward to a tagged commit on origin/develop, and neither branch is deleted', () => {
  const r = ahead('docs/log.md')
  r.git(r.work, 'config', 'core.hooksPath', hooksDir)
  const early = r.run(r.work, 'git', ['push', 'origin', 'develop:main'])
  assert.notEqual(early.status, 0)
  assert.match(early.stderr, /already on origin\/develop/)
  assert.equal(r.lock('push', 'claude/a').status, 0)
  const untagged = r.run(r.work, 'git', ['push', 'origin', 'develop:main'])
  assert.notEqual(untagged.status, 0)
  assert.match(untagged.stderr, /only to a release tag/)
  r.git(r.work, 'tag', 'v0', 'develop~1')
  r.git(r.work, 'tag', 'v1', 'develop')
  const released = r.run(r.work, 'git', ['push', 'origin', 'develop:main'])
  assert.equal(released.status, 0, released.stderr)
  assert.equal(r.git(r.origin, 'rev-parse', 'main'), r.git(r.origin, 'rev-parse', 'develop'))
  const rewind = r.run(r.work, 'git', ['push', '--force', 'origin', 'v0:refs/heads/main'])
  assert.notEqual(rewind.status, 0)
  assert.match(rewind.stderr, /only forward/)
  assert.equal(r.git(r.origin, 'rev-parse', 'main'), r.git(r.work, 'rev-parse', 'v1'))
  for (const branch of ['main', 'develop']) {
    const gone = r.run(r.work, 'git', ['push', 'origin', `:${branch}`], { PBL_MERGE_LOCK_PUSH: '1' })
    assert.notEqual(gone.status, 0)
    assert.match(gone.stderr, /not deleted/)
  }
})

test('gate-stamp stamps the tree only when it is clean and unchanged from begin to end', () => {
  const r = repo()
  // The way package.json runs it: one shell, the start tree carried from begin to end in a variable.
  const gate = () =>
    r.run(r.work, 'sh', ['-c', `start=$(bash "${stampScript}" begin check) && bash "${stampScript}" end check "$start"`]).stderr
  const stamped = () => existsSync(join(r.work, '.git', 'pbl-gates', `${r.git(r.work, 'rev-parse', 'HEAD^{tree}')}.check`))

  const start = r.run(r.work, 'bash', [stampScript, 'begin', 'check']).stdout.trim()
  r.commitOn('develop', 'moved', 'develop')
  assert.match(r.run(r.work, 'bash', [stampScript, 'end', 'check', start]).stderr, /HEAD moved/)
  assert.ok(!stamped())
  assert.match(r.run(r.work, 'bash', [stampScript, 'end', 'check']).stderr, /HEAD moved/, 'end without a start tree stamps nothing')
  assert.ok(!stamped())

  writeFileSync(join(r.work, 'a'), 'dirty\n')
  assert.match(gate(), /not clean/)
  assert.ok(!stamped())
  r.git(r.work, 'checkout', '-q', '--', 'a')

  writeFileSync(join(r.work, 'stray.ts'), 'x\n')
  assert.match(gate(), /not clean/, 'an untracked code file can make the local run differ from the commit')
  assert.ok(!stamped())

  r.run(r.work, 'rm', ['stray.ts'])
  mkdirSync(join(r.work, 'docs'))
  writeFileSync(join(r.work, 'docs', 'a b.md'), 'x\n')
  assert.match(gate(), /passed on tree/, 'an untracked docs-only file, even with a space in its name, does not block the stamp')
  assert.ok(stamped())
})

test('gate-stamp writes nothing from a linked worktree', () => {
  const r = repo()
  const wt = join(r.root, 'wt')
  r.git(r.work, 'worktree', 'add', '-q', '-b', 'claude/wt', wt)
  const start = r.run(wt, 'bash', [stampScript, 'begin', 'check']).stdout.trim()
  const end = r.run(wt, 'bash', [stampScript, 'end', 'check', start])
  assert.match(end.stderr, /worktree run/)
  assert.ok(!existsSync(join(r.work, '.git', 'pbl-gates')))
})

test('a stamp still counts after a docs-only commit, but not after a code commit', () => {
  const r = ahead('src/app.ts')
  r.stamp('check')
  r.commitOn('claude/a', 'docs/log.md', 'claude/a')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.equal(r.lock('push', 'claude/a').status, 0, 'the history line after the gate keeps the stamp valid')

  r.commitOn('claude/a', 'src/more.ts', 'claude/a')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.match(r.lock('push', 'claude/a').stderr, /no passing `npm run check`/)
})

test('a move from code to docs is a code change', () => {
  const r = ahead('src/x.ts')
  r.stamp('check')
  assert.equal(r.lock('push', 'claude/a').status, 0)
  r.git(r.work, 'checkout', '-q', 'claude/a')
  mkdirSync(join(r.work, 'docs'), { recursive: true })
  r.git(r.work, 'mv', 'src/x.ts', 'docs/x.ts')
  r.git(r.work, 'commit', '-q', '-m', 'move')
  r.git(r.work, 'checkout', '-q', 'develop')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.match(r.lock('push', 'claude/a').stderr, /no passing `npm run check`/)
})

test('commits that cancel out still go through gitleaks', () => {
  const r = repo()
  r.commitOn('claude/a', 'src/leak.ts')
  r.git(r.work, 'checkout', '-q', 'claude/a')
  r.git(r.work, 'rm', '-q', 'src/leak.ts')
  r.git(r.work, 'commit', '-q', '-m', 'remove')
  r.git(r.work, 'checkout', '-q', 'develop')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/a')
  assert.equal(r.lock('acquire', 'claude/a').status, 0)
  const p = r.run(r.work, 'bash', [script, 'push', 'claude/a'], { STUB_GITLEAKS_EXIT: '1' })
  assert.equal(p.status, 1)
  assert.match(p.stderr, /gitleaks found a secret/)
})

test('push refuses a checkout that is not clean', () => {
  const r = ahead('src/app.ts')
  r.stamp('check')
  writeFileSync(join(r.work, 'a'), 'edited\n')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 1)
  assert.match(p.stderr, /not clean/)
})

test('a missing cargo-deny stops a code push with its install line', () => {
  const r = ahead('src/app.ts', ['gitleaks', 'npm', 'cargo'])
  r.stamp('check')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 1)
  assert.match(p.stderr, /cargo-deny is not installed/)
})

test('a gitleaks or cargo-deny version other than the pin stops the push (F19)', () => {
  const esc = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const gitleaks = pinned('gitleaks_version')
  const docs = ahead('docs/log.md')
  const leaks = docs.run(docs.work, 'bash', [script, 'push', 'claude/a'], { STUB_GITLEAKS_VERSION: `${gitleaks}-other` })
  assert.equal(leaks.status, 1)
  assert.match(leaks.stderr, new RegExp(`gitleaks is ${esc(gitleaks)}-other, not the pinned ${esc(gitleaks)}`))
  assert.notEqual(docs.git(docs.origin, 'rev-parse', 'develop'), docs.git(docs.work, 'rev-parse', 'develop'))
  const cargoDeny = pinned('cargo_deny_version')
  const code = ahead('src/app.ts')
  code.stamp('check')
  const deny = code.run(code.work, 'bash', [script, 'push', 'claude/a'], { STUB_CARGO_DENY_VERSION: `${cargoDeny}-other` })
  assert.equal(deny.status, 1)
  assert.match(deny.stderr, new RegExp(`cargo-deny is ${esc(cargoDeny)}-other, not the pinned ${esc(cargoDeny)}`))
  // Checked before the long steps: neither e2e nor cargo-deny ran.
  assert.doesNotMatch(code.calls(), /^npm run test:e2e/m)
  assert.doesNotMatch(code.calls(), /^cargo deny /m)
})

test('.claude/hooks counts as code, since a tools test reads it', () => {
  const r = ahead('.claude/hooks/x.mjs')
  assert.match(r.lock('push', 'claude/a').stderr, /no passing `npm run check`/)
})

test('.claude/settings.json counts as code, since two tools tests read it (#37)', () => {
  const r = ahead('.claude/settings.json')
  const p = r.lock('push', 'claude/a')
  assert.equal(p.status, 1)
  assert.match(p.stderr, /no passing `npm run check`/)
  assert.notEqual(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
})

test('other .claude files and docs/ records stay docs-only (#37)', () => {
  for (const file of ['.claude/agents/x.md', 'docs/notes.md', 'docs/harness/notes.md']) {
    const r = ahead(file)
    const p = r.lock('push', 'claude/a')
    assert.equal(p.status, 0, `${file}: ${p.stderr}`)
    assert.match(p.stdout, /docs-only push/, file)
  }
})

test('the pre-commit hook refuses a plain commit on develop or main and lets branches and merge commits through (F34)', () => {
  const r = repo()
  r.git(r.work, 'config', 'core.hooksPath', hooksDir)
  writeFileSync(join(r.work, 'b'), 'b\n')
  r.git(r.work, 'add', 'b')
  const direct = r.run(r.work, 'git', ['commit', '-q', '-m', 'b'])
  assert.notEqual(direct.status, 0)
  assert.match(direct.stderr, /merge-lock/)
  r.git(r.work, 'checkout', '-q', '-b', 'main')
  assert.match(r.run(r.work, 'git', ['commit', '-q', '-m', 'b']).stderr, /merge-lock/)
  r.git(r.work, 'checkout', '-q', '-b', 'claude/b')
  writeFileSync(join(r.work, 'a'), 'b\n')
  r.git(r.work, 'add', 'a')
  r.git(r.work, 'commit', '-q', '-m', 'b')
  // A conflicting merge into develop is concluded with `git commit`, which runs the hook with MERGE_HEAD present.
  r.git(r.work, 'checkout', '-q', '-b', 'claude/c', 'develop')
  writeFileSync(join(r.work, 'a'), 'c\n')
  r.git(r.work, 'commit', '-q', '-am', 'c')
  r.git(r.work, 'checkout', '-q', 'develop')
  r.git(r.work, 'merge', '-q', '--ff-only', 'claude/b')
  assert.notEqual(r.run(r.work, 'git', ['merge', '-q', '--no-edit', 'claude/c']).status, 0)
  writeFileSync(join(r.work, 'a'), 'c\n')
  r.git(r.work, 'add', 'a')
  r.git(r.work, 'commit', '-q', '--no-edit')
  assert.equal(r.git(r.work, 'log', '-1', '--format=%P').split(' ').length, 2)
})

test('push warns when a ticket is referred to but never closed, and not when it is', () => {
  const r = ahead('docs/a.md')
  r.git(r.work, 'commit', '-q', '--allow-empty', '-m', 'Work on the thing\n\nRefs #7')
  r.git(r.work, 'branch', '-f', 'claude/a', 'develop')
  const open = r.lock('push', 'claude/a')
  assert.equal(open.status, 0, open.stderr)
  assert.match(open.stderr, /#7 \(Refs\) but never closes it/)
  r.git(r.work, 'commit', '-q', '--allow-empty', '-m', 'More\n\nRefs #8')
  r.git(r.work, 'commit', '-q', '--allow-empty', '-m', 'Finish\n\nCloses #8')
  r.git(r.work, 'branch', '-f', 'claude/a', 'develop')
  const closed = r.lock('push', 'claude/a')
  assert.equal(closed.status, 0, closed.stderr)
  assert.doesNotMatch(closed.stderr, /never closes/)
})

/** A linked worktree on `branch` with one commit touching `file`, as a session has. */
function session(r, branch, file) {
  const wt = join(r.root, branch.replace('/', '-'))
  r.git(r.work, 'worktree', 'add', '-q', '-b', branch, wt, 'develop')
  mkdirSync(join(wt, file, '..'), { recursive: true })
  writeFileSync(join(wt, file), file + '\n')
  r.git(wt, 'add', file)
  r.git(wt, 'commit', '-q', '-m', file)
  return wt
}

test('docs merges a docs-only branch into develop, pushes it and gives the lock back', () => {
  const r = repo()
  const wt = session(r, 'claude/d', 'docs/log.md')
  const out = r.run(wt, 'bash', [script, 'docs', 'claude/d', '--wait', '0'])
  assert.equal(out.status, 0, out.stderr)
  assert.equal(r.git(r.origin, 'rev-parse', 'develop'), r.git(r.work, 'rev-parse', 'develop'))
  assert.equal(r.git(r.work, 'show', 'develop:docs/log.md'), 'docs/log.md')
  assert.equal(r.lock('status').stdout.trim(), 'free')
})

test('docs refuses a branch with code and takes no lock', () => {
  const r = repo()
  const wt = session(r, 'claude/e', 'src/x.ts')
  const out = r.run(wt, 'bash', [script, 'docs', 'claude/e', '--wait', '0'])
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /more than docs/)
  assert.equal(r.lock('status').stdout.trim(), 'free')
  assert.notEqual(r.git(r.origin, 'rev-parse', 'develop'), r.git(wt, 'rev-parse', 'HEAD'))
})

test('docs waits for nobody: a held lock stops it without touching develop', () => {
  const r = repo()
  const wt = session(r, 'claude/f', 'docs/x.md')
  assert.equal(r.lock('acquire', 'claude/other').status, 0)
  const before = r.git(r.work, 'rev-parse', 'develop')
  const out = r.run(wt, 'bash', [script, 'docs', 'claude/f', '--wait', '0'])
  assert.notEqual(out.status, 0)
  assert.equal(r.git(r.work, 'rev-parse', 'develop'), before)
  assert.equal(r.lock('status').stdout.trim(), 'claude/other')
})

test('docs stops before the lock when the branch does not contain origin/develop, and develop stays equal to origin', () => {
  const r = repo()
  const behind = session(r, 'claude/g', 'docs/g.md')
  const ahead2 = session(r, 'claude/h', 'docs/h.md')
  assert.equal(r.run(ahead2, 'bash', [script, 'docs', 'claude/h', '--wait', '0']).status, 0)
  const out = r.run(behind, 'bash', [script, 'docs', 'claude/g', '--wait', '0'])
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /does not contain origin\/develop/)
  assert.equal(r.lock('status').stdout.trim(), 'free')
  assert.equal(r.git(r.work, 'rev-parse', 'develop'), r.git(r.origin, 'rev-parse', 'develop'))
  // After merging origin/develop in its worktree the same branch goes through by fast-forward.
  r.git(behind, 'merge', '-q', '--no-edit', 'origin/develop')
  assert.equal(r.run(behind, 'bash', [script, 'docs', 'claude/g', '--wait', '0']).status, 0)
  assert.equal(r.git(r.origin, 'rev-parse', 'develop'), r.git(behind, 'rev-parse', 'HEAD'))
})

test('docs leaves an original checkout that is not on develop untouched and releases the lock', () => {
  const r = repo()
  const wt = session(r, 'claude/i', 'docs/i.md')
  r.git(r.work, 'checkout', '-q', '-b', 'scratch')
  const before = r.git(r.work, 'rev-parse', 'HEAD')
  const out = r.run(wt, 'bash', [script, 'docs', 'claude/i', '--wait', '0'])
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /not on develop/)
  assert.equal(r.git(r.work, 'rev-parse', 'HEAD'), before)
  assert.equal(r.lock('status').stdout.trim(), 'free')
})

test('a failed docs push puts develop back at origin and releases the lock', () => {
  const r = repo()
  const wt = session(r, 'claude/j', 'docs/j.md')
  const out = r.run(wt, 'bash', [script, 'docs', 'claude/j', '--wait', '0'], { STUB_GITLEAKS_EXIT: '1' })
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /back at/)
  assert.equal(r.git(r.work, 'rev-parse', 'develop'), r.git(r.origin, 'rev-parse', 'develop'))
  assert.equal(r.lock('status').stdout.trim(), 'free')
})
