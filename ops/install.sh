#!/bin/bash
# Installs pbl-gateway and pbl for the service user. Run by the owner from an admin account; see docs/m6/runbook.md.
#
#   ops/install.sh --service-user NAME [--port N] [--bin-dir DIR] [--dist DIR] [--source DIR] [--yes]
#
# Shows the plan first and asks for "yes". Safe to run again: every step converges to the same state. It does not touch
# secrets, create accounts, run launchctl or tailscale, create the ledger, or write settings.json.
# It also installs the keeper (ops/pbl-keeper.sh): from then on root's cron starts the service when it is not running,
# unless the owner has disabled it with launchctl.
# --source is the checkout to install when this script is not the one in it: ops/upgrade.sh installs a tag from before the
# keeper with this script, since the older ones follow links in the service user's home as root.
# --port (default 8787) is the loopback port launchd holds for the gateway; `bind` in settings.json must name the same.
#
# Test only: --test-root DIR puts every destination under DIR and skips the user lookup, sudo and chown.
set -euo pipefail

LABEL="local.pbl.gateway"
LIB="/usr/local/lib/pbl"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

svc_user=""
port="8787"
bin_dir=""
dist_dir=""
assume_yes=0
test_root=""

die() { echo "install: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --service-user) [ $# -ge 2 ] || die "--service-user needs a value"; svc_user="$2"; shift 2 ;;
    --port) [ $# -ge 2 ] || die "--port needs a value"; port="$2"; shift 2 ;;
    --bin-dir) [ $# -ge 2 ] || die "--bin-dir needs a value"; bin_dir="$2"; shift 2 ;;
    --dist) [ $# -ge 2 ] || die "--dist needs a value"; dist_dir="$2"; shift 2 ;;
    --source) [ $# -ge 2 ] || die "--source needs a value"; REPO_DIR="$(cd "$2" && pwd)"; shift 2 ;;
    --test-root) [ $# -ge 2 ] || die "--test-root needs a value"; test_root="$2"; shift 2 ;;
    --yes) assume_yes=1; shift ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

default_bin_dir="$REPO_DIR/target/release"
default_dist_dir="$REPO_DIR/dist"
bin_dir="${bin_dir:-$default_bin_dir}"
dist_dir="${dist_dir:-$default_dist_dir}"

[ -n "$svc_user" ] || die "--service-user NAME is required"
case "$svc_user" in
  *[!a-z0-9_-]*|"") die "service user name must be lowercase letters, digits, - or _" ;;
esac
case "$port" in
  ''|*[!0-9]*|0*) die "--port must be a number from 1 to 65535" ;;
esac
if [ "${#port}" -gt 5 ] || [ "$port" -gt 65535 ]; then die "--port must be a number from 1 to 65535"; fi

# ---- locations ------------------------------------------------------------
if [ -n "$test_root" ]; then
  mkdir -p "$test_root"
  test_root="$(cd "$test_root" && pwd)"
  lib="$test_root$LIB"
  svc_home="$test_root/home/$svc_user"
  mkdir -p "$svc_home"
else
  [ "$(uname -s)" = "Darwin" ] || die "this installs a macOS LaunchAgent; run it on the Mac"
  [ "$(id -u)" -ne 0 ] || die "run as the owner's admin account, not root (the script calls sudo where it must)"
  id -u "$svc_user" >/dev/null 2>&1 || die "service user '$svc_user' does not exist; create it first (runbook step 2)"
  [ "$svc_user" != "$(id -un)" ] || die "the service user must not be the account you are running this from"
  svc_home="$(dscl . -read "/Users/$svc_user" NFSHomeDirectory 2>/dev/null | awk '{print $2}')"
  if [ -z "$svc_home" ] || [ ! -d "$svc_home" ]; then
    die "home folder of '$svc_user' is missing; log in as that user once (runbook step 2)"
  fi
  lib="$LIB"
fi
store="$svc_home/Library/Application Support/pbl"
agents="$svc_home/Library/LaunchAgents"
plist="$agents/$LABEL.plist"

run() { # run as root unless testing
  if [ -n "$test_root" ]; then "$@"; else sudo "$@"; fi
}
# Everything in the service user's home is done as that user: root would follow a link that user put there, and could hand
# over the folder root's cron runs the keeper from.
as_svc() {
  if [ -n "$test_root" ]; then "$@"; else sudo -u "$svc_user" -H "$@"; fi
}

# ---- preconditions (no changes yet) ---------------------------------------
# Section 8.2 "deployment": only a tagged, clean checkout built after checkout is installed.
if [ -z "$test_root" ]; then
  git -C "$REPO_DIR" describe --exact-match --tags HEAD >/dev/null 2>&1 || die "HEAD is not an exact release tag; check out the tag first (runbook step 3)"
  [ -z "$(git -C "$REPO_DIR" status --porcelain)" ] || die "the working tree is not clean; check out the tag in a clean copy"
fi

mtime() {
  # Linux runs the same freshness check in the test-root harness.
  if [ -n "$test_root" ] && [ "$(uname -s)" = "Linux" ]; then
    stat -c %Y "$1"
  else
    stat -f %m "$1"
  fi
}

require_fresh() {
  local artifact="$1" recovery="$2" custom_flag="${3:-}" display_artifact target_note=""
  [ -f "$artifact" ] || return 0
  [ "$(mtime "$artifact")" -ge "$checkout_ts" ] && return 0
  if [ -z "$custom_flag" ]; then
    die "$artifact is older than this checkout; from the checkout root run (runbook step 3): $recovery"
  fi
  printf -v display_artifact '%q' "$artifact"
  if [ "$custom_flag" = --bin-dir ]; then
    target_note=" Use Cargo's implicit host target with no CARGO_BUILD_TARGET or build.target override."
  fi
  die "$display_artifact is older than this checkout ($custom_flag).
Rebuild this artifact into the same directory using the original build output settings (runbook step 3).
To rebuild the default output, run from the checkout root.$target_note
  $recovery
Once the default output has been rebuilt, omit $custom_flag on retry and keep --service-user and --port as before. Keep the other output option if used."
}

# Use the HEAD file mtime so that a rollback to an older tag must be rebuilt too.
checkout_ts="$(mtime "$(git -C "$REPO_DIR" rev-parse --absolute-git-dir)/HEAD")"
rebuild_rust='cargo clean --release --target-dir target -p pbl-gateway -p pbl && cargo build --release --locked --target-dir target -p pbl-gateway -p pbl'
bin_recovery_flag=""
if [ "$bin_dir" != "$default_bin_dir" ]; then
  bin_recovery_flag=--bin-dir
fi
dist_recovery_flag=""
if [ "$dist_dir" != "$default_dist_dir" ]; then
  dist_recovery_flag=--dist
fi
require_fresh "$bin_dir/pbl-gateway" "$rebuild_rust" "$bin_recovery_flag"
require_fresh "$bin_dir/pbl" "$rebuild_rust" "$bin_recovery_flag"
require_fresh "$dist_dir/index.html" 'npm run build' "$dist_recovery_flag"

if [ -z "$test_root" ]; then
  for lib_parent in /usr/local "$(dirname "$LIB")"; do
    if [ -d "$lib_parent" ] && { [ "$(stat -f %Su "$lib_parent")" != "root" ] || [ -n "$(find "$lib_parent" -maxdepth 0 -perm -020 -o -maxdepth 0 -perm -002)" ]; }; then
      die "$lib_parent is not root-owned or is group/other-writable; the install path must not be writable by a normal account"
    fi
  done
fi
for f in pbl-gateway pbl; do
  if [ ! -f "$bin_dir/$f" ] || [ ! -x "$bin_dir/$f" ]; then
    die "$bin_dir/$f not built (cargo build --release --locked -p pbl-gateway -p pbl)"
  fi
done
[ -f "$dist_dir/index.html" ] || die "$dist_dir/index.html not found (npm run build)"
[ -f "$REPO_DIR/ops/pbl-gateway.plist.tmpl" ] || die "plist template missing"
[ -f "$REPO_DIR/ops/settings.example.json" ] || die "settings example missing"
[ -f "$SCRIPT_DIR/pbl-keeper.sh" ] || die "keeper script missing"
# The keeper refuses these too, but only after the files have changed.
crontab="$test_root/etc/crontab"
if [ -L "$crontab" ] || { [ -e "$crontab" ] && [ ! -f "$crontab" ]; }; then
  die "/etc/crontab is not a plain file; the keeper needs a line in it"
fi
if [ -z "$test_root" ] && [ -e "$crontab" ] && [ -z "$(find "$crontab" -maxdepth 0 -user 0 ! -perm -020 ! -perm -002)" ]; then
  die "/etc/crontab is not root's or others can write to it; root's cron must not run it"
fi
case "$store$lib" in *"|"*) die "unsupported character in a path" ;; esac

# ---- plan -----------------------------------------------------------------
cat <<EOF
This will, for service user '$svc_user':

  0. check HEAD is an exact tag, the tree is clean and the build is at least as recent as the checkout
  1. copy pbl-gateway and pbl            -> $lib/ (root-owned, 0755)
  2. sync the built app (dist)           -> $lib/dist/ (replaces that folder's contents; everything under $lib/ becomes root:wheel)
  3. copy settings.example.json          -> $lib/settings.example.json
  4. create the storage folder (0700)    -> $store
  5. install the LaunchAgent plist       -> $plist
     (launchd holds 127.0.0.1:$port for the gateway; settings.json "bind" must be "127.0.0.1:$port")
  6. install the keeper                  -> $lib/pbl-keeper.sh, with its own copy of the plist beside it
     and one line in /etc/crontab: every minute, as root, it starts the service if it is not running
     (every other line in /etc/crontab stays; it leaves a service alone that "launchctl disable" stopped)

It will NOT: create accounts, write settings.json, create the ledger, import keys, run launchctl or tailscale.
EOF
if [ -d "$store" ]; then
  echo "  (storage folder exists: only its mode is set; its contents are not touched)"
fi
if [ -f "$plist" ]; then
  echo "  (plist exists: it is replaced by the rendered template)"
fi

if [ "$assume_yes" -ne 1 ]; then
  printf 'Type "yes" to continue: '
  read -r answer
  [ "$answer" = "yes" ] || { echo "cancelled; nothing changed"; exit 1; }
fi

# ---- do it ----------------------------------------------------------------
rendered=""
held=""
keeper() { run "$lib/pbl-keeper.sh" ${test_root:+--test-root "$test_root"} "$@"; }
# shellcheck disable=SC2329 # called by the trap
at_end() {
  if [ -n "$rendered" ]; then rm -f "$rendered"; fi
  if [ -n "$held" ]; then keeper release || true; fi
}
trap at_end EXIT
# The keeper that is already here must not start the service on half of the old files and half of the new ones.
if [ -x "$lib/pbl-keeper.sh" ] && run grep -qsF "$LIB/pbl-keeper.sh" "$crontab"; then
  # ops/upgrade.sh holds it until the restart; that hold is not this script's to end. One that is over is nobody's.
  if ! [ "$(cat "$test_root/var/db/pbl-keeper/hold" 2>/dev/null || echo 0)" -gt "$(date +%s)" ]; then held=1; fi
  keeper hold || die "the keeper did not stop; nothing changed"
fi
run mkdir -p "$lib"
run install -m 0755 "$bin_dir/pbl-gateway" "$lib/pbl-gateway"
run install -m 0755 "$bin_dir/pbl" "$lib/pbl"
run mkdir -p "$lib/dist"
run rsync -a --no-o --no-g --delete "$dist_dir/" "$lib/dist/"
run install -m 0644 "$REPO_DIR/ops/settings.example.json" "$lib/settings.example.json"
run chmod 0755 "$lib"
if [ -z "$test_root" ]; then
  # root-owned, not writable by the development account (section 8.2 "deployment")
  sudo chown -R root:wheel "$lib"
  sudo chmod -R go-w,a+rX "$lib"
fi

as_svc mkdir -p "$store"
as_svc chmod 0700 "$store"
as_svc mkdir -p "$agents"
rendered="$(mktemp)"
sed -e "s|__LABEL__|$LABEL|g" -e "s|__BIN__|$lib|g" -e "s|__DIR__|$store|g" -e "s|__PORT__|$port|g" \
  "$REPO_DIR/ops/pbl-gateway.plist.tmpl" > "$rendered"
if grep -q '__[A-Z]*__' "$rendered"; then die "unfilled placeholder in the rendered plist"; fi
# shellcheck disable=SC2016 # for the inner shell
as_svc /bin/sh -c 'rm -f "$1.new" && cat > "$1.new" && chmod 0644 "$1.new" && mv -f "$1.new" "$1"' sh "$plist" < "$rendered"

# The keeper loads the service from a copy that only root can change; launchd loads the one above at login.
# Both are replaced in one step: a run may be reading them. The line in the crontab comes last, when everything is there.
run install -m 0644 "$rendered" "$lib/$LABEL.plist.new"
run install -m 0755 "$SCRIPT_DIR/pbl-keeper.sh" "$lib/pbl-keeper.sh.new"
if [ -z "$test_root" ]; then sudo chown root:wheel "$lib/$LABEL.plist.new" "$lib/pbl-keeper.sh.new"; fi
run mv -f "$lib/$LABEL.plist.new" "$lib/$LABEL.plist"
run mv -f "$lib/pbl-keeper.sh.new" "$lib/pbl-keeper.sh"
if [ -n "$test_root" ]; then mkdir -p "$test_root/etc"; fi
keeper install "$svc_user"

cat <<EOF

Done. If the service was already running, restart it to use the new files (runbook, upgrade).
Next (runbook section 3 "settings.json", then section 4): write settings.json, create the ledger with the gateway
stopped, start the service, set up Tailscale Serve, import keys, enroll the passkey. This script has started nothing;
the keeper starts the service within two minutes unless it is disabled.
EOF
