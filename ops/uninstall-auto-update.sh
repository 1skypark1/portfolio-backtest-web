#!/bin/bash
# Removes the daily data-update LaunchAgent. Dry run by default.
#
#   ops/uninstall-auto-update.sh [--apply]
#
# With --apply it boots the job out of launchd and deletes ~/Library/LaunchAgents/local.pbl.update.plist. It keeps the log
# (~/Library/Logs/pbl/update.log) and never touches data/, the gateway or anything else. Safe to run when nothing is installed.
#
# Test only: --test-root DIR looks under DIR/home, skips the macOS and root checks, and honours PBL_LAUNCHCTL.
set -euo pipefail

LABEL="local.pbl.update"
apply=0
test_root=""

die() { echo "uninstall-auto-update: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --test-root) [ $# -ge 2 ] || die "--test-root needs a value"; test_root="$2"; shift 2 ;;
    --apply) apply=1; shift ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

launchctl_cmd="${PBL_LAUNCHCTL:-launchctl}"
if [ -n "$test_root" ]; then
  mkdir -p "$test_root"
  home="$(cd "$test_root" && pwd)/home"
else
  [ "$(uname -s)" = "Darwin" ] || die "this removes a macOS LaunchAgent; run it on the Mac"
  [ "$(id -u)" -ne 0 ] || die "run as your own account, not root"
  launchctl_cmd="launchctl"
  home="$HOME"
fi
plist="$home/Library/LaunchAgents/$LABEL.plist"
log="$home/Library/Logs/pbl/update.log"
domain="gui/$(id -u)"

if [ "$apply" -eq 1 ]; then mode="APPLY"; else mode="DRY RUN (nothing is removed; add --apply)"; fi
cat <<EOF
auto-update uninstall: $mode

  1. launchctl bootout $domain/$LABEL (ignored if not loaded)
  2. delete $plist
  The log $log is kept.
EOF
if [ ! -f "$plist" ]; then echo "  (not installed: no plist at that path)"; fi
[ "$apply" -eq 1 ] || exit 0

bootout_err=""
bootout_rc=0
bootout_err="$("$launchctl_cmd" bootout "$domain/$LABEL" 2>&1)" || bootout_rc=$?
# launchctl exits 3 (No such process) or 113 (Could not find service) when the job is already not loaded.
if [ "$bootout_rc" -ne 0 ] && [ "$bootout_rc" -ne 3 ] && [ "$bootout_rc" -ne 113 ]; then
  die "launchctl bootout failed (exit $bootout_rc)${bootout_err:+: $bootout_err}; $plist was kept"
fi
rm -f "$plist"
echo "Done. $LABEL is removed."
