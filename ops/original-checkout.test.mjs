// Tests for ops/original-checkout.sh and ops/gate-stamp.sh (friction log F18, F31; #85). Everything runs in temp git repos
// with the scripts copied in and committed. npm and gh are stubs that log their calls, so nothing real runs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const scripts = ['original-checkout.sh', 'paths.sh', 'gate-stamp.sh', 'post-check-data-status.sh']
const stampScript = here('gate-stamp.sh')
const GITHUB = 'https://github.com/owner/repo.git'

/** An original checkout on develop (with the ops scripts committed), its origin on GitHub in name, and stubs on PATH. */
function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'original-checkout-')))
  const bin = join(root, 'bin')
  const log = join(root, 'calls.log')
  const work = join(root, 'work')
  mkdirSync(bin)
  mkdirSync(join(work, 'ops'), { recursive: true })
  // `npm run check:data` as the real one ends: it stamps the tree it ran on. STUB_CHECK changes what it does first.
  writeFileSync(join(bin, 'npm'), `#!/bin/sh
echo "npm $* head=$(git rev-parse HEAD) branch=$(git branch --show-current) holder=$(cat .git/m6-merge.lock/owner)" >> "${log}"
eval "$STUB_CHECK"
bash ops/gate-stamp.sh end check-data "$(git rev-parse 'HEAD^{tree}')"
`)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
echo "gh $* branch=$(git branch --show-current)" >> "${log}"
[ -z "$STUB_GH_FAIL" ]
`)
  for (const tool of ['npm', 'gh']) chmodSync(join(bin, tool), 0o755)
  const env = {
    ...process.env, PATH: `${bin}:/usr/bin:/bin`, PBL_GH: join(bin, 'gh'), PBL_UPDATE_POLL: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  }
  delete env.STUB_CHECK
  const run = (cwd, cmd, args, extra = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...env, ...extra } })
  const git = (cwd, ...args) => {
    const r = run(cwd, 'git', args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  git(root, 'init', '-q', '-b', 'develop', work)
  for (const s of scripts) copyFileSync(here(s), join(work, 'ops', s))
  writeFileSync(join(work, '.gitignore'), 'data/\n')
  writeFileSync(join(work, 'a'), '1\n')
  git(work, 'add', '-A')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'remote', 'add', 'origin', GITHUB)
  /** A commit on its own branch, made in a linked worktree as a session makes it. Returns [sha, worktree]. */
  const session = (branch, files) => {
    const wt = join(root, branch.replace('/', '-'))
    git(work, 'worktree', 'add', '-q', '-b', branch, wt, 'develop')
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(join(wt, file, '..'), { recursive: true })
      writeFileSync(join(wt, file), content)
    }
    git(wt, 'add', '-A')
    git(wt, 'commit', '-q', '-m', branch)
    return [git(wt, 'rev-parse', 'HEAD'), wt]
  }
  const script = join(work, 'ops', 'original-checkout.sh')
  const co = (args, extra = {}, cwd = work) => run(cwd, 'bash', [script, ...args], extra)
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  const lockDir = join(work, '.git', 'm6-merge.lock')
  /** develop checked out, unchanged and nobody holding the checkout. */
  const atRest = (head) => {
    assert.equal(git(work, 'branch', '--show-current'), 'develop')
    if (head) assert.equal(git(work, 'rev-parse', 'HEAD'), head)
    assert.ok(!existsSync(lockDir), 'the lock must be given back')
  }
  return { root, work, run, git, session, script, co, calls, lockDir, atRest }
}

test('shell syntax is valid and shellcheck is clean', () => {
  const files = scripts.map((s) => here(s))
  for (const f of files) assert.equal(spawnSync('bash', ['-n', f]).status, 0, f)
  // The documents call it by name (F62).
  assert.ok(statSync(here('original-checkout.sh')).mode & 0o100, 'original-checkout.sh is not executable')
  // Required, not skipped: a missing shellcheck let Linux-only failures reach main (friction log F15).
  const sc = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' })
  assert.equal(sc.status, 0, 'shellcheck is not installed (macOS: brew install shellcheck)')
  const r = spawnSync('shellcheck', ['-x', ...files], { encoding: 'utf8', cwd: here('..') })
  assert.equal(r.status, 0, r.stdout)
})

test('check-data runs check:data on the commit under the lock, posts the status and leaves the checkout at rest', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const out = r.co(['check-data', sha, '--wait', '0'])
  assert.equal(out.status, 0, out.stderr)
  const [check, post] = r.calls().split('\n')
  assert.match(check, new RegExp(`^npm run check:data head=${sha} branch= holder=check-data ${sha.slice(0, 12)} pid \\d+$`), 'detached at the commit, lock held')
  const tree = r.git(r.work, 'rev-parse', `${sha}^{tree}`)
  assert.equal(post, `gh api --method POST repos/owner/repo/statuses/${sha} -f state=success -f context=check-data -f description=check:data passed on tree ${tree} branch=develop`)
  r.atRest(develop)
})

test('check-data run from a worktree works on the original checkout, and reads HEAD as the worktree\'s', () => {
  const r = repo()
  const [sha, wt] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const out = r.co(['check-data', 'HEAD'], {}, wt)
  assert.equal(out.status, 0, out.stderr)
  assert.match(r.calls(), new RegExp(`^npm run check:data head=${sha} `))
  r.atRest()
})

test('a failed check:data posts nothing, puts develop back and gives the lock back', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const out = r.co(['check-data', sha], { STUB_CHECK: 'exit 3' })
  assert.equal(out.status, 3, out.stderr)
  assert.doesNotMatch(r.calls(), /^gh /m)
  r.atRest(develop)
})

test('a run that is stopped (SIGTERM, SIGINT) puts develop back and gives the lock back', () => {
  for (const [signal, code] of [['TERM', 143], ['INT', 130]]) {
    const r = repo()
    const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
    // The shell that waits for npm gets the signal and acts on it once npm is done.
    const out = r.co(['check-data', sha], { STUB_CHECK: `kill -${signal} $PPID` })
    assert.equal(out.status, code, `${signal}: ${out.stderr}`)
    assert.doesNotMatch(r.calls(), /^gh /m, signal)
    r.atRest()
  }
})

test('a failed status post fails the run, with the checkout at rest and the way to post again', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const out = r.co(['check-data', sha], { STUB_GH_FAIL: '1' })
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, new RegExp(`post-check-data-status\\.sh ${sha}`))
  r.atRest()
})

test('when develop cannot be checked out again, the lock is kept and the way out is printed', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { a: 'from the branch\n' })
  const out = r.co(['check-data', sha], { STUB_CHECK: 'echo changed by the check > a' })
  assert.notEqual(out.status, 0)
  assert.ok(existsSync(r.lockDir), 'another session must not take a checkout in this state')
  const holder = readFileSync(join(r.lockDir, 'owner'), 'utf8').trim()
  assert.ok(out.stderr.includes(`release '${holder}'`), out.stderr)
  r.git(r.work, 'checkout', '-q', '-f', 'develop')
  assert.equal(r.co(['release', holder]).status, 0)
  r.atRest()
})

test('the checked-out commit may change the script itself while it runs', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'ops/original-checkout.sh': '#!/bin/sh\nexit 9\n'.repeat(400) })
  const out = r.co(['check-data', sha])
  assert.equal(out.status, 0, out.stderr)
  assert.match(r.calls(), /^gh api --method POST /m)
  r.atRest()
})

test('check-data needs develop checked out and clean, and an existing commit', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  r.git(r.work, 'checkout', '-q', '-b', 'scratch')
  const elsewhere = r.co(['check-data', sha])
  assert.equal(elsewhere.status, 1)
  assert.match(elsewhere.stderr, /not on develop/)
  assert.ok(!existsSync(r.lockDir))
  assert.equal(r.git(r.work, 'branch', '--show-current'), 'scratch')
  r.git(r.work, 'checkout', '-q', 'develop')

  writeFileSync(join(r.work, 'stray.ts'), 'x\n')
  const dirty = r.co(['check-data', sha])
  assert.equal(dirty.status, 1)
  assert.match(dirty.stderr, /not clean/)
  r.atRest()
  r.run(r.work, 'rm', ['stray.ts'])

  const unknown = r.co(['check-data', 'f'.repeat(40)])
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /no commit/)
  r.atRest()
  assert.equal(r.calls(), '', 'nothing ran')
})

test('a held checkout is not touched, and only its holder\'s name releases it', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  assert.equal(r.co(['status']).stdout.trim(), 'free')
  // As the old merge lock left it: the holder is a branch name.
  mkdirSync(r.lockDir)
  writeFileSync(join(r.lockDir, 'owner'), 'claude/old\n')
  assert.equal(r.co(['status']).stdout.trim(), 'claude/old')
  for (const args of [['check-data', sha, '--wait', '0'], ['pull']]) {
    const out = r.co(args)
    assert.equal(out.status, 1, args[0])
    assert.match(out.stderr, /held by claude\/old/)
  }
  assert.equal(r.calls(), '')
  const other = r.co(['release', 'claude/a'])
  assert.equal(other.status, 1)
  assert.ok(existsSync(r.lockDir), 'a failed release must leave the lock in place')
  assert.equal(r.co(['release', 'claude/old']).status, 0)
  assert.ok(!existsSync(r.lockDir))

  mkdirSync(r.lockDir)
  const unowned = r.co(['release', 'claude/a'])
  assert.equal(unowned.status, 1)
  assert.match(unowned.stderr, /unknown/)
  assert.ok(existsSync(r.lockDir))
})

test('check-data waits for a waiting lock and for a running data update', async () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const update = spawn('sleep', ['2'], { stdio: 'ignore' })
  const done = new Promise((resolve) => update.on('exit', resolve))
  mkdirSync(join(r.work, 'data'))
  writeFileSync(join(r.work, 'data', '.update.lock'), `${update.pid}\n`)
  // spawnSync would block the event loop that reaps `sleep`, so run the script asynchronously.
  const child = spawn('bash', [r.script, 'check-data', sha], { cwd: r.work, env: { ...process.env, PATH: `${join(r.root, 'bin')}:/usr/bin:/bin`, PBL_GH: join(r.root, 'bin', 'gh'), PBL_UPDATE_POLL: '1' } })
  let err = ''
  child.stderr.on('data', (d) => { err += d })
  const code = await new Promise((resolve) => child.on('exit', resolve))
  await done
  assert.equal(code, 0, err)
  assert.match(err, new RegExp(`waiting for the data update \\(pid ${update.pid}\\)`))
  r.atRest()
})

test('pull fast-forwards develop from origin under the lock, and stops at a develop that has its own commits', () => {
  const r = repo()
  const origin = join(r.root, 'origin.git')
  r.git(r.root, 'init', '-q', '--bare', '-b', 'develop', origin)
  r.git(r.work, 'remote', 'set-url', 'origin', origin)
  r.git(r.work, 'push', '-q', 'origin', 'develop')
  const [sha, wt] = r.session('claude/a', { b: 'merged on GitHub\n' })
  r.git(wt, 'push', '-q', 'origin', 'HEAD:develop')
  const out = r.co(['pull'])
  assert.equal(out.status, 0, out.stderr)
  r.atRest(sha)

  r.git(r.work, 'commit', '-q', '--allow-empty', '-m', 'stray local commit')
  const stray = r.git(r.work, 'rev-parse', 'HEAD')
  r.git(wt, 'commit', '-q', '--allow-empty', '-m', 'more')
  r.git(wt, 'push', '-q', 'origin', 'HEAD:develop')
  const diverged = r.co(['pull'])
  assert.notEqual(diverged.status, 0)
  r.atRest(stray)
})

test('wrong usage prints the commands and exits 2', () => {
  const r = repo()
  for (const args of [[], ['push'], ['check-data'], ['check-data', 'HEAD', '--wait'], ['check-data', 'HEAD', '--wait', 'x'], ['pull', 'now'], ['release'], ['status', 'x']]) {
    const out = r.co(args)
    assert.equal(out.status, 2, JSON.stringify(args))
    assert.match(out.stderr, /ops\/original-checkout\.sh check-data <commit>/)
  }
  r.atRest()
  assert.equal(r.calls(), '')
})

test('gate-stamp stamps the tree only when it is clean and unchanged from begin to end', () => {
  const r = repo()
  // The way package.json runs it: one shell, the start tree carried from begin to end in a variable.
  const gate = () =>
    r.run(r.work, 'sh', ['-c', `start=$(bash "${stampScript}" begin check-data) && bash "${stampScript}" end check-data "$start"`]).stderr
  const stamped = () => existsSync(join(r.work, '.git', 'pbl-gates', `${r.git(r.work, 'rev-parse', 'HEAD^{tree}')}.check-data`))

  const start = r.run(r.work, 'bash', [stampScript, 'begin', 'check-data']).stdout.trim()
  writeFileSync(join(r.work, 'a'), 'moved\n')
  r.git(r.work, 'commit', '-q', '-am', 'moved')
  assert.match(r.run(r.work, 'bash', [stampScript, 'end', 'check-data', start]).stderr, /HEAD moved/)
  assert.ok(!stamped())
  assert.match(r.run(r.work, 'bash', [stampScript, 'end', 'check-data']).stderr, /HEAD moved/, 'end without a start tree stamps nothing')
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
  const [, wt] = r.session('claude/wt', { b: 'x\n' })
  const start = r.run(wt, 'bash', [stampScript, 'begin', 'check-data']).stdout.trim()
  const end = r.run(wt, 'bash', [stampScript, 'end', 'check-data', start])
  assert.match(end.stderr, /worktree run/)
  assert.ok(!existsSync(join(r.work, '.git', 'pbl-gates')))
})
