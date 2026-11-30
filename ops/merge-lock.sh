#!/usr/bin/env bash
# Merge lock for parallel sessions (friction log F18). The lock is a directory in the git common dir with an `owner`
# file naming the branch that took it. Only that branch may release it, and `push` refuses commits on main that did not
# come from that branch. `push` is the merge gate (#27, F19: CI runs by hand only), so it runs every CI step but
# the clean Linux install and the full-history secret scan:
#   every push           gitleaks over origin/main..main
#   a code push          a `check` stamp for HEAD's tree (ops/gate-stamp.sh), `npm run test:e2e`, cargo-deny and
#                        `npm run build:public` with no dist/data left behind
#   data or engine paths a `check-data` stamp as well
# A code push changes a path outside docs-only (ops/paths.sh).
# The pre-push hook (.githooks/pre-push) refuses a push to main that does not come from here.
#
#   ops/merge-lock.sh acquire <branch> [--wait SECONDS]   take the lock (exit 1 if another branch holds it)
#   ops/merge-lock.sh push <branch>                       run in the original checkout on main: check, then push main
#   ops/merge-lock.sh release <branch>                    give the lock back (refused for any other branch)
#   ops/merge-lock.sh status                              print the holder, or "free"
#   ops/merge-lock.sh docs <branch> [--wait SECONDS]      a docs-only branch in one step: acquire, merge, push, release
set -euo pipefail

usage() { sed -n '13,17p' "$0" | sed 's/^# //' >&2; exit 2; }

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

# The local gate stands in for CI (F19), so it runs the tool versions CI pins (.github/workflows/ci.yml; ops/ci-workflow
# .test.mjs keeps the two equal). shellcheck's version is checked by the `check` stamp itself (ops/ops.test.mjs). A newer
# release, say after `brew upgrade`, stops the push: Homebrew has no older versions, so move the pin (process.md "CI 확인과
# 업데이트 잠금" lists the files). The tests' stubs read these two lines.
gitleaks_version=8.30.1
cargo_deny_version=0.20.2

need_version() {
  local tool="$1" want="$2" have="$3"
  if [ "$have" != "$want" ]; then
    echo "merge-lock: $tool is ${have:-unknown}, not the $want CI pins; move the pin in ops/merge-lock.sh and .github/workflows/ci.yml together (process.md \"CI 확인과 업데이트 잠금\"); not pushing" >&2
    exit 1
  fi
}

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
  local files f code=0 touches_data=0 tree
  [ -n "$(git rev-list origin/main..main)" ] || return 0
  if [ "$(clean_tree)" = dirty ]; then
    echo "merge-lock: the checkout is not clean, so e2e would not test the commit; not pushing" >&2
    git status --short >&2
    exit 1
  fi
  files="$(git -c core.quotePath=false diff --no-renames --name-only origin/main main)"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    docs_only_path "$f" || code=1
    if data_path "$f"; then touches_data=1; fi
  done <<< "$files"

  command -v gitleaks >/dev/null || { echo "merge-lock: gitleaks is not installed (brew install gitleaks)" >&2; exit 1; }
  need_version gitleaks "$gitleaks_version" "$(gitleaks version 2>/dev/null || true)"
  gitleaks git --redact --no-banner --log-opts="origin/main..main" . || { echo "merge-lock: gitleaks found a secret; not pushing" >&2; exit 1; }
  [ "$code" = 1 ] || { echo "merge-lock: docs-only push, gitleaks only"; return 0; }
  # Before the long steps, so a version drift stops the push at once. `cargo deny` is what runs below, so ask it.
  command -v cargo-deny >/dev/null || { echo "merge-lock: cargo-deny is not installed (cargo install cargo-deny --version $cargo_deny_version --locked)" >&2; exit 1; }
  need_version cargo-deny "$cargo_deny_version" "$(cargo deny --version 2>/dev/null | sed -n 's/^cargo-deny //p' || true)"

  tree="$(git rev-parse 'main^{tree}')"
  need_stamp "$tree" check
  if [ "$touches_data" = 1 ]; then need_stamp "$tree" check-data; fi
  npm run test:e2e || { echo "merge-lock: e2e failed; not pushing" >&2; exit 1; }
  cargo deny --locked check || { echo "merge-lock: cargo-deny failed; not pushing" >&2; exit 1; }
  # The public build must not ship the data (CONTRACT.md: build:public removes dist/data). The check guards the npm
  # script itself, so an edit that drops the removal stops the push. It leaves dist/ without data; ops/install.sh is
  # always run after its own `npm run build` on a release tag (docs/m6/runbook.md), so nothing installs this build.
  npm run build:public || { echo "merge-lock: the public build failed; not pushing" >&2; exit 1; }
  if [ -e dist/data ]; then
    echo "merge-lock: dist/data is still there after \`npm run build:public\`; not pushing" >&2
    exit 1
  fi
}

# Ticket commits say `Refs #N` along the way and `Closes #N` on the last one (process.md "트래커와 커밋"); GitHub closes
# the issue when that commit reaches main. A push that refers to a ticket and never closes it gets a warning, since a
# ticket left open holds back the tickets it blocks.
ticket_warning() {
  local msgs refs closes n
  msgs="$(git log --format=%B origin/main..main)"
  refs="$(grep -oiE 'refs #[0-9]+' <<< "$msgs" | grep -oE '[0-9]+' | sort -u || true)"
  closes="$(grep -oiE '(close[sd]?|fix(e[sd])?|resolve[sd]?) #[0-9]+' <<< "$msgs" | grep -oE '[0-9]+' | sort -u || true)"
  for n in $refs; do
    grep -qx "$n" <<< "$closes" || echo "merge-lock: warning: this push refers to #$n (Refs) but never closes it; if the ticket is done, its last commit needs \`Closes #$n\`" >&2
  done
}

# `docs` needs a branch that already contains origin/main and changes only docs-only paths, so main moves by
# fast-forward and never gains a merge commit that is on neither side (the next `push` would call it foreign).
docs_branch_ready() {
  if ! git merge-base --is-ancestor origin/main "$branch"; then
    echo "merge-lock: $branch does not contain origin/main; merge origin/main into it in its worktree, then run docs again" >&2
    exit 1
  fi
  if ! docs_only_between origin/main "$branch"; then
    echo "merge-lock: $branch changes more than docs; use acquire, the gates and push (process.md)" >&2
    exit 1
  fi
}

# Fast-forwards main in the original checkout to $branch and pushes it, under the lock. Every step checks its own
# result: the caller runs this in an `if`, where bash turns `set -e` off. A failed push puts main back where it was
# (`reset --keep` only moves our own fast-forward and refuses to touch local changes), so the next holder finds main
# equal to origin.
docs_merge_push() {
  local origin_checkout="$1" self="$2" before
  if [ "$(git -C "$origin_checkout" branch --show-current)" != main ]; then
    echo "merge-lock: the original checkout $origin_checkout is not on main; not merging" >&2
    return 1
  fi
  if [ "$(cd "$origin_checkout" && clean_tree)" = dirty ]; then
    echo "merge-lock: the original checkout is not clean; not merging" >&2
    git -C "$origin_checkout" status --short >&2
    return 1
  fi
  git -C "$origin_checkout" fetch -q origin main || return 1
  docs_branch_ready_or_return || return 1
  if ! git -C "$origin_checkout" merge -q --ff-only origin/main; then
    echo "merge-lock: main in the original checkout has commits origin does not; tell the orchestrator" >&2
    return 1
  fi
  before="$(git -C "$origin_checkout" rev-parse HEAD)" || return 1
  git -C "$origin_checkout" merge -q --ff-only "$branch" || return 1
  if (cd "$origin_checkout" && bash "$self" push "$branch"); then return 0; fi
  if git -C "$origin_checkout" reset -q --keep "$before"; then
    echo "merge-lock: not pushed; main in the original checkout is back at ${before:0:12}" >&2
  else
    echo "merge-lock: not pushed, and main in the original checkout could not go back to ${before:0:12}; tell the orchestrator" >&2
  fi
  return 1
}

# The same check as docs_branch_ready after the lock is taken, since origin may have moved while we waited.
docs_branch_ready_or_return() {
  (docs_branch_ready)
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
    docs_branch_ready
    self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
    origin_checkout="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"
    bash "$self" acquire "$branch" --wait "$wait"
    if docs_merge_push "$origin_checkout" "$self"; then status=0; else status=1; fi
    bash "$self" release "$branch"
    exit "$status"
    ;;
  *)
    usage
    ;;
esac
