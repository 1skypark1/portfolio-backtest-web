// ops/pbl-keeper.sh against a stand-in launchctl in a temp root. No test touches the real launchd, cron or /etc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOWN, JOB, LINE, LOGIN, MAC, RUNNING, T0, TEST, broken, disabledList, fixture, minutes, phone, printed, script } from './pbl-keeper-fixture.mjs'

describe('ops/pbl-keeper.sh (alert recovery)', () => {
test('keeper: the word that the service is back is sent again too, but not while it is down again', () => {
  const f = broken()
  minutes(f, 0, 40)
  f.set('job', RUNNING)
  minutes(f, 41, 50)
  f.touch('alert-fails')
  f.run(T0 + 51 * 60)
  rmSync(join(f.stub, 'alert-fails'))
  f.set('job', printed('not running', '\tlast exit code = 2'))
  minutes(f, 52, 54)
  assert.equal(f.alerts().length, 3)
  f.set('job', RUNNING)
  minutes(f, 55, 64)
  assert.equal(f.alerts().length, 3, 'not steady yet')
  minutes(f, 65, 80, 5)
  assert.deepEqual(f.alerts().slice(2), [phone(f, 'service_back'), phone(f, 'service_back')])
  // A deliberate stop leaves nothing to say.
  const g = broken()
  minutes(g, 0, 40)
  g.set('job', RUNNING)
  minutes(g, 41, 50)
  g.touch('alert-fails')
  g.run(T0 + 51 * 60)
  g.set('disabled', disabledList('disabled'))
  g.run(T0 + 52 * 60)
  g.set('disabled', disabledList())
  minutes(g, 53, 73, 5)
  assert.equal(g.alerts().length, 3)
})

test('keeper: an unknown answer of launchd is told after ten minutes without a process, and still starts nothing', () => {
  const f = fixture()
  f.set('job', printed('contemplating'))
  minutes(f, 0, 9)
  assert.deepEqual(f.alerts(), [])
  const did = []
  for (const m of [10, 11, 12, 13, 20, 40, 60, 90]) did.push(...f.run(T0 + m * 60))
  assert.deepEqual(did, [], 'nothing is started or stopped')
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
  assert.equal(f.known().state, 'unknown')
  assert.match(readFileSync(join(f.stub, 'asked'), 'utf8'), /^-o -x -U 502 pbl-gateway\n/, "the service user's process, not another account's")
  // The end is told as after any outage.
  f.set('job', RUNNING)
  minutes(f, 91, 102)
  assert.deepEqual(f.alerts().slice(2), [phone(f, 'service_back')])
})

test('keeper: an unknown answer tells nobody while a process is there, for a moment, after a stop, or in an upgrade', () => {
  const unknown = () => { const f = fixture(); f.set('job', printed('contemplating')); return f }
  const alive = unknown()
  alive.set('process', '4242\n')
  minutes(alive, 0, 30, 5)
  assert.deepEqual([alive.alerts(), alive.known().state, alive.known().pid], [[], 'unknown', '4242'])
  // The process table does not answer either.
  const nothing = unknown()
  nothing.set('process', '', 3)
  minutes(nothing, 0, 30, 5)
  assert.deepEqual(nothing.alerts(), [])
  const moment = unknown()
  minutes(moment, 0, 9)
  moment.set('job', RUNNING)
  moment.run(T0 + 600)
  moment.set('job', printed('contemplating'))
  minutes(moment, 11, 20)
  assert.deepEqual(moment.alerts(), [])
  // Stopped on purpose, and then the list of disabled services cannot be read.
  const stopped = fixture()
  stopped.absent()
  stopped.set('disabled', disabledList('disabled'))
  stopped.run(T0)
  stopped.set('disabled', '', 1)
  minutes(stopped, 1, 31, 5)
  assert.deepEqual([stopped.alerts(), stopped.known().state], [[], 'stopped'])
  // The minutes before an upgrade do not count.
  const upgrade = unknown()
  minutes(upgrade, 0, 8)
  upgrade.call(['hold'], T0 + 9 * 60)
  upgrade.call(['release'], T0 + 12 * 60)
  minutes(upgrade, 12, 21)
  assert.deepEqual(upgrade.alerts(), [])
  minutes(upgrade, 22, 23)
  assert.equal(upgrade.alerts().length, 2)
})

test('keeper: the two words for the Mac are counted apart', () => {
  const logout = (f) => { f.set('disabled', '', 112); f.set('disabled-user', disabledList()) }
  const f = broken()
  minutes(f, 0, 10)
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
  logout(f) // a reboot
  minutes(f, 11, 13)
  assert.equal(f.alerts().length, 2, 'a login that is missing for less than three minutes')
  minutes(f, 14, 30)
  assert.deepEqual(f.alerts().slice(2), [LOGIN])
  // And the other way round.
  const g = broken()
  logout(g)
  minutes(g, 0, 10)
  assert.deepEqual(g.alerts(), [LOGIN])
  g.set('disabled', disabledList())
  minutes(g, 11, 30)
  assert.deepEqual(g.alerts().slice(1), [DOWN, phone(g, 'service_down')])
})

test('keeper: a service that launchd restarts again and again is told, though it is up at every look', () => {
  const crash = (f, m) => { f.set('job', printed('running', `\tpid = ${100 + m}\n\tlast exit code = 101`)); return f.run(T0 + m * 60) }
  const f = fixture()
  for (let m = 0; m < 3; m++) crash(f, m)
  assert.deepEqual(f.alerts(), [], 'two crashes')
  for (let m = 3; m < 13; m++) assert.deepEqual(crash(f, m), [])
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
  // A service that came up at its third start has not crashed again.
  const g = broken()
  minutes(g, 0, 3)
  g.set('job', RUNNING)
  minutes(g, 4, 20)
  assert.deepEqual(g.alerts(), [])
})

test('keeper: when the state cannot be saved, the service is started and told once an hour, not every minute', () => {
  const hour = Math.ceil(T0 / 3600) * 3600
  const ways = [
    (f) => chmodSync(f.state, 0o555),
    (f) => { rmSync(join(f.state, 'lock'), { force: true }); chmodSync(f.state, 0o555) },
    (f) => { rmSync(join(f.state, 'state'), { force: true }); mkdirSync(join(f.state, 'state')) },
    (f) => { writeFileSync(f.crontab, `${LINE}\n`); rmSync(f.state, { recursive: true }); chmodSync(join(f.state, '..'), 0o555) },
  ]
  // root writes everywhere
  for (const [i, spoil] of (process.getuid() === 0 ? ways.slice(2, 3) : ways).entries()) {
    const f = broken()
    f.run(hour - 600)
    spoil(f)
    const did = []
    for (const m of [-2, -1, 0, 1, 2, 30, 59, 60, 61]) did.push(...f.blind(hour + m * 60 + 2).map((what) => [m, what]))
    const loads = [['kickstart'], ['bootout', 'bootstrap']]
    const first = (hour / 3600) % 2 === 1 ? loads : loads.toReversed()
    const told = [DOWN, phone(f, 'service_down')]
    assert.deepEqual(did, [...[...first[0], ...told].map((w) => [0, w]), ...[...first[1], ...told].map((w) => [60, w])], `case ${i}`)
    f.set('job', RUNNING)
    assert.deepEqual(f.blind(hour + 7200), [])
    f.set('disabled', disabledList('disabled'))
    f.absent()
    assert.deepEqual(f.blind(hour + 10800), [], 'stopped on purpose')
  }
})

})
