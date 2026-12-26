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
# Any failure before the push leaves develop where it was, here and on GitHub. The CI then runs every check but the
# Rust tests and e2e on develop; those two run only here and in ops/release-check.sh.
set -euo pipefail

usage() { echo "usage: ops/land.sh [--wait SECONDS]" >&2; exit 2; }
die() { echo "land: $*" >&2; exit 1; }

common="$(git rev-parse --path-format=absolute --git-common-dir)"
# The first worktree git lists is the original checkout.
original="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
lock="$common/pbl-land.lock"
me=""
# Nothing from the calling session may narrow a check (PBL_PERF=1 runs only the timing specs) or point it elsewhere.
for name in $(compgen -e | grep -E '^(PBL_|GITLEAKS_)' || true); do
  case "$name" in PBL_LAND_POLL|PBL_PUSH_BLOCKLIST|PBL_E2E_PORT) ;; *) unset "$name" ;; esac
done

# The holder's line is "<branch> pid <pid>". Only the run that made the lock removes it (friction log F18).
# shellcheck disable=SC2329 # called by the trap in take_lock
give_back() {
  [ "$(cat "$lock/owner" 2>/dev/null)" = "$me" ] || return 0
  rm -f "$lock/owner"
  rmdir "$lock"
}

take_lock() {
  local deadline holder pid said=""
  deadline=$(( $(date +%s) + $1 ))
  me="$2 pid $$"
  trap give_back EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  while ! mkdir "$lock" 2>/dev/null; do
    holder="$(cat "$lock/owner" 2>/dev/null || true)"
    pid="${holder##* }"
    # A killed landing leaves its lock. It is reported at once and never taken over.
    if [[ "$pid" =~ ^[0-9]+$ ]] && ! ps -p "$pid" >/dev/null 2>&1; then
      die "the landing that holds the lock ($holder) no longer runs; nothing done. Give the lock back with: rm -r '$lock'"
    fi
    if [ "$(date +%s)" -ge "$deadline" ]; then die "another landing holds $lock (${holder:-no owner file}); nothing done"; fi
    if [ -z "$said" ]; then echo "land: waiting for another landing (${holder:-no owner file})"; said=1; fi
    sleep "${PBL_LAND_POLL:-10}"
  done
  echo "$me" > "$lock/owner"
}

# git skips a missing hook in silence, and the leak check is one.
need_hooks() {
  local hooks f
  hooks="$(git rev-parse --git-path hooks)"
  for f in pre-push push-leak-check.sh; do
    [ -x "$hooks/$f" ] || die "$hooks/$f is not there, so a push would skip the leak check; turn the hooks on (docs/harness/process.md \"구현 세션의 병합\")"
  done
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
  need_hooks
  need_clean "commit or remove these first"
  take_lock "$wait" "$branch"

  git fetch -q origin develop
  if ! git merge -q --no-edit origin/develop; then
    git merge --abort 2>/dev/null || true
    die "origin/develop does not merge cleanly; merge it by hand, commit, and run this again"
  fi
  sha="$(git rev-parse HEAD)"
  tree="$(git rev-parse 'HEAD^{tree}')"
  if [ "$(git rev-list --count origin/develop..HEAD)" = 0 ]; then echo "land: nothing to land"; return 0; fi
  # Old and new names (--no-renames), so moving a file out of a path counts; -z, so that git quotes no name.
  files="$(git diff --no-renames --name-only -z origin/develop HEAD | tr '\0' '\n')"

  map="$(git show origin/develop:ops/paths.sh)"
  # shellcheck source=ops/paths.sh
  . /dev/stdin <<< "$map"
  while IFS= read -r f; do
    [ -n "$f" ] || continue # commits that change no file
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
