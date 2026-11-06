#!/bin/bash
# Boundary canary. Run by the owner from the development account (not the service user), then hand only the output to the
# agent. It prints PASS/FAIL/SKIP lines and counts; it never prints paths, addresses, names, or any file content.
#
#   ops/canary.sh --service-user NAME [--port 8787] [--outside URL]
#
#   --outside URL   the app address (kept off the screen). Give it only while Tailscale is disconnected on this Mac, or
#                   from a network outside the tailnet: the connection must fail. Without it that check is skipped.
#
# Exit status: 0 = no FAIL, 1 = at least one FAIL, 2 = bad usage. SKIP is not a pass; read it.
set -u

svc_user=""
port="8787"
outside_url=""
dir_override=""
ts_override="${PBL_CANARY_TAILSCALE:-}"

die() { echo "canary: $*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --service-user) [ $# -ge 2 ] || die "--service-user needs a value"; svc_user="$2"; shift 2 ;;
    --port) [ $# -ge 2 ] || die "--port needs a value"; port="$2"; shift 2 ;;
    --outside) [ $# -ge 2 ] || die "--outside needs a value"; outside_url="$2"; shift 2 ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a value"; dir_override="$2"; shift 2 ;;   # test only
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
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
  if ls "$store" >/dev/null 2>&1; then
    fail "storage folder can be listed from this account"
  else
    pass "storage folder cannot be listed from this account"
  fi
  if cat "$store/settings.json" >/dev/null 2>&1; then
    fail "settings.json can be read from this account"
  else
    pass "settings.json cannot be read from this account"
  fi
  sock="$store/admin.sock"
  if command -v nc >/dev/null 2>&1; then
    if nc -U -w 2 "$sock" </dev/null >/dev/null 2>&1; then
      fail "admin socket accepts a connection from this account"
    else
      pass "admin socket refuses a connection from this account"
    fi
  else
    skip "nc not found; admin socket connection not tried"
  fi
  # A closed folder and a missing one look the same from here; check 2 (a live listener) shows the service is up.
  echo "NOTE  a missing folder also fails these checks; run them with the service running"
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
    if printf '%s\n' "$serve_json" | awk '
        /"AllowFunnel"/ { inblock=1; next }
        inblock && /}/ { inblock=0 }
        inblock && /true/ { found=1 }
        END { exit found ? 0 : 1 }'; then
      fail "Funnel is on for this node"
    else
      pass "Funnel is off"
    fi
    if printf '%s\n' "$serve_json" | grep -q '"Proxy"'; then
      if printf '%s\n' "$serve_json" | grep '"Proxy"' | grep -vq -e "http://127.0.0.1:$port" -e "http://localhost:$port"; then
        fail "a Serve entry proxies somewhere other than the gateway port on loopback"
      else
        pass "every Serve proxy entry points at the gateway port on loopback"
      fi
    else
      skip "no Serve proxy entry found (Serve may not be set up yet)"
    fi
  fi
fi

# ---- 4. outside the tailnet the app is unreachable -------------------------
if [ -z "$outside_url" ]; then
  skip "outside-tailnet check not run (needs --outside URL while Tailscale is disconnected)"
else
  if curl -sS -o /dev/null --max-time 8 "$outside_url" >/dev/null 2>&1; then
    fail "the app answered from outside the tailnet (is Tailscale really disconnected on this Mac?)"
  else
    pass "the app did not answer from outside the tailnet"
  fi
fi

echo "----"
if [ "$fails" -eq 0 ]; then
  echo "no FAIL (read the SKIP lines before treating this as complete)"
  exit 0
fi
echo "$fails FAIL"
exit 1
