#!/usr/bin/env node
/** PreToolUse hook: a new Claude session names its model and effort (friction F1, ported from Dikentok F94).
 * Routing rules live in docs/harness/process.md "모델과 effort 라우팅"; AGENTS.md says every session brief names
 * them. A fresh local session without `model` or `effort` silently inherits the caller's. This hook refuses such a
 * call with the routing summary, so the caller picks both (passing its own values is fine, as long as it is a choice).
 * Not checked: a fork (it cannot take model/effort), a cloud target (ignored there), starting an existing proposal by
 * `proposal_id`, and an "offer" card that carries only a title (its brief, with model and effort, follows later).
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROUTING = [
  'Haiku low–medium: finding code and records, summarizing logs and pytest output, link and format checks.',
  'Sonnet medium: most implementation, tests, bug fixes, UI; high for promotion, rollback, locking or interrupt handling.',
  'Opus high: planning, decomposition, CONTRACT design (xhigh when open), milestone reviews, retrospectives.',
  'Fable high: data preservation and calculation accuracy audits, whole-project reviews, or Opus failed twice.',
].join(' ');

/** Returns null to allow, or the reason to deny. */
export function decide(input) {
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
