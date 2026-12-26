// ops/pbl-keeper.sh against a stand-in launchctl in a temp root. No test touches the real launchd, cron or /etc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('pbl-keeper.sh', import.meta.url))
const JOB = 'gui/502/local.pbl.gateway'
const T0 = 1_800_000_000
const LINE = '* * * * * root /usr/bin/env -i /bin/bash -p /usr/local/lib/pbl/pbl-keeper.sh run pblsvc >/dev/null 2>&1'
/** What launchctl print shows of a job, with the nested fields that look like the job's own. */
const printed = (state, more = '') => `${JOB} = {\n\tactive count = 1\n\tstate = ${state}\n${more}\n\tsockets = {\n\t\t"Listeners" = {\n\t\t\tstate = active\n\t\t\tpid = 77\n\t\t}\n\t}\n}\n`
const RUNNING = printed('running', '\tpid = 4242\n\tlast exit code = (never exited)')
const disabledList = (word) => `\n\tdisabled services = {\n\t\t"com.example.other" => disabled\n${word ? `\t\t"local.pbl.gateway" => ${word}\n` : ''}\t}\n`

function fixture({ from = script } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pbl-keeper-'))
  const [bin, etc, lib, state, stub] = ['bin', 'etc', 'usr/local/lib/pbl', 'var/db/pbl-keeper', 'stub'].map((d) => join(root, d))
  for (const d of [bin, etc, lib, state, stub]) mkdirSync(d, { recursive: true })
  const put = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  put('id', 'echo 502')
  // Who is at the screen: the file `console`, or the owner's account.
  put('stat', `cat '${stub}/console' 2>/dev/null || echo 501`)
  // print and print-disabled answer from files: NAME is the text and NAME.code the exit code. A start works when the
  // file `starts` is there.
  put('launchctl', `echo "$*" >> '${stub}/calls'
[ ! -e '${stub}/slow' ] || sleep 0.5
answer() { [ ! -e "${stub}/$1" ] || cat "${stub}/$1"; [ ! -e "${stub}/$1.code" ] || exit "$(cat "${stub}/$1.code")"; exit 0; }
case "$1" in
  asuser) echo "$*" >> '${stub}/alerts'
    [ ! -e '${stub}/alert-fails' ] || exit 2
    while [ -e '${stub}/alert-waits' ]; do sleep 0.05; done
    [ ! -e '${stub}/alert-hangs' ] || exec sleep 30 ;;
  print-disabled) case "$2" in gui/*) answer disabled ;; *) answer disabled-user ;; esac ;;
  print) answer job ;;
  bootstrap|kickstart) [ ! -e '${stub}/refuses' ] || exit 5; [ ! -e '${stub}/refuses-once' ] || { rm '${stub}/refuses-once'; exit 5; }
    [ -e '${stub}/starts' ] || exit 0; cp '${stub}/starts' '${stub}/job'; rm -f '${stub}/job.code' ;;
esac`)
  if (process.platform !== 'darwin') put('lockf', `[ "$3" != 0 ] || exec flock -n "$4"\nexec flock -w "$3" "$4"`)
  const file = (name) => (existsSync(join(stub, name)) ? readFileSync(join(stub, name), 'utf8') : '')
  const set = (name, text, code = 0) => { writeFileSync(join(stub, name), text); writeFileSync(join(stub, `${name}.code`), String(code)) }
  const args = (now, verb) => [from, '--test-root', root, '--now', String(now), ...verb]
  const f = {
    root, state, stub, crontab: join(etc, 'crontab'), set,
    works: () => writeFileSync(join(stub, 'starts'), RUNNING),
    touch: (name) => writeFileSync(join(stub, name), ''),
    absent: () => set('job', 'Could not find service\n', 113),
    call: (verb, now = T0, env = process.env) => spawnSync('/bin/bash', ['-p', ...args(now, verb)], { encoding: 'utf8', env }),
    start: (verb, now = T0) => new Promise((done) => { spawn('/bin/bash', ['-p', ...args(now, verb)]).on('close', done) }),
    /** One run; returns what it did to launchd (not what it asked). */
    run: (now = T0) => {
      rmSync(join(stub, 'calls'), { force: true })
      const r = f.call(['run', 'pblsvc'], now)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout + r.stderr, '', 'cron would mail any output')
      return f.did()
    },
    did: () => file('calls').split('\n').filter((c) => /^(bootstrap|bootout|kickstart|enable|disable)/.test(c)),
    alerts: () => file('alerts').split('\n').filter(Boolean),
    notes: () => f.log().map((l) => l.split(' action=')[1]).filter((a) => a.startsWith('notify-')),
    log: () => (existsSync(join(state, 'log')) ? readFileSync(join(state, 'log'), 'utf8').trimEnd().split('\n') : []),
    known: () => Object.fromEntries(readFileSync(join(state, 'state'), 'utf8').trimEnd().split('\n').map((l) => l.split('='))),
    bootstrap: `bootstrap gui/502 ${join(lib, 'local.pbl.gateway.plist')}`,
  }
  set('disabled', disabledList())
  set('disabled-user', disabledList())
  set('job', RUNNING)
  return f
}

describe('ops/pbl-keeper.sh', { concurrency: 4 }, () => {
test('keeper: shell syntax is valid and shellcheck is clean', () => {
  const r = spawnSync('shellcheck', [script], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout)
})

test('keeper: a job that is gone is loaded from the root-owned plist, once, and each change is one line', () => {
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
  assert.deepEqual([f.known().state, f.known().recovered, f.known().outage, f.known().down_since], ['up', String(T0 + 180), '60', '0'])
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
  const f = fixture()
  f.set('job', printed('not running', '\tlast exit code = 2'))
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
  assert.equal(alive.log().length, 4)
  // The owner's restarts and an upgrade are not crashes.
  const owner = fixture()
  for (const [m, last] of ['terminating signal = Killed: 9', 'terminating signal = Terminated: 15', 'exit code = 0', 'exit code = (never exited)'].entries()) {
    owner.set('job', printed('running', `\tpid = ${100 + m}\n\tlast ${last}`))
    owner.run(T0 + m * 60)
  }
  assert.equal(owner.known().fails, '0')
})

test('keeper: a fresh load that launchd refuses is tried again at once, and once more a minute later', () => {
  const f = fixture()
  f.set('job', printed('not running'))
  f.run(T0)
  f.touch('refuses-once')
  assert.deepEqual(f.run(T0 + 60).map((c) => c.split(' ')[0]), ['bootout', 'bootstrap', 'bootstrap'])
  f.run(T0 + 180)
  f.touch('refuses')
  assert.equal(f.run(T0 + 420).at(-1), f.bootstrap)
  f.absent()
  rmSync(join(f.stub, 'refuses'))
  assert.deepEqual(f.run(T0 + 480), [f.bootstrap], 'not eight minutes later')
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

test('keeper: a launchctl that hangs is given up, and the next run is not blocked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-keeper-short-'))
  const short = join(dir, 'pbl-keeper.sh')
  writeFileSync(short, readFileSync(script, 'utf8').replace(/^CALL_MAX=20 /m, 'CALL_MAX=0 '))
  const f = fixture({ from: short })
  f.absent()
  f.touch('slow')
  assert.deepEqual(f.run(), [])
  assert.equal(f.known().state, 'unknown')
})

test('keeper: two runs at once start the service once', async () => {
  const f = fixture()
  f.absent()
  f.touch('slow')
  const codes = await Promise.all([1, 2, 3].map(() => f.start(['run', 'pblsvc'])))
  assert.deepEqual(codes, [0, 0, 0])
  assert.deepEqual(f.did(), [f.bootstrap])
})

test('keeper: a hold waits for the run at work, keeps the service alone, and ends by release or by itself', async () => {
  const f = fixture()
  f.absent()
  f.touch('slow')
  const working = f.start(['run', 'pblsvc'])
  while (!existsSync(join(f.stub, 'calls'))) await new Promise((r) => setTimeout(r, 20))
  assert.equal(await f.start(['hold']), 0)
  assert.deepEqual(f.did(), [f.bootstrap], 'the run had ended when hold returned')
  await working
  rmSync(join(f.stub, 'slow'))
  assert.deepEqual(f.run(T0 + 300), [])
  assert.equal(f.call(['release'], T0 + 301).status, 0)
  assert.deepEqual(f.run(T0 + 302), [f.bootstrap], 'earlier failures do not delay it')
  // Killed upgrades: the hold is over by itself, also when the clock went back or the file is damaged.
  f.call(['hold'], T0 + 400)
  assert.deepEqual(f.run(T0 + 370), [], 'a clock that is corrected a little does not end it')
  utimesSync(join(f.state, 'state'), 1, 1)
  assert.deepEqual(f.run(T0 + 999), [])
  assert.ok(statSync(join(f.state, 'state')).mtimeMs > 1e6, 'a held keeper still shows that it lives')
  assert.equal(f.run(T0 + 1000).length, 1)
  for (const text of ['', 'x\n', `${T0 + 99999}\n`, '9'.repeat(30)]) {
    f.call(['release'], T0 + 1000)
    writeFileSync(join(f.state, 'hold'), text)
    assert.equal(f.run(T0 + 1000).length, 1, JSON.stringify(text))
  }
})

test('keeper: a damaged state file is a fresh start, and is never run as code', () => {
  const f = fixture()
  f.absent()
  writeFileSync(join(f.state, 'state'), `state=$(touch ${f.root}/ran)\nfails=$(touch ${f.root}/ran)\nnext=08\nup_since=${'9'.repeat(40)}\n`)
  assert.equal(f.run().length, 1)
  assert.equal(existsSync(join(f.root, 'ran')), false)
})

test('keeper: the log does not grow without end', () => {
  const f = fixture()
  writeFileSync(join(f.state, 'log'), 'an older line of the log, long enough\n'.repeat(3000))
  f.run()
  assert.equal(f.log().length, 400)
  assert.match(f.log().at(-1), /state=up/)
})

test('keeper: nothing in the environment changes what it runs', () => {
  const f = fixture()
  const trap = join(f.root, 'trap.sh')
  writeFileSync(trap, `touch '${f.root}/ran'\n`)
  // Through the first line of the file, as sudo runs it.
  const r = spawnSync(script, ['--test-root', f.root, 'run', 'pblsvc'], { encoding: 'utf8', env: { ...process.env, BASH_ENV: trap, ENV: trap, SHELLOPTS: 'xtrace', PATH: '/nonexistent', 'BASH_FUNC_date%%': `() { touch '${f.root}/ran'; }` } })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(join(f.root, 'ran')), false)
  assert.equal(f.known().state, 'up')
})

test('keeper: only a normal user of this Mac, and root to run it', () => {
  const f = fixture()
  for (const uid of ['0', '88', '', 'x']) {
    writeFileSync(join(f.root, 'bin/id'), `#!/bin/sh\necho '${uid}'\n`)
    assert.equal(f.call(['run', 'pblsvc']).status, 1, uid)
  }
  assert.equal(existsSync(join(f.state, 'state')), false)
  if (process.getuid() !== 0) assert.match(spawnSync(script, ['hold'], { encoding: 'utf8' }).stderr, /run as root/)
})

const MAC = (text) => `asuser 501 /usr/bin/sudo -n -H -u #501 /usr/bin/osascript -e display notification "${text}" with title "Portfolio Backtest Lab"`
const DOWN = MAC('서비스가 꺼져 있습니다')
const LOGIN = MAC('서비스가 꺼져 있습니다. 서비스 사용자로 로그인해 주세요')
const phone = (f, kind) => `asuser 502 /usr/bin/sudo -n -H -u #502 ${join(f.root, 'usr/local/lib/pbl/pbl-gateway')} --notify ${kind}`
const broken = () => { const f = fixture(); f.set('job', printed('not running', '\tlast exit code = 2')); return f }
const minutes = (f, from, to) => { for (let m = from; m <= to; m++) f.run(T0 + m * 60) }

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
  assert.deepEqual([f.known().told_mac, f.known().told_phone, f.known().gone], ['0', '0', '0'])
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
  assert.deepEqual([f.alerts(), f.known().told_mac], [[], '0'])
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
    assert.deepEqual([f.known().down_since, f.known().told_phone, f.known().gone], ['0', '0', '0'])
    if (end === 'release') f.call(['release'], T0 + 29 * 60)
    f.set('job', RUNNING)
    minutes(f, 36, 40)
    assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')], end)
  }
})

test('keeper: an alert that is still on its way holds no lock, and one that fails stops no start', async () => {
  const f = broken()
  f.touch('alert-waits')
  minutes(f, 0, 3)
  const sending = f.start(['run', 'pblsvc'], T0 + 4 * 60)
  while (!existsSync(join(f.stub, 'alerts'))) await new Promise((r) => setTimeout(r, 20))
  // An upgrade takes the lock while the alert waits.
  assert.equal(f.call(['hold'], T0 + 4 * 60 + 1).status, 0)
  assert.equal(f.alerts().length, 1, 'the first alert is still waiting')
  rmSync(join(f.stub, 'alert-waits'))
  assert.equal(await sending, 0)
  f.call(['release'], T0 + 5 * 60)
  f.touch('alert-fails')
  assert.ok(f.run(T0 + 5 * 60).length > 0, 'it still starts')
})

test('keeper: an alert that did not arrive leaves a line in the log', () => {
  const f = broken()
  f.touch('alert-fails')
  minutes(f, 0, 5)
  assert.deepEqual(f.notes(), ['notify-mac', 'notify-service_down', 'notify-mac-failed', 'notify-service_down-failed'])
  assert.equal(f.alerts().length, 2, 'and is not sent again')
})

test('keeper: an alert that hangs is given up, and the next one is still sent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-keeper-short-'))
  const short = join(dir, 'pbl-keeper.sh')
  writeFileSync(short, readFileSync(script, 'utf8').replace(/^NOTIFY_MAX=60 /m, 'NOTIFY_MAX=1 '))
  const f = fixture({ from: short })
  f.set('job', printed('not running', '\tlast exit code = 2'))
  minutes(f, 0, 3)
  f.touch('alert-hangs')
  f.run(T0 + 4 * 60)
  assert.equal(f.alerts().length, 2)
})

test('keeper: a run cut off during an alert does not send it again', () => {
  const f = broken()
  minutes(f, 0, 3)
  writeFileSync(join(f.root, 'bin/launchctl'), readFileSync(join(f.root, 'bin/launchctl'), 'utf8').replace('case "$1" in\n', 'if [ "$1" = asuser ]; then echo "$*" >> "' + f.stub + '/alerts"; kill -9 $PPID; exit 1; fi\ncase "$1" in\n'))
  f.call(['run', 'pblsvc'], T0 + 4 * 60)
  const sent = f.alerts().length
  f.call(['run', 'pblsvc'], T0 + 5 * 60)
  assert.equal(f.alerts().length, sent)
  assert.equal(f.known().told_phone, '1')
})

test('keeper: a state file of the keeper before the alerts is read as it is', () => {
  const f = fixture()
  f.set('job', printed('not running', '\tlast exit code = 2'))
  writeFileSync(join(f.state, 'state'), `state=failing\nsince=${T0}\nexit=2\npid=0\nup_since=0\ndown_since=${T0 - 7200}\nfails=8\nnext=0\nrecovered=0\noutage=0\n`)
  assert.equal(f.run(T0).length, 1)
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
  // The start comes first.
  const calls = readFileSync(join(f.stub, 'calls'), 'utf8')
  assert.ok(calls.indexOf('kickstart ') < calls.indexOf('asuser '), calls)
})

test('keeper: the crontab keeps every other line, gets one line, and loses only that', () => {
  const others = '# mine\nMAILTO=""\nSHELL=/bin/zsh\n5 0 * * *\troot  /usr/bin/true  \n'
  for (const [before, after] of [[others, others], [others.trimEnd(), `${others.trimEnd()}\n`], [null, null]]) {
    const f = fixture()
    if (before !== null) writeFileSync(f.crontab, before)
    for (let i = 0; i < 2; i++) assert.equal(f.call(['install', 'pblsvc']).status, 0)
    assert.equal(readFileSync(f.crontab, 'utf8'), `${after ?? ''}${LINE}\n`)
    assert.equal(statSync(f.crontab).mode & 0o777, 0o644)
    // Another service user replaces the line.
    f.call(['install', 'other'])
    assert.equal(readFileSync(f.crontab, 'utf8'), `${after ?? ''}${LINE.replace('pblsvc', 'other')}\n`)
    for (let i = 0; i < 2; i++) assert.equal(f.call(['uninstall']).status, 0)
    if (after === null) assert.equal(existsSync(f.crontab), false)
    else assert.equal(readFileSync(f.crontab, 'utf8'), after)
    assert.equal(existsSync(f.state), false)
  }
})

test('keeper: a crontab it should not write is refused, and one that only root reads stays so', () => {
  const f = fixture()
  writeFileSync(join(f.root, 'elsewhere'), 'x\n')
  symlinkSync(join(f.root, 'elsewhere'), f.crontab)
  const r = f.call(['install', 'pblsvc'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /symbolic link/)
  assert.equal(readFileSync(join(f.root, 'elsewhere'), 'utf8'), 'x\n')
  const g = fixture()
  writeFileSync(g.crontab, '# x\n', { mode: 0o600 })
  g.call(['install', 'pblsvc'])
  assert.equal(statSync(g.crontab).mode & 0o777, 0o600)
  for (const bad of ['', '-x', 'a b', 'a;b', 'A']) assert.equal(g.call(['install', bad]).status, 1, bad)
})

test('keeper: a crontab it cannot read whole is left as it is', () => {
  for (const [verb, fails] of [[['install', 'other'], '*"== 0"*'], [['uninstall'], '*"== 0"*'], [['uninstall'], '*']]) {
    const f = fixture()
    const text = `# mine\n${LINE}\n`
    writeFileSync(f.crontab, text)
    writeFileSync(join(f.root, 'bin/awk'), '#!/bin/sh\ncase "$*" in ' + fails + ') exit 2 ;; esac\nexec /usr/bin/awk "$@"\n', { mode: 0o755 })
    assert.equal(f.call(verb).status, 1)
    assert.equal(readFileSync(f.crontab, 'utf8'), text)
  }
})

test('keeper: wrong usage changes nothing', () => {
  const f = fixture()
  for (const verb of [[], ['run'], ['hold', 'x'], ['status']]) {
    const r = f.call(verb)
    assert.equal(r.status, 2)
    assert.match(r.stderr, /^pbl-keeper\.sh run USER/)
  }
})
})
