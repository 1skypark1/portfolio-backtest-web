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
#
# The real data lives here as ignored files, and the daily update runs here on whatever is checked out. So:
#   - a commit that tracks a path the ignore rules cover is refused, and git is told never to overwrite an ignored file;
#   - while the files change, or are not develop's, this script holds the update's own lock (data/.update.lock,
#     pipeline/run.py) with its pid. It waits for a running update, and it neither takes nor removes a lock it did not
#     create. When develop cannot be checked out again, the lock is left at pid 1, which the update reads as running,
#     until `release` finds develop back.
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
# Relative to the original checkout, where every command below runs.
update_lock=data/.update.lock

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
  git switch -q --no-overwrite-ignore develop || return 1
  detached=""
}

# Waits for a running data update and then keeps the next one out. Created with O_EXCL (noclobber), as the pipeline does.
hold_update_lock() {
  local pid tries=0
  mkdir -p data
  until (set -o noclobber; echo "$$" > "$update_lock") 2>/dev/null; do
    pid="$(cat "$update_lock" 2>/dev/null || true)"
    if [[ "$pid" =~ ^[0-9]+$ ]] && [ "$pid" != 1 ] && kill -0 "$pid" 2>/dev/null; then
      tries=0
      echo "original-checkout: waiting for the data update (pid $pid)" >&2
    else
      # A lock being written reads as empty for a moment, so look a few times before giving up.
      tries=$((tries + 1))
      if [ "$tries" -ge 3 ]; then
        echo "original-checkout: $original/$update_lock belongs to no running update (it reads '$pid'); nothing done. A dead update's lock is taken over by the next update; remove it by hand only when you know none is running." >&2
        exit 1
      fi
    fi
    sleep "${PBL_UPDATE_POLL:-30}"
  done
}

# Only the lock this run created: the one that holds its pid.
free_update_lock() {
  if [ "$(cat "$update_lock" 2>/dev/null || true)" = "$$" ]; then rm -f "$update_lock"; fi
}

# The EXIT trap of a run that holds the lock (shellcheck does not see a trap set in another function).
# shellcheck disable=SC2329
finish() {
  local status=$?
  trap '' INT TERM HUP
  trap - EXIT
  if restore; then
    free_update_lock
    give_back
  else
    echo 1 > "$update_lock"
    echo "original-checkout: COULD NOT SWITCH BACK TO DEVELOP. $original is still on the commit under check." >&2
    echo "  The checkout lock is kept, and $update_lock is left at pid 1 so the daily update does not run this code." >&2
    echo "  Repair the checkout (git switch develop), then: ops/original-checkout.sh release '$me'" >&2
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

# A commit that tracks a path the ignore rules cover (data/, public/data/ ...) would replace the real file there, and the
# way back would delete it. --no-index asks the rules of this checkout even for a path the commit tracks.
refuse_ignored() {
  local found code=0
  git ls-tree -r "$1" > /dev/null # an unreadable tree stops here, not hidden in the pipeline below
  # NUL-separated, so that git quotes no name.
  found="$(git ls-tree -r -z --name-only "$1" | git check-ignore --no-index -z --stdin | tr '\0' '\n')" || code=$?
  [ "$code" != 1 ] || return 0
  if [ "$code" = 0 ]; then
    echo "original-checkout: $1 tracks paths that the ignore rules cover, which would overwrite real files here; nothing done:" >&2
    printf '%s\n' "$found" >&2
  else
    echo "original-checkout: could not check $1 against the ignore rules; nothing done" >&2
  fi
  exit 1
}

check_data() {
  local sha="$1" code=0
  take "check-data ${sha:0:12} pid $$" "$2"
  refuse_ignored "$sha"
  hold_update_lock
  detached=1
  git switch -q --no-overwrite-ignore --detach "$sha"
  npm run check:data || code=$?
  restore || exit 1
  free_update_lock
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
  refuse_ignored origin/develop
  hold_update_lock
  git merge -q --ff-only --no-overwrite-ignore origin/develop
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
      # The update block a failed switch back left: lifted only once develop is back.
      cd "$original"
      if [ "$(cat "$update_lock" 2>/dev/null || true)" = 1 ]; then
        if [ "$(git branch --show-current)" != develop ] || [ "$(clean_tree)" = dirty ]; then
          echo "original-checkout: $original is not a clean develop yet; repair it first" >&2
          exit 1
        fi
        rm -f "$update_lock"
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
