#!/usr/bin/env bash
# Merge lock for parallel sessions (friction log F18). The lock is a directory in the git common dir with an `owner`
# file naming the branch that took it. Only that branch may release it, and `push` refuses commits on main that did not
# come from that branch.
#
#   ops/merge-lock.sh acquire <branch> [--wait SECONDS]   take the lock (exit 1 if another branch holds it)
#   ops/merge-lock.sh push <branch>                       run in the original checkout on main: check, then push main
#   ops/merge-lock.sh release <branch>                    give the lock back (refused for any other branch)
#   ops/merge-lock.sh status                              print the holder, or "free"
set -euo pipefail

usage() { sed -n '6,9p' "$0" | sed 's/^# //' >&2; exit 2; }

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
    git push origin main
    ;;
  *)
    usage
    ;;
esac
