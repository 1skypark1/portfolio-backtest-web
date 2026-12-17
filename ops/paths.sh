# shellcheck shell=bash
# Path classes shared by ops/merge-lock.sh, ops/gate-stamp.sh and the `data-gate` workflow (.github/workflows/data-gate.yml) (friction log F31). Sourced, not run.

# Paths no gate reads: docs/, *.md and .claude/, except docs/CONTRACT.md (pytest reads it), docs/harness/worker-brief.md
# (tools/worker-brief.mjs reads its template, and its test renders it), README.md (ops/push-guard.test.mjs checks its
# license line, #79), docs/harness/ci.md (ops/ci-workflow.test.mjs checks that it names the required checks),
# .claude/settings.json
# (tools/require-model-effort.test.mjs, tools/refuse-pattern-kill.test.mjs and tools/agy-hook.test.mjs) and .claude/hooks/ (the same tests run
# the hooks). A push that changes only these runs gitleaks and no other gate (merge-lock.sh). This case is the only
# list: ops/docs-only-guard.test.mjs fails when code a gate runs names a docs-only file, so a new read is added here
# (friction log F31, #37).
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

# Succeeds when every path that differs between two trees is docs-only. A failing diff counts as a difference.
docs_only_between() {
  local out f
  out="$(git -c core.quotePath=false diff --no-renames --name-only "$1" "$2")" || return 1
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    docs_only_path "$f" || return 1
  done <<< "$out"
  return 0
}
