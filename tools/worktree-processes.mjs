/** Stops the processes left in a worktree, for `tools/paradev-workspace.mjs archive` (#33). macOS and Linux only.
 * All selection and termination decisions are injectable. Ported from another project's tools/processes.mjs without its
 * Windows branch and its launcher tracking.
 *
 * The table is BSD-style `ps axww -o pid=,ppid=,pgid=,lstart=,command=` (macOS and Linux procps). lstart is five
 * fields; command is the untouched remainder. LC_ALL=C fixes date names. A process is identified by pid and lstart
 * together, so a reused pid is never signalled.
 * A process is selected when its command line or executable names the worktree path, or when it is an orphan (parent
 * missing, PID 1 or launchd/systemd/init) whose working directory is inside the worktree: a detached `npm run dev` has
 * relative command lines and BSD ps shows no cwd, so macOS asks `lsof` and Linux reads /proc/<pid>/cwd. A cwd match
 * counts only for an orphan: a cd into the worktree must not select a live terminal's job or an agent session. The
 * descendants of a selected process are stopped with it, children first. A failed or partial cwd lookup only selects
 * fewer processes. lsof under LC_ALL=C escapes non-ASCII path bytes, so a non-ASCII worktree path never matches by cwd.
 * Never selected: this process and its ancestors, PID 1, and anything named in keepNames (shells, agents, editors).
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readlink } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const exec = promisify(execFile);
export const keepNames = new Set([
  'code', 'codex', 'claude', 'terminal', 'iterm', 'iterm2', 'zsh', 'bash', 'sh', 'fish', 'pwsh',
  'login', 'sshd', 'finder', 'tmux', 'screen', 'launchd', 'systemd', 'init', 'kernel_task', 'kthreadd',
  'windowserver', 'electron', 'vim', 'nvim', 'vi', 'emacs', 'nano', 'less', 'cursor', 'zed', 'idea', 'webstorm',
  'pycharm', 'superset', 'paradev',
]);

export function parsePsOutput(text) {
  const rows = [];
  let skippedRows = 0;
  for (const line of text.split(/\r?\n/).filter((line) => line.trim())) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)(?:\s+(.*))?$/);
    if (!match) { skippedRows++; continue; }
    const command = match[5] ?? '';
    // macOS emits unquoted bundle executable paths even when the .app name has spaces.
    const executable = command.match(/^"([^"]+)"|^'([^']+)'|^(\/.*?\.app\/Contents\/MacOS\/[^\s]+)|^(\S+)/);
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]),
      start: match[4].replace(/\s+/g, ' '), command, executable: executable?.slice(1).find(Boolean) ?? '' });
  }
  Object.defineProperty(rows, 'skippedRows', { value: skippedRows });
  return rows;
}

export async function listProcesses() {
  const { stdout } = await exec('ps', ['axww', '-o', 'pid=,ppid=,pgid=,lstart=,command='],
    { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 32 * 1024 * 1024 });
  return parsePsOutput(stdout);
}

/** lsof -Fn field output: a `p<pid>` line starts each process, `n<path>` names its cwd. */
export function parseLsofCwds(stdout) {
  const cwds = new Map();
  let current = null;
  for (const line of stdout.split('\n')) {
    if (line.startsWith('p')) current = Number(line.slice(1)) || null;
    else if (line.startsWith('n') && current) cwds.set(current, line.slice(1));
  }
  return cwds;
}

/** Working directories for pids, as Map<pid, path>; processes that vanished or belong to another user are simply
 * absent. lsof exits 1 when any requested pid is missing, so its output is still used when present. */
export async function listCwds(pids, platform = process.platform) {
  const cwds = new Map();
  if (platform === 'linux') {
    await Promise.all(pids.map(async (id) => {
      try { cwds.set(id, await readlink(`/proc/${id}/cwd`)); } catch { /* gone or not ours */ }
    }));
    return cwds;
  }
  const warnings = [];
  for (let i = 0; i < pids.length; i += 200) {
    let stdout;
    try {
      ({ stdout } = await exec(existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof',
        ['-a', '-d', 'cwd', '-Fn', '-p', pids.slice(i, i + 200).join(',')],
        { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 32 * 1024 * 1024 }));
    } catch (error) {
      if (error.code !== 1 || typeof error.stdout !== 'string') throw error;
      // Exit 1 with silent stderr means only that some pid had gone; anything else may hide a denial.
      if (error.stderr?.trim()) warnings.push(error.stderr.trim().split('\n')[0]);
      stdout = error.stdout;
    }
    for (const [id, dir] of parseLsofCwds(stdout)) cwds.set(id, dir);
  }
  if (warnings.length) Object.defineProperty(cwds, 'warnings', { value: warnings });
  return cwds;
}

export function insideWorktree(dir, root) {
  const path = root.replace(/\/+$/, '');
  return !!dir && (dir === path || dir.startsWith(`${path}/`));
}

export function matchesWorktree(value, root) {
  const escaped = root.replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Also require a left boundary: /other/repo must not match /repo embedded in another path.
  return new RegExp(`(?:^|[\\s"'=])${escaped}(?=[/"'\\s]|$)`).test(value ?? '');
}

const nameOf = (p) => basename(p.executable || '').replace(/^-/, '').toLowerCase();

function ancestors(all, pid) {
  const byId = new Map(all.map((p) => [p.pid, p]));
  const ids = new Set([1]);
  while (pid > 0 && !ids.has(pid)) {
    ids.add(pid);
    pid = byId.get(pid)?.ppid ?? 0;
  }
  return ids;
}

/** The roots and everything below them, children before their parent. */
function withDescendants(all, roots) {
  const visited = new Set();
  const ordered = [];
  const byId = new Map(all.map((p) => [p.pid, p]));
  const children = new Map();
  for (const p of all) {
    if (!byId.has(p.ppid)) continue;
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  function visit(pid) {
    if (visited.has(pid)) return;
    visited.add(pid);
    for (const p of children.get(pid) ?? []) visit(p.pid);
    if (byId.has(pid)) ordered.push(byId.get(pid));
  }
  for (const pid of roots) visit(pid);
  return ordered;
}

export function createProcessManager({ pid = process.pid, list, cwds,
  kill = async (target, signal) => { process.kill(target, signal); },
  sleep = (ms) => delay(ms), now = () => Date.now(), graceMs = 2000,
} = {}) {
  // A synthetic process table must never be paired with the host's real working directories.
  const lookupCwds = cwds ?? (list ? async () => new Map() : (pids) => listCwds(pids));
  list ??= () => listProcesses();
  const protectedIds = new Set([pid, 1]);
  const protectedGroups = new Set();
  const errors = [];

  function protect(all) {
    for (const id of ancestors(all, pid)) protectedIds.add(id);
    for (const p of all) if (protectedIds.has(p.pid) && p.pgid > 0) protectedGroups.add(p.pgid);
  }
  const eligible = (p) => p && p.pid > 1 && !protectedIds.has(p.pid) && !!p.start && !keepNames.has(nameOf(p));
  const same = (p, q) => q && p.pid === q.pid && p.start === q.start;
  function record(error, by, p) {
    errors.push({ pid: p?.pid ?? null, name: p ? nameOf(p) : '', by,
      error: `${error.code ? `${error.code}: ` : ''}${error.message ?? error}` });
  }
  /** A fresh table; with `tolerate`, two failed listings give null instead of throwing. */
  async function snapshot(by, { tolerate = false } = {}) {
    for (let attempt = 0; attempt < (tolerate ? 2 : 1); attempt++) {
      try {
        const all = await list();
        if (all.skippedRows) record(new Error(`Skipped ${all.skippedRows} unparsable ps row(s)`), by);
        protect(all);
        return all;
      } catch (error) {
        record(error, by);
        if (!tolerate) throw error;
      }
    }
    return null;
  }
  async function signal(target, kind, by, p) {
    try { await kill(target, kind); return true; } catch (error) {
      if (error.code !== 'ESRCH') record(error, by, p);
      return false;
    }
  }

  async function stop(seeds, all, by) {
    const roots = seeds.map((p) => all.find((q) => same(p, q))).filter(eligible);
    const unique = new Map(withDescendants(all, roots.map((p) => p.pid)).map((p) => [p.pid, p]));
    const stopped = [];
    for (const p of unique.values()) {
      if (!eligible(p)) continue;
      // Re-list immediately before signalling; a stale table entry is never enough.
      try {
        let current = await snapshot(by, { tolerate: true });
        if (!current) continue;
        const live = current.find((q) => same(p, q));
        if (!eligible(live)) continue;
        // Only signal a process group whose one member is this process. Never own or ancestor groups, and never a
        // group holding anything else.
        const members = current.filter((q) => q.pgid === live.pgid);
        const groupSafe = live.pgid > 1 && !protectedGroups.has(live.pgid) && members.length === 1;
        if (!await signal(groupSafe ? -live.pgid : p.pid, 'SIGTERM', by, live)) continue;
        stopped.push({ pid: p.pid, name: nameOf(live), by });
        const deadline = now() + graceMs;
        while (now() < deadline) {
          current = await snapshot(by, { tolerate: true });
          if (!current || !current.some((q) => same(p, q))) break;
          await sleep(Math.min(100, Math.max(1, deadline - now())));
        }
        // Escalate only the verified pid: an exec into a protected program during grace must not be killed.
        current = await snapshot(by, { tolerate: true });
        const survivor = current?.find((q) => same(p, q));
        if (eligible(survivor)) await signal(p.pid, 'SIGKILL', by, survivor);
      } catch (error) {
        record(error, by, p); // A failed process never prevents attempts on the remaining set.
      }
    }
    return stopped;
  }

  return {
    errors,
    /** Stops what is left in the worktree; returns `{ pid, name, by }` for each process signalled. The first listing
     * throws when ps fails: nothing is guessed. */
    async stopWorktree(root) {
      const all = await snapshot('path');
      const byPath = all.filter((p) => eligible(p)
        && (matchesWorktree(p.command, root) || matchesWorktree(p.executable, root)));
      const stopped = await stop(byPath, all, 'path');
      // Path cleanup can take seconds of grace; a fresh table also sees processes started meanwhile.
      const table = (stopped.length && await snapshot('cwd', { tolerate: true })) || all;
      const byId = new Map(table.map((p) => [p.pid, p]));
      const seen = new Set(byPath.map((p) => p.pid));
      const reapers = new Set(['launchd', 'systemd', 'init']);
      const orphan = (p) => p.ppid <= 1 || !byId.has(p.ppid) || reapers.has(nameOf(byId.get(p.ppid)));
      const rest = table.filter((p) => eligible(p) && !seen.has(p.pid) && orphan(p));
      let dirs = new Map();
      try { dirs = await lookupCwds(rest.map((p) => p.pid)); } catch (error) { record(error, 'cwd'); }
      for (const warning of dirs.warnings ?? []) record(new Error(warning), 'cwd');
      const byCwd = rest.filter((p) => insideWorktree(dirs.get(p.pid), root));
      return [...stopped, ...await stop(byCwd, table, 'cwd')];
    },
  };
}
