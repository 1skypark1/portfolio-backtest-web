#!/usr/bin/env bash
# Merge lock for parallel sessions (friction log F18). The lock is a directory in the git common dir with an `owner`
# file naming the branch that took it. Only that branch may release it, and `push` refuses commits on main that did not
# come from that branch. `push` also runs what CI runs beyond `npm run check` (F31), so main stays green:
#   every push           gitleaks over origin/main..main
#   a push that runs CI  a `check` stamp for HEAD's tree (ops/gate-stamp.sh), `npm run test:e2e`, cargo-deny
#   data or engine paths a `check-data` stamp as well
# The pre-push hook (.githooks/pre-push) refuses a push to main that does not come from here.
#
#   ops/merge-lock.sh acquire <branch> [--wait SECONDS]   take the lock (exit 1 if another branch holds it)
#   ops/merge-lock.sh push <branch>                       run in the original checkout on main: check, then push main
#   ops/merge-lock.sh release <branch>                    give the lock back (refused for any other branch)
#   ops/merge-lock.sh status                              print the holder, or "free"
set -euo pipefail

usage() { sed -n '10,13p' "$0" | sed 's/^# //' >&2; exit 2; }

cmd="${1:-}"
branch="${2:-}"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
lock="$common/m6-merge.lock"

holder() {
  if [ ! -d "$lock" ]; then echo free
  elif [ -f "$lock/owner" ]; then cat "$lock/owner"
  else echo "unknown (no owner file)"
  fi
}

need_branch() { [ -n "$branch" ] || usage; }

need_owner() {
  local h
  h="$(holder)"
  if [ "$h" != "$branch" ]; then
    echo "merge-lock: held by $h, not $branch" >&2
    exit 1
  fi
}

# shellcheck source=ops/paths.sh
. "$(dirname "$0")/paths.sh"

# A stamp counts for the pushed tree when only docs-only paths changed since the stamped tree (the history line that
# follows the gate in the merge order, process.md).
need_stamp() {
  local tree="$1" gate="$2" f stamped
  for f in "$common/pbl-gates/"*".$gate"; do
    [ -f "$f" ] || continue
    stamped="$(basename "$f" ".$gate")"
    if git cat-file -e "$stamped" 2>/dev/null && docs_only_between "$stamped" "$tree"; then return 0; fi
  done
  echo "merge-lock: no passing \`npm run ${gate/check-data/check:data}\` in the original checkout on this tree (${tree:0:12}) or one that differs only in docs; not pushing" >&2
  exit 1
}

preflight() {
  local files f runs_ci=0 touches_data=0 tree
  [ -n "$(git rev-list origin/main..main)" ] || return 0
  if [ "$(clean_tree)" = dirty ]; then
    echo "merge-lock: the checkout is not clean, so e2e would not test the commit; not pushing" >&2
    git status --short >&2
    exit 1
  fi
  files="$(git -c core.quotePath=false diff --no-renames --name-only origin/main main)"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    docs_only_path "$f" || runs_ci=1
    if data_path "$f"; then touches_data=1; fi
  done <<< "$files"

  command -v gitleaks >/dev/null || { echo "merge-lock: gitleaks is not installed (brew install gitleaks)" >&2; exit 1; }
  gitleaks git --redact --no-banner --log-opts="origin/main..main" . || { echo "merge-lock: gitleaks found a secret; not pushing" >&2; exit 1; }
  [ "$runs_ci" = 1 ] || { echo "merge-lock: docs-only push, CI will not run"; return 0; }

  tree="$(git rev-parse 'main^{tree}')"
  need_stamp "$tree" check
  if [ "$touches_data" = 1 ]; then need_stamp "$tree" check-data; fi
  npm run test:e2e || { echo "merge-lock: e2e failed; not pushing" >&2; exit 1; }
  command -v cargo-deny >/dev/null || { echo "merge-lock: cargo-deny is not installed (cargo install cargo-deny --version 0.20.2 --locked)" >&2; exit 1; }
  cargo deny --locked check || { echo "merge-lock: cargo-deny failed; not pushing" >&2; exit 1; }
}

case "$cmd" in
  status)
    holder
    ;;
  acquire)
    need_branch
    wait=0
    if [ "${3:-}" = "--wait" ]; then wait="${4:?--wait needs seconds}"; fi
    deadline=$(( $(date +%s) + wait ))
    while ! mkdir "$lock" 2>/dev/null; do
      if [ "$(holder)" = "$branch" ]; then echo "merge-lock: already held by $branch"; exit 0; fi
      if [ "$(date +%s)" -ge "$deadline" ]; then
        echo "merge-lock: held by $(holder); not taken" >&2
        exit 1
      fi
      sleep 10
    done
    printf '%s\n' "$branch" > "$lock/owner"
    echo "merge-lock: taken by $branch"
    ;;
  release)
    need_branch
    need_owner
    rm -f "$lock/owner"
    rmdir "$lock"
    echo "merge-lock: released by $branch"
    ;;
  push)
    need_branch
    need_owner
    if [ "$(git branch --show-current)" != main ]; then
      echo "merge-lock: run push in the original checkout with main checked out" >&2
      exit 1
    fi
    git fetch -q origin main
    foreign="$(git rev-list main ^origin/main ^"$branch")"
    if [ -n "$foreign" ]; then
      echo "merge-lock: main has commits that are not on $branch; not pushing:" >&2
      # shellcheck disable=SC2086 # one sha per word
      git log --oneline --no-walk $foreign >&2
      exit 1
    fi
    preflight
    PBL_MERGE_LOCK_PUSH=1 git push origin main
    ;;
  *)
    usage
    ;;
esac
