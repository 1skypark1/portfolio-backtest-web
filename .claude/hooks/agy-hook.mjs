#!/usr/bin/env node
/** PreToolUse hook for Antigravity CLI (`agy`) seats on this repository, registered in .agents/hooks.json
 * (docs/harness/process.md "Gemini 좌석"). agy reads neither .claude/settings.json nor its hooks, so this applies both:
 *   - the `permissions.deny` list of .claude/settings.json, read from that file so there is one list
 *   - the Bash hooks refuse-pattern-kill.mjs and refuse-ungated-commit.mjs
 *
 * agy sends `{ hookEventName, cwd, toolCall: { name, args } }` on stdin and reads `{ decision: 'deny', reason }` on stdout.
 * Since agy 1.5.25 a hook that fails (nonzero exit, timeout, bad JSON) lets the call run. So whatever this file cannot
 * judge it denies with exit 0, and the registered command prints a deny itself when node does not run at all.
 * A shell command is judged as Bash, searched for the denied folders as text, and each of its words that holds a slash
 * is judged as a path; every string argument of any other tool, except search terms and the text a write or edit
 * carries, is judged as a path. A folder above a denied one (~, ~/.config) is refused too, since a recursive read of it
 * reaches the denied files. Like the deny list itself it stops mistakes and is not a boundary: a path built by a shell
 * variable, a glob, a symlink or `cd` inside the command is not seen, nor is a read of `/`. */
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide as patternKill } from './refuse-pattern-kill.mjs';
import { decide as ungatedCommit } from './refuse-ungated-commit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT_ARGS = new Set(['Content', 'Target', 'Replacement', 'toolSummary', 'Query', 'Pattern', 'Regex']);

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

/** Whether `path` is the folder, lies in it, or is a folder above it. */
const reaches = (path, names) => {
  if (path === '/') return false; // a lone slash is mostly text in a command (awk, sed, split)
  const parts = path.toLowerCase().split('/');
  return names.slice(0, parts.length).every((name, i) => (name === '*' ? Boolean(parts[i]) : parts[i] === name.toLowerCase()));
};

/** Every string in a tool's arguments, with the name of the argument that holds it. */
function* strings(value, key = '') {
  if (typeof value === 'string') yield [key, value];
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) yield* strings(v, Array.isArray(value) ? key : k);
}

/** The reason to refuse an agy event, or null. */
export function refusal(event, { rules, root = ROOT, home = homedir() }) {
  if (event.hookEventName !== 'PreToolUse') throw new Error(`unknown event ${event.hookEventName}`);
  const { name, args = {} } = event.toolCall;
  if (typeof name !== 'string') throw new Error('a tool call without a name');
  if (name === 'run_command' && typeof args.CommandLine !== 'string') throw new Error('run_command without a CommandLine');
  const denied = (rule) => `.claude/settings.json denies this (${rule}); see AGENTS.md "권한". Do not reach it another way.`;
  let cwd = typeof event.cwd === 'string' && event.cwd ? event.cwd : root;
  if (typeof args.Cwd === 'string' && args.Cwd) cwd = resolve(cwd, args.Cwd);

  const judgePath = (text) => {
    let local = text;
    if (/^file:\/\//i.test(text)) { try { local = decodeURIComponent(text.slice(7)); } catch { local = text.slice(7); } }
    const path = resolve(cwd, local.replace(/^~(?=\/|$)/, home));
    for (const { rule, names } of rules.folders) if (reaches(path, names)) return denied(rule);
    return null;
  };
  const judgeCommand = (command) => {
    const spaced = command.replace(/[ \t]+/g, ' ');
    for (const { rule, pieces } of rules.commands) if (inOrder(command, pieces) || inOrder(spaced, pieces)) return denied(rule);
    const plain = command.replace(/\\(.)/g, '$1').replace(/["']/g, '').replace(/(^|[\s=:])(?:\$HOME|\$\{HOME\})(?=\/|\s|$)/g, '$1~');
    // As text too: a path glued to other characters (`f@/x`, `p:/x`, `['/x']`) is not a word of its own.
    const text = plain.replace(/(^|[^\w])~(?=\/)/g, (_, before) => before + home).toLowerCase();
    for (const { rule, names } of rules.folders) if (!names.includes('*') && text.includes(names.join('/').toLowerCase())) return denied(rule);
    for (const word of plain.split(/[\s;|&()<>=,{}`]+/)) {
      if (!word.includes('/') && word !== '..') continue;
      const reason = judgePath(word);
      if (reason) return reason;
    }
    // A lone ~ is the home folder only as an argument of a command that takes folders; in awk and [[ ]] it is an operator.
    if (/(^|[\s;|&(])(ls|cd|find|grep|rg|du|tree|tar|cp|rsync)\s([^;|&]*\s)?~(?=[\s;|&)]|$)/.test(plain)) return judgePath('~');
    const bash = { tool_name: 'Bash', tool_input: { command } };
    return patternKill(bash) ?? ungatedCommit(bash);
  };

  const inside = judgePath(cwd);
  if (inside) return inside;
  for (const [key, text] of strings(args)) {
    if (TEXT_ARGS.has(key)) continue;
    const reason = key === 'CommandLine' || /command/i.test(name) ? judgeCommand(text) : judgePath(text);
    if (reason) return reason;
  }
  return null;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  let reason;
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    const rules = denyRules(JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json'), 'utf8')));
    reason = refusal(event, { rules });
  } catch (error) {
    reason = `agy-hook could not judge this call (${error.message}), so it is refused. Report it to the owner.`;
  }
  if (reason) process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
}
