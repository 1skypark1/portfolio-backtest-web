#!/usr/bin/env node
/** PreToolUse hook: refuse a Bash command that runs a check (tests, types, lint) and then commits or pushes whatever the
 * check said (friction log F69). `npm test | tail; git commit` commits a failing tree: the pipe hides the exit code, and
 * `;` or a new line ignores it.
 *
 * A commit or push after a check passes when only `&&` stands between them and no pipe hides the check, or when `set -e`
 * makes a failing check end the script. A pipe counts as hiding it unless `pipefail` is set. Other correct forms
 * (`if npm test; then git commit; fi`, a saved `$?`) are refused too: the reason gives the one form to use.
 *
 * It judges only the commands in one call, read by `shell-commands.mjs`, and not a `bash -c` script. It never refuses a
 * command it cannot parse; unreadable hook input is allowed with a note on stderr. It stops a habit and is not a gate:
 * develop moves only by ops/land.sh.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commandSteps } from './shell-commands.mjs';

export const MESSAGE = 'This commits or pushes even when the check before it fails (friction log F69): a pipe hides the exit code, and `;` or a new '
  + 'line ignores it. Join them with `&&` and send the output to a file (`npm test > "$log" 2>&1 && git commit ...`), or read the '
  + 'result first and commit in the next call.';

const CHECK_SCRIPT = /^(test|check|typecheck)(:|$)/;
const base = (name) => name.slice(name.lastIndexOf('/') + 1);

/** Whether the program call is a check whose failure should stop a commit. */
export function isCheck(name, args) {
  const program = base(name);
  const words = args.filter((arg) => !/^[-+]/.test(arg));
  switch (program) {
    case 'npm': case 'pnpm': case 'yarn':
      return words[0] === 't' || CHECK_SCRIPT.test((/^run(-script)?$/.test(words[0] ?? '') ? words[1] : words[0]) ?? '');
    case 'npx': return words.length > 0 && isCheck(words[0], args.slice(args.indexOf(words[0]) + 1));
    case 'vitest': case 'tsc': case 'pytest': case 'shellcheck': return true;
    case 'playwright': return words[0] === 'test';
    case 'node': return args.includes('--test');
    case 'cargo': return ['test', 'clippy', 'check', 'nextest'].includes(words[0]) || (words[0] === 'fmt' && args.includes('--check'));
    default: return /^python[\d.]*$/.test(program) && args[args.indexOf('-m') + 1] === 'pytest' && args.includes('-m');
  }
}

/** Whether the program call is `git commit` or `git push`, also after git's own options (`git -C dir commit`). */
export function isCommit(name, args) {
  if (base(name) !== 'git') return false;
  let k = 0;
  while (args[k]?.startsWith('-')) k += ['-C', '-c', '--git-dir', '--work-tree'].includes(args[k]) ? 2 : 1;
  return args[k] === 'commit' || args[k] === 'push';
}

/** What a `set` or `setopt` call does to the two options that make a failure count. */
function shellOptions(name, args, now) {
  if (name !== 'set' && name !== 'setopt') return now;
  const text = args.join(' ').toLowerCase().replaceAll('_', '');
  const on = !text.startsWith('+');
  return {
    errexit: /errexit|(^| )[-+][a-z]*e/.test(text) ? on : now.errexit,
    pipefail: text.includes('pipefail') ? on : now.pipefail,
  };
}

/** Returns null to allow, or the reason to deny. */
export function decide(input) {
  if (input?.tool_name !== 'Bash') return null;
  const command = input.tool_input?.command;
  if (typeof command !== 'string' || !/commit|push/.test(command)) return null;
  let options = { errexit: false, pipefail: false };
  let piped = false; // a check is in the pipeline being read
  let listed = false; // a check is earlier in the `&&` list being read
  let ignored = false; // a check's failure no longer stops what follows
  for (const { name, args, before } of commandSteps(command) ?? []) {
    const operator = before.replace(/[()`\s]/g, '');
    if (operator === '|' || operator === '|&') {
      if (piped && !options.pipefail) ignored = true;
    } else if (operator === '&&') {
      listed ||= piped;
      piped = false;
    } else {
      // `set -e` ends the script at a failing pipeline, but not at one that a `&&` follows.
      if (listed || (piped && !(options.errexit && /^;?$/.test(operator)))) ignored = true;
      piped = listed = false;
    }
    if (ignored && isCommit(name, args)) return MESSAGE;
    options = shellOptions(name, args, options);
    if (isCheck(name, args)) piped = true;
  }
  return null;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input;
  // Fail open on unreadable input: a hook bug must not stop every Bash call; the failure is visible on stderr.
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); }
  catch (error) { console.error(`refuse-ungated-commit: unreadable hook input (${error.message}); allowed`); process.exit(0); }
  const reason = decide(input);
  if (reason) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }));
  }
}
