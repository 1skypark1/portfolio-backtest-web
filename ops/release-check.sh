#!/usr/bin/env bash
# Release check: run on a new release tag before the owner installs it (docs/harness/process.md "릴리스 전 확인과 업데이트
# 잠금"). It does what the CI of a pull request and of develop does not (friction log F19, F57):
#   the secret scan over the whole history of this repository, every local and fetched ref, with the gitleaks config and
#   ignore file committed at <ref>
#   a fresh clone at <ref> on the owner's Mac: new venv, `npm ci`, `npm run check`, e2e, cargo-deny and the public build,
#   all of them whatever changed, so nothing that exists only in a working checkout can make it pass
# Like CI, no step passes --features or --all-features, so order features are never built (docs/CONTRACT.md).
# Global tools and download caches (cargo, npm, pip, Playwright browsers) are shared with the working checkouts, and the
# clone has no real data, so the real-data tests are skipped there. Nothing is installed, committed or pushed.
#
#   ops/release-check.sh <tag or commit>
#   PBL_PYTHON=<python3.12>   the interpreter of the clone's venv (default /opt/homebrew/bin/python3.12)
# Exit 0: passed, the clone is removed. Exit 1: a check failed; if the work directory was made, it is kept and its path
# printed. Exit 2: usage.
set -euo pipefail

ref="${1:-}"
if [ "$#" != 1 ] || [ -z "$ref" ]; then
  echo "usage: ops/release-check.sh <tag or commit>" >&2
  exit 2
fi

here="$(cd "$(dirname "$0")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel)"
common="$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)"
python="${PBL_PYTHON:-/opt/homebrew/bin/python3.12}"
# Nothing from the calling session may point the clone at another build, server, dataset or scan config, or make a test
# rewrite a file instead of checking it.
for name in $(compgen -e | grep -E '^(PBL_|GITLEAKS_)' || true); do unset "$name"; done
unset CARGO_TARGET_DIR
# Not the 4173 of the original checkout, which may be serving the app or running e2e at the same time.
export PBL_E2E_PORT=4273

# Before the ref is looked up: remote branches and tags this checkout has not seen yet count too.
git -C "$root" fetch -q --tags origin || { echo "release-check: git fetch --tags origin failed" >&2; exit 1; }
commit="$(git -C "$root" rev-parse -q --verify "$ref^{commit}")" || {
  echo "release-check: no commit $ref here or on origin" >&2
  exit 1
}

if ! command -v cargo >/dev/null 2>&1 && [ -f "$HOME/.cargo/env" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.cargo/env"
fi

# The pins CI downloads (ops/tool-versions.sh), read as text: this script runs before any file of <ref> is trusted.
pinned() { sed -n "s/^$1=//p" "$here/tool-versions.sh"; }
need_version() {
  local tool="$1" want="$2" have="$3"
  if [ -z "$want" ] || [ "$have" != "$want" ]; then
    echo "release-check: $tool is ${have:-missing}, not the pinned ${want:-(no pin found)} (ops/tool-versions.sh)" >&2
    exit 1
  fi
}
need_version gitleaks "$(pinned gitleaks_version)" "$(gitleaks version 2>/dev/null || true)"
need_version cargo-deny "$(pinned cargo_deny_version)" "$(cargo deny --version 2>/dev/null | sed -n 's/^cargo-deny //p' || true)"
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
    echo "release-check: FAILED at '$step' (status $status) for $ref (${commit:0:12}); the work directory is kept: $dir" >&2
    exit 1
  fi
}
trap finish EXIT
run() {
  step="$*"
  echo "release-check: $step"
  "$@"
}

run git clone -q --no-hardlinks "$common" "$dir/repo"
# Every ref of this repository (local and remote branches, tags, the stash), so the scan of the clone covers them all.
run git -C "$dir/repo" fetch -q "$common" '+refs/*:refs/release-check/*'
run git -C "$dir/repo" checkout -q --detach "$commit"
cd "$dir/repo"
# The clone is scanned, not the working checkout: its config and ignore file are the committed ones.
run gitleaks git --redact --verbose --no-banner --gitleaks-ignore-path . .
run "$python" -m venv .venv
run .venv/bin/pip install -q -r requirements.txt
run npm ci
run npm run check
run npm run test:e2e
run cargo deny --locked check
run npm run build:public
step="no dist/data after the public build"
[ ! -e dist/data ]
step="no tracked file changed by the checks"
changed="$(git status --porcelain --untracked-files=no)"
if [ -n "$changed" ]; then
  printf '%s\n' "$changed" >&2
  false
fi

echo "release-check: passed for $ref (${commit:0:12})"
