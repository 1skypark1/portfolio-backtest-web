#!/usr/bin/env node
/** PreToolUse hook for Antigravity CLI (`agy`) seats on this repository, registered in .agents/hooks.json
 * (docs/harness/process.md "Gemini 좌석"). agy reads neither .claude/settings.json nor its hooks, so this applies both:
 *   - the `permissions.deny` list of .claude/settings.json, read from that file so there is one list
 *   - the Bash hooks require-model-effort.mjs and refuse-pattern-kill.mjs
 *   - no call in a checkout that is not a linked worktree, and none that names the original checkout itself, a folder
 *     above it, or its data/, public/ or dist/: the seat sends what it reads to Google, and the real series leave this
 *     Mac only with the owner's approval (AGENTS.md)
 *   - no write to the files that make up this guard
 *
 * agy sends `{ hookEventName, cwd, toolCall: { name, args } }` on stdin and reads `{ decision: 'deny', reason }` on stdout.
 * Since agy 1.5.25 a hook that fails (nonzero exit, timeout, bad JSON) lets the call run. So whatever this file cannot
 * judge it denies with exit 0, and the registered command prints a deny itself when node does not run at all.
 * A shell command is judged as Bash, searched for the refused folders as text, and each of its words that holds a slash
 * is judged as a path; every string argument of any other tool, except search terms and the text a write or edit
 * carries, is judged as a path. Like the deny list itself it stops mistakes
 * and is not a boundary: a path built by a shell variable, a glob, a symlink or `cd` inside the command is not seen. */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide as patternKill } from './refuse-pattern-kill.mjs';
import { decide as modelEffort } from './require-model-effort.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT_ARGS = new Set(['Content', 'Target', 'Replacement', 'toolSummary', 'Query', 'Pattern', 'Regex']);
const WRITE_ARGS = new Set(['Content', 'Replacement']);
const GUARD_FILES = ['.agents', '.claude/settings.json', '.claude/settings.local.json', '.claude/hooks'];

/** Whether `path` is `folder` or lies in it. macOS file names ignore case, so this does too. */
const within = (path, folder) => `${path}/`.toLowerCase().startsWith(`${folder}/`.toLowerCase());

/** Whether the pieces occur in `text` in this order (a `*piece*piece*` glob, in linear time). */
function inOrder(text, pieces) {
  let at = 0;
  for (const piece of pieces) {
    const found = text.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  return true;
}

/** The deny list split into command globs (`*a*b*`) and folders (`~/x/**`, `//x/**`; a `*` inside stands for one name).
 * Any other rule except an MCP tool's is an error, so a rule this file cannot apply is never skipped in silence. */
export function denyRules(settings, home = homedir()) {
  const commands = [], folders = [];
  for (const rule of settings.permissions.deny) {
    const [, tool, glob] = /^(Bash|Read|Edit)\((.+)\)$/s.exec(rule) ?? [];
    if (tool === 'Bash' && /^\*.*[^:]\*$/s.test(glob)) commands.push({ rule, pieces: glob.split('*').filter(Boolean) });
    else if ((tool === 'Read' || tool === 'Edit') && /^(~\/|\/\/)[^?[\]{}]*[^/*]\/\*\*$/.test(glob)) {
      const path = glob.slice(0, -3);
      const names = (path.startsWith('~/') ? join(home, path.slice(2)) : path.slice(1)).split('/');
      if (names.some((name) => name !== '*' && name.includes('*'))) throw new Error(`cannot read the deny rule ${rule}`);
      folders.push({ rule, names });
    } else if (!rule.startsWith('mcp__')) throw new Error(`cannot read the deny rule ${rule}`);
  }
  return { commands, folders };
}

const inFolder = (path, names) => {
  const parts = path.toLowerCase().split('/');
  return names.every((name, i) => (name === '*' ? Boolean(parts[i]) : parts[i] === name.toLowerCase()));
};

/** The original checkout of a linked worktree, or null when `root` is not one (its .git is a directory). */
export function originalCheckout(root) {
  const git = join(root, '.git');
  if (statSync(git).isDirectory()) return null;
  return dirname(dirname(dirname(resolve(root, readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim()))));
}

/** Every string in a tool's arguments, with the name of the argument that holds it. */
function* strings(value, key = '') {
  if (typeof value === 'string') yield [key, value];
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) yield* strings(v, Array.isArray(value) ? key : k);
}

/** The reason to refuse an agy event, or null. */
export function refusal(event, { rules, original, root = ROOT, home = homedir() }) {
  if (event.hookEventName !== 'PreToolUse') throw new Error(`unknown event ${event.hookEventName}`);
  if (original === null) {
    return 'An Antigravity seat runs only in a linked worktree, which has no real data (docs/harness/process.md "Gemini 좌석").';
  }
  const { name, args = {} } = event.toolCall;
  if (typeof name !== 'string') throw new Error('a tool call without a name');
  if (name === 'run_command' && typeof args.CommandLine !== 'string') throw new Error('run_command without a CommandLine');
  const denied = (rule) => `.claude/settings.json denies this (${rule}); see AGENTS.md "권한". Do not reach it another way.`;
  let cwd = typeof event.cwd === 'string' && event.cwd ? event.cwd : root;
  if (typeof args.Cwd === 'string' && args.Cwd) cwd = resolve(cwd, args.Cwd);

  const dataFolders = ['data', 'public', 'dist'].map((folder) => join(original, folder));
  const dataReason = 'The original checkout holds the real data, which does not leave this Mac without the owner\'s approval (AGENTS.md "권한"). Read the worktree\'s own copy of the file.';
  const judgePath = (text) => {
    let local = text;
    if (/^file:\/\//i.test(text)) { try { local = decodeURIComponent(text.slice(7)); } catch { local = text.slice(7); } }
    const path = resolve(cwd, local.replace(/^~(?=\/|$)/, home));
    for (const { rule, names } of rules.folders) if (inFolder(path, names)) return denied(rule);
    return (path !== '/' && within(original, path)) || dataFolders.some((folder) => within(path, folder)) ? dataReason : null;
  };
  const judgeCommand = (command) => {
    const spaced = command.replace(/[ \t]+/g, ' ');
    for (const { rule, pieces } of rules.commands) if (inOrder(command, pieces) || inOrder(spaced, pieces)) return denied(rule);
    const plain = command.replace(/\\(.)/g, '$1').replace(/["']/g, '').replace(/(^|[\s=:])(?:\$HOME|\$\{HOME\})(?=\/|\s|$)/g, '$1~');
    // As text too: a path glued to other characters (`f@/x`, `p:/x`, `['/x']`) is not a word of its own.
    const text = plain.replace(/(^|[^\w])~(?=\/)/g, (_, before) => before + home).toLowerCase();
    for (const { rule, names } of rules.folders) if (!names.includes('*') && text.includes(names.join('/').toLowerCase())) return denied(rule);
    if (dataFolders.some((folder) => text.includes(folder.toLowerCase()))) return dataReason;
    // A lone ~ is the home folder only as an argument of a command that takes folders; in awk and [[ ]] it is an operator.
    if (/(^|[\s;|&(])(ls|cd|find|grep|rg|du|tree|tar|cp|rsync)\s([^;|&]*\s)?~(?=[\s;|&)]|$)/.test(plain)) return dataReason;
    for (const word of plain.split(/[\s;|&()<>=,{}`]+/)) {
      if (!word.includes('/') && word !== '..') continue;
      const reason = judgePath(word);
      if (reason) return reason;
    }
    const bash = { tool_name: 'Bash', tool_input: { command } };
    return modelEffort(bash) ?? patternKill(bash);
  };

  const writes = [...strings(args)].some(([key]) => WRITE_ARGS.has(key));
  const inside = judgePath(cwd);
  if (inside) return inside;
  for (const [key, text] of strings(args)) {
    if (TEXT_ARGS.has(key)) continue;
    const reason = key === 'CommandLine' || /command/i.test(name) ? judgeCommand(text) : judgePath(text);
    if (reason) return reason;
    if (writes && GUARD_FILES.some((file) => within(resolve(cwd, text), join(root, file)))) {
      return 'A seat does not change the guards it runs under (.agents/, .claude/settings.json, .claude/hooks/); report the change you want.';
    }
  }
  return null;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  let reason;
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const rules = denyRules(JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json'), 'utf8')));
    reason = refusal(event, { rules, original: originalCheckout(ROOT) });
  } catch (error) {
    reason = `agy-hook could not judge this call (${error.message}), so it is refused. Report it to the owner.`;
  }
  if (reason) process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
}
