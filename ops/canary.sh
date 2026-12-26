#!/bin/bash
# Boundary canary. Run by the owner from the development account (not the service user), then hand only the output to the
# agent. It prints PASS/FAIL/SKIP lines and counts; it never prints paths, addresses, names, or any file content.
#
#   ops/canary.sh --service-user NAME [--port 8787]
#
# Exit status: 0 = no FAIL, 1 = at least one FAIL, 2 = bad usage. SKIP is not a pass; read it.
set -u

svc_user=""
port="8787"
dir_override=""
ts_override="${PBL_CANARY_TAILSCALE:-}"

die() { echo "canary: $*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --service-user) [ $# -ge 2 ] || die "--service-user needs a value"; svc_user="$2"; shift 2 ;;
    --port) [ $# -ge 2 ] || die "--port needs a value"; port="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; dir_override="$2"; shift 2 ;;   # test only
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) die "unknown argument" ;;
  esac
done
[ -n "$svc_user" ] || die "--service-user NAME is required"
case "$port" in ''|*[!0-9]*) die "--port must be a number" ;; esac

fails=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; fails=$((fails + 1)); }
skip() { echo "SKIP  $1"; }

# ---- 1. service user folder and admin socket are closed to this account ----
if [ -n "$dir_override" ]; then
  store="$dir_override"
else
  home="$(dscl . -read "/Users/$svc_user" NFSHomeDirectory 2>/dev/null | awk '{print $2}')"
  store="$home/Library/Application Support/pbl"
fi
if [ -z "${home:-}${dir_override}" ]; then
  skip "service user not found on this Mac; folder checks not run"
else
  if [ "$(id -un)" = "$svc_user" ]; then
    fail "run this from the development account, not the service user"
  fi
  # Only "Permission denied" counts as closed: a missing folder is not evidence of anything.
  denied() { LC_ALL=C "$@" 2>&1 >/dev/null | grep -q "Permission denied"; }
  readable() { LC_ALL=C "$@" >/dev/null 2>&1; }
  if readable ls "$store"; then
    fail "storage folder can be listed from this account"
  elif denied ls "$store"; then
    pass "storage folder is closed to this account (permission denied)"
  else
    skip "storage folder not found; install first and run this with the service running"
  fi
  if readable cat "$store/settings.json"; then
    fail "settings.json can be read from this account"
  elif denied cat "$store/settings.json"; then
    pass "settings.json is closed to this account (permission denied)"
  else
    skip "settings.json not checked (folder not found)"
  fi
  sock="$store/admin.sock"
  if ! command -v nc >/dev/null 2>&1; then
    skip "nc not found; admin socket connection not tried"
  else
    nc_err="$(LC_ALL=C nc -U -w 2 "$sock" </dev/null 2>&1 >/dev/null)"; nc_rc=$?
    if [ "$nc_rc" -eq 0 ]; then
      fail "admin socket accepts a connection from this account"
    elif printf '%s' "$nc_err" | grep -q "Permission denied"; then
      pass "admin socket refuses this account (permission denied)"
    else
      skip "admin socket not found; start the service first"
    fi
  fi
fi

# ---- 2. the gateway listens on loopback only, on a socket launchd or the service user holds ----
# The commands can be replaced (PBL_CANARY_NETSTAT, PBL_CANARY_LSOF, PBL_CANARY_PS, PBL_CANARY_IFCONFIG) so the tests run this
# section on fixed output on any platform. On the Mac they are the system ones.
netstat_cmd="${PBL_CANARY_NETSTAT:-netstat}"
lsof_cmd="${PBL_CANARY_LSOF:-lsof}"
ps_cmd="${PBL_CANARY_PS:-ps}"
ifconfig_cmd="${PBL_CANARY_IFCONFIG:-ifconfig}"

# One line per TCP listener on the port: "<local address> <pid>", pid "-" when netstat does not show it. macOS 13+ prints a
# `process:pid` column; the name may contain spaces and even ":<digits>", so the column is counted from the end of the line
# (the header says how many columns follow it) and the pid is what follows its last ":". Older versions print `pid` and
# `epid` columns; the header names two columns with two words each ("Local Address", "Foreign Address"), so a data column
# sits two places left of its header word.
listeners="$("$netstat_cmd" -anv -p tcp 2>/dev/null | awk -v p="$port" '
  $1 == "Proto" { for (i = 1; i <= NF; i++) { if ($i == "process:pid") { procpid = 1; after = NF - i } if ($i == "pid") pidcol = i - 2 } next }
  $1 ~ /^tcp/ && $6 == "LISTEN" {
    n = split($4, a, "."); if (a[n] != p) next
    pid = "-"
    if (procpid) { f = $(NF - after); if (f ~ /:[0-9]+$/) { pid = f; sub(/.*:/, "", pid) } }
    else if (pidcol > 6 && $pidcol ~ /^[0-9]+$/) pid = $pidcol
    print $4, pid
  }')"
if [ -z "$listeners" ]; then
  skip "nothing is listening on the port; start the service first"
else
  bad=0
  while read -r addr _; do
    case "$addr" in
      127.0.0.1.*|::1.*|localhost.*) ;;
      *) bad=$((bad + 1)) ;;
    esac
  done <<EOF
$listeners
EOF
  if [ "$bad" -eq 0 ]; then
    pass "the port listens on loopback only"
  else
    fail "the port listens on $bad non-loopback address(es)"
  fi

  # Who holds the port (SEC1). With the plist's socket, launchd (pid 1, root) holds it while the job is loaded and the gateway
  # (the service user) after it starts. Anything else took the port first: a compromise (runbook 7). Owners are "<pid> <user>"
  # lines from netstat + ps, and from lsof, which from this account shows only this account's own processes.
  owners=""
  while read -r _ pid; do
    case "$pid" in ''|-|*[!0-9]*) continue ;; esac
    user="$("$ps_cmd" -o user= -p "$pid" 2>/dev/null | awk 'NR == 1 { print $1 }')"
    [ -n "$user" ] && owners="$owners$pid $user
"
  done <<EOF
$listeners
EOF
  if command -v "$lsof_cmd" >/dev/null 2>&1; then
    owners="$owners$("$lsof_cmd" -nP -iTCP:"$port" -sTCP:LISTEN -F pLn 2>/dev/null | awk -v p="$port" '
      /^p/ { pid = substr($0, 2); login = "" }
      /^L/ { login = substr($0, 2) }
      /^n/ { if (pid != "" && login != "" && $0 ~ (":" p "$")) print pid, login }')"
  fi
  known=0
  foreign=0
  while read -r pid user; do
    if [ -z "$pid" ] || [ -z "${user:-}" ]; then continue; fi
    known=$((known + 1))
    if [ "$pid" = "1" ] && [ "$user" = "root" ]; then
      :
    elif [ "$user" = "$svc_user" ]; then
      :
    else
      foreign=$((foreign + 1))
    fi
  done <<EOF
$owners
EOF
  if [ "$foreign" -gt 0 ]; then
    fail "the port is held by $foreign process(es) of another account; treat it as a compromise (runbook 7)"
  elif [ "$known" -gt 0 ]; then
    pass "the port is held by launchd or the service user only"
  else
    skip "the owner of the listener could not be identified"
  fi

  # a connection to each of this Mac's own non-loopback addresses must be refused (LAN and tailnet addresses included)
  tried=0
  open=0
  for ip in $("$ifconfig_cmd" 2>/dev/null | awk '$1=="inet" && $2 !~ /^127\./ {print $2}'); do
    tried=$((tried + 1))
    if nc -z -w 2 "$ip" "$port" >/dev/null 2>&1; then open=$((open + 1)); fi
  done
  if [ "$tried" -eq 0 ]; then
    skip "no non-loopback address found to try"
  elif [ "$open" -eq 0 ]; then
    pass "the port refuses connections on all $tried non-loopback address(es) of this Mac"
  else
    fail "the port accepts connections on $open of $tried non-loopback address(es)"
  fi
fi

# ---- 3. Funnel is off and Serve points at loopback -------------------------
ts="$ts_override"
if [ -z "$ts" ]; then
  if command -v tailscale >/dev/null 2>&1; then
    ts="tailscale"
  elif [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ]; then
    ts="/Applications/Tailscale.app/Contents/MacOS/Tailscale"
  fi
fi
if [ -z "$ts" ]; then
  skip "tailscale CLI not found; Funnel not checked"
else
  serve_json="$("$ts" serve status --json 2>/dev/null)"
  if [ -z "$serve_json" ]; then
    skip "tailscale serve status gave no output; Funnel not checked"
  else
    serve_host="$(printf '%s\n' "$serve_json" | grep -o '"[A-Za-z0-9.-]*:443"' | head -1 | tr -d '":' | sed 's/443$//')"
    if printf '%s\n' "$serve_json" | tr -d '\n ' | grep -q '"AllowFunnel":{[^}]*true'; then
      fail "Funnel is on for this node"
    else
      pass "Funnel is off"
    fi
    if printf '%s\n' "$serve_json" | grep -q '"Proxy"'; then
      if printf '%s\n' "$serve_json" | grep '"Proxy"' | grep -vq -e "\"http://127.0.0.1:$port\""; then
        # only IPv4 127.0.0.1 is the socket launchd holds; "localhost" may resolve to ::1, which any account can bind
        fail "a Serve entry proxies somewhere other than http://127.0.0.1 on the gateway port"
      else
        pass "every Serve proxy entry points at the gateway port on loopback"
      fi
    else
      skip "no Serve proxy entry found (Serve may not be set up yet)"
    fi
  fi
fi

# ---- 4. an unauthenticated local request gets no data ---------------------
# The gateway checks Host before the session, so send the Serve host (never printed) to reach the session check.
host_args=()
[ -n "${serve_host:-}" ] && host_args=(-H "Host: $serve_host")
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 ${host_args[@]+"${host_args[@]}"} "http://127.0.0.1:$port/api/v1/status" 2>/dev/null)"
case "$code" in
  000|"") skip "no HTTP answer on the loopback port; start the service first" ;;
  401) pass "an unauthenticated request to the API gets 401 (session required)" ;;
  403) skip "the request was stopped by the Host check; the session check was not reached (Serve host unknown)" ;;
  *) fail "an unauthenticated request to the API got HTTP $code instead of 401" ;;
esac

# ---- 5. what root's cron runs is out of this account's reach, and it runs ---
# PBL_CANARY_ROOT puts these paths under a test folder that this account owns.
top="${PBL_CANARY_ROOT:-}"
owner=0
if [ -n "$top" ]; then owner="$(id -u)"; fi
keeper="$top/usr/local/lib/pbl/pbl-keeper.sh"
if [ ! -e "$keeper" ]; then
  skip "the keeper is not installed"
else
  bad=0
  # The same list as in ops/verify-install.sh; a test compares them.
  for path in /usr /usr/local /usr/local/lib /usr/local/lib/pbl /usr/local/lib/pbl/pbl-keeper.sh /usr/local/lib/pbl/pbl-gateway /usr/local/lib/pbl/local.pbl.gateway.plist \
    /private /private/etc /etc/crontab /private/var /private/var/db /var/db/pbl-keeper; do
    if [ -n "$top" ] && [ ! -e "$top$path" ]; then continue; fi
    if [ -z "$(find "$top$path" -maxdepth 0 ! -type l -user "$owner" ! -perm -020 ! -perm -002 2>/dev/null)" ]; then
      bad=$((bad + 1))
    elif [ -z "$top" ] && [ -w "$path" ]; then # an access list can allow what the mode does not
      bad=$((bad + 1))
    fi
  done
  if [ "$bad" -eq 0 ]; then
    pass "only root can change the keeper and what it uses"
  else
    fail "$bad of the keeper's files or folders are missing or can be changed by someone other than root"
  fi
  if [ -n "$(find "$top/var/db/pbl-keeper/state" -mmin -4 2>/dev/null)" ]; then
    pass "the keeper has looked at the service in the last minutes"
  else
    fail "the keeper has not looked at the service in the last minutes: root's cron does not run it, or it cannot save its state (a full disk)"
  fi
fi
echo "NOTE  not covered here: tailnet-outside refusal (check on the phone with Tailscale off, runbook 4.7) and Keychain access from this account"

echo "----"
if [ "$fails" -eq 0 ]; then
  echo "no FAIL (read the SKIP lines before treating this as complete)"
  exit 0
fi
echo "$fails FAIL"
exit 1
