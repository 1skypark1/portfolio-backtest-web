#!/usr/bin/env bash
# Records that a gate passed on one tree, for ops/post-check-data-status.sh, which posts it to the commit (friction log
# F31, #85). `npm run check:data` is the gate that stamps: it is the one check CI cannot run.
#
#   start=$(bash ops/gate-stamp.sh begin <gate>)    first step of `npm run check:data`
#   bash ops/gate-stamp.sh end <gate> "$start"      last step, reached only when every step before it passed
#
# begin prints the tree it saw and end gets it back as an argument, so each run is paired with its own start (no
# shared file, no reliance on process ids).
#
# A stamp is written only in the original checkout (worktrees skip the real-data tests, AGENTS.md), only when the
# checkout is clean (no tracked change, no untracked file outside the docs-only paths; ops/paths.sh), and only when
# HEAD's tree at the end is the tree the gate started on. So a commit made while the gate ran gets no stamp.
set -euo pipefail

phase="${1:-}"
gate="${2:-}"
case "$phase" in begin|end) ;; *) echo "usage: ops/gate-stamp.sh begin|end <gate> [start]" >&2; exit 2 ;; esac
[ -n "$gate" ] || { echo "usage: ops/gate-stamp.sh begin|end <gate> [start]" >&2; exit 2; }

common="$(git rev-parse --path-format=absolute --git-common-dir)"
gitdir="$(git rev-parse --path-format=absolute --git-dir)"
# shellcheck source=ops/paths.sh
. "$(dirname "$0")/paths.sh"

if [ "$gitdir" != "$common" ]; then
  if [ "$phase" = begin ]; then echo worktree
  else echo "gate-stamp: worktree run, no $gate stamp (the check-data status needs ops/original-checkout.sh check-data <commit> --wait 1800)" >&2
  fi
  exit 0
fi

if [ "$phase" = begin ]; then
  clean_tree
  exit 0
fi

start="${3:-none}"
now="$(clean_tree)"
if [ "$start" = dirty ] || [ "$now" = dirty ]; then
  echo "gate-stamp: the checkout was not clean (ops/paths.sh clean_tree), no $gate stamp" >&2
elif [ "$start" != "$now" ]; then
  echo "gate-stamp: HEAD moved while $gate ran (or no start tree was given), no $gate stamp" >&2
else
  mkdir -p "$common/pbl-gates"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$common/pbl-gates/$now.$gate"
  echo "gate-stamp: $gate passed on tree ${now:0:12}" >&2
fi
