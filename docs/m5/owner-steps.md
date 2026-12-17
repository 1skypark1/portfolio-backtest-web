# M5 소유자 작업 순서 (3-2부터)

키트 경로는 `~/Projects/pbl-m5-kit`이다. 설명과 근거는 [런북](runbook.md)에 있다.

**멈춤 규칙:** "멈춤"이 나오면 재시도하지 말고 코드나 상태만 `results.md`에 적고 멈춘다.

**쓰지 않는 값:** 키, 토큰, 계좌번호, 잔고, IP, 실제 장비 이름은 어디에도 붙여 넣지 않는다.

## A. 키트 최신화 (지금 키트에는 `--reveal`이 없다)

1. 터미널에서 실행한다.

   ```bash
   cd ~/Projects/pbl-m5-kit
   git fetch origin
   git checkout --detach origin/main
   cd tools/m5-probe
   npm ci
   npm test
   ```

   - `pass 43`, `fail 0`, `skipped 0`이 나와야 한다. 아니면 멈춤.

2. 설정 파일을 교체한다. 잔고 대조에 필요한 `get-buying-power`와 `get-orders`가 추가된다.

   ```bash
   cat > toss-read/config.local.json <<'EOF'
   {
     "baseUrl": "https://openapi.tossinvest.com",
     "auth": { "header": "Authorization", "scheme": "Bearer" },
     "extraHeaders": { "X-Tossinvest-Account": "TOSS_ACCOUNT_SEQ" },
     "params": {},
     "endpoints": [
       { "id": "get-accounts", "path": "/api/v1/accounts", "query": [] },
       { "id": "get-holdings", "path": "/api/v1/holdings", "query": ["symbol"] },
       { "id": "get-prices", "path": "/api/v1/prices", "query": ["symbols"], "skipInRunAll": true },
       { "id": "get-buying-power", "path": "/api/v1/buying-power", "query": ["currency"], "skipInRunAll": true },
       { "id": "get-orders", "path": "/api/v1/orders", "query": ["status", "symbol", "from", "to", "cursor", "limit"], "skipInRunAll": true }
     ]
   }
   EOF
   ```

3. 확인한다. `DRY-RUN` 두 줄이 나와야 한다.

   ```bash
   npm run -s toss-read -- run-all --dry-run
   ```

4. 이 문서를 폰이나 편집기에 열어 둔다.

5. **Claude 앱의 모든 세션을 멈추거나 앱을 종료한다.** 15번까지 켜지 않는다.

6. 이 터미널 창을 닫는다.

## B. 토큰과 읽기 호출 (창 1)

7. 새 터미널 창을 연다(창 1).

   ```bash
   cd ~/Projects/pbl-m5-kit/tools/m5-probe
   unsetopt XTRACE VERBOSE
   setopt HIST_IGNORE_SPACE
   read -rs "TOSS_CLIENT_ID?클라이언트 ID: "; echo
   read -rs "TOSS_CLIENT_SECRET?클라이언트 시크릿: "; echo
   read -r  "TOSS_TOKEN_URL?토큰 URL: "
   ```

   - 토큰 URL에는 `https://openapi.tossinvest.com/oauth2/token`을 넣는다.

8. **토큰을 발급한다. 아래 블록은 한 번만 실행한다.**

   ```bash
   if [[ $TOSS_CLIENT_ID =~ ^[A-Za-z0-9._~+/=:-]+$ && $TOSS_CLIENT_SECRET =~ ^[A-Za-z0-9._~+/=:-]+$ \
         && $TOSS_TOKEN_URL =~ ^https://([a-z0-9-]+[.])*tossinvest[.]com/[a-z0-9/_-]*oauth2/token$ ]]; then
     TOSS_ACCESS_TOKEN=$(
       {
         printf 'data-urlencode = "grant_type=client_credentials"\n'
         printf 'data-urlencode = "client_id=%s"\n' "$TOSS_CLIENT_ID"
         printf 'data-urlencode = "client_secret=%s"\n' "$TOSS_CLIENT_SECRET"
       } | curl -q -sS --proto '=https' --max-time 20 -K - "$TOSS_TOKEN_URL" |
         node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let j;try{j=JSON.parse(s)}catch{console.error("response is not JSON");process.exit(1)}if(typeof j.access_token==="string"&&j.access_token){process.stdout.write(j.access_token)}else{const e=typeof j.error==="string"&&/^[a-z_-]{3,40}$/.test(j.error)?j.error:"none";console.error("no access_token; error code: "+e);process.exit(1)}})'
     )
   else
     echo "입력에 예상 밖의 문자가 있거나 토큰 URL 형식이 다르다. 중단." >&2
   fi
   unset TOSS_CLIENT_ID TOSS_CLIENT_SECRET TOSS_TOKEN_URL
   [[ -n $TOSS_ACCESS_TOKEN ]] && export TOSS_ACCESS_TOKEN && echo "토큰 변수 설정됨(길이 ${#TOSS_ACCESS_TOKEN})"
   ```

   - `토큰 변수 설정됨`이 나오면 다음으로 간다.
   - `access_denied`나 그 밖의 오류, `중단`이 나오면 멈춤.

9. 토큰을 확인한다.

   ```bash
   npm run -s toss-read -- check
   ```

   - `TOSS_ACCESS_TOKEN: set`이어야 한다.
   - 이 시점에는 헤더 줄의 `NOT SET`과 끝의 오류 코드는 정상이다.

10. 계좌 순번을 얻는다.

    ```bash
    npm run -s toss-read -- call get-accounts --reveal accountSeq
    ```

    - `revealed accountSeq:` 뒤에 나온 숫자 중 쓸 계좌의 것을 고른다.

11. 고른 순번을 넣는다.

    ```bash
    read -r "TOSS_ACCOUNT_SEQ?계좌 순번: "; export TOSS_ACCOUNT_SEQ
    ```

12. 읽기 호출을 한다. 각 줄을 1초 이상 띄워 하나씩 실행한다.

    ```bash
    npm run -s toss-read -- run-all --save
    ```

    ```bash
    npm run -s toss-read -- call get-buying-power --query currency=USD --save
    ```

    ```bash
    npm run -s toss-read -- call get-orders --query status=OPEN --save
    ```

    ```bash
    npm run -s toss-read -- call get-orders --query status=CLOSED --save
    ```

    ```bash
    npm run -s toss-read -- call get-prices --query symbols=QLD,SPY --save
    ```

    - `get-holdings`가 `200 (ok)`이면 잔고 조회 성공이다.
    - 401, 403, 429, 5xx, 리다이렉트가 나오면 멈춤.
    - 출력에 금액이나 계좌번호가 보이면 멈춤.

13. 각 호출의 상태 코드와 `shape` 필드 이름을 `results.md`에 옮긴다. 대조 항목은 아래 표에 있다.

14. 토큰을 지운다.

    ```bash
    unset TOSS_ACCESS_TOKEN TOSS_ACCOUNT_SEQ
    ```

15. **창 1을 닫는다.** 이제 Claude 세션을 다시 켜도 된다.

### 대조 표시 (`results.md`에 `N 일치` 또는 `N 차이: …`)

| N | 볼 것 |
|---|---|
| 1, 2, 3, 10 | 내려받은 명세로 에이전트가 확인했다(버전 1.2.28). `에이전트 확인`이라고 적는다. |
| 4 | [overview](https://openapi.tossinvest.com/openapi-docs/overview.md) "에러 응답"에 `ip-not-allowed`, `token-revoked`, `request-in-progress`, `idempotency-key-conflict`, `order-hours-closed`, `rate-limit-exceeded`가 있는가 |
| 5 | overview "Rate Limits"가 ACCOUNT 1, ASSET 5, ORDER_HISTORY 5, ORDER_INFO 6, MARKET_DATA 15, MARKET_INFO 3인가 |
| 6 | holdings 필드에 현금이 없고, buying-power에 `cashBuyingPower`가 있는가 |
| 7 | prices 필드에 `timestamp`가 있는가 |
| 8 | `S4 또는 M6로 넘김`이라고 적는다 |
| 9 | [faq](https://openapi.tossinvest.com/openapi-docs/faq.md) "주문 · 체결 조회" 첫 줄에 앱·WTS 주문도 포함된다는 문구가 있는가 |
| 11 | 주문이 있으면 `execution` 아래 필드가 [표](../m6/toss-shape.md#경로와-키-읽기만-모든-응답은-result-아래-숫자는-문자열-decimal)와 같은가. 없으면 `주문 없음` |

## C. Tailscale 설치 (Mac에 아직 없다)

16. [tailscale.com/download](https://tailscale.com/download)에서 Mac용을 설치하고 가입·로그인한다. 결제를 요구하면 멈춤.

17. 관리 콘솔에서 장비 이름과 tailnet 이름을 확인한다. 실명, 주소, 직장, 증권사, 계좌가 들어 있으면 **HTTPS를 켜기 전에** 바꾼다(예: `host-a`).

18. 관리 콘솔에서 MagicDNS와 HTTPS 인증서를 켠다.

19. 터미널에서 확인한다.

    ```bash
    tailscale status
    ```

    ```bash
    tailscale funnel status
    ```

    - 이 Mac이 연결되어 있어야 한다.
    - 출구 노드가 지정되어 있으면 해제한다.
    - Funnel에 열린 항목이 있으면 해제하고 멈춤.
    - `tailscale` 명령이 없으면 앱이 안내하는 CLI 설치를 먼저 한다.

20. iPhone과 iPad에 Tailscale을 설치하고 같은 계정으로 로그인한다. VPN 구성 추가를 허용한다.

21. Mac에서 `tailscale status`를 다시 실행해 iPhone이 보이는지 확인한다.

## D. device-check 서버 (창 A, 창 B)

22. 새 창 A에서 서버를 띄운다. 이름은 17번에서 정한 것이다. 창 A는 계속 켜 둔다.

    ```bash
    cd ~/Projects/pbl-m5-kit/tools/m5-probe
    export DEVICE_CHECK_ORIGIN="https://<장비이름>.<tailnet이름>.ts.net"
    npm run device-check
    ```

    - `loopback only`와 `127.0.0.1:8787`이 나와야 한다.

23. 새 창 B에서 Serve를 연다.

    ```bash
    export DEVICE_CHECK_ORIGIN="https://<장비이름>.<tailnet이름>.ts.net"
    tailscale serve --bg 8787
    tailscale serve status
    curl -sS "$DEVICE_CHECK_ORIGIN/api/config" | head -c 300; echo
    ```

    - `serve status`의 주소가 `DEVICE_CHECK_ORIGIN`과 같아야 한다.
    - `curl` 응답의 `rpID`가 호스트 이름과 같아야 한다.

24. iPhone에서 접속을 확인한다.

    | 상태 | 결과 |
    |---|---|
    | Tailscale 켬, Safari로 주소 열기 | 열려야 한다 |
    | Wi-Fi 끔, Tailscale 켬 | 열려야 한다 |
    | **Tailscale 끔** | **열리지 않아야 한다** |

    - Tailscale을 껐는데 열리면 창 B에서 `tailscale serve reset`을 실행하고, 창 A를 Ctrl-C로 끄고 멈춤.
    - 인증서 경고가 나오면 멈춤.

## E. 패스키 (iPhone)

25. Tailscale을 켜고 Safari로 주소를 연다. `home-screen app (standalone)`이 `no`인지 본다.

26. 공유 버튼에서 "홈 화면에 추가"를 한다. Safari 탭을 닫고 아이콘으로 연다. `yes`여야 한다.

27. 순서대로 누르고 결과를 `results.md` 8번 표에 적는다.

    | 순서 | 어디서 | 할 일 |
    |---|---|---|
    | a | Safari 탭 | "패스키 등록" 후 Face ID. 시간, `deviceType`, `backedUp`을 적는다 |
    | b | Safari 탭 | "패스키로 인증" |
    | c | 홈 화면 앱 | "패스키로 인증" |
    | d | 홈 화면 앱 | "세션 확인" |
    | e | 홈 화면 앱 | 앱을 위로 밀어 종료하고 다시 열어 "세션 확인" |
    | f | Safari 탭 | "세션 확인" |
    | g | 홈 화면 앱 | "서버의 패스키·구독·기록 지우기" 후 "패스키 등록", "패스키로 인증" |

    - g가 성공해야 완료 조건을 채운다.
    - 홈 화면 앱에서 패스키 창이 안 뜨거나 반복 실패하면 오류 이름을 적고 패스키는 멈춤. 푸시는 계속해도 된다.

## F. 푸시 (iPhone, 창 B)

28. 홈 화면 앱에서 "알림 허용 및 구독"을 누르고 허용한다. 구독 실패나 푸시 서비스의 403, 410이 나오면 멈춤.

29. 상황마다 "관찰 상황"을 고르고 **최소 3회** 보낸 뒤 "배너가 보였다/안 보였다"를 누른다.

    | 상황 | 만드는 법 | 보내는 곳 |
    |---|---|---|
    | 앱 열림 | 앱을 보는 채로 | 앱 버튼 |
    | 백그라운드 | 홈 화면으로 나가서 | 창 B |
    | 앱 종료 | 앱을 위로 밀어 종료 | 창 B |
    | 화면 잠금 | 잠근 뒤 | 창 B |
    | 집중 모드 | 집중 모드를 켠 뒤 | 창 B |

    창 B 명령은 다음과 같다.

    ```bash
    curl -sS -X POST -H "Origin: $DEVICE_CHECK_ORIGIN" -H "Content-Type: application/json" -d '{}' http://127.0.0.1:8787/api/push/test
    ```

30. 문구가 정확히 `검토할 계획이 있습니다`인지, 알림을 누르면 홈 화면 앱이 열리는지 확인한다.

31. 앱 하단 "요약 만들기"의 출력을 읽어 장비 이름과 IP가 없는지 본 뒤 `results.md`에 옮긴다.

## G. 하루 뒤

창 A와 Serve를 그대로 둔다. Mac이 잠들지 않게 하거나, 꺼졌다면 22번으로 서버를 다시 띄운다.

32. 홈 화면 앱에서 "패스키로 인증"을 한다(8번 표의 h).

33. 창 B의 29번 명령으로 푸시를 한 번 보내고 도착 여부를 적는다.

## H. 정리

34. 창 A에서 Ctrl-C를 누른다.

35. 창 B에서 Serve를 내리고 확인한다. 둘 다 비어 있어야 한다.

    ```bash
    tailscale serve reset
    tailscale serve status
    tailscale funnel status
    ```

36. 실험 데이터를 지운다.

    ```bash
    cd ~/Projects/pbl-m5-kit/tools/m5-probe
    rm -rf device-check/.state out
    ```

37. iPhone에서 Device Check 앱을 삭제하고, 설정의 암호 항목에서 실험용 패스키를 지운다.

38. 기록을 저장소 밖 폴더로 옮기고 키트 워크트리를 치운다. 지금 `results.md`는 키트 안에 있다. 실계좌 결과는 저장소에 들어가지 않는다([ADR 0003](../adr/0003-publish-from-a-rewritten-repository.md)).

    ```bash
    mkdir -p ~/Documents/pbl-private
    cp ~/Projects/pbl-m5-kit/docs/m5/results.md ~/Documents/pbl-private/m5-results.md
    rm ~/Projects/pbl-m5-kit/docs/m5/results.md
    cd ~/Projects/portfolio-backtest-web
    git -C ../pbl-m5-kit status --short --ignored
    ```

    - 처음 보는 파일이 있으면 내용을 확인한다. 없으면 치운다. `--force`는 쓰지 않는다.

    ```bash
    git worktree remove ../pbl-m5-kit
    ```

39. 일주일 동안 하루 한 번 IP를 보고, 비밀번호 관리자의 값과 눈으로 비교해 "같음/다름"만 적는다.

    ```bash
    curl -4 -s https://api.ipify.org; echo
    ```

40. 에이전트에게 `~/Documents/pbl-private/m5-results.md`의 값 없는 요약(상태 코드, 필드 이름, 일치·차이 표시)만 알려 준다. 파일은 커밋하지 않는다.
