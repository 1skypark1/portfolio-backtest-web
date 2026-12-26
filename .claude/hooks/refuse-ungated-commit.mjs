#!/usr/bin/env node
/** PreToolUse hook: refuse a Bash command that runs a check (tests, types, lint) and then commits or pushes whatever the
 * check said (friction log F69). `npm test | tail; git commit` commits a failing tree: the pipe hides the exit code, and
 * `;` or a new line ignores it.
 *
 * A commit or push after a check passes when only `&&` stands between them and no pipe hides the check, or when the check's
 * failure ends the script (`set -e`, `|| exit 1`, `|| { ...; exit 1; }`). A pipe counts as hiding it unless `pipefail` is set. Two correct forms
 * are refused too, `if npm test; then git commit; fi` and a saved `$?`: the reason gives the form to use.
 *
 * It judges only the commands in one call, read by `shell-commands.mjs`, and not a `bash -c` script. It never refuses a
 * command it cannot parse, such as a `"$(cat <<'EOF' ...)"` message with an odd quote in it; unreadable hook input is
 * allowed with a note on stderr. It stops a habit and is not a gate: develop moves only by ops/land.sh.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commandSteps } from './shell-commands.mjs';

export const MESSAGE = 'This commits or pushes even when the check before it fails (friction log F69): a pipe hides the exit code, and `;` or a new '
  + 'line ignores it. Join them with `&&` and send the output to a file (`npm test > "$log" 2>&1 && git commit ...`), or read the '
  + 'result first and commit in the next call.';

const CHECK_SCRIPT = /^(test|check|typecheck)(:|$)/;
const base = (name) => name.slice(name.lastIndexOf('/') + 1);
// Options that take their value as the next word and may stand before the subcommand.
const VALUE_FLAGS = {
  npm: ['--prefix', '-w', '--workspace', '-C'], pnpm: ['-C', '--dir', '--filter', '-F'], npx: ['-p', '--package', '-w', '--workspace'],
  cargo: ['--manifest-path', '--config', '--color', '-C', '-Z'],
};
/** The arguments from the first that is not an option (or cargo's +toolchain). */
function fromSubcommand(program, args) {
  let k = 0;
  while (k < args.length && /^[-+]/.test(args[k])) k += (Object.hasOwn(VALUE_FLAGS, program) && VALUE_FLAGS[program].includes(args[k])) ? 2 : 1;
  return args.slice(k);
}

/** Whether the program call is a check whose failure should stop a commit. */
export function isCheck(name, args) {
  const program = base(name);
  const [first = '', ...rest] = fromSubcommand(program, args);
  switch (program) {
    case 'npm': case 'pnpm': case 'yarn':
      return first === 't' || CHECK_SCRIPT.test(/^run(-script)?$/.test(first) ? fromSubcommand(program, rest)[0] ?? '' : first);
    case 'npx': return base(first) !== 'npx' && isCheck(first, rest);
    case 'vitest': case 'tsc': case 'pytest': case 'shellcheck': return true;
    case 'playwright': return first === 'test';
    case 'node': return args.includes('--test');
    case 'cargo': return ['test', 'clippy', 'check', 'nextest'].includes(first) || (first === 'fmt' && args.includes('--check'));
    default: return /^python[\d.]*$/.test(program) && args.includes('-m') && args[args.indexOf('-m') + 1] === 'pytest';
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
  // One scope per open parenthesis, brace or substitution. `piped`: a check is in the pipeline being read; `listed`: one is
  // earlier in the `&&` list being read; `ends`: `set -e` ends this scope at a check; `group`: the group just closed ends that
  // way; `or`: the next command runs when a check failed; `failing`: so does this whole scope; `exits`: it holds an `exit`;
  // `quits`: a failed check leaves it by one.
  const open = (options, more = {}) => ({ options, piped: false, listed: false, ends: false, group: false, or: false, failing: false, exits: false, quits: false, ...more });
  let scope = open({ errexit: false, pipefail: false });
  const outer = [];
  let ignored = false; // a check's failure no longer stops what follows
  const close = () => {
    const inner = scope;
    scope = outer.pop();
    scope.piped ||= inner.piped || inner.listed || inner.ends;
    scope.group = inner.ends;
    // `exit` leaves a subshell with its status, and from a brace group the scope around it.
    if (inner.quits) scope[inner.closer === '}' ? 'quits' : 'piped'] = true;
    return inner;
  };
  // What follows a failed check's `||`: leaving the script is the only thing that stops the commit.
  const after = (exits) => {
    if (exits) { scope.quits = true; scope.piped = scope.listed = false; } else ignored = true;
    scope.or = false;
  };
  for (const { name, args, before, prefixes } of commandSteps(command) ?? []) {
    let last = '';
    // The `;` or newline in front of a `}` only ends the group's last command.
    const operators = before.slice(0, name === '}' ? before.search(/(?<![;\s])[;\s]*$/) : undefined).match(/&&|\|\||\|&|[;&|()`\n]/g) ?? [];
    for (const operator of operators) {
      if (operator === '\n' && ['&&', '||', '|', '|&', '('].includes(last)) continue;
      last = operator;
      if (operator === ')' || (operator === '`' && scope.closer === '`')) {
        if (scope.closer === operator) close();
      } else if (operator === '(' || operator === '`') {
        outer.push(scope);
        scope = open(scope.options, { closer: operator === '(' ? ')' : '`' });
      } else if (operator === '|' || operator === '|&') {
        if (scope.piped && !scope.options.pipefail) ignored = true;
      } else if (operator === '&&' || operator === '||') {
        // `set -e` does nothing inside a group that `&&` or `||` follows.
        if (scope.group) ignored = true;
        scope.group = false;
        if (operator === '||') scope.or = scope.piped || scope.listed;
        scope.listed ||= scope.piped;
        scope.piped = false;
      } else {
        // `set -e` ends the script at a failing pipeline, but not at one that a `&&` follows.
        if (scope.listed || (scope.piped && !(scope.options.errexit && operator !== '&'))) ignored = true;
        scope.ends ||= scope.piped;
        scope.piped = scope.listed = scope.group = false;
      }
    }
    for (const word of prefixes) {
      if (word !== '{') continue;
      outer.push(scope);
      scope = open(scope.options, { closer: '}', failing: scope.or });
    }
    if (name === '}' && scope.closer === '}') {
      const inner = close();
      scope.options = inner.options;
      if (inner.failing) after(inner.exits);
    } else if (name === 'exit' || name === 'return') {
      scope.exits = true;
      if (scope.or) after(true);
    } else if (scope.or) after(false);
    if ((ignored || scope.failing) && isCommit(name, args)) return MESSAGE;
    scope.options = shellOptions(name, args, scope.options);
    if (isCheck(name, args)) {
      // `set -e` does not end the script at a condition or a negated command.
      if (prefixes.some((word) => ['if', 'elif', 'while', 'until', '!'].includes(word))) scope.listed = true;
      else scope.piped = true;
    }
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
