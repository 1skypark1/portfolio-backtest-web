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

function fixture() {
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
  put(join(root, 'ops/install.sh'), `#!/bin/bash\necho "install $* at=$(git describe --tags --exact-match)" >> '${state}/calls'\n[ ! -e '${state}/install-refuses' ] || exit 1\ntouch '${lib}/pbl-gateway'\n[ ! -e '${state}/install-fails' ]\n`)
  put(join(root, 'ops/verify-install.sh'), `#!/bin/bash\necho 'PASS  binaries: x'\nif [ -e '${state}/verify-fails' ]; then echo 'FAIL  service response: x' >&2; exit 1; fi\n`)
  writeFileSync(join(root, 'ops/settings.example.json'), '{}\n')
  writeFileSync(join(root, '.gitignore'), '.runtime/\ndata/\n')
  writeFileSync(join(lib, 'settings.example.json'), '{}\n')
  put(join(lib, 'pbl'), `#!/bin/bash\n[ -e '${state}/loaded' ] && cat '${state}/status'\n`)
  writeFileSync(join(lib, 'pbl-gateway'), 'old')
  writeFileSync(join(state, 'status'), status())
  writeFileSync(join(state, 'loaded'), '')
  stub('sudo', `case "$1" in -k|-v) exit 0 ;; -u) shift 3 ;; esac\nexec "$@"`)
  stub('launchctl', `case "$1" in
  print) [ ! -e '${state}/launchd-odd' ] || exit 1; [ ! -e '${state}/logged-out' ] || exit 112; [ -e '${state}/loaded' ] || exit 113 ;;
  bootout) rm '${state}/loaded' ;;
  bootstrap) if [ -e '${state}/next-check' ]; then mkdir .git/m6-merge.lock; git checkout -q --detach rel-1; fi; [ ! -e '${state}/start-fails' ] && touch '${state}/loaded' ;;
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
  git('init', '-q', '-b', 'develop')
  git('add', '.')
  git('commit', '-qm', 'release')
  git('tag', 'rel-1')
  // develop goes on: the script itself differs at the tag, and is replaced while it runs.
  writeFileSync(join(root, 'ops/upgrade.sh'), readFileSync(script, 'utf8').replace('set -uo pipefail', `${'# later\n'.repeat(200)}set -uo pipefail`))
  git('commit', '-qam', 'later')
  const read = (name) => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8') : '')
  return {
    root, lib, git, read,
    // A running data update: a live pid in its lock.
    holdUpdate: () => { mkdirSync(join(root, 'data')); writeFileSync(join(root, 'data/.update.lock'), `${process.pid}\n`) },
    freeUpdate: () => { assert.equal(readFileSync(join(root, 'data/.update.lock'), 'utf8'), `${process.pid}\n`); spawnSync('rm', [join(root, 'data/.update.lock')]) },
    has: (name) => existsSync(join(state, name)), calls: () => read('calls'),
    set: (name, text = '') => writeFileSync(join(state, name), text),
    drop: (name) => spawnSync('rm', [join(state, name)]),
    run: (args = ['rel-1'], input = 'yes\n', started = () => {}) => new Promise((done) => {
      const child = spawn('/bin/bash', ['ops/upgrade.sh', ...args], { cwd: root, detached: true, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PBL_UPGRADE_LIB: lib, PBL_UPGRADE_TRIES: '2', PBL_UPGRADE_TAILSCALE_APP: join(bin, 'none') } })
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
  assert.doesNotMatch(r.stdout, /critical severity|deadbeef|ts\.net/)
  return block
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
  const order = ['cargo build', 'npm run build', 'sudo -v', 'install --service-user pblsvc --port 8787 --yes at=rel-1', 'launchctl bootout', 'launchctl bootstrap'].map((c) => f.calls().indexOf(c))
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), f.calls())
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
    ['start-fails', /멈춘 단계: 4\/6 서비스 재시작\n설치된 앱: rel-1\n서비스: 멈춰 있습니다/],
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
  assert.match(f.read('clipboard'), /되돌리지 못했습니다\n[^]*설치된 앱: rel-1\n서비스: 건드리지 않았습니다\n[^]*develop이 아닙니다/)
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
  const r = await f.run(['rel-1'], 'yes\n', (child) => {
    // The whole group, as Ctrl-C and a closed window do.
    const wait = setInterval(() => {
      if (!f.has('building')) return
      clearInterval(wait)
      process.kill(-child.pid, 'SIGTERM')
    }, 50)
  })
  assert.equal(r.status, 1, r.stdout)
  assert.match(ended(f, r, '❌'), /중간에 끊겼습니다\n[^]*설치된 앱: 그대로/)
  assert.doesNotMatch(f.calls(), /npm|install|bootout/)
})
})
