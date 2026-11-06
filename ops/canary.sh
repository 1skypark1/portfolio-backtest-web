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

# ---- 2. the gateway listens on loopback only -------------------------------
listeners="$(netstat -an 2>/dev/null | awk -v p="$port" '$1 ~ /^tcp/ && $NF=="LISTEN" { n=split($4, a, "."); if (a[n]==p) print $4 }')"
if [ -z "$listeners" ]; then
  skip "nothing is listening on the port; start the service first"
else
  bad=0
  while IFS= read -r addr; do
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

  # a connection to each of this Mac's own non-loopback addresses must be refused (LAN and tailnet addresses included)
  tried=0
  open=0
  for ip in $(ifconfig 2>/dev/null | awk '$1=="inet" && $2 !~ /^127\./ {print $2}'); do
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
      if printf '%s\n' "$serve_json" | grep '"Proxy"' | grep -vq -e "\"http://127.0.0.1:$port\"" -e "\"http://localhost:$port\""; then
        fail "a Serve entry proxies somewhere other than the gateway port on loopback"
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
echo "NOTE  not covered here: tailnet-outside refusal (check on the phone with Tailscale off, runbook 4.7) and Keychain access from this account"

echo "----"
if [ "$fails" -eq 0 ]; then
  echo "no FAIL (read the SKIP lines before treating this as complete)"
  exit 0
fi
echo "$fails FAIL"
exit 1
