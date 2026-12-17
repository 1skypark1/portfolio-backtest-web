#!/usr/bin/env bash
# Everything that moves the original checkout, one session at a time (friction log F18; #85). `npm run check:data` needs
# the real data, which only the original checkout has, and parallel sessions share it.
#
#   ops/original-checkout.sh check-data <commit> [--wait SECONDS]   run check:data on <commit> and post its status
#   ops/original-checkout.sh pull [--wait SECONDS]                  fast-forward develop to origin after a merge
#   ops/original-checkout.sh status                                 print who holds the checkout, or "free"
#   ops/original-checkout.sh release <holder>                       give back a lock that a killed run left
#
# It works on the original checkout wherever it is called from. check-data and pull take the lock, need develop checked
# out and clean, and give both back however they end: a failed check, a failed post, Ctrl-C and SIGTERM included. Only a
# SIGKILL or a failed switch back to develop leaves the lock; `status` names the holder. --wait is how long to wait for
# the lock (default 0). PBL_UPDATE_POLL sets the seconds between looks at a held lock or a running data update.
set -euo pipefail

usage() { sed -n 's/^#   ops/ops/p' "${BASH_SOURCE[0]}" >&2; exit 2; }

here="$(cd "$(dirname "$0")" && pwd)"
common="$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)"
# The first worktree git lists is the original checkout.
original="$(git -C "$here" worktree list --porcelain | sed -n '1s/^worktree //p')"
# The directory the merge lock used (before #85), so a session still on the old instructions and this one exclude each
# other.
lock="$common/m6-merge.lock"
me=""
detached=""

# shellcheck source=ops/paths.sh
. "$here/paths.sh"

holder() {
  if [ ! -d "$lock" ]; then echo free
  elif [ -f "$lock/owner" ]; then cat "$lock/owner"
  else echo "unknown (no owner file)"
  fi
}

give_back() { rm -f "$lock/owner"; rmdir "$lock"; }

restore() {
  [ -n "$detached" ] || return 0
  git switch -q develop || return 1
  detached=""
}

# The EXIT trap of a run that holds the lock (shellcheck does not see a trap set in another function).
# shellcheck disable=SC2329
finish() {
  local status=$?
  trap '' INT TERM HUP
  trap - EXIT
  if restore; then
    give_back
  else
    echo "original-checkout: could not switch $original back to develop, so the lock is kept. Fix the checkout, then: ops/original-checkout.sh release '$me'" >&2
    status=1
  fi
  exit "$status"
}

# Takes the lock as $1, waiting up to $2 seconds, and needs develop checked out and clean.
take() {
  local deadline
  deadline=$(( $(date +%s) + $2 ))
  while ! mkdir "$lock" 2>/dev/null; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "original-checkout: held by $(holder); not taken" >&2
      exit 1
    fi
    sleep "${PBL_UPDATE_POLL:-10}"
  done
  me="$1"
  trap finish EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  printf '%s\n' "$me" > "$lock/owner"
  if [ "$(git branch --show-current)" != develop ]; then
    echo "original-checkout: $original is not on develop (a session is using it, or a run was killed); nothing done" >&2
    exit 1
  fi
  if [ "$(clean_tree)" = dirty ]; then
    echo "original-checkout: $original is not clean; nothing done" >&2
    git status --short >&2
    exit 1
  fi
}

# The daily data update runs in this checkout (docs/data-auto-update.md): do not measure data that is being rewritten.
wait_for_update() {
  local pid
  while [ -f data/.update.lock ] && pid="$(cat data/.update.lock)" && kill -0 "$pid" 2>/dev/null; do
    echo "original-checkout: waiting for the data update (pid $pid)" >&2
    sleep "${PBL_UPDATE_POLL:-30}"
  done
}

check_data() {
  local sha="$1" code=0
  take "check-data ${sha:0:12} pid $$" "$2"
  wait_for_update
  detached=1
  git switch -q --detach "$sha"
  npm run check:data || code=$?
  restore || exit 1
  [ "$code" = 0 ] || exit "$code"
  # Posted with the script of develop, not of the commit just checked, and while no other session can move the checkout.
  if ! bash ops/post-check-data-status.sh "$sha"; then
    echo "original-checkout: check:data passed but the status was not posted; once that is fixed, run: ops/post-check-data-status.sh $sha" >&2
    exit 1
  fi
}

pull() {
  take "pull pid $$" "$1"
  git fetch -q origin develop
  git merge -q --ff-only origin/develop
}

main() {
  local cmd="${1:-}" wait=0 sha
  [ "$#" -gt 0 ] || usage
  shift
  case "$cmd" in
    status)
      [ "$#" = 0 ] || usage
      holder
      ;;
    release)
      [ "$#" = 1 ] || usage
      if [ "$(holder)" != "$1" ]; then
        echo "original-checkout: held by $(holder), not $1" >&2
        exit 1
      fi
      give_back
      echo "original-checkout: released by $1"
      ;;
    check-data|pull)
      local ref=""
      if [ "$cmd" = check-data ]; then
        [ "$#" -ge 1 ] || usage
        ref="$1"
        shift
      fi
      if [ "$#" != 0 ]; then
        if [ "$#" != 2 ] || [ "$1" != --wait ] || ! [[ "$2" =~ ^[0-9]+$ ]]; then usage; fi
        wait="$2"
      fi
      if [ "$cmd" = check-data ]; then
        # Read where the caller stands, so `HEAD` is the caller's HEAD.
        sha="$(git rev-parse -q --verify "$ref^{commit}")" || { echo "original-checkout: no commit $ref here; git fetch it first" >&2; exit 1; }
        cd "$original"
        check_data "$sha" "$wait"
      else
        cd "$original"
        pull "$wait"
      fi
      ;;
    *)
      usage
      ;;
  esac
}

# One compound command, read whole before it runs: the commit that is checked out may change this file.
{ main "$@"; exit; }
