// ops/upgrade.sh in a throwaway repository, with every command that would touch this Mac replaced by a stub on PATH.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('upgrade.sh', import.meta.url))
const MILLIS = Date.parse('2000-01-03T14:30:00.000Z')
/** What `pbl status --redacted` prints: StatusRedacted, which is flat, unlike the web API's status. */
const STATUS = { halted: false, haltCodes: [], chainOk: true, headSeq: 1, headHashPrefix: 'deadbeef', lastReconcileAt: MILLIS, reconcileOk: true, lastSnapshotAt: MILLIS, pendingAcks: 0, liveOrders: 0 }
const status = (over = {}) => JSON.stringify({ ...STATUS, ...over }, null, 2)

function fixture({ keeper = true, oldTag = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'pbl-upgrade-')))
  const [root, bin, lib, state] = ['repo', 'bin', 'lib', 'state'].map((d) => join(base, d))
  for (const d of [join(root, 'ops'), bin, lib, state]) mkdirSync(d, { recursive: true })
  const put = (path, text) => { writeFileSync(path, text); chmodSync(path, 0o755) }
  const stub = (name, body) => put(join(bin, name), `#!/bin/bash\necho "${name} $*" >> '${state}/calls'\n${body}\n`)
  copyFileSync(script, join(root, 'ops/upgrade.sh'))
  chmodSync(join(root, 'ops/upgrade.sh'), 0o755)
  // The real lock script, so that what it refuses and how it returns to develop are its own.
  for (const name of ['original-checkout.sh', 'paths.sh']) {
    copyFileSync(fileURLToPath(new URL(name, import.meta.url)), join(root, 'ops', name))
    chmodSync(join(root, 'ops', name), 0o755)
  }
  put(join(root, 'ops/install.sh'), `#!/bin/bash\necho "install $* at=$(git describe --tags --exact-match)" >> '${state}/calls'\nls "$(dirname "$0")" > '${state}/installer'\n[ ! -e '${state}/install-refuses' ] || exit 1\ntouch '${lib}/pbl-gateway'\n[ ! -e '${state}/install-fails' ]\n`)
  put(join(root, 'ops/verify-install.sh'), `#!/bin/bash\necho 'PASS  binaries: x'\nif [ -e '${state}/verify-fails' ]; then echo 'FAIL  service response: x' >&2; exit 1; fi\n`)
  writeFileSync(join(root, 'ops/settings.example.json'), '{}\n')
  writeFileSync(join(root, '.gitignore'), '.runtime/\ndata/\n')
  writeFileSync(join(lib, 'settings.example.json'), '{}\n')
  put(join(lib, 'pbl'), `#!/bin/bash\n[ -e '${state}/loaded' ] && cat '${state}/status'\n`)
  writeFileSync(join(lib, 'pbl-gateway'), 'old')
  writeFileSync(join(state, 'status'), status())
  writeFileSync(join(state, 'loaded'), '')
  stub('sudo', `case "$1" in -k|-v) exit 0 ;; -n) shift ;; -u) shift 3 ;; esac\nexec "$@"`)
  // The keeper as it looks from here: after a release, cron's next run loads the service.
  if (keeper) {
    put(join(lib, 'pbl-keeper.sh'), `#!/bin/bash\necho "keeper $*" >> '${state}/calls'
case "$1" in
  hold) [ ! -e '${state}/keeper-late' ] || ! grep -q 'keeper release' '${state}/calls' || touch '${state}/loaded'; [ ! -e '${state}/hold-fails' ] ;;
  release) [ ! -e '${state}/keeper-writes' ] || while read -r line; do echo "$(date '+%Y-%m-%dT%H:%M:%S%z') $line"; done < '${state}/keeper-writes' >> '${state}/keeper-log'; [ -e '${state}/keeper-dead' ] || [ -e '${state}/keeper-late' ] || [ -e '${state}/disabled' ] || [ -e '${state}/start-fails' ] || touch '${state}/loaded' ;;
  test-alerts) [ ! -e '${state}/test-slow' ] || { touch '${state}/testing'; sleep 2; }; cat '${state}/test-told' 2>/dev/null; exit "$(cat '${state}/test-code' 2>/dev/null || echo 0)" ;;
esac\n`)
    writeFileSync(join(state, 'crontab'), '* * * * * root /usr/local/lib/pbl/pbl-keeper.sh run pblsvc\n')
  }
  stub('launchctl', `case "$1" in
  print) [ ! -e '${state}/launchd-odd' ] || exit 1; [ ! -e '${state}/logged-out' ] || exit 112; [ -e '${state}/loaded' ] || exit 113; printf 'x = {\\n\\tstate = running\\n\\tpid = 5\\n}\\n' ;;
  print-disabled) printf 'disabled services = {\\n\\t"local.pbl.gateway" => %s\\n}\\n' "$([ -e '${state}/disabled' ] && echo disabled || echo enabled)" ;;
  bootout) rm '${state}/loaded'; [ ! -e '${state}/bootout-slow' ] || sleep 1; if [ -e '${state}/next-check' ]; then mkdir .git/m6-merge.lock; git checkout -q --detach rel-1; fi ;;
  asuser) case "$*" in *' /usr/bin/osascript '*|*' --notify '*) ;; *) shift 7; HOME='${state}/mac/home' exec "$@" ;; esac ;;
  bootstrap) case "$*" in */usr/local/lib/pbl/*) exit 5 ;; esac
    [ ! -e '${state}/bootstrap-slow' ] || { touch '${state}/loaded' '${state}/bootstrapped'; sleep 1; }; [ ! -e '${state}/start-fails' ] && touch '${state}/loaded' ;;
esac`)
  stub('id', 'echo 502')
  stub('plutil', `cat '${state}/port' 2>/dev/null || echo 8787`)
  stub('cargo', `[ ! -e '${state}/cargo-slow' ] || { touch '${state}/building'; sleep 2; }
[ ! -e '${state}/cargo-fails' ]`)
  stub('npm', `echo "1 critical severity vulnerability"; if [ -e '${state}/no-way-back' ]; then touch .git/index.lock; fi`)
  stub('tailscale', `[ ! -e '${state}/no-serve' ] || exit 1; echo 'https://device.tailnet.ts.net (tailnet only)'`)
  stub('pbcopy', `[ ! -e '${state}/no-clipboard' ] && cat > '${state}/clipboard'`)
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  if (!oldTag) writeFileSync(join(root, 'ops/pbl-keeper.sh'), '')
  git('init', '-q', '-b', 'develop')
  git('add', '.')
  git('commit', '-qm', 'release')
  git('tag', 'rel-1')
  // develop goes on: the script itself differs at the tag, and is replaced while it runs.
  writeFileSync(join(root, 'ops/upgrade.sh'), readFileSync(script, 'utf8').replace('set -uo pipefail', `${'# later\n'.repeat(200)}set -uo pipefail`))
  writeFileSync(join(root, 'ops/pbl-keeper.sh'), '# later\n')
  git('add', '.')
  git('commit', '-qm', 'later')
  const read = (name) => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8') : '')
  return {
    root, lib, bin, state, git, read, put,
    // A running data update: a live pid in its lock.
    holdUpdate: () => { mkdirSync(join(root, 'data')); writeFileSync(join(root, 'data/.update.lock'), `${process.pid}\n`) },
    freeUpdate: () => { assert.equal(readFileSync(join(root, 'data/.update.lock'), 'utf8'), `${process.pid}\n`); spawnSync('rm', [join(root, 'data/.update.lock')]) },
    has: (name) => existsSync(join(state, name)), calls: () => read('calls'),
    set: (name, text = '') => writeFileSync(join(state, name), text),
    drop: (name) => spawnSync('rm', [join(state, name)]),
    run: (args = ['rel-1'], input = 'yes\n', started = () => {}) => new Promise((done) => {
      const child = spawn('/bin/bash', ['ops/upgrade.sh', ...args], { cwd: root, detached: true, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PBL_UPGRADE_LIB: lib, PBL_UPGRADE_TRIES: '2', PBL_UPGRADE_KEEPER_TRIES: '2', PBL_UPGRADE_CRONTAB: join(state, 'crontab'), PBL_UPGRADE_KEEPER_LOG: join(state, 'keeper-log'), PBL_UPGRADE_TAILSCALE_APP: join(bin, 'none') } })
      let [stdout, stderr] = ['', '']
      child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d })
      child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d })
      child.on('close', (code) => done({ status: code, stdout, stderr }))
      started(child)
      child.stdin.on('error', () => {}).end(input)
    }),
  }
}

/** Every ending: back on develop, one verdict, and the same block on screen, on the clipboard and on disk. */
function ended(f, r, mark) {
  assert.equal(f.git('branch', '--show-current'), 'develop')
  assert.ok(!existsSync(join(f.root, 'data/.update.lock')), 'the daily update may run again')
  assert.equal([...r.stdout.matchAll(/^(✅|⚠️|❌)/gmu)].length, 1, r.stdout)
  assert.match(r.stdout.trimEnd().split('\n').at(-1), new RegExp(`^${mark}`, 'u'), 'the last line is the verdict')
  const block = f.read('clipboard')
  assert.match(block, /^===== 여기부터 복사 =====\n[^]*\n===== 여기까지 복사 =====\n$/)
  assert.ok(r.stdout.includes(block))
  assert.equal(readFileSync(join(f.root, '.runtime/upgrade/result.txt'), 'utf8'), block)
  assert.match(f.calls(), /^sudo -k$/m)
  const held = f.calls().split('\n').filter((c) => /^keeper (hold|release)$/.test(c))
  if (held.length) assert.equal(held.at(-1), 'keeper release', 'the service does not stay off')
  assert.doesNotMatch(r.stdout, /critical severity|deadbeef|ts\.net/)
  return block
}

// Signals the whole process group (as Ctrl-C and a closed window do) once marker appears, and clears the timer on early exit.
function stopWhen(f, marker, child, everyMs = 20) {
  const wait = setInterval(() => {
    if (!f.has(marker)) return
    clearInterval(wait)
    process.kill(-child.pid, 'SIGTERM')
  }, everyMs)
  child.once('close', () => clearInterval(wait))
}

describe('ops/upgrade.sh', { concurrency: 4 }, () => {
test('upgrade: shell syntax is valid and shellcheck is clean', async () => {
  const r = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('upgrade: builds, installs, restarts, checks and says it worked', async () => {
  const f = fixture()
  const r = await f.run()
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const block = ended(f, r, '✅')
  assert.match(block, /거래 정지: 아님\n장부: 정상 · 대사: 이상 없음\n마지막 점검: 2000-01-03 23:30:00 \(한국 시간\)/)
  const order = ['cargo build', 'npm run build', 'sudo -v', 'keeper hold', 'install --service-user pblsvc --port 8787 --yes at=rel-1', 'launchctl bootout', 'keeper release'].map((c) => f.calls().indexOf(c))
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), f.calls())
  assert.doesNotMatch(f.calls(), /launchctl bootstrap/, 'what this Terminal loads would go away with it')
  assert.doesNotMatch(r.stdout, /터미널에 묶/)
})

test('upgrade: a service that was already down is said to be no error, and is started', async () => {
  const f = fixture()
  f.drop('loaded')
  const r = await f.run()
  assert.equal(r.status, 0, r.stdout)
  assert.match(ended(f, r, '✅'), /설치 전에는 꺼져 있었음/)
  assert.match(r.stdout, /이미 꺼져 있어[^\n]*오류가 아닙니다/)
  assert.doesNotMatch(f.calls(), /bootout/)
})

test('upgrade: a service the keeper does not start is started here, and the block says what that means', async () => {
  const dead = fixture()
  dead.set('keeper-dead')
  const none = fixture({ keeper: false })
  for (const [f, why] of [[dead, /지킴이가 시간 안에 켜지 못함/], [none, /지킴이가 설치되어 있지 않음/]]) {
    const r = await f.run()
    assert.equal(r.status, 3, r.stdout)
    const block = ended(f, r, '⚠️')
    assert.match(block, /^서비스: 새 버전으로 실행 중입니다$/m)
    assert.match(block, /^터미널에 묶였음: .*Dock에서 터미널을 종료하지 마세요/m)
    assert.match(block, why)
    assert.equal([...f.calls().matchAll(/^launchctl bootstrap/gm)].length, 1)
  }
  const bootAt = dead.calls().indexOf('launchctl bootstrap')
  const holdAt = dead.calls().lastIndexOf('keeper hold', bootAt)
  assert.ok(holdAt >= 0 && bootAt > holdAt, dead.calls())
  assert.doesNotMatch(dead.calls().slice(holdAt, bootAt), /keeper release/, 'the keeper is held while this one starts it')
  // It came at the last moment: nothing to start and nothing to warn about.
  const late = fixture()
  late.set('keeper-late')
  const r = await late.run()
  assert.equal(r.status, 0, r.stdout)
  assert.doesNotMatch(ended(late, r, '✅'), /터미널에 묶/)
  assert.doesNotMatch(late.calls(), /launchctl bootstrap/)
})

test('upgrade: what the keeper could not do is in the block, with the command and its code', async () => {
  const LINES = 'state=down exit=- action=bootstrap\nstate=down exit=- action=bootstrap-failed code=5\nstate=failing exit=2 action=notify-mac-failed\n'
  const cases = [
    [LINES, '', 'launchctl bootstrap 실패(코드 5)'],
    ['state=down exit=- action=bootstrap-failed code=no-file\n', '', 'launchctl bootstrap 실패(코드 no-file)'],
    // The keeper of m6-install-12 writes no failure, and an old one says nothing about now.
    ['state=down exit=- action=bootstrap\n', '2000-01-01T00:00:00+0900 state=down exit=- action=kickstart-failed code=7\n', '실패한 명령이 적혀 있지 않음'],
    ['', '', '실패한 명령이 적혀 있지 않음'],
    // Only what has the expected shape gets out.
    ['state=down exit=- action=bootstrap-failed code=/Users/x\nstate=down exit=- action=other-failed code=5\n', '', '실패한 명령이 적혀 있지 않음'],
  ]
  await Promise.all(cases.map(async ([writes, before, line]) => {
    const f = fixture()
    f.set('keeper-dead')
    if (writes) f.set('keeper-writes', writes)
    if (before) f.set('keeper-log', before)
    const r = await f.run()
    assert.equal(r.status, 3, r.stdout)
    assert.match(ended(f, r, '⚠️'), /터미널에 묶였음/)
    assert.ok(f.read('clipboard').split('\n').includes(`지킴이 기록: ${line}`), f.read('clipboard'))
  }))
  // Also when starting it here fails too, and not when the keeper did its work.
  const f = fixture()
  f.set('start-fails')
  f.set('keeper-writes', LINES)
  assert.match(ended(f, await f.run(), '❌'), /^지킴이 기록: launchctl bootstrap 실패\(코드 5\)$/m)
  const good = fixture()
  good.set('keeper-writes', LINES)
  assert.doesNotMatch(ended(good, await good.run(), '✅'), /지킴이 기록/)
})

test('upgrade: a tag from before the keeper is installed with the script of develop', async () => {
  const f = fixture({ oldTag: true })
  const r = await f.run()
  assert.equal(r.status, 0, r.stdout)
  assert.match(f.calls(), new RegExp(`^install --source ${f.root} --service-user pblsvc --port 8787 --yes at=rel-1$`, 'm'))
  assert.match(f.read('installer'), /pbl-keeper\.sh\n/, 'with the keeper beside it')
  assert.doesNotMatch(ended(f, r, '✅'), /터미널에 묶/)
  const later = fixture()
  assert.equal((await later.run()).status, 0)
  assert.doesNotMatch(later.calls(), /--source/)
})

test('upgrade: cut off right after it started the service itself, it says whose the service is', async () => {
  const f = fixture({ keeper: false })
  f.set('bootstrap-slow')
  const r = await f.run(['rel-1'], 'yes\n', (child) => stopWhen(f, 'bootstrapped', child))
  assert.equal(r.status, 1, r.stdout)
  assert.match(ended(f, r, '❌'), /서비스: 시작하는 중이었습니다[^\n]*\n터미널에 묶였음/)
})

test('upgrade: a service the owner stopped on purpose is upgraded and stays off', async () => {
  for (const loaded of [false, true]) {
    const f = fixture()
    f.set('disabled')
    if (!loaded) f.drop('loaded')
    const r = await f.run()
    assert.equal(r.status, 3, r.stdout)
    assert.match(ended(f, r, '⚠️'), /설치된 앱: rel-1\n서비스: 꺼져 있습니다/)
    assert.doesNotMatch(f.calls(), /launchctl (bootstrap|enable|kickstart)/)
    assert.equal(f.has('loaded'), false)
  }
})

test('upgrade: a keeper that cannot be held stops it before anything changes', async () => {
  const f = fixture()
  f.set('hold-fails')
  const r = await f.run()
  assert.equal(r.status, 1, r.stdout)
  assert.match(ended(f, r, '❌'), /멈춘 단계: 3\/6 설치\n설치된 앱: 그대로/)
  assert.doesNotMatch(f.calls(), /^install|bootout/m)
})

test('upgrade: with the real keeper at work all the time, the service is stopped once and started once, on the new files', async () => {
  for (const [dies, arrives] of [[false, false], [true, false], [false, true]]) {
    const f = fixture()
    const top = join(f.state, 'mac')
    for (const d of ['bin', 'usr/local/lib/pbl', 'var/db/pbl-keeper', 'home/Library/LaunchAgents']) mkdirSync(join(top, d), { recursive: true })
    writeFileSync(join(top, 'home/Library/LaunchAgents/local.pbl.gateway.plist'), '')
    f.put(join(top, 'bin/pkill'), '#!/bin/sh\nexit 1\n')
    for (const name of ['launchctl', 'id']) copyFileSync(join(f.bin, name), join(top, 'bin', name))
    f.put(join(top, 'bin/stat'), '#!/bin/sh\necho 501\n')
    if (process.platform !== 'darwin') f.put(join(top, 'bin/lockf'), '#!/bin/sh\nexec flock -w "$3" "$4"\n')
    const real = fileURLToPath(new URL('pbl-keeper.sh', import.meta.url))
    f.put(join(f.lib, 'pbl-keeper.sh'), `#!/bin/bash\necho "keeper $*" >> '${f.state}/calls'\nexec '${real}' --test-root '${top}' "$@"\n`)
    // The old service may die while the files change. The keeper may only arrive with this tag.
    copyFileSync(join(f.state, 'crontab'), join(f.state, 'crontab.kept'))
    if (arrives) f.drop('crontab')
    f.set('bootout-slow') // time enough for a keeper that is not held
    const install = join(f.root, 'ops/install.sh')
    f.put(install, `${readFileSync(install, 'utf8').replace('\n', `\n${dies ? `rm '${f.state}/loaded'` : ':'}\nsleep 1\n`)}\ncp '${f.state}/crontab.kept' '${f.state}/crontab'\n`)
    f.git('commit', '-qam', 'slow install')
    f.git('tag', '-f', 'rel-1')
    const cron = spawn('/bin/bash', ['-c', `while :; do [ ! -e '${f.state}/crontab' ] || '${real}' --test-root '${top}' run pblsvc; sleep 0.1; done`])
    let r
    try { r = await f.run(['rel-1', '--test-alerts']) } finally { cron.kill('SIGKILL') }
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const block = ended(f, r, '✅')
    assert.doesNotMatch(block, /터미널에 묶/)
    assert.match(block, /^시험 알림: Mac 보냄 · 폰 보냄$/m)
    const alerts = f.calls().split('\n').filter((c) => /^launchctl asuser .*(osascript|--notify)/.test(c))
    assert.deepEqual(alerts.map((c) => c.split(' ')[2]), ['501', '502'], 'one each, and none about the service')
    // Whatever the timing was: the keeper is held when the service is stopped.
    if (!dies) assert.equal(f.calls().split('launchctl bootout')[0].match(/^keeper (hold|release)$/gm)?.at(-1), 'keeper hold')
    if (arrives) assert.equal(f.calls().split('\ninstall ')[0].includes('keeper hold'), false)
    const did = f.calls().split('\n').map((c) => c.match(/^(install|launchctl (?:bootout|bootstrap|kickstart))/)?.[1]).filter(Boolean)
    assert.deepEqual(did, dies ? ['install', 'launchctl bootstrap'] : ['install', 'launchctl bootout', 'launchctl bootstrap'])
  }
})

test('upgrade: test alerts are asked of the keeper when everything is installed, and only with the option', async () => {
  const cases = [
    ['mac=sent phone=sent\n', 0, 0, '✅', 'Mac 보냄 · 폰 보냄'],
    ['mac=sent phone=failed\n', 0, 3, '⚠️', 'Mac 보냄 · 폰 보내지 못함'],
    ['mac=nobody phone=sent\n', 0, 3, '⚠️', 'Mac 보내지 못함(화면에 로그인한 사용자가 없음) · 폰 보냄'],
    ['', 1, 3, '⚠️', '보내지 못함(지킴이가 시간 안에 답하지 않음)'],
    // A keeper from before the test: the installation is as good as without the option.
    ['', 2, 0, '✅', '보내지 않음(설치한 지킴이가 시험 알림을 모르는 옛 버전)'],
  ]
  await Promise.all(cases.map(async ([told, answer, code, mark, line]) => {
    const f = fixture()
    f.set('test-told', told)
    f.set('test-code', String(answer))
    const r = await f.run(['rel-1', '--test-alerts'])
    assert.equal(r.status, code, r.stdout)
    assert.match(r.stdout.trimEnd().split('\n').at(-1), /설치(에|는) 성공했습니다/)
    assert.ok(ended(f, r, mark).split('\n').includes(`시험 알림: ${line}`), r.stdout)
    assert.equal([...f.calls().matchAll(/^keeper test-alerts$/gm)].length, 1)
    assert.equal(/시험 알림이 화면에 떴는지/.test(r.stdout), told.includes('mac=sent phone=sent'), 'asked only about what was sent')
    assert.match(f.calls(), /keeper release\n[^]*keeper test-alerts/)
  }))
  const plain = fixture()
  assert.doesNotMatch(ended(plain, await plain.run(), '✅'), /시험 알림/)
  assert.doesNotMatch(plain.calls(), /test-alerts/)
})

test('upgrade: test alerts when the service is stopped, when this script started it, and when the wait is cut off', async () => {
  const sent = (f) => { f.set('test-told', 'mac=sent phone=sent\n'); return f }
  const stopped = sent(fixture())
  stopped.set('disabled')
  const off = await stopped.run(['rel-1', '--test-alerts'])
  assert.equal(off.status, 3)
  assert.match(ended(stopped, off, '⚠️'), /서비스: 꺼져 있습니다[^]*시험 알림: Mac 보냄 · 폰 보냄/)
  assert.equal(stopped.has('loaded'), false)
  // The keeper is held then, and has to run to send anything.
  const bound = sent(fixture())
  bound.set('keeper-dead')
  const r = await bound.run(['rel-1', '--test-alerts'])
  assert.match(ended(bound, r, '⚠️'), /터미널에 묶였음[^]*시험 알림: Mac 보냄 · 폰 보냄/)
  assert.match(bound.calls(), /launchctl bootstrap[^]*\nkeeper release\n(sudo [^\n]*\n)*keeper test-alerts\n/)
  const none = fixture({ keeper: false })
  assert.match(ended(none, await none.run(['rel-1', '--test-alerts']), '⚠️'), /시험 알림: 보내지 못함\(지킴이가 설치되어 있지 않음\)/)
  const cut = sent(fixture())
  cut.set('test-slow')
  const half = await cut.run(['rel-1', '--test-alerts'], 'yes\n', (child) => stopWhen(cut, 'testing', child))
  assert.equal(half.status, 3, half.stdout)
  assert.match(ended(cut, half, '⚠️'), /설치는 성공했습니다[^\n]*끊겼습니다\.\n[^]*설치된 앱: rel-1\n서비스: 새 버전으로 실행 중[^]*시험 알림: 결과를 보지 못함/)
})

test('upgrade: a halt is told apart from a failed installation and is not resumed', async () => {
  await Promise.all([{ halted: true, haltCodes: ['OWNER_HALT'] }, { reconcileOk: false }, { chainOk: false }, { chainOk: undefined }].map(async (over) => {
    const f = fixture()
    f.set('status', status(over))
    const r = await f.run()
    assert.equal(r.status, 3, r.stdout)
    assert.match(ended(f, r, '⚠️'), /설치는 성공했습니다/)
    assert.doesNotMatch(f.calls(), /resume/)
  }))
})

test('upgrade: nothing changes without "yes", during other work, for an unknown tag or for changed settings', async () => {
  const cases = [
    [() => {}, ['rel-1'], 'no\n', /취소/],
    [() => {}, ['rel-1'], '', /취소/],
    [(f) => mkdirSync(join(f.root, '.git/m6-merge.lock')), ['rel-1'], 'yes\n', /다른 작업/],
    [(f) => f.holdUpdate(), ['rel-1'], 'yes\n', /데이터 업데이트/, true],
    [() => {}, ['rel-9'], 'yes\n', /찾을 수 없습니다/],
    [(f) => writeFileSync(join(f.lib, 'settings.example.json'), '{"old":1}\n'), ['rel-1'], 'yes\n', /settings\.json/],
    [(f) => writeFileSync(join(f.root, 'stray'), ''), ['rel-1'], 'yes\n', /커밋하지 않은/],
  ]
  await Promise.all(cases.map(async ([arrange, args, input, why, updating]) => {
    const f = fixture()
    arrange(f)
    const r = await f.run(args, input)
    assert.equal(r.status, 1, r.stdout)
    if (updating) f.freeUpdate()
    assert.match(ended(f, r, '❌'), why)
    assert.match(f.read('clipboard'), /설치된 앱: 그대로입니다/)
    assert.doesNotMatch(f.calls(), /cargo|install|bootout|bootstrap|sudo -v/)
  }))
})

test('upgrade: changed settings pass once they are said to be checked', async () => {
  const f = fixture()
  writeFileSync(join(f.lib, 'settings.example.json'), '{"old":1}\n')
  assert.equal((await f.run(['rel-1', '--settings-checked'])).status, 0)
})

test('upgrade: a failure names its step and what state it left', async () => {
  const cases = [
    ['cargo-fails', /멈춘 단계: 2\/6 빌드\n설치된 앱: 그대로[^\n]*\n서비스: 건드리지 않았습니다/],
    ['install-refuses', /멈춘 단계: 3\/6 설치\n설치된 앱: 그대로[^\n]*\n서비스: 건드리지 않았습니다/],
    ['launchd-odd', /멈춘 단계: 4\/6 서비스 재시작\n설치된 앱: rel-1\n서비스: 옛 버전으로 떠 있을 수/],
    ['logged-out', /pblsvc 가 로그인되어 있지 않습니다\n[^]*멈춘 단계: 4\/6[^]*서비스: 멈춰 있습니다/],
    ['no-serve', /멈춘 단계: 5\/6 확인\n설치된 앱: rel-1\n서비스: 새 버전으로 실행 중/],
    ['install-fails', /멈춘 단계: 3\/6 설치\n설치된 앱: 일부만[^\n]*\n서비스: 건드리지 않았습니다/],
    ['start-fails', /멈춘 단계: 4\/6 서비스 재시작\n설치된 앱: rel-1\n서비스: 멈춰 있습니다\(직접 켜는 것도 실패함\)\n지킴이 기록: [^\n]*\n시각/],
    ['verify-fails', /멈춘 단계: 5\/6 확인\n설치된 앱: rel-1\n서비스: 새 버전으로 실행 중[^]*FAIL {2}service response/],
  ]
  await Promise.all(cases.map(async ([flag, block]) => {
    const f = fixture()
    f.set(flag)
    const r = await f.run()
    assert.equal(r.status, 1, r.stdout)
    assert.match(ended(f, r, '❌'), block)
  }))
})

test('upgrade: the status it reads has the fields the gateway prints', () => {
  const source = readFileSync(fileURLToPath(new URL('../crates/pbl-account/src/admin.rs', import.meta.url)), 'utf8')
  const body = source.match(/pub struct StatusRedacted \{([^}]*)\}/)[1]
  const fields = [...body.matchAll(/pub (\w+):/g)].map(([, name]) => name.replace(/_(\w)/g, (_, c) => c.toUpperCase()))
  assert.deepEqual(Object.keys(STATUS), fields)
})

test('upgrade: the port in use is kept, and a first installation is refused', async () => {
  const kept = fixture()
  kept.set('port', '9797\n')
  assert.equal((await kept.run()).status, 0)
  assert.match(kept.calls(), /^install --service-user pblsvc --port 9797 /m)
  const first = fixture()
  first.set('port', '')
  const r = await first.run()
  assert.equal(r.status, 1)
  assert.match(ended(first, r, '❌'), /찾지 못했습니다/)
  assert.doesNotMatch(first.calls(), /^install/m)
})

test('upgrade: wrong usage says it did not start', async () => {
  for (const args of [[], ['--nope'], ['a', 'b']]) {
    const f = fixture()
    const r = await f.run(args)
    assert.equal(r.status, 2)
    assert.match(r.stderr, /^❌ 시작하지 않았습니다/u)
    assert.equal(f.calls(), '')
  }
})

test('upgrade: another session on the checkout is no broken checkout', async () => {
  // Its check starts as soon as the build gives the lock back.
  const after = fixture()
  after.set('next-check')
  const r = await after.run()
  assert.equal(r.status, 0, r.stdout)
  assert.equal(after.git('branch', '--show-current'), '')
  assert.doesNotMatch(after.read('clipboard'), /develop이 아닙니다/)
  // It was there first.
  const before = fixture()
  mkdirSync(join(before.root, '.git/m6-merge.lock'))
  before.git('checkout', '-q', '--detach', 'rel-1')
  const busy = await before.run()
  assert.equal(busy.status, 1)
  assert.match(before.read('clipboard'), /다른 작업/)
  assert.doesNotMatch(before.read('clipboard'), /develop이 아닙니다/)
})

test('upgrade: a checkout that did not come back to develop is said, and the service is left alone', async () => {
  const f = fixture()
  f.set('no-way-back')
  const r = await f.run()
  assert.equal(r.status, 1, r.stdout)
  assert.match(f.read('clipboard'), /되돌리지 못했습니다\n[^]*설치된 앱: rel-1\n서비스: 건드리지 않았습니다\(꺼져 있었으면 지킴이가 켭니다\)\n[^]*develop이 아닙니다/)
  assert.doesNotMatch(f.calls(), /bootout|bootstrap/)
})

test('upgrade: says so when the clipboard did not take the block', async () => {
  const f = fixture()
  f.set('no-clipboard')
  const r = await f.run()
  assert.equal(r.status, 0)
  assert.match(r.stdout, /자동 복사가 되지 않았습니다/)
  assert.doesNotMatch(r.stdout, /이미 클립보드에/)
})

test('upgrade: cut off in the middle, it still goes back and says what state it left', async () => {
  const f = fixture()
  f.set('cargo-slow')
  const r = await f.run(['rel-1'], 'yes\n', (child) => stopWhen(f, 'building', child, 50))
  assert.equal(r.status, 1, r.stdout)
  assert.match(ended(f, r, '❌'), /중간에 끊겼습니다\n[^]*설치된 앱: 그대로/)
  assert.doesNotMatch(f.calls(), /npm|install|bootout/)
})

test('upgrade: if re-holding the keeper fails after the wait times out, it refuses to start the service itself', async () => {
  const f = fixture()
  f.set('keeper-dead')
  // Fail hold only after the keeper has been released once.
  const keeper = join(f.lib, 'pbl-keeper.sh')
  f.put(keeper, readFileSync(keeper, 'utf8').replace('hold) ', `hold) if grep -q 'keeper release' '${f.state}/calls'; then exit 1; fi; `))
  const r = await f.run()
  assert.equal(r.status, 1, r.stdout)
  assert.match(ended(f, r, '❌'), /지킴이를 다시 멈추지 못해 직접 시작하지 않았습니다\n[^]*서비스: 멈춰 있습니다\(지킴이가 시간 안에 켜지 못했고/)
  assert.doesNotMatch(f.calls(), /launchctl bootstrap/)
})

test('upgrade: a rejected second run preserves the earlier upgrade log', async () => {
  const f = fixture()
  mkdirSync(join(f.root, '.runtime/upgrade'), { recursive: true })
  const logFile = join(f.root, '.runtime/upgrade/log.txt')
  writeFileSync(logFile, 'previous upgrade log\n')
  f.holdUpdate()
  try {
    const r = await f.run()
    assert.equal(r.status, 1, r.stdout)
    assert.equal(readFileSync(logFile, 'utf8'), 'previous upgrade log\n')
  } finally {
    f.freeUpdate()
  }
})
})
