#!/bin/bash
# Runs one scheduled data update and writes a timestamped START and OK/FAILED line around its output.
#
#   ops/auto-update-run.sh PROGRAM [ARGS...]
#
# launchd runs this (see ops/pbl-update.plist.tmpl) with the checkout's .venv python, scripts/update_data.py and --incremental,
# and sends stdout and stderr to the update log. It does not take a lock of its own: update_data.py holds data/.update.lock
# (CONTRACT section 1). A live lock makes update_data.py exit 1 with "다른 업데이트가 실행 중", which shows up here as FAILED
# exit=1 with that reason right above it; the data is left as it was. The exit code of PROGRAM is this script's exit code.
#
# How the run ended also goes to public/data/update-status.json of the working folder (the checkout, set by the plist), which the
# market tab reads to say that an update failed (CONTRACT 9.5, #175). The gateway serves that folder without a sign-in, so the
# file holds the result and the time and no reason. Without the folder nothing is written, and a file that cannot be written
# changes neither the update nor the exit code. A run that is killed writes nothing.
set -u

if [ $# -lt 1 ]; then
  echo "usage: auto-update-run.sh PROGRAM [ARGS...]" >&2
  exit 2
fi

stamp() { date '+%Y-%m-%dT%H:%M:%S%z'; }

status_file="$PWD/public/data/update-status.json"
# record true|false
record() {
  [ -d "${status_file%/*}" ] || return 0
  if ! { printf '{"ok":%s,"finishedAt":"%s"}\n' "$1" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$status_file.partial" && mv -f "$status_file.partial" "$status_file"; }; then
    echo "$(stamp) auto-update could not write $status_file; the market tab does not know how this run ended"
  fi
}

if [ ! -x "$1" ]; then
  echo "$(stamp) auto-update FAILED program not executable: $1 (is the checkout's .venv missing or moved?)"
  record false
  exit 127
fi

echo "$(stamp) auto-update START $*"
"$@"
status=$?
if [ "$status" -eq 0 ]; then
  echo "$(stamp) auto-update OK exit=0"
  record true
else
  echo "$(stamp) auto-update FAILED exit=$status"
  record false
fi
exit "$status"
