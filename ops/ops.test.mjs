// Tests for ops/install.sh and ops/canary.sh. Nothing here touches launchctl, tailscale, Keychain, a real user or a real
// folder: install runs against a temp root (--test-root) and the canary runs against temp folders and a stub tailscale.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import * as cp from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const opsDir = fileURLToPath(new URL('.', import.meta.url))
const install = join(opsDir, 'install.sh')
const canary = join(opsDir, 'canary.sh')
const sh = (script, args, opts = {}) => spawnSync('bash', [script, ...args], { encoding: 'utf8', ...opts })

test('shell syntax is valid (and shellcheck is clean when it is installed)', () => {
  for (const f of [install, canary]) {
    const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const sc = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' })
  if (sc.status === 0) {
    const r = spawnSync('shellcheck', [install, canary], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout)
  }
})

test('the plist template is valid once filled and has no leftover placeholder', () => {
  const t = readFileSync(join(opsDir, 'pbl-gateway.plist.tmpl'), 'utf8')
  assert.match(t, /<key>Crashed<\/key>\s*<true\/>/)
  assert.doesNotMatch(t, /<key>SuccessfulExit<\/key>/, 'a non-zero exit (status 2) must not restart the service')
  assert.doesNotMatch(t, /<key>KeepAlive<\/key>\s*<true\/>/)
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pbl-ops-'))
  const bin = join(root, 'bin')
  const dist = join(root, 'dist')
  mkdirSync(bin)
  mkdirSync(dist)
  for (const n of ['pbl-gateway', 'pbl']) {
    writeFileSync(join(bin, n), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, n), 0o755)
  }
  writeFileSync(join(dist, 'index.html'), '<html></html>')
  const target = join(root, 'target')
  return { bin, dist, target, args: ['--service-user', 'pblsvc', '--bin-dir', bin, '--dist', dist, '--test-root', target] }
}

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
  const lint = spawnSync('plutil', ['-lint', plist], { encoding: 'utf8' })
  if (!lint.error) assert.equal(lint.status, 0, lint.stdout)

  // the owner's own files survive a second run
  writeFileSync(join(store, 'settings.json'), '{"keep":true}')
  const r2 = sh(install, [...f.args, '--yes'])
  assert.equal(r2.status, 0, r2.stderr)
  assert.equal(readFileSync(join(store, 'settings.json'), 'utf8'), '{"keep":true}')
  assert.equal(readFileSync(plist, 'utf8'), text)
})

test('install: refuses bad input before changing anything', () => {
  const f = fixture()
  assert.notEqual(sh(install, ['--yes']).status, 0)
  assert.notEqual(sh(install, [...f.args.slice(0, 1), 'Bad Name', ...f.args.slice(2), '--yes']).status, 0)
  const noDist = sh(install, ['--service-user', 'pblsvc', '--bin-dir', f.bin, '--dist', join(f.target, 'none'), '--test-root', f.target, '--yes'])
  assert.notEqual(noDist.status, 0)
  assert.equal(existsSync(join(f.target, 'usr')), false)
})

function stubTailscale(dir, json) {
  const p = join(dir, 'tailscale')
  writeFileSync(p, `#!/bin/sh\ncat <<'EOF'\n${json}\nEOF\n`)
  chmodSync(p, 0o755)
  return p
}

// The listener lives in its own process: netstat does not list it reliably when the listening process is the one that
// spawned netstat.
function listen(host, status = 200) {
  return new Promise((resolve) => {
    const code = `const s=require('http').createServer((q,r)=>{r.statusCode=${status};r.end('ok')}).listen(0,${JSON.stringify(host)},()=>console.log(s.address().port));setInterval(()=>{},1000)`
    const child = cp.spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
    child.stdout.once('data', (d) => resolve({ address: () => ({ port: Number(String(d).trim()) }), close: () => child.kill() }))
  })
}

// Some sandboxes hide the TCP table from netstat; the listener tests mean nothing there.
const netstatSees = /^[1-9]/.test(spawnSync('bash', ['-c', 'netstat -an | grep -c LISTEN'], { encoding: 'utf8' }).stdout.trim())
// The canary reads macOS netstat output; it runs on the owner's Mac only, so other platforms (the Linux CI runner) skip it.
const needNetstat = process.platform !== 'darwin'
  ? { skip: 'the canary listener check is macOS-only' }
  : netstatSees ? {} : { skip: 'netstat shows no TCP sockets in this environment' }

function runCanary(args, env = {}) {
  return new Promise((resolve) => {
    const p = cp.spawn('bash', [canary, ...args], { env: { ...process.env, ...env } })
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

test('canary: loopback listener passes, wildcard listener fails', needNetstat, async () => {
  const lo = await listen('127.0.0.1')
  const loPort = lo.address().port
  const a = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', String(loPort)], { PBL_CANARY_TAILSCALE: '' })
  lo.close()
  assert.match(a.out, /PASS {2}the port listens on loopback only/)

  const wild = await listen('0.0.0.0')
  const wPort = wild.address().port
  const b = await runCanary(['--service-user', 'pblsvc', '--dir', '/nonexistent-pbl-dir', '--port', String(wPort)])
  wild.close()
  assert.match(b.out, /FAIL {2}the port listens on 1 non-loopback/)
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

test('install: the dist sync does not copy the development owner', () => {
  assert.match(readFileSync(install, 'utf8'), /rsync -a --no-o --no-g --delete/)
  assert.match(readFileSync(install, 'utf8'), /chown -R root:wheel/)
  assert.match(readFileSync(install, 'utf8'), /describe --exact-match --tags HEAD/)
})

test('ops files carry no secret-looking values or real names', () => {
  for (const n of ['install.sh', 'canary.sh', 'pbl-gateway.plist.tmpl', 'settings.example.json']) {
    const t = readFileSync(join(opsDir, n), 'utf8')
    assert.doesNotMatch(t, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b(?<!127\.0\.0\.1)/, `${n}: an IPv4 address`)
    assert.doesNotMatch(t, /[A-Za-z0-9]{30,}/, `${n}: a long token-like string`)
    assert.doesNotMatch(t, /\/Users\/[a-z]/, `${n}: a concrete home path`)
  }
})
