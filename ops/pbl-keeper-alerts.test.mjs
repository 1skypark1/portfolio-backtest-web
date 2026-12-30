// ops/pbl-keeper.sh against a stand-in launchctl in a temp root. No test touches the real launchd, cron or /etc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOWN, JOB, LINE, LOGIN, MAC, RUNNING, T0, TEST, broken, disabledList, fixture, minutes, phone, printed, script } from './pbl-keeper-fixture.mjs'

describe('ops/pbl-keeper.sh (alerts)', () => {
test('keeper: failing starts tell the Mac and the phone once, after the start', () => {
  const f = broken()
  minutes(f, 0, 3)
  assert.deepEqual(f.alerts(), [], 'not before the third start has had its chance')
  minutes(f, 4, 70)
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
  assert.deepEqual(f.notes(), ['notify-mac', 'notify-service_down'])
  assert.deepEqual([f.known().told_mac, f.known().told_phone], ['1', '1'])
})

test('keeper: an outage of over half an hour is told to the phone once, when the service has stayed up', () => {
  const f = broken()
  minutes(f, 0, 40)
  f.set('job', RUNNING)
  minutes(f, 41, 50)
  assert.equal(f.alerts().length, 2, 'not up for ten minutes yet')
  minutes(f, 51, 60)
  assert.deepEqual(f.alerts().slice(2), [phone(f, 'service_back')])
  // Ten steady minutes ended the outage: the next one is told anew.
  assert.deepEqual([f.known().told_mac, f.known().told_phone, f.known().down_total], ['0', '0', '0'])
})

test('keeper: a start that dies again is the same outage, and its times down add up', () => {
  const dead = printed('not running', '\tlast exit code = 2')
  const f = broken()
  minutes(f, 0, 20)
  f.set('job', RUNNING)
  minutes(f, 21, 25)
  assert.equal(f.alerts().length, 2, 'nothing says it is back')
  f.set('job', dead)
  minutes(f, 26, 40)
  f.set('job', RUNNING)
  minutes(f, 41, 55)
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down'), phone(f, 'service_back')])
})

test('keeper: a short outage is not told when it ends, and the same outage is not told twice', () => {
  const f = broken()
  minutes(f, 0, 6)
  f.set('job', RUNNING)
  minutes(f, 7, 9)
  f.set('job', printed('not running', '\tlast exit code = 2'))
  minutes(f, 10, 30)
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
})

test('keeper: without a login the Mac is asked to log in, and the phone hears when the service is back', () => {
  const f = fixture()
  f.set('disabled', 'Could not find domain for user gui: 502\n', 112)
  f.set('disabled-user', disabledList())
  // At the login window nobody would see it, so it waits.
  f.set('console', '0')
  minutes(f, 0, 10)
  assert.deepEqual([f.alerts(), f.known().told_login], [[], '0'])
  f.set('console', '501', 0)
  minutes(f, 11, 40)
  assert.deepEqual(f.alerts(), [LOGIN])
  f.set('disabled', disabledList())
  minutes(f, 41, 52)
  assert.deepEqual(f.alerts(), [LOGIN, phone(f, 'service_back')])
})

test('keeper: a login that is missing for a moment tells nobody', () => {
  const f = fixture()
  f.set('job', '', 112)
  minutes(f, 0, 2)
  assert.deepEqual(f.alerts(), [])
  f.run(T0 + 180)
  assert.deepEqual(f.alerts(), [LOGIN])
})

test('keeper: a deliberate stop and an upgrade are not told', () => {
  const stopped = broken()
  stopped.set('disabled', disabledList('disabled'))
  minutes(stopped, 0, 60)
  stopped.set('disabled', disabledList())
  stopped.set('job', RUNNING)
  minutes(stopped, 61, 63)
  assert.deepEqual(stopped.alerts(), [])

  // Down for 20 minutes before an upgrade and 15 during it: neither part counts towards the half hour.
  for (const end of ['release', 'expiry']) {
    const f = broken()
    minutes(f, 0, 20)
    f.call(['hold'], T0 + 21 * 60)
    assert.deepEqual([f.known().down_since, f.known().told_phone, f.known().down_total], ['0', '0', '0'])
    if (end === 'release') f.call(['release'], T0 + 29 * 60)
    f.set('job', RUNNING)
    minutes(f, 36, 40)
    assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')], end)
  }
})

test('keeper: an alert that is still on its way holds no lock, and one that fails stops no start', () => {
  const f = broken()
  minutes(f, 0, 3)
  // An upgrade takes the lock while the first alert waits; it would wait two minutes for a lock that is held.
  f.inside('during', [`cp '${f.stub}/alerts' '${f.stub}/early'`, `${f.line(['hold'], T0 + 241)} && touch '${f.stub}/held'`])
  const began = Date.now()
  f.run(T0 + 240)
  assert.ok(existsSync(join(f.stub, 'held')))
  assert.ok(Date.now() - began < 110_000)
  assert.equal(readFileSync(join(f.stub, 'early'), 'utf8').trimEnd().split('\n').length, 1, 'the first alert was still waiting')
  f.call(['release'], T0 + 5 * 60)
  f.touch('alert-fails')
  assert.ok(f.run(T0 + 5 * 60).length > 0, 'it still starts')
})

test('keeper: an alert that did not arrive is sent again after 2, 10 and 60 minutes, and one that did is not', () => {
  // The minutes around each expected try, and some between them.
  const at = (f, from) => {
    const sent = []
    for (const m of [0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 15, 16, 17, 30, 75, 76, 77, 95].filter((m) => m >= from)) {
      const before = f.alerts().length
      f.run(T0 + m * 60 + (m % 3)) // cron does not start a run at the same second each minute
      for (const a of f.alerts().slice(before)) sent.push([m, a === DOWN ? 'mac' : 'phone'])
    }
    return sent
  }
  const f = broken()
  f.touch('alert-fails')
  const both = (m) => [[m, 'mac'], [m, 'phone']]
  assert.deepEqual(at(f, 0), [4, 6, 16, 76].flatMap(both), 'the first time and three more')
  assert.deepEqual([f.known().told_mac, f.known().told_phone, f.known().again_mac, f.known().again_phone], ['4', '4', '0', '0'])
  assert.equal(f.notes().length, 16, 'each try and each failure is a line')
  assert.equal(f.notes().filter((n) => n === 'notify-service_down-failed').length, 4)
  // It arrives the second time.
  const g = broken()
  g.touch('alert-fails')
  minutes(g, 0, 5)
  assert.equal(g.alerts().length, 2)
  rmSync(join(g.stub, 'alert-fails'))
  assert.deepEqual(at(g, 6), both(6))
  assert.deepEqual(g.notes().filter((n) => n.endsWith('-failed')), ['notify-mac-failed', 'notify-service_down-failed'])
})

test('keeper: a try counts before it goes out, and its failure only for the outage it belongs to', () => {
  const f = broken()
  minutes(f, 0, 3)
  // An upgrade ends the outage while the first alert is on its way, which then fails.
  f.touch('alert-fails')
  f.inside('during', [`cp '${f.state}/state' '${f.stub}/seen'`, f.line(['hold'], T0 + 241)])
  f.run(T0 + 240)
  assert.match(readFileSync(join(f.stub, 'seen'), 'utf8'), /^told_mac=1\ntold_login=0\ntold_phone=1\ntold_back=0\nagain_mac=0\nagain_login=0\nagain_phone=0\n/m)
  assert.deepEqual([f.known().told_mac, f.known().again_mac, f.known().told_phone, f.known().again_phone], ['0', '0', '0', '0'])
  assert.equal(f.notes().filter((n) => n.endsWith('-failed')).length, 2)
})

})
