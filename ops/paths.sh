# shellcheck shell=bash
# Path classes shared by ops/ci-scope.sh (which CI checks a pull request runs), ops/gate-stamp.sh, ops/original-checkout.sh
# and the `data-gate` workflow (.github/workflows/data-gate.yml) (friction log F31, #85). Sourced, not run.

# Documents no check reads: docs/, *.md and .claude/, except docs/CONTRACT.md (pytest reads it), docs/harness/worker-brief.md
# (tools/worker-brief.mjs reads its template, and its test renders it), README.md (ops/push-guard.test.mjs checks its
# license line, #79), docs/harness/ci.md (ops/ci-workflow.test.mjs checks that it names the required checks),
# .claude/settings.json (tools/require-model-effort.test.mjs, tools/refuse-pattern-kill.test.mjs and
# tools/agy-hook.test.mjs) and .claude/hooks/ (the same tests run the hooks). A pull request that changes only these runs
# the secret scan and nothing else (ci_checks below). This case is the only list: ops/docs-only-guard.test.mjs fails when
# code a check runs names a docs-only file, so a new read is added here (friction log F31, #37).
docs_only_path() {
  case "$1" in
    docs/CONTRACT.md|docs/harness/worker-brief.md|README.md|docs/harness/ci.md|.claude/settings.json|.claude/hooks/*) return 1 ;;
    docs/*|*.md|.claude/*) return 0 ;;
    *) return 1 ;;
  esac
}

# Paths that need `npm run check:data` (AGENTS.md: data and engine changes, including what check:data itself runs and
# installs, so a dependency bump runs it too).
data_path() {
  case "$1" in
    pipeline/*|scripts/*|data/*|vectors/*|tests/*|tools/*|public/*|src/engine-client/*) return 0 ;;
    crates/pbl-engine/*|crates/pbl-core/*|crates/pbl-wasm/*) return 0 ;;
    # What the real-data tests of src/ cover: they run only in check:data (ops/data-path.test.mjs follows their imports).
    src/engine/*|src/test-support/engine.ts|src/test-support/fixtures.ts) return 0 ;;
    src/lib/dates.ts|src/lib/format.ts|src/lib/reliability.ts|src/lib/reliability.test.ts) return 0 ;;
    src/state/currency.ts|src/state/defaults.ts|src/state/period.ts|src/state/types.ts|src/state/weights.ts) return 0 ;;
    src/state/runComparison.ts|src/state/runComparison.test.ts) return 0 ;;
    requirements.txt|package.json|package-lock.json|Cargo.toml|Cargo.lock|rust-toolchain.toml) return 0 ;;
    *) return 1 ;;
  esac
}

# Prints "dirty" when a tracked file differs from HEAD or an untracked file sits outside the docs-only paths, else
# HEAD's tree. Ignored files (.gitignore) never count. A failing git status counts as dirty.
clean_tree() {
  local out entry
  out="$(git status --porcelain -z --untracked-files=all | tr '\0' '\n')" || { echo dirty; return 0; }
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    if [ "${entry:0:3}" = "?? " ] && docs_only_path "${entry:3}"; then continue; fi
    echo dirty
    return 0
  done <<< "$out"
  git rev-parse 'HEAD^{tree}'
}

# The CI checks a change of one path needs, space separated; nothing for a document no check reads. The names are the
# outputs of ops/ci-scope.sh. A path no rule knows needs every check, so a new kind of file is never skipped by accident;
# ops/docs-only-guard.test.mjs fails when code of one check names a file whose change would not run that check.
ci_checks() {
  local every='typecheck vitest build e2e rust pytest tools deny'
  # Documents a test reads.
  case "$1" in
    docs/CONTRACT.md) echo 'pytest tools'; return 0 ;;
    docs/harness/worker-brief.md|docs/harness/ci.md|README.md) echo tools; return 0 ;;
  esac
  if docs_only_path "$1"; then return 0; fi
  # CI settings, dependencies and tool versions.
  case "$1" in
    .github/*|ops/paths.sh|ops/ci-scope.sh|ops/tool-versions.sh|ops/ops.test.mjs|*/Cargo.toml|deny.toml|.gitleaks.toml|.gitleaksignore)
      echo "$every"; return 0 ;;
  esac
  if data_path "$1"; then echo "$every"; return 0; fi
  # What is left: code whose readers are known. The tool tests scan all code (ops/docs-only-guard.test.mjs).
  case "$1" in
    crates/pbl-gateway/api/*) echo 'typecheck vitest e2e rust tools' ;;
    crates/pbl/*|crates/pbl-account/*|crates/pbl-gateway/*|crates/pbl-ledger/*|crates/pbl-notify/*|crates/pbl-toss/*|crates/pbl-toss-fake/*) echo 'rust tools' ;;
    src/*) echo 'typecheck vitest build e2e tools' ;;
    e2e/*) echo 'typecheck e2e tools' ;;
    ops/*|.githooks/*|.claude/settings.json|.claude/hooks/*|.codex/*|.agents/*|.paradev/*|orca.yaml) echo tools ;;
    *) echo "$every" ;;
  esac
}
