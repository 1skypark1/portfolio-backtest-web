#!/bin/bash -p
# The keeper: starts pbl-gateway again when launchd no longer runs it (docs/m6/runbook.md section 6, spec #177). It runs as
# root, once a minute, from /etc/crontab. A job that cron loads belongs to no app, so quitting Terminal cannot unload it.
#
#   pbl-keeper.sh run USER        one look, and at most one start (cron only: from a Terminal the job would belong to it)
#   pbl-keeper.sh hold            leave the service alone while its files change, for HOLD_MAX seconds at most
#   pbl-keeper.sh release         end the hold; the next run acts
#   pbl-keeper.sh test-alerts     have cron's next run send one alert each way, wait for it and print what became of them
#   pbl-keeper.sh install USER    put the line for USER in /etc/crontab (ops/install.sh)
#   pbl-keeper.sh uninstall       take the line out again and remove STATE
#
# hold, release and test-alerts are what ops/upgrade.sh of any later version calls on the installed keeper, so they keep
# their meaning. A keeper that does not know a verb exits with 2.
#
# What it runs and reads is root's alone: this script, pbl-gateway beside it, and STATE. The service's plist is not: it is
# in the service user's LaunchAgents, so only that user's own process touches it (load_service).
# Anyone may read these in STATE:
#   log          one line per change of state, new process, launchctl command that failed (with its exit code), alert and
#                failed alert: time, state, last exit code of the service, what was done. No account data, path or setting.
#   state        the last look, as name=number lines, one state word and the exit code; written every run, so its time shows
#                the keeper lives. since and exit are for the reader; no decision uses exit.
#   hold         when the hold ends
#   test-asked   when test alerts were asked for; test-result: that time and what became of them
# and only root the file lock, since whoever can open it could hold it. So STATE is not in the installation folder, which
# every ops/install.sh makes readable.
# States: up, starting (launchd will start it itself), down, failing (FAILING starts did not help), stopped (launchctl
# disable: never touched), no-session (the service user is not logged in) and unknown (launchd's answer was not
# understood). In the last three nothing is started or stopped. fails counts the starts of this outage and the crashes
# after which launchd was faster than this script.
#
# Alerts (CONTRACT section 8.13), after the start, with fixed words and the time only. NAME in told_NAME and again_NAME:
#   mac    the service does not run properly, as a window for whoever is at the screen, and
#   phone  the same as a push, sent by "pbl-gateway --notify" as the service user. Both when failing, when it crashed again
#          and fails is at FAILING, or when launchd's answer is unknown and there is no process, both for UNKNOWN_AFTER.
#   login  a window after NOSESSION_AFTER without a login.
#   back   a push, once the service has stayed up STEADY seconds after more than BACK_AFTER down.
# Each goes out once in an outage. An outage lasts until STEADY seconds up, a deliberate stop or a hold; a start that dies
# again belongs to it, and down_total adds up its times down. told_NAME is how often the alert was tried. It is saved before
# the alert goes out, so a run that is cut off does not repeat it. A command that failed or gave no answer in NOTIFY_MAX
# seconds sets again_NAME, the time of the next try; if only the answer was lost, the same alert arrives again.
#
# A window stays until somebody closes it or WINDOW_MAX is over, and nothing waits for that. A new one takes the place of the
# one before. It may still be there when the service is back, so it says what was seen and when.
#
# When the state cannot be saved, see by_the_clock.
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
UNKNOWN_AFTER=600 # seconds without an answer from launchd and without a process before the alert
BACK_AFTER=1800   # seconds; a longer outage is told to the phone when the service is back
NOTIFY_MAX=60     # seconds for one push; the gateway gives up by itself before that
WINDOW_WAIT=10    # seconds in which a window that cannot be shown fails; after that it counts as shown
WINDOW_MAX=259200 # seconds; three days, then a window that nobody closed goes away
AGAIN_AFTER=(120 600 3600) # seconds from a failed alert to the next try; after the last one it is given up
AGAIN_MAX=3600    # the longest of these
TEST_WAIT=300     # seconds to wait for the test alerts: cron's next minute, and four alerts that take their longest
NO_ANSWER=252     # exit codes that launchctl does not use
NO_FILE=250
IS_LINK=251
CALL_MAX=20       # seconds for one launchctl call
LOAD_MAX=10       # seconds to keep trying to load a job that was just unloaded; a whole run stays under LOCK_WAIT
LOCK_WAIT=150     # seconds that hold and the others wait for the run at work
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
dir="$root$STATE"

now() { if [ -n "$fixed_now" ]; then echo "$fixed_now"; else date +%s; fi; }

# Replaces a file in one step, so that a reader or a power cut never sees half of it.
# Until it is whole, only root reads the new one.
put() { rm -f "$1.new" && (umask 077; cat > "$1.new") && chmod "${2:-0644}" "$1.new" && mv -f "$1.new" "$1"; }

# Takes the one lock, waiting $1 seconds. The kernel gives it back however this process ends.
# 1: another run has it. 2: there is no lock to take, since STATE cannot be written.
take_lock() {
  mkdir -p "$dir" || return 2
  umask 077
  if ! exec 9> "$dir/lock"; then umask 022; return 2; fi
  umask 022
  lockf -s -t "$1" 9 || return 1
}

# Whether child $1 ends within $2 seconds.
ends_within() {
  local ticks=0
  while kill -0 "$1" 2>/dev/null; do
    [ "$ticks" -lt $(($2 * 10)) ] || return 1
    sleep 0.1
    ticks=$((ticks + 1))
  done
}
# Runs a command for CALL_MAX seconds at most; one that hangs is killed and counts as "no answer" (NO_ANSWER).
# It gets a process group of its own, so that the command behind a sudo is killed too: sudo hands on no signal that comes
# from its own group, and one that lives on could load the service after the lock is free.
bounded() {
  local pid
  set -m
  "$@" 9>&- &
  pid=$!
  set +m
  if ! ends_within "$pid" "$CALL_MAX"; then
    kill -9 -- "-$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
    return "$NO_ANSWER"
  fi
  wait "$pid"
}
# Runs $2... as the user with the number $1, inside that user's login session: root opens none of their files.
as_user() {
  local who="$1"
  shift
  bounded launchctl asuser "$who" /usr/bin/sudo -n -H -u "#$who" "$@" < /dev/null > /dev/null 2>&1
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
ask_launchd() {
  local out code=0 off words
  look=unknown pid=0 exit_code="-"
  off="$(disabled_in "gui/$uid")"
  if [ "$off" = no-domain ]; then
    # The user may still have a domain without a login, and it has the same list.
    case "$(disabled_in "user/$uid")" in
      yes) look=stopped ;;
      no) look=no-session ;;
      # No answer: a service that was stopped on purpose still is.
      *) if [ "$before" = stopped ]; then look=stopped; else look=no-session; fi ;;
    esac
    return
  fi
  case "$off" in
    yes) look=stopped; return ;;
    no) ;;
    *) if [ "$before" = stopped ]; then look=stopped; fi; return ;;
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

# The same, but where launchd's answer is unknown the process table says more: unknown-alive (with its pid) or unknown-gone.
look_at_service() {
  local found code=0
  ask_launchd
  [ "$look" = unknown ] || return 0
  # The oldest, since an alert on its way is a short pbl-gateway too. Seen alone, it only starts the ten minutes anew: the
  # alert it carries has been counted.
  found="$(bounded pgrep -o -x -U "$uid" pbl-gateway 2>/dev/null)" || code=$?
  case "$code $found" in
    '0 '|'0 '*[!0-9]*) ;;
    '0 '*) look=unknown-alive pid="$found" ;;
    '1 ') look=unknown-gone ;;
  esac
}

# ---- what the last run knew -----------------------------------------------
# Everything in the file state, as variables of the same names. Only these names are set, a line that does not have the
# expected shape counts as absent, and a file of an older keeper has fewer of them.
remember() {
  local name value
  state="" exit_code="-" pid=0 since=0 up_since=0
  start_afresh
  [ -f "$dir/state" ] || return 0
  while IFS='=' read -r name value; do
    if [ "$name" = gone ]; then name=down_total; fi # its name before #195
    case "$name" in
      state|exit)
        case "$value" in ''|*[!A-Za-z0-9_-]*) continue ;; esac
        if [ "$name" = state ]; then state="$value"; else exit_code="$value"; fi
        ;;
      since|pid|up_since|down_since|fails|next|down_total|told_mac|told_login|told_phone|told_back|\
      again_mac|again_login|again_phone|again_back)
        case "$value" in ''|*[!0-9]*) continue ;; esac
        if [ "${#value}" -le 12 ]; then printf -v "$name" %s $((10#$value)); fi
        ;;
    esac
  done < "$dir/state"
}

# Fails unless the file then says exactly this.
save() {
  local text
  text="$(printf '%s\n' "state=$state" "since=$since" "exit=$exit_code" "pid=$pid" "up_since=$up_since" \
    "down_since=$down_since" "fails=$fails" "next=$next" "down_total=$down_total" \
    "told_mac=$told_mac" "told_login=$told_login" "told_phone=$told_phone" "told_back=$told_back" \
    "again_mac=$again_mac" "again_login=$again_login" "again_phone=$again_phone" "again_back=$again_back")"
  printf '%s\n' "$text" | put "$dir/state" && [ "$(< "$dir/state")" = "$text" ]
}

end_outage() {
  fails=0 next=0 down_since=0 down_total=0
  told_mac=0 told_login=0 told_phone=0 again_mac=0 again_login=0 again_phone=0
}
# After a deliberate stop or a hold there is also nothing left to say about the outage before it.
start_afresh() { end_outage; told_back=0 again_back=0; }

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

# Loads the job from the file that launchd reads at login. The same words in a file of root's elsewhere are refused with 5
# (#200). The file and its folder are the service user's, who could put a link there: so that user looks and loads, not root.
# With "check" it only looks.
load_service() {
  # shellcheck disable=SC2016 # for the inner shell
  as_user "$uid" /bin/sh -c '
    plist="$HOME/Library/LaunchAgents/$1.plist"
    [ ! -L "$plist" ] || exit "$3"
    [ -f "$plist" ] || exit "$4"
    [ "$5" != check ] || exit 0
    exec launchctl bootstrap "$2" "$plist"' sh "$LABEL" "gui/$uid" "$IS_LINK" "$NO_FILE" "${1:-}"
}
# Whether a job that is unloaded could be loaded again. If not it stays, with the port that launchd holds for it.
can_reload() {
  local code=0
  load_service check || code=$?
  note_failure bootstrap "$code"
  [ "$code" -eq 0 ]
}

# Keeps for the log that launchctl command $1 failed with exit code $2, if it did.
note_failure() {
  local code="$2"
  case "$code" in
    0) return ;;
    "$NO_ANSWER") code=no-answer ;;
    "$NO_FILE") code=no-file ;;
    "$IS_LINK") code="link" ;;
  esac
  failures="$failures $1-failed:$code"
}
log_failures() {
  local one
  for one in $failures; do write_log "${one%:*} code=${one#*:}"; done
}

start_service() {
  local code=0
  failures=""
  if [ "$look" = absent ]; then
    action=bootstrap
    load_service || code=$?
    note_failure bootstrap "$code"
  elif [ $((fails % 2)) -eq 0 ] && can_reload; then
    # Every second time. After its binary is replaced, a job that stays loaded may never spawn again
    # (OS_REASON_CODESIGNING), and a port that was taken when it was loaded stays missing. Loading it anew mends both.
    action=reload
    bounded launchctl bootout "gui/$uid/$LABEL" || code=$?
    note_failure bootout "$code"
    # bootout may return before launchd is done, and a load before that fails.
    local deadline=$((SECONDS + LOAD_MAX))
    while :; do
      code=0
      load_service || code=$?
      if [ "$code" -eq 0 ]; then break; fi
      if [ "$SECONDS" -ge "$deadline" ]; then
        note_failure bootstrap "$code"
        # No job means that launchd does not hold the port either, so the next run tries once more. After that the
        # interval goes on as before.
        next=$((t + 60))
        return
      fi
      sleep 1
    done
  elif [ "$look" = idle ]; then
    action=kickstart
    bounded launchctl kickstart "gui/$uid/$LABEL" || code=$?
    note_failure kickstart "$code"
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

# Window $2 (mac, login or test) for the user $1 at the screen. Fails when it cannot be shown; does not wait for an answer.
notify_mac() {
  local what=service seen text pid
  seen="$(date '+%-m월 %-d일 %H:%M')에 보니"
  case "$2" in
    mac) text="$seen 서비스가 제대로 돌지 않았습니다. 그 뒤에 되살아났을 수 있습니다. 런북 7절 「서비스가 꺼졌을 때」에서 지금 상태를 확인해 주세요." ;;
    login) text="$seen 서비스 사용자가 로그인되어 있지 않아 서비스가 꺼져 있었습니다. 아직 로그인하지 않았으면 로그인해 주세요." ;;
    test) what=test text="시험 알림입니다. 확인을 누르면 닫힙니다." ;;
  esac
  # The first line of its script, a comment, tells it from every other process. A test does not close a real one.
  bounded pkill -f "^/usr/bin/osascript -e -- pbl-keeper $what " > /dev/null 2>&1
  # Not through bounded, which would end it. It has none of this script's files open, the lock least of all.
  launchctl asuser "$1" /usr/bin/sudo -n -H -u "#$1" /usr/bin/osascript -e "-- pbl-keeper $what" \
    -e "display alert \"Portfolio Backtest Lab\" message \"$text\" buttons {\"확인\"} default button 1 giving up after $WINDOW_MAX" < /dev/null > /dev/null 2>&1 9>&- &
  pid=$!
  if ends_within "$pid" "$WINDOW_WAIT"; then wait "$pid"; fi
}
# An older binary refuses the argument and does nothing.
notify_phone() {
  local CALL_MAX=$NOTIFY_MAX
  as_user "$uid" "$lib/pbl-gateway" --notify "$1"
}

# Whether alert $1 may go out: it has not in this outage, or it failed and the time for the next try has come. The slack
# and the limit are those of next.
due() {
  local told="told_$1" again="again_$1"
  if [ "${!told}" -eq 0 ]; then return 0; fi
  [ "${!again}" -gt 0 ] && { [ "${!again}" -le $((t + 10)) ] || [ "${!again}" -gt $((t + AGAIN_MAX)) ]; }
}
# Sets try, the number of this one.
count_try() {
  local told="told_$1"
  try=$((${!told} + 1))
  printf -v "told_$1" %s "$try"
  printf -v "again_$1" %s 0
}
# Try $2 of alert $1 did not arrive. The state is read anew, since other runs were free to change it meanwhile: a try that it
# no longer has belongs to an outage that is over. Not after an uninstall.
alert_failed() {
  local name="$1" try="$2" told="told_$1" wait
  [ -d "$dir" ] || return 0
  take_lock "$LOCK_WAIT" || return 0
  remember
  write_log "$3-failed"
  wait="${AGAIN_AFTER[$((try - 1))]:-}"
  if [ "${!told}" -eq "$try" ] && [ -n "$wait" ]; then
    printf -v "again_$name" %s $(($(now) + wait))
    save
  fi
  exec 9>&-
}

# The time of a request for test alerts, once. An old one is of a test that was cut off.
take_test_request() {
  local asked
  asked="$(cat "$dir/test-asked" 2>/dev/null)" || return 0
  rm -f "$dir/test-asked" || return 0
  case "$asked" in ''|*[!0-9]*) return 0 ;; esac
  if [ "${#asked}" -le 12 ] && [ "$asked" -le $((t + 60)) ] && [ "$asked" -gt $((t - TEST_WAIT)) ]; then echo "$asked"; fi
}
# The same way as the real alerts, but not counted. The push is the one that is true after an upgrade
# (not for a service that is stopped; ops/upgrade.sh says that it is a test).
send_test_alerts() {
  local mac=nobody phone=failed screen
  if screen="$(screen_user)"; then
    mac=failed
    if notify_mac "$screen" test; then mac=sent; fi
  fi
  if notify_phone service_back; then phone=sent; fi
  if [ ! -d "$dir" ]; then return 0; fi
  echo "$1 mac=$mac phone=$phone" | put "$dir/test-result"
  take_lock "$LOCK_WAIT" || return 0
  write_log "test-mac-$mac"
  write_log "test-phone-$phone"
  exec 9>&-
}

# Without a state that can be saved (a full disk), a start or an alert would come back every minute. Then only the clock
# counts: in the first minute of an hour one start, whatever came of the earlier ones, and one alert.
by_the_clock() {
  local screen mac="" phone=""
  [ $((t / 60 % 60)) -eq 0 ] || return 0
  look_at_service
  case "$look" in
    # The hours take the place of the count, so every second start is a fresh load.
    absent|idle|starting) fails=$((t / 3600)); start_service; mac=mac phone=service_down ;;
    unknown-gone) mac=mac phone=service_down ;;
    no-session) mac=login ;;
  esac
  if [ -n "$failures" ]; then state=down; log_failures 2>/dev/null; fi
  exec 9>&-
  if [ -n "$mac" ] && screen="$(screen_user)"; then notify_mac "$screen" "$mac"; fi
  if [ -n "$phone" ]; then notify_phone "$phone"; fi
}

# What is in state, and what a look finds out. Not local to run, since most functions above read or set them.
state="" exit_code="-" look="" uid="" t=0 action=none failures="" try=0
since=0 pid=0 up_since=0 down_since=0 fails=0 next=0 down_total=0
told_mac=0 told_login=0 told_phone=0 told_back=0 again_mac=0 again_login=0 again_phone=0 again_back=0

# Whether the state has been the same, and the service down, for $1 seconds. A hold starts the second one anew.
lasted() { [ "$down_since" -gt 0 ] && [ $((t - since)) -ge "$1" ] && [ $((t - down_since)) -ge "$1" ]; }

run() {
  local before before_pid locked=0 crashed="" outage trouble=""
  local screen="" mac="" phone="" kind="" mac_try=0 phone_try=0 test_asked=""
  uid="$(id -u "$1" 2>/dev/null)" || die "no such user"
  # The service is never root's or a system account's.
  case "$uid" in ''|*[!0-9]*) die "no such user" ;; esac
  [ "$uid" -ge 500 ] || die "not a normal user"
  # After an uninstall nothing comes back, not even through a run that had already begun.
  if [ ! -d "$dir" ] && ! grep -qsF "$LIB/pbl-keeper.sh" "$crontab"; then exit 0; fi
  take_lock 0 || locked=$?
  # Taken: another run is at work and does what this one would.
  if [ "$locked" -eq 1 ]; then exit 0; fi
  t="$(now)"
  if held; then
    if [ -e "$dir/state" ]; then touch "$dir/state"; fi
    exit 0
  fi

  remember
  before="$state" before_pid="$pid"
  # Saved as it was, to know before anything is done whether it can be.
  if [ "$locked" -ne 0 ] || ! save; then
    by_the_clock
    die "could not write the state"
  fi
  # Only a clock that was set back since explains these.
  if [ "$since" -gt "$t" ]; then since="$t"; fi
  if [ "$down_since" -gt "$t" ]; then down_since="$t"; fi

  look_at_service
  state="$look"
  case "$look" in
    up|unknown-alive)
      # Another process than at the last look: it crashed and launchd was faster than this script. A clean end, a kill from
      # outside (kickstart -k), a job loaded anew and an exit code that is not known ("-") are no failures.
      if [ "$before_pid" -gt 0 ] && [ "$before_pid" != "$pid" ]; then
        case "$exit_code" in 0|-|signal-9|signal-15) ;; *) fails=$((fails + 1)) crashed=1 ;; esac
      fi
      if [ "$before_pid" != "$pid" ] || [ "$up_since" -eq 0 ] || [ "$up_since" -gt "$t" ]; then up_since="$t"; fi
      if [ "$down_since" -gt 0 ]; then
        outage=$((t - down_since)) down_since=0
        down_total=$((down_total + outage))
      fi
      if [ $((t - up_since)) -ge "$STEADY" ]; then
        if [ "$down_total" -gt "$BACK_AFTER" ]; then told_back=0 again_back=0 kind=service_back; fi
        end_outage
        # The outage is over, but the word of it did not arrive.
        if [ "$told_back" -gt 0 ] && due back; then kind=service_back; fi
      fi
      ;;
    stopped) up_since=0; start_afresh ;;
    no-session) up_since=0 fails=0 next=0; [ "$down_since" -gt 0 ] || down_since="$t" ;;
    unknown-gone) up_since=0; [ "$down_since" -gt 0 ] || down_since="$t" ;;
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
        save || die "could not write the state"
        start_service
      fi
      ;;
  esac
  case "$look" in unknown-*) state=unknown ;; esac
  if [ "$state" != "$before" ]; then since="$t"; fi

  if [ "$state" = failing ]; then trouble=mac; fi
  if [ -n "$crashed" ] && [ "$fails" -ge "$FAILING" ]; then trouble=mac; fi
  if [ "$look" = unknown-gone ] && lasted "$UNKNOWN_AFTER"; then trouble=mac; fi
  if [ "$state" = no-session ] && lasted "$NOSESSION_AFTER"; then trouble=login; fi
  # Without anyone at the screen the Mac alert waits. Without a login there is no Keychain, so the phone waits until then.
  if [ -n "$trouble" ] && due "$trouble" && screen="$(screen_user)"; then
    mac="$trouble"
    count_try "$mac"
    mac_try="$try"
  fi
  if [ "$trouble" = mac ] && due phone; then
    phone=phone kind=service_down
  elif [ -n "$kind" ]; then
    phone=back
  fi
  if [ -n "$phone" ]; then
    count_try "$phone"
    phone_try="$try"
  fi

  if [ "$state" != "$before" ]; then
    write_log "$action"
  elif [ "$state" = up ] && [ "$before_pid" != "$pid" ]; then
    write_log new-process # launchd or the owner restarted it between two looks
  fi
  log_failures
  if [ -n "$mac" ]; then write_log "notify-$mac"; fi
  if [ -n "$phone" ]; then write_log "notify-$kind"; fi
  # Not saved means not remembered: better no alert than one every minute.
  save || die "could not write the state"
  test_asked="$(take_test_request)"
  # Nothing waits for an alert: not the next run and not an upgrade.
  exec 9>&-
  if [ -n "$mac" ]; then notify_mac "$screen" "$mac" || alert_failed "$mac" "$mac_try" "notify-$mac"; fi
  if [ -n "$phone" ]; then notify_phone "$kind" || alert_failed "$phone" "$phone_try" "notify-$kind"; fi
  if [ -n "$test_asked" ]; then send_test_alerts "$test_asked"; fi
  # An alert that did not arrive is not the keeper's failure.
  return 0
}

# What an upgrade keeps down is not counted or told. Called with the lock.
forget() {
  if [ -e "$dir/state" ]; then remember; start_afresh; save; fi
}

hold() {
  take_lock "$LOCK_WAIT" || die "another run did not end, or there is no lock"
  echo $(($(now) + HOLD_MAX)) | put "$dir/hold" || die "could not write the hold"
  forget
}

release() {
  take_lock "$LOCK_WAIT" || die "another run did not end, or there is no lock"
  rm -f "$dir/hold" || die "could not remove the hold"
  forget
}

# Sends nothing itself: from a Terminal, neither the Keychain nor the screen would be asked as cron asks them.
test_alerts() {
  local asked waited=0 told=""
  take_lock "$LOCK_WAIT" || die "another run did not end, or there is no lock"
  asked="$(now)"
  trap 'rm -f "$dir/test-asked"; exit 1' INT TERM HUP
  rm -f "$dir/test-result"
  echo "$asked" | put "$dir/test-asked" || die "could not write the request"
  exec 9>&-
  while [ "$waited" -lt "$TEST_WAIT" ]; do
    told="$(cat "$dir/test-result" 2>/dev/null)"
    if [ "${told%% *}" = "$asked" ]; then
      echo "${told#* }"
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  rm -f "$dir/test-asked"
  die "no answer from the run that cron starts"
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
is_our_line() {
  awk -v ours="$LIB/pbl-keeper.sh" -v want="$1" '
    {
      prefix = "* * * * * root /usr/bin/env -i /bin/bash -p " ours " run "
      hit = 0
      if (substr($0, 1, length(prefix)) == prefix) {
        rest = substr($0, length(prefix) + 1)
        sp = index(rest, " ")
        if (sp > 1 && substr(rest, 1, sp - 1) ~ /^[a-z0-9_-]+$/ && substr(rest, sp) ~ /^ >\/dev\/null 2>&1[ \t]*$/) hit = 1
      }
      if (hit == want) print
    }' "$crontab"
}
our_lines() { is_our_line 1; }
other_lines() { if [ -e "$crontab" ]; then is_our_line 0; fi; }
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
    take_lock "$LOCK_WAIT" || die "another run did not end, or there is no lock; $STATE is still there"
    rm -rf "$dir"
  fi
}

main() {
  case "${1:-} $#" in
    'run 2') run "$2" ;;
    'hold 1') hold ;;
    'release 1') release ;;
    'test-alerts 1') test_alerts ;;
    'install 2') install_line "$2" ;;
    'uninstall 1') uninstall_line ;;
    *) sed -n '5,10s/^# *//p' "${BASH_SOURCE[0]}" >&2; exit 2 ;;
  esac
}
# On one line: an installation replaces this file while it may be running.
main "$@"; exit
