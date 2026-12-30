#!/bin/bash
# Installs a release over the running one, in one command. Run by the owner in a separate Terminal.app window, from the
# original checkout on develop (docs/m6/runbook.md section 6-1). A first installation still follows section 3.
#
#   ops/upgrade.sh <tag> [--service-user NAME] [--settings-checked] [--test-alerts]
#
# It builds and installs the tag with the original checkout locked (ops/original-checkout.sh run-at), stops the service,
# waits until the keeper (ops/pbl-keeper.sh) has started it again, and checks the result. A job that this Terminal loads
# goes away with Terminal, so the script starts the service itself only when the keeper does not, and says so. The keeper
# is held while the files change. A service that was already down is not an error. It always ends with one line that says
# whether it worked and one block to hand to the agent, which is also on the clipboard and in .runtime/upgrade/result.txt.
# The block has no account data and no address; everything the tools print goes to the log beside it.
# Exit status: 0 = installed and healthy, 1 = not finished, 2 = wrong usage, 3 = installed, but something needs a look:
# trading is halted, the ledger, the service belongs to this Terminal, or the owner had disabled it (it stays off then).
# --test-alerts: when everything is installed, one test alert to this Mac and one to the phone, sent by the keeper's next
# run as a real one would be. One that was not sent ends with 3 too, unless the installed keeper is too old to know the test.
# It never resumes a halt, touches the ledger or writes settings.json.
# The log and the temp files are this account's own (SC2024); helpers run through wait_until and traps (SC2329, SC2317);
# the node program is meant literally (SC2016); both processes only append to the log (SC2094).
# shellcheck disable=SC2024,SC2329,SC2317,SC2016,SC2094
set -uo pipefail

LABEL="local.pbl.gateway"
# The owner runs this at a terminal, and there no variable of the session picks what sudo runs. The tests have none.
# shellcheck disable=SC2046
if [ -t 0 ]; then unset $(compgen -v PBL_UPGRADE_); fi
LIB="${PBL_UPGRADE_LIB:-/usr/local/lib/pbl}" # test only
TAILSCALE_APP="${PBL_UPGRADE_TAILSCALE_APP:-/Applications/Tailscale.app/Contents/MacOS/Tailscale}" # test only
CRONTAB="${PBL_UPGRADE_CRONTAB:-/etc/crontab}" # test only
KEEPER_LOG="${PBL_UPGRADE_KEEPER_LOG:-/var/db/pbl-keeper/log}" # test only
TRIES="${PBL_UPGRADE_TRIES:-30}"             # test only: seconds to wait for the service
KEEPER_TRIES="${PBL_UPGRADE_KEEPER_TRIES:-130}" # test only: seconds for the keeper, which looks once a minute
tag=""
svc="pblsvc"
root=""
out=""
log=/dev/null
tmp=""
uid=""
plist=""
step="시작 전"
installed="그대로입니다(바꾼 것 없음)"
untouched="건드리지 않았습니다"
service="$untouched"
finished=0
facts=""
bound="" # why this script started the service itself
refused="" # what the keeper wrote down when it could not start the service
tested=""  # set when both test alerts were sent
testing="" # set while the installation is over and only the test alerts are open
tied="Dock에서 터미널을 종료하지 마세요(그러면 서비스도 꺼집니다)."

now() { date '+%Y-%m-%d %H:%M:%S'; }
busy="다른 작업이나 데이터 업데이트가 원본 폴더를 쓰고 있는 것 같습니다"
later="10분쯤 뒤 같은 명령을 다시 실행하세요. 바뀐 것은 없습니다. 또 나오면 복사된 내용을 에이전트에게 붙여 넣으세요."
stop_here="여기서 멈추고 복사된 내용을 에이전트에게 붙여 넣으세요."

# Shown on fd 3, the owner's screen: the part that runs at the tag has its stdout in the log.
begin() {
  step="$1"
  printf '\n[%s] %s\n' "$1" "$2" >&3
  printf '\n=== %s %s %s\n' "$(now)" "$1" "$2" >> "$log"
}
ok() { printf '      완료: %s\n' "$1" >&3; }
quiet() { "$@" >> "$log" 2>&1 < /dev/null; }

# ---- the part that runs with the tag checked out, in a process of its own ----
# It leaves what it did in files, so the ending is true however this part stops.
note() { printf '%s\n' "$2" > "$tmp/at-$1"; }
stop_at_tag() {
  note why "$1"
  note next "${2:-$stop_here}"
  exit 1
}
begin_at_tag() { note step "$1"; begin "$@"; }
# Both parts use the keeper: the one that is installed, whichever version it is.
keeper_there() { [ -x "$LIB/pbl-keeper.sh" ] && quiet sudo grep -qF /usr/local/lib/pbl/pbl-keeper.sh "$CRONTAB"; }
svc_plist() {
  local home=""
  if command -v dscl >/dev/null 2>&1; then
    home="$(dscl . -read "/Users/$1" NFSHomeDirectory 2>/dev/null | awk '{print $2}')"
  fi
  printf '%s/Library/LaunchAgents/%s.plist\n' "${home:-/Users/$1}" "$LABEL"
}
hold_keeper() { : > "$tmp/at-held"; quiet sudo "$LIB/pbl-keeper.sh" hold; }
release_keeper() { quiet sudo -n "$LIB/pbl-keeper.sh" release && rm -f "$tmp/at-held"; }

at_tag() {
  local port installer=(ops/install.sh)
  tag="$1" svc="$2" tmp="$3" log="$4"
  plist="$(svc_plist "$svc")"

  begin_at_tag "2/6 빌드" "$tag 을(를) 빌드합니다. 이 단계가 가장 깁니다."
  # shellcheck source=/dev/null
  command -v cargo >/dev/null 2>&1 || . "$HOME/.cargo/env"
  # Cargo keeps an unchanged binary's old time, which install.sh would refuse.
  quiet cargo clean --release --target-dir target -p pbl-gateway -p pbl || stop_at_tag "옛 빌드를 지우지 못했습니다"
  quiet cargo build --release --locked --target-dir target -p pbl-gateway -p pbl || stop_at_tag "게이트웨이 빌드가 실패했습니다"
  quiet npm ci || stop_at_tag "npm 설치가 실패했습니다"
  quiet npm run build || stop_at_tag "앱 빌드가 실패했습니다"
  ok "빌드했습니다."

  begin_at_tag "3/6 설치" "Mac 비밀번호를 물으면 입력하세요(입력해도 화면에는 보이지 않습니다)."
  # Asked for only now, so that no build script runs while sudo is open.
  sudo -v 2>&3 || stop_at_tag "관리자 비밀번호를 확인하지 못했습니다" "같은 명령을 다시 실행하세요. 설치된 앱은 그대로입니다."
  # The port stays the one in use: install.sh would set 8787 again.
  port="$(sudo plutil -extract Sockets.Listeners.SockServiceName raw -o - "$plist")"
  case "$port" in ''|*[!0-9]*) stop_at_tag "이미 설치된 서비스를 찾지 못했습니다" "첫 설치라면 런북 3절을 따릅니다. 바뀐 것은 없습니다. 아니면 복사된 내용을 에이전트에게 붙여 넣으세요." ;; esac
  # From here to the restart the keeper starts nothing, so no service runs on a mix of old and new files.
  if keeper_there; then hold_keeper || stop_at_tag "지킴이를 잠시 멈추지 못했습니다" "같은 명령을 다시 실행하세요. 설치된 앱은 그대로입니다. 또 나오면 복사된 내용을 에이전트에게 붙여 넣으세요."; fi
  touch "$tmp/before"
  note installed "일부만 바뀌었을 수 있습니다"
  # A tag from before the keeper is installed by develop's script: its own follows links in the service user's home as
  # root, and does not know the keeper.
  if [ ! -e ops/pbl-keeper.sh ]; then installer=(bash "$tmp/install.sh" --source "$PWD"); fi
  if ! quiet "${installer[@]}" --service-user "$svc" --port "$port" --yes; then
    # Its first change is this binary.
    [ -n "$(find "$LIB/pbl-gateway" -newer "$tmp/before" 2>/dev/null)" ] || rm -f "$tmp/at-installed"
    stop_at_tag "설치 스크립트가 실패했습니다"
  fi
  note installed "$tag"
  ok "파일을 설치했습니다."
}

# Whether run-at could not go back to develop: it then leaves the update lock at pid 1. The branch says nothing, because
# another session's check may already have the checkout on its own commit.
stuck() { [ -n "$root" ] && [ "$(cat "$root/data/.update.lock" 2>/dev/null)" = 1 ]; }

# ---- the ending ---------------------------------------------------------------
# finish CODE HEADLINE NEXT: the only way out.
finish() {
  local code="$1" headline="$2" next="$3" block copied="" stopped="없음" let_go=""
  finished=1
  trap '' INT TERM HUP
  # However this ends, the service does not stay off. If this fails, the hold ends by itself.
  if [ -n "$tmp" ] && [ -e "$tmp/at-held" ]; then let_go=1; release_keeper; fi
  sudo -k 2>/dev/null
  if [ -s "$tmp/at-step" ]; then step="$(cat "$tmp/at-step")"; fi
  if [ -s "$tmp/at-installed" ]; then installed="$(cat "$tmp/at-installed")"; fi
  if [ -n "$let_go" ] && [ "$service" = "$untouched" ]; then service="$untouched(꺼져 있었으면 지킴이가 켭니다)"; fi
  [ "$code" -ne 1 ] || stopped="$step"
  block="===== 여기부터 복사 =====
결과: $headline
태그: $tag
멈춘 단계: $stopped
설치된 앱: $installed
서비스: $service"
  [ -z "$bound" ] || block="$block
터미널에 묶였음: $bound. $tied"
  [ -z "$refused" ] || block="$block
지킴이 기록: $refused"
  [ -z "$facts" ] || block="$block
$facts"
  if stuck; then
    block="$block
원본 폴더: develop이 아닙니다. 되돌려야 합니다."
  fi
  block="$block
시각: $(now)
===== 여기까지 복사 ====="
  # Keep the log in tmp until run-at actually enters at_tag, so a rejected second run never wipes the earlier log.
  if [ -n "$tmp" ] && [ -n "$out" ] && [ -s "$tmp/at-step" ] && [ "$log" != "$out/log.txt" ] && [ -f "$log" ]; then
    cp "$log" "$out/log.txt" 2>/dev/null || true
  fi
  [ -z "$tmp" ] || rm -rf "$tmp"
  if [ -n "$out" ]; then printf '%s\n' "$block" > "$out/result.txt"; fi
  # pbcopy reads bytes by the locale; Korean needs UTF-8.
  if printf '%s\n' "$block" | LC_ALL=en_US.UTF-8 pbcopy 2>/dev/null; then copied=1; fi
  printf '\n%s\n\n' "$block"
  if [ -n "$copied" ]; then
    printf '위 내용은 이미 클립보드에 복사했습니다. 대화창에 붙여 넣기만 하면 됩니다.\n'
  else
    printf '자동 복사가 되지 않았습니다. 위의 "여기부터"와 "여기까지" 사이를 직접 복사해 주세요.\n'
  fi
  printf '다음에 할 일: %s\n\n' "$next"
  case "$code" in
    0) printf '✅ %s\n' "$headline" ;;
    3) printf '⚠️  %s\n' "$headline" ;;
    *) printf '❌ %s\n' "$headline" ;;
  esac
  exit "$code"
}
fail() { finish 1 "설치를 끝내지 못했습니다: $1" "${2:-$stop_here}"; }
cut_off() {
  if [ -n "$testing" ]; then
    facts="${facts:+$facts
}시험 알림: 결과를 보지 못함"
    finish 3 "설치는 성공했습니다. 다만 시험 알림의 결과를 보기 전에 끊겼습니다." "$stop_here"
  fi
  fail "중간에 끊겼습니다"
}
at_exit() { [ "$finished" -eq 1 ] || fail "예상하지 못한 곳에서 끝났습니다"; }
bad_usage() { printf '❌ 시작하지 않았습니다: %s\n사용법: ops/upgrade.sh <태그>\n' "$1" >&2; exit 2; }

# ---- the service --------------------------------------------------------------
wait_until() { # wait_until SECONDS COMMAND...
  local n="$1"
  shift
  while ! "$@"; do
    n=$((n - 1))
    [ "$n" -gt 0 ] || return 1
    sleep 1
  done
}
# The last launchctl command that failed in the keeper's log since $1, and its exit code. Nothing else of the log is shown.
# A keeper from before #200 does not write it.
keeper_failure() {
  local last
  last="$(awk -v since="$1" '$1 >= since && $NF ~ /^code=[a-z0-9-]+$/ && $(NF - 1) ~ /^action=(bootstrap|bootout|kickstart)-failed$/ {
    print substr($(NF - 1), 8), substr($NF, 6) }' "$KEEPER_LOG" 2>> "$log" | tail -n 1)"
  if [ -n "$last" ]; then echo "launchctl ${last%%-failed *} 실패(코드 ${last##* })"; else echo "실패한 명령이 적혀 있지 않음"; fi
}
# 0 = registered with launchd, 113 = launchctl's "could not find service". Anything else says nothing about it.
job() { quiet sudo launchctl print "gui/$uid/$LABEL"; }
gone() { job; [ $? -eq 113 ]; }
start_service() { quiet sudo launchctl bootstrap "gui/$uid" "$plist" || job; }
# The list says "=> disabled" (older macOS: "=> true"). Any other answer is not that.
disabled() {
  sudo launchctl print-disabled "gui/$uid" 2>> "$log" < /dev/null | grep -qE "^[[:space:]]*\"$LABEL\" => (disabled|true)\$"
}
read_status() {
  sudo -u "$svc" -H "$LIB/pbl" status --redacted > "$tmp/status" 2>> "$log" && [ -s "$tmp/status" ]
}
serve_origin() {
  local cli found
  for cli in tailscale "$TAILSCALE_APP"; do
    found="$("$cli" serve status 2>> "$log" | grep -oE 'https://[a-z0-9.-]+\.ts\.net' | head -n 1)"
    if [ -n "$found" ]; then printf '%s\n' "$found"; return; fi
  done
}
# Prints "good" or "look", then the lines of the block. The shape is StatusRedacted (crates/pbl-account/src/admin.rs),
# not the web API's. A field that is missing is never good.
status_facts() {
  node -e '
    const s = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    const good = s.halted === false && s.chainOk === true && (s.reconcileOk === true || s.reconcileOk === null)
    const kst = (t) => (t === null ? "없음" : new Date(t).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }) + " (한국 시간)")
    console.log(good ? "good" : "look")
    console.log(`거래 정지: ${s.halted === false ? "아님" : `정지됨 (${s.haltCodes.join(", ")})`}`)
    console.log(`장부: ${s.chainOk === true ? "정상" : "확인 필요"} · 대사: ${s.reconcileOk === true ? "이상 없음" : s.reconcileOk === null ? "아직 없음" : "이상 있음"}`)
    console.log(`마지막 점검: ${kst(s.lastSnapshotAt)}`)
  ' "$tmp/status" 2>> "$log"
}

# Asks the installed keeper for the test alerts. Sent from here they would prove nothing: it is cron's processes that may be
# refused the service user's Keychain or the screen. Adds one line to the block; fails when one was not sent.
test_alerts() {
  local told code=0 mac phone result
  testing=1
  printf '      시험 알림을 보냅니다. 지킴이가 1~2분 안에 이 Mac에 「시험 알림입니다」, 폰에 「서비스가 꺼졌다가 다시 켜졌습니다」를 한 번씩 보냅니다.\n      (시험이라 지금 서비스의 상태와는 상관이 없습니다. 폰의 앱이 옛 버전이면 「확인할 일이 있습니다」로 보입니다.)\n' >&3
  # Held when this script had to start the service itself.
  if ! keeper_there; then
    result="보내지 못함(지킴이가 설치되어 있지 않음)"
  elif [ -e "$tmp/at-held" ] && ! release_keeper; then
    result="보내지 못함(지킴이를 다시 켜지 못함)"
  else
    told="$(sudo "$LIB/pbl-keeper.sh" test-alerts 2>> "$log" < /dev/null)" || code=$?
    mac="${told%% *}" phone="${told##* }"
    case "$code $mac" in
      '0 mac=sent') mac="보냄" ;;
      '0 mac=nobody') mac="보내지 못함(화면에 로그인한 사용자가 없음)" ;;
      *) mac="보내지 못함" ;;
    esac
    case "$phone" in phone=sent) phone="보냄" ;; *) phone="보내지 못함" ;; esac
    case "$code" in
      0) result="Mac $mac · 폰 $phone" ;;
      2) result="보내지 않음(설치한 지킴이가 시험 알림을 모르는 옛 버전)" ;;
      *) result="보내지 못함(지킴이가 시간 안에 답하지 않음)" ;;
    esac
  fi
  testing=""
  facts="${facts:+$facts
}시험 알림: $result"
  ok "시험 알림: $result"
  if [ "$result" = "Mac 보냄 · 폰 보냄" ]; then tested=1; fi
  [ -n "$tested" ] || [ "$code" -eq 2 ]
}

main() {
  local try_alerts="" untold="" here answer origin lines verdict was_down="" settings_checked=0 code verify_args=() alone="" since off="멈춰 있습니다"
  exec 3>&1
  while [ $# -gt 0 ]; do
    case "$1" in
      --service-user) [ $# -ge 2 ] || bad_usage "--service-user 뒤에 이름이 없습니다."; svc="$2"; shift 2 ;;
      --settings-checked) settings_checked=1; shift ;;
      --test-alerts) try_alerts=1; shift ;;
      -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
      -*) bad_usage "모르는 옵션입니다($1)." ;;
      *) [ -z "$tag" ] || bad_usage "태그는 하나만 적습니다."; tag="$1"; shift ;;
    esac
  done
  [ -n "$tag" ] || bad_usage "설치할 태그가 없습니다."
  case "$svc" in ''|*[!a-z0-9_-]*) bad_usage "서비스 사용자 이름이 잘못됐습니다." ;; esac

  trap cut_off INT TERM HUP
  trap at_exit EXIT
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
  tmp="$(mktemp -d)" || fail "임시 폴더를 만들 수 없습니다"
  begin "1/6 준비" "설치할 수 있는 상태인지 봅니다."
  root="$(git -C "$here" worktree list --porcelain | sed -n '1s/^worktree //p')"
  [ "$root" = "$(cd "$here/.." && pwd -P)" ] || fail "원본 체크아웃이 아닌 곳에서 실행했습니다" "원본 폴더(~/Projects/portfolio-backtest-web)에서 다시 실행하세요. 바뀐 것은 없습니다."
  cd "$root" || fail "원본 폴더로 갈 수 없습니다"
  mkdir -p "$root/.runtime/upgrade" || fail "기록 폴더를 만들 수 없습니다"
  out="$root/.runtime/upgrade"
  log="$tmp/log.txt"
  : > "$log"
  # Copies: the checkout replaces these files, and an older tag may not have them.
  cp "$here/verify-install.sh" "$here/upgrade.sh" "$here/install.sh" "$here/pbl-keeper.sh" "$tmp/" || fail "필요한 스크립트가 없습니다"
  uid="$(id -u "$svc" 2>/dev/null)" || fail "서비스 사용자 $svc 가 없습니다"
  plist="$(svc_plist "$svc")"
  ! stuck || fail "지난번에 원본 폴더가 develop으로 돌아가지 못했습니다"
  [ "$("$here/original-checkout.sh" status)" = free ] || fail "$busy" "$later"
  [ "$(git branch --show-current)" = develop ] || fail "원본 폴더가 develop에 있지 않습니다"
  [ -z "$(git status --porcelain)" ] || fail "원본 폴더에 커밋하지 않은 변경이 있습니다"
  if ! git rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null; then quiet git fetch origin --tags; fi
  git rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null || fail "태그 $tag 을(를) 찾을 수 없습니다"
  if [ "$settings_checked" -eq 0 ] && ! git show "refs/tags/$tag:ops/settings.example.json" 2>> "$log" | cmp -s - "$LIB/settings.example.json"; then
    fail "이 릴리스는 설정 파일(settings.json)을 먼저 확인해야 합니다" "복사된 내용을 에이전트에게 붙여 넣고 고칠 것을 받으세요. 바뀐 것은 없습니다."
  fi
  ok "설치할 수 있습니다."
  printf '\n%s 을(를) 빌드하고 설치한 뒤 서비스를 다시 시작합니다. 몇 분 걸립니다.\n계속하려면 yes 를 입력하고 Enter: ' "$tag"
  answer=""
  read -r answer || true
  [ "$answer" = yes ] || fail "yes를 입력하지 않아 취소했습니다" "설치하려면 같은 명령을 다시 실행하세요. 바뀐 것은 없습니다."

  code=0
  "$here/original-checkout.sh" run-at "refs/tags/$tag" --wait 0 -- bash "$tmp/upgrade.sh" --at-tag "$tag" "$svc" "$tmp" "$log" >> "$log" 2>&1 || code=$?
  [ -s "$tmp/at-step" ] || fail "$busy" "$later"
  mv "$log" "$out/log.txt" && log="$out/log.txt"
  [ ! -s "$tmp/at-why" ] || fail "$(cat "$tmp/at-why")" "$(cat "$tmp/at-next")"
  ! stuck || fail "원본 폴더를 develop으로 되돌리지 못했습니다"
  [ "$code" -eq 0 ] || fail "빌드나 설치가 중간에 끊겼습니다"
  rm -f "$tmp/at-step"

  begin "4/6 서비스 재시작" "새 파일로 다시 시작합니다."
  service="옛 버전으로 떠 있을 수 있습니다"
  # Again, since this tag's install.sh may have just brought the keeper, and so that the time starts anew.
  if keeper_there; then
    hold_keeper || fail "지킴이를 잠시 멈추지 못했습니다"
    off="멈춰 있습니다. 지킴이가 1~2분 안에 켭니다"
  else
    alone="지킴이가 설치되어 있지 않음"
  fi
  job
  case $? in
    0)
      quiet sudo launchctl bootout "gui/$uid/$LABEL"
      wait_until "$TRIES" gone || fail "서비스를 멈추지 못했습니다"
      service="$off"
      ok "돌던 서비스를 멈췄습니다."
      ;;
    113)
      was_down="(설치 전에는 꺼져 있었음)"
      service="$off$was_down"
      ok "서비스가 이미 꺼져 있어 멈출 것이 없습니다(오류가 아닙니다)."
      ;;
    112) # launchctl: no such domain
      service="멈춰 있습니다(서비스 사용자의 로그인 세션이 없음)"
      fail "서비스 사용자 $svc 가 로그인되어 있지 않습니다" "빠른 사용자 전환으로 $svc 에 로그인했다가 돌아온 뒤 같은 명령을 다시 실행하세요."
      ;;
    *) fail "서비스가 떠 있는지 알 수 없습니다" ;;
  esac
  if disabled; then
    service="꺼져 있습니다(launchctl disable로 정지해 둔 서비스라 켜지 않음)"
    if [ -n "$try_alerts" ]; then test_alerts; fi
    finish 3 "설치는 성공했습니다. 서비스는 일부러 정지해 둔 것이라 켜지 않았습니다." "켜려면 런북 6절의 서비스 재개를 하고, 복사된 내용을 에이전트에게 붙여 넣으세요."
  fi
  if [ -z "$alone" ]; then
    printf '      지킴이가 서비스를 켜기를 기다립니다(보통 1분 안, 길면 2분). 그동안 폰에서 앱을 열지 마세요.\n' >&3
    since="$(date '+%Y-%m-%dT%H:%M:%S%z')" # as in the keeper's log
    if ! release_keeper; then
      alone="지킴이를 다시 켜지 못함"
    elif ! wait_until "$KEEPER_TRIES" job; then
      # Held again, so that only one of the two starts the service. It may have done so in this very moment.
      if ! hold_keeper; then
        refused="$(keeper_failure "$since")"
        service="멈춰 있습니다(지킴이가 시간 안에 켜지 못했고, 지킴이를 다시 멈추지도 못함)$was_down"
        fail "지킴이를 다시 멈추지 못해 직접 시작하지 않았습니다" "여기서 멈추세요. 폰에서 앱을 열지 말고, 복사된 내용을 에이전트에게 붙여 넣으세요."
      fi
      if ! job; then
        alone="지킴이가 시간 안에 켜지 못함"
        refused="$(keeper_failure "$since")"
      fi
    fi
  fi
  if [ -n "$alone" ]; then
    # Said before it happens, so that it is true also when this is cut off right after.
    bound="$alone"
    service="시작하는 중이었습니다(확인하지 못함)$was_down"
    if ! wait_until 5 start_service; then
      bound=""
      service="멈춰 있습니다(직접 켜는 것도 실패함)$was_down"
      fail "서비스를 시작하지 못했습니다" "여기서 멈추세요. 폰에서 앱을 열지 말고, 복사된 내용을 에이전트에게 붙여 넣으세요."
    fi
  fi
  service="시작했지만 응답을 확인하지 못했습니다$was_down"
  ok "서비스를 시작했습니다."

  begin "5/6 확인" "새 앱이 제대로 응답하는지 봅니다."
  wait_until "$TRIES" read_status || fail "서비스가 상태를 답하지 않습니다"
  service="새 버전으로 실행 중입니다$was_down"
  lines="$(status_facts)" || fail "서비스 상태를 읽지 못했습니다"
  verdict="${lines%%$'\n'*}"
  facts="${lines#*$'\n'}"
  origin="$(serve_origin)"
  [ -n "$origin" ] || fail "Tailscale Serve 주소를 찾지 못했습니다"
  code=0
  if [ -n "$bound" ]; then verify_args=(--without-keeper); fi
  bash "$tmp/verify-install.sh" --serve-origin "$origin" --bin-dir "$root/target/release" ${verify_args[@]+"${verify_args[@]}"} < "$tmp/status" > "$tmp/verify" 2>&1 || code=$?
  cat "$tmp/verify" >> "$log"
  facts="$(grep -E '^(PASS|FAIL) ' "$tmp/verify")
$facts"
  [ "$code" -eq 0 ] || fail "설치 확인에서 통과하지 못한 항목이 있습니다"
  ok "모든 항목이 PASS입니다."

  begin "6/6 마무리" "결과를 정리합니다."
  if [ -n "$try_alerts" ] && ! test_alerts; then untold=1; fi
  if [ "$verdict" != good ]; then
    finish 3 "설치는 성공했습니다. 다만 거래 정지나 장부를 확인해야 합니다." "직접 재개하지 말고 복사된 내용을 에이전트에게 붙여 넣으세요."
  fi
  if [ -n "$bound" ]; then
    finish 3 "설치는 성공했습니다. 다만 서비스가 이 터미널에 묶여 있습니다." "$tied 복사된 내용을 에이전트에게 붙여 넣으세요."
  fi
  if [ -n "$untold" ]; then
    finish 3 "설치는 성공했습니다. 다만 시험 알림을 보내지 못했습니다." "복사된 내용을 에이전트에게 붙여 넣으세요."
  fi
  finish 0 "설치에 성공했습니다." "복사된 내용을 에이전트에게 붙여 넣고, 폰의 앱을 완전히 닫았다가 다시 여세요.${tested:+ 시험 알림이 화면에 떴는지도 함께 알려 주세요.}"
}

if [ "${1:-}" = --at-tag ]; then shift; at_tag "$@"; exit; fi
# On one line: the checkout replaces this file while it runs, so nothing may be read from it after main starts.
main "$@"; exit
