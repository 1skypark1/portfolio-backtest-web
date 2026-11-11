/** Synthetic process tables, except the last test, which stops one child it started itself in a temporary directory. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProcessManager, insideWorktree, matchesWorktree, parseLsofCwds, parsePsOutput } from './worktree-processes.mjs';

const WT = '/w/ws-a';
const T0 = 'Mon Nov 9 10:00:00 2026';
const proc = (pid, ppid, command, extra = {}) =>
  ({ pid, ppid, pgid: pid, start: T0, command, executable: command.split(' ')[0], ...extra });

/** A manager over a table that drops a process once it is signalled (or only on SIGKILL for `stubborn` pids). */
function fake(table, { cwds = {}, stubborn = [], self = 900 } = {}) {
  let rows = [...table];
  const signals = [];
  let clock = 0;
  const manager = createProcessManager({
    pid: self,
    list: async () => rows.map((row) => ({ ...row })),
    cwds: async (pids) => new Map(pids.filter((id) => cwds[id]).map((id) => [id, cwds[id]])),
    kill: async (target, signal) => {
      signals.push([target, signal]);
      const gone = (row) => (target < 0 ? row.pgid === -target : row.pid === target)
        && (signal === 'SIGKILL' || !stubborn.includes(row.pid));
      rows = rows.filter((row) => !gone(row));
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    graceMs: 300,
  });
  return { manager, signals, alive: () => rows.map((row) => row.pid) };
}

const base = [
  proc(1, 0, '/sbin/launchd'),
  proc(800, 1, '/bin/zsh'),
  proc(900, 800, 'node tools/paradev-workspace.mjs archive'),
];

test('a process whose command line names the worktree is stopped, its children first', async () => {
  const { manager, signals, alive } = fake([...base,
    proc(100, 1, `node ${WT}/node_modules/.bin/vite`),
    proc(101, 100, 'esbuild --service', { pgid: 100 }),
    proc(200, 1, 'node /w/ws-b/node_modules/.bin/vite'),
    proc(201, 1, `node ${WT}-other/node_modules/.bin/vite`),
  ]);
  const stopped = await manager.stopWorktree(WT);
  assert.deepEqual(stopped.map((p) => p.pid), [101, 100]);
  assert.deepEqual(signals, [[101, 'SIGTERM'], [-100, 'SIGTERM']], 'the group is signalled once the parent is alone in it');
  assert.deepEqual(alive(), [1, 800, 900, 200, 201], 'another workspace and a path that only shares a prefix are untouched');
  assert.deepEqual(manager.errors, []);
});

test('an orphan working inside the worktree is stopped; a terminal job there is not', async () => {
  const { manager, alive } = fake([...base,
    proc(300, 1, 'npm run dev'),
    proc(301, 300, 'node node_modules/.bin/vite'),
    proc(400, 800, 'npm run dev'),
    proc(500, 1, 'npm run dev'),
  ], { cwds: { 300: WT, 301: WT, 400: `${WT}/src`, 500: '/w/ws-b' } });
  const stopped = await manager.stopWorktree(WT);
  assert.deepEqual(stopped.map((p) => [p.pid, p.by]), [[301, 'cwd'], [300, 'cwd']]);
  assert.deepEqual(alive(), [1, 800, 900, 400, 500]);
});

test('shells, agents and this process\'s own ancestors are never stopped', async () => {
  const { manager, signals } = fake([
    proc(1, 0, '/sbin/launchd'),
    proc(800, 1, `node ${WT}/runner.js`),
    proc(900, 800, 'node tools/paradev-workspace.mjs archive'),
    proc(600, 1, `/bin/zsh -c cd ${WT}`),
    proc(601, 1, `claude --add-dir ${WT}`),
    proc(602, 1, '-zsh'),
  ], { cwds: { 602: WT } });
  assert.deepEqual(await manager.stopWorktree(WT), []);
  assert.deepEqual(signals, []);
});

test('a process that ignores SIGTERM is killed after the grace period', async () => {
  const { manager, signals, alive } = fake([...base, proc(100, 1, `node ${WT}/server.js`)], { stubborn: [100] });
  await manager.stopWorktree(WT);
  assert.deepEqual(signals, [[-100, 'SIGTERM'], [100, 'SIGKILL']]);
  assert.ok(!alive().includes(100));
});

test('a pid reused by another process between the listing and the signal is left alone', async () => {
  let calls = 0;
  const signals = [];
  const manager = createProcessManager({
    pid: 900,
    list: async () => [...base, calls++ === 0
      ? proc(100, 1, `node ${WT}/server.js`)
      : proc(100, 1, 'postgres', { start: 'Mon Nov 9 10:05:00 2026' })],
    kill: async (target, signal) => { signals.push([target, signal]); },
  });
  assert.deepEqual(await manager.stopWorktree(WT), []);
  assert.deepEqual(signals, []);
});

test('a failing ps stops nothing and throws', async () => {
  const manager = createProcessManager({ pid: 900, list: async () => { throw new Error('ps failed'); }, kill: async () => assert.fail() });
  await assert.rejects(manager.stopWorktree(WT), /ps failed/);
});

test('a failing kill is recorded and the rest is still attempted', async () => {
  const signals = [];
  let rows = [...base, proc(100, 1, `node ${WT}/a.js`), proc(110, 1, `node ${WT}/b.js`)];
  const manager = createProcessManager({
    pid: 900,
    list: async () => rows,
    kill: async (target, signal) => {
      signals.push([target, signal]);
      if (target === -100) throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
      rows = rows.filter((row) => row.pgid !== -target);
    },
  });
  const stopped = await manager.stopWorktree(WT);
  assert.deepEqual(stopped.map((p) => p.pid), [110]);
  assert.match(manager.errors[0].error, /EPERM: not permitted/);
  assert.equal(manager.errors[0].pid, 100);
});

test('path matching needs a boundary on both sides', () => {
  assert.ok(matchesWorktree(`node ${WT}/x.js`, WT));
  assert.ok(matchesWorktree(`vite --root=${WT}`, WT));
  assert.ok(matchesWorktree(`cat "${WT}"`, `${WT}/`));
  assert.ok(!matchesWorktree(`node ${WT}2/x.js`, WT));
  assert.ok(!matchesWorktree(`node /other${WT}/x.js`, WT));
  assert.ok(insideWorktree(`${WT}/src`, WT) && insideWorktree(WT, `${WT}/`));
  assert.ok(!insideWorktree(`${WT}-b`, WT) && !insideWorktree(undefined, WT));
});

test('ps and lsof output is parsed, and an unparsable ps row is counted', () => {
  const rows = parsePsOutput([
    '  101     1   101 Mon Nov  9 10:00:00 2026 node /w/a/server.js --port 5600',
    '  102   101   101 Mon Nov  9 10:00:01 2026 /Applications/Some App.app/Contents/MacOS/App --flag',
    '  103     1   103 Mon Nov  9 10:00:02 2026',
    'garbage',
  ].join('\n'));
  assert.deepEqual(rows.map((p) => [p.pid, p.ppid, p.pgid, p.start, p.executable]), [
    [101, 1, 101, 'Mon Nov 9 10:00:00 2026', 'node'],
    [102, 101, 101, 'Mon Nov 9 10:00:01 2026', '/Applications/Some App.app/Contents/MacOS/App'],
    [103, 1, 103, 'Mon Nov 9 10:00:02 2026', ''],
  ]);
  assert.equal(rows.skippedRows, 1);
  assert.deepEqual([...parseLsofCwds('p101\nfcwd\nn/w/a\np102\nfcwd\nn/w/b c\n')], [[101, '/w/a'], [102, '/w/b c']]);
});

test('with the real ps: a child started on a path inside a temporary worktree is stopped', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-processes-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', join(dir, 'marker')], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const exited = new Promise((done) => child.once('exit', (code, signal) => done(signal)));
  await new Promise((done) => child.once('spawn', done));
  const manager = createProcessManager();
  const stopped = await manager.stopWorktree(dir);
  assert.deepEqual(stopped.map((p) => p.pid), [child.pid]);
  assert.equal(await exited, 'SIGTERM');
});
