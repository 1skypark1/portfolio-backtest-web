#!/usr/bin/env node
/** PreToolUse hook: a new Claude session names its model and effort (friction F1, ported from Dikentok F94).
 * Two starts are checked: the Claude desktop app's `start_session`, and a Bash call that starts a Paradev worker
 * (`superset|paradev workspaces create` or `agents create` with `--agent`, spec #32, ticket #34).
 * Routing rules live in docs/harness/process.md "모델과 effort 라우팅"; AGENTS.md says every session brief names
 * them. A fresh local session without `model` or `effort` silently inherits the caller's. This hook refuses such a
 * call with the routing summary, so the caller picks both (passing its own values is fine, as long as it is a choice).
 * Not checked: a fork (it cannot take model/effort), a cloud target (ignored there), starting an existing proposal by
 * `proposal_id`, and an "offer" card that carries only a title (its brief, with model and effort, follows later).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROUTING = [
  'Haiku medium: finding code and records, summarizing logs and pytest output, link and format checks.',
  'Sonnet medium: ordinary implementation, tests, bug fixes, UI; Sonnet high for hard tickets (money, concurrency, data, engine, gateway, ledger, keys, locking, promotion, rollback, ambiguous specs).',
  'Opus high: planning, decomposition, CONTRACT design (xhigh when open), design and plan reviews.',
  'Opus high also runs code review and data, calculation and security audits. Fable high only for an implementer stuck twice at Opus high, or when the owner assigns it.',
].join(' ');

/** The command with backslash-newlines joined, `#` comments dropped and every quoted string replaced by `Q`, so
 * text inside quotes (an echo, a commit message, a `--prompt`) neither looks like a start nor supplies a flag.
 * Backslash escapes are honoured outside single quotes. Unterminated quotes run to the end. Not parsed: heredoc
 * bodies, so an apostrophe in one can hide a later start. */
function mask(command) {
  const text = command.replace(/\\\n/g, ' ');
  let out = '', quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote === "'") { if (char === "'") quote = null; continue; }
    if (char === '\\') { i += 1; if (!quote) out += 'Q'; continue; }
    if (quote === '"') { if (char === '"') quote = null; continue; }
    if (char === '"' || char === "'") { quote = char; out += 'Q'; continue; }
    if (char === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      if (end < 0) break;
      i = end - 1;
      continue;
    }
    out += char;
  }
  return out;
}

// A start at a command position: line start, after ; & | ( { ! or then/do/else, after optional VAR=value and
// env/nohup/exec/command/time/xargs/sudo prefixes and a path. Token classes stop at separators, so the scan stays
// linear on long lines (tested in require-model-effort.test.mjs). Not detected: a start inside a quoted `bash -c` string or backticks.
const PARADEV_START = /(?:^|[;&|(\n{!]|(?<=[\s;&|(])(?:then|do|else)(?=[ \t]))[ \t]*(?:(?:[A-Za-z_]\w*=[^\s;&|({!]*|env|nohup|exec|command|time|xargs|sudo)[ \t]+)*(?:[^\s;&|({!]*\/)?(?:superset|paradev)[ \t]+(?:workspaces|agents)[ \t]+create\b/g;
const flag = (segment, name) => new RegExp(`(?:^|\\s)--${name}(?:=|\\s+)(?!-)\\S`).test(segment);

/** One start's own words: from its match to the next separator (the masked text has no quotes left). */
function segments(masked) {
  return [...masked.matchAll(PARADEV_START)].map((match) => {
    const rest = masked.slice(match.index + match[0].length);
    const end = rest.search(/[;&|\n]/);
    return rest.slice(0, end < 0 ? undefined : end);
  });
}

/** A Paradev worker start: the reason to deny, or null. Resumes and forks keep their session's model; the
 * `superset` agent is a chat session the conductor cannot drive. Each start in the command is checked on its own. */
function decideParadev(command) {
  if (typeof command !== 'string' || !/\b(?:superset|paradev)[\s\\]+(?:workspaces|agents)\b/.test(command)) return null;
  for (const segment of segments(mask(command))) {
    if (!flag(segment, 'agent') || /(?:^|\s)--agent(?:=|\s+)superset\b/.test(segment)) continue;
    if (flag(segment, 'resume-session') || flag(segment, 'fork-session')) continue;
    const missing = ['model', 'effort'].filter((name) => !flag(segment, name));
    if (missing.length) {
      return `A Paradev worker start needs --${missing.join(' and --')} (docs/harness/process.md "모델과 effort 라우팅"; F1). `
        + `${ROUTING} Codex: Sol low (ordinary), Sol medium (hard tickets), Sol high (review, audit). Name the choice in the brief too.`;
    }
  }
  return null;
}

/** Returns null to allow, or the reason to deny. */
export function decide(input) {
  if (input?.tool_name === 'Bash') return decideParadev(input.tool_input?.command);
  if (input?.tool_name !== 'mcp__ccd_session__start_session') return null;
  const t = input.tool_input ?? {};
  if (t.proposal_id) return null;
  if (t.initiation === 'offer' && !t.prompt) return null;
  if (t.context === 'fork' || t.target === 'cloud') return null;
  const missing = ['model', 'effort'].filter((key) => typeof t[key] !== 'string' || !t[key].trim());
  if (!missing.length) return null;
  return `start_session needs an explicit ${missing.join(' and ')} (docs/harness/process.md "모델과 effort 라우팅"; F1). `
    + `${ROUTING} Name the choice in the brief too. To keep your own model or effort, pass it explicitly.`;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input;
  // Fail open on unreadable input: a hook bug must not stop every session start; the failure is visible on stderr.
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); }
  catch (error) { console.error(`require-model-effort: unreadable hook input (${error.message}); allowed`); process.exit(0); }
  const reason = decide(input);
  if (reason) {
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }));
  }
}
