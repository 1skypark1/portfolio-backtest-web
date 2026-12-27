#!/usr/bin/env bash
# The steps of .github/workflows/land.yml, which lands a `land/<name>` branch on develop from GitHub (docs/harness/ci.md
# "GitHub에서 병합"). ops/land.sh stays the way for data and engine changes: only the owner's Mac has the real data.
#
#   ops/land-ci.sh plan                      merge develop into HEAD, choose the checks; prints `name=value` lines for
#                                            $GITHUB_OUTPUT: base, head, tree, and <check>=true|false for each check
#   ops/land-ci.sh candidate BASE HEAD TREE  rebuild the planned merge in this checkout; any other tree is an error
#   ops/land-ci.sh messages BASE HEAD GITLEAKS  refuse a new commit message with a secret or a session link
#   ops/land-ci.sh clean                     refuse files the checks changed or left
#   ops/land-ci.sh push BASE HEAD TREE       rebuild it and push it to develop, if develop is still at BASE
#
# The workflow runs develop's copy of this file and of ops/land-judge.mjs, not the branch's, so a branch cut before a fix
# lands by today's rules. stdout of `plan` holds nothing but those lines; what git says goes to stderr.
# Every job rebuilds the merge from the same two commits, so no job but the last needs a key that can write.
set -euo pipefail

die() { echo "land-ci: $*" >&2; exit 1; }
all='typecheck vitest build pytest tools deny rust e2e'

# HEAD becomes the merge of $1 (develop) into $2 (the branch). A branch that already holds develop stays as it is.
merge_candidate() {
  git checkout -q --detach "$2"
  git merge-base --is-ancestor "$1" "$2" && return 0
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    merge -q --no-edit -m "Merge develop into ${LAND_BRANCH:-the landing branch}" "$1" >&2 ||
    die "develop does not merge cleanly; merge it into the branch by hand and push again"
}

plan() {
  local base head files f name need="" map
  head="$(git rev-parse HEAD)"
  # The environment that holds the key opens to `land/*`, where * matches no slash.
  case "${LAND_BRANCH:-}" in land/*/*) die "$LAND_BRANCH has a second slash; push it as land/<name> without one" ;; esac
  git fetch -q origin develop
  base="$(git rev-parse FETCH_HEAD)"
  [ "$(git rev-list --count "$base..$head")" != 0 ] || die "nothing to land: develop already holds this branch"
  # The workflow that is running is the branch's own copy, and the merge would hide that it is an old one.
  git diff --quiet "$base" "$head" -- .github/workflows/land.yml ||
    die ".github/workflows/land.yml is not develop's; merge develop into the branch and push again (a change of that file lands with ops/land.sh)"
  merge_candidate "$base" "$head"
  # The map is develop's, so a branch cannot narrow its own checks. Both names of a moved file count (--no-renames).
  map="$(git show "$base:ops/paths.sh")"
  # shellcheck source=ops/paths.sh
  . /dev/stdin <<< "$map"
  files="$(git diff --no-renames --name-only -z "$base" HEAD | tr '\0' '\n')"
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    if data_path "$f"; then die "$f is a data or engine path, which needs check:data: land this branch on the owner's Mac with ops/land.sh"; fi
    case "$f" in .github/workflows/*) die "$f is a workflow, and this route must not change its own checks: land this branch on the owner's Mac with ops/land.sh" ;; esac
    # Linux compiles none of the code behind this condition, so nothing here would see it broken.
    case "$f" in crates/*.rs)
      if { git show "$base:$f" || true; git show "HEAD:$f" || true; } 2>/dev/null | grep -c 'target_os = "macos"' >/dev/null; then
        die "$f holds macOS-only code, which these Linux checks do not compile: land this branch on the owner's Mac with ops/land.sh"
      fi ;;
    esac
    need="$need $(ci_checks "$f")"
  done <<< "$files"
  for name in $need; do
    case " $all " in *" $name "*) ;; *) die "ops/paths.sh asks for an unknown check: $name" ;; esac
  done
  echo "base=$base"
  echo "head=$head"
  echo "tree=$(git rev-parse 'HEAD^{tree}')"
  for name in $all; do
    case " ${need//$'\n'/ } " in *" $name "*) echo "$name=true" ;; *) echo "$name=false" ;; esac
  done
}

candidate() {
  git cat-file -e "$1^{commit}" 2>/dev/null || git fetch -q origin "$1"
  merge_candidate "$1" "$2"
  [ "$(git rev-parse 'HEAD^{tree}')" = "$3" ] || die "the merge differs from the one that was planned"
}

# Once a message is on develop it stays: history is never rewritten.
messages() {
  local text
  text="$(git log --format=%B "$1..$2")"
  if grep -qE 'claude\.ai/(code|chat)/' <<< "$text"; then die "a commit message holds a session link; reword it and push again"; fi
  "$3" stdin --redact --no-banner <<< "$text" || die "gitleaks refused a commit message; reword it and push again"
}

clean() {
  local left
  left="$(git status --porcelain)"
  [ -z "$left" ] || { echo "$left" >&2; die "the checks changed or left these files"; }
}

push_develop() {
  candidate "$@"
  git fetch -q origin develop
  [ "$(git rev-parse FETCH_HEAD)" = "$1" ] || die "develop moved while the checks ran; re-run all jobs of this run"
  # Not a force push: git refuses it when develop moved after the line above.
  git push -q origin "HEAD:refs/heads/develop" || die "the push failed; if develop does not hold this branch, run all jobs of this run again"
  echo "land-ci: develop is at $(git rev-parse HEAD)"
}

case "${1:-}:$#" in
  plan:1) plan ;;
  candidate:4) shift; candidate "$@" ;;
  messages:4) shift; messages "$@" ;;
  clean:1) clean ;;
  push:4) shift; push_develop "$@" ;;
  *) echo "usage: ops/land-ci.sh plan | candidate BASE HEAD TREE | messages BASE HEAD GITLEAKS | clean | push BASE HEAD TREE" >&2; exit 2 ;;
esac
