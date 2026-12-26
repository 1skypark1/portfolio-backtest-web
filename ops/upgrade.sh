#!/bin/bash
# Installs a release over the running one, in one command. Run by the owner in a separate Terminal.app window, from the
# original checkout on develop (docs/m6/runbook.md section 6-1). A first installation still follows section 3.
#
#   ops/upgrade.sh <tag> [--service-user NAME] [--settings-checked]
#
# It builds the tag, runs ops/install.sh, restarts the service, checks the result and goes back to develop. A service
# that was already down is not an error. It always ends with one line that says whether it worked and one block to hand
# to the agent, which is also on the clipboard and in .runtime/upgrade/result.txt. The block has no account data and no
# address; everything the tools print goes to the log beside it.
# Exit status: 0 = installed and healthy, 1 = not finished, 3 = installed, but trading is halted or the ledger needs a look.
# It never resumes a halt, touches the ledger or writes settings.json.
# The log and the temp files are this account's own (SC2024); helpers run through wait_until and traps (SC2329, SC2317);
# the node program is meant literally (SC2016).
# shellcheck disable=SC2024,SC2329,SC2317,SC2016
set -uo pipefail

LABEL="local.pbl.gateway"
LIB="${PBL_UPGRADE_LIB:-/usr/local/lib/pbl}" # test only
TRIES="${PBL_UPGRADE_TRIES:-30}"             # test only: seconds to wait for the service
tag=""
svc="pblsvc"
settings_checked=0
root=""
out=""
log=/dev/null
tmp=""
step="시작 전"
installed="그대로입니다(바꾼 것 없음)"
service="건드리지 않았습니다"
was_down=0
moved=0
finished=0
facts=""

now() { date '+%Y-%m-%d %H:%M:%S'; }

begin() {
  step="$1"
  printf '\n[%s] %s\n' "$1" "$2"
  printf '\n=== %s %s %s\n' "$(now)" "$1" "$2" >> "$log"
}
ok() { printf '      완료: %s\n' "$1"; }

# finish CODE HEADLINE NEXT: the only way out. Goes back to develop first, so the block can say if that failed.
finish() {
  local code="$1" headline="$2" next="$3" block copied="" back=""
  finished=1
  trap '' INT TERM HUP
  if [ "$moved" -eq 1 ] && ! git -C "$root" switch -q --no-overwrite-ignore develop >> "$log" 2>&1; then
    back="원본 폴더: develop으로 돌아가지 못했습니다. 에이전트에게 알려 주세요."
  fi
  sudo -k 2>/dev/null
  [ -z "$tmp" ] || rm -rf "$tmp"
  block="===== 여기부터 복사 =====
결과: $headline
태그: ${tag:-없음}
멈춘 단계: $([ "$code" -eq 1 ] && echo "$step" || echo 없음)
설치된 앱: $installed
서비스: $service"
  [ -z "$facts" ] || block="$block
$facts"
  [ -z "$back" ] || block="$block
$back"
  block="$block
시각: $(now)
===== 여기까지 복사 ====="
  if [ -n "$out" ]; then printf '%s\n' "$block" > "$out/result.txt"; fi
  if printf '%s\n' "$block" | pbcopy 2>/dev/null; then copied=1; fi
  printf '\n%s\n\n' "$block"
  case "$code" in
    0) printf '✅ %s\n' "$headline" ;;
    3) printf '⚠️  %s\n' "$headline" ;;
    *) printf '❌ %s\n' "$headline" ;;
  esac
  printf '다음에 할 일: %s\n' "$next"
  if [ -n "$copied" ]; then
    printf '위 내용은 이미 클립보드에 복사했습니다. 대화창에 붙여 넣기만 하면 됩니다.\n'
  else
    printf '자동 복사가 되지 않았습니다. 위의 "여기부터"와 "여기까지" 사이를 직접 복사해 주세요.\n'
  fi
  exit "$code"
}
fail() { finish 1 "설치를 끝내지 못했습니다: $1" "${2:-여기서 멈추고 복사된 내용을 에이전트에게 붙여 넣으세요.}"; }
cut_off() { fail "중간에 끊겼습니다"; }
at_exit() { [ "$finished" -eq 1 ] || fail "예상하지 못한 곳에서 끝났습니다"; }

quiet() { "$@" >> "$log" 2>&1 < /dev/null; }
loaded() { sudo launchctl print "gui/$uid/$LABEL" >> "$log" 2>&1; }

wait_until() { # wait_until SECONDS COMMAND...
  local n="$1"
  shift
  while ! "$@"; do
    n=$((n - 1))
    [ "$n" -gt 0 ] || return 1
    sleep 1
  done
}
not_loaded() { ! loaded; }
start_service() { sudo launchctl bootstrap "gui/$uid" "$plist" >> "$log" 2>&1 || loaded; }
read_status() {
  sudo -u "$svc" -H "$LIB/pbl" status --redacted > "$tmp/status" 2>> "$log" && [ -s "$tmp/status" ]
}
serve_origin() {
  local cli
  for cli in tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
    command -v "$cli" >/dev/null 2>&1 || continue
    "$cli" serve status 2>> "$log" | grep -oE 'https://[a-z0-9.-]+\.ts\.net' | head -n 1
    return
  done
}
status_facts() { # prints "good" or "look", then the lines of the block
  node -e '
    const s = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    const l = s.ledger ?? {}
    const good = s.halted === false && l.chainOk === true && l.reconcileOk !== false
    const kst = (t) => (t ? new Date(t).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }) + " (한국 시간)" : "없음")
    console.log(good ? "good" : "look")
    console.log(`거래 정지: ${s.halted === false ? "아님" : "정지됨"}${(s.haltCodes ?? []).length ? ` (${s.haltCodes.join(", ")})` : ""}`)
    console.log(`장부: ${l.chainOk === true ? "정상" : "확인 필요"} · 대사: ${l.reconcileOk === true ? "이상 없음" : l.reconcileOk === false ? "이상 있음" : "아직 없음"}`)
    console.log(`마지막 점검: ${kst(s.lastSnapshotAt)}`)
    console.log(`다음 점검: ${kst(s.nextCheckAt)}`)
  ' "$tmp/status" 2>> "$log"
}

main() {
  local here answer origin lines verified
  while [ $# -gt 0 ]; do
    case "$1" in
      --service-user) [ $# -ge 2 ] || { echo "upgrade: --service-user needs a value" >&2; exit 2; }; svc="$2"; shift 2 ;;
      --settings-checked) settings_checked=1; shift ;;
      -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
      -*) echo "upgrade: unknown option $1" >&2; exit 2 ;;
      *) [ -z "$tag" ] || { echo "upgrade: one tag only" >&2; exit 2; }; tag="$1"; shift ;;
    esac
  done
  [ -n "$tag" ] || { echo "usage: ops/upgrade.sh <tag> [--service-user NAME] [--settings-checked]" >&2; exit 2; }
  case "$svc" in ''|*[!a-z0-9_-]*) echo "upgrade: bad service user name" >&2; exit 2 ;; esac

  trap cut_off INT TERM HUP
  trap at_exit EXIT
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  root="$(git -C "$here" worktree list --porcelain | sed -n '1s/^worktree //p')"
  [ "$root" = "$(cd "$here/.." && pwd -P)" ] || fail "원본 체크아웃이 아닌 곳에서 실행했습니다" "원본 폴더(~/Projects/portfolio-backtest-web)에서 다시 실행하세요. 바뀐 것은 없습니다."
  cd "$root" || fail "원본 폴더로 갈 수 없습니다"
  out="$root/.runtime/upgrade"
  mkdir -p "$out" || fail "기록 폴더를 만들 수 없습니다"
  log="$out/log.txt"
  : > "$log"
  tmp="$(mktemp -d)" || fail "임시 폴더를 만들 수 없습니다"
  # Kept from before the checkout: an older tag may not have it, or may have another one.
  cp "$here/verify-install.sh" "$tmp/verify-install.sh" || fail "확인 스크립트가 없습니다"

  begin "1/6 준비" "설치할 수 있는 상태인지 봅니다."
  uid="$(id -u "$svc" 2>/dev/null)" || fail "서비스 사용자 $svc 가 없습니다"
  plist="/Users/$svc/Library/LaunchAgents/$LABEL.plist"
  [ "$("$here/original-checkout.sh" status)" = free ] || fail "다른 작업이 원본 폴더를 쓰고 있습니다" "잠시 뒤 같은 명령을 다시 실행하세요. 바뀐 것은 없습니다."
  [ "$(git branch --show-current)" = develop ] || fail "원본 폴더가 develop에 있지 않습니다"
  [ -z "$(git status --porcelain)" ] || fail "원본 폴더에 커밋하지 않은 변경이 있습니다"
  if ! git rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null; then quiet git fetch origin --tags; fi
  git rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null || fail "태그 $tag 를 찾을 수 없습니다"
  if [ "$settings_checked" -eq 0 ] && ! git show "refs/tags/$tag:ops/settings.example.json" 2>> "$log" | cmp -s - "$LIB/settings.example.json"; then
    fail "이 릴리스는 설정 파일(settings.json)을 먼저 확인해야 합니다" "복사된 내용을 에이전트에게 붙여 넣고 고칠 것을 받으세요. 바뀐 것은 없습니다."
  fi
  ok "설치할 수 있습니다."
  printf '\n%s 을(를) 빌드하고 설치한 뒤 서비스를 다시 시작합니다. 몇 분 걸립니다.\n계속하려면 yes 를 입력하고 Enter: ' "$tag"
  answer=""
  read -r answer || true
  [ "$answer" = yes ] || fail "yes를 입력하지 않아 취소했습니다" "설치하려면 같은 명령을 다시 실행하세요. 바뀐 것은 없습니다."

  begin "2/6 빌드" "$tag 를 빌드합니다. 이 단계가 가장 깁니다."
  moved=1
  quiet git checkout --detach --no-overwrite-ignore "refs/tags/$tag" || fail "태그를 꺼내지 못했습니다"
  # shellcheck source=/dev/null
  command -v cargo >/dev/null 2>&1 || . "$HOME/.cargo/env" 2>> "$log"
  # Cargo keeps an unchanged binary's old time, which install.sh would refuse.
  quiet cargo clean --release --target-dir target -p pbl-gateway -p pbl || fail "옛 빌드를 지우지 못했습니다"
  quiet cargo build --release --locked --target-dir target -p pbl-gateway -p pbl || fail "게이트웨이 빌드가 실패했습니다"
  quiet npm ci || fail "npm 설치가 실패했습니다"
  quiet npm run build || fail "앱 빌드가 실패했습니다"
  ok "빌드했습니다."

  begin "3/6 설치" "Mac 비밀번호를 물으면 입력하세요(화면에는 보이지 않습니다)."
  # Asked for only now, so that no build script runs while sudo is open.
  sudo -v || fail "관리자 비밀번호를 확인하지 못했습니다" "같은 명령을 다시 실행하세요. 설치된 앱은 그대로입니다."
  installed="일부만 바뀌었을 수 있습니다"
  quiet ops/install.sh --service-user "$svc" --yes || fail "설치 스크립트가 실패했습니다"
  installed="$tag"
  ok "파일을 설치했습니다."

  begin "4/6 서비스 재시작" "새 파일로 다시 시작합니다."
  if loaded; then
    service="멈춰 있습니다"
    quiet sudo launchctl bootout "gui/$uid/$LABEL" || true
    wait_until "$TRIES" not_loaded || { service="옛 버전으로 떠 있을 수 있습니다"; fail "서비스를 멈추지 못했습니다"; }
    ok "돌던 서비스를 멈췄습니다."
  else
    was_down=1
    service="멈춰 있습니다(설치 전부터 꺼져 있었음)"
    ok "서비스가 이미 꺼져 있어 멈출 것이 없습니다(오류가 아닙니다)."
  fi
  wait_until 5 start_service || fail "서비스를 시작하지 못했습니다" "여기서 멈추세요. 폰에서 앱을 열지 말고, 복사된 내용을 에이전트에게 붙여 넣으세요."
  service="시작했지만 응답을 확인하지 못했습니다"
  ok "서비스를 시작했습니다."

  begin "5/6 확인" "새 앱이 제대로 응답하는지 봅니다."
  wait_until "$TRIES" read_status || fail "서비스가 상태를 답하지 않습니다"
  origin="$(serve_origin)"
  [ -n "$origin" ] || fail "Tailscale Serve 주소를 찾지 못했습니다"
  verified=0
  bash "$tmp/verify-install.sh" --serve-origin "$origin" --bin-dir "$root/target/release" < "$tmp/status" > "$tmp/verify" 2>&1 || verified=1
  cat "$tmp/verify" >> "$log"
  facts="$(grep -E '^(PASS|FAIL) ' "$tmp/verify")"
  [ "$verified" -eq 0 ] || fail "설치 확인에서 통과하지 못한 항목이 있습니다"
  lines="$(status_facts)" || fail "서비스 상태를 읽지 못했습니다"
  facts="$facts
$(printf '%s\n' "$lines" | sed 1d)"
  service="새 버전으로 실행 중입니다"
  [ "$was_down" -eq 0 ] || service="$service(설치 전에는 꺼져 있었음)"
  ok "네 항목이 모두 PASS입니다."

  begin "6/6 마무리" "원본 폴더를 develop으로 되돌립니다."
  if [ "$(printf '%s\n' "$lines" | sed -n 1p)" != good ]; then
    finish 3 "설치는 성공했습니다. 다만 거래 정지나 장부를 확인해야 합니다." "직접 재개하지 말고 복사된 내용을 에이전트에게 붙여 넣으세요."
  fi
  finish 0 "설치에 성공했습니다." "복사된 내용을 에이전트에게 붙여 넣고, 폰의 앱을 완전히 닫았다가 다시 여세요."
}

# On one line: the checkout replaces this file while it runs, so nothing may be read from it after main starts.
main "$@"; exit
