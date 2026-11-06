# M6 운영 런북

소유자가 위에서 아래로 따라 하는 절차다. 계약은 [CONTRACT §8](../CONTRACT.md), 결정은 [decisions.md](../decisions.md)(D3, D4, D5)다.
**이 문서의 값은 자리표시자다.** `<SVC>`는 서비스 사용자 이름(기본 제안 `pblsvc`), `<DIR>`은 `/Users/<SVC>/Library/Application Support/pbl`이다.
기기 이름, tailnet 이름, 키, 계좌 번호는 어디에도 적지 않는다(이 문서, 에이전트에게 주는 출력 포함).

에이전트가 하지 않는 일: 서비스 사용자로 실행하기, `<DIR>` 읽기, 키 보기, 패스키 등록, 토스·Tailscale 로그인, 주문. 아래 명령은 전부 소유자의 터미널에서 돌린다.

## 먼저 읽는다

- D3(서비스 사용자의 로그인 세션 + LaunchAgent)는 설치 첫날 실측으로 확정한다. 아래 "첫날 실측"의 세 가지를 확인해 기록한다.

## 1. 준비 (한 번)

1. Tailscale 관리 화면에서 MagicDNS와 HTTPS 인증서를 켠다. 앱 주소는 `https://<기기>.<tailnet>.ts.net`이다.
2. 토스에 허용 IP가 등록돼 있는지 확인한다(M5에서 등록함). 집 회선 IP가 바뀌면 `IP_NOT_ALLOWED`가 난다(장애 절)
3. Mac 설정: "정전 후 자동 시동"을 켠다. 잠자기는 끈다(디스플레이만 꺼지게).
4. 토스 키 발급일을 소유자 달력에 적는다. **발급일 + 11개월**에 알림을 건다(키 기한 절).

## 2. 서비스 사용자

1. 시스템 설정 → 사용자 및 그룹 → 사용자 추가. 종류는 **표준**(관리자 아님), 이름 `<SVC>`, 비밀번호는 소유자 계정과 다른 것. (이 단계는 에이전트가 하지 않는다)
2. 빠른 사용자 전환으로 `<SVC>`에 한 번 로그인해 홈 폴더가 만들어지게 한다. 그 사용자의 세션은 **로그아웃하지 않고** 소유자 계정으로 전환해 둔다(D3: 로그인 세션이 살아 있어야 LaunchAgent와 그 사용자의 Keychain이 동작한다).
3. FileVault는 켜 둔다(D4). 정전 뒤에는 **부팅 때 소유자가 잠금을 풀고, `<SVC>`로 로그인한 다음 소유자 계정으로 전환**해야 게이트웨이가 다시 뜬다. 그때까지 게이트웨이는 멈춰 있고 아무것도 보내지 않는다. 기록된 정전은 오류로 세지 않고 섀도 기간을 늘린다(D4).

## 3. 빌드와 설치

릴리스 태그를 깨끗한 작업 트리로 받아 빌드한다(설치 스크립트는 HEAD가 정확한 태그이고 트리가 깨끗하고 산출물이 그 커밋보다 새로울 때만 진행한다). wasm 타깃과 `wasm-bindgen` CLI 0.2.130이 필요하다([AGENTS.md](../../AGENTS.md) 게이트 항목).

```bash
git checkout <태그>
. "$HOME/.cargo/env"
cargo build --release --locked -p pbl-gateway -p pbl
npm ci && npm run build
```

설치. 계획을 먼저 보여 주고 `yes`를 입력해야 진행한다. 다시 실행해도 같은 상태로 수렴한다:

```bash
ops/install.sh --service-user <SVC>
```

이 스크립트는 `/usr/local/lib/pbl/`(root:wheel 소유, 개발 계정은 쓸 수 없다)에 바이너리·`dist`·설정 예시를 두고, `<DIR>`을 0700으로 만들고, LaunchAgent plist를 `<SVC>`의 `Library/LaunchAgents`에 둔다. 계정 생성, 설정 파일 쓰기, 장부 생성, 키, `launchctl`, `tailscale`은 하지 않는다.

### settings.json

`<DIR>/settings.json`을 `<SVC>`로 만든다. 예시는 `/usr/local/lib/pbl/settings.example.json`이다.

```bash
sudo -u <SVC> -H cp /usr/local/lib/pbl/settings.example.json "/Users/<SVC>/Library/Application Support/pbl/settings.json"
sudo -u <SVC> -H nano "/Users/<SVC>/Library/Application Support/pbl/settings.json"
```

`REPLACE_`로 시작하는 값을 모두 바꾼다. `origin`과 `rpId`는 같은 호스트(`<기기>.<tailnet>.ts.net`), `ownerLogin`은 Tailscale 로그인 이름, `vapidSubject`는 `mailto:` 주소다. 모르는 키를 쓰면 시작이 거부된다. 확인:

```bash
sudo -u <SVC> -H grep -c REPLACE_ "/Users/<SVC>/Library/Application Support/pbl/settings.json"   # 0이어야 한다
```

이후 명령에서 쓸 별칭(소유자 터미널):

```bash
alias pblx='sudo -u <SVC> -H /usr/local/lib/pbl/pbl'
```

## 4. 소유자 명령 순서

순서를 바꾸지 않는다.

1. **장부 생성 — 게이트웨이를 멈춘 채.** CLI가 소켓 없이 `<DIR>`에서 직접 만든다. 게이트웨이가 떠 있거나(소켓 응답, `token.lock`) 장부가 이미 있으면 거절한다.
   1. 게이트웨이가 떠 있으면 멈춘다(6절 서비스 정지). 처음 설치라면 아직 없으니 건너뛴다.
   2. 폴더가 서비스 사용자 소유 0700인지 본다. 결과는 `<SVC> 0700`이어야 한다:
      ```bash
      sudo -u <SVC> -H stat -f '%Su %Mp%Lp' "<DIR>"
      ```
   3. 마지막 뉴욕 거래일을 정한다(평일, 오늘 이하, 10일 이내). 휴장일이 걸리거나 모르겠으면 **더 이른 거래일**을 쓴다. 이른 날은 첫 대사의 조회 창이 넓어지고 ack가 늘 뿐이다.
   4. 장부를 만들고 읽기 전용으로 확인한다. stdin이 터미널이어야 한다:
      ```bash
      pblx ledger init --trading-date YYYY-MM-DD
      pblx ledger verify --offline
      ```
      `ledger created`, `ok: 1 events`가 나오면 된다.
2. **서비스 시작.** `<SVC>`가 로그인한 상태에서:
   ```bash
   sudo launchctl bootstrap gui/$(id -u <SVC>) "/Users/<SVC>/Library/LaunchAgents/local.pbl.gateway.plist"
   pblx status
   ```
   `status`가 응답하면 된다. 키가 없으면 시작은 되고 점검은 쉰다(로그에 `START NO_KEYS`).
3. **Tailscale Serve.** Funnel은 쓰지 않는다:
   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:8787
   tailscale serve status
   ```
   `serve status`에 **Funnel이 보이면 안 된다.** 보이면 `tailscale funnel reset`(또는 `tailscale serve reset` 후 다시 설정)으로 지우고 다시 확인한다. 포트는 `settings.json`의 `bind`와 같아야 한다.
4. **키 가져오기.** 숨김 입력 두 번(client id, secret). 인자나 환경 변수로는 받지 않는다:
   ```bash
   pblx key import
   ```
   입력 중 Ctrl-C로 끊어 화면에 입력이 보이지 않으면 `stty echo`를 치고 Enter를 누른다.
5. **패스키 등록.** Serve가 먼저 켜져 있어야 한다. 발급 코드는 10분 안에 폰에서 써야 한다. 폰에서 앱 주소를 열어 홈 화면에 추가하고 거기서 마친다:
   ```bash
   pblx passkey enroll
   ```
6. **경계 점검.** 개발 계정(에이전트가 쓰는 계정)에서 돌리고 출력만 에이전트에게 준다:
   ```bash
   ops/canary.sh --service-user <SVC>
   ```
   `FAIL`이 하나라도 있으면 거기서 멈추고 고친다. `SKIP`은 통과가 아니다. 폴더·소켓 항목의 PASS는 "접근 거부"일 뿐 서비스가 떠 있다는 뜻이 아니다(포트 항목이 증명한다). 서비스가 떠 있어야 의미가 있다. 이 점검이 다루지 않는 것은 tailnet 밖 거부(7번)와 개발 계정의 Keychain 접근(소유자가 `<SVC>` Keychain 항목을 개발 계정에서 열 수 없는지 직접 확인)이다.
7. **폰 확인.** 홈 화면 앱에서 패스키로 로그인해 네 탭을 본다. tailnet 밖(폰의 Tailscale 끔, 데이터 회선)에서는 열리지 않아야 한다. 이것이 tailnet 밖 거부의 근거다.

### 설치한 날의 첫 대사 (L8, D5 보충)

새 장부의 첫 대사에서 토스가 보는 주문이나 보유가 장부에 없으면 정지할 수 있다(예: 오늘 소유자가 직접 낸 주문의 `UNKNOWN_ORDER`). 고장이 아니라 설치 절차다. 순서:

```bash
pblx status                 # 정지 코드를 본다
pblx ack --list             # 알 수 없는 주문 목록
pblx ack <orderId>          # 소유자가 낸 주문이면 하나씩
pblx resume --codes UNKNOWN_ORDER
```

`resume`은 `status`에 나온 정지 코드를 모두, 쉼표로 이어서 받는다(`--codes A,B`). 보유 불일치(`POSITION_UNEXPLAINED`)는 `pblx ack --position`으로 따로 확인한다. 첫 대사의 `UNKNOWN_ORDER`는 섀도 오류로 세지 않는다. 그 밖의 정지는 오류다(섀도 절).

### 첫날 실측 (D3 확정용)

기록해 두고 지휘 세션에 알린다.

1. `<SVC>`에서 소유자 계정으로 전환하고 화면을 잠근 뒤에도 `pblx status`가 응답한다.
2. 재부팅 → 부팅 때 잠금 해제 → `<SVC>` 로그인 → 소유자 전환 뒤에 서비스가 저절로 올라온다(`pblx status`).
3. 시작을 거부당하는 상태(예: 장부를 만들기 전 첫 로그인)에서 launchd가 서비스를 반복해서 다시 시작하지 않는다(`gateway.log`에 시작 시도 한 번의 거부 줄만 있다).

## 5. 일상 점검

매일(약 1분):

```bash
pblx status --redacted
```

- 폰 앱에서 점검이 오늘 돌았는지, 정지가 없는지 본다. 알림이 오면 읽는다.
- 서비스가 떠 있는지: `pblx status`가 응답한다. 응답이 없으면 장애 절.

매주:

```bash
pblx ledger verify      # 체인 검증(게이트웨이가 꺼져 있으면 --offline)
pblx shadow verify      # 재현 차이 0이어야 한다
pblx shadow report --redacted
tailscale serve status  # Funnel이 없는지
```

`--redacted` 출력만 에이전트에게 준다. 실제 출력은 주지 않는다(D1).

## 6. 정지와 재개

**서비스 정지**(점검 중단. 아무것도 보내지 않는다):

```bash
sudo launchctl bootout gui/$(id -u <SVC>)/local.pbl.gateway
```

SIGTERM으로 끝난다. 장부는 쓸 때마다 디스크에 내려가므로(L3) 잃는 것은 없다. `<SVC>`가 다음에 로그인하면 plist가 다시 올리므로, 오래 세워 둘 때는 `sudo launchctl disable gui/$(id -u <SVC>)/local.pbl.gateway`도 한다.

**서비스 재개:**

```bash
sudo launchctl enable gui/$(id -u <SVC>)/local.pbl.gateway     # disable했을 때만
sudo launchctl bootstrap gui/$(id -u <SVC>) "/Users/<SVC>/Library/LaunchAgents/local.pbl.gateway.plist"
```

**정지 상태(HALT) 해제:** 서비스가 떠 있고 `status`가 정지 코드를 보일 때다. 원인을 본 뒤 `pblx resume --codes <CODE>`(코드별 조치는 CONTRACT §8.14). 조사 없이 resume하지 않는다. `OWNER_HALT`는 소유자가 건 정지이고 섀도 오류가 아니다.

## 6-1. 업그레이드

새 태그를 받아 3절 빌드와 `ops/install.sh`를 다시 돌린다. 돌고 있는 프로세스는 옛 바이너리를 쓰므로 끝에 `sudo launchctl kickstart -k gui/$(id -u <SVC>)/local.pbl.gateway`로 다시 시작하고 `pblx status`를 본다.

## 7. 장애

로그: `sudo tail -n 50 "/Users/<SVC>/Library/Application Support/pbl/gateway.log"` (코드 이름만 나온다. 값을 보게 되면 지휘 세션에 알린다.)

| 증상 / 로그 | 원인 | 조치 |
|---|---|---|
| 서비스가 안 뜸, 로그 `CONFIG_INVALID` | 설정 오류, 폴더 권한(0700 아님), git 작업 트리 안, `bind`가 루프백 아님, `appDir`이 `<DIR>`과 겹침 | 원인을 고치고 서비스 재개. 종료 2는 자동 재시작되지 않는다 |
| `LEDGER_MISSING` | 장부 없음(L8) | 4단계 1. 옛 장부를 잃었다면 새로 만들고 섀도 기간을 다시 센다 |
| `TOKEN_LOCK_HELD` | 같은 기기에 게이트웨이가 하나 더 있음 | 다른 쪽을 끈다 |
| `LEDGER_CHAIN_BROKEN`, `LEDGER_ANCHOR_MISMATCH` | 장부 손상 | 조사 뒤 게이트웨이를 멈추고 `pblx ledger init --recover --trading-date YYYY-MM-DD`(옛 파일은 `ledger.broken-*`로 읽기 전용 보관되고 지워지지 않는다. 도중에 실패하면 폴더를 보고 다시 돌린다). 섀도 기간은 다시 센다 |
| 로그 `START NO_KEYS` | 키 미등록 | 4절 4단계 |
| 로그 `START KEYCHAIN_UNAVAILABLE` | `<SVC>` 세션이 없거나 Keychain이 잠김 | `<SVC>`로 로그인 상태를 확인하고 서비스 재개 |
| 정전·재부팅 뒤 안 뜸 | FileVault 잠금 해제 전(D4) | 2절 3 |
| 프로세스가 없음, 로그 없이 비정상 종료(패닉 등) | `Crashed` 재시작 대상이 아니다 | 로그를 보고 서비스 재개. 원인을 모르면 지휘 세션에 알린다 |
| 앱이 안 열림 | Serve 해제, Tailscale 끊김 | `tailscale serve status`, Tailscale 상태 |
| `IP_NOT_ALLOWED` | 집 회선 IP 변경 | 아래 |

### `IP_NOT_ALLOWED` 뒤

읽기가 멈춘 상태다. **순서를 지킨다:**

1. 토스 화면에서 현재 집 회선 IP를 허용 IP에 등록한다(반영 시간은 실측 없음).
2. 서비스를 다시 시작한다: `sudo launchctl kickstart -k gui/$(id -u <SVC>)/local.pbl.gateway`
3. `pblx status`로 정지 코드를 확인한 뒤 `pblx resume --codes <status에 나온 코드 전부>`

등록 전에 resume하면 같은 정지가 다시 난다.

## 8. 토스 키 기한과 갱신

키 유효 기간은 발급 뒤 **1년**이다(소유자 확인, [M5 결과](../m5/results.md)). 만료 뒤의 동작은 측정하지 않았으므로 점검이 실패하고 정지될 수 있다고 본다. **발급일 + 11개월**에 달력 알림으로 시작한다.

1. 토스 화면에서 새 키를 발급한다(화면 경로는 M5에 기록 없음). 새 키에도 허용 IP가 적용되는지 확인한다.
2. `pblx key import`로 새 값을 넣는다. 서비스가 떠 있으면 `refused: - stored-restart-required`가 나온다. **실패가 아니다.** 새 키는 Keychain에 저장됐고 다음 시작에 쓰인다(시험으로 확인한 동작).
3. 서비스를 다시 시작한다: `sudo launchctl kickstart -k gui/$(id -u <SVC>)/local.pbl.gateway`
4. `pblx status`와 `pblx toss shape-check`로 정상 점검을 확인한다. 옛 키가 이미 만료돼 `AUTH_INVALID`로 정지해 있었다면 재시작 뒤 `pblx resume --codes AUTH_INVALID --confirm-single-issuer`를 한다.
5. 옛 키를 토스에서 폐기한다. 새 발급일을 달력에 적는다.

## 9. 섀도 기간 세는 법 (D5, D5 보충)

- 시작: 장부의 **첫 `RECONCILE{ok=true}`**. 첫 대사가 정지했으면 그 정지의 **`RESUME` 뒤**부터 센다. 첫 대사의 `UNKNOWN_ORDER`는 설치 절차라 오류가 아니다.
- 완료: 시작부터 **14일 연속** 중 점검을 마친 NYSE 거래일이 **10일 이상**이고, 오류 다섯 종류가 **0**: `OWNER_HALT`가 아닌 정지, 놓친 점검, 재현 차이, 체인 실패, 분류 안 된 응답.
- 정전 등 기록된 중단은 오류로 세지 않고 기간을 늘린다(D4).
- 확인: `pblx shadow report --redacted`, `pblx shadow verify`. 끝에 `--redacted` 보고를 에이전트에게 전달한다.
- 이 기간에 Mac을 켜 두고 `<SVC>` 세션을 유지한다.

## 10. 백업하지 않는 것

소유자 부담을 줄이려고 **백업하지 않는다.** 외부 디스크도 두지 않는다. 장부(`ledger.db`)를 잃으면 `LEDGER_MISSING`이 나고, 새 장부를 만든 뒤 섀도 기간을 처음부터 센다. 키를 잃으면 새로 발급해 가져온다. 패스키는 폰에서 다시 등록한다. 이 위험은 소유자가 받아들인 것이다. M7(실주문) 전에 다시 정한다.

## 11. 제거

되돌리기 어려운 것(장부, 키)은 마지막에 하고, 지우기 전에 한 번 더 생각한다.

```bash
sudo launchctl bootout gui/$(id -u <SVC>)/local.pbl.gateway
tailscale serve reset      # 이 기기의 다른 Serve 설정도 모두 지운다
sudo rm "/Users/<SVC>/Library/LaunchAgents/local.pbl.gateway.plist"
sudo rm -r /usr/local/lib/pbl
```

그다음 선택:

- 토스 화면에서 키를 폐기하고 허용 IP를 지운다.
- `<SVC>`의 Keychain 항목(서비스 이름 `pbl-gateway`)은 사용자를 지우면 함께 없어진다.
- 장부와 `<DIR>` 전체는 `<SVC>` 사용자를 시스템 설정에서 삭제할 때 같이 지운다. 장부는 되돌릴 수 없다.
