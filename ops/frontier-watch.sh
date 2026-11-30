#!/usr/bin/env bash
# Waits until a spec's tickets change, prints what changed and exits (docs/harness/process.md "소유자 부재 중 진행").
# The orchestrator runs it in the background after it starts sessions or sends start messages: the exit wakes the
# orchestrator even after the app has stopped waking it for side-session events.
#
#   ops/frontier-watch.sh <spec issue> [--interval SECONDS] [--timeout SECONDS]
# Watches the open/closed state of every sub-issue of the spec. main CI is not watched: it runs by hand only, and the
# session that starts a run watches it (process.md "CI 확인과 업데이트 잠금"). A failed `gh` read skips that round.
# Exit 0: something changed (`changed:` new lines, `was:` old ones). Exit 3: nothing changed before the timeout (default
# 6 hours). Exit 1: the first read failed, or 10 reads in a row failed. Exit 2: usage.
set -euo pipefail

usage() { sed -n '6,6p' "$0" | sed 's/^# //' >&2; exit 2; }

spec="${1:-}"
[[ "$spec" =~ ^[0-9]+$ ]] || usage
shift
interval=120
timeout=21600
while [ $# -gt 0 ]; do
  case "$1" in
    --interval) interval="${2:?}"; shift 2 ;;
    --timeout) timeout="${2:?}"; shift 2 ;;
    *) usage ;;
  esac
done

snapshot() {
  gh api "repos/{owner}/{repo}/issues/$spec/sub_issues?per_page=100" --jq '.[] | "#\(.number) \(.state)"'
}

before="$(snapshot)" || { echo "frontier-watch: cannot read the tickets of #$spec with gh" >&2; exit 1; }
deadline=$(( $(date +%s) + timeout ))
failed=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  sleep "$interval"
  if ! now="$(snapshot)"; then
    failed=$((failed + 1))
    if [ "$failed" -ge 10 ]; then echo "frontier-watch: 10 reads in a row failed (gh)" >&2; exit 1; fi
    continue
  fi
  failed=0
  if [ "$now" != "$before" ]; then
    # diff exits 1 when the inputs differ, which is the case here.
    { diff <(printf '%s\n' "$before") <(printf '%s\n' "$now") || true; } | sed -n 's/^< /was: /p; s/^> /changed: /p'
    exit 0
  fi
done
echo "frontier-watch: no change for #$spec in ${timeout}s" >&2
exit 3
