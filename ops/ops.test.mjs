// Install and verification use a temp install root, verification stubs curl, and the canary uses temp folders and
// a stub tailscale. None of these tests needs launchctl, Keychain or a service account.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import * as cp from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const opsDir = fileURLToPath(new URL('.', import.meta.url))
const install = join(opsDir, 'install.sh')
const verifyInstall = join(opsDir, 'verify-install.sh')
const canary = join(opsDir, 'canary.sh')
const keeperLine = '* * * * * root /usr/bin/env -i /bin/bash -p /usr/local/lib/pbl/pbl-keeper.sh run pblsvc >/dev/null 2>&1\n'
const sh = (script, args, opts = {}) => spawnSync('bash', [script, ...args], { encoding: 'utf8', ...opts })
// The one shellcheck version every gate uses: another version flags other lines (friction log F15).
const shellcheckVersion = '0.11.0'

test('shell syntax is valid and shellcheck is clean', () => {
  const scripts = [install, verifyInstall, canary]
  for (const f of scripts) {
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  // Required, not skipped: a missing shellcheck let Linux-only failures reach main (friction log F15).
  const sc = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' })
  assert.equal(sc.status, 0, 'shellcheck is not installed (macOS: brew install shellcheck)')
  assert.match(sc.stdout, new RegExp(`^version: ${shellcheckVersion.replace(/\./g, '\\.')}$`, 'm'), `shellcheck must be ${shellcheckVersion}, the pinned version`)
  const r = spawnSync('shellcheck', scripts, { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('the plist template is valid once filled and has no leftover placeholder', () => {
  const t = readFileSync(join(opsDir, 'pbl-gateway.plist.tmpl'), 'utf8')
  assert.match(t, /<key>Crashed<\/key>\s*<true\/>/)
  assert.doesNotMatch(t, /<key>SuccessfulExit<\/key>/, 'a non-zero exit (status 2) must not restart the service')
  assert.doesNotMatch(t, /<key>KeepAlive<\/key>\s*<true\/>/)
  // SEC1: launchd holds the port for the job; the gateway never binds it
  assert.match(t, /<key>Sockets<\/key>\s*<dict>\s*<key>Listeners<\/key>/)
  assert.match(t, /<key>SockNodeName<\/key>\s*<string>127\.0\.0\.1<\/string>/)
  assert.match(t, /<key>SockServiceName<\/key>\s*<string>__PORT__<\/string>/)
  assert.match(t, /<key>SockFamily<\/key>\s*<string>IPv4<\/string>/)
  assert.match(t, /<key>SockType<\/key>\s*<string>stream<\/string>/)
})

function fixture(root = mkdtempSync(join(tmpdir(), 'pbl-ops-')), binDir = 'bin') {
  const bin = join(root, binDir)
  const dist = join(root, 'dist')
  mkdirSync(bin, { recursive: true })
  mkdirSync(dist)
  for (const n of ['pbl-gateway', 'pbl']) {
    writeFileSync(join(bin, n), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, n), 0o755)
  }
  writeFileSync(join(dist, 'index.html'), '<html></html>')
  const target = join(root, 'target')
  if (process.platform !== 'darwin') { // the keeper's lock is taken with macOS's lockf; commands in target/bin come first
    mkdirSync(join(target, 'bin'), { recursive: true })
    writeFileSync(join(target, 'bin/lockf'), '#!/bin/sh\nexec flock -w "$3" "$4"\n', { mode: 0o755 })
  }
  return { bin, dist, target, args: ['--service-user', 'pblsvc', '--bin-dir', bin, '--dist', dist, '--test-root', target] }
}

function verifyFixture() {
  const f = fixture()
  const lib = join(f.target, 'usr/local/lib/pbl')
  const installed = sh(install, [...f.args, '--yes'])
  assert.equal(installed.status, 0, installed.stderr)
  const origin = 'https://device.tailnet.ts.net'
  const checkWithStatus = (input, ...args) => sh(verifyInstall, [
    '--bin-dir', f.bin, '--test-root', f.target, '--serve-origin', origin, ...args,
  ], { input, env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}` } })
  const check = (...args) => checkWithStatus(prettyStatus(false), ...args)
  const response = (status, type = 'text/html; charset=utf-8', exit = 0) => {
    writeFileSync(join(f.bin, 'curl'), `#!/bin/sh
head=0
url=0
for arg do
  case "$arg" in
    --head) head=1 ;;
    '${origin}/') url=1 ;;
  esac
done
[ "$head:$url" = 1:1 ] || exit 99
printf '%s\\n' 'fake curl diagnostic with private input' >&2
printf '%s\\n' '${status} ${type}'
exit ${exit}
`, { mode: 0o755 })
  }
  response(200)
  return { check, checkWithStatus, lib, crontab: join(f.target, 'etc/crontab'), response }
}

const prettyStatus = (halted) => JSON.stringify({ halted, haltCodes: ['FAKE_PRIVATE_CODE'], headHashPrefix: 'deadbeef' }, null, 2) + '\n'

test('verify-install: shows both observable halted states without exposing other status fields', () => {
  const f = verifyFixture()
  for (const halted of [true, false]) {
    const r = f.checkWithStatus(prettyStatus(halted))
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, new RegExp(`^PASS +service status: halted: ${halted}$`, 'm'))
    assert.match(r.stdout, /^PASS +service response/m)
    assert.doesNotMatch(r.stdout + r.stderr, /FAKE_PRIVATE_CODE|haltCodes|deadbeef/)
  }
})

test('verify-install: rejects missing or invalid halted status and still reports the Serve response', () => {
  const f = verifyFixture()
  for (const input of [
    '',
    prettyStatus('FAKE_PRIVATE_VALUE'),
    '{\n  "halted": false,\n  "halted": true\n}\n',
    '{\n  "nested": {\n    "halted": true\n  }\n}\n',
    '{\n}\n' + prettyStatus(true),
    '  "halted": true,\n',
  ]) {
    const r = f.checkWithStatus(input)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /^FAIL +service status:.*unavailable or invalid/m)
    assert.doesNotMatch(r.stdout + r.stderr, /FAKE_PRIVATE_VALUE|halted: (true|false)/)
    assert.match(r.stdout, /^PASS +service response/m)
  }
})

test('verify-install: matching binaries, installed app and HTML response pass without market data', () => {
  const f = verifyFixture()
  assert.equal(existsSync(join(f.lib, 'dist/data/market.json')), false)
  const r = f.check()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^PASS +binaries/m)
  assert.match(r.stdout, /^PASS +app/m)
  assert.match(r.stdout, /^PASS +service response: \/ HTTP 200 \(HTML\)/m)
  assert.equal(r.stderr, '')
})

for (const name of ['pbl-gateway', 'pbl']) {
  test(`verify-install: names ${name} when its installed content differs from the build`, () => {
    const f = verifyFixture()
    writeFileSync(join(f.lib, name), '#!/bin/sh\nexit 1\n')
    const r = f.check()
    assert.equal(r.status, 1)
    assert.ok(r.stderr.includes(`binaries: installed ${name} differs from the build`), r.stderr)
    assert.doesNotMatch(r.stdout, /service response/)
  })
}

test('verify-install: identifies a missing installed app', () => {
  const f = verifyFixture()
  renameSync(join(f.lib, 'dist'), join(f.lib, 'removed-app'))
  const r = f.check()
  assert.equal(r.status, 1)
  assert.match(r.stdout, /^PASS +binaries/m)
  assert.match(r.stderr, /^FAIL +app:/)
  assert.doesNotMatch(r.stdout, /service response/)
})

test('verify-install: a missing keeper, a missing crontab line and files others can change fail', () => {
  const cases = [
    [(f) => renameSync(join(f.lib, 'pbl-keeper.sh'), join(f.lib, 'gone')), /keeper: not installed/],
    [(f) => writeFileSync(f.crontab, '# nothing\n'), /does not show its one line/],
    [(f) => writeFileSync(f.crontab, `#${keeperLine}`), /does not show its one line/],
    [(f) => writeFileSync(f.crontab, keeperLine + keeperLine), /does not show its one line/],
    [(f) => chmodSync(join(f.lib, 'pbl-keeper.sh'), 0o775), /pbl-keeper\.sh is not root's alone/],
    [(f) => chmodSync(f.crontab, 0o666), /crontab is not root's alone/],
    [(f) => chmodSync(join(f.lib, '..'), 0o777), /lib is not root's alone/],
  ]
  for (const [arrange, message] of cases) {
    const f = verifyFixture()
    assert.match(f.check().stdout, /^PASS +keeper/m)
    arrange(f)
    const r = f.check()
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stderr, message)
    const without = f.check('--without-keeper')
    assert.equal(without.status, 0, without.stderr)
    assert.doesNotMatch(without.stdout, /keeper/)
  }
})

for (const [label, status, type, exit, message] of [
  ['transport failure', '000', '', 7, /Serve connection failed/],
  ['host rejection', 403, 'application/json', 0, /HTTP 403/],
  ['missing app endpoint', 404, 'application/json', 0, /HTTP 404/],
  ['redirect', 302, 'text/html', 0, /HTTP 302/],
  ['JSON served in place of the app shell', 200, 'application/json', 0, /expected HTML content type/],
]) {
  test(`verify-install: identifies ${label} as a service response failure`, () => {
    const f = verifyFixture()
    f.response(status, type, exit)
    const r = f.check()
    assert.equal(r.status, 1)
    assert.match(r.stdout, /^PASS +app/m)
    assert.match(r.stdout, /^PASS +service status: halted: false$/m)
    assert.match(r.stderr, /^FAIL +service response:/)
    assert.match(r.stderr, message)
    assert.doesNotMatch(r.stdout + r.stderr, /private input|device\.tailnet\.ts\.net/)
  })
}

test('verify-install: rejects a direct loopback URL or extra URL components without echoing input', () => {
  const f = verifyFixture()
  for (const url of ['http://127.0.0.1:8787', 'https://127.0.0.1', 'https://device.tailnet.ts.net/?private-input']) {
    const r = f.check('--serve-origin', url)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /^FAIL +service response: provide a Serve HTTPS origin/)
    assert.ok(!r.stderr.includes(url))
  }
})

test('install: without "yes" it shows the plan and changes nothing', () => {
  const f = fixture()
  const r = sh(install, f.args, { input: 'no\n' })
  assert.equal(r.status, 1)
  assert.match(r.stdout, /This will, for service user/)
  assert.match(r.stdout, /cancelled; nothing changed/)
  assert.equal(readdirSync(f.target).includes('usr'), false)
})

test('install: --yes installs, is idempotent, and leaves the storage folder 0700 without settings or ledger', () => {
  const f = fixture()
  const r1 = sh(install, [...f.args, '--yes'])
  assert.equal(r1.status, 0, r1.stderr)
  const store = join(f.target, 'home/pblsvc/Library/Application Support/pbl')
  assert.equal(statSync(store).mode & 0o777, 0o700)
  assert.equal(existsSync(join(store, 'settings.json')), false)
  assert.equal(existsSync(join(store, 'ledger.db')), false)
  const lib = join(f.target, 'usr/local/lib/pbl')
  assert.equal(statSync(join(lib, 'pbl-gateway')).mode & 0o777, 0o755)
  assert.ok(existsSync(join(lib, 'dist/index.html')))
  const plist = join(f.target, 'home/pblsvc/Library/LaunchAgents/local.pbl.gateway.plist')
  const text = readFileSync(plist, 'utf8')
  assert.doesNotMatch(text, /__[A-Z]+__/)
  assert.ok(text.includes(`<string>${store}</string>`))
  assert.match(text, /<key>SockServiceName<\/key>\s*<string>8787<\/string>/)
  const lint = spawnSync('plutil', ['-lint', plist], { encoding: 'utf8' })
  if (!lint.error) assert.equal(lint.status, 0, lint.stdout)

  // the owner's own files survive a second run
  writeFileSync(join(store, 'settings.json'), '{"keep":true}')
  const r2 = sh(install, [...f.args, '--yes'])
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(readFileSync(join(store, 'settings.json'), 'utf8'), '{"keep":true}')
  assert.equal(readFileSync(plist, 'utf8'), text)
})

test('install: the keeper gets its script, its own plist and one crontab line, and other lines stay', () => {
  const f = fixture()
  const others = '# mine\n5 0 * * * root /usr/bin/true\n'
  mkdirSync(join(f.target, 'etc'), { recursive: true })
  writeFileSync(join(f.target, 'etc/crontab'), others)
  const lib = join(f.target, 'usr/local/lib/pbl')
  for (let i = 0; i < 2; i++) {
    const r = sh(install, [...f.args, '--yes'])
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(join(f.target, 'etc/crontab'), 'utf8'), others + keeperLine)
    assert.equal(readFileSync(join(lib, 'pbl-keeper.sh'), 'utf8'), readFileSync(join(opsDir, 'pbl-keeper.sh'), 'utf8'))
    assert.equal(statSync(join(lib, 'pbl-keeper.sh')).mode & 0o777, 0o755)
    assert.equal(readFileSync(join(lib, 'local.pbl.gateway.plist'), 'utf8'), readFileSync(join(f.target, 'home/pblsvc/Library/LaunchAgents/local.pbl.gateway.plist'), 'utf8'))
    assert.equal(existsSync(join(f.target, 'var/db/pbl-keeper/hold')), false)
    assert.deepEqual(readdirSync(lib).filter((n) => n.endsWith('.new')), [])
  }
})

test('install: a keeper that is already there is held while the files change, and let go when the installation fails', () => {
  const f = fixture()
  assert.equal(sh(install, [...f.args, '--yes']).status, 0)
  const hold = join(f.target, 'var/db/pbl-keeper/hold')
  writeFileSync(join(f.bin, 'rsync'), `#!/bin/sh\ncp '${hold}' '${f.target}/seen'\nexit 1\n`, { mode: 0o755 })
  const r = sh(install, [...f.args, '--yes'], { env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}` } })
  assert.equal(r.status, 1, r.stdout)
  assert.match(readFileSync(join(f.target, 'seen'), 'utf8'), /^\d+\n$/)
  assert.equal(existsSync(hold), false)
  // The hold of an upgrade goes on until the upgrade ends it.
  const until = Math.floor(Date.now() / 1000) + 100
  writeFileSync(hold, `${until}\n`)
  assert.equal(sh(install, [...f.args, '--yes']).status, 0)
  assert.ok(Number(readFileSync(hold, 'utf8')) > until, 'its time starts anew')
  // One that is over belongs to nobody.
  writeFileSync(hold, '1\n')
  assert.equal(sh(install, [...f.args, '--yes']).status, 0)
  assert.equal(existsSync(hold), false)
})

test('install: --source installs another checkout, with the keeper that is beside this script', () => {
  const old = freshnessFixture()
  // A tag from before the keeper: its own ops folder, without one.
  const source = mkdtempSync(join(tmpdir(), 'pbl-ops-old-'))
  spawnSync('git', ['init', '--quiet', source])
  mkdirSync(join(source, 'ops'))
  cpSync(old.bin, join(source, 'target/release'), { recursive: true })
  cpSync(old.dist, join(source, 'dist'), { recursive: true })
  writeFileSync(join(source, 'ops/settings.example.json'), '{"old":true}\n')
  writeFileSync(join(source, 'ops/pbl-gateway.plist.tmpl'), '<!-- old --><string>__BIN__</string>\n')
  const elsewhere = mkdtempSync(join(tmpdir(), 'pbl-ops-copy-'))
  for (const n of ['install.sh', 'pbl-keeper.sh']) cpSync(join(opsDir, n), join(elsewhere, n))
  const r = sh(join(elsewhere, 'install.sh'), ['--service-user', 'pblsvc', '--test-root', old.target, '--source', source, '--yes'])
  assert.equal(r.status, 0, r.stderr)
  const lib = join(old.target, 'usr/local/lib/pbl')
  assert.equal(readFileSync(join(lib, 'settings.example.json'), 'utf8'), '{"old":true}\n')
  for (const p of [lib, join(old.target, 'home/pblsvc/Library/LaunchAgents')]) assert.match(readFileSync(join(p, 'local.pbl.gateway.plist'), 'utf8'), /^<!-- old --><string>.*\/usr\/local\/lib\/pbl</)
  assert.equal(readFileSync(join(lib, 'pbl-keeper.sh'), 'utf8'), readFileSync(join(opsDir, 'pbl-keeper.sh'), 'utf8'))
  assert.equal(readFileSync(join(old.target, 'etc/crontab'), 'utf8'), keeperLine)
})

test('install: nothing in the service user\'s home is done as root', () => {
  const steps = readFileSync(install, 'utf8').split('# ---- do it')[1].split('\n')
  const home = steps.filter((l) => /\$(store|agents|plist)"/.test(l) && !l.startsWith('#'))
  assert.ok(home.length >= 4, home.join('\n'))
  for (const l of home) assert.match(l, /^as_svc /)
  assert.doesNotMatch(readFileSync(install, 'utf8'), /chown "?\$svc_user|chown "\$@"/)
})

test('install: a crontab that is a link is refused before anything changes', () => {
  const f = fixture()
  mkdirSync(join(f.target, 'etc'), { recursive: true })
  symlinkSync(join(f.target, 'elsewhere'), join(f.target, 'etc/crontab'))
  const r = sh(install, [...f.args, '--yes'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /crontab is not a plain file/)
  assert.equal(existsSync(join(f.target, 'usr')), false)
})

test('install: --port sets the port launchd holds; a bad port is refused', () => {
  const f = fixture()
  const r = sh(install, [...f.args, '--port', '9797', '--yes'])
  assert.equal(r.status, 0, r.stderr)
  const plist = join(f.target, 'home/pblsvc/Library/LaunchAgents/local.pbl.gateway.plist')
  assert.match(readFileSync(plist, 'utf8'), /<key>SockServiceName<\/key>\s*<string>9797<\/string>/)
  assert.match(r.stdout, /127\.0\.0\.1:9797/)
  for (const bad of ['0', '65536', 'http', '87 87', '']) {
    const g = fixture()
    assert.notEqual(sh(install, [...g.args, '--port', bad, '--yes']).status, 0, bad)
    assert.equal(existsSync(join(g.target, 'usr')), false)
  }
})

test('install: refuses bad input before changing anything', () => {
  const f = fixture()
  assert.notEqual(sh(install, ['--yes']).status, 0)
  assert.notEqual(sh(install, [...f.args.slice(0, 1), 'Bad Name', ...f.args.slice(2), '--yes']).status, 0)
  const noDist = sh(install, ['--service-user', 'pblsvc', '--bin-dir', f.bin, '--dist', join(f.target, 'none'), '--test-root', f.target, '--yes'])
  assert.notEqual(noDist.status, 0)
  assert.equal(existsSync(join(f.target, 'usr')), false)
})

const rebuildRust = 'cargo clean --release --target-dir target -p pbl-gateway -p pbl && cargo build --release --locked --target-dir target -p pbl-gateway -p pbl'

function freshnessFixture() {
  const root = mkdtempSync(join(tmpdir(), 'pbl-ops-checkout-'))
  const git = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8' })
  assert.equal(git.status, 0, git.stderr)
  symlinkSync(opsDir, join(root, 'ops'), 'dir')
  const { bin, dist, target } = fixture(root, 'target/release')
  const args = ['--service-user', 'pblsvc', '--port', '9797', '--test-root', target, '--yes']
  return { root, bin, dist, target, install: (...extra) => sh(join(root, 'ops/install.sh'), [...args, ...extra]) }
}

for (const [dir, name, recovery] of [
  ['bin', 'pbl', rebuildRust],
  ['bin', 'pbl-gateway', rebuildRust],
  ['dist', 'index.html', 'npm run build'],
]) {
  test(`install: names stale default ${name} and shows how to rebuild it`, () => {
    const f = freshnessFixture()
    const artifact = join(f[dir], name)
    utimesSync(artifact, 1, 1)
    const rejected = f.install()
    assert.equal(rejected.status, 1, rejected.stdout)
    assert.ok(rejected.stderr.includes(`${artifact} is older than this checkout`), rejected.stderr)
    assert.ok(rejected.stderr.includes(recovery), rejected.stderr)
    assert.equal(existsSync(join(f.target, 'usr')), false)

    const now = new Date()
    utimesSync(artifact, now, now)
    const retried = f.install()
    assert.equal(retried.status, 0, retried.stderr)
    assert.match(retried.stdout, /^Done\./m)
  })
}

for (const [flag, dir, name, recovery, otherFlag, otherDir] of [
  ['--bin-dir', 'bin', 'pbl', rebuildRust, '--dist', 'dist'],
  ['--dist', 'dist', 'index.html', 'npm run build', '--bin-dir', 'bin'],
]) {
  test(`install: stale ${flag} reports how to retry with a rebuilt default output`, () => {
    const f = freshnessFixture()
    const custom = join(f.root, 'custom; $output')
    cpSync(f[dir], custom, { recursive: true })
    utimesSync(join(custom, name), 1, 1)
    const otherOutput = [otherFlag, f[otherDir]]

    const rejected = f.install(flag, custom, ...otherOutput)
    assert.equal(rejected.status, 1, rejected.stdout)
    const escapedPath = join(f.root, String.raw`custom\;\ \$output`, name)
    assert.ok(rejected.stderr.includes(`${escapedPath} is older than this checkout`), rejected.stderr)
    assert.match(rejected.stderr, /original build output settings/)
    assert.ok(rejected.stderr.split('\n').includes(`  ${recovery}`), rejected.stderr)
    if (flag === '--bin-dir') assert.match(rejected.stderr, /implicit host target.*CARGO_BUILD_TARGET or build.target/)
    assert.ok(rejected.stderr.includes(`omit ${flag}`), rejected.stderr)
    assert.match(rejected.stderr, /keep --service-user and --port/)
    assert.equal(existsSync(join(f.target, 'usr')), false)

    const retried = f.install(...otherOutput)
    assert.equal(retried.status, 0, retried.stderr)
    assert.match(retried.stdout, /^Done\./m)
    assert.match(retried.stdout, /127\.0\.0\.1:9797/)
  })
}

function stubTailscale(dir, json) {
  const p = join(dir, 'tailscale')
  writeFileSync(p, `#!/bin/sh\ncat <<'EOF'\n${json}\nEOF\n`)
  chmodSync(p, 0o755)
  return p
}

// A local HTTP server for the API check. Nothing reads the TCP table: the listener checks run on fixed netstat, lsof and ps
// output (below), so they run the same on any platform (G1 of the M6 review).
function listen(host, status = 200) {
  return new Promise((resolve) => {
    const code = `const s=require('http').createServer((q,r)=>{r.statusCode=${status};r.end('ok')}).listen(0,${JSON.stringify(host)},()=>console.log(s.address().port));setInterval(()=>{},1000)`
    const child = cp.spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
    child.stdout.once('data', (d) => resolve({ address: () => ({ port: Number(String(d).trim()) }), close: () => child.kill() }))
  })
}

// A stand-in command that prints fixed text whatever its arguments are.
function stubCommand(dir, name, text) {
  const p = join(dir, name)
  writeFileSync(p, `#!/bin/sh\ncat <<'EOF'\n${text}\nEOF\n`)
  chmodSync(p, 0o755)
  return p
}

// `ps -o user= -p PID` answered from a fixed table.
function stubPs(dir, users) {
  const p = join(dir, 'ps')
  const cases = Object.entries(users).map(([pid, user]) => `  ${pid}) echo ${user} ;;`).join('\n')
  writeFileSync(p, `#!/bin/sh\nfor a in "$@"; do last="$a"; done\ncase "$last" in\n${cases}\nesac\n`)
  chmodSync(p, 0o755)
  return p
}

// macOS 13+ `netstat -anv -p tcp`: a `process:pid` column whose name may contain spaces.
const NETSTAT_HEAD = 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1 usecnt rtncnt fltrs'
const netstatRow = (local, proc) =>
  `tcp4       0      0  ${local}         *.*                    LISTEN                 0            0  131072  131072 ${proc}  00100 00000006 00000000005051be 00000001 00000800      1      0 000000`
// older macOS: separate `pid` and `epid` columns
const NETSTAT_OLD = 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)     rhiwat shiwat    pid   epid  state    options\ntcp4       0      0  127.0.0.1.8787         *.*                    LISTEN      131072 131072    777      0 0x0180 0x00000006'

// Runs the canary with fixed listener data: the folder and Tailscale checks are left out, ifconfig lists no address.
async function canaryWith({ netstat, ps = {}, lsof = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-net-'))
  const env = {
    PBL_CANARY_TAILSCALE: '',
    PBL_CANARY_NETSTAT: stubCommand(dir, 'netstat', netstat),
    PBL_CANARY_PS: stubPs(dir, ps),
    PBL_CANARY_LSOF: stubCommand(dir, 'lsof', lsof),
    PBL_CANARY_IFCONFIG: stubCommand(dir, 'ifconfig', ''),
  }
  return runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '8787'], env)
}

test('canary: a loopback listener held by launchd passes; a wildcard listener fails', async () => {
  const a = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('127.0.0.1.8787', 'launchd:1')}`, ps: { 1: 'root' } })
  assert.match(a.out, /PASS {2}the port listens on loopback only/)
  assert.match(a.out, /PASS {2}the port is held by launchd or the service user only/)

  const b = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('*.8787', 'launchd:1')}`, ps: { 1: 'root' } })
  assert.match(b.out, /FAIL {2}the port listens on 1 non-loopback/)
  assert.equal(b.code, 1)
  // another port's listener is not counted
  const c = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('*.18787', 'other:5')}`, ps: { 5: 'dev' } })
  assert.match(c.out, /SKIP {2}nothing is listening on the port/)
})

test('canary: the port held by another account fails (SEC1); the service user passes', async () => {
  const svc = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('127.0.0.1.8787', 'pbl-gateway:812')}`, ps: { 812: 'pblsvc' } })
  assert.match(svc.out, /PASS {2}the port is held by launchd or the service user only/)

  // a development-account process that took the port first; its name has a space in it
  const dev = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('127.0.0.1.8787', 'Code Helper:4242')}`, ps: { 4242: 'devuser' } })
  assert.match(dev.out, /FAIL {2}the port is held by 1 process\(es\) of another account/)
  assert.equal(dev.code, 1)
  assert.ok(!dev.out.includes('devuser') && !dev.out.includes('4242') && !dev.out.includes('Code Helper'), 'no names or pids are printed')

  // a name that itself ends a word in ":<digits>" must not pass for launchd's pid 1
  const sly = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('127.0.0.1.8787', 'evil:1 x:4242')}`, ps: { 1: 'root', 4242: 'thirduser' } })
  assert.match(sly.out, /FAIL {2}the port is held by 1 process\(es\) of another account/)
  assert.doesNotMatch(sly.out, /PASS {2}the port is held/)

  // root but not launchd
  const root = await canaryWith({ netstat: `${NETSTAT_HEAD}\n${netstatRow('127.0.0.1.8787', 'somed:90')}`, ps: { 90: 'root' } })
  assert.match(root.out, /FAIL {2}the port is held by 1 process\(es\) of another account/)

  // the older netstat layout with a pid column
  const old = await canaryWith({ netstat: NETSTAT_OLD, ps: { 777: 'devuser' } })
  assert.match(old.out, /FAIL {2}the port is held by 1 process\(es\) of another account/)
  const oldOk = await canaryWith({ netstat: NETSTAT_OLD, ps: { 777: 'pblsvc' } })
  assert.match(oldOk.out, /PASS {2}the port is held by launchd or the service user only/)
})

test('canary: lsof seeing a listener of this account fails even when netstat has no pid', async () => {
  const noPid = 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)\ntcp4       0      0  127.0.0.1.8787         *.*                    LISTEN'
  const lsof = 'p4242\ncnode\nu501\nLdevuser\nf21\nn127.0.0.1:8787'
  const r = await canaryWith({ netstat: noPid, lsof })
  assert.match(r.out, /FAIL {2}the port is held by 1 process\(es\) of another account/)
  // nothing identifies the owner: SKIP, not PASS
  const none = await canaryWith({ netstat: noPid })
  assert.match(none.out, /SKIP {2}the owner of the listener could not be identified/)
  assert.doesNotMatch(none.out, /PASS {2}the port is held/)
  // lsof lines for another port do not count
  const other = await canaryWith({ netstat: noPid, lsof: 'p4242\ncnode\nu501\nLdevuser\nf21\nn127.0.0.1:18787' })
  assert.match(other.out, /SKIP {2}the owner of the listener could not be identified/)
})

function runCanary(args, env = {}) {
  return new Promise((resolve) => {
    const p = cp.spawn('bash', [canary, ...args], { env: { ...process.env, PBL_CANARY_ROOT: '/nonexistent-pbl-root', ...env } })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.on('close', (code) => resolve({ code, out }))
  })
}

test('canary: a world-readable folder fails; a closed, stub-free run has no secrets in its output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-canary-'))
  writeFileSync(join(dir, 'settings.json'), '{}')
  const open = await runCanary(['--service-user', 'pblsvc', '--dir', dir, '--port', '1'])
  assert.equal(open.code, 1)
  assert.match(open.out, /FAIL {2}storage folder can be listed/)
  assert.match(open.out, /FAIL {2}settings\.json can be read/)
  assert.ok(!open.out.includes(dir), 'the output must not print paths')
})

test('canary: Funnel on fails, Funnel off with a loopback proxy passes, no addresses are printed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-ts-'))
  const off = stubTailscale(dir, JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { 'host.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } } }, null, 2))
  const a = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '8787'], { PBL_CANARY_TAILSCALE: off })
  assert.match(a.out, /PASS {2}Funnel is off/)
  assert.match(a.out, /PASS {2}every Serve proxy entry points at the gateway port on loopback/)
  assert.ok(!a.out.includes('example.ts.net'))

  const on = stubTailscale(dir, JSON.stringify({ AllowFunnel: { 'host.example.ts.net:443': true }, Web: { 'host.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8787' } } } } }, null, 2))
  const b = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '8787'], { PBL_CANARY_TAILSCALE: on })
  assert.match(b.out, /FAIL {2}Funnel is on/)
  assert.equal(b.code, 1)

  const bad = stubTailscale(dir, JSON.stringify({ Web: { 'h:443': { Handlers: { '/': { Proxy: 'http://0.0.0.0:8787' } } } } }, null, 2))
  const c = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '8787'], { PBL_CANARY_TAILSCALE: bad })
  assert.match(c.out, /FAIL {2}a Serve entry proxies somewhere other/)
  // launchd holds only IPv4 127.0.0.1; "localhost" may go to ::1, which any account can bind (SEC1)
  const lh = stubTailscale(dir, JSON.stringify({ Web: { 'h:443': { Handlers: { '/': { Proxy: 'http://localhost:8787' } } } } }, null, 2))
  const d = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '8787'], { PBL_CANARY_TAILSCALE: lh })
  assert.match(d.out, /FAIL {2}a Serve entry proxies somewhere other/)
})

test('canary: a missing folder is SKIP, not PASS', async () => {
  const r = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '1'], { PBL_CANARY_TAILSCALE: '' })
  assert.match(r.out, /SKIP {2}storage folder not found/)
  assert.doesNotMatch(r.out, /PASS {2}storage folder/)
  assert.match(r.out, /SKIP {2}admin socket not found/)
})

test('canary: API without a session passes only on 401; 200 and 500 fail; 403 is SKIP', async () => {
  const args = (srv) => ['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', String(srv.address().port)]
  const env = { PBL_CANARY_TAILSCALE: '' }
  const cases = [[200, /FAIL {2}an unauthenticated request to the API got HTTP 200/], [500, /FAIL {2}an unauthenticated request to the API got HTTP 500/], [401, /PASS {2}an unauthenticated request to the API gets 401/], [403, /SKIP {2}the request was stopped by the Host check/]]
  for (const [status, re] of cases) {
    const srv = await listen('127.0.0.1', status)
    const r = await runCanary(args(srv), env)
    srv.close()
    assert.match(r.out, re)
  }
  const none = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '1'], env)
  assert.match(none.out, /SKIP {2}no HTTP answer/)
})

test('canary and verify-install check the owner of the same paths, with everything the keeper runs', () => {
  const lists = [canary, verifyInstall].map((script) => readFileSync(script, 'utf8').match(/for path in (\/usr [^;]*);/)[1].split(/[\s\\]+/))
  assert.deepEqual(lists[0], lists[1])
  for (const path of ['/usr/local/lib/pbl/pbl-keeper.sh', '/usr/local/lib/pbl/pbl-gateway', '/usr/local/lib/pbl/local.pbl.gateway.plist', '/etc/crontab', '/var/db/pbl-keeper']) assert.ok(lists[0].includes(path), path)
})

test('canary: a keeper that others can change, or that does not run, fails', async () => {
  const f = fixture()
  assert.equal(sh(install, [...f.args, '--yes']).status, 0)
  const args = ['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', '1']
  const env = { PBL_CANARY_TAILSCALE: '', PBL_CANARY_ROOT: f.target }
  const idle = await runCanary(args, env)
  assert.match(idle.out, /^PASS {2}only root can change the keeper/m)
  assert.match(idle.out, /^FAIL {2}the keeper has not looked/m)
  writeFileSync(join(f.target, 'var/db/pbl-keeper/state'), 'state=up\n')
  assert.match((await runCanary(args, env)).out, /^PASS {2}the keeper has looked/m)
  chmodSync(join(f.target, 'usr/local/lib/pbl/local.pbl.gateway.plist'), 0o666)
  const open = await runCanary(args, env)
  assert.equal(open.code, 1)
  assert.match(open.out, /^FAIL {2}1 of the keeper's files/m)
  assert.match((await runCanary(args, { PBL_CANARY_TAILSCALE: '' })).out, /^SKIP {2}the keeper is not installed/m)
})

test('install: the dist sync does not copy the development owner', () => {
  assert.match(readFileSync(install, 'utf8'), /rsync -a --no-o --no-g --delete/)
  assert.match(readFileSync(install, 'utf8'), /chown -R root:wheel/)
  assert.match(readFileSync(install, 'utf8'), /describe --exact-match --tags HEAD/)
})

test('ops files carry no secret-looking values or real names', () => {
  for (const n of ['install.sh', 'verify-install.sh', 'canary.sh', 'pbl-keeper.sh', 'pbl-gateway.plist.tmpl', 'settings.example.json']) {
    const t = readFileSync(join(opsDir, n), 'utf8')
    assert.doesNotMatch(t, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b(?<!127\.0\.0\.1)/, `${n}: an IPv4 address`)
    assert.doesNotMatch(t, /[A-Za-z0-9]{30,}/, `${n}: a long token-like string`)
    assert.doesNotMatch(t, /\/Users\/[a-z]/, `${n}: a concrete home path`)
  }
})
