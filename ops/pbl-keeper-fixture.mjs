// Shared test fixture for ops/pbl-keeper*.test.mjs.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'


export const script = fileURLToPath(new URL('pbl-keeper.sh', import.meta.url))
export const JOB = 'gui/502/local.pbl.gateway'
export const T0 = 1_800_000_000
export const LINE = '* * * * * root /usr/bin/env -i /bin/bash -p /usr/local/lib/pbl/pbl-keeper.sh run pblsvc >/dev/null 2>&1'
/** What launchctl print shows of a job, with the nested fields that look like the job's own. */
export const printed = (state, more = '') => `${JOB} = {\n\tactive count = 1\n\tstate = ${state}\n${more}\n\tsockets = {\n\t\t"Listeners" = {\n\t\t\tstate = active\n\t\t\tpid = 77\n\t\t}\n\t}\n}\n`
export const RUNNING = printed('running', '\tpid = 4242\n\tlast exit code = (never exited)')
export const disabledList = (word) => `\n\tdisabled services = {\n\t\t"com.example.other" => disabled\n${word ? `\t\t"local.pbl.gateway" => ${word}\n` : ''}\t}\n`

export function patchedKeeper(patch) {
  const file = join(mkdtempSync(join(tmpdir(), 'pbl-keeper-short-')), 'pbl-keeper.sh')
  writeFileSync(file, patch(readFileSync(script, 'utf8')))
  return file
}

export function fixture({ from = script } = {}) {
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
  // Compress ends_within's 0.1s poll tick in tests so hundreds of fast stub calls do not idle 100ms each.
  put('sleep', `[ "$1" != 1 ] || [ ! -e '${stub}/cron' ] || . '${stub}/cron'\n[ "$1" != 0.1 ] || exec /bin/sleep 0.005\nexec /bin/sleep "$@"`)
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


export const MAC = (text, which = 'service') => `asuser 501 /usr/bin/sudo -n -H -u #501 /usr/bin/osascript -e -- pbl-keeper ${which} -e display alert "Portfolio Backtest Lab" message "${text}" buttons {"확인"} default button 1 giving up after 259200`
export const DOWN = MAC('TIME에 보니 서비스가 제대로 돌지 않았습니다. 그 뒤에 되살아났을 수 있습니다. 런북 7절 「서비스가 꺼졌을 때」에서 지금 상태를 확인해 주세요.')
export const LOGIN = MAC('TIME에 보니 서비스 사용자가 로그인되어 있지 않아 서비스가 꺼져 있었습니다. 아직 로그인하지 않았으면 로그인해 주세요.')
export const TEST = MAC('시험 알림입니다. 확인을 누르면 닫힙니다.', 'test')
export const phone = (f, kind) => `asuser 502 /usr/bin/sudo -n -H -u #502 ${join(f.root, 'usr/local/lib/pbl/pbl-gateway')} --notify ${kind}`
export const broken = () => { const f = fixture(); f.set('job', printed('not running', '\tlast exit code = 2')); return f }
export const minutes = (f, from, to, step = 1) => { for (let m = from; m <= to; m += step) f.run(T0 + m * 60) }

