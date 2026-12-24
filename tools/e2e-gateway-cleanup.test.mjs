// The browser tests' gateway (e2e/fixtures/real-gateway.mjs) leaves no storage folder behind when a run is interrupted.
// The service is stood in for by a script with the same contract: it makes its folder, prints where, and when its input
// ends logs a line to stderr and then removes the folder. Like the real one it dies if that line cannot be written, and a
// signal kills it where it stands.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const fixture = pathToFileURL(join(import.meta.dirname, '../e2e/fixtures/real-gateway.mjs')).href
const work = mkdtempSync(join(tmpdir(), 'pbl-cleanup-test-'))
after(() => rmSync(work, { recursive: true, force: true }))

/** A stand-in for the service; `name` is the folder it makes, under the temporary folder of the run. */
function fakeService(name) {
  const file = join(work, `${name}.mjs`)
  writeFileSync(
    file,
    `#!/usr/bin/env node
import { mkdirSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = join(tmpdir(), ${JSON.stringify(name)})
mkdirSync(dir)
writeFileSync(join(dir, 'pid'), String(process.pid))
process.stdout.write('PORT 1 DIR ' + dir + '\\n')
process.stdin.resume()
process.stdin.on('end', () => {
  writeSync(2, 'STOPPED\\n')
  rmSync(dir, { recursive: true, force: true })
})
`,
  )
  chmodSync(file, 0o755)
  return file
}

/** The runner of a spec: starts the service and waits, in a process group of its own as a terminal's job is. */
async function runner(executable, temporary) {
  const script = join(work, 'runner.mjs')
  writeFileSync(
    script,
    `import { startGateway } from ${JSON.stringify(fixture)}
const gateway = await startGateway(${JSON.stringify(executable)}, ${JSON.stringify(work)})
process.stdout.write(gateway.storage + '\\n')
`,
  )
  const child = spawn(process.execPath, [script], { detached: true, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: temporary } })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const { value } = await lines.next()
  return { child, storage: value }
}

async function gone(path) {
  for (let i = 0; i < 100 && existsSync(path); i++) await sleep(50)
  return !existsSync(path)
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGKILL']) {
  test(`${signal} to the runner's process group leaves no storage folder`, async () => {
    const temporary = mkdtempSync(join(work, 'tmp-'))
    const { child, storage } = await runner(fakeService('pbl-e2e-0123456789abcdef'), temporary)
    try {
      assert.ok(existsSync(storage))
      process.kill(-child.pid, signal)
      assert.ok(await gone(storage), `${storage} stayed`)
    } finally {
      // a runner that is still there would hold the test run open
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL')
    }
  })
}

/** Keeps a test's folders under this run's own temporary folder. */
const ownTemporaryFolder = () => {
  process.env.TMPDIR = mkdtempSync(join(work, 'tmp-'))
}

test('a service that was killed has its folder removed when the spec stops it', async () => {
  ownTemporaryFolder()
  const { startGateway } = await import(fixture)
  const gateway = await startGateway(fakeService('pbl-e2e-00000000000000aa'), work)
  process.kill(Number(readFileSync(join(gateway.storage, 'pid'), 'utf8')), 'SIGKILL')
  await gateway.stop()
  assert.equal(existsSync(gateway.storage), false)
})

test('a folder that is not one of the test service’s is left alone', async () => {
  ownTemporaryFolder()
  const { startGateway } = await import(fixture)
  const gateway = await startGateway(fakeService('pbl-e2e-somebody-elses'), work)
  process.kill(Number(readFileSync(join(gateway.storage, 'pid'), 'utf8')), 'SIGKILL')
  await gateway.stop()
  assert.equal(existsSync(gateway.storage), true)
})
