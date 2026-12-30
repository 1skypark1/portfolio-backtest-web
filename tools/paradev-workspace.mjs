#!/usr/bin/env node
/** Paradev and Orca workspace lifecycle, run by `.paradev/config.toml` (#33, spec #32) and `orca.yaml`.
 *
 *   node tools/paradev-workspace.mjs setup     in a new workspace's worktree, after the install step
 *   node tools/paradev-workspace.mjs archive   before Paradev removes the worktree
 *   node tools/paradev-workspace.mjs status    print the reservations
 *
 * setup copies the ignored local Claude settings (`.claude/settings.local.json`) from the original checkout, only when
 * present and never over an existing file. Nothing else is copied: the real data stays in the original checkout, where
 * the data gates run (AGENTS.md). It then reserves a block of ten ports (6100-6109, 6110-6119, ... up to 6299) for the
 * workspace and writes them to `<worktree>/.runtime/paradev.env`, which tools/workspace-ports.mjs reads: the first port
 * is the dev server, the second the E2E preview. Paradev assigns no ports itself. The registry is
 * `<original checkout>/.runtime/paradev/ports.json`: ignored and project-local, never shared Paradev state. archive
 * stops processes left in the worktree (tools/worktree-processes.mjs) and releases the block. Blocks of worktrees that
 * no longer exist are pruned on every write. The range lies outside the 5400-5999 that another project hands out the same
 * way on this machine, clear of X11 (6000-6063), Redis (6379) and the ports browsers refuse (6000, 6566, 6665-6669).
 * Paradev sets SUPERSET_ROOT_PATH (original checkout) and SUPERSET_WORKSPACE_PATH, Orca sets ORCA_ROOT_PATH and
 * ORCA_WORKTREE_PATH; without them the git common dir and
 * the current directory are used. In the original checkout itself nothing is copied or reserved: it keeps 5173 and 4173.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync,
  writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const FIRST_PORT = 6100;
export const BLOCK = 10;
export const LAST_PORT = 6299;
export const ENV_FILE = join('.runtime', 'paradev.env');
export const REGISTRY_DIR = join('.runtime', 'paradev');
const COPY_FILES = [join('.claude', 'settings.local.json')];

/** Copies the ignored local files from the original checkout; returns the relative paths copied. */
export function copyLocalSettings({ root, workspace }) {
  const copied = [];
  for (const rel of COPY_FILES) {
    const from = join(root, rel);
    const to = join(workspace, rel);
    if (!existsSync(from) || !statSync(from).isFile() || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, statSync(from).mode & 0o777);
    copied.push(rel);
  }
  return copied;
}

export function readRegistry(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return { blocks: {} };
    throw error;
  }
  let data;
  try { data = JSON.parse(text); } catch {
    throw new Error(`${file} is not valid JSON; fix or delete it (it only records reserved port blocks)`);
  }
  if (!data || !data.blocks || typeof data.blocks !== 'object' || Array.isArray(data.blocks)) {
    throw new Error(`${file} has no "blocks" object; fix or delete it`);
  }
  return data;
}

function writeRegistry(file, registry) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(registry, null, 2)}\n`);
  renameSync(temp, file);
}

/** One writer at a time: a lock directory next to the registry; a lock older than staleMs is taken over. */
export async function withLock(dir, fn, { timeoutMs = 30_000, staleMs = 60_000, now = () => Date.now() } = {}) {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'ports.lock');
  const until = now() + timeoutMs;
  for (;;) {
    try { mkdirSync(lock); break; } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let age = 0;
      try { age = now() - statSync(lock).mtimeMs; } catch { continue; } // released meanwhile
      if (age > staleMs) { rmSync(lock, { recursive: true, force: true }); continue; }
      if (now() >= until) throw new Error(`${lock} is held; delete it if no workspace setup or archive is running`);
      await delay(100);
    }
  }
  try { return await fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

function answers(port, host) {
  return new Promise((done) => {
    const socket = connect({ port, host });
    socket.setTimeout(500);
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('timeout', () => { socket.destroy(); done(false); });
    socket.once('error', () => done(false));
  });
}

function listenFree(port, host) {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', (error) => done(error.code !== 'EADDRINUSE')); // no IPv6 on the host is not "busy"
    server.listen({ port, host, exclusive: true }, () => server.close(() => done(true)));
  });
}

/** True when no port of the block answers or is bound on loopback (IPv4 or IPv6). The connect check also catches a
 * wildcard listener, which a loopback bind can sit beside on macOS. */
export async function blockFree(base) {
  for (let port = base; port < base + BLOCK; port++) {
    if (await answers(port, '127.0.0.1') || await answers(port, '::1')) return false;
    if (!await listenFree(port, '127.0.0.1') || !await listenFree(port, '::1')) return false;
  }
  return true;
}

function prune(registry, exists) {
  const pruned = [];
  for (const path of Object.keys(registry.blocks)) {
    if (!exists(path)) { pruned.push(path); delete registry.blocks[path]; }
  }
  return pruned;
}

/** Returns the workspace's block, reserving the lowest free one when it has none yet (idempotent). */
export async function reserve({ registryDir, workspace, name = basename(workspace), probe = blockFree,
  exists = existsSync, now = () => new Date() }) {
  return withLock(registryDir, async () => {
    const file = join(registryDir, 'ports.json');
    const registry = readRegistry(file);
    const pruned = prune(registry, exists);
    let entry = registry.blocks[workspace];
    const reused = Boolean(entry);
    if (!entry) {
      const taken = new Set(Object.values(registry.blocks).map((block) => block.base));
      for (let base = FIRST_PORT; base + BLOCK - 1 <= LAST_PORT && !entry; base += BLOCK) {
        if (!taken.has(base) && await probe(base)) entry = { base, name, reserved: now().toISOString() };
      }
      if (!entry) throw new Error(`no free ${BLOCK}-port block in ${FIRST_PORT}-${LAST_PORT}; archive unused workspaces or edit ${file}`);
      registry.blocks[workspace] = entry;
    }
    writeRegistry(file, registry);
    return { ...entry, reused, pruned };
  });
}

/** Removes the workspace's block; returns it, or null when it had none. */
export async function release({ registryDir, workspace, exists = existsSync }) {
  if (!existsSync(join(registryDir, 'ports.json'))) return null;
  return withLock(registryDir, async () => {
    const file = join(registryDir, 'ports.json');
    const registry = readRegistry(file);
    const entry = registry.blocks[workspace] ?? null;
    delete registry.blocks[workspace];
    prune(registry, (path) => path !== workspace && exists(path));
    writeRegistry(file, registry);
    return entry;
  });
}

/** The block's first port serves dev, the second the E2E preview; the rest are spare. */
export function envText(base) {
  return `# Written by tools/paradev-workspace.mjs setup: this workspace's ports are ${base}-${base + BLOCK - 1}.\n`
    + `PBL_DEV_PORT=${base}\nPBL_E2E_PORT=${base + 1}\n`;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** Without Paradev's or Orca's variables the worktree is git's top level (never a subfolder) and the original checkout is the
 * one holding the git common dir. */
export function locate(env = process.env, cwd = process.cwd()) {
  // Real paths: lsof and /proc report a process's working directory without symlinks (tools/worktree-processes.mjs).
  const workspace = realpathSync(env.SUPERSET_WORKSPACE_PATH || env.ORCA_WORKTREE_PATH || git(cwd, 'rev-parse', '--show-toplevel'));
  const root = realpathSync(env.SUPERSET_ROOT_PATH || env.ORCA_ROOT_PATH
    || dirname(git(workspace, 'rev-parse', '--path-format=absolute', '--git-common-dir')));
  return { workspace, root, registryDir: join(root, REGISTRY_DIR), isMain: workspace === root };
}

async function main(command) {
  if (!['setup', 'archive', 'status'].includes(command)) {
    console.error('Usage: node tools/paradev-workspace.mjs setup|archive|status');
    return 2;
  }
  const { workspace, root, registryDir, isMain } = locate();
  if (command === 'status') {
    const registry = readRegistry(join(registryDir, 'ports.json'));
    const rows = Object.entries(registry.blocks).sort(([, a], [, b]) => a.base - b.base);
    if (!rows.length) console.log('No reserved port blocks.');
    for (const [path, block] of rows) {
      console.log(`${block.base}-${block.base + BLOCK - 1}  ${block.name}  ${path}${existsSync(path) ? '' : '  (gone)'}`);
    }
    return 0;
  }
  if (isMain) {
    console.log(`${command}: this is the original checkout (${root}); nothing to copy, reserve or release.`);
    return 0;
  }
  if (command === 'setup') {
    const copied = copyLocalSettings({ root, workspace });
    console.log(copied.length ? `Copied from ${root}: ${copied.join(', ')}` : `Nothing to copy from ${root}.`);
    const block = await reserve({ registryDir, workspace, name: process.env.SUPERSET_WORKSPACE_NAME || basename(workspace) });
    mkdirSync(join(workspace, '.runtime'), { recursive: true });
    writeFileSync(join(workspace, ENV_FILE), envText(block.base));
    for (const path of block.pruned) console.log(`Released the block of a removed worktree: ${path}`);
    console.log(`${block.reused ? 'Kept' : 'Reserved'} ports ${block.base}-${block.base + BLOCK - 1}; dev ${block.base}, E2E ${block.base + 1} in ${ENV_FILE}.`);
    return 0;
  }
  let failed = false; // archive
  try {
    const { createProcessManager } = await import('./worktree-processes.mjs');
    const manager = createProcessManager();
    const stopped = await manager.stopWorktree(workspace);
    console.log(stopped.length
      ? `Stopped ${stopped.map((p) => `${p.name} ${p.pid}`).join(', ')}`
      : 'No processes left in the worktree.');
    for (const error of manager.errors) console.error(`process cleanup: ${error.name || ''} ${error.pid ?? ''} ${error.error}`);
  } catch (error) {
    failed = true;
    console.error(`process cleanup failed: ${error.message}`);
  }
  const block = await release({ registryDir, workspace });
  console.log(block ? `Released ports ${block.base}-${block.base + BLOCK - 1}.` : 'No port block was reserved.');
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv[2]).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
