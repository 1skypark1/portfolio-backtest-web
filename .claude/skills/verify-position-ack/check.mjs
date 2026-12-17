#!/usr/bin/env node
// Runs the PositionAck model (SKILL.md in this folder) and says whether the code it describes has changed since the model was
// last confirmed. `node .claude/skills/verify-position-ack/check.mjs [--deep]`
//
// exit 0  every result is the recorded one and no covered file changed
// exit 1  a result differs from the recorded one
// exit 2  the tools or the model did not run
// exit 3  the results are the recorded ones, but covered code changed: the model may no longer describe it
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).trim()
const tools = join(root, '.runtime/formal') // ignored by git
const stage = join(tools, 'position-ack') // the model, every config and TLC's output of the last run

const TLC = {
  url: 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar',
  sha256: '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88',
}
const JRE_BASE = 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_'
const JRE = {
  arm64: { url: `${JRE_BASE}aarch64_mac_hotspot_21.0.13.1_2.tar.gz`, sha256: '848feb1906c7de79de4f8391636042193fbd46eff86e26299506c4656f62c260' },
  x64: { url: `${JRE_BASE}x64_mac_hotspot_21.0.13.1_2.tar.gz`, sha256: '10cee6ba4cd83fd4613a3f0bb3ef9dddd68c68d5f3ccfcc7e456707c9e1eafe0' },
}

function stop(message) {
  console.error(`check: ${message}`)
  process.exit(2)
}

async function download({ url, sha256 }, to) {
  console.log(`download ${url}`)
  const res = await fetch(url).catch((e) => stop(`no download: ${e.message}`))
  if (!res.ok) stop(`no download: HTTP ${res.status}`)
  const body = Buffer.from(await res.arrayBuffer())
  if (createHash('sha256').update(body).digest('hex') !== sha256) stop(`checksum of ${url} is not the pinned one`)
  writeFileSync(`${to}.part`, body)
  renameSync(`${to}.part`, to)
}

async function getTools() {
  mkdirSync(tools, { recursive: true })
  const jar = join(tools, `tla2tools-${TLC.sha256.slice(0, 12)}.jar`)
  if (!existsSync(jar)) await download(TLC, jar)
  const jre = JRE[process.arch]
  if (process.platform !== 'darwin' || !jre) stop('the pinned Java runtime is for macOS')
  const home = join(tools, `jre-${jre.sha256.slice(0, 12)}`)
  if (!existsSync(home)) {
    const tgz = `${home}.tar.gz`
    await download(jre, tgz)
    rmSync(`${home}.part`, { recursive: true, force: true })
    mkdirSync(`${home}.part`)
    execFileSync('tar', ['xzf', tgz, '-C', `${home}.part`, '--strip-components', '1'])
    renameSync(`${home}.part`, home)
    rmSync(tgz)
  }
  return { jar, java: join(home, 'Contents/Home/bin/java') }
}

// ---------------------------------------------------------------------------------------------------------------
// Coverage: the files in SKILL.md's `coverage` block, now and at its sync commit. Whole files, not functions: a reader, a
// constant or a trait method outside the listed functions can break the rules too.

/** Rust source without its test module, full-line comments and layout. A changed string or trailing comment is a change. */
const codeOf = (src) =>
  src.replace(/\n#\[cfg\(test\)\]\s*mod \w+[\s\S]*$/, '').replace(/^\s*\/\/[^\n]*$/gm, '').replace(/\s+/g, ' ').trim()

function changedCode() {
  const block = readFileSync(join(here, 'SKILL.md'), 'utf8').match(/```coverage\n([\s\S]*?)```/)
  if (!block) stop('SKILL.md has no coverage block')
  const [first, ...rows] = block[1].trim().split('\n')
  const sync = first.match(/^sync ([0-9a-f]{40})$/)?.[1]
  if (!sync) stop('the coverage block does not start with `sync <40-digit commit>`')
  const files = rows.map((row) => row.split(': ')[0])
  const changed = files.filter((file) => {
    const old = spawnSync('git', ['show', `${sync}:${file}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
    if (old.status !== 0) stop(`${file} is not in the sync commit ${sync}`)
    return !existsSync(join(root, file)) || codeOf(readFileSync(join(root, file), 'utf8')) !== codeOf(old.stdout)
  })
  return { sync, changed }
}

// ---------------------------------------------------------------------------------------------------------------
// TLC

const STEPS = {
  BrokerMovesHolding: 'the broker changes a holding with no order (split, transfer)',
  OwnerPlacesOrder: 'the owner places a manual order in the broker app',
  HoldingsShowFill: 'a fill shows in the holdings',
  ListsShowOrder: 'the order, or one more fill of it, shows on the order lists',
  ListsCloseOrder: 'the order moves to the CLOSED list',
  ListsContradict: 'the order lists take a fill back, drop the order or change a closed one',
  ListsDropOrder: 'the closed order leaves the lists for good',
  HoldingsFollowTakeBack: 'the share of a fill that was taken back leaves the holdings',
  CheckReadsHoldings: 'a check starts and reads the holdings (run_check_inner, broker.observe)',
  CheckReadsOpen: 'the check reads the OPEN list (broker.orders)',
  CheckReadsClosed: 'the check reads the CLOSED list (broker.orders)',
  CheckReadsHoldingsAgain: 'the check reads the holdings again and compares (judge_observation)',
  CheckWritesSnapshot: 'the check takes the core lock and commits SNAPSHOT (process)',
  CheckReconciles: 'the check reconciles (judge_reconcile): a report, or a wait under R7',
  CheckEnds: 'the plan phase ends and the check is recorded (finish_check)',
  OwnerAcksPosition: 'the owner runs `pbl ack --position` (ack_position)',
  OwnerAckOrderReadsOpen: 'the owner runs `pbl ack <orderId>`; the OPEN list is read (ack_order)',
  OwnerAckOrderReadsClosed: 'the order ack reads the CLOSED list (ack_order)',
  OwnerAckOrderCommits: 'the order is rebased and acked (ack_order)',
  OwnerResumes: 'the owner resumes (resume)',
  AnotherWriteFails: 'another ledger write fails and halts in memory (commit_all)',
  HaltIsFlushed: 'a halt held in memory is written (flush_system_halts)',
  Restart: 'the gateway dies and starts again (Core::open)',
}

const RULES = {
  NoChangeAbsorbedUnreported: 'the baseline now holds a change that no RECONCILE reported; no later check can see it',
  NoPlanOnUnacceptedChange: 'this check proposes a plan from holdings with a change the owner was not told of or did not accept',
  NoPlanWhileReportUnacked: 'this check proposes a plan although a POSITION_UNEXPLAINED report has no ack yet',
}
/** Of the state between checks, so a broken variant can break it long before one of RULES: only its own variants are run with it. */
const BASELINE_RULE = 'BaselineIsOneReconcile'

function printTrace(out, rule) {
  const states = out.split(/^State \d+: </m).slice(1)
  let before = {}
  states.forEach((text, i) => {
    const vars = {}
    for (const m of text.split(/\n\n/)[0].matchAll(/^\/\\ (\w+) = ([\s\S]*?)(?=\n\/\\ |$(?![\s\S]))/gm)) vars[m[1]] = m[2].replace(/\s+/g, ' ')
    if (i > 0) {
      console.log(`    ${i}. ${STEPS[text.match(/^\w+/)[0]] ?? text.match(/^\w+/)[0]}`)
      const diff = Object.keys(vars).filter((k) => vars[k] !== before[k] && !['pc', 'obs', 'lastSnap', 'base', 'seenFill', 'seenClosed', 'secondRowFill', 'firstSeen'].includes(k))
      if (diff.length) console.log(`       ${diff.map((k) => `${k} = ${vars[k]}`).join('; ')}`)
    }
    before = vars
  })
  console.log(`    => ${RULES[rule] ?? (rule === BASELINE_RULE ? 'the baseline now has a fill that its RECONCILE did not see beside the holdings of that RECONCILE' : rule)}`)
}

/** Runs one config. Returns the broken invariant's name, or null when every invariant holds. */
function tlc({ java, jar }, name, cfg, workers) {
  writeFileSync(join(stage, `${name}.cfg`), cfg)
  const r = spawnSync(java, ['-XX:+UseParallelGC', '-Xmx8g', '-cp', jar, 'tlc2.TLC', '-workers', workers, '-metadir', join(stage, 'states'), '-config', `${name}.cfg`, 'PositionAck.tla'], { cwd: stage, encoding: 'utf8', maxBuffer: 1 << 28 })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  writeFileSync(join(stage, `${name}.out`), out)
  const broken = out.match(/Invariant (\w+) is violated/)?.[1]
  if (r.status === 12 && broken) return { broken, out }
  if (r.status === 0 && /No error has been found/.test(out)) return { broken: null, out }
  return stop(`TLC did not finish on ${name}. Read ${join(stage, `${name}.out`)}`)
}

const deep = process.argv.includes('--deep')
const { sync, changed } = changedCode()
const bin = await getTools()
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
const spec = readFileSync(join(here, 'model/PositionAck.tla'), 'utf8')
copyFileSync(join(here, 'model/PositionAck.tla'), join(stage, 'PositionAck.tla'))
const rest = readFileSync(join(here, 'model/rest.cfg'), 'utf8')
const set = (cfg, key, value) => cfg.replace(new RegExp(`(  ${key} = ).*`), `$1${value}`)
const variants = [...spec.match(/Broken == \{([\s\S]*?)\n\}/)[1].matchAll(/^ {2}"([^"]+)"/gm)].map((m) => m[1])

const only = (cfg, rule) => cfg.replace(/INVARIANT[\s\S]*INVARIANT \w+/, `INVARIANT ${rule}`)
const shares = set(set(rest, 'MaxMoves', 0), 'OrderQty', 2) // a two-share order and no other change

const rules = Object.keys(RULES)
const runs = [
  // `breaks` is the recorded result: the rules of which one must break, or none. TypeOK breaking is never the recorded one.
  { name: 'rest', cfg: rest, breaks: [], say: 'the code as it is, crashes and failed writes included' },
  { name: 'rest-two-shares', cfg: shares, breaks: [], say: 'rest with a two-share order and no other change' },
  { name: 'rest-two-moves', cfg: set(set(rest, 'MaxMoves', 2), 'Faults', 'FALSE'), breaks: [], say: 'rest with two changes per symbol, no crash' },
  ...(deep ? [{ name: 'rest-deep', cfg: set(rest, 'OrderQty', 2), breaks: [], say: 'rest with a two-share order and other changes' }] : []),
  { name: 'reach', cfg: only(rest, 'NeverPlansAfterAck'), breaks: ['NeverPlansAfterAck'], say: 'a plan after an ack can be reached, so the rules do not hold emptily' },
  // `orElse` is tried when the first config holds: a defect may need the other changes
  ...variants.map((v) => {
    const own = v === 'order-ack-absorbs-new-fill' // none of RULES sees this one
    const broken = (cfg) => set(own ? only(cfg, BASELINE_RULE) : cfg.replace(`INVARIANT ${BASELINE_RULE}\n`, ''), 'Variant', `"${v}"`)
    return { name: `broken-${v}`, cfg: broken(shares), orElse: broken(rest), breaks: own ? [BASELINE_RULE] : rules, say: 'a broken variant must fail' }
  }),
]

let differs = false
for (const run of runs) {
  const start = Date.now()
  let cfg = run.cfg
  let r = tlc(bin, run.name, cfg, 'auto')
  if (!r.broken && run.orElse) r = tlc(bin, run.name, (cfg = run.orElse), 'auto')
  const recorded = r.broken ? run.breaks.includes(r.broken) : run.breaks.length === 0
  if (!recorded && r.broken) r = tlc(bin, run.name, cfg, '1') // one worker finds a shortest path
  const states = [...r.out.matchAll(/(\d+) distinct states found/g)].at(-1)?.[1]
  console.log(`${recorded ? 'as recorded' : 'DIFFERENT  '}  ${run.name}: ${r.broken ? `${r.broken} breaks` : 'every rule holds'} (${run.say}; ${states ?? '?'} states, ${((Date.now() - start) / 1000).toFixed(0)} s)`)
  if (r.broken && !recorded) printTrace(r.out, r.broken)
  differs ||= !recorded
}
rmSync(join(stage, 'states'), { recursive: true, force: true })
console.log(`model, configs and TLC output: ${stage}`)
console.log(`TLC: ${bin.jar}\nJava: ${bin.java}`)

if (changed.length) {
  console.log(`\nCOVERED CODE CHANGED since the sync commit ${sync.slice(0, 7)}. The results above describe the old code until the model is compared with:`)
  for (const c of changed) console.log(`  git diff ${sync.slice(0, 7)} -- ${c}`)
} else console.log(`covered code is the same as at the sync commit ${sync.slice(0, 7)}`)
process.exit(differs ? 1 : changed.length ? 3 : 0)
