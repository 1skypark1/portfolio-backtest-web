#!/usr/bin/env bash
# Lands the current branch on develop: the one way work gets there (docs/harness/process.md "구현 세션의 병합"). Run it in
# the branch's own worktree with everything committed.
#
#   ops/land.sh [--wait SECONDS]    wait up to SECONDS (default 3600) for another landing to finish
#
# One landing at a time, under a lock in the git common dir:
#   1. merges the latest origin/develop into the branch
#   2. runs the checks the changed paths need (`ci_checks` of develop's ops/paths.sh, so a branch cannot narrow its own)
#   3. for a data or engine path, runs check:data on the commit in the original checkout, unless its tree already passed.
#      The branch is pushed first, since the check-data status goes to a commit GitHub has
#   4. stamps the commit and pushes it to develop. .githooks/pre-push takes a develop push only with that stamp, and
#      scans it for leaks
#   5. fast-forwards the original checkout
# Any failure before the push leaves develop where it was, here and on GitHub. The CI then runs every check on develop.
set -euo pipefail

usage() { echo "usage: ops/land.sh [--wait SECONDS]" >&2; exit 2; }
die() { echo "land: $*" >&2; exit 1; }

common="$(git rev-parse --path-format=absolute --git-common-dir)"
# The first worktree git lists is the original checkout.
original="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
lock="$common/pbl-land.lock"

take_lock() {
  local deadline
  deadline=$(( $(date +%s) + $1 ))
  while ! mkdir "$lock" 2>/dev/null; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      die "another landing holds $lock ($(cat "$lock/owner" 2>/dev/null || echo 'no owner file')); nothing done. Remove it by hand only when its pid no longer runs"
    fi
    sleep "${PBL_LAND_POLL:-10}"
  done
  # Only the run that made the lock removes it (friction log F18).
  trap 'rm -f "$lock/owner"; rmdir "$lock"' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  echo "$2 pid $$" > "$lock/owner"
}

need_clean() { [ -z "$(git status --porcelain)" ] || { git status --short >&2; die "$1"; }; }

run_check() {
  echo "land: $1"
  case "$1" in
    typecheck) npm run typecheck ;;
    vitest) npm test ;;
    pytest) npm run test:py ;;
    tools) npm run test:tools ;;
    rust) npm run test:rust ;;
    deny) cargo deny --locked check ;;
    e2e) npm run test:e2e ;;
    build) npm run build:public && [ ! -e dist/data ] ;;
    *) echo "land: unknown check $1" >&2; return 1 ;;
  esac
}

main() {
  local wait=3600 branch sha tree files map f need="" data="" name
  local checks="tools typecheck vitest pytest rust deny build e2e"
  if [ "$#" != 0 ]; then
    if [ "$#" != 2 ] || [ "$1" != --wait ] || ! [[ "$2" =~ ^[0-9]+$ ]]; then usage; fi
    wait="$2"
  fi
  cd "$(git rev-parse --show-toplevel)"
  branch="$(git branch --show-current)"
  case "$branch" in ''|develop|main) die "run this on a work branch, not on '${branch:-a detached HEAD}'" ;; esac
  need_clean "commit or remove these first"
  take_lock "$wait" "$branch"

  git fetch -q origin develop
  if ! git merge -q --no-edit origin/develop; then
    git merge --abort 2>/dev/null || true
    die "origin/develop does not merge cleanly; merge it by hand, commit, and run this again"
  fi
  sha="$(git rev-parse HEAD)"
  tree="$(git rev-parse 'HEAD^{tree}')"
  # Old and new names (--no-renames), so moving a file out of a path counts.
  files="$(git -c core.quotePath=false diff --no-renames --name-only origin/develop HEAD)"
  if [ -z "$files" ]; then echo "land: nothing to land"; return 0; fi

  map="$(git show origin/develop:ops/paths.sh)"
  # shellcheck source=ops/paths.sh
  . /dev/stdin <<< "$map"
  while IFS= read -r f; do
    need="$need $(ci_checks "$f")"
    if data_path "$f"; then data=1; fi
  done <<< "$files"
  for name in $need; do
    case " $checks " in *" $name "*) ;; *) die "ops/paths.sh asks for an unknown check: $name" ;; esac
  done
  if ! command -v cargo >/dev/null 2>&1 && [ -f "$HOME/.cargo/env" ]; then
    # shellcheck source=/dev/null
    . "$HOME/.cargo/env"
  fi
  for name in $checks; do
    case " $need " in *" $name "*) run_check "$name" || die "$name failed; develop is unchanged" ;; esac
  done
  if [ -n "$data" ] && [ ! -f "$common/pbl-gates/$tree.check-data" ]; then
    git push -q origin "$sha:refs/heads/$branch" || die "could not push $branch, which check:data needs"
    bash "$original/ops/original-checkout.sh" check-data "$sha" --wait 1800 || die "check:data failed; develop is unchanged"
  fi

  need_clean "the checks changed or left these files; develop is unchanged"
  [ "$(git rev-parse HEAD)" = "$sha" ] || die "the branch moved while the checks ran; run this again"
  git fetch -q origin develop
  git merge-base --is-ancestor origin/develop "$sha" || die "develop moved while the checks ran; run this again"
  mkdir -p "$common/pbl-gates"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$common/pbl-gates/$sha.land"
  git push -q origin "$sha:refs/heads/develop" || die "the push was refused; develop is unchanged"
  echo "land: $branch is on develop at ${sha:0:12}"
  bash "$original/ops/original-checkout.sh" pull --wait 1800 ||
    echo "land: landed, but the original checkout was not updated; run ops/original-checkout.sh pull --wait 1800" >&2
}

# One compound command, read whole before it runs: merging develop may change this file.
{ main "$@"; exit; }
