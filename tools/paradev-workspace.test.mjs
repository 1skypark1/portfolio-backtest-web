/** Temporary directories only: no test here reads the real registry or reserves from it. The CLI test runs the real
 * archive cleanup, which finds nothing to stop under its temporary directory. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BLOCK, FIRST_PORT, LAST_PORT, blockFree, copyLocalSettings, envText, locate, readRegistry, release, reserve,
  withLock } from './paradev-workspace.mjs';
import { devPort, e2ePort } from './workspace-ports.mjs';

const tool = fileURLToPath(new URL('./paradev-workspace.mjs', import.meta.url));
const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'paradev-ws-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const free = async () => true;
const always = () => true;

/** Runs the CLI as Paradev does: the two paths come from its environment variables. */
function cli(command, { root, workspace, name }) {
  const env = { ...process.env, SUPERSET_ROOT_PATH: root, SUPERSET_WORKSPACE_PATH: workspace };
  if (name) env.SUPERSET_WORKSPACE_NAME = name;
  return spawnSync(process.execPath, [tool, command], { cwd: workspace, env, encoding: 'utf8' });
}

test('the blocks are ten ports each, 6100-6299: outside the 5400-5999 of another project on the same machine', () => {
  assert.equal(FIRST_PORT, 6100);
  assert.equal(LAST_PORT, 6299);
  assert.equal(BLOCK, 10);
});

test('setup copies the ignored local Claude settings, keeps their mode and never overwrites', (t) => {
  const dir = scratch(t);
  const root = join(dir, 'main');
  const workspace = join(dir, 'ws');
  mkdirSync(join(root, '.claude'), { recursive: true });
  mkdirSync(workspace);
  writeFileSync(join(root, '.claude', 'settings.local.json'), '{"from":"main"}\n', { mode: 0o600 });
  writeFileSync(join(root, '.env'), 'SECRET=1\n');

  assert.deepEqual(copyLocalSettings({ root, workspace }), ['.claude/settings.local.json']);
  assert.equal(readFileSync(join(workspace, '.claude', 'settings.local.json'), 'utf8'), '{"from":"main"}\n');
  assert.equal(statSync(join(workspace, '.claude', 'settings.local.json')).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(workspace, '.env')), 'nothing else is copied');

  writeFileSync(join(workspace, '.claude', 'settings.local.json'), 'kept\n');
  assert.deepEqual(copyLocalSettings({ root, workspace }), [], 'a second run copies nothing');
  assert.equal(readFileSync(join(workspace, '.claude', 'settings.local.json'), 'utf8'), 'kept\n');
});

test('setup tolerates an original checkout without local Claude settings', (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, 'main'));
  mkdirSync(join(dir, 'ws'));
  assert.deepEqual(copyLocalSettings({ root: join(dir, 'main'), workspace: join(dir, 'ws') }), []);
});

test('reserve hands out the lowest free block, is idempotent and skips taken or busy blocks', async (t) => {
  const registryDir = join(scratch(t), 'registry');
  const a = await reserve({ registryDir, workspace: '/w/a', probe: free, exists: always });
  assert.equal(a.base, 6100);
  assert.equal(a.reused, false);
  const again = await reserve({ registryDir, workspace: '/w/a', probe: free, exists: always });
  assert.equal(again.base, 6100);
  assert.equal(again.reused, true);
  const busy = new Set([6110]);
  const b = await reserve({ registryDir, workspace: '/w/b', probe: async (base) => !busy.has(base), exists: always });
  assert.equal(b.base, 6120, 'the taken block and the listening block are skipped');
  assert.deepEqual(Object.keys(readRegistry(join(registryDir, 'ports.json')).blocks).sort(), ['/w/a', '/w/b']);
});

test('two workspaces set up at the same moment never share a block', async (t) => {
  const registryDir = join(scratch(t), 'registry');
  const blocks = await Promise.all(['a', 'b', 'c', 'd'].map((name) =>
    reserve({ registryDir, workspace: `/w/${name}`, probe: free, exists: always })));
  assert.deepEqual(blocks.map((block) => block.base).sort(), [6100, 6110, 6120, 6130]);
});

test('reserve drops the block of a worktree that is gone and hands its ports out again', async (t) => {
  const registryDir = join(scratch(t), 'registry');
  await reserve({ registryDir, workspace: '/w/gone', probe: free, exists: always });
  const next = await reserve({ registryDir, workspace: '/w/new', probe: free, exists: (path) => path !== '/w/gone' });
  assert.deepEqual(next.pruned, ['/w/gone']);
  assert.equal(next.base, 6100);
  assert.deepEqual(Object.keys(readRegistry(join(registryDir, 'ports.json')).blocks), ['/w/new']);
});

test('reserve fails clearly when the range is exhausted', async (t) => {
  const registryDir = join(scratch(t), 'registry');
  await assert.rejects(reserve({ registryDir, workspace: '/w/x', probe: async () => false, exists: always }),
    new RegExp(`no free ${BLOCK}-port block in ${FIRST_PORT}-${LAST_PORT}`));
});

test('release gives back only this workspace\'s block and reports a missing block as null', async (t) => {
  const registryDir = join(scratch(t), 'registry');
  assert.equal(await release({ registryDir, workspace: '/w/a' }), null, 'no registry yet');
  await reserve({ registryDir, workspace: '/w/a', probe: free, exists: always });
  await reserve({ registryDir, workspace: '/w/b', probe: free, exists: always });
  const released = await release({ registryDir, workspace: '/w/a', exists: always });
  assert.equal(released.base, 6100);
  assert.deepEqual(Object.keys(readRegistry(join(registryDir, 'ports.json')).blocks), ['/w/b']);
  assert.equal(await release({ registryDir, workspace: '/w/a', exists: always }), null);
  const c = await reserve({ registryDir, workspace: '/w/c', probe: free, exists: always });
  assert.equal(c.base, 6100, 'the released block is handed out again');
});

test('readRegistry rejects null or non-object blocks', (t) => {
  const dir = scratch(t);
  const file = join(dir, 'ports.json');
  writeFileSync(file, '{"blocks":null}');
  assert.throws(() => readRegistry(file), /no "blocks" object/);
});

test('a stale lock is taken over; a live one times out with the lock path', async (t) => {
  const dir = join(scratch(t), 'registry');
  mkdirSync(join(dir, 'ports.lock'), { recursive: true });
  let clock = statSync(join(dir, 'ports.lock')).mtimeMs;
  await assert.rejects(withLock(dir, async () => 1, { timeoutMs: 0, staleMs: 60_000, now: () => clock }), /ports\.lock is held/);
  clock += 120_000;
  assert.equal(await withLock(dir, async () => 'ran', { staleMs: 60_000, now: () => clock }), 'ran');
  assert.ok(!existsSync(join(dir, 'ports.lock')), 'the lock is released after the work');
});

test('a corrupt registry fails with a fix hint instead of being overwritten', (t) => {
  const file = join(scratch(t), 'ports.json');
  writeFileSync(file, '{ not json');
  assert.throws(() => readRegistry(file), /not valid JSON; fix or delete it/);
  writeFileSync(file, '{"blocks": []}');
  assert.throws(() => readRegistry(file), /no "blocks" object/);
});

test('the env file it writes gives dev the first port of the block and E2E the second', (t) => {
  const file = join(scratch(t), 'paradev.env');
  writeFileSync(file, envText(6130));
  assert.equal(devPort({ env: {}, file }), 6130);
  assert.equal(e2ePort({ env: {}, file }), 6131);
});

test('blockFree sees a listener anywhere in the block, including a wildcard one', async (t) => {
  const server = createServer();
  await new Promise((done) => server.listen({ port: 0 }, done)); // wildcard bind on an ephemeral port
  t.after(() => server.close());
  const { port } = server.address();
  assert.equal(await blockFree(port - 3), false);
});

test('the CLI sets a workspace up, lists it, and archive gives the block back', (t) => {
  const dir = scratch(t);
  const root = join(dir, 'main');
  const workspace = join(dir, 'ws');
  mkdirSync(join(root, '.claude'), { recursive: true });
  mkdirSync(workspace);
  writeFileSync(join(root, '.claude', 'settings.local.json'), '{}\n');
  const registry = join(root, '.runtime', 'paradev', 'ports.json');

  const setup = cli('setup', { root, workspace, name: '#33 probe' });
  assert.equal(setup.status, 0, setup.stderr);
  assert.match(setup.stdout, /Copied from .*: \.claude\/settings\.local\.json/);
  assert.ok(existsSync(join(workspace, '.claude', 'settings.local.json')));
  const { base } = readRegistry(registry).blocks[workspace];
  assert.ok(base >= 6100 && base <= 6290 && base % 10 === 0, `block base ${base}`);
  assert.equal(readFileSync(join(workspace, '.runtime', 'paradev.env'), 'utf8'), envText(base));
  assert.match(setup.stdout, new RegExp(`Reserved ports ${base}-${base + 9}`));

  const again = cli('setup', { root, workspace });
  assert.match(again.stdout, new RegExp(`Kept ports ${base}-${base + 9}`), 'a second setup keeps the block');

  const status = cli('status', { root, workspace });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, new RegExp(`^${base}-${base + 9}  #33 probe  ${workspace}$`, 'm'));

  const archive = cli('archive', { root, workspace });
  assert.equal(archive.status, 0, archive.stderr);
  assert.match(archive.stdout, /No processes left in the worktree\./);
  assert.match(archive.stdout, new RegExp(`Released ports ${base}-${base + 9}\\.`));
  assert.deepEqual(readRegistry(registry).blocks, {});
  assert.match(cli('status', { root, workspace }).stdout, /No reserved port blocks\./);
});

test('the CLI does nothing in the original checkout and rejects unknown commands', (t) => {
  const root = scratch(t);
  for (const command of ['setup', 'archive']) {
    const run = cli(command, { root, workspace: root });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /original checkout .* nothing to copy, reserve or release/);
  }
  assert.ok(!existsSync(join(root, '.runtime')), 'no env file and no registry: it keeps 5173 and 4173');
  const unknown = cli('nope', { root, workspace: root });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Usage: node tools\/paradev-workspace\.mjs setup\|archive\|status/);
});

test('without Paradev\'s variables a subfolder resolves to the worktree top level and the checkout holding .git', () => {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8' }).trim();
  const where = locate({}, join(top, 'tools'));
  assert.equal(where.workspace, top);
  assert.ok(existsSync(join(where.root, '.git')));
  assert.equal(where.registryDir, join(where.root, '.runtime', 'paradev'));
});

test('.paradev/config.toml installs, sets up, runs dev and archives, local only', () => {
  const config = readFileSync(join(repo, '.paradev', 'config.toml'), 'utf8');
  for (const line of ['"npm ci"', 'python3.12 -m venv .venv', '.venv/bin/pip install -r requirements.txt',
    'node tools/paradev-workspace.mjs setup', 'run = "npm run dev"', 'node tools/paradev-workspace.mjs archive']) {
    assert.ok(config.includes(line), line);
  }
  assert.doesNotMatch(config, /^\[(setup\.cloud|ports\.)/m, 'no cloud setup and no Paradev port settings (#32)');
  assert.doesNotMatch(config, /update_data|data\/(raw|normalized)|public\/data/, 'the real data is never put in a workspace');
});

test("Orca's variables name the worktree and the original checkout when Paradev's are absent", (t) => {
  const dir = scratch(t);
  for (const name of ['root', 'ws', 'other']) mkdirSync(join(dir, name));
  const orca = { ORCA_ROOT_PATH: join(dir, 'root'), ORCA_WORKTREE_PATH: join(dir, 'ws') };
  const where = locate(orca, join(dir, 'root'));
  assert.equal(where.workspace, realpathSync(join(dir, 'ws')));
  assert.equal(where.root, realpathSync(join(dir, 'root')));
  assert.equal(where.isMain, false);
  assert.equal(locate({ ...orca, SUPERSET_WORKSPACE_PATH: join(dir, 'other') }).workspace, realpathSync(join(dir, 'other')));
});

test('orca.yaml runs the same install, setup and archive steps as .paradev/config.toml', () => {
  const config = readFileSync(join(repo, '.paradev', 'config.toml'), 'utf8');
  const section = (name) => new RegExp(`^\\[${name}\\][^\\n]*\\n((?:(?!\\[)[^\\n]*\\n?)*)`, 'm').exec(config)[1];
  const commands = (name) => [...section(name).matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);
  const orca = readFileSync(join(repo, 'orca.yaml'), 'utf8');
  const script = (name) => new RegExp(`^  ${name}: \\|\\n((?:    [^\\n]*\\n?)+)`, 'm').exec(orca)[1].trim().split(/\n\s*/);
  assert.deepEqual(script('setup'), [...commands('install'), ...commands('setup')]);
  assert.deepEqual(script('archive'), commands('archive'));
  assert.doesNotMatch(orca, /environmentRecipes/, 'no cloud or VM environment');
});

test('the personal override, the workspace env file and the port registry are ignored by git', () => {
  for (const path of ['.paradev/config.local.toml', '.runtime/paradev.env', '.runtime/paradev/ports.json']) {
    const run = spawnSync('git', ['check-ignore', '-q', path], { cwd: repo });
    assert.equal(run.status, 0, `${path} is not ignored`);
  }
  const shared = spawnSync('git', ['check-ignore', '-q', '.paradev/config.toml'], { cwd: repo });
  assert.equal(shared.status, 1, 'the shared .paradev/config.toml is tracked');
});

test('a workspace path given through a symlink is recorded by its real path', (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, 'main'));
  mkdirSync(join(dir, 'real-ws'));
  symlinkSync(join(dir, 'real-ws'), join(dir, 'link-ws'));
  const where = locate({ SUPERSET_ROOT_PATH: join(dir, 'main'), SUPERSET_WORKSPACE_PATH: join(dir, 'link-ws') });
  assert.equal(where.workspace, join(dir, 'real-ws'));
});
