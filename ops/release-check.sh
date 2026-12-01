#!/usr/bin/env bash
# Release check: run on a new release tag before the owner installs it (docs/harness/process.md "릴리스 전 확인과 업데이트
# 잠금"). It does what the push gate in the original checkout cannot show (there is no CI; friction log F19, F57):
#   the secret scan over the whole history of this repository, every local and fetched ref
#   a fresh clone at <ref>: new venv, `npm ci`, `npm run check`, e2e, cargo-deny and the public build, so nothing that
#   exists only in a working checkout (untracked or ignored files, old build outputs) can make it pass
# Global tools and download caches (cargo, npm, pip, Playwright browsers) are shared with the working checkouts, and the
# clone has no real data, so the real-data tests are skipped there. Nothing is installed, committed or pushed.
#
#   ops/release-check.sh <tag or commit>
#   PBL_PYTHON=<python3.12>   the interpreter of the clone's venv (default /opt/homebrew/bin/python3.12)
# Exit 0: passed, the clone is removed. Exit 1: a step failed, the clone is kept and its path printed. Exit 2: usage.
set -euo pipefail

ref="${1:-}"
if [ "$#" != 1 ] || [ -z "$ref" ]; then
  echo "usage: ops/release-check.sh <tag or commit>" >&2
  exit 2
fi

here="$(cd "$(dirname "$0")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel)"
common="$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)"
commit="$(git -C "$root" rev-parse -q --verify "$ref^{commit}")" || {
  echo "release-check: no commit $ref here (git fetch origin --tags)" >&2
  exit 1
}

if ! command -v cargo >/dev/null 2>&1 && [ -f "$HOME/.cargo/env" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.cargo/env"
fi

# The same pins as the push gate, read from it so there is one place to move them.
pinned() { sed -n "s/^$1=//p" "$here/merge-lock.sh"; }
need_version() {
  local tool="$1" want="$2" have="$3"
  if [ -z "$want" ] || [ "$have" != "$want" ]; then
    echo "release-check: $tool is ${have:-missing}, not the pinned ${want:-(no pin found)} (ops/merge-lock.sh)" >&2
    exit 1
  fi
}
need_version gitleaks "$(pinned gitleaks_version)" "$(gitleaks version 2>/dev/null || true)"
need_version cargo-deny "$(pinned cargo_deny_version)" "$(cargo deny --version 2>/dev/null | sed -n 's/^cargo-deny //p' || true)"
python="${PBL_PYTHON:-/opt/homebrew/bin/python3.12}"
command -v "$python" >/dev/null || { echo "release-check: no $python (set PBL_PYTHON)" >&2; exit 1; }

# A short path: the gateway tests put a Unix socket under the checkout (friction log F48).
dir="$(mktemp -d /tmp/pbl-rel.XXXXXX)"
dir="$(cd "$dir" && pwd -P)"
step="start"
finish() {
  local status=$?
  if [ "$status" = 0 ]; then
    rm -rf "$dir"
  else
    echo "release-check: FAILED at '$step' for $ref (${commit:0:12}); the clone is kept in $dir" >&2
  fi
}
trap finish EXIT
run() {
  step="$*"
  echo "release-check: $step"
  "$@"
}

# Remote branches and tags this checkout has not seen yet are part of the history too.
run git -C "$root" fetch -q --tags origin
run gitleaks git --redact --no-banner "$root"

run git clone -q --no-hardlinks "$common" "$dir/repo"
run git -C "$dir/repo" checkout -q --detach "$commit"
cd "$dir/repo"
# Nothing from the calling session may point the clone at another build, server or dataset.
unset CARGO_TARGET_DIR PBL_E2E_REUSE PBL_E2E_PORT PBL_REAL_DATA_DIR PBL_WASM_RESULTS_OUTPUT PBL_PERF
run "$python" -m venv .venv
run .venv/bin/pip install -q -r requirements.txt
run npm ci
run npm run check
run npm run test:e2e
run cargo deny --locked check
run npm run build:public
step="no dist/data after the public build"
[ ! -e dist/data ]

echo "release-check: passed for $ref (${commit:0:12})"
