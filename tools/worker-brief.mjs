#!/usr/bin/env node
/** Write a worker brief from the template and check it before the start command; run by the conductor (#61, F47).
 *   node tools/worker-brief.mjs new --number N --slug SLUG --agent claude|codex --model MODEL --effort EFFORT --base SHA
 *                                   [--title TITLE] [--spec M] [--out PATH] [--force]
 *   node tools/worker-brief.mjs check --brief PATH (--command TEXT | --command-file PATH) [--allow N[,N…]]
 * The procedure around it is docs/harness/process.md "워커: 시작부터 보관까지" steps 1–2 and docs/harness/worker-brief.md
 * "칸 채우기". Reads the template from docs/harness/worker-brief.md (its first ```markdown fence; the second is the Codex
 * block), never from a copy here, and the title with `gh issue view` unless --title gives it. `new` writes only --out
 * (or prints); `check` writes nothing. Neither starts a worker.
 * new: fills the slots the six inputs decide (title model and effort, number, branch, base SHA, commit trailer, Codex
 * lines) and the title; --spec fills the parent spec slot (optional like --title: it is known when the brief is written
 * and has no input of its own). Every other slot becomes a ⟦채울 칸: …⟧ mark, listed with its line.
 * check: five checks (CHECKS), each problem printed as path:line: [check] message.
 * Exit 0: written, or no problem; 1: problems (check), a failed read of the template or title, an existing --out without
 * --force; 2: bad usage, or an unreadable or empty brief or command file (an empty brief is F41's `test -s` failing).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoFromRemote } from './worker-watch.mjs';

/** Model flag → the names a brief writes. `name` goes in the title after the agent word; `trailer` is the commit
 * trailer's author. Sources: banners "Haiku 5.5 / Sonnet 5.5 / Opus 5.5 with … effort" (process.md "워커: 시작부터
 * 보관까지" step 3); "Claude Fable 5.2" in history.md headings; the Codex 칸 of worker-brief.md for `gpt-6.1-sol`
 * (title "Codex gpt-6.1-sol", trailer "Codex <noreply@openai.com>"); the template's anthropic trailer address. */
export const MODELS = {
  haiku: { agent: 'claude', name: 'Haiku 5.5', trailer: 'Claude Haiku 5.5 <noreply@anthropic.com>' },
  sonnet: { agent: 'claude', name: 'Sonnet 5.5', trailer: 'Claude Sonnet 5.5 <noreply@anthropic.com>' },
  opus: { agent: 'claude', name: 'Opus 5.5', trailer: 'Claude Opus 5.5 <noreply@anthropic.com>' },
  fable: { agent: 'claude', name: 'Fable 5.2', trailer: 'Claude Fable 5.2 <noreply@anthropic.com>' },
  'gpt-6.1-sol': { agent: 'codex', name: 'gpt-6.1-sol', trailer: 'Codex <noreply@openai.com>' },
};
const AGENT_WORD = { claude: 'Claude', codex: 'Codex' };

const BRANCH_SLOT = 'claude/<N>-<slug>'; // the template writes every branch this way; a Codex brief takes codex/
const MARK = (text) => `⟦채울 칸: ${text}⟧`;
const MARK_RE = /⟦채울 칸: [^⟧]*⟧/;
const HANGUL = /[ㄱ-ㆎ가-힣]/;

/** The bodies of the ```markdown fences in a document, in order. */
function fences(doc) {
  return [...doc.matchAll(/^```markdown\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
}

/** Fill a template's slots. A slot the inputs decide is filled; a slot left for the conductor (any `<…>` holding Korean
 * text) becomes a visible ⟦채울 칸: …⟧ mark; an ASCII `<…>` (`<pid>`, an e-mail address) is literal text. */
function fill(text, inputs) {
  const model = MODELS[inputs.model];
  let out = text;
  if (inputs.agent === 'codex') out = out.replaceAll(BRANCH_SLOT, 'codex/<N>-<slug>');
  const values = {
    '<워커 모델 이름> <noreply@anthropic.com>': model.trailer,
    '<N>': String(inputs.number),
    '<제목>': inputs.title,
    '<new | repair>': 'new',
    '<Claude | Codex>': AGENT_WORD[inputs.agent],
    '<모델>': model.name,
    '<effort>': inputs.effort,
    '<slug>': inputs.slug,
    '<짧은 SHA>': inputs.base,
  };
  if (inputs.spec) values['<명세>'] = String(inputs.spec);
  // One pass, so a filled value (a title holding `<…>`) is never read again as a slot.
  return out.replace(/<워커 모델 이름> <noreply@anthropic\.com>|<([^<>\n]*)>/g, (whole, inner) =>
    Object.hasOwn(values, whole) ? values[whole] : HANGUL.test(inner ?? '') ? MARK(inner) : whole);
}

const lead = (line) => line.trim().split(/\s+/).slice(0, 3).join(' ');
const isItem = (line) => line.startsWith('- ');
const isParagraph = (line) => line.trim() !== '' && !line.startsWith('#') && !/^\s*-\s|^\d+\.\s/.test(line);

/** The template with the Codex block's lines put in (worker-brief.md "Codex 칸"). Under the same `##` heading, a Codex
 * `- ` line replaces the template's `- ` line that starts with the same three words, or, when none does, goes in after
 * the Codex line before it; a Codex paragraph replaces the section's one paragraph. Anything else is an error, so a
 * template edit that loses a Codex line's partner fails loudly instead of leaving both lines in the brief. */
function mergeCodex(template, block) {
  const lines = template.split('\n');
  const sectionOf = [];
  let section = '';
  for (const line of lines) { if (line.startsWith('## ')) section = line; sectionOf.push(section); }
  section = '';
  let last = -1;
  for (const line of block.split('\n')) {
    if (line.startsWith('## ')) { section = line; last = -1; continue; }
    if (!line.trim()) continue;
    const here = (i) => sectionOf[i] === section;
    let at;
    if (isItem(line)) {
      at = lines.findIndex((other, i) => here(i) && isItem(other) && lead(other) === lead(line));
      if (at < 0) {
        if (last < 0) throw new Error(`Codex block: no template line to follow for "${line.slice(0, 40)}" under ${section || 'the title'}`);
        lines.splice(last + 1, 0, line);
        sectionOf.splice(last + 1, 0, section);
        last += 1;
        continue;
      }
    } else if (isParagraph(line)) {
      const paragraphs = lines.map((other, i) => (here(i) && isParagraph(other) ? i : -1)).filter((i) => i >= 0);
      if (paragraphs.length !== 1) throw new Error(`Codex block: ${section || 'the title'} has ${paragraphs.length} paragraphs, not one`);
      [at] = paragraphs;
    } else throw new Error(`Codex block: cannot place "${line.slice(0, 40)}"`);
    lines[at] = line;
    last = at;
  }
  return lines.join('\n');
}

/** The brief for these inputs: the template (the first ```markdown fence of the document), with the Codex block (the
 * second) put in for a Codex worker, filled. */
export function render(doc, inputs) {
  const [template, codexBlock] = fences(doc);
  if (template === undefined || (inputs.agent === 'codex' && codexBlock === undefined))
    throw new Error('worker-brief.md: the template or the Codex block fence is missing');
  return fill(inputs.agent === 'codex' ? mergeCodex(template, codexBlock) : template, inputs);
}

// ---- check: the brief and the start command, before the worker is opened.

export const CHECKS = ['title-command', 'ticket-number', 'model-name', 'slots', 'command'];
const TRAILER = /Co-Authored-By: ([^<`\n]+?) <([^>\n]+)>/g;
const SLOT = /<([^<>\n]*)>/g;
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The word before a position and the token it ends (`view `, `acquire claude/`, "브랜치 `"), and what lies before that. */
const nearLeft = (left) => {
  const near = /(?:\S+\s+)?\S*$/.exec(left)[0];
  return { near, rest: left.slice(0, left.length - near.length) };
};

/** The title line's pattern, read from the template's `# ` line: named groups number, agent, model, effort. */
function titlePattern(template) {
  const line = template.split('\n').find((l) => l.startsWith('# ')) ?? '';
  const groups = { '<N>': '(?<number>\\d+)', '<제목>': '.*', '<new | repair>': '(?:new|repair)', '<Claude | Codex>': '(?<agent>\\S+)',
    '<모델>': '(?<model>.+)', '<effort>': '(?<effort>\\S+)' };
  return new RegExp(`^${line.split(/(<[^<>\n]*>)/).map((part) => groups[part] ?? escape(part)).join('')}\\s*$`);
}

/** The brief's branch pattern, read from the template's first `claude/<N>-<slug>` (the checkout line): group 1 is the branch. */
function branchPattern(template) {
  const line = template.split('\n').find((l) => l.includes(BRANCH_SLOT)) ?? '';
  const at = line.indexOf(BRANCH_SLOT);
  const { near } = nearLeft(line.slice(0, at));
  const after = line.charAt(at + BRANCH_SLOT.length);
  return new RegExp(`${escape(near)}((?:claude|codex)/\\d+-[a-z0-9-]+)${escape(after)}`);
}

/** Where the template puts the ticket number, as regexes with the number as group 1: for each `<N>`, the word before it
 * and the token it ends (`implement #`, `acquire claude/`), anchored at the line start when only `#` marks are before it
 * (the title); `claude/` also matches `codex/`. When that prefix also comes before another slot (`gh issue view <N>` and
 * `gh issue view <명세>` in one line), the text after `<N>` is added a character at a time until the pattern no longer
 * picks a number out of any other slot. Derived from the document, so a new `<N>` position is covered. */
export function numberPositions(doc) {
  const blocks = fences(doc);
  // Every `<N>` as 1 and every conductor slot as 2: a position pattern must find only 1s here.
  const sample = blocks.join('\n').replaceAll('<N>', '1').replace(SLOT, (whole, inner) => (HANGUL.test(inner) ? '2' : whole));
  const onlyOnes = (regex) => [...sample.matchAll(regex)].every((match) => match[1] === '1');
  const found = new Map();
  for (const line of blocks.join('\n').split('\n')) {
    for (const match of line.matchAll(/<N>/g)) {
      const { near, rest } = nearLeft(line.slice(0, match.index));
      const head = (/^[#\s]*$/.test(rest) ? `^${escape(rest)}` : '') + escape(near).replace(/claude\//g, '(?:claude|codex)/') + '(\\d+)';
      const right = line.slice(match.index + 3).split('<')[0];
      let regex = new RegExp(head, 'gm');
      for (let k = 1; !onlyOnes(regex) && k <= right.length; k += 1) regex = new RegExp(head + escape(right.slice(0, k)), 'gm');
      if (!onlyOnes(regex)) throw new Error(`worker-brief.md: cannot tell the ticket number after "${near}" from another slot; reword one of them`);
      found.set(regex.source, regex);
    }
  }
  return [...found.values()];
}

/** The words of a shell command with their offsets: quotes group, a backslash-newline or whitespace separates. */
function words(text) {
  const out = [];
  let word = null, quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (!quote && char === '\\' && text[i + 1] === '\n') { i += 1; if (word) { out.push(word); word = null; } continue; }
    if (!quote && /\s/.test(char)) { if (word) { out.push(word); word = null; } continue; }
    word ??= { text: '', at: i };
    if (quote) { if (char === quote) quote = null; else word.text += char; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    word.text += char;
  }
  if (word) out.push(word);
  return out;
}

/** The flags of the start command (`--name value` or `--name=value`) with the line of each, the start's own line, and
 * the path of a `test -s` before it. */
function parseCommand(text) {
  const list = words(text);
  const flags = {};
  for (let i = 0; i < list.length; i += 1) {
    const flag = /^--([\w-]+)(?:=(.*))?$/.exec(list[i].text);
    if (!flag || flags[flag[1]]) continue;
    const value = flag[2] ?? (list[i + 1] && !list[i + 1].text.startsWith('--') ? list[i + 1].text : undefined);
    flags[flag[1]] = { value, line: lineAt(text, list[i].at) };
  }
  const create = list.findIndex((word, i) => word.text === 'create' && ['workspaces', 'agents'].includes(list[i - 1]?.text));
  const testS = list.findIndex((word, i) => word.text === '-s' && list[i - 1]?.text === 'test');
  return {
    flags,
    startLine: create >= 0 ? lineAt(text, list[create].at) : 1,
    tested: testS >= 0 && list[testS + 1] ? { value: list[testS + 1].text, line: lineAt(text, list[testS + 1].at) } : null,
  };
}

/** The brief's title: its line, number, agent word, model name, effort and model flag (null when the name is unknown). */
function readTitle(template, briefLines) {
  const index = briefLines.findIndex((line) => line.startsWith('# '));
  const match = titlePattern(template).exec(briefLines[index] ?? '');
  if (!match) return { line: Math.max(index + 1, 1), parsed: false };
  const { number, agent, model, effort } = match.groups;
  const flag = Object.entries(MODELS).find(([, m]) => AGENT_WORD[m.agent] === agent && m.name === model)?.[0] ?? null;
  return { line: index + 1, parsed: true, number: Number(number), agent, model, effort, flag };
}

/** title-command: the title's agent, model and effort are the start command's. */
function checkTitleCommand({ doc, title, cmd, add }) {
  if (!title.parsed) {
    const line = (fences(doc)[0] ?? '').split('\n').find((l) => l.startsWith('# '));
    add('brief', title.line, 'title-command', `the title does not follow the template's title line "${line}"`);
    return;
  }
  if (!title.flag) add('brief', title.line, 'title-command', `the title's model "${title.agent} ${title.model}" is not one of: ${Object.values(MODELS).map((m) => `${AGENT_WORD[m.agent]} ${m.name}`).join(', ')}`);
  const { flags } = cmd;
  const missing = ['agent', 'model', 'effort'].filter((name) => !flags[name]?.value);
  if (missing.length) add('command', cmd.startLine, 'title-command', `the start command has no ${missing.map((name) => `--${name}`).join(', ')}`);
  if (flags.agent?.value && AGENT_WORD[flags.agent.value] !== title.agent)
    add('command', flags.agent.line, 'title-command', `--agent ${flags.agent.value}, but the title says ${title.agent}`);
  if (flags.model?.value && title.flag && flags.model.value !== title.flag)
    add('command', flags.model.line, 'title-command', `--model ${flags.model.value}, but the title says ${title.model} (--model ${title.flag})`);
  if (flags.effort?.value && flags.effort.value !== title.effort)
    add('command', flags.effort.line, 'title-command', `--effort ${flags.effort.value}, but the title says ${title.effort}`);
}

/** ticket-number (F47): the template's number positions hold the title's number, with no exception; any other `#N` or
 * `workers/N` in the brief or the command must be in `allow`. One report per line and number. */
function checkTicketNumber({ doc, brief, command, allow, title, add }) {
  if (!title.parsed) return;
  const seen = new Set();
  const scan = (file, text, regex, strict) => {
    for (const match of text.matchAll(regex)) {
      const other = Number(match[1]);
      const line = lineAt(text, match.index);
      if (other === title.number || (!strict && allow.includes(other)) || seen.has(`${file}:${line}:${other}`)) continue;
      seen.add(`${file}:${line}:${other}`);
      add(file, line, 'ticket-number', strict
        ? `"${match[0]}" is where the template puts this ticket's number (#${title.number}); a copied brief kept #${other}`
        : `#${other} is not this ticket (#${title.number}); fix it, or pass --allow ${other} if the brief means that ticket`);
    }
  };
  for (const regex of numberPositions(doc)) scan('brief', brief, regex, true);
  for (const [file, text] of [['brief', brief], ['command', command]]) {
    scan(file, text, /(?<![\w&])#(\d+)\b/g, false);
    scan(file, text, /workers\/(\d+)(?=[/-])/g, false);
  }
}

/** model-name: the brief has a Co-Authored-By trailer and it names the title's model; when the title's model is unknown,
 * the trailer is compared with the start command's (otherwise title-command ties the command to the title). */
function checkModelName({ brief, title, cmd, add }) {
  if (!title.parsed) return;
  const trailers = [...brief.matchAll(TRAILER)];
  if (!trailers.length) add('brief', title.line, 'model-name', 'the brief has no `Co-Authored-By: … <…>` trailer to name the model');
  const author = title.agent === 'Codex' ? 'Codex' : `${title.agent} ${title.model}`;
  const { flags } = cmd;
  for (const match of trailers) {
    const trailer = `${match[1]} <${match[2]}>`;
    const line = lineAt(brief, match.index);
    if (match[1] !== author || (title.flag && trailer !== MODELS[title.flag].trailer))
      add('brief', line, 'model-name', `the trailer names "${trailer}", but the title says ${title.agent} ${title.model}${title.flag ? ` (${MODELS[title.flag].trailer})` : ''}`);
    const commandModel = MODELS[flags.model?.value];
    if (!title.flag && commandModel && trailer !== commandModel.trailer)
      add('command', flags.model.line, 'model-name', `--model ${flags.model.value} is "${commandModel.trailer}", but the brief's trailer (line ${line}) says "${trailer}"`);
  }
  if (flags.model?.value && !MODELS[flags.model.value])
    add('command', flags.model.line, 'model-name', `--model ${flags.model.value} is not one of: ${Object.keys(MODELS).join(', ')}`);
}

/** slots: no ⟦채울 칸: …⟧ mark and no template slot (`<…>` holding Korean text) is left. */
function checkSlots({ briefLines, add }) {
  briefLines.forEach((line, i) => {
    for (const match of line.matchAll(new RegExp(`${MARK_RE.source}|${SLOT.source}`, 'g')))
      if (match[0].startsWith('⟦') || HANGUL.test(match[1])) add('brief', i + 1, 'slots', `unfilled: ${match[0]}`);
  });
}

/** command: the start command opens this brief (its `--prompt` and any `test -s` name the brief's path) on its branch. */
function checkCommand({ doc, brief, briefPath, cmd, add }) {
  const { flags, startLine, tested } = cmd;
  const branch = branchPattern(fences(doc)[0] ?? '').exec(brief)?.[1];
  if (branch && flags.branch?.value !== branch)
    add('command', flags.branch?.line ?? startLine, 'command', `--branch ${flags.branch?.value ?? '(none)'}, but the brief says ${branch}`);
  if (!briefPath) return;
  if (!flags.prompt?.value?.includes(briefPath)) add('command', flags.prompt?.line ?? startLine, 'command', `--prompt does not name ${briefPath}`);
  if (tested && tested.value !== briefPath) add('command', tested.line, 'command', `test -s ${tested.value}, but the brief is ${briefPath}`);
}

/** Problems with a brief and the start command meant to open it, each `{ file: 'brief'|'command', line, check, message }`,
 * sorted by file, line and check. `doc` is worker-brief.md (the template the brief came from). `allow`: other ticket
 * numbers the brief may name in its own text. `briefPath`: the brief's absolute path, which `--prompt` must name. */
export function check({ doc, brief, command, allow = [], briefPath }) {
  const problems = [];
  const briefLines = brief.split('\n');
  const context = {
    doc, brief, briefLines, command, allow, briefPath, cmd: parseCommand(command), title: readTitle(fences(doc)[0] ?? '', briefLines),
    add: (file, line, name, message) => problems.push({ file, line, check: name, message }),
  };
  for (const run of [checkTitleCommand, checkTicketNumber, checkModelName, checkSlots, checkCommand]) run(context);
  const order = (p) => [p.file === 'brief' ? 0 : 1, p.line, CHECKS.indexOf(p.check)];
  return problems.sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
}

// ---- CLI

const HELP = `Usage: node tools/worker-brief.mjs new --number N --slug SLUG --agent claude|codex --model MODEL --effort EFFORT
                                     --base SHA [--title TITLE] [--spec M] [--out PATH] [--force]
       node tools/worker-brief.mjs check --brief PATH (--command TEXT | --command-file PATH) [--allow N[,N…]]
new: write a worker brief from the template in docs/harness/worker-brief.md. The six inputs fill the title's model and
     effort, the ticket number, the branch (claude/ or codex/ N-SLUG), the base SHA and the commit trailer; for codex the
     template takes the lines of the document's Codex block. Every other slot is left as a ⟦채울 칸: …⟧ mark for the
     conductor, and listed with its line.
  --model: ${Object.entries(MODELS).map(([flag, m]) => `${flag} (${m.agent})`).join(', ')}.
  --effort: low, medium, high, xhigh or max (codex: medium or high). --base: the short SHA of origin/main. --slug: lowercase words joined by -.
  --title: the ticket title; without it, read with \`gh issue view N --json title\`. --spec M: the parent spec issue
     (else its slot is left to fill). --out: write there (creating its directory) and list the slots; without it, print
     the brief. An existing --out file is not overwritten without --force.
check: before the start command, check the brief and that command (the \`superset workspaces create …\` text, given
     inline or as a file): title-command (the title's agent, model and effort are --agent, --model, --effort),
     ticket-number (the template's number positions hold the title's number, F47; any other #N or workers/N in the brief
     or the command needs --allow N), model-name (the Co-Authored-By trailer names the title's model), slots (no
     ⟦채울 칸: …⟧ mark or <…> template slot is left), command (--branch is the brief's branch; --prompt and any
     \`test -s\` name the brief's absolute path). Prints each problem as path:line: [check] message.
Exit: new 0 written; check 0 clean, 1 problems; 1 a failed read (title, template) or an existing --out; 2 bad usage or
     an unreadable or empty brief or command file.
--help: show this help and exit 0.`;

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CODEX_EFFORTS = ['medium', 'high']; // Sol medium, high for locking, promotion or rollback (process.md "Codex 워커")
const VALID = {
  number: (v) => /^[1-9]\d*$/.test(v), spec: (v) => /^[1-9]\d*$/.test(v), slug: (v) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v),
  agent: (v) => v in AGENT_WORD, model: (v) => Object.hasOwn(MODELS, v), effort: (v) => EFFORTS.includes(v),
  base: (v) => /^[0-9a-f]{7,40}$/.test(v), title: (v) => v.trim() !== '' && !v.includes('\n'), out: (v) => v !== '',
  brief: (v) => v !== '', command: (v) => v.trim() !== '', 'command-file': (v) => v !== '',
  allow: (v) => /^[1-9]\d*(?:,[1-9]\d*)*$/.test(v),
};
const OPTIONS = {
  new: { required: ['number', 'slug', 'agent', 'model', 'effort', 'base'], optional: ['title', 'spec', 'out'], switches: ['force'] },
  check: { required: ['brief'], optional: ['command', 'command-file', 'allow'], switches: [] },
};

/** `{ mode, values }` for valid arguments, else null. */
function parse(argv) {
  const [mode, ...rest] = argv;
  const spec = OPTIONS[mode];
  if (!spec) return null;
  const values = {};
  for (let i = 0; i < rest.length; i += 1) {
    const name = /^--([\w-]+)$/.exec(rest[i])?.[1];
    if (spec.switches.includes(name) && !(name in values)) { values[name] = true; continue; }
    const value = rest[i + 1];
    if (![...spec.required, ...spec.optional].includes(name) || name in values || value === undefined || !VALID[name](value)) return null;
    values[name] = value;
    i += 1;
  }
  if (!spec.required.every((name) => name in values)) return null;
  if (mode === 'new' && MODELS[values.model].agent !== values.agent) return null;
  if (mode === 'new' && values.agent === 'codex' && !CODEX_EFFORTS.includes(values.effort)) return null;
  if (mode === 'check' && ('command' in values) === ('command-file' in values)) return null;
  return { mode, values };
}

const TEMPLATE = new URL('../docs/harness/worker-brief.md', import.meta.url);
const readDocFile = () => readFileSync(TEMPLATE, 'utf8');

/** The ticket title, read with `gh` from this checkout's origin repository (as worker-watch reads issue states). */
function readIssueTitle(number) {
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 10000 });
  const repo = remote.status === 0 ? repoFromRemote(remote.stdout) : null;
  const result = spawnSync('gh', ['issue', 'view', String(number), '--json', 'title', '--jq', '.title', ...(repo ? ['--repo', repo] : [])],
    { encoding: 'utf8', timeout: 30000 });
  if (result.error || result.status !== 0) throw new Error((result.stderr || result.error?.message || `exit ${result.status}`).toString().trim());
  const title = result.stdout.trim();
  if (!title) throw new Error('empty title');
  return title;
}

const slotLines = (text) => text.split('\n').flatMap((line, i) => [...line.matchAll(new RegExp(MARK_RE.source, 'g'))].map((m) => ({ line: i + 1, mark: m[0] })));

/** The reads and writes are injectable so tests need neither `gh` nor the repository's files. */
export async function main(argv, { readDoc = readDocFile, readTitle = readIssueTitle, log = console.log, error = console.error } = {}) {
  if (argv.length === 1 && argv[0] === '--help') { log(HELP); return 0; }
  const parsed = parse(argv);
  if (!parsed) { error(HELP); return 2; }
  const { mode, values } = parsed;
  let doc;
  try { doc = readDoc(); } catch (cause) { error(`worker-brief: cannot read the template: ${cause.message}`); return 1; }

  if (mode === 'new') {
    const out = values.out && resolve(values.out);
    if (out && existsSync(out) && !values.force) { error(`worker-brief: ${out} exists; pass --force to overwrite it`); return 1; }
    let title = values.title;
    if (title === undefined) {
      try { title = await readTitle(Number(values.number)); }
      catch (cause) { error(`worker-brief: cannot read the title of #${values.number} (${cause.message}); pass --title`); return 1; }
    }
    let brief;
    try { brief = render(doc, { ...values, number: Number(values.number), spec: values.spec && Number(values.spec), title }); }
    catch (cause) { error(`worker-brief: ${cause.message}`); return 1; }
    const slots = slotLines(brief);
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, brief);
      log([`wrote ${out}; fill ${slots.length} slots, then run check:`, ...slots.map((s) => `${out}:${s.line}: ${s.mark}`)].join('\n'));
    } else {
      log(brief);
      error([`fill ${slots.length} slots, then run check:`, ...slots.map((s) => `line ${s.line}: ${s.mark}`)].join('\n'));
    }
    return 0;
  }

  const read = (path) => {
    const text = readFileSync(path, 'utf8');
    if (!text.trim()) throw new Error('empty file');
    return text;
  };
  const briefPath = resolve(values.brief);
  let brief, command;
  try { brief = read(briefPath); } catch (cause) { error(`worker-brief: cannot read ${briefPath}: ${cause.message}`); return 2; }
  if (values.command !== undefined) command = values.command;
  else {
    try { command = read(values['command-file']); } catch (cause) { error(`worker-brief: cannot read ${values['command-file']}: ${cause.message}`); return 2; }
  }
  const allow = values.allow ? values.allow.split(',').map(Number) : [];
  let problems;
  try { problems = check({ doc, brief, command, allow, briefPath }); }
  catch (cause) { error(`worker-brief: ${cause.message}`); return 1; }
  const label = { brief: values.brief, command: values['command-file'] ?? 'command' };
  if (!problems.length) {
    log(`ok: ${values.brief} and its start command pass ${CHECKS.join(', ')}`);
    return 0;
  }
  log([...problems.map((p) => `${label[p.file]}:${p.line}: [${p.check}] ${p.message}`), `${problems.length} problem${problems.length === 1 ? '' : 's'}`].join('\n'));
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
