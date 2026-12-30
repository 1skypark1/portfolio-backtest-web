#!/usr/bin/env bash
# Tells the CI that `npm run check:data` passed, as a commit status named `check-data` (#80, docs/harness/ci.md). The
# `data-gate` workflow (.github/workflows/data-gate.yml) asks for it on a pull request that changes a data or engine path.
#
#   ops/post-check-data-status.sh [<commit>]    default HEAD; run in the original checkout after the branch is pushed
#
# It posts only when a `check-data` stamp (ops/gate-stamp.sh) exists for exactly the tree of <commit>. A stamp for another
# tree, even one that differs in docs only, is not used: the status says "passed on tree <tree>" and the CI compares that
# tree with the pull request's head. The stamp is written only by a clean run in the original checkout, so a worktree
# never posts. After posting it asks data-gate to judge again, since the gate may have run before the status existed.
# The status is the owner's: the job accepts it only from the repository owner's login.
#   PBL_GH   the gh command (default gh), for the tests
set -euo pipefail

usage() { echo "usage: ops/post-check-data-status.sh [<commit>]" >&2; exit 2; }
[ "$#" -le 1 ] || usage

gh_cmd="${PBL_GH:-gh}"
common="$(git rev-parse --path-format=absolute --git-common-dir)"
gitdir="$(git rev-parse --path-format=absolute --git-dir)"
if [ "$gitdir" != "$common" ]; then
  echo "post-check-data-status: run this in the original checkout; a worktree has no check:data stamp (AGENTS.md)" >&2
  exit 1
fi

sha="$(git rev-parse -q --verify "${1:-HEAD}^{commit}")" || { echo "post-check-data-status: no commit ${1:-HEAD}" >&2; exit 1; }
tree="$(git rev-parse "$sha^{tree}")"
if [ ! -f "$common/pbl-gates/$tree.check-data" ]; then
  echo "post-check-data-status: no passing \`npm run check:data\` on tree ${tree:0:12} of ${sha:0:12}; run it in the original checkout on this commit first (a stamp for another tree is not reused); not posting" >&2
  exit 1
fi

url="$(git remote get-url origin)"
slug="$(sed -nE 's#^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' <<< "$url")"
slug="${slug%.git}"
[ -n "$slug" ] || { echo "post-check-data-status: origin ($url) is not a GitHub repository" >&2; exit 1; }

"$gh_cmd" api --method POST "repos/$slug/statuses/$sha" \
  -f state=success -f context=check-data -f "description=check:data passed on tree $tree" >/dev/null
echo "post-check-data-status: check-data success on ${sha:0:12} (tree ${tree:0:12})"

# The data-gate judged this commit before the status existed, so ask it again for each open pull request of the commit
# (a workflow_dispatch of data-gate.yml with the pull request number; it reads the head commit through the API). No open
# pull request yet is fine: the gate reads the status when the pull request opens. A failed request is only a warning.
if ! prs="$("$gh_cmd" api "repos/$slug/commits/$sha/pulls" --jq '.[] | select(.state == "open") | .number' 2>/dev/null)"; then
  echo "post-check-data-status: warning: could not look up open pull requests for ${sha:0:12}; run data-gate by hand if one is open (Actions, data-gate, Run workflow)" >&2
  exit 0
fi
if [ -z "$prs" ]; then
  echo "post-check-data-status: no open pull request for this commit yet; data-gate reads the status when it opens"
fi
for pr in $prs; do
  if "$gh_cmd" workflow run data-gate.yml --repo "$slug" -f "pr=$pr" >/dev/null 2>&1; then
    echo "post-check-data-status: asked data-gate to judge pull request #$pr again"
  else
    echo "post-check-data-status: warning: could not start data-gate for pull request #$pr; run it by hand (Actions, data-gate, Run workflow)" >&2
  fi
done
