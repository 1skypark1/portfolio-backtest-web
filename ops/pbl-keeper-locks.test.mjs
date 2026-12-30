// ops/pbl-keeper.sh against a stand-in launchctl in a temp root. No test touches the real launchd, cron or /etc.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOWN, JOB, LINE, LOGIN, MAC, RUNNING, T0, TEST, broken, disabledList, fixture, minutes, phone, printed, script } from './pbl-keeper-fixture.mjs'

describe('ops/pbl-keeper.sh (locks, windows, crontab)', () => {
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
