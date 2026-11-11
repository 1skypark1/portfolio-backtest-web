#!/usr/bin/env node
/** PreToolUse hook: refuse a Bash command that calls `pkill` or `killall` (spec #32 story 25, ticket #34). Both pick
 * their victims by a name or pattern, and on a machine shared by several workers a pattern matches other sessions' processes: one
 * worker's `pkill -f` ended another worker's gate wait loop. The reason tells the session to kill a PID it started
 * (`kill <pid>`; `$!` after a background start). `kill <pid>` and text that only mentions the words (a quoted argument, a
 * commit message, a heredoc body, a comment) pass.
 *
 * The command line is read by `shell-commands.mjs`, with the scripts of `bash -c` and `sh -c` as well; a program is judged by
 * its base name, so `/usr/bin/pkill` and `sudo killall` are refused too. Every `pkill` is refused, `-P <ppid>` included: the
 * session can name the PIDs it started. It applies on every platform, never refuses another tool, and never refuses a
 * command it cannot parse (an unterminated quote); unreadable hook input is allowed with a note on stderr.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commandCalls } from './shell-commands.mjs';

export const MESSAGE = '`pkill` and `killall` choose processes by name or pattern, which also matches other sessions\' processes on this shared machine '
  + '(spec #32: a pattern can end another worker\'s wait loop): kill only a PID you started in your worktree, with `kill <pid>` '
  + '(keep it from `$!` when you start it in the background, or find it with `lsof -ti :<your port>`).';

const KILLERS = new Set(['pkill', 'killall']);
/** Whether the program as written is `pkill` or `killall` (also by path). */
export const isPatternKiller = (name) => KILLERS.has(name.slice(name.lastIndexOf('/') + 1));

/** Returns null to allow, or the reason to deny. */
export function decide(input) {
  if (input?.tool_name !== 'Bash') return null;
  const command = input.tool_input?.command;
  if (typeof command !== 'string' || !/pkill|killall/.test(command)) return null;
  return commandCalls(command, isPatternKiller, { shellStrings: true }) ? MESSAGE : null;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input;
  // Fail open on unreadable input: a hook bug must not stop every Bash call; the failure is visible on stderr.
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); }
  catch (error) { console.error(`refuse-pattern-kill: unreadable hook input (${error.message}); allowed`); process.exit(0); }
  const reason = decide(input);
  if (reason) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }));
  }
}
