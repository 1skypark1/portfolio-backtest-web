// ops/pbl-keeper.sh against a stand-in launchctl in a temp root. No test touches the real launchd, cron or /etc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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
  const [bin, etc, state, stub, agents] = ['bin', 'etc', 'var/db/pbl-keeper', 'stub', 'home/Library/LaunchAgents'].map((d) => join(root, d))
  for (const d of [bin, etc, state, stub, agents]) mkdirSync(d, { recursive: true })
  const plist = join(agents, 'local.pbl.gateway.plist')
  writeFileSync(plist, 'x')
  const put = (name, body) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  put('id', 'echo 502')
  // Who is at the screen: the file `console`, or the owner's account.
  put('stat', `cat '${stub}/console' 2>/dev/null || echo 501`)
  // print and print-disabled answer from files: NAME is the text and NAME.code the exit code. A start works when the
  // file `starts` is there. Like the real one (#200) it refuses a file in /usr/local/lib/pbl with 5. What asuser runs is run,
  // with that user's home, and says whose it is; only the alerts are not. A window stays open when the file `window` is there.
  put('launchctl', `echo "$*\${AS:+ as $AS}" >> '${stub}/calls'
[ ! -e '${stub}/slow' ] || sleep 0.5
answer() { [ ! -e "${stub}/$1" ] || cat "${stub}/$1"; [ ! -e "${stub}/$1.code" ] || exit "$(cat "${stub}/$1.code")"; exit 0; }
case "$1" in
  asuser)
    case "$*" in *' /usr/bin/osascript '*|*' --notify '*) ;; *) export AS="$2" HOME='${root}/home'; shift 7; exec "$@" ;; esac
    echo "$*" >> '${stub}/alerts'
    case "$*" in *' /usr/bin/osascript '*) [ ! -e '${stub}/window' ] || { echo $$ >> '${stub}/windows'; exec sleep 60; } ;; esac
    [ ! -e '${stub}/during' ] || . '${stub}/during'
    [ ! -e '${stub}/alert-fails' ] || exit 2
    [ ! -e '${stub}/alert-hangs' ] || exec sleep 30 ;;
  print-disabled) case "$2" in gui/*) answer disabled ;; *) answer disabled-user ;; esac ;;
  print) answer job ;;
  bootstrap|kickstart|bootout)
    case "$*" in *' ${root}/usr/local/lib/pbl/'*) exit 5 ;; esac
    [ "$1" != bootout ] || exit "$(cat '${stub}/bootout.code' 2>/dev/null || echo 0)"
    [ ! -e '${stub}/refuses' ] || exit 5; [ ! -e '${stub}/refuses-once' ] || { rm '${stub}/refuses-once'; exit 5; }
    [ -e '${stub}/starts' ] || exit 0; cp '${stub}/starts' '${stub}/job'; rm -f '${stub}/job.code' ;;
esac`)
  // The service user's gateway in the process table: its pid in the file `process`, no such process without it.
  put('pgrep', `echo "$*" >> '${stub}/asked'
[ ! -e '${stub}/process.code' ] || [ "$(cat '${stub}/process.code')" = 0 ] || exit "$(cat '${stub}/process.code')"
cat '${stub}/process' 2>/dev/null`)
  // Closes the windows that are open, and keeps what it was asked for.
  put('pkill', `echo "$*" >> '${stub}/closed'\n[ ! -e '${stub}/windows' ] || { kill $(cat '${stub}/windows'); rm '${stub}/windows'; } 2>/dev/null`)
  // While the verb test-alerts waits, which it does by the second: cron, in the file \`cron\`.
  put('sleep', `[ "$1" != 1 ] || [ ! -e '${stub}/cron' ] || . '${stub}/cron'\nexec /bin/sleep "$@"`)
  if (process.platform !== 'darwin') put('lockf', `[ "$3" != 0 ] || exec flock -n "$4"\nexec flock -w "$3" "$4"`)
  const file = (name) => (existsSync(join(stub, name)) ? readFileSync(join(stub, name), 'utf8') : '')
  const set = (name, text, code = 0) => { writeFileSync(join(stub, name), text); writeFileSync(join(stub, `${name}.code`), String(code)) }
  const args = (now, verb) => [from, '--test-root', root, '--now', String(now), ...verb]
  const f = {
    root, state, stub, plist, script: from, crontab: join(etc, 'crontab'), set, file,
    works: () => writeFileSync(join(stub, 'starts'), RUNNING),
    touch: (name) => writeFileSync(join(stub, name), ''),
    absent: () => set('job', 'Could not find service\n', 113),
    call: (verb, now = T0, env = process.env) => spawnSync('/bin/bash', ['-p', ...args(now, verb)], { encoding: 'utf8', env }),
    start: (verb, now = T0) => new Promise((done) => { spawn('/bin/bash', ['-p', ...args(now, verb)]).on('close', done) }),
    /** What happens in the middle of the next alert, or while test-alerts waits: \`lines\` in a shell, once. */
    inside: (hook, lines) => writeFileSync(join(stub, hook), [`rm '${stub}/${hook}'`, ...lines, ''].join('\n')),
    /** The shell line for a call of the keeper. */
    line: (verb, now) => ['/bin/bash', '-p', ...args(now, verb)].map((a) => `'${a}'`).join(' '),
    /** One run; returns what it did to launchd (not what it asked). */
    run: (now = T0) => {
      rmSync(join(stub, 'calls'), { force: true })
      const r = f.call(['run', 'pblsvc'], now)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout + r.stderr, '', 'cron would mail any output')
      return f.did()
    },
    did: () => file('calls').split('\n').filter((c) => /^(bootstrap|bootout|kickstart|enable|disable)/.test(c)),
    alerts: () => file('alerts').replace(/\d+월 \d+일 \d\d:\d\d/g, 'TIME').split('\n').filter(Boolean),
    /** One run that cannot save the state: it does what it can and says so. */
    blind: (now) => {
      rmSync(join(stub, 'calls'), { force: true })
      const before = f.alerts().length
      const r = f.call(['run', 'pblsvc'], now)
      assert.equal(r.status, 1)
      assert.match(r.stderr, /could not write the state/)
      return [...f.did().map((c) => c.split(' ')[0]), ...f.alerts().slice(before)]
    },
    notes: () => f.log().map((l) => l.split(' action=')[1]).filter((a) => a.startsWith('notify-')),
    failures: () => f.log().map((l) => l.split(' action=')[1]).filter((a) => a.includes(' code=')),
    log: () => (existsSync(join(state, 'log')) ? readFileSync(join(state, 'log'), 'utf8').trimEnd().split('\n') : []),
    known: () => Object.fromEntries(readFileSync(join(state, 'state'), 'utf8').trimEnd().split('\n').map((l) => l.split('='))),
    bootstrap: `bootstrap gui/502 ${plist} as 502`,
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
  const f = fixture()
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
  const f = fixture()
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
  const dir = mkdtempSync(join(tmpdir(), 'pbl-keeper-short-'))
  const short = join(dir, 'pbl-keeper.sh')
  writeFileSync(short, readFileSync(script, 'utf8').replace(/^CALL_MAX=20 /m, 'CALL_MAX=2 '))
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

const MAC = (text, which = 'service') => `asuser 501 /usr/bin/sudo -n -H -u #501 /usr/bin/osascript -e -- pbl-keeper ${which} -e display alert "Portfolio Backtest Lab" message "${text}" buttons {"확인"} default button 1 giving up after 259200`
const DOWN = MAC('TIME에 보니 서비스가 제대로 돌지 않았습니다. 그 뒤에 되살아났을 수 있습니다. 런북 7절 「서비스가 꺼졌을 때」에서 지금 상태를 확인해 주세요.')
const LOGIN = MAC('TIME에 보니 서비스 사용자가 로그인되어 있지 않아 서비스가 꺼져 있었습니다. 아직 로그인하지 않았으면 로그인해 주세요.')
const TEST = MAC('시험 알림입니다. 확인을 누르면 닫힙니다.', 'test')
const phone = (f, kind) => `asuser 502 /usr/bin/sudo -n -H -u #502 ${join(f.root, 'usr/local/lib/pbl/pbl-gateway')} --notify ${kind}`
const broken = () => { const f = fixture(); f.set('job', printed('not running', '\tlast exit code = 2')); return f }
const minutes = (f, from, to, step = 1) => { for (let m = from; m <= to; m += step) f.run(T0 + m * 60) }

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

test('keeper: an alert that hangs is given up, and the next one is still sent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-keeper-short-'))
  const short = join(dir, 'pbl-keeper.sh')
  writeFileSync(short, readFileSync(script, 'utf8').replace(/^NOTIFY_MAX=60 /m, 'NOTIFY_MAX=1 ').replace(/^WINDOW_WAIT=10 /m, 'WINDOW_WAIT=1 '))
  const f = fixture({ from: short })
  f.set('job', printed('not running', '\tlast exit code = 2'))
  minutes(f, 0, 3)
  f.touch('alert-hangs')
  f.run(T0 + 4 * 60)
  assert.equal(f.alerts().length, 2)
  // No answer of the push counts as a failure. The Mac's window has no answer until somebody closes it.
  rmSync(join(f.stub, 'alert-hangs'))
  minutes(f, 5, 20)
  assert.deepEqual(f.alerts().slice(2), [phone(f, 'service_down')])
})

test('keeper: a window nobody answers holds up nothing, and there is never more than one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pbl-keeper-short-'))
  const short = join(dir, 'pbl-keeper.sh')
  writeFileSync(short, readFileSync(script, 'utf8').replace(/^WINDOW_WAIT=10 /m, 'WINDOW_WAIT=1 '))
  const f = fixture({ from: short })
  const open = () => f.file('windows').split('\n').filter(Boolean).map(Number)
  const lives = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  const logout = () => { f.set('disabled', '', 112); f.set('disabled-user', disabledList()) }
  f.set('job', printed('not running', '\tlast exit code = 2'))
  f.touch('window')
  try {
    minutes(f, 0, 4)
    const [first] = open()
    assert.ok(lives(first))
    assert.equal(f.run(T0 + 7 * 60).length, 2, 'the next runs start the service')
    assert.equal(f.call(['hold'], T0 + 8 * 60).status, 0)
    f.call(['release'], T0 + 9 * 60)
    assert.deepEqual([open(), lives(first)], [[first], true], 'and leave the window alone')
    // The next outage, and then another word in the same one.
    minutes(f, 9, 13)
    const [second, ...rest] = open()
    assert.deepEqual([rest, lives(second), lives(first)], [[], true, false])
    logout()
    minutes(f, 14, 20)
    const [third, ...more] = open()
    assert.deepEqual([more, lives(third), lives(second)], [[], true, false])
    assert.equal(f.alerts().at(-1), LOGIN)
    // The stand-in closes whatever is open; the real one what these words match.
    const shown = f.alerts().filter((a) => a.includes('osascript')).map((a) => a.replace(/^.*#501 /, ''))
    for (const args of shown) assert.match(args, new RegExp(f.file('closed').split('\n')[0].replace(/^-f /, '')))
    assert.doesNotMatch(TEST.replace(/^.*#501 /, ''), new RegExp(f.file('closed').split('\n')[0].replace(/^-f /, '')))
    assert.deepEqual(f.notes().filter((n) => n.endsWith('-failed')), [], 'an open window is no failure')
    // A test does not take the place of a real one.
    writeFileSync(join(f.state, 'test-asked'), `${T0 + 21 * 60}\n`)
    f.run(T0 + 21 * 60)
    assert.deepEqual(f.file('closed').split('\n'), [...Array(3).fill('service'), 'test'].map((w) => `-f ^/usr/bin/osascript -e -- pbl-keeper ${w} `).concat(''))
  } finally {
    for (const pid of open()) if (lives(pid)) process.kill(pid)
  }
})

test('keeper: the script for each window compiles', { skip: process.platform !== 'darwin' }, () => {
  const f = broken()
  minutes(f, 0, 4)
  const asked = fixture()
  asking(asked, T0)
  const scripts = [...f.alerts(), ...asked.alerts()].filter((a) => a.includes('osascript')).map((a) => a.split(/ -e /).slice(1))
  assert.equal(scripts.length, 2)
  for (const lines of scripts) {
    const r = spawnSync('osacompile', ['-o', join(f.root, 'x.scpt'), ...lines.flatMap((l) => ['-e', l])], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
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
  const old = `since=${T0}\nexit=2\npid=0\nup_since=0\ndown_since=${T0 - 7200}\nfails=8\nnext=0\nrecovered=0\noutage=0\n`
  writeFileSync(join(f.state, 'state'), `state=failing\n${old}`)
  assert.equal(f.run(T0).length, 1)
  assert.deepEqual(f.alerts(), [DOWN, phone(f, 'service_down')])
  // The start comes first.
  const calls = readFileSync(join(f.stub, 'calls'), 'utf8')
  assert.ok(calls.indexOf('kickstart ') < calls.indexOf('asuser '), calls)
  // The first one with alerts: what it told is not told again, and the time down it had added up still counts.
  const g = broken()
  writeFileSync(join(g.state, 'state'), `state=failing\n${old}told_mac=1\ntold_phone=1\ngone=1700\n`)
  g.run(T0)
  assert.deepEqual([g.alerts(), g.known().down_total, g.known().gone], [[], '1700', undefined])
})

/** The verb test-alerts, with cron's runs at these times while it waits: its exit status and what it prints. */
const asking = (f, ...times) => {
  f.inside('cron', [`[ ! -e '${f.stub}/alerts' ] || touch '${f.stub}/early'`, ...times.map((t) => f.line(['run', 'pblsvc'], t))])
  const r = f.call(['test-alerts'])
  assert.equal(existsSync(join(f.stub, 'early')), false, 'it sends nothing itself')
  return [r.status, r.stdout]
}

test('keeper: test alerts go out once, from the run that cron starts, and count for nothing', () => {
  const f = fixture()
  f.run(T0 - 60)
  const before = f.known()
  assert.deepEqual(asking(f, T0, T0 + 60), [0, 'mac=sent phone=sent\n'])
  assert.deepEqual(f.alerts(), [TEST, phone(f, 'service_back')])
  assert.deepEqual(f.known(), before)
  assert.deepEqual(f.log().slice(1).map((l) => l.split('action=')[1]), ['test-mac-sent', 'test-phone-sent'])
  assert.equal(existsSync(join(f.state, 'test-asked')), false)
  // In an outage the real alerts still go out, and once.
  const g = broken()
  minutes(g, -4, -1)
  asking(g, T0, T0 + 60)
  assert.deepEqual(g.alerts(), [DOWN, phone(g, 'service_down'), TEST, phone(g, 'service_back')])
})

test('keeper: a test alert that fails is said and not repeated; an old request and one without cron send nothing', () => {
  const f = fixture()
  f.touch('alert-fails')
  assert.deepEqual(asking(f, T0), [0, 'mac=failed phone=failed\n'])
  minutes(f, 1, 10)
  assert.equal(f.alerts().length, 2)
  const login = fixture()
  login.set('console', '0')
  assert.deepEqual(asking(login, T0), [0, 'mac=nobody phone=sent\n'])
  for (const asked of [`${T0 - 301}\n`, `${T0 + 999}\n`, '', 'x\n', '9'.repeat(30)]) {
    const old = fixture()
    writeFileSync(join(old.state, 'test-asked'), asked)
    old.run(T0)
    assert.deepEqual([old.alerts(), existsSync(join(old.state, 'test-asked'))], [[], false], asked)
  }
  const dir = mkdtempSync(join(tmpdir(), 'pbl-keeper-short-'))
  const short = join(dir, 'pbl-keeper.sh')
  writeFileSync(short, readFileSync(script, 'utf8').replace(/^TEST_WAIT=300 /m, 'TEST_WAIT=1 '))
  const none = fixture({ from: short })
  const r = none.call(['test-alerts'])
  assert.equal(r.status, 1, 'not 2, which says that a keeper does not know the verb')
  assert.match(r.stderr, /no answer/)
  assert.equal(existsSync(join(none.state, 'test-asked')), false, 'no alert comes later')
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
