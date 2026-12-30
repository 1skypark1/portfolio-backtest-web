// ops/pbl-keeper.sh against a stand-in launchctl in a temp root. No test touches the real launchd, cron or /etc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DOWN, JOB, LINE, LOGIN, MAC, RUNNING, T0, TEST, broken, disabledList, fixture, minutes, patchedKeeper, phone, printed, script } from './pbl-keeper-fixture.mjs'

describe('ops/pbl-keeper.sh', () => {
test('keeper: shell syntax is valid and shellcheck is clean', () => {
  const r = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('keeper: a job that is gone is loaded once, by the service user from its own LaunchAgents, and each change is one line', () => {
  const f = fixture()
  assert.deepEqual(f.run(), [])
  assert.deepEqual(f.run(T0 + 60), [])
  f.absent()
  f.works()
  assert.deepEqual(f.run(T0 + 120), [f.bootstrap])
  assert.deepEqual(f.run(T0 + 180), [])
  assert.deepEqual(f.run(T0 + 240), [])
  const line = (state, action) => new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d[+-]\\d{4} state=${state} exit=- action=${action}$`)
  assert.equal(f.log().length, 3, f.log().join('\n'))
  for (const [i, re] of [line('up', 'none'), line('down', 'bootstrap'), line('up', 'none')].entries()) assert.match(f.log()[i], re)
  assert.deepEqual([f.known().state, f.known().since, f.known().down_total, f.known().down_since], ['up', String(T0 + 180), '60', '0'])
  for (const name of ['log', 'state']) assert.equal(statSync(join(f.state, name)).mode & 0o777, 0o644, 'read without sudo, written by root alone')
  assert.equal(statSync(join(f.state, 'lock')).mode & 0o777, 0o600, 'whoever could open it could hold it')
})

test('keeper: a job without a process is started, and the log has its exit code', () => {
  for (const [state, more, exit] of [
    ['not running', '\tlast exit code = 101', '101'],
    ['not running', '\tlast exit code = 78: EX_CONFIG', '78'],
    ['exited', '\tlast terminating signal = Killed: 9', 'signal-9'],
    ['spawn failed', '\tlast exit code = (never exited)\n\tlast exit reason = OS_REASON_CODESIGNING', 'OS_REASON_CODESIGNING'],
  ]) {
    const f = fixture()
    f.set('job', printed(state, more))
    assert.deepEqual(f.run(), [`kickstart ${JOB}`])
    assert.match(f.log()[0], new RegExp(`state=down exit=${exit} action=kickstart$`))
  }
})

test('keeper: starts that do not help come at growing intervals, every second one a fresh load', () => {
  const f = broken()
  const at = []
  const states = []
  // Every minute at first, then the minutes around each expected start (a run in between only finds it too early).
  const minutes = Array.from({ length: 245 }, (_, m) => m).filter((m) => m <= 8 || [15, 31, 63, 123, 183, 243].some((start) => Math.abs(m - start) <= 1))
  for (const minute of minutes) {
    // cron does not start a run at the same second each minute
    const did = f.run(T0 + minute * 60 + (minute % 3))
    if (did.length) at.push([minute, did.map((c) => c.split(' ')[0]).join('+')])
    states.push(f.known().state)
  }
  assert.deepEqual(at, [[0, 'kickstart'], [1, 'bootout+bootstrap'], [3, 'kickstart'], [7, 'bootout+bootstrap'], [15, 'kickstart'], [31, 'bootout+bootstrap'], [63, 'kickstart'], [123, 'bootout+bootstrap'], [183, 'kickstart'], [243, 'bootout+bootstrap']])
  assert.equal(states.indexOf('failing'), 4)
  assert.deepEqual(f.log().map((l) => l.split(' ')[1]), ['state=down', 'state=failing', 'state=failing', 'state=failing'], 'down, failing and one line per alert, not a line per start')
})

test('keeper: a service that starts and dies again keeps its interval; ten steady minutes end it', () => {
  const f = fixture()
  const dead = () => f.set('job', printed('not running', '\tlast exit code = 101'))
  f.works()
  dead()
  assert.equal(f.run(T0).length, 1)
  assert.equal(f.run(T0 + 60).length, 0)
  dead()
  assert.equal(f.run(T0 + 120).length, 2)
  assert.equal(f.run(T0 + 180).length, 0)
  dead()
  assert.equal(f.run(T0 + 240 - 15).length, 0, 'two minutes after the second start, not one')
  assert.equal(f.run(T0 + 240).length, 1)
  for (let m = 5; m <= 15; m++) f.run(T0 + m * 60)
  assert.equal(f.known().fails, '0')
  dead()
  assert.equal(f.run(T0 + 960).length, 1)
  assert.equal(f.known().fails, '1')
})

test('keeper: a service that launchd itself restarts again and again counts as failing, and gets a fresh load', () => {
  const waiting = fixture()
  waiting.set('job', printed('spawn scheduled', '\tlast terminating signal = Killed: 9'))
  assert.deepEqual(waiting.run(T0), [], 'launchd starts it, not the keeper')
  assert.equal(waiting.known().state, 'starting')
  assert.equal(waiting.run(T0 + 60).length, 2)
  for (const m of [3, 4]) waiting.run(T0 + m * 60)
  assert.equal(waiting.known().state, 'failing')
  // Seen alive each time, but never the same process.
  const alive = fixture()
  for (let m = 0; m < 4; m++) {
    alive.set('job', printed('running', `\tpid = ${100 + m}\n\tlast terminating signal = Abort trap: 6`))
    assert.deepEqual(alive.run(T0 + m * 60), [])
  }
  assert.equal(alive.known().fails, '3')
  assert.deepEqual(alive.log().map((l) => l.split('action=')[1]), ['none', 'new-process', 'new-process', 'new-process', 'notify-mac', 'notify-service_down'])
  // The owner's restarts and an upgrade are not crashes.
  const owner = fixture()
  for (const [m, last] of ['terminating signal = Killed: 9', 'terminating signal = Terminated: 15', 'exit code = 0', 'exit code = (never exited)'].entries()) {
    owner.set('job', printed('running', `\tpid = ${100 + m}\n\tlast ${last}`))
    owner.run(T0 + m * 60)
  }
  assert.equal(owner.known().fails, '0')
})

test('keeper: a fresh load that launchd refuses is tried again at once, and once more a minute later', () => {
  const short = patchedKeeper((source) => source.replace(/^LOAD_MAX=10 /m, 'LOAD_MAX=2 '))
  const f = fixture({ from: short })
  f.set('job', printed('not running'))
  f.run(T0)
  f.touch('refuses-once')
  assert.deepEqual(f.run(T0 + 60).map((c) => c.split(' ')[0]), ['bootout', 'bootstrap', 'bootstrap'])
  f.run(T0 + 180)
  f.touch('refuses')
  assert.equal(f.run(T0 + 420).at(-1), f.bootstrap)
  assert.deepEqual(f.failures(), ['bootstrap-failed code=5'], 'one line, not one for each try')
  f.absent()
  rmSync(join(f.stub, 'refuses'))
  assert.deepEqual(f.run(T0 + 480), [f.bootstrap], 'not eight minutes later')
})

test('keeper: a launchctl that refuses is in the log, with the command and its code, also when the state stays the same', () => {
  const fastLoad = patchedKeeper((source) => source.replace(/^LOAD_MAX=10 /m, 'LOAD_MAX=0 '))
  const f = fixture({ from: fastLoad })
  f.absent()
  f.touch('refuses')
  minutes(f, 0, 3)
  assert.deepEqual(f.log().map((l) => l.split(' ').slice(1).join(' ')), ['state=down exit=- action=bootstrap', ...Array(3).fill('state=down exit=- action=bootstrap-failed code=5')])
  const g = broken()
  g.touch('refuses')
  g.run()
  assert.deepEqual(g.failures(), ['kickstart-failed code=5'])
  rmSync(join(g.stub, 'refuses'))
  writeFileSync(join(g.stub, 'bootout.code'), '36')
  g.run(T0 + 60)
  assert.deepEqual(g.failures(), ['kickstart-failed code=5', 'bootout-failed code=36'])
  // One that gives no answer is killed.
  const short = patchedKeeper((source) => source.replace(/^CALL_MAX=20 /m, 'CALL_MAX=2 ').replace(/^LOAD_MAX=10 /m, 'LOAD_MAX=0 '))
  const h = fixture({ from: short })
  h.absent()
  writeFileSync(join(h.root, 'bin/launchctl'), readFileSync(join(h.root, 'bin/launchctl'), 'utf8').replace('case "$1" in\n', '[ "$1" != bootstrap ] || exec sleep 60\ncase "$1" in\n'))
  h.run()
  assert.deepEqual(h.failures(), ['bootstrap-failed code=no-answer'])
  // Also behind a sudo, which hands on no signal from its own process group.
  const k = fixture({ from: short })
  k.absent()
  writeFileSync(join(k.root, 'bin/launchctl'), readFileSync(join(k.root, 'bin/launchctl'), 'utf8').replace('case "$1" in\n', `if [ "$1" = asuser ]; then trap '' TERM; sleep 60 & echo $! > '${k.stub}/behind'; wait; exit; fi\ncase "$1" in\n`))
  k.run()
  assert.deepEqual(k.failures(), ['bootstrap-failed code=no-answer'])
  assert.throws(() => process.kill(Number(k.file('behind')), 0), { code: 'ESRCH' })
})

test('keeper: a plist that is missing, a link or no plain file is not loaded, and the log says so', () => {
  const cases = [
    ['no-file', (f) => rmSync(f.plist)],
    ['no-file', (f) => { rmSync(f.plist); mkdirSync(f.plist) }],
    ['link', (f) => { renameSync(f.plist, `${f.plist}.real`); symlinkSync(`${f.plist}.real`, f.plist) }],
    ['link', (f) => { rmSync(f.plist); symlinkSync('/nonexistent', f.plist) }],
  ]
  for (const [code, spoil] of cases) {
    const f = fixture()
    f.absent()
    spoil(f)
    assert.deepEqual(f.run(), [])
    assert.deepEqual([f.known().state, f.failures()], ['down', [`bootstrap-failed code=${code}`]])
    // A job that is still there is not unloaded for it: launchd would let go of the port, and nothing could load it again.
    const g = broken()
    spoil(g)
    const did = [0, 1, 3, 7].flatMap((m) => g.run(T0 + m * 60))
    assert.deepEqual(did, Array(4).fill(`kickstart ${JOB}`))
    assert.deepEqual(g.failures(), Array(2).fill(`bootstrap-failed code=${code}`))
  }
})

test('keeper: root itself names no file of the service user', () => {
  const code = readFileSync(script, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l))
  const lines = code.filter((l) => /LaunchAgents|\$HOME/.test(l))
  assert.equal(lines.length, 1, lines.join('\n'))
  const at = code.indexOf(lines[0])
  assert.match(code[at - 1], /^ {2}as_user "\$uid" \/bin\/sh -c '$/)
})

test('keeper: a run that is cut off in the middle of a start still counts it', () => {
  const f = fixture()
  f.absent()
  writeFileSync(join(f.root, 'bin/launchctl'), readFileSync(join(f.root, 'bin/launchctl'), 'utf8').replace('case "$1" in\n', 'if [ "$1" = bootstrap ]; then kill -9 $PPID; exit 1; fi\ncase "$1" in\n'))
  assert.notEqual(f.call(['run', 'pblsvc']).status, 0)
  assert.equal(f.known().fails, '1')
})

test('keeper: a deleted record folder is made again', () => {
  for (const verb of [['run', 'pblsvc'], ['hold'], ['release']]) {
    const f = fixture()
    writeFileSync(f.crontab, `${LINE}\n`)
    rmSync(f.state, { recursive: true })
    assert.equal(f.call(verb).status, 0)
    assert.equal(statSync(f.state).mode & 0o777, 0o755)
  }
  // But a run that had begun before an uninstall leaves nothing behind and starts nothing.
  const gone = fixture()
  gone.absent()
  gone.call(['install', 'pblsvc'])
  gone.call(['uninstall'])
  assert.deepEqual(gone.run(), [])
  assert.equal(existsSync(gone.state), false)
})

test('keeper: a service the owner disabled is never touched, and starts at once when enabled', () => {
  for (const word of ['disabled', 'true']) {
    const f = fixture()
    f.absent()
    for (const m of [0, 1, 3, 7]) f.run(T0 + m * 60)
    f.set('disabled', disabledList(word))
    for (const job of [() => f.absent(), () => f.set('job', printed('not running')), () => f.set('job', RUNNING)]) {
      job()
      assert.deepEqual(f.run(T0 + 480), [])
      assert.deepEqual([f.known().state, f.known().down_since, f.known().fails], ['stopped', '0', '0'])
    }
    f.absent()
    f.set('disabled', disabledList(word === 'true' ? 'false' : 'enabled'))
    assert.deepEqual(f.run(T0 + 540), [f.bootstrap])
  }
})

test('keeper: without a login of the service user it starts nothing and says so', () => {
  const f = fixture()
  f.set('disabled', 'Could not find domain for user gui: 502\n', 112)
  f.set('disabled-user', '', 112)
  f.set('job', '', 112)
  assert.deepEqual(f.run(), [])
  assert.match(f.log()[0], /state=no-session exit=- action=none$/)
  // Logged out between the two questions.
  f.set('disabled', disabledList())
  assert.deepEqual(f.run(T0 + 60), [])
  assert.equal(f.known().state, 'no-session')
  // Stopped on purpose is not a missing login.
  f.set('disabled', '', 112)
  f.set('disabled-user', disabledList('disabled'))
  assert.deepEqual(f.run(T0 + 120), [])
  assert.equal(f.known().state, 'stopped')
  // Neither is one that was, when nothing answers after a reboot. A clear no ends it.
  f.set('disabled-user', '', 112)
  f.run(T0 + 180)
  assert.deepEqual([f.known().state, f.known().down_since], ['stopped', '0'])
  f.set('disabled-user', disabledList())
  f.run(T0 + 240)
  assert.equal(f.known().state, 'no-session')
})

test('keeper: an answer it does not know starts and stops nothing', () => {
  const cases = [
    (f) => f.set('job', '', 1),
    (f) => f.set('job', '', 5),
    (f) => f.set('job', ''),
    (f) => f.set('job', printed('contemplating')),
    (f) => f.set('job', `${printed('not running')}${printed('not running')}`),
    (f) => f.set('job', 'state = not running\n'),
    (f) => { f.absent(); f.set('disabled', 'Could not print cache\n', 1) },
    (f) => { f.absent(); f.set('disabled', '') },
    (f) => { f.absent(); f.set('disabled', disabledList('perhaps')) },
  ]
  for (const [i, arrange] of cases.entries()) {
    const f = fixture()
    arrange(f)
    assert.deepEqual(f.run(), [], `case ${i}`)
    assert.equal(f.known().state, 'unknown', `case ${i}`)
  }
  const none = fixture()
  none.absent()
  none.set('disabled', '\n\tdisabled services = (no disabled services)\n')
  assert.equal(none.run().length, 1, 'an empty list is an answer')
  const soon = fixture()
  soon.set('job', printed('spawn scheduled'))
  assert.deepEqual(soon.run(), [])
  assert.equal(soon.known().state, 'starting')
})

test('keeper: install and uninstall preserve comments and other cron jobs that mention the script path', () => {
  const f = fixture()
  const libScript = '/usr/local/lib/pbl/pbl-keeper.sh'
  const kept = [
    `# installed ${libScript} by hand`,
    `0 3 * * * root /usr/bin/stat ${libScript} >/dev/null 2>&1`,
    `* * * * * root /usr/bin/env -i /bin/bash -p ${libScript}.bak run pblsvc >/dev/null 2>&1`,
  ].join('\n') + '\n'
  writeFileSync(f.crontab, kept)
  assert.equal(f.call(['install', 'pblsvc']).status, 0)
  assert.equal(readFileSync(f.crontab, 'utf8'), `${kept}${LINE}\n`)
  assert.equal(f.call(['uninstall']).status, 0)
  assert.equal(readFileSync(f.crontab, 'utf8'), kept)
})

test('keeper: its own line with a space left at the end is still its own', () => {
  const f = fixture()
  writeFileSync(f.crontab, `${LINE} \n`)
  assert.equal(f.call(['install', 'pblsvc']).status, 0)
  assert.equal(readFileSync(f.crontab, 'utf8'), `${LINE}\n`)
})

})
