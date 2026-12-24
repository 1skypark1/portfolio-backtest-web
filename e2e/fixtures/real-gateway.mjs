// Runs the real gateway service for a spec, on made-up data only: `run::start` with a new ledger in a temporary folder, a
// fake broker and keys in memory (crates/pbl-gateway/examples/e2e_gateway.rs). A TLS proxy in front of it stands in for
// Tailscale Serve, so the browser opens the app at the gateway's configured origin with real cookies and real passkeys
// (a virtual authenticator). Nothing here reaches the owner's gateway, ledger or keys.

import { execFileSync, spawn } from 'node:child_process'
import { X509Certificate, createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

export const ORIGIN = 'https://pbl.example.ts.net'

const root = resolve(import.meta.dirname, '../..')

/** Builds the test service and says where it is. */
export function buildGateway() {
  const local = join(homedir(), '.cargo/bin/cargo')
  const output = execFileSync(
    existsSync(local) ? local : 'cargo',
    ['build', '--locked', '-p', 'pbl-gateway', '--example', 'e2e_gateway', '--message-format=json'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue
    const message = JSON.parse(line)
    if (message.reason === 'compiler-artifact' && message.target.name === 'e2e_gateway' && message.executable) return message.executable
  }
  throw new Error('cargo did not say where e2e_gateway is')
}

function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-e2e-tls-'))
  const key = join(dir, 'key.pem')
  const cert = join(dir, 'cert.pem')
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=pbl.example.ts.net', '-addext', 'subjectAltName=DNS:pbl.example.ts.net', '-keyout', key, '-out', cert],
    { stdio: 'ignore' },
  )
  const pem = { key: readFileSync(key), cert: readFileSync(cert) }
  rmSync(dir, { recursive: true, force: true })
  const spki = createHash('sha256').update(new X509Certificate(pem.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  return { ...pem, spki }
}

/**
 * Starts the service on the built app and the synthetic dataset. `faults` lets a spec decide what happens to the answer of
 * one request: 'drop' forwards it and never answers, a promise forwards it and answers when the promise resolves.
 */
export async function startGateway(executable, dataDir) {
  const child = spawn(executable, [join(root, 'dist'), dataDir], { stdio: ['pipe', 'pipe', 'pipe'] })
  let log = ''
  child.stderr.on('data', (chunk) => (log += chunk))
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const read = async () => {
    const next = await lines.next()
    if (next.done) throw new Error(`the gateway stopped: ${log}`)
    return next.value
  }
  const [, port, , storage] = (await read()).split(' ')

  const faults = []
  const tls = certificate()
  const proxy = https.createServer({ key: tls.key, cert: tls.cert }, (request, response) => {
    const at = faults.findIndex((f) => f.method === request.method && request.url.startsWith(f.path))
    const fault = at < 0 ? null : faults.splice(at, 1)[0]
    const upstream = http.request({ host: '127.0.0.1', port: Number(port), method: request.method, path: request.url, headers: request.headers }, (answer) => {
      const chunks = []
      answer.on('data', (chunk) => chunks.push(chunk))
      answer.on('end', async () => {
        fault?.reached()
        if (fault?.action === 'drop') return
        if (fault) await fault.action
        response.writeHead(answer.statusCode, answer.headers)
        response.end(Buffer.concat(chunks))
      })
    })
    upstream.on('error', () => response.destroy())
    request.pipe(upstream)
  })
  await new Promise((done) => proxy.listen(0, '127.0.0.1', done))

  return {
    /** Chromium arguments that open ORIGIN on this service. */
    // no proxy: the name resolves to this machine and nothing leaves it
    browserArgs: ['--no-proxy-server', `--host-resolver-rules=MAP pbl.example.ts.net 127.0.0.1:${proxy.address().port}`, `--ignore-certificate-errors-spki-list=${tls.spki}`],
    storage,
    log: () => log,
    /** The saved plan as it is on the gateway's disk, or null. */
    savedPlan() {
      const file = join(storage, 'life-plan.json')
      return existsSync(file) ? readFileSync(file, 'utf8') : null
    },
    async enrollCode() {
      child.stdin.write('code\n')
      return read()
    },
    async approve() {
      child.stdin.write('approve\n')
      const answer = await read()
      if (answer !== 'OK') throw new Error(`approval: ${answer}`)
    },
    /** Applies to the next request of this method and path; resolves once the gateway has answered it. */
    fault(method, path, action) {
      return new Promise((reached) => faults.push({ method, path, action, reached }))
    },
    async stop() {
      proxy.closeAllConnections()
      proxy.close()
      const gone = new Promise((done) => child.once('exit', done))
      child.stdin.end()
      await gone
    },
  }
}
