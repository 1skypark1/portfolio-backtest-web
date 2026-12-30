#!/usr/bin/env node
/** Wait until a worker in one of the named Paradev workspaces is no longer running; run by the conductor (#35, spec #32).
 *   node tools/worker-watch.mjs --workspace ID [--workspace ID …] [--interval S] [--timeout S] [--pending-limit S]
 *                               [--settle S] [--until-closed N …] [--all-closed] [--skip-stopped]
 * Ported from another project's tools/worker-watch.mjs (its tickets #24 and #31) and adapted to this repository; the
 * procedure around it is docs/harness/process.md "Paradev 워크스페이스".
 * Reads `superset snapshot --json` (this machine) and writes nothing; sends nothing to the workers.
 * A workspace is running while any agent in it is starting or working, pending while it has no agent terminal yet,
 * stopped when it has agents and none runs (idle, blocked, exited), and gone when it is not in the snapshot. A workspace
 * pending longer than the pending limit (a failed setup, an agent that never started) is reported as stopped.
 * `--settle S`: a workspace whose agents are all idle counts as stopped only after S seconds without running in between
 * (default 0 = at once); a worker that is only idle while its own background reviewer runs comes back to running inside S
 * and is not reported. Blocked, exited and gone still report at once. `--until-closed N` (repeatable) also exits 0 when
 * GitHub issue N is closed (`gh issue view N`, in the repository named by this checkout's `origin` remote when that is a
 * GitHub URL, else the one `gh` finds from the directory), with a `closed: #N` line; an issue already closed at the first
 * read reports at once; a failed `gh` read counts like a failed snapshot read, so a good snapshot read in the same round is
 * discarded with it (ten rounds in a row exit 1; one good round resets the count).
 * `--all-closed`: the closed condition is every `--until-closed` issue closed, not the first (a workspace that stops still
 * reports at once). `--skip-stopped`: a workspace already stopped or gone at the first read is left out of the watch (the
 * conductor has handled it; list every worker and wake only for the others); with `--settle`, an idle workspace counts as
 * already stopped only when it shows a result JSON (a worker that is only idle may be waiting for its own reviewer, and
 * stays watched); when none is left and no issue is watched it exits 0 with a `skipped:` line.
 * A workspace that is idle (every agent) while `--settle` is running and that shows a result JSON (the brief's final block,
 * ending in a `next_step` key) is reported at once, with a `result:` line: the worker is done, not waiting for its own
 * reviewer. Shows means: its terminal screen ends in one (`superset terminals read`, last 60 rows; `resultJsonAtEnd`), or,
 * when the screen does not, its main transcript ends in one (`superset agents read`; `resultInTranscript`). The transcript is
 * the fallback because a screen left on a subagent (reviewer) view shows that view, not the main conversation (seen while
 * the conductor ran #34). Only idle workspaces are read; a failed read means no result seen.
 * Exit 0: a workspace is stopped or gone or an issue is closed, at the first read too (now: lines; was: for one seen
 * running; closed: lines); 3: timeout; 1: first read failed or 10 reads in a row failed; 2: usage.
 * The CLI also ends its stdout with an `exit=N` line carrying that code (`run`), whatever follows the command in the shell.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HELP = `Usage: node tools/worker-watch.mjs --workspace ID [--workspace ID …] [--interval S] [--timeout S] [--pending-limit S] [--settle S] [--until-closed N …] [--all-closed] [--skip-stopped]
Wait until one of these Paradev workspaces has no agent starting or working: its agents are idle, blocked or exited,
or the workspace is gone. A workspace with no agent terminal yet counts as pending, and as stopped once it has been
pending longer than --pending-limit. A workspace already stopped at the first read is reported at once. Reads
\`superset snapshot --json\` on this machine.
--workspace: a worker workspace ID (repeat for each worker; at least one).
--interval: positive seconds between reads (default 15; fractions accepted).
--timeout: nonnegative seconds to wait after the first read (default 21600, six hours). A Claude Code background
     command is cut off after about ten minutes: there pass --timeout 540 and run it again on exit 3.
--pending-limit: nonnegative seconds a workspace may have no agent terminal (default 900; 0 = no limit). Counted within one
     run, like --settle: keep it below --timeout.
--settle S: nonnegative seconds a workspace whose agents are all idle must stay idle, without running in between,
     before it counts as stopped (default 0 = at once). Use it for a worker that goes idle while its own background
     reviewer runs. Blocked, exited and gone workspaces still report at once. Idle time is counted within one run (a new
     run starts from zero), so keep S below --timeout, or an idle worker without a result JSON is never reported.
--until-closed N: also exit 0 when GitHub issue number N is closed (repeatable), with a "closed: #N" line; an issue
     already closed at the first read reports at once. Read with \`gh issue view N\`; a failed read counts like a failed
     snapshot read.
--all-closed: with --until-closed, exit 0 for the issues only when every one of them is closed, not the first (a workspace
     that stops still reports at once). Needs --until-closed.
--skip-stopped: leave out a workspace that is already stopped or gone at the first read (one you have handled), so the list
     can name every worker; with none left and no --until-closed it exits 0 with a "skipped:" line. With --settle, an idle
     workspace is left out only when it shows a result JSON; one that is merely idle stays watched.
A workspace that is idle while --settle runs and that shows a result JSON (the brief's final fenced block, ending in a
     next_step key) is reported at once with a "result:" line, whatever --settle says. It shows one when its terminal screen
     ends in it, or else when its main transcript (\`superset agents read\`) does. Only idle workspaces are read.
Exit 0: a workspace stopped or is gone, or an issue is closed (now: lines; was: lines for one seen running; closed: #N lines);
     3: none stopped before timeout; 1: first read failed or 10 reads in a row failed; 2: bad usage.
The last stdout line is \`exit=N\`, the exit code, so a pipe or a trailing \`; echo\` cannot hide a timeout (3).
--help: show this help and exit 0.`;

const RUNNING = new Set(['starting', 'working']);

function readSnapshot() {
  const result = spawnSync('superset', ['snapshot', '--json'],
    { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0)
    throw new Error(`superset snapshot failed: ${(result.stderr || result.error?.message || `exit ${result.status}`).toString().trim()}`);
  return JSON.parse(result.stdout);
}

/** `owner/name` of a GitHub remote URL (https, ssh:// or scp-style), or null for any other remote. */
export function repoFromRemote(url) {
  const match = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(url ?? '').trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

/** The `gh` arguments that read one issue's state; the repository is named when it is known, else left to `gh`. */
export const issueViewArgs = (number, repo) => ['issue', 'view', String(number), '--json', 'state', '--jq', '.state', ...(repo ? ['--repo', repo] : [])];

/** The repository of this checkout's `origin` remote, read from the git config (no network), or null. */
function originRepo() {
  const result = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 10000 });
  return result.status === 0 ? repoFromRemote(result.stdout) : null;
}

/** The state of one GitHub issue (`OPEN` or `CLOSED`), read with `gh`. */
function readIssueState(number) {
  const result = spawnSync('gh', issueViewArgs(number, originRepo()), { encoding: 'utf8', timeout: 30000 });
  if (result.error || result.status !== 0)
    throw Object.assign(new Error(`gh issue view ${number} failed: ${(result.stderr || result.error?.message || `exit ${result.status}`).toString().trim()}`), { issue: number });
  const state = result.stdout.trim();
  if (state !== 'OPEN' && state !== 'CLOSED') throw Object.assign(new Error(`gh issue view ${number}: unexpected state "${state}"`), { issue: number });
  return state;
}

/** The `text` field of a `superset … --json` read of one agent terminal, or '' when it cannot be read (a worker without a
 * result is the safe reading: it is then judged by --settle alone). */
function readText(args, maxBuffer) {
  const result = spawnSync('superset', [...args, '--json'], { encoding: 'utf8', timeout: 30000, maxBuffer });
  if (result.error || result.status !== 0) return '';
  try { return String(JSON.parse(result.stdout).text ?? ''); } catch { return ''; }
}
const SCREEN_ROWS = 60;
/** The last rows of a terminal's screen as text. */
const readScreen = (workspace, terminal) =>
  readText(['terminals', 'read', '--workspace', workspace, '--terminal', terminal, '--local', '--max-lines', String(SCREEN_ROWS)], 16 * 1024 * 1024);
/** The agent's own transcript ("User: …" and "Assistant: …" blocks), beyond what the screen shows. */
const readAgentTranscript = (workspace, terminal) =>
  readText(['agents', 'read', '--workspace', workspace, '--terminal', terminal, '--local'], 256 * 1024 * 1024);

const FOOTER_ROWS = 8; // the Claude Code prompt box and status line (about 4 rows) may sit under the result block
const CONTINUATION_ROWS = 12; // a `next_step` text wrapped over several rows

/** Whether a terminal screen ends in a worker's result: the brief's final block is one JSON object whose last key is
 * `next_step`, so the screen has a row that begins with `"next_step":` and then, within a few rows of wrapped text, the
 * closing `}` row (and a closing fence, if shown), with nothing but the terminal's footer after it. Mentioning `next_step`
 * in prose, a JSON without it, or a block that later output has scrolled away from the end does not count. */
export function resultJsonAtEnd(text, footerRows = FOOTER_ROWS) {
  const rows = String(text ?? '').split('\n').map((row) => row.trimEnd());
  while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
  let key = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) if (/^\s*"next_step"\s*:/.test(rows[i])) { key = i; break; }
  if (key < 0) return false;
  for (let i = key + 1; i < rows.length && i <= key + CONTINUATION_ROWS; i += 1) {
    if (!/^\s*\}\s*$/.test(rows[i])) continue;
    return rows.length - 1 - i <= footerRows + (footerRows > 0 ? 1 : 0); // optional fence row, then the footer
  }
  return false;
}

/** Whether an agent transcript (`superset agents read`: blocks that begin "User: " or "Assistant: " after a blank row)
 * ends in a worker's result: its last block is the worker's ("Assistant: ") and that block ends in a result JSON as above.
 * A message sent after the result (a repair, an answer) makes the last block the sender's, so it does not count. */
export function resultInTranscript(text) {
  const blocks = String(text ?? '').trimEnd().split(/\n\n(?=(?:User|Assistant): )/);
  const last = blocks[blocks.length - 1];
  const body = last.replace(/(\n```)\s*$/, '');
  return last.startsWith('Assistant: ') && resultJsonAtEnd(body, 0);
}

/** Map workspace id → { status: running|pending|stopped|gone, lines: [label state] }. */
function statuses(snapshot, watched) {
  if (!Array.isArray(snapshot?.workspaces)) throw new Error('invalid snapshot');
  const found = new Map();
  for (const workspace of snapshot.workspaces) {
    if (!watched.includes(workspace?.id)) continue;
    const label = `${workspace.name ?? workspace.id} (${workspace.branch ?? '?'})`;
    const agents = [];
    for (const terminal of workspace.terminals ?? []) {
      if (!terminal?.agent) continue;
      if (typeof terminal.id !== 'string' || typeof terminal.agent.state !== 'string') throw new Error('invalid terminal');
      agents.push({ line: `${label} ${terminal.agent.id ?? 'agent'} ${terminal.id}`, state: terminal.agent.state, terminal: terminal.id });
    }
    const status = !agents.length ? 'pending' : agents.some((a) => RUNNING.has(a.state)) ? 'running' : 'stopped';
    // idle: every agent is idle (none blocked or exited), so the worker may only be waiting for its own background work.
    found.set(workspace.id, { status, workspace: workspace.id, terminals: agents.map((a) => ({ id: a.terminal, line: a.line })), idle: status === 'stopped' && agents.every((a) => a.state === 'idle'), lines: agents.length ? agents.map((a) => `${a.line} ${a.state}`) : [`${label} no agent yet`] });
  }
  for (const id of watched) if (!found.has(id)) found.set(id, { status: 'gone', lines: [`${id} gone`] });
  return found;
}

/** Whether a workspace entry counts as stopped at time `at` (ms). An idle one (every agent idle) counts only after `settle`
 * seconds of unbroken idleness, tracked in `idleSince` (id → start of the current idle); a blocked, exited, gone or
 * overdue-pending one counts at once, and so does an idle one marked `result` (it shows a result JSON); a running or
 * pending one resets the idle start. Returns whether to report it. */
export function settled(id, entry, { settle, at, idleSince }) {
  if (entry.status === 'stopped' && entry.result) { idleSince.delete(id); return true; } // a result JSON at the end: done, not waiting
  if (entry.status === 'stopped' && entry.idle && settle > 0) {
    if (!idleSince.has(id)) idleSince.set(id, at);
    return at - idleSince.get(id) >= settle * 1000;
  }
  idleSince.delete(id);
  return entry.status === 'stopped' || entry.status === 'gone';
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `now` (ms) and `sleep(ms)` are injectable so tests run on a fake clock; the reads are injectable so tests need no Paradev. */
export async function main(argv, { readSnapshot: read = readSnapshot, readIssue = readIssueState, readTerminal = readScreen,
  readTranscript = readAgentTranscript, log = console.log, error = console.error, now = () => performance.now(), sleep = defaultSleep } = {}) {
  if (argv.length === 1 && argv[0] === '--help') { log(HELP); return 0; }
  const watched = [], issues = [];
  let interval = 15, timeout = 21600, pendingLimit = 900, settle = 0, allClosed = false, skipStopped = false;
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i], raw = argv[i + 1];
    if (flag === '--all-closed' || flag === '--skip-stopped') { // flags without a value take one slot, not two
      if (flag === '--all-closed') allClosed = true; else skipStopped = true;
      i -= 1; continue;
    }
    if (flag === '--workspace' && /^\w[\w-]*$/.test(raw ?? '')) { if (!watched.includes(raw)) watched.push(raw); continue; }
    if (flag === '--until-closed' && /^[1-9]\d*$/.test(raw ?? '') && Number.isSafeInteger(Number(raw))) { if (!issues.includes(Number(raw))) issues.push(Number(raw)); continue; }
    const value = Number(raw);
    if (!['--interval', '--timeout', '--pending-limit', '--settle'].includes(flag) || !raw?.trim() || !Number.isFinite(value) || value < 0 ||
      (flag === '--interval' && value === 0) || value * 1000 > 2147483647) { error(HELP); return 2; }
    if (flag === '--interval') interval = value;
    else if (flag === '--timeout') timeout = value;
    else if (flag === '--settle') settle = value;
    else pendingLimit = value;
  }
  if (allClosed && !issues.length) { error(HELP); return 2; }
  if (!watched.length) { error(HELP); return 2; }

  const active = [...watched]; // the workspaces still watched (--skip-stopped drops the ones already stopped at the first read)
  const startedAt = now();
  const lastRunning = new Map(); // workspace id → the lines of the last read that saw it running
  const idleSince = new Map();   // workspace id → when its current unbroken idle began
  const report = (current, closed) => {
    const at = now();
    const overdue = at - startedAt >= pendingLimit * 1000;
    const stopped = [];
    for (const id of active) {
      const entry = current.get(id);
      if (entry.status === 'pending' && overdue && pendingLimit > 0) {
        entry.status = 'stopped';
        entry.lines = entry.lines.map((line) => line.replace(/no agent yet$/, `no agent after ${pendingLimit}s`));
      }
      if (entry.status === 'running') lastRunning.set(id, entry.lines);
      else if (entry.status === 'pending') lastRunning.delete(id); // a workspace that lost its agent was not just seen running
      if (settled(id, entry, { settle, at, idleSince })) stopped.push(id);
    }
    if (!stopped.length && !closed.length) return false;
    for (const id of stopped) {
      for (const line of lastRunning.get(id) ?? []) log(`was: ${line}`);
      for (const line of current.get(id).lines) log(`now: ${line}`);
      for (const line of current.get(id).resultLines ?? []) log(`result: ${line} ends in a result JSON`);
    }
    for (const number of closed) log(`closed: #${number}`);
    return true;
  };
  // An idle workspace (every agent idle) is looked at while --settle runs: one that shows a result JSON is done. The screen
  // is read first; the transcript only when the screen shows none (a subagent view, a block scrolled off).
  const showsResult = (workspace, terminal) =>
    resultJsonAtEnd(readTerminal(workspace, terminal)) || resultInTranscript(readTranscript(workspace, terminal));
  const markResults = (current) => {
    if (!(settle > 0)) return;
    for (const id of active) {
      const entry = current.get(id);
      if (entry.status !== 'stopped' || !entry.idle) continue;
      entry.resultLines = entry.terminals.filter((t) => showsResult(entry.workspace, t.id)).map((t) => t.line);
      entry.result = entry.resultLines.length > 0;
    }
  };
  // One read: the Paradev snapshot, then each watched issue; any failure counts as a failed read. At the first read
  // --skip-stopped drops the workspaces already stopped or gone. With --all-closed the issues count only when all are closed.
  const readAll = async ({ first = false } = {}) => {
    const current = statuses(await read(), watched);
    markResults(current);
    if (first && skipStopped) {
      for (const id of [...active]) {
        const entry = current.get(id);
        // The same rule as for reporting (`settled`), with no idle time yet: with --settle a merely idle worker may be waiting for its own reviewer and stays watched.
        if (!settled(id, entry, { settle, at: now(), idleSince: new Map() })) continue;
        active.splice(active.indexOf(id), 1);
        log(`skipped: ${current.get(id).lines[0]} (already ${current.get(id).status === 'gone' ? 'gone' : 'stopped'})`);
      }
    }
    let closed = [];
    for (const number of issues) {
      let state;
      try { state = await readIssue(number); } catch (cause) { throw Object.assign(new Error(cause.message), { issue: number }); }
      if (state === 'CLOSED') closed.push(number);
    }
    if (allClosed && closed.length < issues.length) closed = [];
    return { current, closed };
  };

  try {
    const first = await readAll({ first: true });
    if (report(first.current, first.closed)) return 0;
    if (!active.length && !issues.length) { log('skipped: every watched workspace was already stopped or gone; nothing to wait for'); return 0; }
  } catch (cause) { error(`worker-watch: cannot read ${cause.issue ? `GitHub issue #${cause.issue}` : 'the Paradev snapshot'}: ${cause.message}`); return 1; }
  const deadline = now() + timeout * 1000;
  let failures = 0;
  while (now() < deadline) {
    // Timers may fire early; wait until the target time before reading or declaring the timeout.
    const nextRead = Math.min(now() + interval * 1000, deadline);
    while (now() < nextRead) await sleep(Math.ceil(nextRead - now()));
    if (now() >= deadline) break;
    let latest;
    try { latest = await readAll(); }
    catch (cause) {
      if (++failures >= 10) { error(`worker-watch: 10 reads in a row failed: ${cause.message}`); return 1; }
      continue;
    }
    failures = 0;
    if (report(latest.current, latest.closed)) return 0;
  }
  error(`worker-watch: no workspace stopped${issues.length ? ` and ${allClosed ? 'not every' : 'no'} watched issue closed` : ''} in ${timeout}s`);
  return 3;
}

/** Run `main` and end its stdout with an `exit=N` line, so the exit code survives a pipe or a trailing `; echo` that would
 * otherwise mask it (a timeout, exit 3, read as 0). Stderr messages (timeout, failed reads) keep their own stream. */
export async function run(argv, deps = {}) {
  const log = deps.log ?? console.log;
  const code = await main(argv, { ...deps, log });
  log(`exit=${code}`);
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run(process.argv.slice(2));
}
