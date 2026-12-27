# M6 운영 런북

소유자가 위에서 아래로 따라 하는 절차다. 계약은 [CONTRACT §8](../CONTRACT.md), 결정은 [decisions.md](../decisions.md)(D3, D4, D5)다.
**이 문서의 값은 자리표시자다.** `<SVC>`는 서비스 사용자 이름(기본 제안 `pblsvc`), `<DIR>`은 `/Users/<SVC>/Library/Application Support/pbl`이다.
기기 이름, tailnet 이름, 키, 계좌 번호는 어디에도 적지 않는다(이 문서, 에이전트에게 주는 출력 포함).

에이전트가 하지 않는 일: 서비스 사용자로 실행하기, `<DIR>` 읽기, 키 보기, 패스키 등록, 토스·Tailscale 로그인, 주문. 아래 명령은 전부 소유자의 터미널에서 돌린다.

## 먼저 읽는다

- D3(서비스 사용자의 로그인 세션 + LaunchAgent)는 설치 첫날 실측으로 확정한다. 아래 "첫날 실측"의 네 가지를 확인해 기록한다.
- **소유자 명령(`pblx ...`)과 `sudo`는 별도 Terminal.app 창에서만 돌리고, 끝나면 `sudo -k`로 sudo 자격을 지운다.** Claude 앱의 터미널 패널이나 에이전트가 읽을 수 있는 창에서는 돌리지 않는다. 그 창은 에이전트가 읽고 입력할 수 있다(SEC3). 에이전트 설정의 deny는 실수를 막는 장치일 뿐이다.
- 게이트웨이의 포트(`127.0.0.1:8787`)는 launchd가 쥐고 게이트웨이에 넘긴다. 게이트웨이는 스스로 포트를 열지 않는다. 그래서 **포트를 다른 프로세스가 먼저 쥐고 있으면 게이트웨이가 뜨지 않는다.** 이것은 침해로 본다(7절 "포트가 이미 쓰일 때").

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

**원본 체크아웃**(평소 쓰는 저장소 폴더)에서 릴리스 태그를 받아 빌드한다. 새로 clone한 폴더에서 빌드하면 백테스트 데이터(`public/data`, 커밋하지 않는다)가 없어 `dist/data`가 비고 폰의 백테스트 탭이 빈다. 설치 스크립트는 HEAD가 정확한 태그이고 트리가 깨끗하고(커밋하지 않는 데이터는 상관없다) 산출물 수정 시각이 현재 체크아웃의 HEAD 파일 수정 시각 이상일 때 진행한다. wasm 타깃과 `wasm-bindgen` CLI 0.2.130이 필요하다([AGENTS.md](../../AGENTS.md) 게이트 항목).

에이전트는 새 태그의 이 절을 안내하기 전에 원본 체크아웃에서 `ops/release-check.sh <태그>`를 돌려 통과를 확인한다([프로세스](../harness/process.md#릴리스-전-확인과-업데이트-잠금)). 실패하면 설치를 안내하지 않고, 고친 `develop`에서 새 태그를 준비한다. 이미 설치한 적이 있는 태그로 롤백할 때는 돌리지 않는다. 지나간 태그는 고칠 수 없다. 이 확인은 태그 안의 `package.json`과 테스트를 돌리므로, 2026-12-01 이전 태그는 통과를 보장하지 못한다.

Cargo는 소스가 그대로면 기존 `pbl` 바이너리를 재사용하므로 파일의 수정 시각도 그대로다. 태그를 체크아웃한 뒤 두 패키지의 릴리스 산출물을 지우고 다시 빌드한다. 이전 태그로 롤백할 때도 같은 절차를 따른다. 선택한 태그가 로컬에 없으면 먼저 `git fetch origin --tags`로 받아 둔다.

시작하기 전에 원본 체크아웃을 쓰는 검사가 없는지 본다. 첫 줄의 `status`가 `free`가 아니면 아래 명령은 거기서 멈춘다. 누가 잡고 있는지 에이전트에게 확인한 뒤 끝나고 다시 한다([원본 체크아웃](../harness/process.md#원본-체크아웃)).

```bash
[ "$(ops/original-checkout.sh status)" = free ] &&
git checkout --detach refs/tags/<태그> &&
{ command -v cargo >/dev/null 2>&1 || . "$HOME/.cargo/env"; } &&
cargo clean --release --target-dir target -p pbl-gateway -p pbl &&
cargo build --release --locked --target-dir target -p pbl-gateway -p pbl &&
npm ci && npm run build
```

위 절차는 Cargo가 호스트 타깃을 자동으로 정하는 기본 빌드다. `CARGO_BUILD_TARGET`, Cargo 설정의 `build.target`, `--target`으로 타깃을 지정해 빌드할 때는 설치에 실제 출력 폴더를 `--bin-dir`로 넘긴다.

**첫 설치면** 설치하기 전에 서비스를 꺼 둔 상태로 표시한다. 설치가 끝나면 [지킴이](#지킴이)가 1분마다 서비스를 켜려고 하는데, 설정과 장부가 아직 없기 때문이다. `<SVC>`가 로그인한 상태에서 한다. 4절 2단계에서 푼다.

```bash
sudo launchctl disable gui/$(id -u <SVC>)/local.pbl.gateway
```

빌드가 모두 성공하면 설치한다. 계획을 읽고 `yes`를 입력한다. 설치가 오래된 기본 산출물을 거절하면 위 빌드 절차로 다시 만든다. 복구 명령이 나오는 버전에서는 해당 명령을 써도 된다.

```bash
ops/install.sh --service-user <SVC>
```

`--bin-dir` 또는 `--dist`로 지정한 산출물이 오래됐으면, 그 경로의 산출물을 만들 때 사용한 출력 설정으로 대상 태그를 다시 빌드한다. 오류에 나온 경로에 새 산출물이 생겼는지 본 뒤 같은 옵션으로 재시도한다. 기본 경로로 돌아가려면 위 빌드 절차를 따르거나 오류에 복구 명령이 나온 경우 그 명령으로 `target/release` 또는 `dist`를 다시 빌드한다. 기본 경로의 산출물이 갱신된 것을 확인한 뒤 대응하는 `--bin-dir` 또는 `--dist`를 뺀다. `--service-user`와 지정한 `--port`는 그대로 넘긴다.

이 스크립트는 `/usr/local/lib/pbl/`(root:wheel 소유, 개발 계정은 쓸 수 없다)에 바이너리·`dist`·설정 예시를 두고, `<DIR>`을 0700으로 만들고, LaunchAgent plist를 `<SVC>`의 `Library/LaunchAgents`에 둔다. [지킴이](#지킴이)도 `/usr/local/lib/pbl/`에 두고 `/etc/crontab`에 한 줄을 더한다(다른 줄은 그대로 둔다). 계정 생성, 설정 파일 쓰기, 장부 생성, 키, `launchctl`, `tailscale`은 하지 않는다.

plist에는 launchd가 쥘 소켓(`127.0.0.1:8787`)이 들어 있다. 다른 포트를 쓰려면 `--port <N>`을 주고, 아래 `settings.json`의 `bind`도 `127.0.0.1:<N>`으로 맞춘다. 둘이 다르면 게이트웨이가 시작을 거부한다(`START LAUNCHD_SOCKET_MISMATCH`).

`Done.`이 나오면 아래 순서로 진행한다.

- **첫 설치**는 [설정 파일](#settingsjson)을 만든 뒤 [4절](#4-소유자-명령-순서) 1–3단계에서 장부 생성, 서비스 시작, Serve 설정을 차례로 마친다. 3단계 끝에서 설치를 확인한다.
- **업그레이드와 롤백**은 [6-1절](#6-1-업그레이드)에서 필요한 설정 편집을 마치고, 2단계의 서비스 재시작을 완료한 뒤 3단계에서 설치를 확인한다.

확인이 끝나면 원래 브랜치로 돌아온다(`git checkout develop`). 새 릴리스 태그였으면 에이전트가 `main`을 그 태그로 옮긴다([프로세스](../harness/process.md#브랜치)). [확인 스크립트가 없는 이전 태그의 절차](#설치재시작-후-확인)는 확인 절에 있다.

### settings.json

처음 설치할 때 `<DIR>/settings.json`을 `<SVC>`로 만든다. 예시는 `/usr/local/lib/pbl/settings.example.json`이다.

```bash
sudo -u <SVC> -H cp -n /usr/local/lib/pbl/settings.example.json "/Users/<SVC>/Library/Application Support/pbl/settings.json"
```

설정 파일을 편집한다. 업그레이드에서 기존 설정을 바꿀 때는 이 단계부터 따른다.

```bash
sudo -u <SVC> -H nano "/Users/<SVC>/Library/Application Support/pbl/settings.json"
```

`REPLACE_`로 시작하는 값을 모두 바꾼다. `origin`과 `rpId`는 같은 호스트(`<기기>.<tailnet>.ts.net`), `ownerLogin`은 Tailscale 로그인 이름, `vapidSubject`는 `mailto:` 주소다. 모르는 키를 쓰면 시작이 거부된다.

- `dataDir`은 `/data/` 요청에 쓰는 별도 폴더다. 원본 체크아웃의 `public/data` 절대 경로로 지정하면, 게이트웨이는 매일 갱신되는 시장·백테스트 데이터를 바로 읽는다. 앱 파일은 `appDir`에서 읽는다. 체크아웃을 옮기면 `dataDir`도 새 경로로 바꾼다.
- 서비스 사용자(`<SVC>`, 기본 `pblsvc`)가 `dataDir`까지의 상위 폴더를 통과하고 데이터 파일을 읽을 수 있어야 한다. 로그인 없이 제공해도 되는 파일만 이 폴더에 둔다. 폴더나 파일이 없거나 읽을 수 없으면 요청은 404다. `dataDir` 설정을 생략하면 `appDir/data`를 사용한다.
- 별도 폴더의 JSON은 JSON으로 응답하고, 나머지 파일은 브라우저가 실행할 수 없는 바이너리 형식으로 제공한다.
- 요청을 처리하는 동안 `dataDir`의 상위 디렉터리가 심볼릭 링크로 바뀌는 경합은 막지 못한다. `dataDir` 경로에 쓸 수 있는 소유자 계정 권한이 전제이며 기존 `appDir` 서빙도 같은 한계가 있다([2026-11-19 소유자 결정](../decisions.md#게이트웨이-datadir의-디렉터리-교체-경합-2026-11-19-64)).

`dataDir`을 켜면 재시작 전에 서비스 계정이 시장 파일을 읽을 수 있는지 확인한다. `<dataDir>`은 방금 설정한 절대 경로로 바꾼다. `OK`가 나오면 된다.

```bash
sudo -u <SVC> test -r "<dataDir>/market.json" && echo OK
```

자리표시자가 남았는지 확인한다.

```bash
sudo -u <SVC> -H grep -c REPLACE_ "/Users/<SVC>/Library/Application Support/pbl/settings.json"   # 0이어야 한다
```

### `pblx` 별칭

별도 Terminal.app 창을 열 때마다 첫 `pblx` 명령 전에 아래 별칭을 정의한다. `<SVC>`는 실제 서비스 사용자 이름으로 바꾼다. 작업을 마치면 그 창에서 `sudo -k`를 실행한다.

```bash
alias pblx='sudo -u <SVC> -H /usr/local/lib/pbl/pbl'
```

## 4. 소유자 명령 순서

순서를 바꾸지 않는다.

1. **장부 생성 — 게이트웨이를 멈춘 채.** CLI가 소켓 없이 `<DIR>`에서 직접 만든다. 게이트웨이가 떠 있거나(소켓 응답, `token.lock`) 장부가 이미 있으면 거절한다.
   1. 6절의 서비스 정지를 한다. 꺼져 있어도 `disable`은 한다. 하지 않으면 지킴이가 장부를 만드는 동안 게이트웨이를 켤 수 있다. 처음 설치라면 3절에서 이미 `disable`했으니 건너뛴다.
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
2. **서비스 시작.** `<SVC>`가 로그인한 상태에서 꺼 둔 표시를 풀면 [지킴이](#지킴이)가 켠다. 터미널에서 직접 켜지 않는다(그러면 [터미널에 묶인다](#서비스가-꺼졌을-때)):
   ```bash
   sudo launchctl enable gui/$(id -u <SVC>)/local.pbl.gateway
   ```
   2분 기다린 뒤 확인한다:
   ```bash
   pblx status
   ```
   `status`가 응답하면 된다. 키가 없으면 시작은 되고 점검은 쉰다(로그에 `START NO_KEYS`). 응답이 없으면 [서비스가 꺼졌을 때](#서비스가-꺼졌을-때)의 지킴이 기록을 본다. 게이트웨이 로그에 `START LAUNCHD_SOCKET_MISSING`이 있으면 7절 "포트가 이미 쓰일 때"로 간다.
3. **Tailscale Serve.** Funnel은 쓰지 않는다:
   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:8787
   tailscale serve status
   ```
   `serve status`에 **Funnel이 보이면 안 된다.** 보이면 `tailscale funnel reset`(또는 `tailscale serve reset` 후 다시 설정)으로 지우고 다시 확인한다. 포트는 `settings.json`의 `bind`와 같아야 한다.
   [설치·재시작 후 확인](#설치재시작-후-확인)을 실행한다.
4. **키 가져오기.** 숨김 입력 두 번(client id, secret). 인자나 환경 변수로는 받지 않는다:
   ```bash
   pblx key import
   ```
   입력 중 Ctrl-C로 끊어 화면에 입력이 보이지 않으면 `stty echo`를 치고 Enter를 누른다.
5. **첫날 형태 점검.** 게이트웨이가 토스 응답의 형태를 한 번 읽어 본다(읽기만 한다):
   ```bash
   pblx toss shape-check
   ```
   `ok: 0 differences`면 된다. 차이가 있으면 `N differences`와 종료 코드 1이 나온다. **어느 항목이 다른지는 터미널에 나오지 않고 `gateway.log`의 `SHAPE` 줄에만 남는다:**
   ```bash
   sudo grep SHAPE "/Users/<SVC>/Library/Application Support/pbl/gateway.log" | tail -n 20
   ```
   항목 이름만 있고 값은 없다. 그 줄을 지휘 세션에 전달하고, 고칠 때까지 섀도를 시작하지 않는다.
6. **패스키 등록.** Serve가 먼저 켜져 있어야 한다. 등록한 패스키는 **Mac에서 승인해야** 쓸 수 있다(SEC2):
   ```bash
   pblx passkey enroll
   ```
   1. 터미널에 1회 코드(10분 유효)가 나오고 명령이 기다린다.
   2. 폰에서 앱 주소를 열어 홈 화면에 추가하고, 그 앱의 "이 기기 등록"에 코드를 넣고 패스키를 만든다.
   3. 폰 화면에 지문(`xxxx-xxxx-xxxx-xxxx`)이 나온다. 터미널에도 `fingerprint: xxxx-xxxx-xxxx-xxxx`가 나온다.
   4. **두 값이 같을 때만** `yes`를 입력한다. 다르거나, 폰이 오류를 보이고 지문이 없거나, 폰에서 등록하지 않았는데 터미널에 지문이 나오면 `yes`가 아닌 아무것이나 입력한다. 그 패스키는 버려진다.
      - 그 경우는 누군가 코드를 먼저 썼다는 뜻이다. 코드가 새어 나갔으므로(에이전트가 읽을 수 있는 창에서 명령을 돌렸는지) **침해로 다룬다.** 다시 돌리기만 하지 않는다. `pblx sessions revoke`를 하고, 별도 Terminal.app 창에서 등록을 다시 하고, 지휘 세션에 알린다.
   5. `approved: the passkey is active`가 나오면 폰에서 "패스키로 로그인"을 누른다.

   승인을 5분 안에 하지 않거나 코드가 만료될 때까지 등록이 없으면 아무것도 추가되지 않는다. 등록이 대기에 들어가면 이미 알림을 받는 폰에 "확인할 일이 있습니다"가 간다(같은 알림은 6시간에 한 번이라 빠질 수 있다).
7. **경계 점검.** 개발 계정(에이전트가 쓰는 계정)에서 돌리고 출력만 에이전트에게 준다:
   ```bash
   ops/canary.sh --service-user <SVC>
   ```
   지킴이의 파일을 root만 고칠 수 있는지와 지킴이가 돌고 있는지도 본다. `FAIL`이 하나라도 있으면 거기서 멈추고 고친다. `SKIP`은 통과가 아니다. `the port is held by ... another account`는 포트를 다른 계정의 프로세스가 쥐고 있다는 뜻이다. 7절 "포트가 이미 쓰일 때"로 간다. 폴더·소켓 항목의 PASS는 "접근 거부"일 뿐 서비스가 떠 있다는 뜻이 아니다. 포트 항목의 PASS도 launchd(pid 1)가 포트를 쥐고 있다는 뜻일 뿐 게이트웨이가 떠 있다는 증거가 아니다. 서비스가 떠 있는지는 `pblx status`로 본다. 이 점검이 다루지 않는 것은 tailnet 밖 거부(8번)와 개발 계정의 Keychain 접근(소유자가 `<SVC>` Keychain 항목을 개발 계정에서 열 수 없는지 직접 확인)이다.
8. **폰 확인.** 홈 화면 앱에서 패스키로 로그인해 네 탭을 본다. tailnet 밖(폰의 Tailscale 끔, 데이터 회선)에서는 열리지 않아야 한다. 이것이 tailnet 밖 거부의 근거다.

### 설치한 날의 첫 대사 (L8, D5 보충)

새 장부의 첫 대사에서 토스가 보는 주문이나 보유가 장부에 없으면 정지할 수 있다(예: 오늘 소유자가 직접 낸 주문의 `UNKNOWN_ORDER`). 고장이 아니라 설치 절차다. 순서:

```bash
pblx status                 # 정지 코드를 본다
pblx ack --list             # 알 수 없는 주문 목록
pblx ack <orderId>          # 소유자가 낸 주문이면 하나씩
pblx resume --codes UNKNOWN_ORDER
```

`resume`은 `status`에 나온 정지 코드를 모두, 쉼표로 이어서 받는다(`--codes A,B`). 보유 불일치(`POSITION_UNEXPLAINED`)는 `pblx ack --position`으로 따로 확인한다. 보고된 변화가 없으면 거절한다. `refused: RECONCILE_STALE still-waiting`은 보유 변화나, 목록에만 보이는 체결이나, 목록이 되돌린 체결을 보유가 따라오기를 아직 기다리는 중이라는 뜻이므로 다음 점검 뒤에 다시 본다. `refused: - nothing-reported`는 받아들일 보고가 없다는 뜻이다. 이때도 `resume`이 `reconcile-not-ok`로 거절되면 목록에만 보이거나 목록이 되돌린 체결을 기다리는 중일 수 있으니 2분 뒤에 다시 한다. 목록이 되돌린 체결은 보유가 이미 따라온 것으로 보여도 2분을 다 기다린다. 되돌린 체결이 다시 보이면 그때부터 또 2분이다. 주문 ack는 보유를 확인해 주지 않는다. ack한 주문의 체결(늘었든 되돌려졌든)을 보유가 2분 안에 따라오지 않으면 `POSITION_UNEXPLAINED`가 나온다(#95, #96). 그러면 토스 화면의 보유를 확인하고 `pblx ack --position`을 한 뒤 재개한다. 보유에 이미 들어온 새 체결에는 보유 변화 ack가 필요 없다. 첫 대사의 주문에 체결이 있으면 게이트웨이가 그 대사부터 2분 동안 재개를 스스로 막는다(보유에 이미 들어온 체결도 같다, #94). ack한 뒤 따로 시간을 잴 필요는 없고, `reconcile-not-ok`로 거절되면 2분 뒤에 다시 한다. **또 거절되면** 기다리는 동안 그 몫이 보유에 들어온 것일 수 있다. 이 변화는 보유 변화 ack를 해야 풀리는데 `status`에는 `POSITION_UNEXPLAINED`가 나오지 않는다. 토스 앱에서 보유 수량이 내 주문대로인지 확인하고, `pblx ack --position`을 한 뒤 다시 재개한다(`still-waiting`으로 거절되면 2분 뒤에 재개부터 다시 한다. 수량이 맞지 않으면 ack하지 않고 멈춘다). **설치본이 `m6-install-7` 이하이면** 게이트웨이가 재개를 막지 않으므로, 체결된 주문을 ack했으면 직접 2분을 기다린 뒤 재개한다. 첫 대사의 `UNKNOWN_ORDER`는 섀도 오류로 세지 않는다. 그 밖의 정지는 오류다(섀도 절).

### 첫날 실측 (D3 확정용)

기록해 두고 지휘 세션에 알린다.

1. `<SVC>`에서 소유자 계정으로 전환하고 화면을 잠근 뒤에도 `pblx status`가 응답한다.
2. 재부팅 → 부팅 때 잠금 해제 → `<SVC>` 로그인 → 소유자 전환 뒤에 서비스가 저절로 올라온다(`pblx status`).
3. 시작을 거부당하는 상태(예: 장부를 만들기 전 첫 로그인)에서 서비스가 끝없이 재시작하지 않는다. `gateway.log`의 거부 줄이 지킴이의 시도(1분, 2분, 4분으로 늘어 가장 길 때 1시간 간격)만큼만 는다. 단, 포트에 연결이 오면(폰이 앱을 열거나 카나리가 묻으면) launchd가 다시 띄운다. 그때마다 거부 줄이 하나 늘고, 간격은 60초 이상이다. 이것은 정상이다.
4. 서비스가 떠 있는 동안과 [6절](#6-정지와-재개)의 같은 바이너리와 plist로 재시작한 직후 모두 카나리의 포트 항목이 `held by launchd or the service user only`로 나온다.
5. 주말이나 휴일에 설치했다면, 다음 거래일 아침에 `pblx shadow report --redacted`가 `calendar-unreadable` 없이 나온다.
6. 첫 실제 장 마감 뒤 점검이 지나면, 기록 탭의 종가 대비 차이(체결이 있을 때)나 `gateway.log`의 종가 줄이 토스 화면의 그날 종가와 같은지 손으로 한 번 대조한다(일봉 날짜 해석, 가정 A21).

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

### 설치·재시작 후 확인

첫 설치는 [4절](#4-소유자-명령-순서) 1–3단계의 서비스 시작과 Serve 설정 뒤에, 업그레이드·롤백은 [6-1절](#6-1-업그레이드) 2단계의 서비스 재시작 뒤에 최종 확인한다. 소유자는 [별도 Terminal.app 창](#먼저-읽는다)에서 [`pblx` 별칭](#pblx-별칭)을 정의하고 방금 빌드한 체크아웃에서 아래 명령을 실행한다. `--serve-origin`에는 `tailscale serve status`의 443 포트 HTTPS 기본 주소를 경로 없이 넣는다. 설치 때 `--bin-dir`을 지정했다면 확인에도 같은 경로를 넘긴다.

```bash
pblx status --redacted 2>/dev/null | ops/verify-install.sh --serve-origin 'https://<기기>.<tailnet>.ts.net'
```

스크립트는 바이너리 두 개의 SHA-256, 설치된 `dist/index.html`의 존재와 읽기 권한, 지킴이(스크립트, `/etc/crontab`의 한 줄, root만 고칠 수 있는지), CLI 상태의 `halted` 값, Serve의 `HEAD /` 응답(HTTP 200, HTML)을 확인한다. 다섯 항목 모두 `PASS`여야 한다. 지킴이를 일부러 지운 Mac에서는 `--without-keeper`를 붙인다. `service status`의 `PASS`는 상태를 읽었다는 뜻이다. `halted: true`여도 Serve가 앱을 제공할 수 있다. 첫 설치에서 키를 등록하기 전에도 이 상태가 나올 수 있다. `binaries`, `app`, `keeper`에서 실패하면 빌드·설치와 `Done.` 메시지를, `service status`에서 실패하면 별칭과 서비스 시작 상태를 확인한다. `service response`에서 연결 실패나 502가 나오면 Tailscale 연결과 Serve 전달 대상, 403이면 Serve 주소와 소유자 접속 상태, 404이면 앱 설치 경로를 확인한다. 서비스 시작 문제가 의심되면 [장애 절](#7-장애)을 본다.

업그레이드 확인에서 `halted: true`가 나오면 멈추고 [일상 점검](#5-일상-점검)의 가린 상태 조회로 정지 코드를 확인한다.

대상 태그에 스크립트가 없으면 빌드 산출물을 보존한 채 스크립트가 있는 브랜치(예: `develop`)로 돌아와 확인한다. 스크립트가 들어 있는 별도 체크아웃에서도 확인할 수 있다. 두 경우 모두 `--bin-dir`에 방금 설치에 쓴 바이너리 두 개가 들어 있는 폴더의 절대 경로를 넘긴다. `sudo` 사용을 마치면 그 창에서 `sudo -k`를 실행한다.

#### 시작 거부 중 설치본 확인

게이트웨이가 시작을 거부하면 같은 스크립트에 빈 입력을 넘겨 디스크의 설치본부터 확인한다. `--bin-dir`은 위와 같은 기준으로 넘긴다.

```bash
ops/verify-install.sh --serve-origin 'https://<기기>.<tailnet>.ts.net' </dev/null
```

`binaries`의 `PASS`는 설치된 두 바이너리가 빌드와 일치함을, `app`의 `PASS`는 설치된 `dist/index.html`을 읽을 수 있음을 뜻한다. 입력이 비어 있으므로 `service status`는 실패하고, 게이트웨이가 응답하지 않으면 `service response`도 실패한다. 스크립트가 실패로 끝나도 앞서 나온 `binaries`, `app`, `keeper` 결과로 설치본을 판정한다. [시작 거부 원인](#config_invalid-이유)을 바로잡아 재시작이 성공하면 위 `pblx status` 파이프 명령으로 상태와 Serve 응답까지 확인한다.

설치·재시작·확인의 기준은 이 런북이다. 이슈의 점검표는 해당 절을 가리키고 명령은 여기서 관리한다.

### 갱신 데이터 확인

`dataDir` 적용 뒤 시장 파일 경로를 확인하려면 Serve 주소에서 아래처럼 HTTP 상태만 본다.

```bash
curl -q --silent --head --output /dev/null --write-out '%{http_code}\n' 'https://<기기>.<tailnet>.ts.net/data/market.json'
```

Serve에서 200이면 시장 파일에 접근할 수 있다. 404이면 파일 생성 여부와 서비스 사용자의 읽기 권한을 확인한다([데이터 경로 설정](#settingsjson)). `http://127.0.0.1:8787/data/market.json`을 직접 호출하면 `Host`가 Serve 호스트와 달라 정상 설치에서도 403(`ORIGIN_MISMATCH`)을 받는다.

`dataDir`을 켠 뒤 폰의 시장 탭과 백테스트에서 생성 시각과 기준일을 원본 체크아웃의 최신 갱신본과 대조하고, 서버 데이터가 오래됐다는 경고가 없는지 본다. 정규 갱신은 매일 08:00 KST다([데이터 자동 업데이트](../data-auto-update.md#확인)). 다음 갱신 뒤 앱을 열거나 백그라운드에서 돌아와 시장 값과 생성 시각이 바뀌는지 본다. 자동 재확인은 60초에 한 번이며, 백테스트에서 새 데이터 안내가 뜨면 다시 불러와 새로 계산된 결과를 확인한다.

## 6. 정지와 재개

**Mac에서 정지(HALT)**(서비스는 떠 있고 점검과 계획만 멈춘다. 폰의 정지 버튼과 같다):

```bash
pblx halt
```

`halted`가 나오면 된다. 풀 때는 `pblx resume --codes OWNER_HALT`다.

**폰 로그인 전부 폐기**(폰 분실, 쿠키 노출이 의심될 때. 패스키는 남고 다시 로그인해야 한다):

```bash
pblx sessions revoke
```

`sessions revoked`가 나오면 된다. 패스키 자체를 폐기하려면 `pblx passkey list`로 id를 보고 `pblx passkey revoke <id>`.

**서비스 정지**(점검 중단. 아무것도 보내지 않는다). 두 줄을 이 순서로 한다. `disable`이 "일부러 멈췄다"는 표시다. 이 표시가 없으면 지킴이가 1분 안에 다시 켠다:

```bash
sudo launchctl disable gui/$(id -u <SVC>)/local.pbl.gateway
sudo launchctl bootout gui/$(id -u <SVC>)/local.pbl.gateway
```

SIGTERM으로 끝난다. 장부는 쓸 때마다 디스크에 내려가므로(L3) 잃는 것은 없다. `bootout`은 launchd가 쥐던 포트도 놓는다. 표시는 재부팅과 `<SVC>`의 다음 로그인 뒤에도 남는다. 재개할 때까지 서비스는 꺼져 있다.

**서비스 재개.** 표시만 풀면 지킴이가 1~2분 안에 켠다:

```bash
sudo launchctl enable gui/$(id -u <SVC>)/local.pbl.gateway
```

2분 뒤 `pblx status`로 확인한다. 로그에 `START LAUNCHD_SOCKET_MISSING`이 나오면 7절 "포트가 이미 쓰일 때"다. `launchctl bootstrap`을 터미널에서 직접 하지 않는다([이유](#서비스가-꺼졌을-때)).

**지킴이가 없는 Mac**(`m6-install-11`까지의 설치본, 지킴이를 지운 뒤)과 **지킴이가 켜지 못하는 Mac**(`m6-install-12`, 기록에 `bootstrap-failed`가 이어질 때)에서는 표시를 풀어도 켜지지 않는다. 코드가 `no-file`이나 `link`이면 [3절](#3-빌드와-설치)대로 다시 설치한다. 나머지는 이때만 `enable` 뒤에 직접 올린다. 서비스가 터미널에 묶이므로 Dock에서 터미널을 종료하지 않는다:

```bash
sudo launchctl bootstrap gui/$(id -u <SVC>) "/Users/<SVC>/Library/LaunchAgents/local.pbl.gateway.plist"
```

### 지킴이

`/usr/local/lib/pbl/pbl-keeper.sh`다. `/etc/crontab`의 한 줄로 macOS의 `cron`이 1분마다 root로 부른다. `cron`은 launchd가 직접 올린 작업이라, 여기서 켠 서비스는 어느 앱에도 묶이지 않는다.

- 작업이 launchd에 없으면 `<SVC>`의 `Library/LaunchAgents`에 있는 plist로 다시 올리고(`<SVC>`가 되어서 한다. 파일이 없거나 링크이면 올리지 않는다), 작업은 있는데 프로세스가 없으면 다시 띄운다. 이어서 실패하면 1분, 2분, 4분으로 간격을 늘리고 가장 길 때 1시간이다. 두 번에 한 번은 작업을 내렸다가 다시 올린다(바이너리가 바뀌었거나 포트를 놓친 작업은 다시 올려야만 뜰 수 있다).
- `launchctl disable`한 서비스, `<SVC>`의 로그인 세션이 없을 때, launchd의 답을 알 수 없을 때는 아무것도 하지 않는다.
- 살아나지 못하면 알린다([CONTRACT](../CONTRACT.md) §8.13 N7). 세 번 켜도 뜨지 않거나, 켜져도 자꾸 죽거나(재시작 명령과 구분되지 않는 SIGKILL·SIGTERM은 세지 않는다), launchd의 답을 알 수 없고 프로세스도 없는 것이 10분 이어지면 화면에 로그인한 사용자의 Mac 창과 폰 알림 「서비스가 제대로 돌지 않습니다」가 한 번씩 간다. `<SVC>`의 로그인이 3분 넘게 없으면 Mac의 창이 로그인하라고 말한다(폰에는 가지 않는다). 30분 넘게 꺼졌다가 켜져 10분 넘게 떠 있으면 폰에 「서비스가 꺼졌다가 다시 켜졌습니다」가 한 번 간다. 보내기가 실패하면 2분, 10분, 60분 뒤에 다시 보낸다. 일부러 멈춘 때와 업그레이드는 알리지 않는다([시험 알림](#6-1-업그레이드)만 예외다). Mac의 창은 `Portfolio Backtest Lab`이라는 제목으로 뜨고 「확인」을 누를 때까지(길어야 사흘) 남는다. 창에는 문제를 본 때가 적혀 있고 그 뒤에 되살아났을 수 있으니, [지킴이 기록](#서비스가-꺼졌을-때)에서 지금 상태를 본다. 답하지 않아도 지킴이는 계속 일하고, 새 창은 앞의 창을 닫고 뜬다. Mac이 꺼져 있거나 잠들어 지킴이가 돌지 않으면 아무것도 가지 않고, 그 시간은 30분 셈에 들지 않을 수 있다.
- 디스크가 가득 차는 등으로 기록을 저장하지 못하면 매시 첫 1분에만 켜고, 그때 꺼져 있었으면 알린다. `state` 파일의 시각이 멈춰 있으면 이 경우일 수 있다.
- 업그레이드와 설치가 파일을 바꾸는 동안은 쉰다. 업그레이드가 강제로 끊겨도 10분 뒤에는 다시 일한다.
- 기록은 `sudo` 없이 읽는다. 상태가 바뀌거나 `launchctl`이 실패하거나 알림을 보낼 때 한 줄이 늘고 64KB를 넘으면 옛 줄을 지운다. 계좌 데이터와 설정 값은 없다:

```bash
tail -n 20 /var/db/pbl-keeper/log    # 시각, 상태, 마지막 종료 코드, 한 일
cat /var/db/pbl-keeper/state         # 마지막으로 본 상태. 파일 시각이 2분보다 오래됐으면 지킴이가 돌지 않거나 디스크가 가득 찬 것이다
```

| `state=` | 뜻 |
|---|---|
| `up` | 떠 있다. `action=new-process`는 그사이 launchd나 소유자가 다시 띄웠다는 뜻이다 |
| `starting` | launchd가 스스로 곧 띄운다 |
| `down` | 꺼져 있어 켜는 중이다 |
| `failing` | 세 번 켰는데 뜨지 않는다. 간격을 늘려 계속 시도한다 |
| `stopped` | 소유자가 `disable`했다. 건드리지 않는다 |
| `no-session` | `<SVC>`가 로그인되어 있지 않다. 로그인하면 켜진다 |
| `unknown` | launchd의 답을 알 수 없다. 켜거나 멈추지 않는다. 프로세스도 없는 것이 10분 이어지면 알린다 |

`action=bootstrap-failed code=5`처럼 `-failed code=`로 끝나는 줄은 `launchctl`의 그 명령이 그 종료 코드로 실패했다는 뜻이다(`bootstrap`은 올리기, `bootout`은 내리기, `kickstart`는 띄우기). `launchctl error <코드>`가 뜻을 보여 준다. 숫자 대신 `no-file`은 `<SVC>`의 `LaunchAgents`에 plist가 없음, `link`는 그 파일이 링크라 올리지 않음, `no-answer`는 20초 안에 답이 없음이다. `bootstrap`의 코드는 `<SVC>`가 되는 단계(`asuser`, `sudo`)의 실패일 수도 있다(그때는 대개 `1`이다). `no-file`이나 `link`이면 launchd에 남아 있는 작업은 내리지 않는다.

`action=notify-mac`, `notify-login`(로그인 안내), `notify-service_down`, `notify-service_back`은 그 알림을 시켰다는 뜻이고 도착했다는 뜻이 아니다. 알림 줄의 끝에 `-failed`가 붙은 줄이 이어지면 보내지 못한 것이다(폰은 구독이나 VAPID 키가 없거나, `<SVC>`의 Keychain을 읽지 못했거나, 푸시 서비스가 받지 않았거나, 설치된 `pbl-gateway`가 `--notify`를 모르는 옛 버전인 경우다). 세 번까지 다시 보낸다. `test-mac-…`, `test-phone-…`은 시험 알림의 결과다(`sent`, `failed`, 화면 사용자가 없으면 `nobody`).

고장을 고친 뒤 늘어난 간격을 기다리지 않으려면 `sudo /usr/local/lib/pbl/pbl-keeper.sh release`를 한다. 다음 1분 안에 다시 켠다. `run`은 터미널에서 부르지 않는다(켜진 서비스가 터미널에 묶인다).

**지킴이만 지우기:** 아래 명령이 `/etc/crontab`에서 그 한 줄을 지우고(남는 줄이 없으면 파일도 지운다) 기록을 지운다. 서비스는 그대로 둔다. 그 뒤로는 꺼져도 저절로 켜지지 않는다. 다음 설치가 지킴이를 다시 넣는다.

```bash
sudo /usr/local/lib/pbl/pbl-keeper.sh uninstall
```

**같은 바이너리와 plist로 재시작:** 두 파일을 교체하지 않았고 작업이 이미 launchd에 등록된 상태라면, 설정만 바꾼 경우처럼 `sudo launchctl kickstart -k gui/$(id -u <SVC>)/local.pbl.gateway`로 다시 띄울 수 있다. 업그레이드에는 [6-1절](#6-1-업그레이드)의 순서를 적용한다.

**정지 상태(HALT) 해제:** 서비스가 떠 있고 `status`가 정지 코드를 보일 때다. 원인을 본 뒤 `pblx resume --codes <CODE>`(코드별 조치는 CONTRACT §8.14). 조사 없이 resume하지 않는다. `OWNER_HALT`는 소유자가 건 정지이고 섀도 오류가 아니다. `refused: OWNER_HALT halted-meanwhile`은 재개가 도는 동안 폰이나 Mac에서 정지를 다시 눌렀다는 뜻이다. 정지는 그대로 있다. 풀려면 `status`를 다시 보고 `resume`을 다시 한다.

**재개를 기록하지 못했을 때(#118):** 둘 다 저장 공간과 폴더 권한을 먼저 본다. 15초 넘게 기다렸다가(그 사이 메모리의 정지가 장부에 써진다) `status`를 다시 보고 그 코드로 `resume`을 다시 한다. 바로 하면 `codes-mismatch`나 `not-halted`로 거부될 수 있다. 기다린 뒤에도 그 거부가 되풀이되면 서비스를 재시작하고 `status`부터 다시 한다(`status`에 `LEDGER_CHAIN_BROKEN`이 보이지 않아도 같다).

- `refused: - halts-file-write-failed`: 풀려는 정지를 `ledger.halts`에 적지 못해 재개를 시작하지 않았다. 장부에 `RESUME`이 없고 정지는 그대로다.
- `refused: LEDGER_WRITE_FAILED ledger-write-failed`: `RESUME`의 쓰기가 오류로 답했다. 정지는 그대로이고 재시작해도 남는다. `status`에 `LEDGER_WRITE_FAILED`가 더해지고, 주문을 ack하고 풀던 코드(`UNKNOWN_ORDER`, `RECONCILE_MISMATCH`)는 `LEDGER_WRITE_FAILED`로 바뀔 수 있다. `LEDGER_WRITE_FAILED` 하나만 남았으면 앵커 쓰기만 실패해 앞의 정지는 풀린 것일 수도 있다. 이 거부 바로 뒤 `status`에 `LEDGER_CHAIN_BROKEN`이 나오면 `--recover`를 하기 전에 서비스를 재시작한다. 장부가 멀쩡하면 `LEDGER_WRITE_FAILED`로 바뀌어 열린다.
- `resume`이 `ok`로 끝난 순간 서비스가 죽었으면 재시작한 뒤 같은 정지가 한 번 더 걸려 있을 수 있다. 똑같이 푼다.

**ack가 `LEDGER_WRITE_FAILED ledger-write-failed`로 거부됐을 때(#196):** 거부된 ack도 장부에 남아 유효할 수 있다. 그 자리에서 유효한 경우도 있고, 서비스가 재시작한 뒤에야 유효해지는 경우도 있다. 다시 ack하거나 재개하기 전에, 그리고 그 사이 재시작했으면 재시작한 뒤에 다시, `pblx status`로 정지 코드를 본 다음 ack가 남았는지 본다. 주문 ack는 `pblx ack --list`에 그 주문이 없으면 남은 것이다. 보유 변화 ack는 `status`와 `--list`에 나오지 않으므로 폰 앱의 기록(종류는 「전체」)에서 거부된 시각의 「보유 확인」(`POSITION_ACK`) 줄을 찾는다. 있으면 남은 것이다. 남았는데 받아들일 변화가 아니면 `pblx halt`로 멈추고 토스 화면의 보유와 주문을 보며 원인을 찾는다. 남지 않았으면 다시 ack한다.

**재시작한 뒤에도 정지가 남아 있을 때(#116):** 장부가 받지 못한 정지는 저장 폴더의 `ledger.halts`에 남고, 다시 시작하면 그 코드로 정지한 채 열린다(로그 `HALTS_RESTORED`). 로그에 `LEDGER_CHAIN_BROKEN`이나 `LEDGER_ANCHOR_MISMATCH`가 있어도 서비스가 떴으면 장부 검증은 통과한 것이라, `status`에는 `LEDGER_WRITE_FAILED`로 나온다. `--recover`를 하지 않고 `status`의 코드로 푼다. `status`에도 그 코드가 그대로 나오면 장부에 이미 기록된 정지이니 CONTRACT §8.14를 따른다. 이 두 코드가 아니면 푸는 방법은 위의 `resume` 하나다. `PLAN_INVARIANT`는 고친 빌드를 설치한 뒤에 푼다. 파일은 정지가 장부에 써지면 저절로 없어지므로 손대지 않는다. 파일이 깨졌으면(로그 `HALTS_FILE_DAMAGED`) `LEDGER_WRITE_FAILED`로 정지한다. 폰 앱에서 마지막 점검과 보유를 본 뒤 똑같이 `pblx resume --codes LEDGER_WRITE_FAILED`를 한다. 깨진 파일은 `ledger.halts.broken-<n>`으로 이름만 바뀌어 남고 다음 시작을 막지 않는다. 로그에 `HALTS_FILE_WRITE_FAILED`나 `HALTS_FILE_REMOVE_FAILED`가 나오면 저장 공간과 폴더 권한을 본다.

## 6-1. 업그레이드

이미 돌고 있는 설치를 새 태그로 올리거나 이전 태그로 되돌릴 때는 명령 하나로 한다. [별도 Terminal.app 창](#먼저-읽는다)에서 실행한다.

```bash
cd ~/Projects/portfolio-backtest-web && ops/upgrade.sh <태그>
```

- `yes`를 한 번 입력하고, 3단계에서 Mac 비밀번호를 입력한다. 빌드, 설치, 서비스 재시작, 설치 확인, `develop`으로 돌아오기, `sudo -k`까지 스크립트가 한다. 서비스 사용자가 `pblsvc`가 아니면 `--service-user <SVC>`를 붙인다.
- **마지막 줄만 보면 된다.** ✅는 성공, ⚠️는 설치는 됐지만 볼 것이 있는 것(거래 정지, 장부, 터미널에 묶인 서비스, 일부러 정지해 둔 서비스), ❌는 끝내지 못한 것이다. 중간에 나온 도구의 메시지는 로그(`.runtime/upgrade/log.txt`)에만 남긴다. 서비스가 이미 꺼져 있던 것은 실패가 아니며 그렇게 적어 준다.
- 스크립트는 서비스를 멈춘 뒤 [지킴이](#지킴이)가 켜기를 기다린다(보통 1분 안, 길면 2분). 그동안 포트가 비어 있으니 폰에서 앱을 열지 않는다. 지킴이가 켜지 못하면 직접 켜고 블록에 "터미널에 묶였음"과 지킴이가 적은 실패(명령과 코드)를 적는다. 그때는 [Dock에서 터미널을 종료하지 않는다](#서비스가-꺼졌을-때).
- 일부러 정지해 둔 서비스(`disable`)는 설치만 하고 켜지 않는다. 6절의 서비스 재개로 켠다.
- 지킴이가 없던 옛 태그로 되돌려도 지킴이를 함께 설치하고, 지킴이가 그 태그의 서비스를 켠다. `m6-install-12`로 되돌리면 그 태그의 지킴이가 함께 들어가는데, 그 지킴이는 서비스를 켜지 못한다(#200). 업그레이드가 직접 켜고 터미널에 묶인다.
- **알림이 정말 오는지 보려면** 끝에 `--test-alerts`를 붙인다(`ops/upgrade.sh <태그> --test-alerts`). 설치가 끝난 뒤 지킴이가 1~2분 안에 Mac에 「시험 알림입니다」라는 창(닫을 때까지 남는다), 폰에 「서비스가 꺼졌다가 다시 켜졌습니다」를 한 번씩 보내고(폰의 앱이 옛 버전이면 「확인할 일이 있습니다」로 보인다), 블록에 보내기의 성공과 실패가 적힌다. "보냄"은 보냈다는 뜻이니 화면에 떴는지는 직접 본다. 보내지 못했으면 ⚠️로 끝난다. 설치된 지킴이가 시험 알림을 모르는 옛 버전이면 그렇게 적고 설치는 그대로 끝난다. 옵션이 없으면 보내지 않는다.
- 결과는 "여기부터 복사" 블록으로 나오고 클립보드에도 들어간다. 그대로 에이전트에게 붙여 넣는다. 계좌 값과 주소는 들어 있지 않다.
- 설정 예시가 설치된 것과 다르면 아무것도 바꾸기 전에 멈춘다. 에이전트가 고칠 키를 알려 주면 아래 1번대로 설정을 맞춘 뒤 `--settings-checked`를 붙여 다시 실행한다.

쓰던 포트는 그대로 둔다. `ops/upgrade.sh`를 쓸 수 없을 때(다른 출력 폴더를 쓰는 설치, 이 저장소가 `.runtime/`을 무시하지 않던 `m6-install-4`까지의 태그)는 손으로 한다.

1. [3절](#3-빌드와-설치)대로 대상 태그를 빌드하고 설치한다. 설치 성공 메시지(`Done.`)를 확인한 뒤, 재시작 전에 기존 `settings.json`을 대상 태그의 설정 예시(`ops/settings.example.json`, 설치본 `/usr/local/lib/pbl/settings.example.json`)와 대조한다. [기존 설정 편집](#settingsjson) 절차로 지원하는 키와 필수 항목을 맞춘다. **지킴이가 없던 옛 태그(`m6-install-11`까지)는 그 태그의 `ops/install.sh`로 설치하지 않는다.** 서비스 사용자의 홈에 있는 링크를 root로 따라가는 결함이 있다. 태그를 체크아웃하고 빌드한 폴더에서 `develop`의 스크립트로 설치한다: `d="$(mktemp -d)" && git show develop:ops/install.sh > "$d/install.sh" && git show develop:ops/pbl-keeper.sh > "$d/pbl-keeper.sh" && bash "$d/install.sh" --source "$PWD" --service-user <SVC>`. 기존 비공개 설정값은 지원되는 항목에 그대로 두고 Keychain의 키는 보존한다. `dataDir`을 모르는 이전 태그로 롤백할 때는 `dataDir` 항목을 제거한다. 해당 태그는 `appDir/data`를 사용하므로 설치한 앱에 필요한 데이터가 있는지 확인한다.
2. [6절](#6-정지와-재개)의 서비스 정지 뒤 서비스 재개를 한다. 작업이 이미 내려가 있으면 서비스 재개부터 한다. 바이너리를 덮어쓰면 `kickstart`에서 `OS_REASON_CODESIGNING`이 날 수 있어 작업을 내렸다가 올려야 한다. 새 plist도 그때 읽는다. 끊긴 업그레이드 뒤라면 재개한 다음 `sudo /usr/local/lib/pbl/pbl-keeper.sh release`를 한다(하지 않으면 지킴이가 10분까지 쉰다).
3. [설치·재시작 후 확인](#설치재시작-후-확인)으로 설치본, 상태, Serve 응답을 확인한다. 재개 뒤 게이트웨이가 시작을 거부하면 [시작 거부 중 설치본 확인](#시작-거부-중-설치본-확인)부터 따른다.

**장부 형식과 롤백(#77):** #77 뒤의 게이트웨이는 주문 불일치(`RECONCILE_MISMATCH`)를 본 대사와, 장부를 만들기 전의 옛 주문이 목록에 있던 새 장부의 첫 대사에 새 형식(`v` 2, `unrecordedFills`)을 쓴다. 그런 행이 하나라도 있는 장부를 #77 전 태그의 바이너리로 열면 시작을 거부하고 로그에 `START LEDGER_CHAIN_BROKEN`이 나온다. **장부가 손상된 것이 아니다.** `pblx ledger init --recover`를 하지 않는다(멀쩡한 이력을 버리게 된다). `pblx ledger verify --offline`이 통과하면 이 경우이니 #77 뒤의 태그를 다시 설치한다. 장부는 그대로 이어진다. 그런 행이 없는 장부는 전처럼 롤백할 수 있다.

**정지 파일과 롤백(#116):** #116 전 태그는 `ledger.halts`를 모른다. 이 파일이 있을 때 그런 태그로 롤백하면 거기 적힌 정지가 걸리지 않으니, 롤백하기 전에 `pblx status`의 정지 코드를 적어 두고 롤백한 뒤 다시 본다. 정지가 사라졌으면 `pblx halt`로 멈추고 원인을 본다. 나중에 새 태그로 다시 올리면 남아 있던 옛 정지가 한 번 걸릴 수 있다. 원인이 이미 없으면 `resume`으로 푼다.

## 7. 장애

로그: `sudo tail -n 50 "/Users/<SVC>/Library/Application Support/pbl/gateway.log"` (시작 거부 줄에는 고정 코드, 이유 범주, 해당하는 경우 프로그램에 정의된 필드명이 나온다. 설정 값이나 경로를 보게 되면 지휘 세션에 알린다.)

서비스가 꺼졌으면 먼저 [아래 절](#서비스가-꺼졌을-때)의 지킴이 기록을 본다.

| 증상 / 로그 | 원인 | 조치 |
|---|---|---|
| 서비스가 안 뜸, 로그 `CONFIG_INVALID` | [시작 거부 이유](#config_invalid-이유)의 `reason=`을 확인한다. 새 설정 키를 옛 바이너리가 거부하는 경우도 있다 | 새 설정 키를 추가한 직후 로그에 `CONFIG_INVALID`만 나오면 [시작 거부 중 설치본 확인](#시작-거부-중-설치본-확인)부터 따른다. 이유를 고치면 지킴이가 다음 시도에서 켠다. 바로 켜려면 [지킴이](#지킴이)의 `release`를 한다. 그 전에는 지킴이가 간격을 늘려 가며 다시 시도한다(포트에 연결이 오면 launchd도 60초 이상 간격으로 다시 띄운다) |
| `OS_REASON_CODESIGNING` / `spawn failed` | 바이너리를 덮어쓴 직후 `kickstart`로 다시 시작함 | 지킴이가 두 번째 시도에서 작업을 다시 올린다(보통 2분 안). 바로 하려면 [6절](#6-정지와-재개)의 서비스 정지 뒤 재개 |
| 로그 `START LAUNCHD_SOCKET_MISSING` | launchd가 포트 소켓을 만들지 못했다(**다른 프로세스가 포트를 쥠**), 옛 plist(`NO_SUCH_SOCKET`), launchd 밖에서 직접 실행(`NOT_LAUNCHD`) | 아래 "포트가 이미 쓰일 때". 옛 plist면 [6-1절](#6-1-업그레이드)의 서비스 재시작 |
| 로그 `START LAUNCHD_SOCKET_MISMATCH` | plist 포트와 `settings.json`의 `bind`가 다르다 | 둘을 맞추고(`ops/install.sh --port`) 서비스 정지 뒤 재개 |
| `LEDGER_MISSING` | 장부 없음(L8) | 4단계 1. 옛 장부를 잃었다면 새로 만들고 섀도 기간을 다시 센다 |
| `TOKEN_LOCK_HELD` | 같은 기기에 게이트웨이가 하나 더 있음 | 다른 쪽을 끈다 |
| `LEDGER_CHAIN_BROKEN`, `LEDGER_ANCHOR_MISMATCH` | 장부 손상. 이전 태그로 롤백한 직후의 `LEDGER_CHAIN_BROKEN`은 새 장부 형식 때문일 수 있다([6-1절](#6-1-업그레이드)) | 롤백 직후면 6-1절부터 본다. 아니면 조사 뒤 6절대로 서비스를 정지하고(`disable` 포함) `pblx ledger init --recover --trading-date YYYY-MM-DD`(옛 파일은 `ledger.broken-*`로 읽기 전용 보관되고 지워지지 않는다. 도중에 실패하면 폴더를 보고 다시 돌린다). 끝나면 6절의 서비스 재개를 한다. 섀도 기간은 다시 센다 |
| 로그 `START NO_KEYS` | 키 미등록 | 4절 4단계 |
| 로그 `START KEYCHAIN_UNAVAILABLE` | `<SVC>` 세션이 없거나 Keychain이 잠김 | `<SVC>`로 로그인 상태를 확인하고 서비스 재개 |
| 정전·재부팅 뒤 안 뜸 | FileVault 잠금 해제 전(D4), 또는 `<SVC>`가 로그인하지 않음(지킴이 기록 `no-session`) | 2절 3 |
| 프로세스가 없음, 로그 없이 비정상 종료(패닉 등) | 지킴이 기록에 종료 코드가 남는다(패닉은 `exit=101`, 신호로 끝나면 `exit=signal-N`) | 지킴이가 다시 켠다. 되풀이되면 로그와 지킴이 기록을 지휘 세션에 알린다 |
| 앱이 안 열림 | Serve 해제, Tailscale 끊김 | `tailscale serve status`, Tailscale 상태 |
| `IP_NOT_ALLOWED` | 집 회선 IP 변경 | 아래 |

### 서비스가 꺼졌을 때

언제 왜 꺼졌는지는 지킴이 기록에 있다(`sudo`가 필요 없다):

```bash
tail -n 20 /var/db/pbl-keeper/log
```

| 기록 | 원인 | 조치 |
|---|---|---|
| `state=down exit=- action=bootstrap` | 작업이 launchd에서 빠졌다. 터미널을 Dock에서 종료했거나(아래) 누가 `bootout`했다 | 지킴이가 다시 올린다. 다음 줄이 `up`이면 끝이다 |
| `action=…-failed code=…`가 이어짐 | `launchctl`이 켜기를 거절했다([뜻](#지킴이)) | `no-file`이나 `link`이면 [3절](#3-빌드와-설치)대로 다시 설치한다. 다른 코드는 그 줄을 지휘 세션에 알린다 |
| `state=down exit=101` 등 `action=kickstart` | 프로세스가 그 코드로 끝났다. `2`는 시작 거부, `101`은 패닉이다 | 위 표에서 게이트웨이 로그의 코드를 본다 |
| `state=failing` | 켜도 바로 끝난다 | 게이트웨이 로그의 `START` 줄을 보고 고친 뒤 `release` |
| `state=stopped` | 일부러 정지했다 | [서비스 재개](#6-정지와-재개) |
| `state=no-session` | `<SVC>`가 로그인되어 있지 않다 | 2절 3 |
| `state=unknown`이 이어짐 | launchd의 답이 바뀌었다(macOS 업데이트 등) | 지휘 세션에 알린다. 그동안 저절로 켜지지 않고, 꺼지면 10분 뒤 알림만 간다 |
| `state=up`인데 `action=new-process`가 되풀이됨 | 자꾸 죽고 launchd가 되살린다 | 게이트웨이 로그와 `exit=`를 지휘 세션에 알린다 |
| 기록이 없거나 `state` 파일이 2분보다 오래됨 | `cron`이 지킴이를 부르지 않거나 기록을 저장하지 못한다 | `df -h /`로 디스크가 가득 찼는지 먼저 본다. 아니면 `grep pbl-keeper /etc/crontab`으로 줄이 있는지 본다. 없으면 다시 설치하고, 있으면 지휘 세션에 알린다 |

**터미널에 묶인 서비스.** macOS는 앱에서 `launchctl bootstrap`으로 올린 작업을 그 앱에 딸린 것으로 본다. 그래서 터미널에서 직접 켠 서비스는 Dock에서 터미널을 종료할 때 함께 내려간다. 2026-12-25 23:09에 이렇게 꺼져 21시간 동안 아무도 몰랐다(#177). 지킴이가 켠 서비스는 묶이지 않는다.

- 앱이 작업을 내렸는지는 시스템 로그에서 본다(zsh의 `log`는 다른 명령이므로 전체 경로로 쓴다):
  ```bash
  /usr/bin/log show --last 1d --info --style compact --predicate 'eventMessage CONTAINS "unloading job" AND eventMessage CONTAINS "local.pbl.gateway"'
  ```
  `unloadJobs: unloading job … local.pbl.gateway`가 보이면 그 시각에 앱이 종료되며 내려간 것이다.
- 업그레이드 결과에 "터미널에 묶였음"이 있으면 Dock에서 터미널을 종료하지 않는다. 묶임을 풀려면 지킴이가 도는 것을 확인한 뒤(위 표의 마지막 줄) 6절의 서비스 정지와 재개를 한다. 그러면 지킴이가 다시 켠다. **설치본이 `m6-install-12`이거나 결과에 "지킴이가 시간 안에 켜지 못함"이 있으면, 까닭을 알고 고칠 때까지 하지 않는다.** 그 지킴이는 다시 켜지 못해 서비스가 꺼진 채 남을 수 있다. 이미 했으면 [6절](#6-정지와-재개)의 "지킴이가 켜지 못하는 Mac"의 명령으로 올린다.

### CONFIG_INVALID 이유

| `reason=` 범주 | 조치 |
|---|---|
| `STORAGE_UNAVAILABLE` | 서비스의 저장 폴더 `<DIR>`가 있고 서비스 사용자가 상위 폴더를 통과할 수 있는지 확인한다. |
| `STORAGE_IN_WORK_TREE` | 저장 폴더와 그 상위 중 `.git`이 있는 곳을 확인한다. [3절](#3-빌드와-설치)의 서비스 사용자 전용 위치에 저장 폴더를 둔다. |
| `STORAGE_PERMISSIONS` | [4절](#4-소유자-명령-순서)의 폴더 확인 절차로 `<DIR>` 소유자와 권한을 확인하고 서비스 사용자 소유 0700으로 바로잡는다. |
| `SETTINGS_UNREADABLE` | `<DIR>/settings.json`이 있고 서비스 사용자가 UTF-8 파일을 읽을 수 있는지 확인한다. [설정 절차](#settingsjson)를 따른다. |
| `INVALID_JSON` | `settings.json`의 JSON 문법을 고친다. 따옴표, 쉼표, 닫는 괄호를 확인한다. |
| `UNKNOWN_FIELD` | [시작 거부 중 설치본 확인](#시작-거부-중-설치본-확인)에서 `binaries`와 `app`을 먼저 확인한다. 대상 태그의 설정 예시와 대조해 오타와 미지원 키를 [기존 설정 편집](#settingsjson) 절차로 고친다. 재시작이 성공하면 [설치·재시작 후 확인](#설치재시작-후-확인)으로 상태와 Serve 응답까지 확인한다. |
| `MISSING_FIELD` | 설치한 버전의 설정 예시와 비교해 `origin`, `rpId`와 지정한 `plan` 안의 필수 키가 빠졌는지 확인한다. |
| `DUPLICATE_FIELD` | 설정과 `plan` 안에 같은 키가 반복된 곳을 찾아 각 키를 한 번만 둔다. |
| `INVALID_VALUE` | `field=`가 있으면 해당 키의 형식과 허용 범위를 확인한다. `plan`은 내부 항목도 확인하고, `dataDir`을 지정할 때는 절대 경로를 쓴다. 필드명이 없으면 설정 전체를 설치된 예시와 대조한다. |
| `BIND_NOT_LOOPBACK` | `bind`를 plist와 같은 루프백 주소와 포트(기본 `127.0.0.1:8787`)로 맞춘다. |
| `APP_DIR_UNAVAILABLE` | 지정한 `appDir`이 설치된 앱의 폴더를 가리키고 서비스 사용자가 경로에 접근할 수 있는지 확인한다. |
| `APP_DIR_OVERLAP` | 앱을 별도 설치 폴더에 두고 `appDir`과 `<DIR>`이 서로 같거나 한쪽이 다른 쪽을 포함하지 않게 한다. |
| `LAUNCHD_SOCKET_MISSING`, `LAUNCHD_SOCKET_MISMATCH` | 위 장애 표에서 같은 이름의 `START` 행을 따른다. |
| `TOKEN_LOCK_UNAVAILABLE` | 서비스 사용자가 `<DIR>`에 쓸 수 있는지와 `token.lock`의 종류·권한을 확인한다. |
| `LEDGER_UNAVAILABLE` | 서비스 사용자가 기존 장부에 접근할 수 있는지와 저장 공간 상태를 확인한다. 원인을 모르면 서비스를 정지하고 지휘 세션에 알린다. |
| `WEBAUTHN_CONFIG` | [설정 절차](#settingsjson)대로 `origin`의 HTTPS 호스트와 `rpId`가 일치하는지 확인한다. |
| `ADMIN_SOCKET_UNAVAILABLE` | 서비스 사용자가 `<DIR>`에 쓸 수 있는지와 기존 게이트웨이가 관리 소켓을 사용 중인지 확인한다. `admin.sock` 자리에 일반 파일이나 링크가 있으면 지휘 세션에 알린다. |
| `HTTP_SOCKET_UNAVAILABLE` | [4절의 서비스 시작 단계](#4-소유자-명령-순서)에서 launchd 상태를 확인한다. 포트가 다른 프로세스에 잡혀 있으면 [포트 장애 절](#포트가-이미-쓰일-때-침해로-본다)을 따른다. |

### `IP_NOT_ALLOWED` 뒤

읽기가 멈춘 상태다. **순서를 지킨다:**

1. 토스 화면에서 현재 집 회선 IP를 허용 IP에 등록한다(반영 시간은 실측 없음).
2. [6절](#6-정지와-재개)의 같은 바이너리와 plist로 재시작 절차를 따른다.
3. `pblx status`로 정지 코드를 확인한 뒤 `pblx resume --codes <status에 나온 코드 전부>`

정지는 게이트웨이 안의 래치라 **재시작으로만 풀린다.** 그래서 IP가 반영되기 전에 resume하면 다시 래치되고, 그 뒤의 resume은 모두 `read-failed`로 끝난다. 그때는 **2번 재시작부터 다시** 한다(반영을 기다린 뒤). 재시작 없이 resume만 되풀이하지 않는다.

### 포트가 이미 쓰일 때 (침해로 본다)

게이트웨이가 아닌 프로세스가 포트(`127.0.0.1:8787`)를 쥐고 있으면, Tailscale Serve가 폰의 요청과 로그인 쿠키를 그 프로세스에 넘긴다. 그래서 **원인을 알기 전에는 침해로 보고, 폰의 로그인 세션을 모두 폐기한다.** 표시: 로그 `START LAUNCHD_SOCKET_MISSING`, 카나리 `the port is held by ... another account`.

1. 폰에서 앱을 열지 않는다. 열려 있으면 닫는다.
2. 누가 쥐는지 본다(별도 Terminal.app 창):
   ```bash
   sudo lsof -nP -iTCP:8787 -sTCP:LISTEN
   ```
   `launchd`(root)나 `pbl-gatew`(`<SVC>`)가 아닌 줄이 있으면 그것이 원인이다. 명령 이름, 사용자, PID를 적어 둔다(지휘 세션에는 명령 이름과 사용자만 준다).
3. 그 프로세스를 끝낸다: `sudo kill <PID>`. 개발 계정의 에이전트가 띄운 것일 수 있다. 무엇이었는지 지휘 세션에 알린다.
4. 서비스를 다시 올리고(6절 서비스 정지 뒤 재개), **다른 일보다 먼저, 같은 창에서 곧바로** 폰 로그인을 전부 폐기한다. 지킴이가 켤 때까지 되풀이하다가 뜨는 순간 폐기한다:
   ```bash
   until pblx sessions revoke; do sleep 1; done
   ```
   2분이 지나도 끝나지 않으면 Ctrl-C로 멈춘다. `pblx status`도 응답하지 않으면 3번 뒤에 또 다른 프로세스가 포트를 쥔 것이다. 2번으로 돌아간다.
   포트를 쥔 프로세스가 쿠키를 받았을 수 있고, 진짜 게이트웨이가 뜬 순간부터 폐기 전까지 그 쿠키가 통한다(루프백으로 직접 보내도 된다). 세션은 서버에서 지워지므로 폐기 뒤에는 그 쿠키를 쓸 수 없다. 패스키는 프로세스가 가져갈 수 없으므로 폐기하지 않아도 된다. `sessions revoked`가 나온 뒤 `pblx status`를 본다.
5. **폰을 정리한다.** 포트를 쥔 프로세스는 진짜 앱 주소로 응답을 보냈으므로 폰에 다른 스크립트나 서비스 워커를 남겼을 수 있다. 세션 폐기로는 지워지지 않는다. 다시 로그인하기 전에:
   - 홈 화면의 앱을 지운다.
   - Safari 설정 → 고급 → 웹사이트 데이터에서 앱 주소(`<기기>.<tailnet>.ts.net`)의 데이터를 지운다.
   - Safari로 앱 주소를 다시 열어 홈 화면에 추가한다.
6. `pblx status`의 정지 코드와, 다시 로그인한 뒤 폰 앱의 홈(정지 주체)·리밸런싱(건너뛴 계획)·목표(대기 중 변경) 화면을 보고, 그사이 소유자가 하지 않은 정지·건너뛰기·목표 변경이 있었는지 확인한다. 있으면 되돌리고(목표 대기 취소 등) 지휘 세션에 알린다.
7. 경계 점검(4절 7)을 다시 돌려 포트 항목이 PASS인지 본다.

launchd가 포트를 쥐는 것은 plist가 올라가 있는 동안뿐이다. 서비스를 멈춘 동안(`bootout`)과 재부팅 뒤 `<SVC>`가 로그인하기 전에는 포트가 비어 있다. 그 사이에 폰으로 앱을 열지 않는다.

## 8. 토스 키 기한과 갱신

키 유효 기간은 발급 뒤 **1년**이다(소유자 확인, [M5 결과](../m5/results.md)). 만료 뒤의 동작은 측정하지 않았으므로 점검이 실패하고 정지될 수 있다고 본다. **발급일 + 11개월**에 달력 알림으로 시작한다.

1. 토스 화면에서 새 키를 발급한다(화면 경로는 M5에 기록 없음). 새 키에도 허용 IP가 적용되는지 확인한다.
2. `pblx key import`로 새 값을 넣는다. 서비스가 떠 있으면 `refused: - stored-restart-required`가 나온다. **실패가 아니다.** 새 키는 Keychain에 저장됐고 다음 시작에 쓰인다(시험으로 확인한 동작).
3. [6절](#6-정지와-재개)의 같은 바이너리와 plist로 재시작 절차를 따른다.
4. `pblx status`와 `pblx toss shape-check`로 정상 점검을 확인한다. 옛 키가 이미 만료돼 `AUTH_INVALID`로 정지해 있었다면 재시작 뒤 `pblx resume --codes AUTH_INVALID --confirm-single-issuer`를 한다.
5. 옛 키를 토스에서 폐기한다. 새 발급일을 달력에 적는다.

## 9. 섀도 기간 세는 법 (D5, D5 보충)

- 시작: 장부의 **첫 `RECONCILE{ok=true}`**. 첫 대사가 정지했으면 그 정지의 **`RESUME` 뒤**부터 센다. 첫 대사의 `UNKNOWN_ORDER`는 설치 절차라 오류가 아니다.
- 완료: 시작부터 **14일 연속** 중 점검을 마친 NYSE 거래일이 **10일 이상**이고, 오류 다섯 종류가 **0**: `OWNER_HALT`가 아닌 정지, 놓친 점검, 재현 차이, 체인 실패, 분류 안 된 응답.
- 정전 등 기록된 중단은 오류로 세지 않고 기간을 늘린다(D4).
- 확인: `pblx shadow report --redacted`, `pblx shadow verify`. 끝에 `--redacted` 보고를 에이전트에게 전달한다. 읽기가 멈춘 동안(`IP_NOT_ALLOWED`, 키 없음, 달력 오류)에는 보고가 거부된다. 원인을 고친 뒤 다시 뽑는다.
- 게이트웨이는 시작할 때마다 세션을 모두 폐기한다. 재부팅·업그레이드·`kickstart` 뒤에는 폰에서 패스키로 다시 로그인한다.
- 이 기간에 Mac을 켜 두고 `<SVC>` 세션을 유지한다.

## 10. 백업하지 않는 것

소유자 부담을 줄이려고 **백업하지 않는다.** 외부 디스크도 두지 않는다. 장부(`ledger.db`)를 잃으면 `LEDGER_MISSING`이 나고, 새 장부를 만든 뒤 섀도 기간을 처음부터 센다. 키를 잃으면 새로 발급해 가져온다. 패스키는 폰에서 다시 등록한다. 이 위험은 소유자가 받아들인 것이다. M7(실주문) 전에 다시 정한다.

## 11. 제거

되돌리기 어려운 것(장부, 키)은 마지막에 하고, 지우기 전에 한 번 더 생각한다.

지킴이를 먼저 지운다. 남아 있으면 내린 서비스를 다시 켠다.

```bash
sudo /usr/local/lib/pbl/pbl-keeper.sh uninstall   # /etc/crontab의 한 줄과 /var/db/pbl-keeper
sudo launchctl bootout gui/$(id -u <SVC>)/local.pbl.gateway
tailscale serve reset      # 이 기기의 다른 Serve 설정도 모두 지운다
sudo rm "/Users/<SVC>/Library/LaunchAgents/local.pbl.gateway.plist"
sudo rm -r /usr/local/lib/pbl
```

그다음 선택:

- 토스 화면에서 키를 폐기하고 허용 IP를 지운다.
- `<SVC>`의 Keychain 항목(서비스 이름 `pbl-gateway`)은 사용자를 지우면 함께 없어진다.
- 장부와 `<DIR>` 전체는 `<SVC>` 사용자를 시스템 설정에서 삭제할 때 같이 지운다. 장부는 되돌릴 수 없다.
