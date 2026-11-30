#!/bin/bash
# Verify a gateway installation and its Serve response from the owner's terminal.
#   pblx status --redacted 2>/dev/null | ops/verify-install.sh --serve-origin URL [--bin-dir DIR]
#
# --serve-origin is the owner's HTTPS origin from tailscale serve status.
# --bin-dir defaults to target/release in this checkout, as in ops/install.sh.
# Test only: --test-root DIR prefixes the install path, as in ops/install.sh.
set -euo pipefail

LIB="/usr/local/lib/pbl"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
bin_dir="$REPO_DIR/target/release"
serve_origin=""
test_root=""

fail() { printf 'FAIL  %s\n' "$*" >&2; }
die() { fail "$@"; exit 1; }
pass() { printf 'PASS  %s\n' "$*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --serve-origin) [ -n "${2:-}" ] || die "--serve-origin needs a value"; serve_origin="$2"; shift 2 ;;
    --bin-dir) [ -n "${2:-}" ] || die "--bin-dir needs a value"; bin_dir="$2"; shift 2 ;;
    --test-root) [ -n "${2:-}" ] || die "--test-root needs a value"; test_root="$2"; shift 2 ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) die "unknown argument (see --help)" ;;
  esac
done

serve_origin="${serve_origin%/}"
serve_pattern='^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?\.[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ts\.net$'
[[ "$serve_origin" =~ $serve_pattern ]] || die "service response: provide a Serve HTTPS origin from tailscale serve status"

lib="$LIB"
if [ -n "$test_root" ]; then
  test_root="$(cd -- "$test_root" 2>/dev/null && pwd)" || die "install root: test directory not found"
  lib="$test_root$LIB"
fi

checksum() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ -r "$1" ] || return 1
  { shasum -a 256 < "$1"; } 2>/dev/null
}

for name in pbl-gateway pbl; do
  built="$(checksum "$bin_dir/$name")" || die "binaries: cannot hash build artifact $name"
  installed="$(checksum "$lib/$name")" || die "binaries: cannot hash installed $name"
  [ "$built" = "$installed" ] || die "binaries: installed $name differs from the build"
done
pass "binaries: installed pbl-gateway and pbl match the build (SHA-256)"

if ! { [ -d "$lib/dist" ] && [ -f "$lib/dist/index.html" ] && [ -r "$lib/dist/index.html" ]; }; then
  die "app: installed dist/index.html is missing or unreadable"
fi
pass "app: installed dist/index.html is readable"

# Match only the top-level boolean in the CLI's pretty-printed status object.
# Never read from an interactive terminal or pass through any input text.
status_exit=0
if [ ! -t 0 ] && halted="$(awk '
  NR == 1 && $0 != "{" { exit 1 }
  close_line { exit 1 }
  /^  "halted"[ \t]*:/ { fields++ }
  /^  "halted": true,?$/ { value = "true" }
  /^  "halted": false,?$/ { value = "false" }
  /^}$/ { close_line = NR }
  END {
    if (fields != 1 || value == "" || close_line != NR) exit 1
    print value
  }
' 2>/dev/null)"; then
  pass "service status: halted: $halted"
else
  fail "service status: unavailable or invalid. Pipe the redacted CLI status (see --help)."
  status_exit=1
fi

# Ignore curl config and proxies. Discard headers/body and keep only response metadata.
if ! response="$(curl -q --silent --head --noproxy '*' --connect-timeout 5 --max-time 15 \
  --output /dev/null --write-out '%{http_code} %{content_type}' -- "$serve_origin/" 2>/dev/null)"; then
  die "service response: Serve connection failed (DNS, TLS, connection or timeout)"
fi
case "$response" in
  '200 text/html'|'200 text/html;'*) pass "service response: / HTTP 200 (HTML)" ;;
  '200 '*) die "service response: / HTTP 200 without the expected HTML content type" ;;
  [1-5][0-9][0-9]' '*) die "service response: / HTTP ${response%% *}" ;;
  *) die "service response: no valid HTTP status from Serve" ;;
esac
exit "$status_exit"
