# M6 소유자 설치 순서

설명과 근거는 [런북](runbook.md)에 있다. 이 문서는 하는 일만 순서대로 적는다. 서비스 사용자 이름은 `pblsvc`, 릴리스 태그는 `m6-install-1`이다.

**멈춤 규칙:** "멈춤"이 나오면 재시도하지 말고, 나온 코드나 문구만 채팅으로 알리고 멈춘다.

**쓰지 않는 값:** 키, 토큰, 계좌번호, 잔고, IP, 기기·tailnet 이름은 채팅이나 파일 어디에도 붙여 넣지 않는다.

**창 규칙:** `sudo`와 `pblx` 명령은 모두 **별도 Terminal.app 창**에서만 돌린다. Claude 앱의 터미널 패널에서는 돌리지 않는다. 한 번에 작업을 끝내면 그 창에서 `sudo -k`를 친다.

## A. 준비 (한 번)

1. Tailscale 관리 화면에서 MagicDNS와 HTTPS 인증서를 켠다. 앱 주소 `https://<기기>.<tailnet>.ts.net`을 메모장에만 적어 둔다.
2. 토스 화면에서 지금 집 회선 IP가 허용 IP에 있는지 본다.
3. Mac 시스템 설정: "정전 후 자동 시동" 켬, 잠자기 끔(디스플레이만 꺼지게).
4. 달력에 토스 키 **발급일 + 11개월** 알림을 건다.

## B. 서비스 사용자

5. 시스템 설정 → 사용자 및 그룹 → 사용자 추가. 종류 **표준**, 이름 `pblsvc`, 비밀번호는 내 계정과 다르게.
6. 빠른 사용자 전환으로 `pblsvc`에 로그인한다. 로그아웃하지 않고 내 계정으로 전환한다.

## C. 빌드

7. Terminal.app 새 창(이하 "창")에서 평소 쓰는 저장소 폴더로 간다.

   ```bash
   cd ~/Projects/portfolio-backtest-web
   git fetch origin --tags
   git checkout m6-install-1
   . "$HOME/.cargo/env"
   cargo build --release --locked -p pbl-gateway -p pbl
   npm ci && npm run build
   ```

   - 오류가 나면 멈춤.

## D. 설치

8. 같은 창에서:

   ```bash
   ops/install.sh --service-user pblsvc
   ```

   - 계획이 나오면 읽고 `yes`를 입력한다. 거절 문구가 나오면 멈춤.
9. 저장소를 원래 브랜치로 돌린다.

   ```bash
   git checkout main
   ```

## E. 설정 파일

10. 예시를 복사하고 편집기를 연다.

    ```bash
    sudo -u pblsvc -H cp /usr/local/lib/pbl/settings.example.json "/Users/pblsvc/Library/Application Support/pbl/settings.json"
    sudo -u pblsvc -H nano "/Users/pblsvc/Library/Application Support/pbl/settings.json"
    ```

11. `REPLACE_`로 시작하는 값을 모두 바꾼다.
    - `origin`: `https://<기기>.<tailnet>.ts.net`
    - `rpId`: `<기기>.<tailnet>.ts.net`
    - `ownerLogin`: Tailscale 로그인 이름
    - `vapidSubject`: `mailto:` 뒤에 내 이메일
    - 저장: `Ctrl-O`, Enter, `Ctrl-X`.
12. 확인한다. `0`이 나와야 한다. 아니면 11번으로.

    ```bash
    sudo -u pblsvc -H grep -c REPLACE_ "/Users/pblsvc/Library/Application Support/pbl/settings.json"
    ```

13. 별칭을 만든다(이 창에서만 유효하다. 창을 새로 열면 다시 친다).

    ```bash
    alias pblx='sudo -u pblsvc -H /usr/local/lib/pbl/pbl'
    ```

## F. 장부와 서비스

14. 폴더 권한을 본다. `pblsvc 0700`이 나와야 한다. 아니면 멈춤.

    ```bash
    sudo -u pblsvc -H stat -f '%Su %Mp%Lp' "/Users/pblsvc/Library/Application Support/pbl"
    ```

15. 장부를 만든다. 날짜는 **마지막 뉴욕 거래일**(평일, 오늘 이하). 휴장일이 걸리거나 헷갈리면 더 이른 거래일을 쓴다.

    ```bash
    pblx ledger init --trading-date YYYY-MM-DD
    pblx ledger verify --offline
    ```

    - `ledger created`, `ok: 1 events`가 나와야 한다. 아니면 멈춤.
16. 서비스를 올린다.

    ```bash
    sudo launchctl bootstrap gui/$(id -u pblsvc) "/Users/pblsvc/Library/LaunchAgents/local.pbl.gateway.plist"
    pblx status
    ```

    - `status`가 응답하면 된다. 응답이 없거나 `bootstrap`이 실패하면 멈춤.
17. Tailscale Serve를 켠다.

    ```bash
    tailscale serve --bg --https=443 http://127.0.0.1:8787
    tailscale serve status
    ```

    - `serve status`에 **Funnel이 있으면** 멈춤.

## G. 키, 형태 점검, 패스키

18. 토스 키를 넣는다. client id와 secret을 차례로 붙여 넣는다(화면에 보이지 않는다).

    ```bash
    pblx key import
    ```

    - 입력 중 Ctrl-C를 눌러 화면에 글자가 안 보이면 `stty echo`를 치고 Enter.
19. 형태 점검을 돌린다.

    ```bash
    pblx toss shape-check
    ```

    - `ok: 0 differences`면 다음으로. 차이가 나오면 아래 줄을 채팅에 붙여 넣고 멈춤(항목 이름만 있고 값은 없다).

      ```bash
      sudo grep SHAPE "/Users/pblsvc/Library/Application Support/pbl/gateway.log" | tail -n 20
      ```

20. 패스키를 등록한다. 명령이 코드를 보이고 기다린다.

    ```bash
    pblx passkey enroll
    ```

    1. 폰 Safari로 앱 주소를 열고 공유 → "홈 화면에 추가".
    2. 홈 화면 앱에서 "이 기기 등록"에 코드를 넣고 패스키를 만든다.
    3. 폰과 터미널에 지문(`xxxx-xxxx-xxxx-xxxx`)이 나온다. **같을 때만** `yes`.
       - 다르거나, 폰에서 등록하지 않았는데 터미널에 지문이 나오면 `no`를 입력하고 멈춤.
    4. `approved: the passkey is active`가 나오면 폰에서 "패스키로 로그인".
    5. 알림을 받으려면 홈 화면 앱의 "알림" 스위치를 켜고 권한을 허용한다.

## H. 확인

21. 같은 Terminal.app 창에서 sudo 자격을 지우고 경계 점검을 돌린다(내 계정 권한으로 서비스 폴더와 소켓이 막혀 있는지 본다).

    ```bash
    sudo -k
    cd ~/Projects/portfolio-backtest-web && ops/canary.sh --service-user pblsvc
    ```

    - `FAIL`이 하나라도 있으면 멈춤. 출력은 채팅에 그대로 붙여 넣어도 된다(비밀이 없다).
22. 폰에서 네 탭(홈, 리밸런스, 기록, 실험실)이 열리는지 본다.
23. 폰의 Tailscale을 끄고 데이터 회선으로 앱을 연다. **열리지 않아야 한다.** 열리면 멈춤. 확인 뒤 Tailscale을 다시 켠다.
24. 확인을 마쳤으면 그 창을 닫는다.

## I. 첫 대사

25. 다음 점검(장중 30분 간격)이 지나면 상태를 본다.

    ```bash
    pblx status --redacted
    ```

    - 정지가 없으면 끝.
    - `UNKNOWN_ORDER`로 정지했으면 오늘 내가 토스에서 낸 주문이다. 아래를 하고 다시 `status`를 본다.

      ```bash
      pblx ack --list
      pblx ack <목록의 orderId>
      pblx resume --codes UNKNOWN_ORDER
      ```

    - 그 밖의 코드면 `--redacted` 출력을 채팅에 붙여 넣고 멈춤.

## J. 첫날 실측 (채팅에 한 줄씩 알려 주면 된다)

26. 화면을 잠근 뒤에도 `pblx status`가 응답하는가.
27. 재부팅 → 잠금 해제 → `pblsvc` 로그인 → 내 계정 전환 뒤, `pblx status`가 응답하는가. 재부팅 뒤에는 폰에서 패스키로 다시 로그인한다.
28. 21번 경계 점검의 포트 항목이 `held by launchd or the service user only`인가.
29. 주말·휴일에 설치했다면, 다음 거래일 아침 `pblx shadow report --redacted`에 `calendar-unreadable`이 없는가.
30. 첫 장 마감 뒤 체결이 있었다면, 기록 탭의 종가 대비 차이가 토스 화면의 그날 종가와 맞는가.

## K. 섀도 기간 (14일)

- 매일: `pblx status --redacted`. 정지가 있으면 출력을 채팅에 붙여 넣는다.
- 매주: 아래 셋을 돌리고 `--redacted` 출력만 채팅에 붙여 넣는다.

  ```bash
  pblx ledger verify
  pblx shadow verify
  pblx shadow report --redacted
  ```

- Mac을 켜 두고 `pblsvc` 세션을 유지한다. 정전 뒤에는 잠금 해제 → `pblsvc` 로그인 → 내 계정 전환.
- 수동 실행 두 건: 아래 M절대로 한다. 두 건이 되면 채팅에 알린다.
- 끝: `shadow report`가 14일, 거래일 10일 이상, 오류 0이면 채팅에 알린다. 수동 실행 두 건(M절)도 끝나야 M6가 끝난다.

## L. 업그레이드 (섀도 중 한 번, 주말에)

설치한 앱(`m6-install-1`)을 main과 같은 코드(`m6-install-2`)로 올린다. 장부와 섀도 집계는 그대로 이어 간다. 설정 파일, plist, 장부 형식은 바뀌지 않았다. 미국 장이 닫힌 **주말**에 하면 놓친 점검이 생기지 않는다.

31. Terminal.app 새 창에서:

    ```bash
    cd ~/Projects/portfolio-backtest-web
    git fetch origin --tags
    git checkout m6-install-2
    . "$HOME/.cargo/env"
    cargo build --release --locked -p pbl-gateway -p pbl
    npm ci && npm run build
    ops/install.sh --service-user pblsvc
    ```

    - 빌드 오류가 나면 멈춤. 계획이 나오면 읽고 `yes`. 거절 문구가 나오면 멈춤(`the working tree is not clean`이면 `git status`에 나온 파일 이름만 채팅에 알린다).
32. 서비스를 새 바이너리로 다시 띄우고 저장소를 main으로 돌린다.

    ```bash
    sudo launchctl kickstart -k gui/$(id -u pblsvc)/local.pbl.gateway
    alias pblx='sudo -u pblsvc -H /usr/local/lib/pbl/pbl'
    pblx status --redacted
    git checkout main
    sudo -k
    ```

    - `status`가 응답하지 않거나 정지 코드가 있으면 출력을 채팅에 붙여 넣고 멈춤.
33. 새 코드로 옛 장부를 재현해 본다. 출력(`--redacted`)을 채팅에 붙여 넣는다.

    ```bash
    pblx ledger verify
    pblx shadow verify
    pblx shadow report --redacted
    ```

    - `shadow verify`에 재현 차이가 하나라도 있으면 멈춤. 그때는 섀도를 다시 셀지 함께 정한다.
34. 폰에서 홈 화면 앱을 완전히 닫았다가 다시 연다. 로그인 화면이 나오면 패스키로 로그인한다. 네 탭이 열리는지 본다.

## L2. 두 번째 업그레이드 (`m6-install-3`, M 전에, 주말에)

M절의 수동 실행 전에 앱을 `m6-install-3`으로 올린다. 모든 다리가 묶인 계획이 컷오프를 넘겨도 만료되지 않고 "실행 중"이 되었다가, 체결되면 "완료"가 되는 수정이 들어 있다([ADR 0002](../adr/0002-bound-plan-executes-past-cutoff.md)). 장부, 섀도 집계, 설정 파일, plist, 장부 형식은 그대로다. L을 아직 하지 않았으면 L을 건너뛰고 이 절만 하면 된다(`m6-install-3`에 L의 변경이 모두 들어 있다).

35. L절 31~32번을 같은 순서로 하되, 31번의 `git checkout m6-install-2` 대신 아래를 친다.

    ```bash
    git checkout m6-install-3
    ```

    - 멈춤 조건은 31~32번과 같다.
36. L절 33번을 그대로 하고 출력(`--redacted`)을 채팅에 붙여 넣는다.
    - `shadow verify`에 재현 차이가 없으면 섀도 집계는 그대로 이어 센다. 섀도 동안에는 묶인 주문이 없으므로 차이가 없어야 한다.
    - 재현 차이가 하나라도 있으면 멈춤. 그때는 L절과 같은 규칙으로 섀도를 다시 셀지 함께 정한다.
37. L절 34번을 그대로 한다.

달러가 부족한 리밸런싱에서 매도를 "매도만" 계획에 묶는 수정([#30](https://github.com/1skypark1/portfolio-backtest-web/issues/30))은 이 업그레이드에 없다. 다음 업그레이드에 포함한다.

## M. 수동 실행 두 건 (납입 계획으로)

리밸런싱 규칙이 달력이면 규칙에 따른 계획은 다음 정기 리밸런싱일까지 나오지 않는다. 대신 계좌에 USD 매수 가능 금액이 있으면 **장중 점검**마다 매수만 하는 납입 계획을 낸다. 계획은 정규장이 열린 동안(한국 시간 23:30~06:00, 미국 서머타임이 아닐 때), 컷오프(마감 60분 전, 05:00)까지만 만든다. 먼저 L2절(`m6-install-3`)을 마친다. 주말이나 장 밖에는 계획이 생기지 않는다.

38. 미리 보기: 리밸런스 탭의 "추가 자금 계산"에 넣어 둔 달러 금액을 넣는다. 매수 다리가 **두 개 이상** 나오면 그대로 둔다. 한 개거나 없으면 토스에서 환전해 달러를 더 넣고 다시 본다(목표 종목 각각 1주 이상 살 금액).
39. 평일 밤 장이 열린 뒤 첫 점검(23:40쯤, 그 뒤 약 30분 간격)에 계획이 뜨면, 리밸런스 탭에 나온 다리의 **종목, 방향, 수량 그대로** 토스 앱에서 주문한다.
    - 주문 유형은 정규장 **지정가**이고, 가격은 다리에 적힌 지정가를 쓴다. 앱 카드에는 "종가 지정가(CLS)"로 보이지만 묶임은 종목, 방향, 수량만 맞추므로 일반 지정가로 낸다. 지정가가 시세보다 높게 잡혀 있어 곧 체결된다. **시간외 종가 주문은 쓰지 않는다**(API 목록에 나오지 않아 묶이지 않는다).
    - 다리가 둘이면 **두 주문을 바로 이어서** 낸다. 다음 점검 전에 둘 다 내야 같은 계획에 묶인다.
    - 카드에 적힌 컷오프(보통 05:00, 조기 마감일은 더 이르다) 전에 낸다. 컷오프 뒤에 낸 주문은 계획에 묶이지 않고, 컷오프까지 모든 다리를 내지 않으면 계획이 만료된다.
40. 다음 점검 뒤 다리가 "묶임"으로 바뀌는지 본다. 다리가 모두 묶이면 계획이 "실행 중"이 되고, 컷오프가 지나도 만료되지 않는다. 묶인 주문이 모두 체결되면 "완료"가 된다(마감까지 체결되지 않았으면 마감 뒤 점검, 06:30쯤).
    - 묶인 주문이 체결되지 않거나 일부만 체결된 채 끝나면 계획은 "만료"가 된다. 그 건은 두 건에 들지 않으니 다른 날 다시 한다.
    - "수량이 다름"이 뜨거나 정지가 생기면 `pblx status --redacted` 출력을 채팅에 붙여 넣고 멈춤(새 창이면 13번 별칭을 먼저 친다).
    - "두 건"은 다리 두 개다. 다리 둘인 계획 하나가 "완료"되면 채워진다. 다리가 하나뿐이었으면 다른 날 한 번 더 한다. 하나 이상이 매수여야 한다(납입 계획은 모두 매수다).
41. 다리 두 개가 묶이고 계획이 "완료"되면 다음 날 기록 탭의 종가 대비 차이가 토스 화면의 종가와 맞는지 보고 채팅에 알린다.
