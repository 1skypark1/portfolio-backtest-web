// Tests for the GitHub workflows and ops/post-check-data-status.sh (#80, #85, ADR 0003). The workflows are never run
// here. What can be checked locally is checked: the shape of each file (triggers, permissions, pins, that no check job can
// be skipped), that every check is in CI behind its ops/ci-scope.sh output or runs on this Mac, that the pinned tool versions are the ones
// ops/ names, and the shell of the `data-gate` job and of the status script, which run here against stubbed `gh` calls and
// real git repositories. ops/ci-scope.test.mjs tests which paths select which check.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tempDir } from './test-temp.mjs'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const read = (p) => readFileSync(here(p), 'utf8')
const ci = read('../.github/workflows/ci.yml')
const gateWf = read('../.github/workflows/data-gate.yml')
const lock = read('../.github/workflows/lock-owner-issues.yml')
const landWf = read('../.github/workflows/land.yml')
const workflows = { 'ci.yml': ci, 'data-gate.yml': gateWf, 'lock-owner-issues.yml': lock, 'land.yml': landWf }
const pathsScript = here('paths.sh')
const statusScript = here('post-check-data-status.sh')

/** The lines of a block that starts at `header` and runs while lines are blank or indented deeper than `header`. */
function block(source, header) {
  const lines = source.split('\n')
  const start = lines.indexOf(header)
  assert.notEqual(start, -1, `no line ${JSON.stringify(header)}`)
  const indent = header.length - header.trimStart().length
  const body = []
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== '' && l.length - l.trimStart().length <= indent) break
    body.push(l)
  }
  while (body.length > 0 && body[body.length - 1].trim() === '') body.pop()
  return body
}
/** The workflow without its comment lines, for patterns that must not match explanations. */
const uncommented = (source) => source.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n')
const keys = (lines, indent) => lines.filter((l) => new RegExp(`^ {${indent}}[^\\s#-]`).test(l)).map((l) => l.trim().replace(/:.*/, ''))
const job = (source, name) => block(source, `  ${name}:`).join('\n')
const jobNames = ['secrets', 'linux']
const requiredChecks = [...jobNames, 'data-gate']

/** Every `run: |` script of a workflow, dedented, with the step name that precedes it. */
function runScripts(source) {
  const lines = source.split('\n')
  const out = []
  lines.forEach((l, i) => {
    const m = /^(\s*)(?:- )?run: (.*)$/.exec(l)
    if (!m) return
    if (m[2] !== '|') return void out.push({ name: '', script: m[2] })
    const indent = m[1].length + (l.trimStart().startsWith('- ') ? 2 : 0) + 2
    const body = []
    for (const b of lines.slice(i + 1)) {
      if (b.trim() !== '' && b.length - b.trimStart().length < indent) break
      body.push(b.slice(indent))
    }
    let name = ''
    for (let j = i - 1; j >= 0 && lines[j].trim() !== ''; j--) {
      const n = /^\s*- name: (.*)$/.exec(lines[j])
      if (n) { name = n[1]; break }
    }
    out.push({ name, script: body.join('\n').trimEnd() })
  })
  return out
}

test('ci.yml runs on pull requests, develop pushes and by hand, and never on pull_request_target', () => {
  assert.deepEqual(keys(block(ci, 'on:'), 2), ['pull_request', 'push', 'workflow_dispatch'])
  assert.deepEqual(keys(block(ci, '  push:'), 4), ['branches'])
  assert.match(block(ci, '  push:').join('\n'), /branches: \[develop\]/)
  assert.doesNotMatch(uncommented(ci), /pull_request_target|workflow_run|schedule:/)
  assert.deepEqual(keys(block(ci, 'jobs:'), 2), jobNames)
})

// A skipped job counts as passed for a required check, so no job behind a required check may be skippable: not by a
// job-level `if`, not by `needs` (a job whose dependency failed or was cancelled is skipped), not by a path filter (that
// one leaves the check waiting instead).
test('no check job can be skipped, and no path filter leaves a required check waiting', () => {
  for (const [file, source, name] of [...jobNames.map((n) => ['ci.yml', ci, n]), ['data-gate.yml', gateWf, 'gate']]) {
    assert.doesNotMatch(job(source, name), /^ {4}(if|needs):/m, `${file} ${name} can be skipped`)
  }
  for (const [file, source] of Object.entries(workflows)) assert.doesNotMatch(uncommented(block(source, 'on:').join('\n')), /paths(-ignore)?:/, `${file} has a path filter`)
})

test('no job anywhere is named data-gate: the required check of that name is the commit status', () => {
  const dir = here('../.github/workflows')
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))
  assert.deepEqual(files.sort(), Object.keys(workflows).sort(), 'a new workflow file must be added to these tests')
  for (const file of files) {
    const source = uncommented(readFileSync(join(dir, file), 'utf8'))
    for (const id of keys(block(source, 'jobs:'), 2)) {
      assert.notEqual(id.toLowerCase(), 'data-gate', `${file}: a job id is data-gate`)
      const name = /^ {4}name: (.*)$/m.exec(job(source, id))?.[1] ?? id
      assert.notEqual(name.replace(/^["']|["']$/g, '').trim().toLowerCase(), 'data-gate', `${file}: job ${id} is named data-gate`)
      assert.doesNotMatch(name, /\$\{\{/, `${file}: job ${id} has a computed name, which could turn out to be data-gate`)
    }
  }
})

test('permissions are minimal and nothing writes except the issue lock', () => {
  assert.deepEqual(block(ci, 'permissions:'), ['  contents: read'])
  assert.doesNotMatch(uncommented(ci), /: write/, 'ci.yml writes nothing')
  assert.doesNotMatch(uncommented(ci), /secrets\./, 'a pull request job must not read a secret')
  assert.match(lock, /^permissions: \{\}$/m)
  assert.deepEqual(block(lock, '    permissions:'), ['      issues: write'])
  // The data gate reads statuses and pull requests and nothing else.
  assert.match(gateWf, /^permissions: \{\}$/m)
  assert.deepEqual(block(gateWf, '    permissions:').map((l) => l.trim()), ['contents: read', 'pull-requests: read', 'statuses: write'])
  assert.deepEqual(uncommented(gateWf).match(/: write/g), [': write'], 'statuses: write, nowhere else')
  assert.doesNotMatch(uncommented(gateWf), /secrets\./)
})

test('every action is pinned to a full commit SHA, and no checkout keeps the token', () => {
  for (const [file, source] of Object.entries(workflows)) {
    const uses = [...source.matchAll(/^\s*- uses: (\S+)(.*)$/gm)]
    assert.ok(uses.length > 0 || file === 'lock-owner-issues.yml')
    for (const [, ref, rest] of uses) assert.match(ref + rest, /^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${file}: ${ref} is not pinned to a SHA with its version`)
    const withUses = [...source.matchAll(/^\s*uses: (\S+)/gm)].map((m) => m[1])
    for (const ref of withUses) assert.match(ref, /@[0-9a-f]{40}$/, `${file}: ${ref}`)
  }
  const checkouts = Object.values(workflows).flatMap((source) => source.split('\n').flatMap((l, i, all) => (l.includes('actions/checkout@') ? [all.slice(i, i + 8).join('\n')] : [])))
  assert.equal(checkouts.length, 10)
  for (const c of checkouts) assert.match(c, /persist-credentials: false/)
})

test('no run script interpolates a ${{ }} expression: values come through env', () => {
  for (const [file, source] of Object.entries(workflows)) {
    for (const { name, script } of runScripts(source)) assert.doesNotMatch(script, /\$\{\{/, `${file} "${name}"`)
  }
})

test('the lock workflow locks only issues the repository owner opens, on the issues event', () => {
  assert.deepEqual(keys(block(lock, 'on:'), 2), ['issues'])
  assert.match(block(lock, '  issues:').join('\n'), /types: \[opened\]/)
  const gate = job(lock, 'lock')
  assert.match(gate, /github\.event\.issue\.user\.login == github\.repository_owner/)
  assert.doesNotMatch(lock, /actions\/checkout/, 'it must not check anything out')
  assert.match(lock, /gh api --method PUT "repos\/\$REPO\/issues\/\$NUMBER\/lock"/)
})

/** The steps of a job, each as its own text. */
const steps = (text) => text.split(/^ {6}- /m).slice(1)
/** The outputs ops/ci-scope.sh writes, asked of the script itself (a develop push runs every check). */
function scopeOutputs() {
  const r = spawnSync('bash', [here('ci-scope.sh'), 'push'], { cwd: here('..'), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.split('\n').filter(Boolean).map((l) => l.split('=')[0])
}

/** The checks no CI job runs (owner, 2026-12-26: no macOS job), by the name ops/paths.sh gives them. */
const macOnly = { 'test:rust': 'rust', 'test:e2e': 'e2e' }

test('no job runs on macOS, and ops/land.sh and ops/release-check.sh run what CI leaves to this Mac', () => {
  for (const [file, source] of Object.entries(workflows)) {
    assert.doesNotMatch(uncommented(source), /macos/i, `${file} asks for a macOS runner`)
    for (const [, runner] of uncommented(source).matchAll(/runs-on:(.*)$/gm)) assert.match(runner, /^ ubuntu-\d+\.\d+$/, file)
  }
  const land = read('land.sh')
  for (const [script, check] of Object.entries(macOnly)) {
    assert.doesNotMatch(uncommented(ci), new RegExp(`npm run ${script}`), `ci.yml runs ${script}: take it out of macOnly`)
    assert.match(land, new RegExp(`^ +${check}\\) npm run ${script} ;;$`, 'm'), `ops/land.sh does not run ${script}`)
    assert.match(land, new RegExp(`^ +local checks="[^"]*\\b${check}\\b[^"]*"$`, 'm'), `ops/land.sh never picks ${check}`)
  }
  // Every check whatever changed, before a tag is installed: `check` holds the Rust tests, e2e is a line of its own.
  assert.match(read('release-check.sh'), /^run npm run check\nrun npm run test:e2e$/m)
})

test('every other check is in CI, behind the output of ops/ci-scope.sh that selects it', () => {
  const pkg = JSON.parse(read('../package.json'))
  const inCheck = [...pkg.scripts.check.matchAll(/npm (?:run )?([\w:.-]+)/g)].map((m) => m[1])
  assert.deepEqual(inCheck, ['typecheck', 'test', 'test:rust', 'test:py', 'test:tools'], 'npm run check changed: change ci.yml with it')
  const linux = job(ci, 'linux')
  const all = steps(linux)
  // The checkout brings both parents of the merge commit, and the choice comes before anything that depends on it.
  assert.match(all[0], /actions\/checkout@[\s\S]*fetch-depth: 2$/m, 'linux: checkout')
  // Only a pull request asks. A develop push and a manual run leave every output empty, so every step runs, and no
  // broken copy of the script can narrow them.
  assert.match(all[1], /id: scope\n {8}if: github\.event_name == 'pull_request'\n {8}run: bash ops\/ci-scope\.sh "\$GITHUB_EVENT_NAME" >> "\$GITHUB_OUTPUT"\n/, 'linux: scope step')
  const knownOutputs = new Set(scopeOutputs())
  const gated = new Set()
  for (const step of all.slice(2)) {
    // Every step after scope is gated on `!= 'false'` (never `== 'true'`, so an unset output runs the step).
    const cond = /^ {8}if: (.*)$/m.exec(step)
    assert.ok(cond, `linux: a step without its condition: ${step.split('\n')[0]}`)
    const clauses = cond[1].split(/\s*\|\|\s*/)
    for (const clause of clauses) {
      const m = /^steps\.scope\.outputs\.(\w+) != 'false'$/.exec(clause)
      assert.ok(m, `linux: unexpected condition clause: ${clause}`)
      assert.ok(knownOutputs.has(m[1]), `linux: unknown scope output ${m[1]}`)
      gated.add(m[1])
    }
  }
  // Typecheck warms wasm before the parallel runner step; every other check is gated inside the parallel runner via env.
  const typecheckStep = all.find((s) => /^name: Typecheck$/m.test(s))
  assert.ok(typecheckStep && /if: steps\.scope\.outputs\.typecheck != 'false'/.test(typecheckStep) && /run: npm run typecheck/.test(typecheckStep))
  const parallelStep = all.find((s) => /^name: Run checks in parallel$/m.test(s))
  assert.ok(parallelStep && /if: steps\.scope\.outputs\.linux != 'false'/.test(parallelStep))
  const parallelChecks = [
    ['RUN_VITEST', 'vitest', /\bnpm test\b/],
    ['RUN_PYTEST', 'pytest', /\.venv\/bin\/python -m pytest -q/],
    ['RUN_TOOLS', 'tools', /\bnpm run test:tools\b/],
    ['RUN_DENY', 'deny', /\bcargo deny --locked check\b/],
    ['RUN_BUILD', 'build', /\bnpm run build:public\b/],
  ]
  for (const [envVar, output, cmdRe] of parallelChecks) {
    assert.match(parallelStep, new RegExp(`^ {10}${envVar}: \\$\\{\\{ steps\\.scope\\.outputs\\.${output} \\}\\}$`, 'm'), `linux parallel: ${envVar}`)
    assert.match(parallelStep, new RegExp(`\\$\\{?${envVar}(?::-)?\\}?"? != ['"]false['"]`), `linux parallel: ${envVar} guard`)
    assert.match(parallelStep, cmdRe, `linux parallel: ${output} command`)
    gated.add(output)
  }
  assert.deepEqual([...gated].sort(), [...knownOutputs].sort(), 'every output of ci-scope.sh gates a step, and no other name')
  assert.match(linux, /^ +test ! -e dist\/data$/m, 'the public build must be checked for dist/data')
  // The secret scan has no condition: it runs for every change.
  const secrets = job(ci, 'secrets')
  assert.doesNotMatch(secrets, /^ +if:|ci-scope/m)
  assert.match(secrets, /gitleaks" git --redact --verbose --no-banner \.$/m)
  assert.match(secrets, /fetch-depth: 0/, 'the scan reads the whole history')
  assert.match(secrets, /runs-on: ubuntu-\d+\.\d+/)
})

test('every develop commit gets its own full run: no newer push drops a queued one', () => {
  assert.deepEqual(block(ci, 'concurrency:'), [
    '  group: ci-${{ github.event.pull_request.number || github.sha }}',
    "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
  ])
})

test('check:data, which CI cannot run, also runs the tests that need the real data', () => {
  const { scripts } = JSON.parse(read('../package.json'))
  const chain = scripts['check:data'].split(' && ')
  for (const step of ['npm test', 'npm run test:py', 'PBL_REQUIRE_REAL_DATA=1 cargo test --release --locked -p pbl-engine --test realdata']) {
    assert.ok(chain.includes(step), `check:data does not run ${step}`)
  }
  // The forecast cross-check (CONTRACT section 10): calculator, native engine, wasm engine and the app's sharded search,
  // and the comparisons between them.
  const py = '.venv/bin/python scripts/verify_forecast.py'
  const out = (name) => `data/verification/forecast_output_${name}.json`
  assert.deepEqual(chain.filter((step) => /verify_forecast\.py|--forecast|wasmForecastCases/.test(step)), [
    py,
    'cargo run --release --locked -p pbl-engine --bin run_cases -- --forecast',
    `${py} --compare --engine-output ${out('rust')} --engine-label rust`,
    `PBL_FORECAST_WASM_OUTPUT=${out('wasm')} PBL_FORECAST_SHARDED_OUTPUT=${out('sharded')} vitest run src/engine-client/scenarios/wasmForecastCases.test.ts`,
    `${py} --compare --engine-output ${out('wasm')} --engine-label wasm`,
    `${py} --compare --reference-output ${out('rust')} --reference-label rust --engine-output ${out('wasm')} --engine-label wasm`,
    `${py} --compare --engine-output ${out('sharded')} --engine-label sharded`,
    `${py} --compare --reference-output ${out('rust')} --reference-label rust --engine-output ${out('sharded')} --engine-label sharded`,
  ])
  // It still stamps the tree it passed on, for ops/post-check-data-status.sh; `check` leaves no stamp.
  assert.match(chain[0], /gate-stamp\.sh begin check-data/)
  assert.match(chain.at(-1), /gate-stamp\.sh end check-data/)
  assert.doesNotMatch(scripts.check, /gate-stamp/)
})

test('a split of the Python tests that fails does not pass with no test run', () => {
  const guard = /mapfile -t py_lanes[\s\S]*?\n +PY\n +\)\n(?: +#[^\n]*\n)* +if \[ "\$\{#py_lanes\[@\]\}" -eq 0 \]; then\n +echo "::error::[^\n]*\n +exit 1\n +fi\n/
  for (const [name, source] of [['ci.yml', ci], ['land.yml', landWf]]) assert.match(source, guard, name)
})

test('ci.yml and land.yml pin the tool versions that ops/ names', () => {
  const versions = read('tool-versions.sh')
  const pins = {
    gitleaks: versions.match(/^gitleaks_version=(\S+)$/m)[1],
    shellcheck: read('ops.test.mjs').match(/const shellcheckVersion = '([^']+)'/)[1],
    'cargo-deny': versions.match(/^cargo_deny_version=(\S+)$/m)[1],
    'wasm-bindgen-cli': read('../tools/build-wasm.mjs').match(/WASM_BINDGEN_VERSION = '([^']+)'/)[1],
    'cargo-nextest': read('../docs/harness/ci.md').match(/cargo-nextest (\d+\.\d+\.\d+)/)[1], // no pin in ops/
  }
  const escapeDots = (v) => v.replace(/\./g, '\\.')
  const gitleaks = escapeDots(pins.gitleaks)
  const shellcheck = escapeDots(pins.shellcheck)
  // Each file with its job that runs the tool tests, and every job that installs prebuilt tools with what it installs.
  const files = [
    ['ci.yml', ci, 'linux', { linux: ['cargo-deny', 'wasm-bindgen-cli'] }],
    ['land.yml', landWf, 'tools', { web: ['wasm-bindgen-cli'], tools: ['cargo-deny', 'wasm-bindgen-cli'], rust: ['cargo-nextest'], e2e: ['wasm-bindgen-cli'] }],
  ]
  for (const [file, source, toolJob, installs] of files) {
    const secrets = job(source, 'secrets')
    assert.match(secrets, new RegExp(`releases/download/v${gitleaks}/gitleaks_${gitleaks}_linux_x64\\.tar\\.gz`), file)
    assert.match(secrets, /echo "[0-9a-f]{64} {2}\$tarball" \| sha256sum -c -/, file)
    assert.match(secrets, new RegExp(`key: pbl-tool-cache-gitleaks-${gitleaks}$`, 'm'), file)
    const tools = job(source, toolJob)
    assert.match(tools, new RegExp(`releases/download/v${shellcheck}/shellcheck-v${shellcheck}\\.linux\\.x86_64\\.tar\\.xz`), file)
    assert.match(tools, /echo "[0-9a-f]{64} {2}\$tarball" \| sha256sum -c -\n\s+mkdir -p "\$RUNNER_TEMP\/shellcheck"/, file)
    assert.match(tools, new RegExp(`grep -qx 'version: ${shellcheck}'`), file)
    assert.match(tools, /echo "\$RUNNER_TEMP\/shellcheck" >> "\$GITHUB_PATH"/, file)
    assert.match(tools, new RegExp(`key: pbl-tool-cache-shellcheck-${shellcheck}$`, 'm'), file)
    // The PATH entry exists before the tool tests, which require this shellcheck.
    const shellcheckAt = tools.indexOf('name: shellcheck ')
    const testsAt = tools.indexOf('npm run test:tools')
    assert.ok(shellcheckAt >= 0 && testsAt > shellcheckAt, file)
    // No other line of the file (a step name, a path) names another version of the two.
    for (const [text, tool, version] of source.matchAll(/(gitleaks|shellcheck)[ _-]v?(\d+\.\d+\.\d+)/g)) assert.equal(version, pins[tool], `${file}: ${text}`)
    // `fallback: none`: a pinned tool that is missing fails the step instead of building from source.
    for (const [name, names] of Object.entries(installs)) {
      const lines = [...job(source, name).matchAll(/^ +tool: (.*)\n +fallback: none$/gm)].map((m) => m[1])
      assert.deepEqual(lines, [names.map((tool) => `${tool}@${pins[tool]}`).join(',')], `${file}: ${name}`)
    }
    assert.equal(source.match(/uses: taiki-e\/install-action@/g).length, Object.keys(installs).length, file)
  }
  const hash = (source, name) => job(source, name).match(/echo "([0-9a-f]{64}) /)[1]
  assert.equal(hash(landWf, 'secrets'), hash(ci, 'secrets'), 'gitleaks hash')
  assert.equal(hash(landWf, 'tools'), hash(ci, 'linux'), 'shellcheck hash')
})

// The data-gate workflow: its shell runs here with the real ops/paths.sh and a stub `gh`; its jq filters run on sample JSON.

const gateScript = runScripts(job(gateWf, 'gate')).find((r) => r.name.startsWith('Judge the pull request')).script
const TREE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)

/** A temp dir with ops/paths.sh and a stub gh that answers the API calls the job makes and logs every call. */
function gateRun({ files, row = '', env = {}, stub = {} }) {
  const dir = tempDir('data-gate-')
  mkdirSync(join(dir, 'ops'))
  mkdirSync(join(dir, 'bin'))
  copyFileSync(pathsScript, join(dir, 'ops/paths.sh'))
  writeFileSync(join(dir, 'files.txt'), files.join('\n') + (files.length ? '\n' : ''))
  writeFileSync(join(dir, 'row.txt'), row)
  writeFileSync(join(dir, 'bin/gh'), `#!/bin/sh
echo "$*" >> "$STUB_LOG"
case "$*" in
  *"--method POST repos/o/r/statuses/"*) [ -z "$STUB_POST_FAIL" ] ;;
  *"/pulls/"*"/files"*) cat "$STUB_DIR/files.txt" ;;
  *"/pulls/"*) [ -z "$STUB_HEAD_FAIL" ] && echo "${HEAD}" ;;
  *"/git/commits/"*) [ -z "$STUB_TREE_FAIL" ] && echo "${TREE}" ;;
  *"/commits/"*"/statuses"*) cat "$STUB_DIR/row.txt" ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`)
  chmodSync(join(dir, 'bin/gh'), 0o755)
  const r = spawnSync('bash', ['-c', gateScript], {
    cwd: dir, encoding: 'utf8',
    env: {
      PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, STUB_DIR: dir, STUB_LOG: join(dir, 'gh.log'),
      GH_TOKEN: 'x', REPO: 'o/r', OWNER: 'owner', PR_EVENT: '7', PR_INPUT: '', HEAD_EVENT: HEAD, RUN_URL: 'https://example.test/run/1',
      STUB_POST_FAIL: stub.postFail ?? '', STUB_TREE_FAIL: stub.treeFail ?? '', STUB_HEAD_FAIL: stub.headFail ?? '', ...env,
    },
  })
  const log = (() => { try { return readFileSync(join(dir, 'gh.log'), 'utf8') } catch { return '' } })()
  // The statuses the job posted, in order: [state, description].
  const postLines = log.split('\n').filter((l) => l.includes('--method POST'))
  const posts = postLines.map((l) => {
    assert.match(l, /^api --method POST repos\/o\/r\/statuses\/[0-9a-f]{40} -f state=\w+ -f context=data-gate -f description=.* -f target_url=https:\/\/example\.test\/run\/1$/, 'a status has the data-gate context')
    return [/-f state=(\w+)/.exec(l)[1], /-f description=(.*) -f target_url=/.exec(l)[1]]
  })
  const shas = postLines.map((l) => /statuses\/([0-9a-f]{40})/.exec(l)[1])
  return { status: r.status, out: r.stdout + r.stderr, log, posts, shas }
}
const goodRow = `success\towner\tcheck:data passed on tree ${TREE}`

test('data-gate: a pull request with no data or engine path posts pending, then success, and reads no status', () => {
  const r = gateRun({ files: ['docs/harness/ci.md', 'src/App.tsx', '.github/workflows/ci.yml', 'ops/original-checkout.sh'] })
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(r.posts.map((p) => p[0]), ['pending', 'success'])
  assert.match(r.posts[1][1], /check:data is not required/)
  assert.doesNotMatch(r.log, /commits\/\w+\/statuses/, 'no check-data status is read when nothing needs it')
})

test('data-gate: each path class of ops/paths.sh data_path asks for the status, and the answer is the one list', () => {
  for (const f of ['data/normalized/x.parquet', 'scripts/update_data.py', 'crates/pbl-engine/src/lib.rs', 'src/engine-client/a.ts', 'package-lock.json', 'tools/x.mjs', 'public/data/a.json']) {
    const r = gateRun({ files: ['docs/note-a.md', f] })
    assert.equal(r.status, 1, `${f} must need the status`)
    assert.match(r.out, new RegExp(`data or engine path: ${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    assert.match(r.out, /no check-data status on b{40}/)
    assert.deepEqual(r.posts.map((p) => p[0]), ['pending', 'failure'])
  }
  // The job asks paths.sh, so a path moved in or out of data_path moves here with it.
  const sh = spawnSync('bash', ['-c', 'source "$0" && data_path crates/pbl-core/src/a.rs', pathsScript])
  assert.equal(sh.status, 0)
  assert.doesNotMatch(gateScript, /crates\/|data\/\*|package-lock/, 'the job must not carry a path list of its own')
})

test('data-gate: a file moved out of a data path counts through its old name', () => {
  // The files endpoint lists `filename` and `previous_filename`; the jq filter prints both, so both are checked.
  const r = gateRun({ files: ['docs/old-data-note.md', 'scripts/update_data.py'] })
  assert.equal(r.status, 1)
  const jq = /--paginate "[^"]*" --jq '([^']+)'/.exec(gateScript)[1]
  const sample = JSON.stringify([{ filename: 'docs/a.md', previous_filename: 'scripts/a.py' }, { filename: 'docs/b.md' }])
  const j = spawnSync('jq', ['-r', jq], { input: sample, encoding: 'utf8' })
  assert.equal(j.status, 0, j.stderr)
  assert.deepEqual(j.stdout.split('\n').filter(Boolean), ['docs/a.md', 'scripts/a.py', 'docs/b.md'])
})

test('data-gate: the status must be a success from the owner for the tree of the head commit', () => {
  const ok = gateRun({ files: ['scripts/a.py'], row: goodRow })
  assert.equal(ok.status, 0, ok.out)
  assert.deepEqual(ok.posts, [['pending', 'data-gate is judging this commit'], ['success', `check:data passed on tree ${TREE}`]])
  assert.match(ok.log, new RegExp(`repos/o/r/commits/${HEAD}/statuses`), 'the status is read on the head commit only')
  assert.match(ok.log, new RegExp(`repos/o/r/git/commits/${HEAD}`))
  const wrongTree = `success\towner\tcheck:data passed on tree ${'c'.repeat(40)}`
  for (const [why, row] of [
    ['another tree', wrongTree],
    ['a pending state', `pending\towner\tcheck:data passed on tree ${TREE}`],
    ['a failure', `failure\towner\tcheck:data passed on tree ${TREE}`],
    ['another account', `success\tsomeone-else\tcheck:data passed on tree ${TREE}`],
    ['another sentence', `success\towner\tpassed on tree ${TREE}`],
    ['a tree that only starts like the head tree', `success\towner\tcheck:data passed on tree ${TREE.slice(0, 12)}`],
  ]) {
    const r = gateRun({ files: ['scripts/a.py'], row })
    assert.equal(r.status, 1, `${why} must not pass`)
    assert.match(r.out, /not a success from owner for tree/)
    assert.deepEqual(r.posts.map((p) => p[0]), ['pending', 'failure'], why)
  }
})

test('data-gate: the pull request comes from the event or the dispatch input, only as a number, and the head commit from the API', () => {
  const viaInput = gateRun({ files: ['docs/a.md'], env: { PR_EVENT: '', PR_INPUT: '12', HEAD_EVENT: '' } })
  assert.equal(viaInput.status, 0, viaInput.out)
  assert.match(viaInput.log, /^api repos\/o\/r\/pulls\/12 --jq \.head\.sha$/m)
  for (const bad of ['', 'abc', '7; echo x', '7/files', '$(id)', '7 8']) {
    const r = gateRun({ files: ['docs/a.md'], env: { PR_EVENT: bad, PR_INPUT: '' } })
    assert.equal(r.status, 1, `${JSON.stringify(bad)} is not a pull request number`)
    assert.equal(r.log, '', 'no API call and no status for a value that is not a number')
  }
})

test('data-gate: whatever fails leaves an error status, and a failed status post fails the job', () => {
  const r = gateRun({ files: ['scripts/a.py'], row: goodRow, stub: { treeFail: '1' } })
  assert.notEqual(r.status, 0)
  assert.deepEqual(r.posts.map((p) => p[0]), ['pending', 'error'])
  // The pull request moved on since the event: the event's commit stays pending, the head commit gets the verdict.
  const moved = gateRun({ files: ['docs/a.md'], env: { HEAD_EVENT: 'c'.repeat(40) } })
  assert.equal(moved.status, 0, moved.out)
  assert.deepEqual(moved.posts.map((p) => p[0]), ['pending', 'pending', 'success'])
  assert.deepEqual(moved.shas, ['c'.repeat(40), HEAD, HEAD])
  // A dispatch has no event commit: a failed head read posts nothing, and nothing turns green.
  const noEventHead = gateRun({ files: ['docs/a.md'], env: { PR_EVENT: '', PR_INPUT: '12', HEAD_EVENT: '' }, stub: { headFail: '1' } })
  assert.notEqual(noEventHead.status, 0)
  assert.deepEqual(noEventHead.posts, [])
  // Even when the API read of the head commit fails, the commit of the event already has a status.
  const noHead = gateRun({ files: ['docs/a.md'], stub: { headFail: '1' } })
  assert.notEqual(noHead.status, 0)
  assert.deepEqual(noHead.posts.map((p) => p[0]), ['pending', 'error'])
  const noPost = gateRun({ files: ['docs/a.md'], stub: { postFail: '1' } })
  assert.notEqual(noPost.status, 0, 'a gate that cannot post its status must not look green')
})

test('data-gate: the status filters pick the newest check-data status and ignore other contexts', () => {
  const jq = /--jq '(\[\.\[\] \| select[^']+)'/.exec(gateScript)[1]
  const status = (context, state, login, description) => ({ context, state, creator: { login }, description })
  const sample = JSON.stringify([
    status('other', 'success', 'owner', 'x'),
    status('check-data', 'failure', 'owner', 'newest'),
    status('check-data', 'success', 'owner', 'older'),
  ])
  const run = (input) => spawnSync('jq', ['-r', jq], { input, encoding: 'utf8' })
  const r = run(sample)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'failure\towner\tnewest\n', 'the API lists newest first and the first check-data row wins')
  const none = run(JSON.stringify([status('other', 'success', 'owner', 'x')]))
  assert.equal(none.status, 0)
  assert.equal(none.stdout, '', 'no check-data status prints nothing')
  assert.equal(run('[]').stdout, '')
})

test('data-gate: three thousand files or more are treated as touching data', () => {
  const many = Array.from({ length: 3000 }, (_, i) => `docs/n${i}.md`)
  const r = gateRun({ files: many })
  assert.equal(r.status, 1)
  assert.match(r.out, /3000 files or more/)
})

test('data-gate is a status posted by its own pull_request_target workflow, the only one, and nothing of the pull request is checked out or run', () => {
  // A pull request runs its own copy of ci.yml, so it could edit the gate away there or add a job of the same name. On
  // pull_request_target GitHub runs the base branch's copy, and the required check is the commit status it posts: a
  // check run and a status of one name must both pass. That is safe only while no code of the pull request is fetched.
  assert.deepEqual(keys(block(gateWf, 'on:'), 2), ['pull_request_target', 'workflow_dispatch'])
  assert.match(block(gateWf, '  pull_request_target:').join('\n'), /types: \[opened, synchronize, reopened, ready_for_review, edited\]/)
  for (const [file, source] of Object.entries(workflows)) {
    assert.equal(/pull_request_target/.test(uncommented(source)), file === 'data-gate.yml', `${file}: pull_request_target belongs to data-gate.yml only`)
  }
  assert.deepEqual(keys(block(gateWf, 'jobs:'), 2), ['gate'])
  const gate = job(gateWf, 'gate')
  // The job's name must not be the status context, or a check run of that name would be the one the gate stands for.
  assert.match(gate, /^ {4}name: data-gate-run$/m)
  assert.match(gateScript, /-f context=data-gate /)
  assert.doesNotMatch(gateScript, /context=data-gate-run/)
  const refs = [...uncommented(gateWf).matchAll(/^\s*ref: (.*)$/gm)].map((m) => m[1])
  assert.deepEqual(refs, ['${{ github.sha }}'], 'the only ref fetched is the commit of the workflow itself, the base branch')
  // The head commit of the event is read as data into the environment, once, to name the commit that gets a status.
  const noHeadEnv = uncommented(gateWf).replace('          HEAD_EVENT: ${{ github.event.pull_request.head.sha }}\n', '')
  assert.notEqual(noHeadEnv, uncommented(gateWf), 'HEAD_EVENT comes from the event head sha, through env')
  assert.doesNotMatch(noHeadEnv, /github\.head_ref|pull_request\.head\.|refs\/pull|merge_commit_sha/, 'nothing else names the pull request head')
  assert.match(gate, /sparse-checkout: ops\/paths\.sh/)
  // The only command that reads a file of the repository is the source of paths.sh.
  assert.doesNotMatch(runScripts(gate).map((r) => r.script).join('\n'), /^\s*(npm|npx|node|python3?|bash|sh|make|\.\/\S+) /m)
  assert.equal([...gate.matchAll(/^\s*\. (\S+)$/gm)].map((m) => m[1]).join(), 'ops/paths.sh')
  // The PR number from the input is checked as a number before use.
  assert.match(gateScript, /\[\[ "\$pr" =~ \^\[0-9\]\+\$ \]\]/)
  assert.match(gate, /PR_INPUT: \$\{\{ inputs\.pr \}\}/)
})

// ops/post-check-data-status.sh

/** An original checkout (a repo whose origin is a GitHub URL) with the script copied in, one commit, and a stub gh. */
function statusRepo() {
  const root = tempDir('post-status-')
  const bin = join(root, 'bin')
  const repo = join(root, 'repo')
  mkdirSync(bin)
  mkdirSync(join(repo, 'ops'), { recursive: true })
  copyFileSync(statusScript, join(repo, 'ops/post-check-data-status.sh'))
  const env = {
    ...process.env, PATH: `${bin}:/usr/bin:/bin:/opt/homebrew/bin`, PBL_GH: join(bin, 'gh'), STUB_LOG: join(root, 'gh.log'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  }
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'develop')
  git('remote', 'add', 'origin', 'https://github.com/owner/repo.git')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git('add', '.')
  git('commit', '-q', '-m', 'one')
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
echo "$*" >> "$STUB_LOG"
case "$1 $2" in
  "workflow run") [ -z "\${STUB_RERUN_FAIL:-}" ] ;;
  "api --method") [ -z "\${STUB_POST_FAIL:-}" ] ;;
  "api repos/"*"/pulls"*) if [ -n "\${STUB_PRS_FAIL:-}" ]; then echo "HTTP 502" >&2; exit 1; fi; printf '%s' "\${STUB_PRS:-}" ;;
esac
`)
  chmodSync(join(bin, 'gh'), 0o755)
  const run = (args = [], extra = {}, cwd = repo) => {
    const r = spawnSync('bash', [join(repo, 'ops/post-check-data-status.sh'), ...args], { cwd, encoding: 'utf8', env: { ...env, ...extra } })
    let log = ''
    try { log = readFileSync(join(root, 'gh.log'), 'utf8') } catch { /* no call was made */ }
    return { status: r.status, out: r.stdout + r.stderr, log }
  }
  const stamp = (tree) => {
    const dir = join(repo, '.git/pbl-gates')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${tree}.check-data`), '2026-12-17T00:00:00Z\n')
  }
  return { repo, git, run, stamp }
}

test('post-check-data-status: refuses without a check-data stamp on exactly the commit\'s tree', () => {
  const { git, run, stamp } = statusRepo()
  const first = git('rev-parse', 'HEAD')
  const firstTree = git('rev-parse', 'HEAD^{tree}')
  const none = run()
  assert.equal(none.status, 1)
  assert.match(none.out, /no passing `npm run check:data` on tree/)
  assert.equal(none.log, '', 'nothing is posted')
  stamp(firstTree)
  // A later commit with another tree, even a docs-only one: the old stamp is not reused.
  writeFileSync(join(git('rev-parse', '--show-toplevel'), 'docs.md'), 'x\n')
  git('add', '.')
  git('commit', '-q', '-m', 'docs')
  const later = run()
  assert.equal(later.status, 1)
  assert.match(later.out, /a stamp for another tree is not reused/)
  assert.equal(later.log, '')
  // The stamped commit itself still posts.
  assert.equal(run([first]).status, 0)
})

test('post-check-data-status: posts a success whose description names the full tree, for the commit', () => {
  const { git, run, stamp } = statusRepo()
  const sha = git('rev-parse', 'HEAD')
  const tree = git('rev-parse', 'HEAD^{tree}')
  stamp(tree)
  const r = run()
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, new RegExp(`check-data success on ${sha.slice(0, 12)}`))
  const [post] = r.log.split('\n')
  assert.equal(post, `api --method POST repos/owner/repo/statuses/${sha} -f state=success -f context=check-data -f description=check:data passed on tree ${tree}`)
  assert.doesNotMatch(r.log, /run rerun/, 'no failed run, no re-run')
})

test('post-check-data-status: asks data-gate to judge each open pull request of the commit again, and only warns when that fails', () => {
  const fresh = (extra) => {
    const r = statusRepo()
    r.stamp(r.git('rev-parse', 'HEAD^{tree}'))
    return r.run([], extra)
  }
  const r = fresh({ STUB_PRS: '11\n22\n' })
  assert.equal(r.status, 0, r.out)
  assert.match(r.log, /api repos\/owner\/repo\/commits\/[0-9a-f]{40}\/pulls --jq/)
  assert.match(r.log, /workflow run data-gate\.yml --repo owner\/repo -f pr=11$/m)
  assert.match(r.log, /workflow run data-gate\.yml --repo owner\/repo -f pr=22$/m)
  const none = fresh({})
  assert.equal(none.status, 0)
  assert.match(none.out, /no open pull request for this commit yet/)
  assert.doesNotMatch(none.log, /workflow run/)
  const warn = fresh({ STUB_PRS: '33\n', STUB_RERUN_FAIL: '1' })
  assert.equal(warn.status, 0)
  assert.match(warn.out, /warning: could not start data-gate for pull request #33/)
  const lookupFail = fresh({ STUB_PRS_FAIL: '1' })
  assert.equal(lookupFail.status, 0)
  assert.match(lookupFail.out, /warning: could not look up open pull requests/)
  assert.doesNotMatch(lookupFail.out, /no open pull request for this commit yet/)
})

test('post-check-data-status: a failed post fails the script', () => {
  const { git, run, stamp } = statusRepo()
  stamp(git('rev-parse', 'HEAD^{tree}'))
  const r = run([], { STUB_POST_FAIL: '1' })
  assert.notEqual(r.status, 0)
  assert.doesNotMatch(r.out, /check-data success/)
})

test('post-check-data-status: refuses in a worktree and for a remote that is not GitHub', () => {
  const { repo, git, run, stamp } = statusRepo()
  stamp(git('rev-parse', 'HEAD^{tree}'))
  const wt = `${repo}-wt`
  git('worktree', 'add', '-q', '-b', 'w', wt)
  const inWorktree = run([], {}, wt)
  assert.equal(inWorktree.status, 1)
  assert.match(inWorktree.out, /original checkout/)
  git('remote', 'set-url', 'origin', 'https://example.com/owner/repo.git')
  const elsewhere = run()
  assert.equal(elsewhere.status, 1)
  assert.match(elsewhere.out, /not a GitHub repository/)
  assert.equal(elsewhere.log, '')
  assert.equal(run(['no-such-ref']).status, 1)
  assert.equal(run(['a', 'b']).status, 2)
})

test('post-check-data-status: is executable, so the call ci.md names works', () => {
  assert.notEqual(statSync(statusScript).mode & 0o111, 0)
})

test('post-check-data-status: shellcheck is clean', () => {
  const sc = spawnSync('shellcheck', [statusScript], { encoding: 'utf8' })
  assert.equal(sc.status, 0, sc.stdout + sc.stderr)
})

test('docs/harness/ci.md lists the checks, the status and the repository settings', () => {
  const doc = read('../docs/harness/ci.md')
  for (const name of requiredChecks) assert.ok(doc.includes(`\`${name}\``), `ci.md does not name the check ${name}`)
  for (const word of ['check-data', 'ops/post-check-data-status.sh', 'check:data', 'lock-owner-issues', 'Require actions to be pinned']) {
    assert.ok(doc.includes(word), `ci.md does not mention ${word}`)
  }
  // The settings the workflows rely on, one line each.
  for (const setting of [/Require approval for all outside collaborators/i, /Read repository contents and packages permissions/i, /Allow auto-merge/i, /Block force pushes/i, /Require status checks to pass/i]) {
    assert.match(doc, setting)
  }
})

test('the documented check of an outside pull request is true only when every required check passed', () => {
  const filter = /gh pr checks <N> --json name,bucket --jq '([^']+)'/.exec(read('../docs/harness/ci.md'))[1]
  const verdict = (checks) => {
    const r = spawnSync('jq', ['-r', filter], { input: JSON.stringify(checks), encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const passed = requiredChecks.map((name) => ({ name, bucket: 'pass' }))
  assert.equal(verdict([...passed].reverse()), 'true')
  // The job that posts the status can have an old failure from before check-data was posted (#101).
  assert.equal(verdict([...passed, { name: 'data-gate-run', bucket: 'fail' }]), 'true')
  for (const name of requiredChecks) {
    assert.equal(verdict(passed.filter((c) => c.name !== name)), 'false', `${name} is missing`)
    for (const bucket of ['fail', 'cancel', 'pending', 'skipping']) {
      assert.equal(verdict(passed.map((c) => (c.name === name ? { name, bucket } : c))), 'false', `${name} is ${bucket}`)
      assert.equal(verdict([...passed, { name, bucket }]), 'false', `a second ${name} is ${bucket}`)
    }
  }
  assert.equal(verdict([]), 'false')
})
