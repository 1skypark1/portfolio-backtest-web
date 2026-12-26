#!/usr/bin/env bash
# Chooses the checks of one CI run (.github/workflows/ci.yml, #85) and prints them as `name=true|false` lines for
# $GITHUB_OUTPUT: each check CI has, and `linux` for "this job has something to run". The map also names the checks that
# only this Mac runs (ops/land.sh, ops/release-check.sh); those select nothing here.
#
#   ops/ci-scope.sh <event name>     run in the checkout of the run
#
# Only a pull_request run narrows. It takes the paths changed between the base (the first parent of GitHub's merge commit)
# and the merge, and asks `ci_checks` of the BASE branch's ops/paths.sh about each, so a pull request cannot narrow its
# own checks by editing that file. Every other event (develop after a merge, a manual run) and every doubt (no merge
# commit, no map on the base, no changed path, a name the map should not give) runs every check.
set -euo pipefail

if [ "$#" != 1 ]; then echo "usage: ops/ci-scope.sh <event name>" >&2; exit 2; fi

checks='typecheck vitest build pytest tools deny'
mac_checks='e2e rust'
chosen="$checks"

git rev-parse --git-dir >/dev/null
if [ "$1" = pull_request ] && git rev-parse -q --verify 'HEAD^2' >/dev/null; then
  map="$(mktemp)"
  trap 'rm -f "$map"' EXIT
  if git cat-file -e 'HEAD^1:ops/paths.sh' 2>/dev/null; then git show 'HEAD^1:ops/paths.sh' > "$map"; fi
  # shellcheck source=ops/paths.sh
  . "$map"
  if declare -F ci_checks >/dev/null; then
    # Old and new names (--no-renames), so moving a file out of a path counts.
    files="$(git -c core.quotePath=false diff --no-renames --name-only 'HEAD^1' HEAD)"
    if [ -n "$files" ]; then
      chosen=""
      while IFS= read -r f; do
        need="$(ci_checks "$f")"
        [ -z "$need" ] || echo "ci-scope: $f: $need" >&2
        chosen="$chosen $need"
      done <<< "$files"
      for name in $chosen; do
        case " $checks $mac_checks " in *" $name "*) ;; *) echo "ci-scope: unknown check $name, running every check" >&2; chosen="$checks"; break ;; esac
      done
    fi
  fi
fi

# true when one of the names in $1 was chosen.
needs_any() {
  local name
  for name in $1; do
    case " ${chosen//$'\n'/ } " in *" $name "*) echo true; return 0 ;; esac
  done
  echo false
}
for name in $checks; do echo "$name=$(needs_any "$name")"; done
echo "linux=$(needs_any "$checks")"
