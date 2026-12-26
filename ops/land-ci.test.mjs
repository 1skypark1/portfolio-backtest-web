// Tests for landing from GitHub: ops/land-ci.sh in temp git repos, ops/land-judge.mjs, and the shape of
// .github/workflows/land.yml. The workflow itself never runs here.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JOBS, problems } from './land-judge.mjs'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const workflow = readFileSync(here('../.github/workflows/land.yml'), 'utf8')

function repo() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'land-ci-')))
  const origin = join(root, 'origin.git')
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  }
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const commit = (cwd, files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    git(cwd, 'add', '-A')
    git(cwd, 'commit', '-q', '-m', 'change')
  }
  const clone = (name) => { git(root, 'clone', '-q', origin, name); return join(root, name) }
  git(root, 'init', '-q', '--bare', '-b', 'develop', origin)
  const work = clone('work')
  git(work, 'checkout', '-q', '-B', 'develop')
  mkdirSync(join(work, 'ops'))
  copyFileSync(here('paths.sh'), join(work, 'ops/paths.sh'))
  commit(work, { 'src/ui/a.ts': 'a\n' })
  git(work, 'push', '-q', 'origin', 'develop')
  git(work, 'checkout', '-q', '-b', 'land/x')
  const run = (cwd, ...args) => {
    const r = spawnSync('bash', [here('land-ci.sh'), ...args], { cwd, encoding: 'utf8', env })
    return { status: r.status, out: r.stdout + r.stderr, values: Object.fromEntries(r.stdout.split('\n').filter((l) => l.includes('=')).map((l) => l.split('='))) }
  }
  return {
    work, git, commit, run,
    moveDevelop: (files) => {
      const other = clone(`other-${Math.random()}`)
      commit(other, files)
      git(other, 'push', '-q', 'origin', 'develop')
    },
    /** A checkout of the branch as a job of the workflow gets it. */
    job: () => { const j = clone(`job-${Math.random()}`); git(j, 'fetch', '-q', work, 'land/x'); git(j, 'checkout', '-q', '--detach', 'FETCH_HEAD'); return j },
    develop: () => git(origin, 'rev-parse', 'develop'),
  }
}
const plan3 = (p) => [p.values.base, p.values.head, p.values.tree]

test('shell syntax is valid and shellcheck is clean', () => {
  const sc = spawnSync('shellcheck', ['-x', 'ops/land-ci.sh'], { encoding: 'utf8', cwd: here('..') })
  assert.equal(sc.status, 0, sc.stdout + sc.stderr)
})

test('a screen change picks its checks, and the planned merge with a newer develop is what lands', () => {
  const r = repo()
  r.commit(r.work, { 'src/ui/b.ts': 'b\n' })
  r.moveDevelop({ 'src/ui/c.ts': 'c\n' })
  const p = r.run(r.job(), 'plan')
  assert.equal(p.status, 0, p.out)
  const { typecheck, vitest, build, e2e, tools, rust, pytest, deny } = p.values
  assert.deepEqual([typecheck, vitest, build, e2e, tools], Array(5).fill('true'))
  assert.deepEqual([rust, pytest, deny], Array(3).fill('false'))
  const checked = r.job()
  assert.equal(r.run(checked, 'candidate', ...plan3(p)).status, 0)
  assert.equal(readFileSync(join(checked, 'src/ui/c.ts'), 'utf8'), 'c\n')
  const landed = r.job()
  const pushed = r.run(landed, 'push', ...plan3(p))
  assert.equal(pushed.status, 0, pushed.out)
  assert.equal(r.develop(), r.git(landed, 'rev-parse', 'HEAD'))
  assert.equal(r.git(landed, 'rev-parse', 'HEAD^{tree}'), p.values.tree)
})

test('a document needs no check but still gets a plan', () => {
  const r = repo()
  r.commit(r.work, { 'docs/x.md': 'x\n' })
  const p = r.run(r.job(), 'plan')
  assert.equal(p.status, 0, p.out)
  assert.ok(Object.entries(p.values).every(([k, v]) => ['base', 'head', 'tree'].includes(k) || v === 'false'), p.out)
})

test('data, engine and workflow changes, a conflict and an empty branch are refused', () => {
  for (const [files, said] of [
    [{ 'pipeline/run.py': 'x\n' }, /data or engine path/], [{ 'crates/pbl-engine/src/lib.rs': 'x\n' }, /data or engine path/],
    [{ '.github/workflows/ci.yml': 'x\n' }, /is a workflow/],
  ]) {
    const r = repo()
    r.commit(r.work, files)
    const p = r.run(r.job(), 'plan')
    assert.equal(p.status, 1); assert.match(p.out, said); assert.equal(p.values.tree, undefined)
  }
  const clash = repo()
  clash.commit(clash.work, { 'src/ui/a.ts': 'mine\n' })
  clash.moveDevelop({ 'src/ui/a.ts': 'theirs\n' })
  assert.match(clash.run(clash.job(), 'plan').out, /does not merge cleanly/)
  assert.match(repo().run(repo().job(), 'plan').out, /nothing to land/)
})

test('a branch cannot narrow its checks with its own path map', () => {
  const r = repo()
  r.commit(r.work, { 'ops/paths.sh': 'data_path() { return 1; }\nci_checks() { :; }\n', 'src/ui/b.ts': 'b\n' })
  const p = r.run(r.job(), 'plan')
  assert.equal(p.status, 0, p.out)
  assert.equal(p.values.rust, 'true') // develop's map asks every check for ops/paths.sh
})

test('nothing is pushed when develop moved after the plan or the tree is another one', () => {
  const r = repo()
  r.commit(r.work, { 'src/ui/b.ts': 'b\n' })
  const p = r.run(r.job(), 'plan')
  const [base, head] = plan3(p)
  const before = r.develop()
  assert.match(r.run(r.job(), 'push', base, head, base).out, /differs from the one that was planned/)
  assert.equal(r.develop(), before)
  r.moveDevelop({ 'src/ui/c.ts': 'c\n' })
  const moved = r.develop()
  const pushed = r.run(r.job(), 'push', ...plan3(p))
  assert.equal(pushed.status, 1); assert.match(pushed.out, /develop moved/)
  assert.equal(r.develop(), moved)
})

test('the judge stops a landing on anything but the planned result', () => {
  const chosen = (on) => Object.fromEntries(Object.values(JOBS).flatMap((c) => c ?? []).map((c) => [c, String(on.includes(c))]))
  const needs = (on, results = {}) => ({
    plan: { result: 'success', outputs: chosen(on) },
    ...Object.fromEntries(Object.entries(JOBS).map(([j, c]) => [j, { result: !c || c.some((x) => on.includes(x)) ? 'success' : 'skipped' }])),
    ...results,
  })
  assert.deepEqual(problems(needs([])), [])
  assert.deepEqual(problems(needs(['vitest', 'e2e'])), [])
  for (const result of ['failure', 'cancelled', 'skipped']) assert.deepEqual(problems(needs(['e2e'], { e2e: { result } })), [`e2e: ${result}`])
  assert.deepEqual(problems(needs([], { secrets: { result: 'failure' } })), ['secrets: failure'])
  assert.deepEqual(problems({ plan: { result: 'failure' } }), ['plan: failure'])
  assert.equal(problems({ plan: { result: 'success', outputs: {} }, secrets: { result: 'success' } }).length, 4)
  assert.equal(problems({}).length, 1)
})

test('land.yml: one landing at a time with a queue, a write token in the last job only, and the switch before the push', () => {
  assert.match(workflow, /^concurrency:\n {2}group: land\n {2}queue: max\n/m)
  assert.match(workflow, /^permissions:\n {2}contents: read\n/m)
  assert.match(workflow, /^defaults:\n {2}run:\n {4}shell: bash\n/m)
  const [before, last] = workflow.split('\n  land:\n')
  assert.doesNotMatch(before, /: write/)
  assert.deepEqual(last.match(/\w+: write/g), ['contents: write', 'actions: write'])
  assert.doesNotMatch(workflow, /secrets\.|pull_request/)
  for (const job of ['plan', ...Object.keys(JOBS)]) assert.match(workflow, new RegExp(`^ {2}${job}:$`, 'm'))
  assert.match(last, /needs: \[plan, secrets, web, tools, rust, e2e\]/)
  assert.ok(last.indexOf('node ops/land-judge.mjs') < last.indexOf('"$LAND_PUSH" != on'))
  assert.ok(last.indexOf('"$LAND_PUSH" != on') < last.indexOf('ops/land-ci.sh push'))
  // Each job runs when one of its checks is chosen, and only then.
  for (const [job, checks] of Object.entries(JOBS)) {
    const text = workflow.split(`\n  ${job}:\n`)[1].split(/\n {2}\w+:\n/)[0]
    const cond = /^ {4}if: (.*)$/m.exec(text)?.[1]
    assert.equal(cond, checks?.map((c) => `needs.plan.outputs.${c} == 'true'`).join(' || '), job)
  }
})
