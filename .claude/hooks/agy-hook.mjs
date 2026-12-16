#!/usr/bin/env node
/** PreToolUse hook for Antigravity CLI (`agy`) seats on this repository, registered in .agents/hooks.json
 * (docs/harness/process.md "Gemini 좌석"). agy reads neither .claude/settings.json nor its hooks, so this applies both:
 *   - the `permissions.deny` list of .claude/settings.json, read from that file so there is one list
 *   - the Bash hooks require-model-effort.mjs and refuse-pattern-kill.mjs
 *   - no call in a checkout that is not a linked worktree, and none that names the original checkout's data/ or
 *     public/data: the seat sends what it reads to Google, and the real series leave this Mac only with the owner's
 *     approval (AGENTS.md)
 *
 * agy sends `{ hookEventName, cwd, toolCall: { name, args } }` on stdin and reads `{ decision: 'deny', reason }` on stdout;
 * no output lets the call run and a nonzero exit refuses it. So whatever this file cannot judge, it refuses (exit 1).
 * `run_command` (`CommandLine`) is judged as Bash. Every string argument of any other tool, except the text a write or
 * edit carries, is judged as a path. Like the deny list itself it stops mistakes and is not a boundary: a path built by
 * a shell variable or `cd` is not seen. */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decide as patternKill } from './refuse-pattern-kill.mjs';
import { decide as modelEffort } from './require-model-effort.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT_ARGS = new Set(['Content', 'Target', 'Replacement', 'toolSummary']);

const globToRegExp = (glob) => new RegExp(`^${glob.split(/\*+/).map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*')}$`);

/** The deny list split into command globs and path globs (`~/x` and `//x` made absolute). Any other rule shape is an
 * error when it names Bash, Read or Edit, so a new rule is never skipped in silence. */
export function denyRules(settings, home = homedir()) {
  const commands = [], paths = [];
  for (const rule of settings.permissions.deny) {
    const [, tool, glob] = /^(Bash|Read|Edit)\((.+)\)$/s.exec(rule) ?? [];
    if (tool === 'Bash') commands.push({ rule, test: globToRegExp(glob) });
    else if (tool && /^(~\/|\/\/)/.test(glob)) {
      const path = glob.startsWith('~/') ? join(home, glob.slice(2)) : glob.slice(1);
      paths.push({ rule, test: globToRegExp(path), folder: path.replace(/\/\*\*$/, '') });
    } else if (/^(Bash|Read|Edit)\b/.test(rule)) throw new Error(`cannot read the deny rule ${rule}`);
  }
  return { commands, paths };
}

/** The original checkout of a linked worktree, or null when `root` is not one (its .git is a directory). */
export function originalCheckout(root) {
  const git = join(root, '.git');
  if (statSync(git).isDirectory()) return null;
  return dirname(dirname(dirname(resolve(root, readFileSync(git, 'utf8').replace(/^gitdir:\s*/, '').trim()))));
}

function* strings(value, key = '') {
  if (TEXT_ARGS.has(key)) return;
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) yield* strings(v, Array.isArray(value) ? key : k);
}

/** The reason to refuse an agy event, or null. */
export function refusal(event, { rules, original, home = homedir() }) {
  if (original === null) {
    return 'An Antigravity seat runs only in a linked worktree, which has no real data (docs/harness/process.md "Gemini 좌석").';
  }
  const { name, args = {} } = event.toolCall;
  const denied = (rule) => `.claude/settings.json denies this (${rule}); see AGENTS.md "권한". Do not reach it another way.`;
  const data = [join(original, 'data'), join(original, 'public', 'data')];
  const dataReason = 'The original checkout\'s real data does not leave this Mac without the owner\'s approval (AGENTS.md "권한").';
  if (name === 'run_command') {
    const command = args.CommandLine;
    if (typeof command !== 'string') throw new Error('run_command without a CommandLine');
    const bash = { tool_name: 'Bash', tool_input: { command } };
    for (const { rule, test } of rules.commands) if (test.test(command)) return denied(rule);
    const plain = command.replace(/\\ /g, ' ').replace(/(^|[\s"'=:])(?:~|\$HOME|\$\{HOME\})(?=\/)/g, (_, before) => before + home);
    for (const { rule, folder } of rules.paths) if (!folder.includes('*') && plain.includes(folder)) return denied(rule);
    if (data.some((folder) => plain.includes(folder))) return dataReason;
    return modelEffort(bash) ?? patternKill(bash);
  }
  const cwd = typeof event.cwd === 'string' && event.cwd ? event.cwd : ROOT;
  for (const text of strings(args)) {
    const path = resolve(cwd, text.replace(/^file:\/\//, '').replace(/^~(?=\/)/, home));
    for (const { rule, test, folder } of rules.paths) if (test.test(path) || path === folder) return denied(rule);
    if (data.some((folder) => path === folder || path.startsWith(`${folder}/`))) return dataReason;
  }
  return null;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const event = JSON.parse(readFileSync(0, 'utf8'));
    if (event.hookEventName === 'PreToolUse') {
      const rules = denyRules(JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json'), 'utf8')));
      const reason = refusal(event, { rules, original: originalCheckout(ROOT) });
      if (reason) process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
    }
  } catch (error) {
    console.error(`agy-hook: could not judge this call (${error.message}); refused. Report it to the owner.`);
    process.exit(1);
  }
}
