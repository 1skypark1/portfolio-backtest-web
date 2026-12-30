// Tests for ops/original-checkout.sh and ops/gate-stamp.sh (friction log F18, F31; #85). Everything runs in temp git repos
// with the scripts copied in and committed. npm and gh are stubs that log their calls, so nothing real runs.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const scripts = ['original-checkout.sh', 'paths.sh', 'gate-stamp.sh', 'post-check-data-status.sh']
const stampScript = here('gate-stamp.sh')
const GITHUB = 'https://github.com/owner/repo.git'
const project = here('..')
const python = join(project, '.venv', 'bin', 'python')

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
eval "$STUB_CHECK" || exit "$?"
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
  // The timeout turns a script that never ends into a failed test.
  const run = (cwd, cmd, args, extra = {}) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 30_000, env: { ...env, ...extra } })
  const git = (cwd, ...args) => {
    const r = run(cwd, 'git', args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  git(root, 'init', '-q', '-b', 'develop', work)
  for (const s of scripts) copyFileSync(here(s), join(work, 'ops', s))
  writeFileSync(join(work, '.gitignore'), 'data/\npublic/data/\n')
  writeFileSync(join(work, 'a'), '1\n')
  git(work, 'add', '-A')
  git(work, 'commit', '-q', '-m', 'init')
  git(work, 'remote', 'add', 'origin', GITHUB)
  /** A commit on its own branch, made in a linked worktree as a session makes it. Returns [sha, worktree]. A function
   * instead of files changes the worktree and the index itself. */
  const session = (branch, files) => {
    const wt = join(root, branch.replace('/', '-'))
    git(work, 'worktree', 'add', '-q', '-b', branch, wt, 'develop')
    if (typeof files === 'function') files(wt)
    else {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(join(wt, file, '..'), { recursive: true })
        writeFileSync(join(wt, file), content)
      }
      git(wt, 'add', '-A')
    }
    git(wt, 'commit', '-q', '-m', branch)
    return [git(wt, 'rev-parse', 'HEAD'), wt]
  }
  const script = join(work, 'ops', 'original-checkout.sh')
  const co = (args, extra = {}, cwd = work) => run(cwd, 'bash', [script, ...args], extra)
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
  const lockDir = join(work, '.git', 'm6-merge.lock')
  const updateLock = join(work, 'data', '.update.lock')
  /** An ignored file of the original checkout, as the real data is: its only copy. */
  const real = (file, content = 'the only copy\n') => {
    mkdirSync(join(work, file, '..'), { recursive: true })
    writeFileSync(join(work, file), content)
    return () => assert.equal(readFileSync(join(work, file), 'utf8'), content, `${file} was touched`)
  }
  /** develop checked out, unchanged, and nobody holding the checkout or keeping the data update out. */
  const atRest = (head) => {
    assert.equal(git(work, 'branch', '--show-current'), 'develop')
    if (head) assert.equal(git(work, 'rev-parse', 'HEAD'), head)
    assert.ok(!existsSync(lockDir), 'the lock must be given back')
    assert.ok(!existsSync(updateLock), 'the data update lock must be removed')
  }
  return { root, work, env, run, git, session, script, co, calls, lockDir, updateLock, real, atRest }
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
  const out = r.co(['check-data', sha], { STUB_CHECK: 'sh -c "exit 3"' })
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

test('SIGKILL on the detached checkout leaves both locks until develop is repaired', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const out = r.co(['run-at', sha, '--', 'sh', '-c', 'kill -KILL "$PPID"'])
  assert.equal(out.signal, 'SIGKILL', out.stderr)
  assert.equal(r.git(r.work, 'rev-parse', 'HEAD'), sha)
  assert.equal(readFileSync(r.updateLock, 'utf8'), '1\n')
  const holder = r.co(['status']).stdout.trim()
  assert.match(holder, /^run-at [a-f0-9]+ pid \d+$/)
  assert.equal(r.co(['release', holder]).status, 1)
  assert.equal(readFileSync(r.updateLock, 'utf8'), '1\n')
  assertPythonBlocked(r)

  r.git(r.work, 'switch', '-q', 'develop')
  assert.equal(r.co(['release', holder]).status, 0)
  r.atRest(develop)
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
  assert.equal(readFileSync(r.updateLock, 'utf8').trim(), '1')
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

/** Runs the script while another process holds the data update lock for two seconds. */
async function duringAnUpdate(r, args) {
  mkdirSync(join(r.work, 'data'), { recursive: true })
  // Like the pipeline, it removes its own lock when it ends.
  const update = spawn('sh', ['-c', 'sleep 2; rm -f "$0"', r.updateLock], { stdio: 'ignore' })
  const done = new Promise((resolve) => update.on('exit', resolve))
  writeFileSync(r.updateLock, `${update.pid}`)
  // spawnSync would block the event loop that reaps `sleep`, so run the script asynchronously.
  const env = { ...process.env, PATH: `${join(r.root, 'bin')}:/usr/bin:/bin`, PBL_GH: join(r.root, 'bin', 'gh'), PBL_UPDATE_POLL: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
  const child = spawn('bash', [r.script, ...args], { cwd: r.work, env })
  let err = ''
  child.stderr.on('data', (d) => { err += d })
  const code = await new Promise((resolve) => child.on('exit', resolve))
  await done
  assert.equal(code, 0, err)
  assert.match(err, new RegExp(`waiting for the data update \\(pid ${update.pid}\\)`))
}

/** develop's next commit on a bare origin, made in a worktree as a merged pull request would leave it. */
function onOrigin(r, files) {
  const origin = join(r.root, 'origin.git')
  r.git(r.root, 'init', '-q', '--bare', '-b', 'develop', origin)
  r.git(r.work, 'remote', 'set-url', 'origin', origin)
  r.git(r.work, 'push', '-q', 'origin', 'develop')
  const [sha, wt] = r.session('claude/merged', files)
  r.git(wt, 'push', '-q', 'origin', 'HEAD:develop')
  return [sha, wt]
}

test('check-data and pull wait for a running data update', async () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  await duringAnUpdate(r, ['check-data', sha, '--wait', '30'])
  r.atRest()
  const [merged] = onOrigin(r, { b: 'x\n' })
  await duringAnUpdate(r, ['pull', '--wait', '30'])
  r.atRest(merged)
})

/** A process that outlives the test's runs and holds the data update lock: a hung update, or a program that got its pid. */
function updateThatNeverEnds(t, r) {
  const update = spawn('sleep', ['60'], { stdio: 'ignore' })
  t.after(() => update.kill())
  mkdirSync(join(r.work, 'data'), { recursive: true })
  writeFileSync(r.updateLock, `${update.pid}`)
  return update.pid
}

test('check-data and pull stop waiting for a data update at the --wait deadline, and leave its lock alone', (t) => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  onOrigin(r, { b: 'x\n' })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const pid = updateThatNeverEnds(t, r)
  // No --wait means no waiting. The poll is longer than the wait, so a full sleep would overrun the deadline.
  for (const args of [['check-data', sha], ['check-data', sha, '--wait', '1'], ['pull'], ['pull', '--wait', '1']]) {
    const start = Date.now()
    const out = r.co(args, { PBL_UPDATE_POLL: '20' })
    assert.equal(out.status, 1, `${args}: ${out.stderr}`)
    assert.ok(Date.now() - start < 15_000, `${args}: waited past the deadline`)
    assert.match(out.stderr, new RegExp(`data update \\(pid ${pid}\\) still holds .*\\.update\\.lock.*nothing done`), `${args}`)
    assert.equal(readFileSync(r.updateLock, 'utf8'), `${pid}`, 'not ours to remove')
    assert.ok(!existsSync(r.lockDir), `${args}: the checkout lock must be given back`)
    assert.equal(r.git(r.work, 'branch', '--show-current'), 'develop')
    assert.equal(r.git(r.work, 'rev-parse', 'HEAD'), develop)
  }
  assert.equal(r.calls(), '', 'nothing ran')
})

test('the wait for the checkout and the wait for a data update share one deadline', (t) => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  updateThatNeverEnds(t, r)
  mkdirSync(r.lockDir)
  writeFileSync(join(r.lockDir, 'owner'), 'claude/old\n')
  // The other session gives the checkout back after 4 of the 6 seconds. A wait of its own for the update would make 10.
  spawn('sh', ['-c', 'sleep 4; rm -rf "$0"', r.lockDir], { stdio: 'ignore' })
  const start = Date.now()
  const out = r.co(['check-data', sha, '--wait', '6'])
  const took = Date.now() - start
  assert.equal(out.status, 1, out.stderr)
  assert.match(out.stderr, /still holds .*\.update\.lock/, 'it got the checkout and then waited for the update')
  assert.ok(took < 9_000, `took ${took} ms`)
  assert.ok(!existsSync(r.lockDir))
})

test('a dead update\'s lock that happens to carry the script\'s own pid is not taken for its own', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  onOrigin(r, { b: 'x\n' })
  mkdirSync(join(r.work, 'data'), { recursive: true })
  // exec keeps the pid, so the script starts as the process the lock names.
  const samePid = (args) => r.run(r.work, 'bash', ['-c', 'echo $$ > data/.update.lock; exec bash "$@"', 'sh', r.script, ...args])
  for (const args of [['check-data', sha], ['check-data', sha, '--wait', '2'], ['pull']]) {
    const out = samePid(args)
    assert.equal(out.status, 1, out.stderr)
    assert.match(out.stderr, /belongs to no running update/, `${args}`)
    assert.ok(existsSync(r.updateLock), `${args}: not ours to remove`)
    assert.ok(!existsSync(r.lockDir))
  }
  // The same when the run stops before it looks at the update lock.
  writeFileSync(join(r.work, 'stray.ts'), 'x\n')
  assert.match(samePid(['pull']).stderr, /not clean/)
  assert.ok(existsSync(r.updateLock), 'not ours to remove')
  assert.equal(r.calls(), '', 'nothing ran')
})

test('the persistent update lock is already in place when checkout changes', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const hooks = join(r.work, '.git', 'hooks')
  r.git(r.work, 'config', 'core.hooksPath', hooks)
  writeFileSync(join(hooks, 'post-checkout'), `#!/bin/sh
if [ "$(git rev-parse HEAD)" = "${sha}" ]; then cp data/.update.lock data/seen-at-detach; fi
`, { mode: 0o755 })
  const out = r.co(['check-data', sha], { STUB_CHECK: 'test "$(cat data/.update.lock)" = 1' })
  assert.equal(out.status, 0, out.stderr)
  assert.equal(readFileSync(join(r.work, 'data', 'seen-at-detach'), 'utf8'), '1\n')
  r.atRest()

  // pull changes the files too.
  const [merged] = onOrigin(r, { b: 'x\n' })
  writeFileSync(join(hooks, 'post-merge'), `#!/bin/sh
cp data/.update.lock data/seen-by-pull
bash ops/original-checkout.sh release "$(cat .git/m6-merge.lock/owner)" >data/release-while-running 2>&1
`, { mode: 0o755 })
  assert.equal(r.co(['pull']).status, 0)
  assert.equal(readFileSync(join(r.work, 'data', 'seen-by-pull'), 'utf8'), '1\n')
  assert.match(readFileSync(join(r.work, 'data', 'release-while-running'), 'utf8'), /is still running/)
  r.atRest(merged)
})

test('returning to develop with carried-over edits keeps both locks', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const out = r.co(['check-data', sha], { STUB_CHECK: 'echo changed by the check > a' })
  assert.equal(out.status, 1, out.stderr)
  assert.equal(r.git(r.work, 'branch', '--show-current'), 'develop')
  assert.equal(readFileSync(r.updateLock, 'utf8'), '1\n')
  assert.doesNotMatch(r.calls(), /^gh /m)
  const holder = r.co(['status']).stdout.trim()
  assert.match(r.co(['release', holder]).stderr, /not a clean develop/)
  r.git(r.work, 'restore', '--', 'a')
  assert.equal(r.co(['release', holder]).status, 0)
  r.atRest(develop)
})

test('a data update lock that no running update holds is neither taken nor removed', () => {
  for (const content of ['999999999', '', 'garbage', '1']) {
    const r = repo()
    const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
    onOrigin(r, { b: 'x\n' })
    const develop = r.git(r.work, 'rev-parse', 'HEAD')
    mkdirSync(join(r.work, 'data'))
    writeFileSync(r.updateLock, content)
    for (const args of [['check-data', sha], ['pull']]) {
      const out = r.co(args, { PBL_UPDATE_POLL: '0' })
      assert.equal(out.status, 1, `${JSON.stringify(content)} ${args[0]}: ${out.stderr}`)
      assert.match(out.stderr, /\.update\.lock/)
      assert.equal(readFileSync(r.updateLock, 'utf8'), content, 'not ours to remove')
      assert.equal(r.git(r.work, 'rev-parse', 'HEAD'), develop)
      assert.ok(!existsSync(r.lockDir))
    }
    assert.equal(r.calls(), '', 'nothing ran')
  }
})

test('a commit that tracks an ignored path is refused before anything moves, and the real file stays', () => {
  const tracked = {
    'data/raw/spy.parquet': (r, wt) => {
      mkdirSync(join(wt, 'data', 'raw'), { recursive: true })
      writeFileSync(join(wt, 'data', 'raw', 'spy.parquet'), 'from the branch\n')
      r.git(wt, 'add', '-f', 'data/raw/spy.parquet')
    },
    'public/data/dataset.json': (r, wt) => {
      mkdirSync(join(wt, 'public', 'data'), { recursive: true })
      writeFileSync(join(wt, 'public', 'data', 'dataset.json'), 'from the branch\n')
      r.git(wt, 'add', '-f', 'public/data/dataset.json')
    },
    // git quotes such a name unless asked for NUL-separated output, and the quoted form matches no rule.
    'data/raw/a"b': (r, wt) => {
      const blob = r.git(wt, 'hash-object', '-w', join(wt, 'a'))
      r.git(wt, 'update-index', '--add', '--cacheinfo', `100644,${blob},data/raw/a"b`)
    },
    // On the Mac's disk, which ignores case, this is the same file as data/raw/spy.parquet.
    'DATA/raw/spy.parquet': (r, wt) => {
      const blob = r.git(wt, 'hash-object', '-w', join(wt, 'a'))
      r.git(wt, 'update-index', '--add', '--cacheinfo', `100644,${blob},DATA/raw/spy.parquet`)
    },
  }
  for (const [path, add] of Object.entries(tracked)) {
    const r = repo()
    r.git(r.work, 'config', 'core.ignorecase', 'true')
    const kept = r.real(path.toLowerCase().startsWith('data') ? 'data/raw/spy.parquet' : path)
    const [sha, wt] = onOrigin(r, (at) => add(r, at))
    const develop = r.git(r.work, 'rev-parse', 'HEAD')
    for (const args of [['check-data', sha], ['pull']]) {
      const out = r.co(args)
      assert.equal(out.status, 1, `${path} ${args[0]}: ${out.stderr}`)
      assert.match(out.stderr, /ignore/)
      assert.ok(out.stderr.includes(path), out.stderr)
      kept()
      r.atRest(develop)
    }
    assert.equal(r.calls(), '', 'nothing ran')
    assert.equal(r.git(wt, 'rev-parse', 'HEAD'), sha)
  }
})

test('git itself is told not to overwrite ignored files, for what the path check cannot see', () => {
  const r = repo()
  const kept = r.real('public/data/dataset.json')
  // A symlink in the place of the directory above the ignored ones matches no ignore rule.
  const [sha] = onOrigin(r, (wt) => {
    symlinkSync('/nowhere', join(wt, 'public'))
    r.git(wt, 'add', 'public')
  })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  for (const args of [['check-data', sha], ['pull']]) {
    const out = r.co(args)
    assert.notEqual(out.status, 0, args[0])
    kept()
    r.atRest(develop)
  }
  assert.equal(r.calls(), '')
})

test('switching back never overwrites an ignored file: it fails loudly and keeps the data update out', () => {
  const r = repo()
  // The branch stops tracking `a` and ignores it, and the check leaves a file there.
  const [sha] = r.session('claude/a', (wt) => {
    r.git(wt, 'rm', '-q', 'a')
    writeFileSync(join(wt, '.gitignore'), 'data/\npublic/data/\na\n')
    r.git(wt, 'add', '.gitignore')
  })
  const out = r.co(['check-data', sha], { STUB_CHECK: 'ln data/.update.lock data/held-lock && echo the only copy > a' })
  assert.notEqual(out.status, 0)
  assert.equal(readFileSync(join(r.work, 'a'), 'utf8'), 'the only copy\n')
  assert.match(out.stderr, /COULD NOT SWITCH BACK TO DEVELOP/)
  assert.ok(existsSync(r.lockDir), 'another session must not take a checkout in this state')
  // launchd's pid never ends, so the daily update stays out until someone repairs the checkout.
  assert.equal(readFileSync(r.updateLock, 'utf8').trim(), '1')
  assert.equal(statSync(r.updateLock).ino, statSync(join(r.work, 'data/held-lock')).ino, 'recovery needs no lock rewrite')
  const holder = readFileSync(join(r.lockDir, 'owner'), 'utf8').trim()
  assert.ok(out.stderr.includes(`release '${holder}'`), out.stderr)

  const early = r.co(['release', holder])
  assert.equal(early.status, 1, 'not while the checkout is still away from develop')
  assert.ok(existsSync(r.updateLock) && existsSync(r.lockDir))
  r.run(r.work, 'rm', ['a'])
  r.git(r.work, 'switch', '-q', 'develop')
  assert.equal(r.co(['release', holder]).status, 0)
  r.atRest()
})

test('run-at runs a command on a commit with both locks held, and hands on its exit code', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const look = 'echo "$1 $(git rev-parse HEAD) $(cat .git/m6-merge.lock/owner) / $(cat data/.update.lock)"; exit 7'
  const out = r.co(['run-at', sha, '--wait', '0', '--', 'bash', '-c', look, 'x', 'two words'])
  assert.equal(out.status, 7, out.stderr)
  assert.match(out.stdout, new RegExp(`^two words ${sha} run-at ${sha.slice(0, 12)} pid \\d+ / 1$`, 'm'))
  r.atRest(develop)
  assert.equal(r.co(['run-at', sha]).status, 2, 'a command is required')
  mkdirSync(r.lockDir)
  const held = r.co(['run-at', sha, '--', 'touch', join(r.root, 'ran')])
  assert.equal(held.status, 1)
  assert.ok(!existsSync(join(r.root, 'ran')), 'a held checkout runs nothing')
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

test('a poll that is not whole seconds is refused before anything is taken', () => {
  const r = repo()
  for (const poll of ['0.5', 'x', '-1']) {
    const out = r.co(['pull', '--wait', '60'], { PBL_UPDATE_POLL: poll })
    assert.equal(out.status, 2, `${poll}: ${out.stderr}`)
    assert.match(out.stderr, /PBL_UPDATE_POLL/)
    r.atRest()
  }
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

test('update lock is published atomically without empty file and leaves no temp file', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const out = r.co(['check-data', sha], {
    STUB_CHECK: 'test -s data/.update.lock && test "$(ls data/.update.lock.* 2>/dev/null | wc -l)" -eq 0',
  })
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(readdirSync(join(r.work, 'data')), [])

  // Refusing a dead lock also cleans up the unpublished temp file.
  writeFileSync(r.updateLock, '999999999\n')
  const refused = r.co(['check-data', sha], { PBL_UPDATE_POLL: '0' })
  assert.equal(refused.status, 1)
  assert.deepEqual(readdirSync(join(r.work, 'data')), ['.update.lock'])
})

function pythonProbe(r, name, source) {
  assert.ok(existsSync(python), 'the lock integration tests require .venv/bin/python')
  const file = join(r.root, name)
  writeFileSync(file, `
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
from pipeline.config import Layout
root = Path(sys.argv[1])
${source}`)
  return file
}

function blockedProbe(r) {
  return pythonProbe(r, 'probe.py', `
from pipeline.run import UpdateLocked, update_lock
try:
    with update_lock(Layout(root)):
        raise SystemExit("Python acquired the checkout operation's lock")
except UpdateLocked:
    Path(sys.argv[3]).write_text("python denied", encoding="utf-8")
`)
}

function assertPythonBlocked(r) {
  const marker = join(r.root, 'python-denied')
  const out = r.run(r.work, python, ['-I', blockedProbe(r), r.work, project, marker])
  assert.equal(out.status, 0, out.error?.message || out.stderr)
  assert.equal(readFileSync(marker, 'utf8'), 'python denied')
}

test('shell original-checkout and Python update_lock mutually exclude each other on a synthetic repo', () => {
  const r = repo()
  const [sha] = r.session('claude/a', { 'scripts/a.py': 'x\n' })
  const marker = join(r.root, 'python-denied')
  const out = r.co(['check-data', sha], {
    STUB_CHECK: '"$PYTHON" -I "$PYTHON_PROBE" "$PWD" "$PYTHON_PROJECT" "$PYTHON_MARKER"',
    PYTHON: python, PYTHON_PROBE: blockedProbe(r), PYTHON_PROJECT: project, PYTHON_MARKER: marker,
  })
  assert.equal(out.status, 0, out.error?.message || out.stderr)
  assert.equal(readFileSync(marker, 'utf8'), 'python denied')
  assert.match(r.calls(), new RegExp(`^npm run check:data head=${sha} branch= `, 'm'))
  r.atRest()

  const holdPy = pythonProbe(r, 'hold.py', `
import os, subprocess
from pipeline.run import update_lock
script, sha = sys.argv[3:]
with update_lock(Layout(root)):
    assert int((root / "data/.update.lock").read_text()) == os.getpid()
    res = subprocess.run(["bash", script, "check-data", sha], cwd=root, capture_output=True, text=True, timeout=10)
    assert res.returncode == 1, (res.returncode, res.stderr)
    assert f"data update (pid {os.getpid()}) still holds" in res.stderr, res.stderr
    assert int((root / "data/.update.lock").read_text()) == os.getpid()
    print("shell denied")
`)
  const callsBefore = r.calls()
  const develop = r.git(r.work, 'rev-parse', 'HEAD')
  const rev = r.run(r.work, python, ['-I', holdPy, r.work, project, r.script, sha], {
    STUB_CHECK: 'echo "unexpected checkout entry" >&2; exit 42',
  })
  assert.equal(rev.status, 0, rev.error?.message || rev.stderr)
  assert.equal(rev.stdout.trim(), 'shell denied')
  assert.equal(r.calls(), callsBefore, 'shell never ran the check stub')
  r.atRest(develop)
})
