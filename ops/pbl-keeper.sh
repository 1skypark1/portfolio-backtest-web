#!/bin/bash -p
# The keeper: starts pbl-gateway again when launchd no longer runs it (docs/m6/runbook.md section 6, spec #177). It runs as
# root, once a minute, from /etc/crontab. A job that cron loads belongs to no app, so quitting Terminal cannot unload it.
#
#   pbl-keeper.sh run USER        one look, and at most one start (cron only: from a Terminal the job would belong to it)
#   pbl-keeper.sh hold            leave the service alone while its files change, for HOLD_MAX seconds at most
#   pbl-keeper.sh release         end the hold and forget earlier failures; the next run acts
#   pbl-keeper.sh install USER    put the line for USER in /etc/crontab (ops/install.sh)
#   pbl-keeper.sh uninstall       take the line out again and remove STATE
#
# hold and release are what ops/upgrade.sh of any later version calls on the installed keeper, so they keep their meaning.
#
# It uses only root-owned files: this script, its own copy of the plist beside it, and STATE. Anyone may read these there:
#   log     one line per change of state: time, state, last exit code, what was done. No account data, path or setting.
#   state   the last look, as name=number lines and one state word; written every run, so its time shows the keeper lives
#   hold    when the hold ends
# and only root the file lock, since whoever can open it could hold it. So STATE is not in the installation folder, which
# every ops/install.sh makes readable.
# States: up, starting (launchd will start it itself), down, failing (FAILING starts did not help), stopped (launchctl
# disable: never touched), no-session (the service user is not logged in) and unknown (launchd's answer was not
# understood). In the last three nothing is started or stopped. fails also counts the restarts launchd makes itself.
#
# Alerts (CONTRACT section 8.13), after the start, with fixed words only:
#   down  once when failing, or after NOSESSION_AFTER without a login: a macOS notification for whoever is at the screen,
#         and when failing also a push to the phone, sent by "pbl-gateway --notify" as the service user.
#   back  a push, once the service has stayed up STEADY seconds after more than BACK_AFTER down.
# An outage lasts until STEADY seconds up, a deliberate stop or a hold; a start that dies again belongs to it. In state:
# told_mac, told_phone and gone (seconds down in this outage, short times up left out). All are saved before an alert
# goes out, so a run that is cut off does not repeat it every minute.
#
# Test only: --test-root DIR puts every path under DIR, takes commands from DIR/bin first and does not ask for root;
# --now SECONDS sets the clock. Nothing is read from the environment.
set -uo pipefail
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH LC_ALL=C
unset IFS CDPATH
umask 022

LABEL="local.pbl.gateway"
LIB="/usr/local/lib/pbl"
CRONTAB="/etc/crontab"
STATE="/var/db/pbl-keeper"
HOLD_MAX=600      # seconds; an upgrade that was killed keeps the service down no longer than this
RETRY_MAX=3600    # seconds; the longest wait between two starts
STEADY=600        # seconds up after which earlier failures are forgotten
FAILING=3         # starts without success before the state says failing
NOSESSION_AFTER=180 # seconds without the service user's login before the alert
BACK_AFTER=1800   # seconds; a longer outage is told to the phone when the service is back
NOTIFY_MAX=60     # seconds for one alert; the gateway gives up by itself before that
CALL_MAX=20       # seconds for one launchctl call
LOAD_MAX=10       # seconds to keep trying to load a job that was just unloaded; a whole run stays under hold's wait
LOG_MAX=65536     # bytes; a longer log keeps its last LOG_KEEP lines
LOG_KEEP=400

die() { echo "pbl-keeper: $*" >&2; exit 1; }

root=""
fixed_now=""
if [ "${1:-}" = --test-root ]; then
  root="$(cd "$2" && pwd)" || exit 1
  PATH="$root/bin:$PATH"
  shift 2
  if [ "${1:-}" = --now ]; then fixed_now="$2"; shift 2; fi
elif [ "$(id -u)" -ne 0 ]; then
  die "run as root"
fi
cd / || exit 1
lib="$root$LIB"
crontab="$root$CRONTAB"
plist="$lib/$LABEL.plist"
dir="$root$STATE"

now() { if [ -n "$fixed_now" ]; then echo "$fixed_now"; else date +%s; fi; }

# Replaces a file in one step, so that a reader or a power cut never sees half of it.
# Until it is whole, only root reads the new one.
put() { rm -f "$1.new" && (umask 077; cat > "$1.new") && chmod "${2:-0644}" "$1.new" && mv -f "$1.new" "$1"; }

# Takes the one lock, waiting $1 seconds. The kernel gives it back however this process ends.
take_lock() {
  mkdir -p "$dir" || die "could not make $STATE"
  umask 077
  exec 9> "$dir/lock" || die "could not open the lock"
  umask 022
  lockf -s -t "$1" 9
}

# Runs a command for CALL_MAX seconds at most; one that hangs is killed and counts as "no answer" (124).
bounded() {
  local pid ticks=0
  "$@" 9>&- &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$ticks" -ge $((CALL_MAX * 10)) ]; then
      kill -9 "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      return 124
    fi
    sleep 0.1
    ticks=$((ticks + 1))
  done
  wait "$pid"
}

# ---- what launchd says ----------------------------------------------------
# Prints yes, no, no-domain or unknown: whether the service is disabled in this domain.
disabled_in() {
  local out code=0
  out="$(bounded launchctl print-disabled "$1" 2>/dev/null)" || code=$?
  if [ "$code" -ne 0 ]; then
    if [ "$code" -eq 112 ]; then echo no-domain; else echo unknown; fi
    return
  fi
  # launchctl says "disabled" today and said "true" in older releases.
  printf '%s\n' "$out" | awk -v want="\"$LABEL\"" '
    index($0, "disabled services = ") { list = 1 } # "{" and the list, or "(no disabled services)"
    $1 == want && $2 == "=>" { seen++; word = $3 }
    END {
      if (!list || seen > 1) print "unknown"
      else if (!seen || word == "enabled" || word == "false") print "no"
      else if (word == "disabled" || word == "true") print "yes"
      else print "unknown"
    }'
}

# Sets look (up, starting, idle, absent, stopped, no-session, unknown), pid and exit_code. idle: launchd has the job but
# no process. Only answers that are known for certain become idle or absent; every other one starts nothing. The words
# are the ones in macOS 27's launchd.
look_at_service() {
  local out code=0 off words
  look=unknown pid=0 exit_code="-"
  off="$(disabled_in "gui/$uid")"
  if [ "$off" = no-domain ]; then
    # The user may still have a domain without a login, and it has the same list.
    case "$(disabled_in "user/$uid")" in
      yes) look=stopped ;;
      no) look=no-session ;;
      # No answer before the login: a service that was stopped on purpose still is.
      *) if [ "$before" = stopped ]; then look=stopped; else look=no-session; fi ;;
    esac
    return
  fi
  case "$off" in
    yes) look=stopped; return ;;
    no) ;;
    *) return ;;
  esac
  out="$(bounded launchctl print "gui/$uid/$LABEL" 2>/dev/null)" || code=$?
  case "$code" in
    0) ;;
    112) look=no-session; return ;;
    113) look=absent; return ;;
    *) return ;;
  esac
  # The job's own fields have one tab before them; those of its sockets and endpoints have more.
  words="$(printf '%s\n' "$out" | awk -F ' = ' '
    /^\tstate = / { states++; state = $2 }
    /^\tpid = [0-9]+$/ { pid = $2 }
    /^\tlast exit code = -?[0-9]+/ { exit_code = $2; sub(/[^-0-9].*/, "", exit_code) }
    /^\tlast terminating signal = .*[0-9]$/ { sig = $2; sub(/.*[^0-9]/, "", sig) }
    /^\tlast exit reason = [A-Z_]+$/ { reason = $2 }
    END {
      if (pid + 0 > 0) kind = "up"
      else if (states != 1) kind = "unknown"
      else if (state == "not running" || state == "exited" || state == "spawn failed") kind = "idle"
      else if (state == "spawn scheduled" || state == "penalty box") kind = "starting"
      else kind = "unknown"
      if (sig != "") exit_code = "signal-" sig
      else if (exit_code == "" && reason != "") exit_code = reason
      print kind, pid + 0, (exit_code == "" ? "-" : exit_code)
    }')"
  look="${words%% *}" exit_code="${words##* }"
  pid="${words#* }" pid="${pid%% *}"
}

# ---- what the last run knew -----------------------------------------------
# A line that does not have the expected shape counts as absent.
recall() {
  local value
  value="$(sed -n "s/^$1=//p" "$dir/state" 2>/dev/null | head -n 1)"
  case "$value" in ''|*[!0-9]*) value=0 ;; esac
  if [ "${#value}" -gt 12 ]; then value=0; fi
  echo "$((10#$value))"
}
recall_state() { sed -n 's/^state=\([a-z-]*\)$/\1/p' "$dir/state" 2>/dev/null | head -n 1; }

save() {
  printf '%s\n' "state=$state" "since=$since" "exit=$exit_code" "pid=$pid" "up_since=$up_since" \
    "down_since=$down_since" "fails=$fails" "next=$next" "recovered=$recovered" "outage=$outage" \
    "told_mac=$told_mac" "told_phone=$told_phone" "gone=$gone" | put "$dir/state"
}

write_log() {
  printf '%s state=%s exit=%s action=%s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$state" "$exit_code" "$1" >> "$dir/log"
  if [ "$(wc -c < "$dir/log")" -gt "$LOG_MAX" ]; then tail -n "$LOG_KEEP" "$dir/log" | put "$dir/log"; fi
}

# Seconds to wait after start number $1: 60, 120, 240 ... RETRY_MAX.
wait_after() {
  local n="$1" wait=60
  while [ "$n" -gt 1 ] && [ "$wait" -lt "$RETRY_MAX" ]; do wait=$((wait * 2)); n=$((n - 1)); done
  if [ "$wait" -gt "$RETRY_MAX" ]; then wait=$RETRY_MAX; fi
  echo "$wait"
}

held() {
  local until
  until="$(cat "$dir/hold" 2>/dev/null)" || return 1
  case "$until" in ''|*[!0-9]*) until=0 ;; esac
  # Too far ahead: the clock was set back by more than a minute, or it is no hold of this script.
  if [ "${#until}" -le 12 ] && [ "$until" -gt "$t" ] && [ "$until" -le $((t + HOLD_MAX + 60)) ]; then return 0; fi
  rm -f "$dir/hold"
  return 1
}

start_service() {
  if [ "$look" = absent ]; then
    action=bootstrap
    bounded launchctl bootstrap "gui/$uid" "$plist"
  elif [ $((fails % 2)) -eq 0 ]; then
    # Every second time. After its binary is replaced, a job that stays loaded may never spawn again
    # (OS_REASON_CODESIGNING), and a port that was taken when it was loaded stays missing. Loading it anew mends both.
    action=reload
    bounded launchctl bootout "gui/$uid/$LABEL"
    # bootout may return before launchd is done, and a load before that fails.
    local deadline=$((SECONDS + LOAD_MAX))
    until bounded launchctl bootstrap "gui/$uid" "$plist"; do
      if [ "$SECONDS" -ge "$deadline" ]; then
        # No job means that launchd does not hold the port either, so the next run tries once more. After that the
        # interval goes on as before.
        next=$((t + 60))
        return
      fi
      sleep 1
    done
  elif [ "$look" = idle ]; then
    action=kickstart
    bounded launchctl kickstart "gui/$uid/$LABEL"
  fi
} > /dev/null 2>&1

# ---- alerts ---------------------------------------------------------------
# Who is at the screen; fails at the login window, where the console is root's.
screen_user() {
  local who
  who="$(stat -f %u /dev/console 2>/dev/null)" || return 1
  case "$who" in ''|*[!0-9]*) return 1 ;; esac
  [ "$who" -ge 500 ] && echo "$who"
}

# Both run as a normal user inside that user's login session: root opens none of their files.
as_user() {
  local who="$1" CALL_MAX=$NOTIFY_MAX
  shift
  bounded launchctl asuser "$who" /usr/bin/sudo -n -H -u "#$who" "$@" < /dev/null > /dev/null 2>&1
}
notify_mac() { as_user "$1" /usr/bin/osascript -e "display notification \"$2\" with title \"Portfolio Backtest Lab\""; }
# An older binary refuses the argument and does nothing.
notify_phone() { as_user "$1" "$lib/pbl-gateway" --notify "$2"; }
# The only trace of an alert that did not arrive. Not after an uninstall.
alert_failed() {
  if [ -d "$dir" ] && take_lock 5; then
    write_log "$1-failed"
    exec 9>&-
  fi
}

run() {
  local uid t before before_pid action=none
  local state since exit_code pid up_since down_since fails next recovered outage look
  local told_mac told_phone gone screen="" mac_text="" phone_kind=""
  uid="$(id -u "$1" 2>/dev/null)" || die "no such user"
  # The service is never root's or a system account's.
  case "$uid" in ''|*[!0-9]*) die "no such user" ;; esac
  [ "$uid" -ge 500 ] || die "not a normal user"
  # After an uninstall nothing comes back, not even through a run that had already begun.
  if [ ! -d "$dir" ] && ! grep -qsF "$LIB/pbl-keeper.sh" "$crontab"; then exit 0; fi
  # Taken: another run is at work and does what this one would.
  take_lock 0 || exit 0
  t="$(now)"
  if held; then
    if [ -e "$dir/state" ]; then touch "$dir/state"; fi
    exit 0
  fi

  before="$(recall_state)" before_pid="$(recall pid)"
  since="$(recall since)" up_since="$(recall up_since)" down_since="$(recall down_since)"
  fails="$(recall fails)" next="$(recall next)" recovered="$(recall recovered)" outage="$(recall outage)"
  told_mac="$(recall told_mac)" told_phone="$(recall told_phone)" gone="$(recall gone)"
  look_at_service
  state="$look"
  case "$look" in
    up)
      # Another process than at the last look: it crashed and launchd was faster than this script. A clean end, a kill from
      # outside (kickstart -k) and a job loaded anew ("-") are no failures.
      if [ "$before" = up ] && [ "$before_pid" != "$pid" ]; then
        case "$exit_code" in 0|-|signal-9|signal-15) ;; *) fails=$((fails + 1)) ;; esac
      fi
      if [ "$before_pid" != "$pid" ] || [ "$up_since" -eq 0 ] || [ "$up_since" -gt "$t" ]; then up_since="$t"; fi
      if [ "$down_since" -gt 0 ]; then
        recovered="$t" outage=$((t - down_since)) down_since=0
        if [ "$outage" -lt 0 ]; then outage=0; fi
        gone=$((gone + outage))
      fi
      if [ $((t - up_since)) -ge "$STEADY" ]; then
        if [ "$gone" -gt "$BACK_AFTER" ]; then phone_kind=service_back; fi
        fails=0 next=0 told_mac=0 told_phone=0 gone=0
      fi
      ;;
    stopped) fails=0 next=0 up_since=0 down_since=0 told_mac=0 told_phone=0 gone=0 ;;
    no-session) fails=0 next=0 up_since=0; [ "$down_since" -gt 0 ] || down_since="$t" ;;
    absent|idle|starting)
      up_since=0
      [ "$down_since" -gt 0 ] || down_since="$t"
      # A service that dies at every start may only ever be seen while launchd waits to start it again, so that counts too.
      if [ "$fails" -ge "$FAILING" ]; then state=failing; elif [ "$look" != starting ]; then state=down; fi
      # 10 seconds of slack, since cron does not start a run at the same second. A time too far ahead is a changed clock.
      if [ "$next" -le $((t + 10)) ] || [ "$next" -gt $((t + RETRY_MAX)) ]; then
        fails=$((fails + 1))
        next=$((t + $(wait_after "$fails")))
        # Before the start: a run that is cut off in the middle still counts, so it cannot repeat every minute.
        save
        start_service
      fi
      ;;
  esac
  # Without a login there is no Keychain, so the phone waits until there is one. Without anyone at the screen the Mac
  # alert waits too.
  if [ "$state" = failing ] || { [ "$state" = no-session ] && [ $((t - down_since)) -ge "$NOSESSION_AFTER" ]; }; then
    if [ "$told_mac" -eq 0 ] && screen="$(screen_user)"; then
      told_mac=1
      if [ "$state" = no-session ]; then
        mac_text="서비스가 꺼져 있습니다. 서비스 사용자로 로그인해 주세요"
      else
        mac_text="서비스가 꺼져 있습니다"
      fi
    fi
    if [ "$told_phone" -eq 0 ] && [ "$state" = failing ]; then told_phone=1 phone_kind=service_down; fi
  fi
  if [ "$state" != "$before" ]; then
    since="$t"
    write_log "$action"
  elif [ "$state" = up ] && [ "$before_pid" != "$pid" ]; then
    write_log new-process # launchd or the owner restarted it between two looks
  fi
  if [ -n "$mac_text" ]; then write_log notify-mac; fi
  if [ -n "$phone_kind" ]; then write_log "notify-$phone_kind"; fi
  # Not saved means not remembered: better no alert than one every minute.
  save || die "could not write the state"
  # Nothing waits for an alert: not the next run and not an upgrade.
  exec 9>&-
  if [ -n "$mac_text" ]; then notify_mac "$screen" "$mac_text" || alert_failed notify-mac; fi
  if [ -n "$phone_kind" ]; then notify_phone "$uid" "$phone_kind" || alert_failed "notify-$phone_kind"; fi
  # An alert that did not arrive is not the keeper's failure.
  return 0
}

# A hold ends the outage: what an upgrade keeps down is not counted or told. Called with the lock.
forget() {
  if [ -e "$dir/state" ]; then
    sed -e 's/^down_since=.*/down_since=0/' -e 's/^told_mac=.*/told_mac=0/' -e 's/^told_phone=.*/told_phone=0/' \
      -e 's/^gone=.*/gone=0/' "$@" "$dir/state" | put "$dir/state"
  fi
}

hold() {
  take_lock 120 || die "another run did not end"
  echo $(($(now) + HOLD_MAX)) | put "$dir/hold" || die "could not write the hold"
  forget
}

release() {
  take_lock 120 || die "another run did not end"
  rm -f "$dir/hold" || die "could not remove the hold"
  forget -e 's/^fails=.*/fails=0/' -e 's/^next=.*/next=0/'
}

# ---- the crontab ----------------------------------------------------------
# Every other line stays as it is, byte for byte.
check_crontab() {
  if [ -L "$crontab" ]; then die "$CRONTAB is a symbolic link; nothing changed"; fi
  [ -e "$crontab" ] || return 0
  [ -f "$crontab" ] || die "$CRONTAB is not a plain file; nothing changed"
  if [ -n "$root" ]; then return 0; fi
  [ -n "$(find "$crontab" -maxdepth 0 -user 0 ! -perm -020 ! -perm -002)" ] ||
    die "$CRONTAB is not root's or others can write to it; nothing changed"
}
# Readable by root alone stays that way.
crontab_mode() { if [ -n "$(find "$crontab" -maxdepth 0 ! -perm -004 2>/dev/null)" ]; then echo 0600; else echo 0644; fi; }
our_lines() { awk -v ours="$LIB/pbl-keeper.sh" 'index($0, ours)' "$crontab"; }
other_lines() { if [ -e "$crontab" ]; then awk -v ours="$LIB/pbl-keeper.sh" 'index($0, ours) == 0' "$crontab"; fi; }
# Sets others. Read whole before anything is written, so that a failure here loses no line. The dot keeps the last newlines.
read_others() {
  others="$(other_lines && echo .)" || die "could not read $CRONTAB; nothing changed"
  others="${others%.}"
}
cron_line() {
  # An empty environment, whatever the lines above it set. No output, so cron sends no mail.
  printf '* * * * * root /usr/bin/env -i /bin/bash -p %s run %s >/dev/null 2>&1\n' "$LIB/pbl-keeper.sh" "$1"
}

install_line() {
  local others
  case "$1" in ''|-*|*[!a-z0-9_-]*) die "bad user name" ;; esac
  check_crontab
  mkdir -p "$dir" || die "could not make $STATE"
  if [ -e "$crontab" ] && [ "$(our_lines)" = "$(cron_line "$1")" ]; then return 0; fi
  read_others
  { printf '%s' "$others"; cron_line "$1"; } | put "$crontab" "$(crontab_mode)" || die "could not write $CRONTAB"
}

uninstall_line() {
  local others="" ours=""
  check_crontab
  if [ -e "$crontab" ]; then ours="$(our_lines)" || die "could not read $CRONTAB; nothing changed"; fi
  if [ -n "$ours" ]; then
    read_others
    if [ -n "$others" ]; then
      printf '%s' "$others" | put "$crontab" "$(crontab_mode)" || die "could not write $CRONTAB"
    else # nobody else uses cron: without the file launchd stops it
      rm -f "$crontab" || die "could not remove $CRONTAB"
    fi
  fi
  if [ -d "$dir" ]; then
    take_lock 120 || die "another run did not end; $STATE is still there"
    rm -rf "$dir"
  fi
}

main() {
  case "${1:-} $#" in
    'run 2') run "$2" ;;
    'hold 1') hold ;;
    'release 1') release ;;
    'install 2') install_line "$2" ;;
    'uninstall 1') uninstall_line ;;
    *) sed -n '5,9s/^# *//p' "${BASH_SOURCE[0]}" >&2; exit 2 ;;
  esac
}
# On one line: an installation replaces this file while it may be running.
main "$@"; exit
