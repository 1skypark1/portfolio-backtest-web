/** Synthetic Paradev snapshots (ported from another project, #35). The watcher's reads are injected, except in the last
 * tests, which put a fake `superset` and a fake `gh` first on PATH and run the CLI; no test calls the real ones. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, run } from './worker-watch.mjs';
import * as watcher from './worker-watch.mjs';

const ws = (id, terminals, extra = {}) => ({ id, name: `#${id}`, branch: `claude/${id}`, terminals, ...extra });
const agent = (id, state, agentId = 'claude') => ({ id, title: 't', agent: { id: agentId, state } });
const setup = { id: 'setup', title: 'Workspace Setup', agent: null };
const snap = (...workspaces) => ({ workspaces });
const conductor = ws('me', [agent('c1', 'working')]);

async function watch(rounds, args = ['--workspace', 'w1', '--workspace', 'w2', '--interval', '0.001', '--timeout', '1']) {
  const stdout = [], stderr = [];
  let reads = 0;
  const code = await main(args, {
    readSnapshot: () => {
      const round = rounds[Math.min(reads++, rounds.length - 1)];
      if (round instanceof Error) throw round;
      return round;
    },
    readTerminal: () => '', readTranscript: () => '', readIssue: () => { throw new Error('no issue is watched here'); },
    log: (line) => stdout.push(line), error: (line) => stderr.push(line),
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n'), reads };
}

const both = snap(conductor, ws('w1', [setup, agent('t1', 'working')]), ws('w2', [agent('t2', 'starting', 'codex')]));

test('a working worker turning idle reports was:/now: and exits 0', async () => {
  const done = snap(conductor, ws('w1', [setup, agent('t1', 'idle')]), ws('w2', [agent('t2', 'working', 'codex')]));
  const result = await watch([both, both, done]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'was: #w1 (claude/w1) claude t1 working\nnow: #w1 (claude/w1) claude t1 idle');
  assert.equal(result.reads, 3);
});

test('blocked, exited and vanished workers count as stopped', async () => {
  const blocked = snap(ws('w1', [agent('t1', 'blocked')]), ws('w2', [agent('t2', 'exited', 'codex')]));
  let result = await watch([both, blocked]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /now: .*t1 blocked/);
  assert.match(result.stdout, /now: .*t2 exited/);
  result = await watch([both, snap(ws('w1', [agent('t1', 'working')]))]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'was: #w2 (claude/w2) codex t2 starting\nnow: w2 gone');
});

test('the conductor and unwatched workspaces never wake the watcher', async () => {
  const others = (state) => snap(ws('me', [agent('c1', state)]), ws('w1', [agent('t1', 'working')]), ws('x', [agent('x1', state)]));
  const result = await watch([others('working'), others('idle')],
    ['--workspace', 'w1', '--interval', '0.001', '--timeout', '0.02']);
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /no workspace stopped in 0.02s/);
});

test('a worker already stopped or gone at the first read is reported at once (rerun after handling another)', async () => {
  let result = await watch([snap(ws('w1', [agent('t1', 'idle')]), ws('w2', [agent('t2', 'working')]))]);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 1);
  assert.equal(result.stdout, 'now: #w1 (claude/w1) claude t1 idle');
  result = await watch([snap(ws('w1', [agent('t1', 'working')]))]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'now: w2 gone');
});

test('a workspace without an agent terminal yet is pending until its agent runs and stops', async () => {
  const pending = snap(ws('w1', [setup]), ws('w2', [agent('t2', 'working')]));
  const started = snap(ws('w1', [setup, agent('t1', 'starting')]), ws('w2', [agent('t2', 'working')]));
  const done = snap(ws('w1', [setup, agent('t1', 'idle')]), ws('w2', [agent('t2', 'working')]));
  let result = await watch([pending, pending, started, done]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'was: #w1 (claude/w1) claude t1 starting\nnow: #w1 (claude/w1) claude t1 idle');
  result = await watch([pending], ['--workspace', 'w1', '--interval', '0.001', '--timeout', '0.02']);
  assert.equal(result.code, 3);
});

test('first read failure exits 1; ten failures in a row exit 1; a good read resets the count', async () => {
  let result = await watch([new Error('fake')]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /cannot read the Paradev snapshot/);
  result = await watch([both, new Error('fake')]);
  assert.equal(result.code, 1);
  assert.equal(result.reads, 11);
  assert.match(result.stderr, /10 reads in a row failed/);
  const failures = Array(9).fill(new Error('fake'));
  const done = snap(ws('w1', [agent('t1', 'idle')]), ws('w2', [agent('t2', 'working')]));
  result = await watch([both, ...failures, both, ...failures, done]);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 21);
});

test('malformed snapshots are read failures, never changes', async () => {
  for (const malformed of [null, {}, snap(ws('w1', [{ id: 't1', agent: { id: 'claude' } }]))]) {
    assert.equal((await watch([malformed])).code, 1);
    const result = await watch([both, malformed]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
  }
});

test('bad usage exits 2 without a read', async () => {
  for (const args of [[], ['--interval', '5'], ['--workspace'], ['--workspace', 'a b'], ['--workspace', '--interval', '5'],
    ['--workspace', 'w1', '--unknown', '1'],
    ['--workspace', 'w1', '--interval', '0'], ['--workspace', 'w1', '--timeout', '-1'],
    ['--workspace', 'w1', '--timeout', 'NaN'], ['--workspace', 'w1', '--timeout', '2147484']]) {
    const result = await watch([], args);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.equal(result.reads, 0);
    assert.match(result.stderr, /Exit 0: a workspace stopped or is gone/);
  }
});

test('zero timeout takes a baseline and exits 3 immediately', async () => {
  const result = await watch([both], ['--workspace', 'w1', '--timeout', '0']);
  assert.equal(result.code, 3);
  assert.equal(result.reads, 1);
});

const cli = fileURLToPath(new URL('./worker-watch.mjs', import.meta.url));
const runHelpCli = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
let helpResult;
function cliHelp() {
  helpResult ??= runHelpCli('--help');
  assert.equal(helpResult.status, 0, helpResult.stderr);
  return helpResult;
}

test('CLI help succeeds and CLI usage exits 2 without calling superset', () => {
  const help = cliHelp();
  assert.match(help.stdout, /default 15/);
  assert.match(help.stdout, /default 21600/);
  assert.equal(runHelpCli('--interval', '1').status, 2);
});

test('a workspace pending past --pending-limit is reported as stopped; 0 means no limit', async () => {
  const pending = snap(ws('w1', [setup]));
  let result = await watch([pending], ['--workspace', 'w1', '--interval', '0.001', '--timeout', '1', '--pending-limit', '0.01']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'now: #w1 (claude/w1) no agent after 0.01s');
  result = await watch([pending], ['--workspace', 'w1', '--interval', '0.001', '--timeout', '0.02', '--pending-limit', '0']);
  assert.equal(result.code, 3);
});

// ---- --settle and --until-closed (another project's ticket #24). A fake clock: `sleep` moves it, so no case waits in real time.
const clock = () => { let at = 0; return { now: () => at, sleep: async (ms) => { at += ms; } }; };
/** `issues` maps an issue number to its states per read (the last one repeats; an Error is thrown). */
async function watchFake(rounds, args, issues = {}, screens = () => '', transcripts = () => '') {
  const stdout = [], stderr = [], issueReads = {};
  let reads = 0;
  const { now, sleep } = clock();
  const code = await main(args, {
    now, sleep,
    readSnapshot: () => { const round = rounds[Math.min(reads++, rounds.length - 1)]; if (round instanceof Error) throw round; return round; },
    readTerminal: (workspace, terminal) => screens(workspace, terminal),
    readTranscript: (workspace, terminal) => transcripts(workspace, terminal),
    readIssue: (number) => {
      const states = issues[number] ?? ['OPEN'];
      const state = states[Math.min(issueReads[number] = (issueReads[number] ?? -1) + 1, states.length - 1)];
      if (state instanceof Error) throw state;
      return state;
    },
    log: (line) => stdout.push(line), error: (line) => stderr.push(line),
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n'), reads, issueReads };
}
const w1 = (...states) => snap(ws('w1', states.map((state, i) => agent(`t${i + 1}`, state))));
const SETTLE = ['--workspace', 'w1', '--interval', '1', '--timeout', '100', '--settle', '3'];

test('--settle: an idle shorter than S does not exit', async () => {
  const result = await watchFake([w1('working'), w1('idle'), w1('idle'), w1('working')], ['--workspace', 'w1', '--interval', '1', '--timeout', '10', '--settle', '5']);
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
});

test('--settle: idle for S seconds exits, naming what it saw running before', async () => {
  const result = await watchFake([w1('working'), w1('idle')], SETTLE);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 5, 'idle first seen at 1 s, settled at the read at 4 s');
  assert.equal(result.stdout, 'was: #w1 (claude/w1) claude t1 working\nnow: #w1 (claude/w1) claude t1 idle');
});

test('--settle: running in between restarts the count', async () => {
  const result = await watchFake([w1('working'), w1('idle'), w1('idle'), w1('working'), w1('idle')], SETTLE);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 8, 'the second idle starts at 4 s and settles at 7 s (not at 4 s)');
});

test('--settle: blocked, exited and gone still report at once, and so does one blocked agent among idle ones', async () => {
  for (const [state, line] of [['blocked', /now: .*t1 blocked/], ['exited', /now: .*t1 exited/]]) {
    const result = await watchFake([w1('working'), w1(state)], ['--workspace', 'w1', '--interval', '1', '--timeout', '100', '--settle', '100']);
    assert.equal(result.code, 0);
    assert.equal(result.reads, 2);
    assert.match(result.stdout, line);
  }
  let result = await watchFake([w1('working'), snap()], ['--workspace', 'w1', '--interval', '1', '--timeout', '100', '--settle', '100']);
  assert.equal(result.reads, 2);
  assert.match(result.stdout, /now: w1 gone/);
  result = await watchFake([w1('working', 'working'), w1('idle', 'blocked')], ['--workspace', 'w1', '--interval', '1', '--timeout', '100', '--settle', '100']);
  assert.equal(result.reads, 2);
  assert.match(result.stdout, /t2 blocked/);
});

test('--settle: a workspace idle at the first read waits S too; 0 (the default) reports at once', async () => {
  let result = await watchFake([w1('idle')], ['--workspace', 'w1', '--interval', '1', '--timeout', '2', '--settle', '5']);
  assert.equal(result.code, 3);
  result = await watchFake([w1('idle')], ['--workspace', 'w1', '--interval', '1', '--timeout', '2', '--settle', '0']);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 1);
  result = await watchFake([w1('idle')], ['--workspace', 'w1']);
  assert.equal(result.reads, 1);
});

test('--until-closed: an issue already closed at the first read reports at once, with the workspace still running', async () => {
  const result = await watchFake([w1('working')], ['--workspace', 'w1', '--until-closed', '24', '--interval', '1'], { 24: ['CLOSED'] });
  assert.equal(result.code, 0);
  assert.equal(result.reads, 1);
  assert.equal(result.stdout, 'closed: #24');
});

test('--until-closed: closed later exits then; the lines of a stopped workspace and a closed issue come together', async () => {
  let result = await watchFake([w1('working')], ['--workspace', 'w1', '--until-closed', '24', '--interval', '1', '--timeout', '100'], { 24: ['OPEN', 'OPEN', 'CLOSED'] });
  assert.equal(result.code, 0);
  assert.equal(result.reads, 3);
  assert.equal(result.stdout, 'closed: #24');
  result = await watchFake([w1('working'), w1('idle')], ['--workspace', 'w1', '--until-closed', '24', '--until-closed', '25', '--interval', '1'], { 24: ['OPEN', 'CLOSED'], 25: ['OPEN', 'OPEN'] });
  assert.equal(result.stdout, 'was: #w1 (claude/w1) claude t1 working\nnow: #w1 (claude/w1) claude t1 idle\nclosed: #24');
  result = await watchFake([w1('working')], ['--workspace', 'w1', '--until-closed', '24', '--until-closed', '25', '--interval', '1'], { 24: ['CLOSED'], 25: ['CLOSED'] });
  assert.equal(result.stdout, 'closed: #24\nclosed: #25');
  result = await watchFake([w1('working')], ['--workspace', 'w1', '--until-closed', '24', '--interval', '1', '--timeout', '3'], { 24: ['OPEN'] });
  assert.equal(result.code, 3, 'an open issue alone does not end the watch');
});

test('--until-closed: a failed gh read counts like a failed snapshot read', async () => {
  const fail = new Error('gh: not logged in');
  const args = ['--workspace', 'w1', '--until-closed', '24', '--interval', '1', '--timeout', '1000'];
  let result = await watchFake([w1('working')], args, { 24: [fail] });
  assert.equal(result.code, 1);
  assert.equal(result.reads, 1);
  assert.match(result.stderr, /cannot read .*gh: not logged in/);
  result = await watchFake([w1('working')], args, { 24: ['OPEN', ...Array(10).fill(fail)] });
  assert.equal(result.code, 1);
  assert.equal(result.reads, 11);
  assert.match(result.stderr, /10 reads in a row failed: gh: not logged in/);
  const nine = Array(9).fill(fail);
  result = await watchFake([w1('working')], args, { 24: ['OPEN', ...nine, 'OPEN', ...nine, 'CLOSED'] });
  assert.equal(result.code, 0, 'a good read resets the count');
  assert.equal(result.reads, 21);
});

test('without the new flags no issue is read, and bad values are usage errors', async () => {
  const result = await watchFake([w1('working'), w1('idle')], ['--workspace', 'w1', '--interval', '1'], { 24: [new Error('must not be read')] });
  assert.equal(result.code, 0);
  assert.deepEqual(result.issueReads, {});
  for (const args of [['--until-closed', 'abc'], ['--until-closed', '0'], ['--until-closed', '-3'], ['--until-closed', '1.5'], ['--until-closed'], ['--settle', '-1'], ['--settle', 'x'], ['--settle', '2147484']]) {
    const bad = await watchFake([], ['--workspace', 'w1', ...args]);
    assert.equal(bad.code, 2, JSON.stringify(args));
    assert.equal(bad.reads, 0);
  }
});

test('without the new flags a workspace that went from running to pending prints no was: lines when it is reported', async () => {
  const running = snap(ws('w1', [agent('t1', 'working')]));
  const pending = snap(ws('w1', [setup]));
  const result = await watchFake([running, pending, pending], ['--workspace', 'w1', '--interval', '1', '--pending-limit', '1.5']);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 3);
  assert.equal(result.stdout, 'now: #w1 (claude/w1) no agent after 1.5s');
});

test('the help text names both flags', () => {
  const help = cliHelp();
  assert.match(help.stdout, /--settle S/);
  assert.match(help.stdout, /--until-closed N/);
  assert.match(help.stdout, /closed: #N/);
});

// ---- the decisions behind --settle and --until-closed, exported and tested one by one
test('settled: idle counts as stopped only after S seconds; blocked, exited, gone and overdue stop at once; running and pending never do', () => {
  const idle = { status: 'stopped', idle: true }, blocked = { status: 'stopped', idle: false }, running = { status: 'running' };
  const since = new Map();
  const at = (ms, entry, settle = 3) => watcher.settled('w', entry, { settle, at: ms, idleSince: since });
  assert.equal(at(1000, idle), false, 'idle first seen');
  assert.equal(at(3999, idle), false, 'idle for just under S');
  assert.equal(at(4000, idle), true, 'idle for S');
  assert.equal(at(5000, running), false);
  assert.equal(since.has('w'), false, 'running forgets the idle start');
  assert.equal(at(6000, idle), false, 'the count starts again');
  assert.equal(at(6500, blocked), true, 'blocked, exited or overdue-pending report at once');
  assert.equal(since.has('w'), false);
  assert.equal(at(7000, { status: 'gone' }), true);
  assert.equal(at(7000, { status: 'pending' }), false);
  assert.equal(watcher.settled('w', idle, { settle: 0, at: 0, idleSince: new Map() }), true, 'settle 0 is the old behaviour');
});

test('repoFromRemote: owner/name from a GitHub remote URL, null for anything else', () => {
  for (const url of ['https://github.com/1skypark1/portfolio-backtest-web.git', 'https://github.com/1skypark1/portfolio-backtest-web', 'git@github.com:1skypark1/portfolio-backtest-web.git',
    'ssh://git@github.com/1skypark1/portfolio-backtest-web.git', 'https://user@github.com/1skypark1/portfolio-backtest-web.git\n'])
    assert.equal(watcher.repoFromRemote(url), '1skypark1/portfolio-backtest-web', url);
  for (const url of ['', 'https://example.com/a/b.git', '/Users/x/origin.git', 'git@github.com:onlyone', 'https://github.com/a/b/c.git', undefined])
    assert.equal(watcher.repoFromRemote(url), null, String(url));
});

test('issueViewArgs: the repository is named when it is known, left to gh otherwise', () => {
  assert.deepEqual(watcher.issueViewArgs(24, '1skypark1/portfolio-backtest-web'), ['issue', 'view', '24', '--json', 'state', '--jq', '.state', '--repo', '1skypark1/portfolio-backtest-web']);
  assert.deepEqual(watcher.issueViewArgs(24, null), ['issue', 'view', '24', '--json', 'state', '--jq', '.state']);
});

// ---- another project's ticket #31: a result JSON at the end of the terminal, --skip-stopped, --all-closed.
// Screens recorded from a worker's terminal (120 columns): the final report, then Claude Code's prompt box and status line.
const FOOTER = ['', '─'.repeat(120), '❯ ', '─'.repeat(120), '  ⏵⏵ bypass permissions on (shift+tab to cycle)'];
const FINISHED = ['● Done. The branch is committed and the merge gate is green.', '', '  {', '    "status": "done",', '    "summary": "Four tools changed; how to roll back: revert the commit.",',
  '    "branch": "claude/31-retro-harness-tools",', '    "checks": ["npm run test:tools: 0 failed"],', '    "risks": [],',
  '    "next_step": "Conductor: read the landed diff; the next ticket can start after this long',
  '  sentence that wrapped onto a second row of the terminal."', '  }', ...FOOTER].join('\n');
const FENCED = ['```json', '{', '  "status": "done",', '  "next_step": "Conductor reads the diff"', '}', '```', ...FOOTER].join('\n');
const WAITING = ['● Started the reviewers in the background; waiting for both to finish.', '', '  ⎿  Tip: Use /btw to ask a quick side question', ...FOOTER].join('\n');
const MENTIONS = ['● I will print the final block with a "next_step" key once the reviewers are done.', '  The block is {"status": "done", "next_step": "..."} in one line.', ...FOOTER].join('\n');
const OLD_BLOCK = [FINISHED.split('\n').slice(0, 11).join('\n'), '● A repair arrived; reading the findings.', ...Array.from({ length: 12 }, (_, i) => `  ⎿ read file ${i}`), ...FOOTER].join('\n');
const NO_NEXT = ['  {', '    "status": "done",', '    "summary": "x"', '  }', ...FOOTER].join('\n');

test('resultJsonAtEnd: a final block that ends in next_step is seen, wrapped, fenced or not; prose, other JSON and a scrolled-off block are not', () => {
  assert.equal(watcher.resultJsonAtEnd(FINISHED), true, 'the recorded final report');
  assert.equal(watcher.resultJsonAtEnd(FENCED), true, 'a fenced block');
  assert.equal(watcher.resultJsonAtEnd(`${FINISHED}\n\n\n`), true, 'trailing blank rows');
  for (const [name, screen] of Object.entries({ WAITING, MENTIONS, OLD_BLOCK, NO_NEXT, empty: '', undefined: undefined })) assert.equal(watcher.resultJsonAtEnd(screen), false, name);
  assert.equal(watcher.resultJsonAtEnd('"next_step": "x"'), false, 'a key with no closing brace');
});

const screenOf = (text) => () => text;
const IDLE_ARGS = ['--workspace', 'w1', '--interval', '1', '--timeout', '1000', '--settle', '600'];

test('result JSON: an idle worker whose terminal ends in a result is reported at once, whatever --settle says', async () => {
  const result = await watchFake([w1('working'), w1('idle')], IDLE_ARGS, {}, screenOf(FINISHED));
  assert.equal(result.code, 0);
  assert.equal(result.reads, 2, 'at the first idle read, not 600 s later');
  assert.equal(result.stdout, ['was: #w1 (claude/w1) claude t1 working', 'now: #w1 (claude/w1) claude t1 idle', 'result: #w1 (claude/w1) claude t1 ends in a result JSON'].join('\n'));
});

test('result JSON: probe: the same idle worker without a result waits S seconds (the probe above can fire and this one does not)', async () => {
  for (const screen of [WAITING, MENTIONS, OLD_BLOCK]) {
    const result = await watchFake([w1('working'), w1('idle')], ['--workspace', 'w1', '--interval', '1', '--timeout', '10', '--settle', '600'], {}, screenOf(screen));
    assert.equal(result.code, 3);
    assert.equal(result.stdout, '');
  }
});

test('result JSON: only idle workspaces are read; a working or blocked one is not, and a failed screen read means no result', async () => {
  const asked = [];
  const record = (workspace, terminal) => { asked.push(`${workspace}/${terminal}`); return FINISHED; };
  await watchFake([w1('working'), w1('working')], ['--workspace', 'w1', '--interval', '1', '--timeout', '2', '--settle', '600'], {}, record);
  await watchFake([w1('blocked')], IDLE_ARGS, {}, record);
  await watchFake([w1('idle')], ['--workspace', 'w1'], {}, record); // --settle 0: it stops at once, no screen needed
  assert.deepEqual(asked, []);
  const result = await watchFake([w1('idle')], ['--workspace', 'w1', '--interval', '1', '--timeout', '2', '--settle', '600'], {}, record);
  assert.equal(result.code, 0);
  assert.deepEqual(asked, ['w1/t1']);
});

test('result JSON: any of several idle terminals ending in a result reports the workspace', async () => {
  const result = await watchFake([w1('idle', 'idle')], IDLE_ARGS, {}, (workspace, terminal) => terminal === 't2' ? FINISHED : WAITING);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /result: .* t2 ends in a result JSON/);
  assert.doesNotMatch(result.stdout, /result: .* t1 /);
});

test('settled: an idle workspace marked as having a result stops at once; the mark changes nothing else', () => {
  const idleSince = new Map();
  const idle = { status: 'stopped', idle: true };
  assert.equal(watcher.settled('w', { ...idle, result: true }, { settle: 600, at: 0, idleSince }), true);
  assert.equal(idleSince.has('w'), false);
  assert.equal(watcher.settled('w', idle, { settle: 600, at: 0, idleSince }), false, 'without the mark it waits');
  assert.equal(watcher.settled('w', { status: 'running', idle: false, result: true }, { settle: 600, at: 0, idleSince }), false, 'a running workspace is never stopped');
});

const W12 = (a, b) => snap(ws('w1', [agent('t1', a)]), ws('w2', [agent('t2', b)]));
const SKIP = ['--workspace', 'w1', '--workspace', 'w2', '--interval', '1', '--timeout', '5', '--skip-stopped'];

test('--skip-stopped: a workspace already stopped at the first read is ignored, for the whole watch', async () => {
  let result = await watchFake([W12('idle', 'working'), W12('working', 'working'), W12('idle', 'working')], SKIP);
  assert.equal(result.code, 3, 'w1 went idle and busy and idle again; it was skipped, and w2 never stopped');
  assert.equal(result.stdout, 'skipped: #w1 (claude/w1) claude t1 idle (already stopped)');
  result = await watchFake([W12('idle', 'working'), W12('idle', 'idle')], SKIP);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, ['skipped: #w1 (claude/w1) claude t1 idle (already stopped)', 'was: #w2 (claude/w2) claude t2 working', 'now: #w2 (claude/w2) claude t2 idle'].join('\n'));
  result = await watchFake([snap(ws('w2', [agent('t2', 'working')])), W12('working', 'idle')], SKIP);
  assert.match(result.stdout, /skipped: w1 gone \(already gone\)/, 'a gone workspace is skipped too');
  assert.equal(result.code, 0);
  assert.match(result.stdout, /now: #w2 .* idle/);
  assert.doesNotMatch(result.stdout, /now: .*w1/);
});

test('--skip-stopped with --settle: an idle worker stays watched unless its terminal ends in a result JSON (it may be waiting for its reviewer)', async () => {
  const args = [...SKIP, '--settle', '2'];
  let result = await watchFake([W12('idle', 'working')], args, {}, screenOf(WAITING));
  assert.equal(result.code, 0, 'w1 is idle without a result: it stays watched and settles after 2 s');
  assert.doesNotMatch(result.stdout, /skipped:/);
  assert.match(result.stdout, /now: #w1 .* idle/);
  result = await watchFake([W12('idle', 'working')], args, {}, (workspace) => workspace === 'w1' ? FINISHED : WAITING);
  assert.equal(result.code, 3, 'the same worker with a result JSON on its screen is already handled: skipped');
  assert.equal(result.stdout, 'skipped: #w1 (claude/w1) claude t1 idle (already stopped)');
  result = await watchFake([W12('blocked', 'working')], args, {}, screenOf(WAITING));
  assert.match(result.stdout, /^skipped: .* t1 blocked/, 'a blocked worker is skipped whatever --settle says');
  assert.equal(result.code, 3);
});

test('--skip-stopped: probe: without it the same first read reports the stopped workspace at once', async () => {
  const result = await watchFake([W12('idle', 'working')], SKIP.filter((arg) => arg !== '--skip-stopped'));
  assert.equal(result.code, 0);
  assert.equal(result.reads, 1);
  assert.match(result.stdout, /now: #w1 .* idle/);
});

test('--skip-stopped: blocked and exited count as stopped; a pending workspace does not; with none left it exits 0 at once, but keeps waiting for issues', async () => {
  let result = await watchFake([W12('blocked', 'exited')], SKIP);
  assert.equal(result.code, 0);
  assert.equal(result.reads, 1);
  assert.match(result.stdout, /skipped: .* t1 blocked/);
  assert.match(result.stdout, /skipped: every watched workspace was already stopped or gone; nothing to wait for/);
  result = await watchFake([snap(ws('w1', [setup]), ws('w2', [agent('t2', 'working')]))], SKIP);
  assert.equal(result.code, 3, 'pending is not stopped');
  assert.equal(result.stdout, '');
  result = await watchFake([W12('idle', 'blocked')], [...SKIP, '--until-closed', '31'], { 31: ['OPEN', 'OPEN', 'CLOSED'] });
  assert.equal(result.code, 0, 'the issue is watched even though no workspace is left');
  assert.equal(result.stdout.split('\n').filter((line) => line.startsWith('closed:')).join(), 'closed: #31');
  assert.equal(result.reads, 3);
});

const ISSUES = ['--workspace', 'w1', '--interval', '1', '--timeout', '100', '--until-closed', '10', '--until-closed', '11'];

test('--all-closed: waits until every --until-closed issue is closed; without it the first closed one reports', async () => {
  let result = await watchFake([w1('working')], [...ISSUES, '--all-closed'], { 10: ['OPEN', 'CLOSED'], 11: ['OPEN', 'OPEN', 'OPEN', 'CLOSED'] });
  assert.equal(result.code, 0);
  assert.equal(result.reads, 4, 'the second issue closed at the fourth read');
  assert.equal(result.stdout, 'closed: #10\nclosed: #11');
  result = await watchFake([w1('working')], ISSUES, { 10: ['OPEN', 'CLOSED'], 11: ['OPEN', 'OPEN', 'OPEN', 'CLOSED'] });
  assert.equal(result.reads, 2, 'the probe: without the flag the first closed issue reports');
  assert.equal(result.stdout, 'closed: #10');
});

test('--all-closed: a stopped workspace still reports at once; issues already all closed at the first read report at once; it needs --until-closed', async () => {
  let result = await watchFake([w1('working'), w1('blocked')], [...ISSUES, '--all-closed'], { 10: ['CLOSED'], 11: ['OPEN'] });
  assert.equal(result.code, 0);
  assert.equal(result.reads, 2);
  assert.match(result.stdout, /now: .* blocked/);
  assert.doesNotMatch(result.stdout, /closed:/);
  result = await watchFake([w1('working')], [...ISSUES, '--all-closed'], { 10: ['CLOSED'], 11: ['CLOSED'] });
  assert.equal(result.reads, 1);
  assert.equal(result.stdout, 'closed: #10\nclosed: #11');
  result = await watchFake([w1('working')], ['--workspace', 'w1', '--all-closed']);
  assert.equal(result.code, 2);
  assert.equal(result.reads, 0);
});

test('the help text names the three new behaviours', () => {
  const help = cliHelp();
  assert.match(help.stdout, /--skip-stopped/);
  assert.match(help.stdout, /--all-closed/);
  assert.match(help.stdout, /result JSON/);
  assert.match(help.stdout, /"result:" line/);
});

// ---- #35 (portfolio, seen while the conductor ran #34): a worker whose screen is left on a subagent (reviewer) view shows that
// view, not the main conversation, so the screen may not hold its result block. `superset agents read` returns the main
// transcript ("User: …" and "Assistant: …" blocks); its last block being the worker's answer that ends in a result JSON counts too.
const SUBAGENT_VIEW = ['  reviewer (Standards axis)', '  ⎿  Read docs/harness/process.md', '  ⎿  Done (12 tool uses · 40k tokens · 2m)', '',
  '  ← to go back', ...FOOTER].join('\n');
const TRANSCRIPT_DONE = ['User: Read /x/brief.md and follow it.', '', 'Assistant: Starting.', '', 'Assistant: Done.', '', '```json', '{',
  '  "status": "done",', '  "summary": "x",', '  "next_step": "Conductor: archive the probe."', '}', '```'].join('\n');
const TRANSCRIPT_REPAIRED = `${TRANSCRIPT_DONE}\n\nUser: Fix the two findings and report again.`;
const TRANSCRIPT_WAITING = `${TRANSCRIPT_DONE}\n\nUser: Fix the findings.\n\nAssistant: Both reviewers are running in the background; I will report when they finish.`;

test('resultInTranscript: the last block is the worker\'s answer ending in a result JSON; a later message or plain prose is not', () => {
  assert.equal(watcher.resultInTranscript(TRANSCRIPT_DONE), true);
  assert.equal(watcher.resultInTranscript(`${TRANSCRIPT_DONE}\n\n`), true, 'trailing blank rows');
  assert.equal(watcher.resultInTranscript(TRANSCRIPT_REPAIRED), false, 'a message sent after the result: the worker owes a new one');
  assert.equal(watcher.resultInTranscript(TRANSCRIPT_WAITING), false, 'the newest answer is prose');
  for (const text of ['', undefined, 'User: "next_step": "x"\n}']) assert.equal(watcher.resultInTranscript(text), false, String(text));
});

test('result JSON: a screen on a subagent view falls back to the transcript; only idle workspaces whose screen shows no result are read', async () => {
  const transcripts = [];
  const readTranscript = (text) => (workspace, terminal) => { transcripts.push(`${workspace}/${terminal}`); return text; };
  let result = await watchFake([w1('working'), w1('idle')], IDLE_ARGS, {}, screenOf(SUBAGENT_VIEW), readTranscript(TRANSCRIPT_DONE));
  assert.equal(result.code, 0);
  assert.equal(result.reads, 2, 'at the first idle read');
  assert.match(result.stdout, /result: #w1 \(claude\/w1\) claude t1 ends in a result JSON/);
  result = await watchFake([w1('working'), w1('idle')], ['--workspace', 'w1', '--interval', '1', '--timeout', '5', '--settle', '600'], {},
    screenOf(SUBAGENT_VIEW), readTranscript(TRANSCRIPT_WAITING));
  assert.equal(result.code, 3, 'the probe: the same screen with a waiting transcript is not done');
  transcripts.length = 0;
  await watchFake([w1('idle')], IDLE_ARGS, {}, screenOf(FINISHED), readTranscript(TRANSCRIPT_WAITING));
  assert.deepEqual(transcripts, [], 'a screen that shows the result needs no transcript');
  await watchFake([w1('working'), w1('working')], ['--workspace', 'w1', '--interval', '1', '--timeout', '2', '--settle', '600'], {}, screenOf(WAITING), readTranscript(TRANSCRIPT_DONE));
  assert.deepEqual(transcripts, [], 'a working workspace is not read');
});

// ---- the real reads, through fake `superset` and `gh` executables first on PATH (spec #32's testing decision). The fake
// `superset` answers `snapshot` with the next of the snapshots in its directory (the last one repeats), `terminals read` and
// `agents read` with fixed texts, and logs every call; the fake `gh` prints a fixed state and logs its arguments.
const FAKE_SUPERSET = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = __dirname, args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.log'), args.join(' ') + '\\n');
const fail = existsSync(join(dir, 'fail'));
if (fail) { process.stderr.write('superset: not logged in\\n'); process.exit(1); }
if (args[0] === 'snapshot') {
  const snaps = JSON.parse(readFileSync(join(dir, 'snapshots.json'), 'utf8'));
  const counter = join(dir, 'count');
  const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
  writeFileSync(counter, String(n + 1));
  process.stdout.write(JSON.stringify(snaps[Math.min(n, snaps.length - 1)]));
} else if (args[0] === 'terminals' && args[1] === 'read') {
  process.stdout.write(JSON.stringify({ text: readFileSync(join(dir, 'screen.txt'), 'utf8') }));
} else if (args[0] === 'agents' && args[1] === 'read') {
  process.stdout.write(JSON.stringify({ text: readFileSync(join(dir, 'transcript.txt'), 'utf8'), harness: 'claude' }));
} else { process.stderr.write('unexpected: ' + args.join(' ')); process.exit(2); }
`;
const FAKE_GH = `#!/bin/sh
printf '%s\\n' "$*" >> "$(dirname "$0")/gh.log"
cat "$(dirname "$0")/issue-state"
`;

function fakeBin(t, { snapshots, screen = '', transcript = '', issueState = 'OPEN', fail = false }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'worker-watch-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of [['superset', FAKE_SUPERSET], ['gh', FAKE_GH]]) { writeFileSync(join(dir, name), text); chmodSync(join(dir, name), 0o755); }
  writeFileSync(join(dir, 'snapshots.json'), JSON.stringify(snapshots));
  writeFileSync(join(dir, 'screen.txt'), screen);
  writeFileSync(join(dir, 'transcript.txt'), transcript);
  writeFileSync(join(dir, 'issue-state'), `${issueState}\n`);
  if (fail) writeFileSync(join(dir, 'fail'), '');
  const log = (name) => { try { return readFileSync(join(dir, name), 'utf8').trim().split('\n'); } catch { return []; } };
  return { dir, calls: () => log('calls.log'), ghCalls: () => log('gh.log') };
}

const toolPath = fileURLToPath(new URL('./worker-watch.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
/** Run the CLI with the fake executables first on PATH; resolves with its exit code and output. */
function runCli(bin, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [toolPath, ...args], { cwd: repoRoot, env: { ...process.env, PATH: `${bin.dir}${delimiter}${process.env.PATH}` } });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}
const FAST = ['--interval', '0.05', '--timeout', '20'];

test('CLI with a fake superset: a worker going from working to idle exits 0 with was:/now: lines', async (t) => {
  const bin = fakeBin(t, { snapshots: [w1('working'), w1('working'), w1('idle')] });
  const result = await runCli(bin, ['--workspace', 'w1', ...FAST]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, 'was: #w1 (claude/w1) claude t1 working\nnow: #w1 (claude/w1) claude t1 idle\nexit=0');
  assert.deepEqual([...new Set(bin.calls())], ['snapshot --json'], 'without --settle no screen or transcript is read');
});

test('CLI with a fake superset: with --settle the screen, then the transcript of the idle terminal is read, and a result there reports at once', async (t) => {
  const bin = fakeBin(t, { snapshots: [w1('working'), w1('idle')], screen: SUBAGENT_VIEW, transcript: TRANSCRIPT_DONE });
  const result = await runCli(bin, ['--workspace', 'w1', ...FAST, '--settle', '600']);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /result: #w1 \(claude\/w1\) claude t1 ends in a result JSON/);
  assert.deepEqual(bin.calls().slice(-2), ['terminals read --workspace w1 --terminal t1 --local --max-lines 60 --json',
    'agents read --workspace w1 --terminal t1 --local --json']);
});

test('CLI with a fake superset: a failed snapshot read exits 1, bad usage exits 2 without a read, a timeout exits 3', async (t) => {
  let bin = fakeBin(t, { snapshots: [w1('working')], fail: true });
  let result = await runCli(bin, ['--workspace', 'w1', ...FAST]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /cannot read the Paradev snapshot: superset snapshot failed: superset: not logged in/);
  assert.equal(result.stdout, 'exit=1');
  bin = fakeBin(t, { snapshots: [w1('working')] });
  result = await runCli(bin, ['--workspace', 'w1', '--interval', '0']);
  assert.equal(result.code, 2);
  assert.equal(result.stdout, 'exit=2');
  assert.deepEqual(bin.calls(), []);
  result = await runCli(bin, ['--workspace', 'w1', '--interval', '0.05', '--timeout', '0.2']);
  assert.equal(result.code, 3);
  assert.match(result.stderr, /no workspace stopped in 0.2s/);
  assert.equal(result.stdout, 'exit=3', 'the timeout code is in the output, where a trailing echo cannot hide it');
});

test('CLI with a fake gh: --until-closed reads the issue in this checkout\'s origin repository and exits 0 when it is closed', async (t) => {
  const bin = fakeBin(t, { snapshots: [w1('working')], issueState: 'CLOSED' });
  const result = await runCli(bin, ['--workspace', 'w1', ...FAST, '--until-closed', '35']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, 'closed: #35\nexit=0');
  const origin = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: repoRoot, encoding: 'utf8' });
  const repo = watcher.repoFromRemote(origin.stdout);
  assert.deepEqual(bin.ghCalls(), [watcher.issueViewArgs(35, repo).join(' ')]);
});

test('run ends stdout with exit=N for each code and returns the code', async () => {
  const lines = [];
  const code = await run(['--workspace', 'w1', '--interval', '0.001', '--timeout', '0.01'], {
    readSnapshot: () => snap(ws('w1', [agent('t1', 'working')])), readTerminal: () => '', readTranscript: () => '',
    readIssue: () => { throw new Error('no issue is watched here'); }, log: (line) => lines.push(line), error: () => {},
  });
  assert.equal(code, 3);
  assert.deepEqual(lines, ['exit=3']);
  lines.length = 0;
  const done = await run(['--workspace', 'w1'], { readSnapshot: () => snap(ws('w1', [agent('t1', 'idle')])), readTerminal: () => '', readTranscript: () => '', log: (line) => lines.push(line), error: () => {} });
  assert.equal(done, 0);
  assert.deepEqual(lines, ['now: #w1 (claude/w1) claude t1 idle', 'exit=0']);
});

test('resultInTranscript rejects trailing prose after a result JSON block', () => {
  const withProse = `Assistant: Done.\n\`\`\`json\n{\n  "status": "done",\n  "next_step": "merge"\n}\n\`\`\`\nActually wait, I still need to check one more thing.`;
  assert.equal(watcher.resultInTranscript(withProse), false);
});

test('--all-closed timeout message does not claim no issue closed when some are already closed', async () => {
  const result = await watchFake(
    [w1('working')],
    ['--workspace', 'w1', '--until-closed', '24', '--until-closed', '25', '--all-closed', '--interval', '1', '--timeout', '2'],
    { 24: ['CLOSED'], 25: ['OPEN'] },
  );
  assert.equal(result.code, 3);
  assert.doesNotMatch(result.stderr, /no watched issue closed/);
  assert.match(result.stderr, /not every watched issue closed/);
});
