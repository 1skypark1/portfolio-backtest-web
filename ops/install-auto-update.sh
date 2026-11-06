#!/bin/bash
# Installs the daily data-update LaunchAgent for the owner's own account. Dry run by default.
#
#   ops/install-auto-update.sh [--repo DIR] [--apply]
#
# Without --apply it only prints what it would write and run. With --apply it writes the plist to ~/Library/LaunchAgents,
# creates ~/Library/Logs/pbl and registers the job with launchctl (bootout of an old copy, then bootstrap). Safe to run again.
# --repo is the original checkout that holds data/ and .venv (default: the checkout this script is in). A git worktree is
# refused: it has no baseline, so the update would fail every morning. Nothing else is touched: not the gateway, not
# /usr/local/lib/pbl, not data/. Run it as yourself, not as root and not as the gateway service user.
#
# Test only: --test-root DIR puts the plist and the log under DIR/home, skips the macOS and root checks, and honours
# PBL_LAUNCHCTL (a launchctl stand-in).
set -euo pipefail

LABEL="local.pbl.update"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$SCRIPT_DIR/.." && pwd)"
apply=0
test_root=""

die() { echo "install-auto-update: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || die "--repo needs a value"; repo="$2"; shift 2 ;;
    --test-root) [ $# -ge 2 ] || die "--test-root needs a value"; test_root="$2"; shift 2 ;;
    --apply) apply=1; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

launchctl_cmd="${PBL_LAUNCHCTL:-launchctl}"
if [ -n "$test_root" ]; then
  mkdir -p "$test_root"
  home="$(cd "$test_root" && pwd)/home"
else
  [ "$(uname -s)" = "Darwin" ] || die "this installs a macOS LaunchAgent; run it on the Mac"
  [ "$(id -u)" -ne 0 ] || die "run as your own account, not root"
  launchctl_cmd="launchctl"
  home="$HOME"
fi

# ---- preconditions (no changes yet) ---------------------------------------
repo="$(cd "$repo" 2>/dev/null && pwd)" || die "--repo folder does not exist"
case "$repo$home" in *[\|\&\<\>\"\'\\\$\`]*) die "unsupported character in a path (one of | & < > \" ' \\ \$ \`)" ;; esac
[ -d "$repo/.git" ] || die "$repo is not an original checkout (a git worktree has a .git file, not a folder, and no data baseline); use the original checkout"
[ -x "$repo/.venv/bin/python" ] || die "$repo/.venv/bin/python not found (create the .venv first, see README)"
[ -f "$repo/scripts/update_data.py" ] || die "$repo/scripts/update_data.py not found"
[ -x "$repo/ops/auto-update-run.sh" ] || die "$repo/ops/auto-update-run.sh not found (missing or not executable; merge the auto-update change into this checkout first)"
[ -f "$SCRIPT_DIR/pbl-update.plist.tmpl" ] || die "plist template missing"

plist="$home/Library/LaunchAgents/$LABEL.plist"
log_dir="$home/Library/Logs/pbl"
log="$log_dir/update.log"
domain="gui/$(id -u)"

# ---- plan -----------------------------------------------------------------
if [ "$apply" -eq 1 ]; then mode="APPLY"; else mode="DRY RUN (nothing is written; add --apply to install)"; fi
cat <<EOF
auto-update install: $mode

  1. create the log folder     -> $log_dir
  2. write the LaunchAgent     -> $plist
  3. register it               -> launchctl bootout $domain/$LABEL (ignored if not loaded), then
                                  launchctl bootstrap $domain $plist

  Job:      $LABEL
  Runs:     $repo/.venv/bin/python $repo/scripts/update_data.py --incremental
            (through $repo/ops/auto-update-run.sh, working folder $repo)
  Schedule: weekdays 07:00, system clock (now: $(date '+%Z %z'))
  Log:      $log (START and OK or FAILED lines, update_data.py output)
  Lock:     data/.update.lock; a run that finds it held exits 1 and says so in the log

It will NOT: run an update now, touch data/, the gateway or /usr/local/lib/pbl, or write anywhere else.
EOF
if [ "$(date +%z)" != "+0900" ]; then
  echo "WARNING: the system time zone is not KST (+0900); 07:00 follows the system clock, so the run will not be at 07:00 KST."
fi
if [ ! -d "$repo/data/normalized" ]; then
  echo "WARNING: $repo/data/normalized is missing: there is no data baseline here, so every update would fail."
fi
if [ -f "$plist" ]; then
  echo "  (plist exists: it is replaced by the rendered template)"
fi

if [ "$apply" -ne 1 ]; then
  echo
  echo "Dry run only. To install: ops/install-auto-update.sh --repo \"$repo\" --apply"
  exit 0
fi

# ---- do it ----------------------------------------------------------------
mkdir -p "$log_dir" "$(dirname "$plist")"
rendered="$(mktemp)"
trap 'rm -f "$rendered"' EXIT
sed -e "s|__LABEL__|$LABEL|g" -e "s|__REPO__|$repo|g" -e "s|__LOG__|$log|g" \
  "$SCRIPT_DIR/pbl-update.plist.tmpl" > "$rendered"
if grep -q '__[A-Z]*__' "$rendered"; then die "unfilled placeholder in the rendered plist"; fi
install -m 0644 "$rendered" "$plist"
"$launchctl_cmd" bootout "$domain/$LABEL" >/dev/null 2>&1 || true
# bootout finishes asynchronously, so a bootstrap right after it can fail with an I/O error; try a few times
registered=0
for attempt in 1 2 3 4 5; do
  if "$launchctl_cmd" bootstrap "$domain" "$plist"; then registered=1; break; fi
  [ -n "$test_root" ] || sleep 1
done
[ "$registered" -eq 1 ] || die "launchctl bootstrap failed; the plist is written at $plist (is this a logged-in GUI session?)"

cat <<EOF

Done. The job is registered and will run on the next weekday 07:00. Nothing was run now.
Check it: launchctl print $domain/$LABEL | head -20
Run once now (optional): launchctl kickstart $domain/$LABEL ; then tail -n 20 "$log"
Remove: ops/uninstall-auto-update.sh --apply
EOF
