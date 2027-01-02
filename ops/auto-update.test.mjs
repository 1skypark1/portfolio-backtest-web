// Tests for ops/auto-update-run.sh, ops/install-auto-update.sh and ops/uninstall-auto-update.sh. Nothing here touches the real
// launchctl, ~/Library or a real checkout: the installer runs against a temp home (--test-root), a fake repo folder and a stub
// launchctl that records its arguments (PBL_LAUNCHCTL).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './test-temp.mjs'

const opsDir = fileURLToPath(new URL('.', import.meta.url))
const runner = join(opsDir, 'auto-update-run.sh')
const install = join(opsDir, 'install-auto-update.sh')
const uninstall = join(opsDir, 'uninstall-auto-update.sh')
const sh = (script, args, opts = {}) => spawnSync('bash', [script, ...args], { encoding: 'utf8', ...opts })

// The runner writes its result under the working folder, so it never runs in this checkout: in the original one that would tell
// the owner's market tab of a failure that was a test.
const run = (args, cwd) => sh(runner, args, { cwd })

function tmp() {
  return tempDir('pbl-autoupd-')
}
function stub(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

test('shell syntax is valid and shellcheck is clean', () => {
  for (const f of [runner, install, uninstall]) {
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  // Required, not skipped: a missing shellcheck let Linux-only failures reach main (friction log F15).
  const sc = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' })
  assert.equal(sc.status, 0, 'shellcheck is not installed (macOS: brew install shellcheck)')
  const r = spawnSync('shellcheck', [runner, install, uninstall], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

// ---- runner ---------------------------------------------------------------------------------------------------------

test('runner: logs a timestamped start and finish line and passes the command output through on success', () => {
  const dir = tmp()
  const cmd = join(dir, 'ok.sh')
  stub(cmd, 'echo "hello from update"; exit 0')
  const r = run([cmd, '--incremental'], dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4} auto-update START /m)
  assert.match(r.stdout, /--incremental/)
  assert.match(r.stdout, /hello from update/)
  assert.match(r.stdout, /\d{4} auto-update OK exit=0$/m)
})

test('runner: a failing update is logged as FAILED and its exit code is returned (a held update lock exits 1 the same way)', () => {
  const dir = tmp()
  const cmd = join(dir, 'locked.sh')
  stub(cmd, 'echo "업데이트 시작하지 않음, 기존 데이터 그대로 둠. 원인: 다른 업데이트가 실행 중" >&2; exit 1')
  const r = run([cmd], dir)
  assert.equal(r.status, 1)
  const out = r.stdout + r.stderr
  assert.match(out, /다른 업데이트가 실행 중/)
  assert.match(out, /auto-update FAILED exit=1/)
  assert.doesNotMatch(out, /auto-update OK/)
})

test('runner: a missing program is logged as FAILED with a reason instead of a bare "not found"', () => {
  const dir = tmp()
  const r = run([join(dir, 'no-such-python'), 'update.py'], dir)
  assert.notEqual(r.status, 0)
  const out = r.stdout + r.stderr
  assert.match(out, /auto-update FAILED .*not executable/)
})

test('runner: with no command it refuses with a usage line', () => {
  const r = run([], tmp())
  assert.equal(r.status, 2)
  assert.match(r.stdout + r.stderr, /usage/i)
})

test('runner: leaves the result and the time, and no reason, where the market tab reads them (#175)', () => {
  const dir = tmp()
  mkdirSync(join(dir, 'public/data'), { recursive: true })
  const file = join(dir, 'public/data/update-status.json')
  const cmd = join(dir, 'update.sh')
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  stub(cmd, 'echo "원인: /Users/someone/secret" >&2; exit 3')
  assert.equal(run([cmd], dir).status, 3)
  assert.deepEqual(Object.keys(read()), ['ok', 'finishedAt'])
  assert.equal(read().ok, false)
  assert.match(read().finishedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  stub(cmd, 'exit 0')
  assert.equal(run([cmd], dir).status, 0)
  assert.equal(read().ok, true)
  assert.equal(run([join(dir, 'no-such-python')], dir).status, 127)
  assert.equal(read().ok, false)
  assert.equal(existsSync(`${file}.partial`), false)
})

test('runner: without the data folder, or where the result cannot be written, the update ends as it did', () => {
  const dir = tmp()
  const cmd = join(dir, 'update.sh')
  stub(cmd, 'exit 0')
  assert.equal(run([cmd], dir).status, 0)
  assert.equal(existsSync(join(dir, 'public')), false)
  // A folder in the place of the partial file refuses the write for any user.
  mkdirSync(join(dir, 'public/data/update-status.json.partial'), { recursive: true })
  const r = run([cmd], dir)
  assert.equal(r.status, 0)
  assert.match(r.stdout, /could not write/)
})

// ---- installer ------------------------------------------------------------------------------------------------------

// A fake "original checkout": a real .git folder (a worktree has a .git file instead), a .venv python and the update script.
function fakeRepo() {
  const repo = join(tmp(), 'repo')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(repo, '.venv/bin'), { recursive: true })
  mkdirSync(join(repo, 'scripts'), { recursive: true })
  mkdirSync(join(repo, 'data/normalized'), { recursive: true })
  mkdirSync(join(repo, 'ops'), { recursive: true })
  stub(join(repo, 'ops/auto-update-run.sh'), 'exit 0')
  stub(join(repo, '.venv/bin/python'), 'exit 0')
  writeFileSync(join(repo, 'scripts/update_data.py'), '# stub\n')
  return repo
}
function setup() {
  const repo = fakeRepo()
  const root = tmp()
  const calls = join(root, 'launchctl.calls')
  const launchctl = join(root, 'launchctl')
  stub(launchctl, `echo "$@" >> "${calls}"`)
  const env = { ...process.env, PBL_LAUNCHCTL: launchctl, TZ: 'Asia/Seoul' }
  const plist = join(root, 'home/Library/LaunchAgents/local.pbl.update.plist')
  const log = join(root, 'home/Library/Logs/pbl/update.log')
  return { repo, root, calls, env, plist, log, args: ['--repo', repo, '--test-root', root] }
}

test('install: the default is a dry run that shows what it would write and changes nothing', () => {
  const s = setup()
  const r = sh(install, s.args, { env: s.env })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /dry run/i)
  assert.ok(r.stdout.includes(s.plist), 'names the plist it would write')
  assert.ok(r.stdout.includes(s.log), 'names the log it would write')
  assert.match(r.stdout, /every day 08:00/i)
  assert.ok(r.stdout.includes(`${s.repo}/.venv/bin/python`))
  assert.ok(r.stdout.includes('--apply'), 'tells how to apply')
  assert.equal(existsSync(s.plist), false)
  assert.equal(existsSync(s.calls), false, 'launchctl is not called')
})

test('install --apply writes the plist and registers it with launchctl', () => {
  const s = setup()
  const r = sh(install, [...s.args, '--apply'], { env: s.env })
  assert.equal(r.status, 0, r.stderr)
  const text = readFileSync(s.plist, 'utf8')
  assert.doesNotMatch(text, /__[A-Z]+__/, 'no leftover placeholder')
  assert.match(text, /<key>Label<\/key>\s*<string>local\.pbl\.update<\/string>/)
  // the program is the repo's own venv python running update_data.py --incremental, through the logging runner
  const args = [...text.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1])
  const i = args.indexOf(`${s.repo}/ops/auto-update-run.sh`)
  assert.ok(i >= 0, 'runs the runner from the checkout')
  assert.deepEqual(args.slice(i + 1, i + 4), [`${s.repo}/.venv/bin/python`, `${s.repo}/scripts/update_data.py`, '--incremental'])
  assert.match(text, /<key>WorkingDirectory<\/key>\s*<string>[^<]*repo<\/string>/)
  // every day 08:00: one interval with no Weekday key (Saturday picks up Friday's US close, the weekend runs BTC)
  assert.doesNotMatch(text, /<key>Weekday<\/key>/)
  assert.equal((text.match(/<key>Hour<\/key>\s*<integer>8<\/integer>/g) ?? []).length, 1)
  assert.equal((text.match(/<key>Minute<\/key>\s*<integer>0<\/integer>/g) ?? []).length, 1)
  assert.match(text, /<key>StandardOutPath<\/key>\s*<string>[^<]*\/update\.log<\/string>/)
  assert.match(text, /<key>StandardErrorPath<\/key>\s*<string>[^<]*\/update\.log<\/string>/)
  assert.doesNotMatch(text, /<key>RunAtLoad<\/key>\s*<true\/>/, 'installing must not trigger an update')
  assert.doesNotMatch(text, /<key>KeepAlive<\/key>/, 'a failed update must not be retried in a loop')
  assert.ok(existsSync(join(s.root, 'home/Library/Logs/pbl')), 'the log folder exists (launchd does not create it)')
  const calls = readFileSync(s.calls, 'utf8')
  assert.match(calls, /bootstrap gui\/\d+ .*local\.pbl\.update\.plist/)
})

test('install --apply renders a plist that plutil accepts (when plutil is available)', () => {
  const s = setup()
  sh(install, [...s.args, '--apply'], { env: s.env })
  const probe = spawnSync('plutil', ['-help'], { encoding: 'utf8' })
  if (probe.error) return
  const r = spawnSync('plutil', ['-lint', s.plist], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})

test('install --apply twice converges: it boots the old job out before bootstrapping again', () => {
  const s = setup()
  sh(install, [...s.args, '--apply'], { env: s.env })
  const first = readFileSync(s.plist, 'utf8')
  const r = sh(install, [...s.args, '--apply'], { env: s.env })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(readFileSync(s.plist, 'utf8'), first)
  const lines = readFileSync(s.calls, 'utf8').trim().split('\n')
  assert.match(lines.at(-2), /^bootout gui\/\d+\/local\.pbl\.update$/)
  assert.match(lines.at(-1), /^bootstrap gui\/\d+ /)
})

test('install: refuses a git worktree, a missing .venv, update script or runner, before changing anything', () => {
  for (const [what, mutate, pattern] of [
    ['worktree', (repo) => { rmSync(join(repo, '.git'), { recursive: true }); writeFileSync(join(repo, '.git'), 'gitdir: /elsewhere\n') }, /worktree/i],
    ['venv', (repo) => rmSync(join(repo, '.venv'), { recursive: true }), /\.venv/],
    ['script', (repo) => rmSync(join(repo, 'scripts/update_data.py')), /update_data\.py/],
    ['runner', (repo) => rmSync(join(repo, 'ops/auto-update-run.sh')), /auto-update-run\.sh/],
    ['runner not executable', (repo) => chmodSync(join(repo, 'ops/auto-update-run.sh'), 0o644), /not executable/],
  ]) {
    const s = setup()
    mutate(s.repo)
    const r = sh(install, [...s.args, '--apply'], { env: s.env })
    assert.equal(r.status, 1, what)
    assert.match(r.stderr, pattern, what)
    assert.equal(existsSync(s.plist), false, what)
    assert.equal(existsSync(s.calls), false, what)
  }
})

test('install: warns when the system time zone is not KST, because the schedule follows the system clock', () => {
  const s = setup()
  const r = sh(install, s.args, { env: { ...s.env, TZ: 'America/New_York' } })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /WARNING.*not KST/i)
  const kst = sh(install, s.args, { env: s.env })
  assert.doesNotMatch(kst.stdout, /WARNING/)
})

test('install: warns when the checkout has no data baseline (the update would fail every morning)', () => {
  const s = setup()
  rmSync(join(s.repo, 'data/normalized'), { recursive: true })
  const r = sh(install, s.args, { env: s.env })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /WARNING.*no data baseline/)
})

test('install: rejects an unknown argument and a repo path with a character that would break the plist', () => {
  const s = setup()
  const bad = sh(install, [...s.args, '--bogus'], { env: s.env })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /unknown argument/)
  const repo = join(tmp(), 'a&b<c')
  mkdirSync(join(repo, '.git'), { recursive: true })
  const r = sh(install, ['--repo', repo, '--test-root', s.root], { env: s.env })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /unsupported character/)
})

// ---- uninstaller ----------------------------------------------------------------------------------------------------

test('install --apply retries bootstrap when it fails right after bootout, and fails clearly if it never works', () => {
  const s = setup()
  const flaky = join(s.root, 'flaky')
  const state = join(s.root, 'flaky.count')
  stub(flaky, `case "$1" in bootstrap) n=$(cat "${state}" 2>/dev/null || echo 0); echo $((n+1)) > "${state}"; [ "$n" -ge 2 ] || exit 5 ;; esac`)
  const ok = sh(install, [...s.args, '--apply'], { env: { ...s.env, PBL_LAUNCHCTL: flaky } })
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(readFileSync(state, 'utf8').trim(), '3')
  const never = join(s.root, 'never')
  stub(never, 'case "$1" in bootstrap) exit 5 ;; esac')
  const bad = sh(install, [...s.args, '--apply'], { env: { ...s.env, PBL_LAUNCHCTL: never } })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /bootstrap failed/)
})

test('uninstall: the default is a dry run; --apply boots the job out and removes only the plist, keeping the log', () => {
  const s = setup()
  sh(install, [...s.args, '--apply'], { env: s.env })
  writeFileSync(s.log, 'old run\n')
  const dry = sh(uninstall, ['--test-root', s.root], { env: s.env })
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /dry run/i)
  assert.ok(existsSync(s.plist), 'dry run keeps the plist')
  const applied = sh(uninstall, ['--test-root', s.root, '--apply'], { env: s.env })
  assert.equal(applied.status, 0, applied.stderr)
  assert.equal(existsSync(s.plist), false)
  assert.equal(readFileSync(s.log, 'utf8'), 'old run\n', 'the log is kept')
  assert.match(readFileSync(s.calls, 'utf8').trim().split('\n').at(-1), /^bootout gui\/\d+\/local\.pbl\.update$/)
})

test('uninstall --apply when nothing is installed is a no-op that still succeeds', () => {
  const s = setup()
  const r = sh(uninstall, ['--test-root', s.root, '--apply'], { env: s.env })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /not installed/i)
})

test('uninstall --apply accepts not-loaded bootout codes (3, 113) and fails loudly on other errors without deleting the plist', () => {
  for (const code of [3, 113]) {
    const s = setup()
    sh(install, [...s.args, '--apply'], { env: s.env })
    const notLoaded = join(s.root, `not-loaded-${code}`)
    stub(notLoaded, `echo "Could not find service" >&2; exit ${code}`)
    const r = sh(uninstall, ['--test-root', s.root, '--apply'], { env: { ...s.env, PBL_LAUNCHCTL: notLoaded } })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(existsSync(s.plist), false)
  }
  const s = setup()
  sh(install, [...s.args, '--apply'], { env: s.env })
  const broken = join(s.root, 'broken-launchctl')
  stub(broken, 'echo "Input/output error" >&2; exit 5')
  const r = sh(uninstall, ['--test-root', s.root, '--apply'], { env: { ...s.env, PBL_LAUNCHCTL: broken } })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /bootout failed \(exit 5\)/)
  assert.equal(existsSync(s.plist), true, 'plist must be kept when bootout fails')
})
