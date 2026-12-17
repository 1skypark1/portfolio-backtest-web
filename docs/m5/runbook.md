# M5 실행 런북

M5는 소유자가 직접 실행하는 마일스톤이다([ROADMAP](../ROADMAP.md) M5). 이 문서는 순서대로 따라 하는 체크리스트이고, 에이전트는 이 중 어느 것도 실행하지 않는다([AGENTS.md](../../AGENTS.md) "권한"). 도구는 `tools/m5-probe/`에 있다. 3-2부터 명령만 따라가려면 [소유자 작업 순서](owner-steps.md)를 쓴다.

## 먼저 읽을 것

> **키·토큰·잔고 금액을 채팅, 이슈, 커밋, PR, 스크린샷, 이 저장소의 어떤 파일에도 붙이지 않는다.** 클라이언트 ID·시크릿·액세스 토큰·계좌번호·잔고·보유 수량·허용 IP 값이 모두 해당한다. 에이전트에게 보여 주는 것도 하지 않는다. 결과를 공유할 때는 프로브가 만든 값 없는 요약과 `results.md` 양식의 칸만 쓴다.
>
> **토스 토큰은 클라이언트당 1개다. 재발급하면 이전 토큰이 즉시 무효가 된다**(ROADMAP "조사로 확정된 제약"). 지금은 쓰는 서비스가 프로브뿐이라 괜찮지만, 이후 상시 서비스(M6)가 토큰을 갖게 되면 실행 중 재발급은 금지다. 재발급은 마지막 수단이고, 하기 전에 지금 그 토큰을 쓰는 것이 없는지 확인한다.
>
> **프로브를 돌리는 터미널에서 에이전트(Claude Code 등)를 실행하지 않는다.** 환경변수는 자식 프로세스에 상속된다. 키를 넣는 셸은 새 터미널 창으로 열고, 끝나면 닫는다.
>
> 이 Mac에서는 에이전트도 돈다. 키를 파일(`.env`, 메모, 설정 파일)에 두지 않는다. 지금은 비밀번호 관리자에 보관하고, M6에서 별도 macOS 사용자의 Keychain으로 옮긴다(ROADMAP 추가 포인트 7).

### 이 문서의 근거 수준

이 문서의 첫 작성 세션은 네트워크 정책이 `openapi.tossinvest.com`과 `tailscale.com`을 막아, 토스 Open API 문서와 Tailscale 문서를 **원문으로 읽지 못했다**(DNS 해석 실패와 프록시 403). 이후 별도 조사(`docs/m5/research.md`)와, 아래 표의 "개요 요약" 항목을 위한 구현 세션의 조회가 일부를 요약 도구로 확인했다. 그래서 다음처럼 구분한다.

| 표기 | 뜻 |
|---|---|
| (확인됨) | 저장소 ROADMAP의 조사 기록이 근거다. 이 세션에서 원문을 다시 대조하지는 못했다. |
| (research) | `docs/m5/research.md`가 요약 도구를 거쳐 공개 문서에서 확인한 것: WTS 설정 > Open API 메뉴와 허용 IP 관리, `POST /oauth2/token`(OAuth2 client credentials, Bearer), 계좌 헤더 `X-Tossinvest-Account`, `tailscale serve --bg <포트>` 형식과 127.0.0.1 대상. 요약 도구를 거쳤으므로 해당 단계에서 원문과 한 번 대조한다. |
| (개요 요약) | 2026-11-04 구현 세션이 토스 개요 문서(`overview.md`)를 요약 도구로 조회해 얻은, **`research.md`에는 없는** 내용: 토큰 요청 본문이 `application/x-www-form-urlencoded`이고 필드가 `grant_type=client_credentials`·`client_id`·`client_secret`이라는 것, 응답의 `access_token` 필드, 토큰 호스트가 `openapi.tossinvest.com`이라는 서술, 미등록 IP의 토큰 발급이 OAuth2 `access_denied`로 거절된다는 문구, 무효가 된 토큰이 `token-revoked`를 낸다는 문구. **소유자의 원문 대조가 필수**이고, 확정값으로 쓰지 않는다. |
| **미확인** | 원문을 읽지 못했고 근거가 없다. 추측하지 않고 "소유자가 실측해 `results.md`에 적을 항목"으로 둔다. |
| 소유자 확인 | 화면 경로나 명령 형식처럼 직접 보고 맞춰야 하는 것. 원문과 다르면 원문이 옳다. |

따라서 각 단계 시작 전에 해당 공식 문서(ROADMAP "출처")를 직접 열어 이 문서와 어긋나지 않는지 본다. 어긋나면 공식 문서를 따르고, 어긋난 내용을 `results.md`의 "문서와 다른 점"에 적는다. (research)·(개요 요약) 표기는 요약 도구를 거친 내용이라 해당 단계에서 소유자가 원문과 한 번 대조한다. 대조 결과가 다르면 원문이 옳다.

### 단계 형식

각 단계는 **할 일 / 명령·화면 / 성공 기준 / 정지 조건 / 기록할 것** 순서다. **정지 조건**이 나오면 거기서 멈추고, 재시도하거나 우회하지 않는다. 멈춘 사실과 이유를 `results.md`에 적고 소유자가 다음을 정한다.

### 요약

| # | 단계 | 어디서 |
|---|---|---|
| 0 | 준비 | Mac 터미널 |
| 1 | 토스 Open API 신청과 키 발급 | WTS |
| 2 | 허용 IP 등록 | WTS, Mac |
| 3 | 프로브 설정과 토큰 준비 | Mac 터미널 |
| 4 | 읽기 호출 | Mac 터미널 |
| 5 | Tailscale: Mac 설치, 이름, HTTPS | Mac, 관리 콘솔 |
| 6 | Tailscale: iPhone·iPad 설치 | iPhone, iPad |
| 7 | device-check 서버와 Serve | Mac, iPhone |
| 8 | 홈 화면 앱과 패스키 측정 | iPhone |
| 9 | 푸시 측정 | iPhone |
| 10 | 정리와 사후 측정 | Mac, iPhone |
| 부록 | A `results.md` 양식, B 프로브 사용법, C 의존성과 이유, D 미확인 목록 | |

1~4(토스)와 5~9(Tailscale·iPhone)는 서로 의존하지 않아 어느 쪽을 먼저 해도 된다. 다만 5단계의 Tailscale은 이 Mac의 **공인 IP를 바꾸지 않는 방식**(출구 노드 미사용)으로만 쓴다.

---

## 0. 준비

- **할 일:** 도구를 받아 테스트를 통과시키고, 비밀이 셸 기록에 남지 않게 셸을 설정한다.
- **명령:**

  ```bash
  node --version
  ```

  `v20` 이상이어야 한다(도구의 `engines`). 아니면 정지한다.

  키트는 실제 데이터가 필요 없다. **원본 체크아웃의 브랜치를 바꾸지 않는다.** 그곳에서 도는 에이전트 세션과 `update_data.py`·`check:data`가 옛 코드로 돌게 된다. 별도 워크트리에서 쓴다. 저장소 위치는 소유자 환경에 맞춘다.

  ```bash
  cd <저장소 위치>
  git fetch origin
  git worktree add ../pbl-m5-kit origin/main
  cd ../pbl-m5-kit/tools/m5-probe
  npm ci
  npm test
  ```

  **`claude/m5-kit` 브랜치는 쓰지 않는다.** 첫 커밋에 멈춰 있어 `--reveal`과 강화된 프로브 가드가 없다. 이미 그 브랜치로 만든 워크트리는 그 안에서 `git fetch origin`과 `git checkout --detach origin/main`을 한 뒤 `npm ci`와 `npm test`를 다시 돌린다. 워크트리의 `out/`과 `toss-read/config.local.json`은 워크트리 안에 남는다. **`results.md`는 워크트리 안이 아니라 저장소 밖 `~/Documents/pbl-private/m5-results.md`에 쓴다.** 워크트리를 치울 때 안에 둔 기록이 사라지지 않게 하고, 실계좌 결과가 git에 올라갈 길을 없애기 위해서다.

  `tools/m5-probe`의 테스트는 루트 `npm run check`에 들어가지 않는다. 이 폴더에서 `npm test`로 따로 돌린다.

  zsh(macOS 기본)에서 이 터미널의 명령이 기록에 남는 것을 줄인다. 비밀 값은 이후 단계에서 `read -rs`로만 넣으므로 기록에 남지 않지만, 습관으로 켜 둔다.

  ```bash
  setopt HIST_IGNORE_SPACE
  ```

- **성공 기준:** `npm test`가 실패 0, 건너뜀 0으로 끝난다(2026-11-05 기준 43건 통과).
- **정지 조건:** Node 20 미만, `npm ci` 실패, 테스트 실패. 실패를 고치려고 도구를 직접 고치지 않는다. 출력(비밀 없음)만 에이전트에게 전해 수정을 맡긴다.
- **기록할 것:** Node 버전, 통과한 테스트 수.

> 이후 모든 `npm run ...` 명령은 위 워크트리(또는 병합 후 `main`)의 `tools/m5-probe/`에서 실행한다. `npm run -s`의 `-s`는 npm 배너를 없애 출력만 남긴다(파일로 리다이렉트할 때 필요).
> 프로브를 실행하는 셸에서는 `set -x`, `NODE_DEBUG`, `env`, `printenv`, `echo $TOSS_...`를 쓰지 않는다. 값이 화면에 찍힌다.

---

## 1. 토스 Open API 신청과 키 발급

- **할 일:** 토스증권 WTS에서 Open API를 신청하고, 승인되면 키(클라이언트 ID 등)를 발급받는다(ROADMAP "소유자가 직접 할 일").
- **화면 경로:** 개요 문서(`research.md` 1.1)에 따르면 WTS의 **설정 > Open API**에서 `client_id`와 `client_secret`을 발급한다. 자격 조건·심사 절차는 문서에 없다(**미확인**). [Open API 개요](https://openapi.tossinvest.com/openapi-docs/overview.md)와 [FAQ](https://openapi.tossinvest.com/openapi-docs/faq.md)를 직접 읽고, 실제 화면에서 본 경로를 `results.md`에 적는다.
- **도중에 확인할 것:**
  - 개인 계정으로 신청할 수 있는가, 별도 자격이나 약관 동의가 있는가(ROADMAP "아직 모르는 것": 개인 신청 자격과 승인 절차).
  - 승인에 걸리는 시간.
  - 약관 범위: 본인 매매 목적 한정, 제3자 배포 금지(확인됨). 이 앱은 시세 원본을 내보내지 않는다.
  - client id 형식(ROADMAP은 예시가 `tsck_live_`로 시작해 모의 환경이 아닌 실환경 키로 보인다고 적었다). 모의(샌드박스) 환경이 문서에 있는지: **미확인**.
- **키 보관:** 발급 화면에서 받은 값은 비밀번호 관리자에만 넣는다. 화면 캡처하지 않는다.
- **성공 기준:** 승인 상태가 되고 키를 받았다.
- **정지 조건:** 개인 신청이 불가능하거나 추가 자격이 필요하다, 심사가 보류된다, 약관이 이 프로젝트의 사용(본인 계좌 읽기·주문)을 허용하지 않는 것으로 읽힌다. 멈추고 사실만 기록한다. 이 프로젝트의 M6 이후 계획에 영향을 주므로 소유자가 계획을 다시 정한다.
- **기록할 것:** 신청일, 승인일(또는 대기 중), 개인 신청 가능 여부와 조건, 화면 경로, 모의 환경 유무. 키 값은 적지 않는다.

---

## 2. 허용 IP 등록

- **할 일:** 이 Mac 회선의 공인 IP를 토스 허용 IP로 등록한다. 허용 IP 등록은 필수이고 고정 IP가 필요하다(확인됨).
- **먼저:** Tailscale 출구 노드를 쓰고 있지 않은지 확인한다. 쓰고 있으면 보이는 IP가 달라진다(확인됨: 이 Mac은 출구 노드를 쓰지 않는다). VPN 앱도 끈다.
- **명령:** 공인 IP를 확인한다. 이 명령은 제3자 서비스(ipify)에 이 Mac의 IP를 노출한다. 싫으면 공유기 관리 화면의 WAN 주소를 본다. 값은 **화면에서 눈으로만** 본다. 붙여넣기, 스크린샷, 파일 저장을 하지 않는다.

  ```bash
  curl -4 -s https://api.ipify.org; echo
  ```

  **IP 값도, IP의 해시나 짧은 지문도 저장소에 쓰지 않는다.** 키 없는 해시는 IPv4 주소 공간(약 43억 개)을 전부 해시해 보면 원래 IP를 되살릴 수 있어서, 지문을 `results.md`에 적으면 "허용 IP를 저장소에 쓰지 않는다"는 규칙을 우회하게 된다. 나중에 바뀌었는지 보려면 이 IP를 비밀번호 관리자의 항목(메모)에 보관해 두고, 다시 확인할 때 화면의 값과 눈으로 비교한다. `results.md`에는 "같음/다름"만 적는다.
- **화면 경로:** 개요 문서(`research.md` 1.2)에 따르면 **설정 > Open API** 화면 아래쪽의 **허용 IP 관리**에서 등록하고, 미등록 IP의 호출은 403이다(토큰 발급 요청이 미등록 IP에서 오면 OAuth2 `access_denied`로 거절된다는 문구도 있다. **개요 요약**: `research.md`에 없으니 원문 대조). 실제 화면과 다르면 화면을 따르고 `results.md`에 적는다.
- **도중에 확인할 것(전부 미확인):** 등록 가능한 IP 개수, IP 변경 절차와 반영까지 걸리는 시간(즉시인지), 변경에 본인 인증이 필요한지, 가정용 유동 IP를 받아 주는지, IP 대역(CIDR) 등록이 되는지.
- **성공 기준:** 등록이 저장되고, 4단계에서 호출이 `403 ip-not-allowed` 없이 통과한다.
- **정지 조건:** 등록이 거절되거나 고정 IP가 아니라는 이유로 막힌다. 4단계에서 `403 ip-not-allowed`가 나오면 **그 자리에서 정지**한다. 재시도하지 않는다. 비밀번호 관리자에 보관한 IP와 지금 IP가 같은지만 눈으로 확인하고 "같음/다름"을 기록한다.
- **기록할 것:** 등록 개수 한도, 변경 절차·소요 시간, 등록 날짜. IP 값과 그 해시·지문은 적지 않는다.

---

## 3. 프로브 설정과 토큰 준비

프로브 `toss-read`는 다음만 한다. 허용 목록의 GET 경로만 호출하고, GET이 아닌 메서드와 주문·인증·자금 이동 관련 경로는 코드에서 거부한다(테스트가 증명). 키는 환경변수로만 받고 출력에는 상태 코드, 필드 이름, 개수, 문자열 길이만 낸다. **토큰 발급은 프로브가 하지 않는다.**

### 3-1. 허용 목록 만들기

OpenAPI 명세를 소유자가 직접 내려받아, 오프라인으로 후보를 뽑는다.

```bash
mkdir -p out
curl -fsS -o out/openapi.json https://openapi.tossinvest.com/openapi-docs/latest/openapi.json
npm run -s toss-read -- from-spec out/openapi.json > out/candidates.json
```

`out/candidates.json`은 공개 명세에서 뽑은 경로 목록이라 비밀이 없다(`-s`가 없으면 npm 배너가 첫 줄에 섞여 JSON이 깨진다). 열어서 확인한다.

- `servers`: API 기준 URL 후보. 없으면 개요 문서에서 찾는다(**미확인**).
- `endpoints`: GET 엔드포인트 중 가드를 통과한 후보. 잔고·보유·시세 계열만 고른다.
- `excluded`: 주문 생성·정정·취소, 인증, 자금 이동 계열의 세그먼트(`cancel`, `modify`, `place`, `oauth2`, `token`, `transfer` 등)가 들어 있어 제외된 경로. 제외가 맞는지 눈으로 본다. 차단은 경로 **세그먼트 단위**라서 `orders`(목록 조회), `buying-power`, `sellable-quantity`, `exchange-rate`는 제외되지 않는다. 필요한 읽기 경로가 제외되었다면 M5에서는 건너뛰고 `results.md`에 적는다.
- `pathParams`, `headerHints`: 경로 변수와 필요한 헤더 후보. 계좌·주문·자산 계열은 `X-Tossinvest-Account` 헤더(계좌 순번)가 필요하다(없으면 `account-header-required`. `research.md` 1.7). 값은 아래 3-3에서 얻는다.

설정 파일을 만든다. `config.local.json`은 `.gitignore`에 들어 있다.

```bash
cp toss-read/config.example.json toss-read/config.local.json
```

`toss-read/config.local.json`을 편집기로 채운다. 값이 아니라 **이름**만 적는다.

| 필드 | 채울 것 |
|---|---|
| `baseUrl` | `servers`나 개요 문서의 https 주소. 호스트가 `tossinvest.com`이거나 그 하위 도메인이 아니면 프로브가 거부한다(토큰을 엉뚱한 곳에 보내지 않기 위해). 주소에 경로가 있으면 그 경로에도 같은 세그먼트 차단이 적용된다. 실제 API 호스트가 다르면 정지하고 에이전트에게 가드 수정 검토를 맡긴다. |
| `auth` | 인증 헤더 이름과 스킴. 기본값 `Authorization` + `Bearer`가 개요 문서와 같다(`Authorization: Bearer {access_token}`). 다르면 바꾼다. |
| `extraHeaders` | `{ "헤더이름": "환경변수이름" }`. 계좌 식별 헤더는 `{ "X-Tossinvest-Account": "TOSS_ACCOUNT_SEQ" }`. 메서드 재정의(`X-HTTP-Method-Override` 등), `Host`, `Authorization`, `Content-*`, `Cookie`, `Accept` 같은 헤더 이름은 프로브가 거부한다. |
| `params` | `{ "경로변수이름": "환경변수이름" }`. 예: 경로에 `{orderId}`가 있으면 `{"orderId": "TOSS_ORDER_ID"}`. 값은 출력에 나오지 않는다. |
| `endpoints` | `candidates.json`에서 고른 항목을 복사한다. |

```bash
npm run -s toss-read -- list
npm run -s toss-read -- run-all --dry-run
```

`--dry-run`은 요청을 보내지 않고, 가드를 통과한 경로 목록만 보여 준다.

### 3-2. 토큰 준비

> **경고: 토큰 발급은 세션당 한 번만 한다. 재발급하면 이전 토큰이 즉시 무효가 된다**(클라이언트당 유효 토큰 1개. ROADMAP 확인됨). 나중에 게이트웨이(M6)가 같은 클라이언트의 토큰을 쓰게 되면 그 토큰과 충돌한다. 아래 명령을 두 번 실행하지 않는다. 실패했을 때는 재시도 전에 원인(IP 등록, 입력 오타)부터 본다.

- **발급 방식:** OAuth2 client credentials, `POST …/oauth2/token`, 인증은 Bearer다(**research**: `research.md` 1.7). 아래는 **개요 요약** 표기 내용이며 `research.md`에는 없고 **소유자의 원문 대조가 필수**다. 토큰 요청 본문은 `application/x-www-form-urlencoded`(JSON이 아님)이고 필드는 `grant_type=client_credentials`, `client_id`, `client_secret`이다. 응답 JSON의 `access_token`을 `Authorization: Bearer {access_token}`으로 쓴다. 응답의 만료 시간 필드 이름(`expires_in` 등)은 확인하지 못했다(**미확인**). **토큰 호스트는 확정값이 아니다.** 요약에는 `openapi.tossinvest.com`이라고 나오지만, [개요](https://openapi.tossinvest.com/openapi-docs/overview.md)와 `latest/openapi.json`의 `servers`에서 실제 주소를 소유자가 확인해 아래 틀에 `TOSS_TOKEN_URL`로 넣는다. 형식·필드·호스트가 다르면 원문을 따르고 차이를 `results.md`에 적는다. 토큰 발급 경로는 프로브 가드가 막는 경로(`oauth2`, `token`)라서 프로브로 부르지 않고, 아래 틀로 소유자가 직접 한다.
- **비밀이 새지 않는 틀.** 시크릿을 `curl -d client_secret=...`처럼 명령행에 쓰면 `ps`에 보이고 셸 기록에 남는다. 응답을 그대로 두면 토큰이 터미널에 찍힌다. 아래는 (1) 셸 추적을 끄고 클라이언트 ID와 시크릿을 `read -rs`로 받고 (2) curl 설정을 **표준입력**으로 넘겨 명령행에 비밀이 없게 하고 (curl은 첫 인자 `-q`로 `~/.curlrc`를 읽지 않게 한다. 그 파일의 `location`·`trace` 같은 설정이 시크릿을 다른 곳으로 보내거나 덤프할 수 있다) (3) 응답을 화면에 내지 않고 `access_token`만 변수에 담고 (4) 끝나면 시크릿 변수를 지운다. 새 터미널 창에서(에이전트가 돌지 않는 창), zsh로 한다.

  > **토큰을 쓰는 동안(발급부터 `unset TOSS_ACCESS_TOKEN`까지):** 환경변수는 이 셸의 자식 프로세스가 모두 상속하고, 이 Mac에서는 에이전트가 같은 사용자로 돈다. **이 Mac의 에이전트 세션(Claude Code 등)을 모두 멈춘 뒤에** 시작하고 끝날 때까지 켜지 않는다. 7단계(device-check)는 토큰이 없는 **다른 터미널 창**에서 한다. 4단계 호출이 끝나면 바로 `unset TOSS_ACCESS_TOKEN TOSS_ACCOUNT_SEQ`를 하고 창을 닫는다.

  ```bash
  unsetopt XTRACE VERBOSE
  setopt HIST_IGNORE_SPACE
  read -rs "TOSS_CLIENT_ID?클라이언트 ID: "; echo
  read -rs "TOSS_CLIENT_SECRET?클라이언트 시크릿: "; echo
  read -r  "TOSS_TOKEN_URL?토큰 URL(원문 servers의 주소 + /oauth2/token): "
  ```

  입력에 `"`, `\`, 공백이 있으면 아래 틀이 맞지 않는다. 그런 값이면 정지하고(이스케이프 규칙이 다르다) 원문의 예시를 따른다. 토큰 URL은 `https://…tossinvest.com/oauth2/token` 형태가 아니면 틀이 보내지 않는다(시크릿을 엉뚱한 곳에 보내지 않기 위해).

  > **경고(바로 아래 명령): 토큰 발급은 세션당 한 번만 한다. 재발급하면 이전 토큰이 즉시 무효가 된다.** 두 번 실행하지 않는다.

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

  `printf`는 셸 내장이라 값이 프로세스 목록에 나오지 않고, curl은 설정을 `-K -`(표준입력)로 읽는다. 응답은 `node`가 받아 `access_token`만 표준출력으로 내고 변수에 들어간다. 실패하면 오류 코드(`access_denied` 등 짧은 코드 한 단어)만 화면에 나온다. 응답 본문은 화면에 나오지 않는다. 문서의 서술대로라면 `access_denied`는 허용 IP 등록이 안 됐거나 IP가 다르다는 뜻이다(**개요 요약**). 이 경우 **그 자리에서 정지**하고 재시도하지 않는다.
- 토큰 변수를 쓰는 셸에서는 `echo $TOSS_ACCESS_TOKEN`, `env`, `set -x`를 쓰지 않는다. 같은 터미널 창을 계속 쓰고, 끝나면 `unset TOSS_ACCESS_TOKEN`을 하고 창을 닫는다.
- **도중에 확인할 것(미확인):** 토큰 유효 시간(응답에 만료 필드가 있는지), 만료 때 갱신 방식.
- **성공 기준:** 다음이 이 형식으로 출력된다. 값은 나오지 않고 `set`/`NOT SET`만 나온다.

  ```bash
  npm run -s toss-read -- check
  ```

- **정지 조건:** 발급이 실패한다, 발급 응답이 `access_denied`이거나 403이다(2단계로 돌아가 멈춤), 토큰을 다른 곳에 이미 쓰고 있다는 사실이 떠오른다(재발급 전에 멈춤).
- **기록할 것:** 발급 방식(화면 또는 API), 요청 형식(form/JSON)이 위 설명과 같았는가, 토큰 유효 시간, 만료 때 동작. 토큰 값은 적지 않는다.

### 3-3. 계좌 순번 얻기

계좌·보유·주문 계열 호출은 `X-Tossinvest-Account` 헤더에 **계좌 순번**(`/api/v1/accounts` 응답의 `accountSeq`)이 필요하다. 순번은 작은 정수이고 계좌번호가 아니다. 프로브는 값을 출력하지 않으므로, 이 순번만 보이는 옵트인 `--reveal`을 쓴다.

- `--reveal <필드이름>`은 이름이 `Seq`로 끝나는 필드 하나만 받는다(예: `accountSeq`). 값이 **3자리 이하 정수**(JSON 숫자, 또는 숫자 1~3자리로만 된 문자열)일 때만 출력한다. 즉 `"7"` 같은 숫자 1~3자리 문자열은 그대로 보인다. 그 밖의 값(4자리 이상 숫자, 숫자가 아닌 문자열, 소수, 음수)과 다른 필드는 가린 채 "N withheld"만 알려 준다. `--save`한 요약에는 값이 들어가지 않는다.
- 계좌 목록 호출이 계좌 헤더 없이 된다는 것은 추론이다(**미확인**. `research.md` 1.7은 계좌·주문·자산 계열이 이 헤더를 요구한다고만 적었다). `config.local.json`에서 `accounts` 계열 엔드포인트 id를 확인한 뒤(`list`):

  ```bash
  npm run -s toss-read -- call <accounts-엔드포인트-id> --reveal accountSeq
  ```

  `account-header-required`가 나오면 **정지**한다(재시도하지 않고, 아래의 WTS 화면 대안으로 순번을 확인한다). 출력의 `revealed accountSeq: 1, 2`처럼 나온 순번 중 쓸 계좌의 것을 고른다. 계좌 목록 그룹은 초당 1회 제한이라(`research.md` 1.7) 연속 호출하지 않는다.
- 순번을 셸에 넣는다.

  ```bash
  read -r "TOSS_ACCOUNT_SEQ?계좌 순번: "; export TOSS_ACCOUNT_SEQ
  ```

  `config.local.json`의 `extraHeaders`가 `{ "X-Tossinvest-Account": "TOSS_ACCOUNT_SEQ" }`이어야 한다.
- 대안: WTS 화면에서 계좌 순번을 직접 확인할 수 있으면 그 값을 쓴다. 화면 위치는 **미확인**이다. 화면에서 못 찾으면 위 `--reveal` 방법을 쓴다. 계좌번호 전체는 어떤 경우에도 입력하거나 출력하지 않는다.
- 순번이 설정되지 않은 채 `run-all`을 하면 계좌 헤더가 필요한 엔드포인트는 4xx(`account-header-required`)로 나온다. 순번을 넣은 뒤에 `run-all`을 한다.

---

## 4. 읽기 호출

- **할 일:** 허용 목록의 GET 호출로 잔고·보유·시세가 읽히는지 본다. 읽기만 한다. 주문 계열 경로는 프로브가 거부한다.
- **명세 대조:** 응답 형태와 대조 항목은 [toss-shape.md 체크리스트](../m6/toss-shape.md#소유자-대조-체크리스트)를 따른다.
- **명령:**

  ```bash
  npm run -s toss-read -- run-all --save
  ```

  쿼리가 필요한 엔드포인트(예: 종목 시세)는 `run-all`에서 빠지므로 하나씩 호출한다. 쿼리 이름은 설정에 선언된 것만 받는다.

  ```bash
  npm run -s toss-read -- call <엔드포인트-id> --query <이름>=<값> --save
  ```

  `--save`는 `out/`에 **값 없는 요약**(필드 이름, 배열 개수, 문자열 길이)만 저장한다. `out/`은 `.gitignore`에 있다. 응답 본문은 1MB까지만 읽는다. 더 큰 응답은 잘려서 JSON으로 읽히지 않고 `non-json(len …)`으로 나온다(종목 전체 목록 같은 큰 응답에서 나올 수 있다. 오류가 아니다).

- **성공 기준:**
  - 잔고를 읽는 호출 하나 이상이 `200 (ok)`이고, 출력의 `shape`에 필드 이름이 보인다. 이것이 M5 완료 조건의 "잔고 조회 성공"이다.
  - 출력에 금액·토큰·계좌 식별자가 한 글자도 없다(3-3의 `--reveal` 한 줄은 예외로, 3자리 이하 순번만 나온다). 있으면 그 자체가 결함이니 정지하고 출력을 지운 뒤 에이전트에게 **출력이 아닌 설명**으로 알린다.
- **정지 조건(프로브가 자동으로도 멈춘다, 종료 코드 3):**
  - `403`: 특히 `ip-not-allowed`. 즉시 정지하고 재시도하지 않는다. 비밀번호 관리자에 보관한 등록 IP와 지금 IP를 눈으로 비교한다.
  - `401`: 토큰이 없거나 만료되었거나 무효다(`token-revoked`이면 다른 곳이 재발급한 것. 이 코드명은 **개요 요약**이라 원문 대조). 자동 재시도 금지. 다른 곳이 같은 클라이언트의 토큰을 재발급했을 수 있다. 재발급은 마지막 수단.
  - `429`: 기다렸다가 나중에 다시 한다. 429 응답에는 `Retry-After` 헤더가 온다고 문서에 있으나 프로브는 헤더를 출력하지 않으므로 얼마나 기다려야 하는지는 **미확인**이니 기록한다. `run-all`은 호출 사이에 1.1초를 둔다(계좌 그룹이 초당 1회).
  - 리다이렉트, 5xx: 정지.
  - 네트워크 오류(종료 코드 4): 연결을 확인한다. URL은 오류 출력에 나오지 않는다.
- **끝나면:** 같은 창에서 `unset TOSS_ACCESS_TOKEN TOSS_ACCOUNT_SEQ`를 하고 창을 닫는다. 그 뒤에야 이 Mac의 에이전트 세션을 다시 켜도 된다.
- **기록할 것:**
  - 엔드포인트별 상태 코드와 `shape`의 **필드 이름 목록**(값 없음).
  - 오류 응답의 `error code`가 어떤 형식으로 오는지(출력의 `error code:` 줄. 오류 형식은 **미확인**이라 "none found"일 수 있다). 종목 코드를 키로 쓰는 맵(`{"AAPL": …}`)의 키는 `<key#n>`으로 가려지므로 `shape`에서 키 이름을 못 읽는다.
  - 시세가 실시간인지 지연인지, 응답 시간: **미확인.** 필드 이름과 호출 시각으로 판단할 수 있는 만큼만 적는다.
  - ROADMAP "아직 모르는 것"의 토스 항목 중 읽기만으로 답할 수 있는 것: 대상 ETF가 시세 조회에서 읽히는가(주문 가능 여부는 아님).
  - `clientOrderId`로 주문 조회가 되는지, 매도 대금 재사용 시점, LOC 접수 마감, 미국 확장 시간 주문은 M5에서 **주문 없이는 답할 수 없다.** 공식 문서 문구만 인용해 "문서에서 확인 / 문서에 없음"으로 적고, 실측은 M6·M7로 미룬다.

---

## 5. Tailscale: Mac 설치, 이름, HTTPS

- **할 일:** Tailscale을 이 Mac에 설치하고 이 Mac을 tailnet에 넣는다. 외부 접근은 **Serve만** 쓰고 **Funnel은 쓰지 않는다**(확인됨: Serve는 tailnet 전용, Funnel은 공개). 앱 전체를 폰에서 보려는 계획이라 이 설정이 M6의 기반이다.
- **계정과 요금:** Tailscale 가입은 새 계정이라 소유자가 직접 한다. 결제가 필요하다고 나오면 에이전트에게 맡기지 말고 소유자가 판단한다.
- **이름 정하기(인증서를 발급하기 전에):** 인증서를 발급할 때(`tailscale cert`를 실행하거나 Serve가 인증서를 받을 때) 그 기기의 전체 도메인 이름이 공개 인증서 투명성(CT) 로그에 올라간다(`research.md` 2.3). 인증서를 받지 않은 기기는 나오지 않는다. 한번 올라간 이름은 지울 수 없다.
  - 장비 이름과 tailnet 이름에 이름·성·계좌·증권사·집 주소·직장·실명이 들어가면 안 된다. 예: `host-a`.
  - 이름을 바꾸는 화면 경로와 tailnet 이름을 바꿀 수 있는지: **미확인.** 관리 콘솔의 장비 목록과 DNS 설정을 소유자가 직접 확인한다.
  - 이 단계는 인증서를 발급(HTTPS 켜기, 7단계의 Serve)하기 **전에** 끝낸다.
- **설치와 확인:** 설치 방법(App Store판인지 직접 내려받는 판인지)과 CLI 위치는 **미확인.** [Tailscale 다운로드](https://tailscale.com/download)의 안내를 따른다.

  ```bash
  tailscale version
  tailscale status
  ```

  `tailscale` 명령이 없으면 앱이 안내하는 CLI 설치 방법을 따른다(**소유자 확인**).

- **HTTPS 켜기:** 관리 콘솔에서 MagicDNS와 HTTPS 인증서를 켜야 하는지, 어디서 켜는지는 **미확인.** [HTTPS 인증서 문서](https://tailscale.com/docs/how-to/set-up-https-certificates)를 읽고 이름이 중립인지 다시 본 다음에 켠다.
- **출구 노드:** 이 Mac은 Tailscale 출구 노드를 쓰지 않는다(확인됨). `tailscale status`에서 출구 노드가 지정되지 않았는지 본다. 지정되어 있으면 해제한다(1·2단계의 허용 IP가 깨진다).
- **Funnel 꺼짐 확인:** 아래 명령이 이 CLI에서 가능한지는 **소유자 확인**(`tailscale funnel --help`).

  ```bash
  tailscale funnel status
  ```

  공개로 열린 항목이 없어야 한다.
- **성공 기준:** `tailscale status`에서 이 Mac이 연결 상태이고 이름이 중립이다. Funnel에 열린 항목이 없다.
- **정지 조건:** 이름에 개인정보가 들어 있다(인증서를 발급하기 전에 바꾼다. 이미 발급했다면 기록하고 소유자가 판단한다), Funnel로 열린 항목이 있다(즉시 해제하고 기록), 개인 요금제로는 Serve나 HTTPS가 안 된다(결제 판단은 소유자).
- **기록할 것:** 설치판, CLI 위치, MagicDNS·HTTPS를 켠 화면 경로, 이름을 바꾼 방법, **개인 요금제에 Serve와 HTTPS가 포함되는지**(ROADMAP "아직 모르는 것": 미확인). 실제 장비 이름과 tailnet 이름은 적지 않는다(`host-a.<tailnet>.ts.net`처럼 가린다).

---

## 6. Tailscale: iPhone·iPad 설치

- **할 일:** iPhone(과 iPad)에 Tailscale 앱을 설치하고 같은 계정으로 로그인한다. 시스템이 VPN 구성 추가를 묻는 창이 나오면 허용한다.
- **성공 기준:** Mac에서 `tailscale status`에 iPhone이 나온다. iPhone의 Tailscale 앱에서 Mac이 보인다.
- **정지 조건:** 로그인이나 VPN 구성 추가가 막힌다.
- **기록할 것:** iOS 버전(설정 앱의 일반 > 정보에서 직접 확인해 적는다. 페이지 UA의 버전은 고정 표기일 수 있다. 미확인), 기기 모델. 홈 화면 앱·푸시는 iOS 16.4 이상이 필요하다(확인됨).

---

## 7. device-check 서버와 Serve

> **토큰이 없는 터미널 창에서 한다.** 3~4단계에서 `TOSS_ACCESS_TOKEN`을 export한 셸에서 서버를 띄우면 서버(와 자식 프로세스)가 토큰을 상속한다. 토큰 창은 4단계 뒤에 `unset TOSS_ACCESS_TOKEN TOSS_ACCOUNT_SEQ`를 하고 닫은 다음, 새 창에서 7단계를 시작한다.

`tools/m5-probe/device-check/`는 127.0.0.1에만 바인딩하는 실험용 서버다. 계좌 데이터가 없다. 패스키 등록·인증, 홈 화면 앱 감지, 푸시 구독과 테스트 푸시를 측정하고, 푸시 문구는 코드에 고정된 `검토할 계획이 있습니다`뿐이다(금액 없음. 테스트로 확인).

- **할 일:** 서버를 띄우고 Tailscale Serve로 tailnet 안에서만 연다.
- **명령:** 터미널 A에서 서버를 띄운다. 주소는 이 장비의 tailnet 주소이며, 5단계에서 정한 이름으로 만든다(`https://<장비이름>.<tailnet이름>.ts.net`). WebAuthn은 이 호스트 이름에 묶이므로 틀리면 패스키가 실패한다.

  ```bash
  export DEVICE_CHECK_ORIGIN="https://<장비이름>.<tailnet이름>.ts.net"
  npm run device-check
  ```

  출력에 `loopback only`가 나오고 주소가 `127.0.0.1:8787`이어야 한다. 다른 포트가 필요하면 `PORT`를 쓴다. 호스트(바인딩 주소)를 바꾸는 설정은 의도적으로 없다.

  터미널 B에서 Serve를 연다. Tailscale CLI 문서(`research.md` 2.2)에 따르면 `tailscale serve --bg <포트>`가 로컬 서비스를 프록시하고, 프록시 대상은 `http://127.0.0.1`만 지원하며, `--bg`는 재부팅이나 `tailscale down/up` 뒤에도 유지된다. `serve`는 tailnet 안에서만 공유하고 인터넷 공개는 `funnel`이다. CLI 버전에 따라 형식이 다를 수 있으므로 `tailscale serve --help`와 다르면 help를 따르고 차이를 `results.md`에 적는다. 조건은 세 가지다: 대상이 `127.0.0.1`의 HTTP 포트(8787), 백그라운드 유지, tailnet 전용 HTTPS(기본 443). 이 단계에서 Serve가 인증서를 받으므로(5단계 이름 확인이 끝났는지 다시 본다) 장비 이름이 CT 로그에 올라간다.

  ```bash
  export DEVICE_CHECK_ORIGIN="https://<장비이름>.<tailnet이름>.ts.net"
  tailscale serve --bg 8787
  tailscale serve status
  ```

  `serve status`에 나오는 주소가 `DEVICE_CHECK_ORIGIN`과 같은지 본다. 다르면 서버를 멈추고 환경변수를 고쳐 다시 띄운다.

- **확인(전부 해야 한다):**
  1. Mac에서 서버가 Serve를 거쳐 응답한다. 응답에 `rpID`가 있고 이름이 `DEVICE_CHECK_ORIGIN`의 호스트와 같다.

     ```bash
     curl -sS "$DEVICE_CHECK_ORIGIN/api/config" | head -c 300; echo
     ```

     출력의 `vapidPublicKey`는 공개 키라 비밀이 아니다. `wrong host`(421)가 나오면 Serve가 전달하는 Host와 `DEVICE_CHECK_ORIGIN`이 다르다는 뜻이다. 오류에 나온 호스트를 보고 환경변수를 맞춘다.
  2. iPhone에서 Safari로 같은 주소를 연다(Tailscale 켠 상태). 페이지가 열린다.
  3. **공개 노출 없음 확인:** iPhone의 Tailscale을 끄고 같은 주소를 연다. **열리지 않아야 한다.** 이것이 Funnel이 꺼져 있음을 확인하는 가장 직접적인 방법이다.
  4. 셀룰러(Wi-Fi 끈 상태, Tailscale 켠 상태)에서도 열리는지 본다. 외부에서 보기가 이 프로젝트의 목표 5번이다.
- **성공 기준:** 1·2·4가 열리고 3이 열리지 않는다.
- **정지 조건:** Tailscale을 끈 상태에서 열린다 → 공개되었다는 뜻이다. **즉시** `tailscale serve reset`(형식은 소유자 확인)을 실행하고 서버를 Ctrl-C로 멈추고, `tailscale funnel status`로 확인한다. 원인을 기록하기 전에 다음 단계로 가지 않는다. 열리긴 하는데 인증서 경고가 난다 → 단계를 멈추고 경고 내용을 기록한다. 경고를 무시하고 진행하지 않는다.
- **기록할 것:** 실제로 쓴 Serve 명령 형식(문서와 다르면 그 차이), 셀룰러 접속 여부, 공개 접속 차단 확인 결과, 인증서 발급에 걸린 시간.

---

## 8. 홈 화면 앱과 패스키 측정

iOS 웹앱은 Safari 탭과 홈 화면 앱의 쿠키·저장소가 분리되고(확인됨), 푸시는 홈 화면 앱(16.4 이상)에서만 동작한다(확인됨). 이 프로젝트는 승인을 처음부터 폰에서 하므로, **홈 화면 앱에서 패스키와 세션이 함께 동작하는지**가 핵심 측정이다. 개발자 포럼에 문제 보고가 있어 안정성은 **미확인**이다(ROADMAP).

### 8-1. 설치

1. iPhone Safari로 7단계의 주소를 연다. "1. 환경" 칸에서 `home-screen app (standalone)`이 `no`인지 본다.
2. 공유 버튼에서 "홈 화면에 추가"를 실행한다(메뉴 이름은 iOS 버전에 따라 다를 수 있다. 소유자 확인).
3. Safari 탭을 닫고 **홈 화면 아이콘으로** 연다. `home-screen app (standalone)`이 `yes`가 되어야 한다.

**성공 기준:** 감지가 `yes`. **정지 조건:** 홈 화면 앱으로 열었는데 `no`다 → 감지 방식 문제인지 설치 문제인지 가르기 위해 `display-mode standalone`과 `navigator.standalone` 두 줄을 기록하고 멈춘다.

### 8-2. 측정 순서

각 항목은 앱의 버튼을 누르고 화면 문구와 하단 요약에 남는 기록을 본다. 실패하면 오류 이름이 나오고 기록에 남는다. 실패해도 다음 항목으로 간다(정지 조건에 해당하지 않으면).

| 순서 | 어디서 | 동작 | 기록할 것 |
|---|---|---|---|
| a | Safari 탭 | "패스키 등록" → Face ID 등 승인 | 성공 여부, 소요 시간(ms), `deviceType`, `backedUp` |
| b | Safari 탭 | "패스키로 인증" | 성공 여부, 소요 시간, 프롬프트 모양 |
| c | **홈 화면 앱** | "패스키로 인증" (a에서 등록한 것) | 성공 여부. 안 되면 오류 이름 |
| d | 홈 화면 앱 | "세션 확인" | 쿠키가 남았는가 |
| e | 홈 화면 앱 | 앱을 완전히 종료(앱 전환기에서 위로 밀기)하고 다시 열어 "세션 확인" | 쿠키가 종료 뒤에도 남는가 |
| f | Safari 탭 | "세션 확인" | 홈 화면 앱의 세션이 Safari에 있는가(분리 여부) |
| g | 홈 화면 앱 | 하단 "서버의 패스키·구독·기록 지우기"로 서버 쪽을 비운 뒤 "패스키 등록" → "패스키로 인증" | 홈 화면 앱에서 단독으로 등록·인증이 되는가 |
| h | 홈 화면 앱 | 하루 뒤 "패스키로 인증" | 등록 후 시간이 지나도 되는가 |

c는 패스키가 iCloud 키체인에 들어 있어 컨텍스트와 무관하게 쓰일 거라는 가설을 검증하는 것이고, d~f는 세션이 승인 후 유지되는지(재인증 빈도)를 본다. 이 가설들은 **미확인**이다. 결과는 가설과 달라도 그대로 적는다.

- **성공 기준(M5 완료 조건):** 홈 화면 앱에서 패스키 등록과 인증이 성공했다(g).
- **정지 조건:** 홈 화면 앱에서 패스키 프롬프트가 뜨지 않거나 반복 실패한다. 오류 이름과 재현 조건을 기록하고 멈춘다. 푸시(9단계)는 독립이라 계속 해도 된다. 안 되면 ROADMAP의 대체안(Safari 승인 화면)을 쓸지는 소유자와 설계 검토가 정한다. 이 단계에서 우회하지 않는다.
- **기록할 것:** 위 표의 모든 칸, 하단 "요약 만들기"의 출력. 요약은 패스키 ID를 앞 4자만 보이게 가리고, 푸시 구독 주소와 키는 담지 않으며, 검증 오류는 `origin-mismatch` 같은 분류 코드만 담는다. 이름에 `.ts.net` 호스트가 섞여 있으면 `host.<tailnet>.ts.net`으로 바뀌어 나온다. 그래도 "관찰 상황" 라벨은 직접 입력한 문구라서, 붙여넣기 전에 읽어서 장비 이름·tailnet 이름·IP가 없는지 확인한다.

---

## 9. 푸시 측정

- **할 일:** 홈 화면 앱에서 푸시를 구독하고, 여러 상황에서 테스트 푸시가 오는지 잰다. 내용은 `검토할 계획이 있습니다` 고정이다.
- **전제:** 8-1의 홈 화면 앱이다. Safari 탭에서는 시도하지 않는다.
- **구독:** 홈 화면 앱에서 "알림 허용 및 구독"을 누르고 권한 창에서 허용한다. 권한 창은 버튼을 누른 직후에만 뜬다. 거부하면 앱 안에서는 다시 물을 수 없을 수 있다. 그 경우 iOS 설정 앱의 알림 항목에서 켠다(**소유자 확인**: 항목 위치는 iOS 버전에 따라 다르다).
- **측정:** "관찰 상황"에서 상황을 고르고, 상황을 만든 다음 "테스트 푸시 보내기"를 누른다. 보낸 뒤에는 화면에 서비스 워커 수신 지연(ms)이 나온다. 배너가 실제로 보였는지는 사람이 보고 "배너가 보였다/안 보였다" 버튼으로 기록한다. 서비스 워커가 받았다는 것과 사용자에게 보였다는 것은 다르다.

  | 상황 | 만드는 법 |
  |---|---|
  | 앱이 열려 있음 | 앱을 보고 있는 채로 보낸다 |
  | 백그라운드 | 홈 화면으로 나가서 보낸다 |
  | 앱 종료 | 앱 전환기에서 앱을 위로 밀어 종료한 뒤 보낸다(보내는 버튼은 Mac의 터미널에서 `curl`로 누른다. 아래 참고) |
  | 화면 잠금 | 잠금 상태에서 보낸다 |
  | 집중 모드 | 집중 모드를 켜고 보낸다 |

  앱을 종료한 상태에서는 앱의 버튼을 누를 수 없다. Mac의 다른 터미널에서 보낸다. 서버는 본문을 무시하고 고정 문구만 보낸다.

  ```bash
  curl -sS -X POST -H "Origin: $DEVICE_CHECK_ORIGIN" -H "Content-Type: application/json" -d '{}' http://127.0.0.1:8787/api/push/test
  ```

  각 상황마다 최소 3회 보낸다.
- **성공 기준(M5 완료 조건):** 홈 화면 앱 구독 상태에서 푸시를 받았고 배너가 보였다. 문구가 정확히 `검토할 계획이 있습니다`이며 금액이 없다. 알림을 누르면 홈 화면 앱이 열린다.
- **정지 조건:** 권한 허용 뒤에도 구독이 실패한다. 푸시 서비스가 `403`이나 `410`을 준다(화면에 상태 코드가 나온다). 기록하고 멈춘다. 푸시가 반복해서 오지 않는 상황이 있으면 그 상황을 기록한다. 안정성이 부족하면 M7의 승인 알림 설계에 반영해야 하므로 우회하지 않는다.
- **기록할 것:** 상황별 성공 횟수/시도 횟수, 서비스 워커 수신 지연의 대략적인 범위, 배너 노출 여부, 알림 탭 동작, 문구 정확성. 하루 뒤 같은 구독으로 한 번 더 보낸 결과(구독이 살아 있는가). 푸시 서비스 오류 코드가 있으면 그 번호.
- **알아 둘 것:** 서버는 푸시 구독 주소를 Apple(`*.push.apple.com`), FCM(`fcm.googleapis.com`), Mozilla(`updates.push.services.mozilla.com`) 호스트에 한해서만 받는다. iPhone 홈 화면 앱의 구독은 `web.push.apple.com` 계열이어야 하며, 다른 호스트라 거절되면 "bad subscription"이 나오니 호스트 부분만 기록한다. 푸시 서비스에 보내는 VAPID 제목(subject)은 기본값이 서버 주소(`DEVICE_CHECK_ORIGIN`)이다. 이메일을 쓰려면 `VAPID_SUBJECT`로 지정할 수 있지만 개인 정보가 푸시 서비스에 가므로 기본값을 권한다.

---

## 10. 정리와 사후 측정

- **정리:**
  1. 터미널 A에서 Ctrl-C로 서버를 끈다.
  2. Serve를 내린다. 형식은 **소유자 확인**이다(`tailscale serve --help`, 보통 `reset`).

     ```bash
     tailscale serve status
     ```

     비어 있어야 한다. `tailscale funnel status`도 비어 있어야 한다.
  3. 실험 데이터를 지운다. 이 폴더에는 패스키 공개 키, 푸시 구독 주소, 서버의 VAPID 비밀 키가 있다(모두 0600, git 제외).

     ```bash
     rm -rf device-check/.state out
     ```

     워크트리로 받았다면, 필요한 기록이 저장소 밖 `~/Documents/pbl-private/m5-results.md`에 옮겨졌는지 먼저 확인한 뒤 워크트리를 치운다(원본 체크아웃의 브랜치는 건드리지 않는다). 남은 파일을 눈으로 확인한다.

     ```bash
     cd <저장소 위치>
     git -C ../pbl-m5-kit status --short --ignored
     ```

     남은 것이 `node_modules/`, `out/`(이미 지운 상태면 없음), `config.local.json`처럼 버려도 되는 것뿐이면 치운다. 출력에 처음 보는 파일이 있으면 내용을 확인하고 필요한 것을 옮긴 뒤에 치운다. `--force`는 쓰지 않는다(다른 방법으로 지울 수 없다고 나오면 멈추고 남은 파일을 확인한다).

     ```bash
     git worktree remove ../pbl-m5-kit
     ```

     `data/` 아래 파일은 지우지 않는다(`out/`과 `.state/`는 `data/` 밖이다).
  4. iPhone: 홈 화면의 Device Check 앱을 삭제하고, 이 실험용 패스키를 지운다(설정 앱의 암호 항목에서. 경로는 **소유자 확인**).
  5. 프로브를 쓴 터미널 창을 닫는다(환경변수가 사라진다).
  6. 토큰: 프로브용으로 발급한 토큰은 쓸 곳이 없으니 폐기하거나 그대로 둔다. M6에서 서비스가 쓸 토큰은 그때 새로 발급한다. 이 경우 지금 토큰은 무효가 된다는 점을 기억한다.
- **가정 회선 IP 안정성(미확인):** 1주일 동안 하루 한 번 아래 명령으로 IP를 화면에 띄우고, 비밀번호 관리자에 보관한 등록 IP와 눈으로 비교해 "같음/다름"만 적는다. IP 값과 해시·지문은 적지 않는다. 공유기 재부팅, 정전 복구 뒤에도 한 번 본다.

  ```bash
  curl -4 -s https://api.ipify.org; echo
  ```

- **성공 기준:** Serve·Funnel이 모두 비어 있고, 실험 데이터가 없다.
- **정지 조건:** 정리 명령이 오류를 낸다 → 오류를 읽고 남은 것을 확인한다. 남은 Serve 항목이 있으면 공개 여부와 상관없이 지운다.
- **기록할 것:** 정리 완료 날짜, IP가 바뀐 날(있다면. 값은 적지 않는다), 바뀌었을 때 토스 허용 IP를 다시 등록한 절차와 시간.

---

## 부록 A. `results.md` 양식

아래를 저장소 밖 `~/Documents/pbl-private/m5-results.md`로 복사해 채운다. 워크트리 안에서 채우지 않는다. 빈 칸은 빈 채로 두지 말고 "측정 안 함"과 이유를 적는다. 키·토큰·금액·IP(해시나 지문 포함)·계좌 식별자·실제 장비 이름과 tailnet 이름·푸시 구독 주소는 쓰지 않는다. 장비 이름은 `host-a.<tailnet>.ts.net`처럼 가린다. 값이 아닌 필드 이름, 상태 코드, 횟수, 시간만 쓴다.

````markdown
# M5 결과

- 실행일: YYYY-MM-DD ~ YYYY-MM-DD
- 실행자: 소유자
- 기기: Mac(macOS 버전: ), iPhone(모델: , iOS 버전: ), iPad(선택)
- Node 버전: / 런북 기준 커밋: 
- 상태: 진행 중 | 완료 | 정지(어느 단계: )

## M5 완료 조건

| 조건 | 결과 | 근거 |
|---|---|---|
| 잔고 조회 성공 | 예 / 아니오 | 단계 4의 어느 엔드포인트가 200인가 |
| 폰에서 패스키 등록·인증 | 예 / 아니오 / 부분 | 단계 8 표 |
| 폰에서 푸시 수신 | 예 / 아니오 / 부분 | 단계 9 표 |
| 미확인 항목의 답 기록 | 아래 표 채움 | |

## 단계별 기록

### 1. 토스 신청
- 신청일 / 승인일(또는 대기 중):
- 개인 신청 가능 여부와 조건:
- 화면 경로(실제로 본 것):
- 모의 환경 유무:
- 약관에서 이 프로젝트 사용과 관련해 걸리는 문구(위치만, 인용은 짧게):
- 정지 여부:

### 2. 허용 IP
- 등록 개수 한도:
- 변경 절차와 반영 시간:
- 등록 날짜 / 등록한 IP와 현재 IP가 같은가(같음/다름만. IP 값·해시·지문은 쓰지 않는다):
- 화면 경로:

### 3. 프로브 설정
- 기준 URL의 호스트(도메인 부분만):
- 인증 헤더 형식이 기본값(`Authorization: Bearer`)과 같았는가:
- 추가 헤더·경로 변수가 필요했는가(이름만. 계좌 순번 헤더 `X-Tossinvest-Account`가 필요했는가):
- 토큰 발급 방식 / 요청 형식이 문서 설명(form)과 같았는가 / 유효 시간 / 만료 때 동작:
- 가드가 이름 때문에 제외한 읽기 경로(필요했던 것):

### 4. 읽기 호출

| 엔드포인트 id | 경로 템플릿 | 상태 | 응답 필드 이름(값 없음) | 비고 |
|---|---|---|---|---|
| | | | | |

- 오류 응답 형식(`error code` 필드 유무):
- 429를 만났는가 / 대기 시간:
- 시세: 실시간 / 지연 / 판단 불가
- 정지 여부:

### 5~7. Tailscale와 Serve
- 설치판 / CLI 위치:
- MagicDNS·HTTPS를 켠 화면 경로:
- 이름은 중립이었는가(예/아니오):
- 개인 요금제에 Serve와 HTTPS 포함 여부:
- 실제 사용한 Serve 명령 형식(문서와 달랐다면 차이):
- Tailscale 끈 상태에서 접속: 열림 / 안 열림 (안 열림이 정상)
- 셀룰러에서 접속: 됨 / 안 됨
- 인증서 발급 소요 시간:

### 8. 패스키

| 순서 | 환경 | 결과 | 시간(ms) | 메모 |
|---|---|---|---|---|
| a 등록 | Safari 탭 | | | deviceType= backedUp= |
| b 인증 | Safari 탭 | | | |
| c 인증 | 홈 화면 앱 | | | |
| d 세션 | 홈 화면 앱 | | | |
| e 종료 후 세션 | 홈 화면 앱 | | | |
| f 세션 | Safari 탭 | | | |
| g 단독 등록·인증 | 홈 화면 앱 | | | |
| h 하루 뒤 인증 | 홈 화면 앱 | | | |

### 9. 푸시

| 상황 | 시도 | 서비스 워커 수신 | 배너 보임 | 지연 범위(ms) | 메모 |
|---|---|---|---|---|---|
| 앱 열림 | | | | | |
| 백그라운드 | | | | | |
| 앱 종료 | | | | | |
| 화면 잠금 | | | | | |
| 집중 모드 | | | | | |
| 하루 뒤 | | | | | |

- 문구가 `검토할 계획이 있습니다`이고 금액이 없었는가:
- 알림을 누르면 홈 화면 앱이 열리는가:
- 푸시 서비스 오류 코드(있다면):

### 10. 정리와 IP 안정성
- 정리 완료일:
- 일별 IP 비교(같음/다름. 값은 쓰지 않는다), 바뀐 날:

## 아직 모르는 것의 답

출처 칸에는 "공식 문서(문서 이름, 절 제목)" 또는 "직접 실측(단계)"만 적는다. 추정은 "추정"이라 적고 근거로 세지 않는다.

| 항목 | 답 | 출처 | 한계 |
|---|---|---|---|
| 토스: 개인 신청 자격과 승인 절차 | | | |
| 토스: 허용 IP 개수와 변경 절차 | | | |
| 토스: `clientOrderId`로 주문 조회가 되는가 | | | |
| 토스: 매도 대금 재사용 시점 | | | |
| 토스: LOC 접수 마감 | | | |
| 토스: 미국 확장 시간 주문 | | | |
| 토스: 대상 ETF의 실제 거래 가능 여부 | | | |
| Tailscale: 개인 요금제의 Serve·HTTPS 포함 | | | |
| iOS: 홈 화면 앱에서 패스키가 동작하는가 | | | |
| iOS: 홈 화면 앱에서 푸시가 안정적인가 | | | |
| iOS: 홈 화면 앱의 세션 유지 | | | |
| 가정용 회선 IP 안정성 | | | |

## 문서와 다른 점

런북이나 ROADMAP과 실제가 달랐던 것(화면 경로, 명령 형식, 사실 관계):

## 마찰과 다음 결정

- 막혔던 곳, 우회하지 않고 멈춘 곳:
- M6 계획에 미치는 영향(예: 패스키가 안 되면 Safari 승인 화면으로):
````

## 부록 B. 프로브 사용법과 보장

`tools/m5-probe/toss-read/cli.mjs`. 외부 의존성이 없다(Node 내장만 사용).

| 명령 | 하는 일 | 네트워크 |
|---|---|---|
| `from-spec <파일>` | 내려받은 OpenAPI 파일에서 허용 후보를 뽑는다 | 없음 |
| `check` | 설정과 환경변수 설정 여부를 본다(`set`/`NOT SET`만 출력) | 없음 |
| `list` | 허용 목록을 보여 준다 | 없음 |
| `call <id> [--query 이름=값] [--save] [--dry-run] [--reveal accountSeq]` | 허용 엔드포인트 하나를 GET으로 호출 | GET 1회 |
| `run-all [--save] [--dry-run] [--reveal accountSeq]` | 쿼리가 필요 없는 허용 엔드포인트를 순서대로 호출 | GET 여러 회, 호출 사이 1.1초 |

실행은 `npm run -s toss-read -- <명령>`이다. 종료 코드: 0 성공, 2 설정·사용법 오류, 3 정지(401·403·429·리다이렉트·5xx 또는 비정상 4xx), 4 네트워크 오류.

코드로 강제하는 것(전부 `test/toss-read.test.mjs`에 테스트가 있다):

- GET이 아닌 메서드는 가드가 던진다. `fetch`를 부르는 곳은 `http.mjs` 한 곳이고, 그 앞에 가드가 있다(소스 점검 테스트).
- 허용 목록에 없는 경로, 경로 이탈(`..`, `//`, `%`, `?`), 선언되지 않은 쿼리는 거부한다.
- 경로 **세그먼트 단위**로 쓰기·인증·자금 이동 단어를 차단한다(대소문자 무시, `-`·`_`·camelCase로 나눈 단어 기준): `oauth2`, `token`, `auth`, `login`, `key`, `secret`, `place`, `create`, `new`, `submit`, `cancel`, `modify`, `amend`, `replace`, `buy`, `sell`, `trade`, `exchange`(바로 뒤에 `rate`가 오면 제외), `transfer`, `withdraw`, `deposit`, `payment` 등과 단수 `order`. 그래서 `orders`(복수, 목록 조회), `buying-power`, `sellable-quantity`, `exchange-rate`는 허용된다. 어차피 메서드가 GET으로 고정이라 `orders`로 주문이 만들어지지는 않는다. 같은 검사가 엔드포인트 id(단수 `order`는 제외)·쿼리 이름·`baseUrl`의 경로에도 적용된다.
- `extraHeaders`와 `auth.header`로 `X-HTTP-Method-Override`류, `Host`, `Authorization`(자격 증명 헤더 자체는 예외), `Content-*`, `Cookie`, `Accept`, `X-Forwarded-*` 등을 덮어쓸 수 없다(설정 로드와 전송 직전 두 번 검사).
- 토큰은 `tossinvest.com`(또는 하위 도메인)의 https 주소에만 보낸다. 리다이렉트는 따라가지 않는다.
- 401·403·429·리다이렉트·5xx는 재시도 없이 멈추고, `run-all`은 남은 엔드포인트를 호출하지 않는다.
- 자격 증명은 옵션으로 받지 않는다(`--token` 등은 거부). 토큰은 `TOSS_ACCESS_TOKEN`에서만 읽는다.
- 출력·오류·저장 파일에서 토큰과 설정된 환경변수 값은 `[REDACTED]`로 바뀐다. 응답은 필드 이름·개수·문자열 길이·JSON 타입만 남기고 금액·텍스트·식별자는 복사하지 않는다. 계정 번호처럼 보이는 키 이름과 종목 코드처럼 보이는 키(대문자 1~8자·숫자 조합, 예: `AAPL`, `QLD`)는 `<key#n>`으로 가린다. 유일한 값 출력은 `--reveal`이다: 이름이 `Seq`로 끝나는 필드 하나(`accountSeq`)에서 3자리 이하 정수만 보여 주고 나머지는 개수만 알린다(`--save`한 요약에는 넣지 않는다).
- 응답 본문은 1MB까지만 읽는다. 더 크면 `non-json(len …)`으로 보고한다.
- 오류에서는 상태 코드와 `code`/`error` 계열 필드의 짧은 코드 문자열만 보여 주고 메시지 본문은 보여 주지 않는다. 네트워크 오류에는 URL이 나오지 않는다.

한계: 필드 이름이 민감한 정보일 가능성(드묾)은 막지 못한다. `--save`한 요약도 붙이기 전에 읽는다. 응답 오류 형식과 필드 이름은 **미확인**이라 코드가 추정한 `code`·`error`·`errorCode`·`type` 키를 못 찾을 수 있다.

## 부록 C. 의존성과 이유

`tools/m5-probe/package.json`에만 있고 루트에는 영향이 없다. 정확한 버전으로 고정하고 `package-lock.json`을 함께 둔다. `npm audit` 결과 0건(작성 시점 2026-11-04, 잠금 파일에 42개 패키지). 둘 다 `device-check`에만 쓰이며 `toss-read`에는 의존성이 없다.

| 패키지 | 버전 | 이유 |
|---|---|---|
| `@simplewebauthn/server` | 14.0.3 | 패스키 등록·인증의 서명, origin, RP ID, 챌린지, 사용자 검증 플래그 검사. 직접 구현하면 보안 오류가 나기 쉬워 검증된 라이브러리를 쓴다. |
| `web-push` | 3.6.7 | Web Push의 VAPID 서명과 페이로드 암호화(aes128gcm). 직접 구현하면 오류가 나기 쉽다. 마지막 릴리스가 2024-01이라 유지보수가 느리다. 실험용으로만 쓴다. |

M6의 실제 서버는 Rust이므로 이 의존성은 M6로 이어지지 않는다. 여기서 얻는 것은 **iOS에서 패스키와 푸시가 동작하는지**라는 사실이다.

테스트(`npm test`, 이 폴더에서 따로 돌린다)는 소프트웨어 인증기로 패스키 등록·인증 전체를 검증하고, 푸시 페이로드가 고정 문구뿐이며 금액이 들어갈 수 없는지, 127.0.0.1 외에는 바인딩하지 않는지, 외부 출처 쓰기가 거부되는지를 본다. 또 헤드리스 Chromium과 가상 인증기로 실제 페이지(`app.js`)의 패스키 등록·인증·세션 확인이 통과하는 것을 작성 시점에 한 번 확인했다(이 확인은 저장소 테스트에 포함되지 않는다). iOS에서의 동작은 코드로 검증할 수 없어 측정으로 남겼다.

## 부록 D. 미확인 목록

작성 시점에 원문으로 확인하지 못한 것이다. 소유자가 해당 단계에서 원문을 읽고 `results.md`에 답을 적는다.

**토스 Open API**
- 신청 화면 경로, 개인 신청 자격과 승인 절차, 승인 시간
- 허용 IP 등록 화면 경로의 실제 모습(설정 > Open API > 허용 IP 관리로 문서에 있음), 개수 한도, 변경 절차, 반영 시간, CIDR 가능 여부
- 토큰 유효 시간과 갱신(`POST /oauth2/token`·Bearer·계좌 헤더 `X-Tossinvest-Account`는 research.md, 요청 본문 형식·필드·토큰 호스트·`access_denied`·`token-revoked`는 개요 요약 기준이며 모두 소유자가 원문과 대조한다. API 기준 URL은 여전히 미확인)
- API 기준 URL, 읽기 엔드포인트 목록과 응답 필드, 오류 응답 형식, 속도 제한
- 모의 환경 유무
- 시세가 실시간인지 지연인지
- `clientOrderId`로 주문 조회, 매도 대금 재사용 시점, LOC 접수 마감, 미국 확장 시간 주문, 대상 ETF의 거래 가능 여부(주문 없이는 실측 불가. 문서 문구만 인용)

**Tailscale**
- Mac 설치판과 CLI 위치, 설치된 버전에서의 `tailscale serve` 형식(문서는 `--bg <포트>`), 정리·해제 명령, `tailscale funnel status` 존재 여부
- MagicDNS와 HTTPS를 켜는 화면 경로, 장비·tailnet 이름 변경 방법
- 개인 요금제에 Serve와 HTTPS가 포함되는지
- Serve가 백엔드에 전달하는 Host 헤더(`device-check`는 이 값이 `DEVICE_CHECK_ORIGIN`의 호스트와 같다고 가정하고 아니면 421을 낸다)

**iOS**
- 홈 화면 앱에서 패스키가 안정적으로 동작하는지, 패스키가 Safari 탭과 홈 화면 앱 사이에서 공유되는지
- 홈 화면 앱의 쿠키가 앱 종료 뒤에도 남는지
- 푸시의 신뢰성(앱 종료, 잠금, 집중 모드, 다음 날)
- 알림 권한을 거부했을 때 되돌리는 화면 경로
- 홈 화면 추가 메뉴 이름, 패스키 삭제 화면 경로

**기타**
- 가정용 회선 IP 안정성
