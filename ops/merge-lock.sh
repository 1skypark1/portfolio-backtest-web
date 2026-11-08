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
#   ops/merge-lock.sh docs <branch> [--wait SECONDS]      a docs-only branch in one step: acquire, merge, push, release
set -euo pipefail

usage() { sed -n '10,14p' "$0" | sed 's/^# //' >&2; exit 2; }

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

# Ticket commits say `Refs #N` along the way and `Closes #N` on the last one (process.md "트래커와 커밋"); GitHub closes
# the issue when that commit reaches main. A push that refers to a ticket and never closes it gets a warning, since a
# ticket left open holds back the tickets it blocks.
ticket_warning() {
  local msgs refs closes n
  msgs="$(git log --format=%B origin/main..main)"
  refs="$(grep -oE 'Refs #[0-9]+' <<< "$msgs" | grep -oE '[0-9]+' | sort -u || true)"
  closes="$(grep -oiE '(close[sd]?|fix(e[sd])?|resolve[sd]?) #[0-9]+' <<< "$msgs" | grep -oE '[0-9]+' | sort -u || true)"
  for n in $refs; do
    grep -qx "$n" <<< "$closes" || echo "merge-lock: warning: this push refers to #$n (Refs) but never closes it; if the ticket is done, its last commit needs \`Closes #$n\`" >&2
  done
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
    ticket_warning
    PBL_MERGE_LOCK_PUSH=1 git push origin main
    ;;
  docs)
    need_branch
    wait=600
    if [ "${3:-}" = "--wait" ]; then wait="${4:?--wait needs seconds}"; fi
    git rev-parse -q --verify "refs/heads/$branch" >/dev/null || { echo "merge-lock: no local branch $branch" >&2; exit 1; }
    git fetch -q origin main
    if ! docs_only_between "$(git merge-base origin/main "$branch")" "$branch"; then
      echo "merge-lock: $branch changes more than docs; use acquire, the gates and push (process.md)" >&2
      exit 1
    fi
    self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
    origin_checkout="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
    bash "$self" acquire "$branch" --wait "$wait"
    status=0
    (
      cd "$origin_checkout"
      git merge -q --ff-only origin/main
      if ! git merge -q --no-edit "$branch"; then
        git merge --abort
        echo "merge-lock: $branch does not merge cleanly into main; merge main into it first" >&2
        exit 1
      fi
      bash "$self" push "$branch"
    ) || status=$?
    bash "$self" release "$branch"
    if [ "$status" != 0 ]; then
      echo "merge-lock: not pushed. If main in $origin_checkout is now ahead of origin with $branch, the next push sees it as foreign; tell the orchestrator" >&2
    fi
    exit "$status"
    ;;
  *)
    usage
    ;;
esac
