/** Brief generator and pre-start check (#61). Most cases render a small synthetic template document; the cases at the end
 * render the real docs/harness/worker-brief.md and compare with literals written from it. No case calls `gh`. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKS, check, main, numberPositions, render } from './worker-brief.mjs';

const DOC = [
  '# 틀',
  '',
  '```markdown',
  '# 티켓 #<N>: <제목> (<new | repair>), <Claude | Codex> <모델> <effort>',
  '',
  '## 따를 스킬',
  '',
  '`implement #<N>`을 따른다. `gh issue view <N> --json body`, 상위 명세 `gh issue view <명세> --json body`.',
  '',
  '## 고정 규칙',
  '',
  '- 먼저 읽는다: `AGENTS.md`, <이 티켓에 필요한 절>.',
  '- 체크아웃: 브랜치 `claude/<N>-<slug>`, 기준은 `develop` `<짧은 SHA>`.',
  '- 이 세션은 권한 확인 없이 돈다.',
  '  - 소유자 전용',
  '- 하지 않는 것: 데이터 업데이트(맡긴 경우만), `kill <pid>`.',
  '- 커밋은 `Refs #<N>`, `Closes #<N>`, 끝줄 `Co-Authored-By: <워커 모델 이름> <noreply@anthropic.com>`.',
  '',
  '## 게이트와 병합',
  '',
  '1. `merge-lock.sh acquire claude/<N>-<slug>`<, 데이터면 `check:data`>.',
  '```',
  '',
  '## 칸 채우기',
  '',
  '- Codex 칸:',
  '',
  '```markdown',
  '## 따를 스킬',
  '',
  'Skill 도구가 없으므로 `implement #<N>`을 파일로 읽는다.',
  '',
  '## 고정 규칙',
  '',
  '- 이 세션은 승인 없이 돈다.',
  '- 하지 않는 것: 데이터 업데이트(어떤 경우에도), `kill <pid>`.',
  '- 제외 목록에 닿으면 멈춘다.',
  '```',
  '',
].join('\n');

const inputs = { number: 61, slug: 'brief-generator', agent: 'claude', model: 'opus', effort: 'high', base: '91f7635', title: '브리프 생성기' };

test('a Claude brief fills the six inputs and the title, and marks the human slots', () => {
  assert.equal(render(DOC, inputs), [
    '# 티켓 #61: 브리프 생성기 (new), Claude Opus 5.5 high',
    '',
    '## 따를 스킬',
    '',
    '`implement #61`을 따른다. `gh issue view 61 --json body`, 상위 명세 `gh issue view ⟦채울 칸: 명세⟧ --json body`.',
    '',
    '## 고정 규칙',
    '',
    '- 먼저 읽는다: `AGENTS.md`, ⟦채울 칸: 이 티켓에 필요한 절⟧.',
    '- 체크아웃: 브랜치 `claude/61-brief-generator`, 기준은 `develop` `91f7635`.',
    '- 이 세션은 권한 확인 없이 돈다.',
    '  - 소유자 전용',
    '- 하지 않는 것: 데이터 업데이트(맡긴 경우만), `kill <pid>`.',
    '- 커밋은 `Refs #61`, `Closes #61`, 끝줄 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.',
    '',
    '## 게이트와 병합',
    '',
    '1. `merge-lock.sh acquire claude/61-brief-generator`⟦채울 칸: , 데이터면 `check:data`⟧.',
    '',
  ].join('\n'));
});

const codex = { ...inputs, agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium', spec: 32 };

test('a Codex brief takes the Codex block lines in place of the template lines and the codex/ branch', () => {
  assert.equal(render(DOC, codex), [
    '# 티켓 #61: 브리프 생성기 (new), Codex gpt-6.2-sol medium',
    '',
    '## 따를 스킬',
    '',
    'Skill 도구가 없으므로 `implement #61`을 파일로 읽는다.',
    '',
    '## 고정 규칙',
    '',
    '- 먼저 읽는다: `AGENTS.md`, ⟦채울 칸: 이 티켓에 필요한 절⟧.',
    '- 체크아웃: 브랜치 `codex/61-brief-generator`, 기준은 `develop` `91f7635`.',
    '- 이 세션은 승인 없이 돈다.',
    '  - 소유자 전용',
    '- 하지 않는 것: 데이터 업데이트(어떤 경우에도), `kill <pid>`.',
    '- 제외 목록에 닿으면 멈춘다.',
    '- 커밋은 `Refs #61`, `Closes #61`, 끝줄 `Co-Authored-By: Codex <noreply@openai.com>`.',
    '',
    '## 게이트와 병합',
    '',
    '1. `merge-lock.sh acquire codex/61-brief-generator`⟦채울 칸: , 데이터면 `check:data`⟧.',
    '',
  ].join('\n'));
});

test('the Claude and Codex briefs differ only in the agent lines', () => {
  const claudeLines = render(DOC, inputs).split('\n'), codexLines = render(DOC, { ...codex, effort: 'high', spec: undefined }).split('\n');
  const changed = codexLines.filter((line) => !claudeLines.includes(line));
  assert.deepEqual(changed, [
    '# 티켓 #61: 브리프 생성기 (new), Codex gpt-6.2-sol high',
    'Skill 도구가 없으므로 `implement #61`을 파일로 읽는다.',
    '- 체크아웃: 브랜치 `codex/61-brief-generator`, 기준은 `develop` `91f7635`.',
    '- 이 세션은 승인 없이 돈다.',
    '- 하지 않는 것: 데이터 업데이트(어떤 경우에도), `kill <pid>`.',
    '- 제외 목록에 닿으면 멈춘다.',
    '- 커밋은 `Refs #61`, `Closes #61`, 끝줄 `Co-Authored-By: Codex <noreply@openai.com>`.',
    '1. `merge-lock.sh acquire codex/61-brief-generator`⟦채울 칸: , 데이터면 `check:data`⟧.',
  ]);
});

// ---- check: the brief and the start command it will be launched with.
const SLOT_MARK = /⟦채울 칸: ([^⟧]*)⟧/g; // a slot left for the conductor; group 1 is its text
const filled = (text) => text.replace(SLOT_MARK, 'x');
const BRIEF_PATH = '/w/.runtime/workers/61/brief.md';
const start = ({ agent = 'claude', model = 'opus', effort = 'high', branch = 'claude/61-brief-generator', name = '#61 브리프 생성기', path = BRIEF_PATH } = {}) => [
  `test -s ${path} && superset workspaces create --local --project 9d5f1c2e-0000-4000-8000-000000000001 \\`,
  `  --name "${name}" --branch ${branch} --base-branch develop --skip-branch-prefix \\`,
  `  --agent ${agent} --model ${model} --effort ${effort} \\`,
  `  --prompt "Read ${path} and follow it." --json`,
].join('\n');
const run = (brief, command = start(), allow = []) =>
  check({ doc: DOC, brief, command, allow, briefPath: BRIEF_PATH }).map(({ file, line, check: name }) => `${file}:${line} ${name}`);
const good = filled(render(DOC, inputs));

test('a filled brief and its own start command pass every check', () => {
  assert.deepEqual(run(good), []);
  const codexBrief = filled(render(DOC, codex));
  assert.deepEqual(run(codexBrief, start({ agent: 'codex', model: 'gpt-6.2-sol', effort: 'medium', branch: 'codex/61-brief-generator' })), []);
});

test('title-command: the start command must name the title\'s agent, model and effort', () => {
  assert.deepEqual(run(good, start({ effort: 'medium' })), ['command:3 title-command']);
  assert.deepEqual(run(good, start({ model: 'sonnet' })), ['command:3 title-command']);
  assert.deepEqual(run(good, start({ agent: 'codex' })), ['command:3 title-command']);
  assert.deepEqual(run(good, start().replace(' --effort high', '')), ['command:1 title-command']);
});

test('ticket-number (F47): a copy of an older brief that kept its number fails at that line', () => {
  // The F47 copy: #53's brief with the title, branch, `gh issue view`, Refs and Closes changed, `implement #53` kept.
  const old = filled(render(DOC, { ...inputs, number: 53 }))
    .replace('# 티켓 #53', '# 티켓 #61').replaceAll('claude/53-', 'claude/61-').replace('view 53', 'view 61')
    .replace('Refs #53', 'Refs #61').replace('Closes #53', 'Closes #61');
  assert.deepEqual(run(old), ['brief:5 ticket-number']);
  assert.deepEqual(run(old, start(), [53]), ['brief:5 ticket-number'], 'a template position never takes another number');
});

test('ticket-number: another ticket named in free text needs --allow; so does one in the start command', () => {
  const context = good.replace('- 먼저 읽는다: `AGENTS.md`, x.', '- 먼저 읽는다: `AGENTS.md`, #62의 브리프, `.runtime/workers/60/`.');
  assert.deepEqual(run(context), ['brief:9 ticket-number', 'brief:9 ticket-number']);
  assert.deepEqual(run(context, start(), [60, 62]), []);
  assert.deepEqual(run(good, start({ name: '#53 브리프 생성기' })), ['command:2 ticket-number']);
});

test('model-name: the commit trailer names the model of the title and the start command', () => {
  const sonnetTrailer = good.replace('Claude Opus 5.5 <noreply', 'Claude Sonnet 5.5 <noreply');
  assert.deepEqual(run(sonnetTrailer), ['brief:14 model-name']);
  const unknown = good.replace('Claude Opus 5.5 high', 'Claude Opus high');
  assert.deepEqual(run(unknown), ['brief:1 title-command', 'brief:14 model-name']);
});

test('slots: a slot left for the conductor fails at its line, a template slot too', () => {
  assert.deepEqual(run(render(DOC, inputs)), ['brief:5 slots', 'brief:9 slots', 'brief:18 slots']);
  assert.deepEqual(run(good.replace('`AGENTS.md`, x', '`AGENTS.md`, <그 밖의 절>')), ['brief:9 slots']);
});

test('command: the start command opens this brief on its branch', () => {
  assert.deepEqual(run(good, start({ branch: 'claude/61-other' })), ['command:2 command']);
  const other = '/w/.runtime/workers/61/old.md';
  assert.deepEqual(run(good, start({ path: other })), ['command:1 command', 'command:4 command']);
});

// ---- CLI. The template document and the title read are injected; files go to a temporary directory.
async function cli(argv, { titles = {}, files = {} } = {}) {
  const stdout = [], stderr = [], titleReads = [];
  const code = await main(argv, {
    readDoc: () => DOC,
    readTitle: (number) => { titleReads.push(number); if (!(number in titles)) throw new Error(`no issue ${number}`); return titles[number]; },
    log: (line) => stdout.push(line), error: (line) => stderr.push(line), ...files,
  });
  return { code, stdout: stdout.join('\n'), stderr: stderr.join('\n'), titleReads };
}
const NEW = ['new', '--number', '61', '--slug', 'brief-generator', '--agent', 'claude', '--model', 'opus', '--effort', 'high', '--base', '91f7635'];

test('new writes the brief, lists the slots left to fill, and never overwrites one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-brief-'));
  try {
    const out = join(dir, 'workers', '61', 'brief.md');
    let result = await cli([...NEW, '--out', out], { titles: { 61: '브리프 생성기' } });
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.titleReads, [61]);
    assert.equal(readFileSync(out, 'utf8'), render(DOC, inputs));
    assert.equal(result.stdout, [`wrote ${out}; fill 3 slots, then run check:`,
      `${out}:5: ⟦채울 칸: 명세⟧`, `${out}:9: ⟦채울 칸: 이 티켓에 필요한 절⟧`, `${out}:18: ⟦채울 칸: , 데이터면 \`check:data\`⟧`].join('\n'));
    writeFileSync(out, 'filled by the conductor');
    result = await cli([...NEW, '--out', out, '--title', '다른 제목']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /exists/);
    assert.deepEqual(result.titleReads, [], '--title is used instead of gh');
    assert.equal(readFileSync(out, 'utf8'), 'filled by the conductor');
    result = await cli([...NEW, '--out', out, '--title', '다른 제목', '--force']);
    assert.equal(result.code, 0);
    assert.match(readFileSync(out, 'utf8'), /^# 티켓 #61: 다른 제목 \(new\)/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('new without --out prints the brief; a failed title read exits 1', async () => {
  let result = await cli([...NEW, '--title', '브리프 생성기', '--spec', '32']);
  assert.equal(result.code, 0);
  assert.equal(result.stdout, render(DOC, { ...inputs, spec: 32 }));
  assert.match(result.stderr, /fill 2 slots/);
  result = await cli(NEW);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /cannot read the title of #61.*--title/);
});

test('bad usage exits 2 without reading anything', async () => {
  const without = (flag) => { const i = NEW.indexOf(flag); return [...NEW.slice(0, i), ...NEW.slice(i + 2)]; };
  const set = (flag, value) => NEW.map((word, i) => (NEW[i - 1] === flag ? value : word));
  for (const argv of [[], ['new'], ['other'], without('--base'), without('--slug'), set('--model', 'gpt-6.2-sol'),
    set('--agent', 'codex'), set('--model', 'gpt-6.1-terra'), set('--effort', 'huge'), set('--base', 'main'),
    set('--slug', 'Brief_Generator'), set('--number', '0'), [...NEW, '--spec', 'x'], [...NEW, '--unknown', '1'],
    ['check', '--brief', 'b.md'], ['check', '--command', 'x'], ['check', '--brief', 'b.md', '--command', 'x', '--allow', 'a']]) {
    const result = await cli(argv);
    assert.equal(result.code, 2, JSON.stringify(argv));
    assert.deepEqual(result.titleReads, []);
    assert.match(result.stderr, /Usage: node tools\/worker-brief\.mjs new/);
  }
});

test('check prints each problem as path:line and exits 1; a clean pair exits 0; a missing brief exits 2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'worker-brief-'));
  try {
    const brief = join(dir, 'brief.md'), command = join(dir, 'start.sh');
    writeFileSync(brief, good);
    writeFileSync(command, start({ path: brief }));
    let result = await cli(['check', '--brief', brief, '--command-file', command]);
    assert.equal(result.code, 0, result.stdout);
    assert.equal(result.stdout, `ok: ${brief} and its start command pass ${CHECKS.join(', ')}`);
    result = await cli(['check', '--brief', brief, '--command', start({ path: brief, effort: 'low', name: '#62 x' }), '--allow', '53']);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, ['command:2: [ticket-number] #62 is not this ticket (#61); fix it, or pass --allow 62 if the brief means that ticket',
      'command:3: [title-command] --effort low, but the title says high', '2 problems'].join('\n'));
    result = await cli(['check', '--brief', brief, '--command-file', command, '--allow', '62,60']);
    assert.equal(result.code, 0);
    writeFileSync(brief, good.replace('Claude Opus 5.5 <', 'Claude Haiku 5.5 <'));
    result = await cli(['check', '--brief', brief, '--command-file', command]);
    assert.match(result.stdout, new RegExp(`^${brief.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:14: \\[model-name\\]`));
    result = await cli(['check', '--brief', join(dir, 'missing.md'), '--command-file', command]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /cannot read .*missing\.md/);
    writeFileSync(brief, '');
    assert.equal((await cli(['check', '--brief', brief, '--command-file', command])).code, 2, 'an empty brief is not a brief (F41)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- The real template, docs/harness/worker-brief.md. Expected values are literals read off that document.
const REAL = readFileSync(new URL('../docs/harness/worker-brief.md', import.meta.url), 'utf8');
const realInputs = { ...inputs, title: '브리프 생성기와 시작 전 검사' };
const marks = (text) => [...text.matchAll(SLOT_MARK)].map((m) => m[1]);

test('real template: a Claude brief fills the fixed lines and leaves the nine human slots', () => {
  const brief = render(REAL, realInputs);
  const lines = brief.split('\n');
  assert.equal(lines[0], '# 티켓 #61: 브리프 생성기와 시작 전 검사 (new), Claude Opus 5.5 high');
  assert.ok(lines.includes('- 체크아웃: 지금 시작한 디렉터리(Paradev 워크스페이스의 워크트리), 브랜치 `claude/61-brief-generator`, 기준은 `develop` `91f7635`. `git fetch origin develop` 뒤 `git log -1 origin/develop`이 다르면 `origin/develop`을 merge하고 그 SHA를 기준으로 쓴다. 다른 체크아웃의 파일을 고치지 않는다(아래 병합 단계의 원본 체크아웃 명령만 예외).'));
  assert.ok(lines.includes('- 문서는 한국어, 코드와 주석과 커밋 메시지는 영어. 커밋은 중간에 `Refs #61`, 마지막 커밋에 `Closes #61`, 끝줄 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.'));
  assert.match(brief, /`\/mattpocock-skills:implement #61`을 받은 것처럼/);
  assert.match(brief, /merge-lock\.sh acquire claude\/61-brief-generator --wait 1800/);
  assert.deepEqual(marks(brief), ['명세', '이 티켓에 필요한 그 밖의 절, history 항목, 마찰 번호',
    '이 티켓이 쓰는 디렉터리와 그 테스트. 병렬 워커와 겹치는 문서 절은 한 워커에만 준다',
    '티켓에 없는, 이 워커에 필요한 사실만. 파일:줄 포인터로. 없으면 "없음"',
    '실제 워크스페이스나 원본 체크아웃에서 확인할 것이 수락 기준에 있으면 그 절차. 없으면 "없음"',
    '데이터·엔진·계산·게이트웨이·장부·주문·키 경로면: 그 뒤 `data-auditor`(Claude 워커는 Opus high 서브에이전트, Codex 워커는 `data-auditor` 역할 Sol high)', ', 데이터·엔진 경로면 `npm run check:data`',
    '결정 기록, 마찰 기록 등 이 티켓이 바꾸는 기록', '`probe`(탐침이 있으면)']);
  assert.deepEqual([...brief.matchAll(/<[^<>\n]*>/g)].map((m) => m[0]), ['<pid>', '<noreply@anthropic.com>'], 'no template slot is left unfilled or unmarked');
  assert.equal(marks(render(REAL, { ...realInputs, spec: 32 })).includes('명세'), false);
  assert.match(render(REAL, { ...realInputs, spec: 32 }), /상위 명세 `gh issue view 32 --json body,comments`/);
});

test('real template: a Codex brief differs from the Claude brief only in the agent lines', () => {
  const claudeLines = render(REAL, realInputs).split('\n');
  const brief = render(REAL, { ...realInputs, agent: 'codex', model: 'gpt-6.2-sol' });
  const only = brief.split('\n').filter((line) => !claudeLines.includes(line));
  const starts = ['# 티켓 #61: 브리프 생성기와 시작 전 검사 (', 'Skill 도구가 없으므로 `~/.claude/pl', '- 체크아웃: 지금 시작한 디렉터리(Paradev ',
    '- 이 세션은 승인과 샌드박스 없이 돈다(`--d', '- 하지 않는 것: force push, 이력', '- 데이터·엔진·계산·게이트웨이·장부·주문·키',
    '- 문서는 한국어, 코드와 주석과 커밋 메시지는 영', '4. 병합(process.md "구현 세션의 병합'];
  assert.deepEqual(only.map((line, i) => line.startsWith(starts[i]) ? starts[i] : line), starts);
  assert.equal(brief.split('\n').length, claudeLines.length + 1, 'the exclusion line is the one added line');
  assert.match(brief, /^# 티켓 #61: .* \(new\), Codex gpt-6\.2-sol high$/m);
  assert.match(brief, /`Co-Authored-By: Codex <noreply@openai\.com>`/);
  assert.match(brief, /데이터 업데이트 실행\(어떤 경우에도\)/);
  assert.match(brief, /  - `pbl resume`, `pbl ack`/, 'the owner-only list stays under the Codex permission line');
  assert.doesNotMatch(brief, /claude\/61|Skill 도구로|--dangerously-skip-permissions|noreply@anthropic/);
});

test('real template: the ticket number positions come from the template and the Codex block', () => {
  assert.deepEqual(numberPositions(REAL).map((regex) => regex.source), ['^# 티켓 #(\\d+)', '`\\/mattpocock-skills:implement #(\\d+)', 'view (\\d+) --json n',
    '브랜치 `(?:claude|codex)\\/(\\d+)', '`Refs #(\\d+)', '`Closes #(\\d+)', 'acquire (?:claude|codex)\\/(\\d+)',
    '--ff-only (?:claude|codex)\\/(\\d+)', '커밋\\(`Closes #(\\d+)', 'push (?:claude|codex)\\/(\\d+)', 'release (?:claude|codex)\\/(\\d+)']);
});

test('CLI: help, and new and check on the real template without gh', () => {
  const tool = fileURLToPath(new URL('./worker-brief.mjs', import.meta.url));
  const cmd = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
  const help = cmd('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /versioned Sol model ID \(codex\)/);
  assert.equal(cmd('new').status, 2);
  const dir = mkdtempSync(join(tmpdir(), 'worker-brief-'));
  try {
    const brief = join(dir, 'brief.md');
    const made = cmd('new', '--number', '61', '--slug', 'brief-generator', '--agent', 'codex', '--model', 'gpt-6.2-sol', '--effort', 'medium',
      '--base', '91f7635', '--title', '브리프 생성기', '--out', brief);
    assert.equal(made.status, 0, made.stderr);
    const checked = cmd('check', '--brief', brief, '--command',
      `superset workspaces create --local --name "#61 x" --branch codex/61-brief-generator --agent codex --model gpt-6.2-sol --effort medium --prompt "Read ${brief} and follow it."`);
    assert.equal(checked.status, 1);
    assert.equal(checked.stdout.trim().split('\n').at(-1), '9 problems');
    assert.match(checked.stdout, /:7: \[slots\] unfilled: ⟦채울 칸: 명세⟧/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- First review (Standards and Spec): a parent spec number, a missing trailer, the command model with an unknown title.
test('ticket-number: the parent spec in the skill line is not a number position (a --spec brief passes its own check)', () => {
  assert.deepEqual(run(filled(render(DOC, { ...inputs, spec: 32 }))), []);
  const briefWithSpec = filled(render(REAL, { ...realInputs, spec: 32 }));
  assert.deepEqual(check({ doc: REAL, brief: briefWithSpec, command: start(), briefPath: BRIEF_PATH }), []);
  const stale = briefWithSpec.replace('gh issue view 61 --json number', 'gh issue view 53 --json number');
  assert.deepEqual(check({ doc: REAL, brief: stale, command: start(), allow: [53], briefPath: BRIEF_PATH }).map((p) => `${p.line} ${p.check}`), ['7 ticket-number']);
});

test('model-name: a brief without a Co-Authored-By trailer fails; with an unknown title the command model is compared', () => {
  assert.deepEqual(run(good.replace(/, 끝줄 `Co-Authored-By: [^`]*`/, '')), ['brief:1 model-name']);
  const unknown = good.replace('Claude Opus 5.5 high', 'Claude Opus high');
  assert.deepEqual(run(unknown, start({ model: 'sonnet' })), ['brief:1 title-command', 'brief:14 model-name', 'command:3 model-name']);
});

test('a Codex worker takes low, medium or high effort only', async () => {
  const argv = ['new', '--number', '61', '--slug', 's', '--agent', 'codex', '--model', 'gpt-6.2-sol', '--title', 't', '--base', '91f7635', '--effort'];
  assert.equal((await cli([...argv, 'low'])).code, 0);
  assert.equal((await cli([...argv, 'xhigh'])).code, 2);
  assert.equal((await cli([...argv, 'max'])).code, 2);
  assert.equal((await cli([...argv, 'high'])).code, 0);
});

test('a number position the template cannot tell from another slot fails loudly instead of misfiring', () => {
  const ambiguous = '```markdown\n# 티켓 #<N>: <제목> (<new | repair>), <Claude | Codex> <모델> <effort>\n\n- `view <N>`\n- `view <명세>`\n```\n';
  assert.throws(() => numberPositions(ambiguous), /cannot tell the ticket number after "`view " from another slot/);
});

// ---- #63: the restart command of process.md "워커: 시작부터 보관까지" step 3 (the workspace already has the branch).
const restart = ({ model = 'opus', effort = 'high', path = BRIEF_PATH, branch } = {}) =>
  `superset agents create --workspace 1f0c2d3e-0000-4000-8000-000000000000 --local --agent claude --model ${model} --effort ${effort}`
  + `${branch ? ` --branch ${branch}` : ''} --prompt "Read ${path} and follow it." --json`;

test('command: the step 3 restart command (agents create, no --branch) passes; its other flags are still checked', () => {
  assert.deepEqual(run(good, restart()), []);
  assert.deepEqual(run(good, restart({ effort: 'medium' })), ['command:1 title-command']);
  assert.deepEqual(run(good, restart({ path: '/w/.runtime/workers/61/old.md' })), ['command:1 command']);
  assert.deepEqual(run(good, restart({ branch: 'claude/61-other' })), ['command:1 command'], 'a --branch it does give is compared');
  assert.deepEqual(run(good, start().replace(' --branch claude/61-brief-generator', '')), ['command:1 command'],
    'a workspaces create without --branch still fails');
  assert.deepEqual(run(good, restart().replace(/ --workspace \S+/, '')), ['command:1 command'], 'an agents create without --workspace is no restart');
});

test('model-name: the whole trailer, address included, is the one the title\'s agent and model give (one trailer rule)', () => {
  assert.deepEqual(run(good.replace('Claude Opus 5.5 <noreply@anthropic.com>', 'Claude Opus 5.5 <noreply@example.com>')), ['brief:14 model-name']);
  const unknown = good.replace('Claude Opus 5.5 high', 'Claude Opus high');
  // A title model outside MODELS: the trailer it gives passes model-name for the brief (the command's opus still differs).
  assert.deepEqual(run(unknown.replace('Claude Opus 5.5 <noreply@anthropic.com>', 'Claude Opus <noreply@anthropic.com>')),
    ['brief:1 title-command', 'command:3 model-name']);
  assert.deepEqual(run(unknown.replace('Claude Opus 5.5 <noreply@anthropic.com>', 'Claude Opus <noreply@example.com>')),
    ['brief:1 title-command', 'brief:14 model-name', 'command:3 model-name'], 'the address is compared too');
});
