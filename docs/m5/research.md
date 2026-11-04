# M5 조사: 공개 문서로 확인한 것과 남은 것

조사일: 2026-11-04. 공개 페이지만 읽었다(로그인, 가입, 키 입력 없음). 문서 문장은 요약했다. 이미 `docs/ROADMAP.md`의 "조사로 확정된 제약"에 있는 사실(토큰 1개, 멱등 10분, 환전 API 없음, 금액·소수 주문 제한, Serve와 Funnel 구분 등)은 반복하지 않는다.

한계: 토스 OpenAPI 명세(`openapi.json`, 약 43만 자)는 웹 요약 도구로 구간별로 읽었다. 요약 도구를 거친 내용이라 경로·열거값은 소유자가 M5에서 원문과 한 번 대조한다. 명세 마지막 구간(약 40만 자 이후)과 조건부 주문·체결 이력 경로는 읽지 못했다.

## 1. 토스증권 Open API

### 1.1 개인 신청 자격과 승인 절차
- **답:** 미확인
- **근거:** https://openapi.tossinvest.com/openapi-docs/overview.md, https://openapi.tossinvest.com/openapi-docs/faq.md
- **요약:** 개요는 WTS의 설정 > Open API에서 `client_id`와 `client_secret`을 발급한다고만 쓰고, 자격 조건이나 심사 절차는 어디에도 없다. FAQ에도 없다.
- **M5 실측:** WTS에서 신청 화면이 열리는지, 별도 심사나 대기가 있는지, 개인 계좌로 가능한지 기록한다.

### 1.2 허용 IP 개수와 변경 절차
- **답:** 부분 확인
- **근거:** overview.md, faq.md
- **요약:** 등록은 설정 > Open API > 허용 IP 관리에서 한다. 미등록 IP는 403이다. 최대 개수와 변경 반영 시간(즉시인지)은 문서에 없다. 이 목록을 편집하는 것 외의 절차도 나오지 않는다.
- **M5 실측:** 등록 가능 개수, 추가·삭제 후 반영 지연, 변경에 본인 인증이 필요한지 기록한다.

### 1.3 `clientOrderId`로 주문 조회
- **답:** 확인됨(조회 불가에 가까움. 단 읽은 범위 한정)
- **근거:** https://openapi.tossinvest.com/openapi-docs/latest/openapi.json (주문 경로 구간)
- **요약:** 확인한 주문 경로는 `GET /api/v1/orders`(상태 OPEN/CLOSED 필터 필수, `from`·`to`·`symbol` 필터), `GET /api/v1/orders/{orderId}`다. `clientOrderId` 필터나 조회 경로는 보이지 않는다. `clientOrderId`는 최대 36자(영문·숫자·`-`·`_`)이고 생성 요청과 응답에만 나온다. 같은 ID에 다른 본문이면 `idempotency-key-conflict`, 처리 중 재요청이면 `request-in-progress`다. 즉 UNKNOWN 처리에서는 `orders` 목록을 기간·종목으로 조회해 응답 필드의 `clientOrderId`로 맞춰 보는 방식이 현실적이다. 응답 목록에 해당 필드가 실제로 오는지는 위 요약에서 "응답에 나온다"까지만 확인했다.
- **M5 실측:** 읽기 전용으로는 확인할 수 없다. 가짜 서버 설계 때 `OPEN` 목록과 `CLOSED` 목록의 응답 예시에서 `clientOrderId` 포함 여부를 원문으로 확인하고, 소액 파일럿(M7)에서 UNKNOWN 복구 경로를 실측한다.

### 1.4 매도 대금 재사용 시점
- **답:** 미확인
- **근거:** openapi.json, faq.md
- **요약:** `GET /api/v1/buying-power`는 현금 기준(미수 제외)이고 통화(KRW/USD)가 필수라는 설명만 있고, 미결제 매도 대금이 포함되는지는 없다. 체결 응답의 `settlementDate`(예정 결제일, 미결제면 null) 필드가 있어 결제일은 알 수 있으나 재사용 가능 시점과는 별개다. 주문 거부 사유에 `insufficient-buying-power`가 있다.
- **M5 실측:** 매도 직후 같은 날 `buying-power`가 얼마나 늘어나는지는 실주문 없이는 못 본다. M7 파일럿에서 측정한다. 그 전까지 "같은 날 매도 대금으로 매수 가능"을 가정하지 않는다(ROADMAP 포인트 6과 일치).

### 1.5 LOC 접수 마감
- **답:** 미확인 (형식은 확인됨)
- **근거:** openapi.json 주문 생성 스키마
- **요약:** LOC는 `orderType=LIMIT`와 `timeInForce=CLS`의 조합이고 미국 종목 지정가에만 허용된다. `timeInForce` 값은 `DAY`, `CLS`, `OPG`(OPG는 KRX 시초가, 미국과 무관)다. 접수 마감 시각은 문서에서 찾지 못했다. 거부 코드 `order-hours-closed`가 있다. 장외 종가 주문(시간외 종가)은 Open API로 낼 수 없고 목록에도 나오지 않는다.
- **M5 실측:** 마감 시각을 읽기 전용으로 알 방법이 없다. 소액 파일럿에서 마감 전후 거부 코드를 기록한다. 그 전까지 안전 여유(예: 정규장 마감 1시간 이상 전)를 두는 설계가 필요하다.

### 1.6 미국 확장 시간 주문
- **답:** 부분 확인
- **근거:** openapi.json, faq.md
- **요약:** 미국 시장 캘린더(`/api/v1/market-calendar/US`)는 데이 마켓, 프리마켓, 정규장, 애프터마켓 네 세션을 KST로 준다. 그러나 확장 시간에 일반 주문을 받는지에 대한 명시 문구는 없다. 소수·금액 주문은 정규장 시작부터 마감 1시간 전까지만이라는 것(이미 확정)과, 시간외 종가 유형은 API 불가라는 것만 명시되어 있다. 정수 주 지정가가 확장 시간에 되는지는 미확인이다. 이 프로젝트 v1은 LOC·정규장 지정가가 대상이라 큰 영향은 없다.
- **M5 실측:** 필수는 아니다. 필요해지면 소액 파일럿에서 시도한다.

### 1.7 읽기 전용 엔드포인트 (경로, 메서드, 인증, 속도 제한)
- **답:** 부분 확인 (명세 앞부분과 주문 구간은 확인, 뒷부분 일부와 조건부 주문·체결 이력 경로는 미확인)
- **근거:** openapi.json, overview.md
- **요약:** 모든 경로의 인증은 OAuth2 client credentials(Bearer). 계좌·주문·자산 계열은 `X-Tossinvest-Account` 헤더(계좌 순번)도 필요하다(없으면 `account-header-required`). 속도 제한은 클라이언트와 그룹별 초당 요청 수이며 문서가 예시로 든 값은 아래와 같다. 변경될 수 있다고 명시한다. 응답 헤더 `X-RateLimit-*`로 확인하고 429에는 `Retry-After`가 온다.

| 메서드 | 경로 | 용도 | 제한 그룹(예시 초당) |
|---|---|---|---|
| POST | `/oauth2/token` | 토큰 발급(읽기 아님) | AUTH 5 |
| GET | `/api/v1/accounts` | 계좌 목록, `accountSeq` | ACCOUNT 1 |
| GET | `/api/v1/holdings` | 보유 종목(국내·미국만), `symbol` 선택 | ASSET (값 미확인) |
| GET | `/api/v1/orders` | 주문 목록(OPEN/CLOSED) | ORDER_HISTORY (값 미확인) |
| GET | `/api/v1/orders/{orderId}` | 주문 상세 | ORDER_HISTORY |
| GET | `/api/v1/buying-power` | 매수 가능 금액(통화 필수) | ORDER_INFO (값 미확인) |
| GET | `/api/v1/sellable-quantity` | 매도 가능 수량 | ORDER_INFO |
| GET | `/api/v1/commissions` | 수수료 | ORDER_INFO |
| GET | `/api/v1/prices` | 현재가(최대 200종목) | MARKET_DATA 15 |
| GET | `/api/v1/orderbook`, `/trades`, `/price-limits` | 호가, 체결, 상하한가 | MARKET_DATA 15 |
| GET | `/api/v1/candles` | 봉(1분·1일, 최대 200) | MARKET_DATA_CHART 20 |
| GET | `/api/v1/stocks`, `/stocks/all`, `/stocks/{symbol}/warnings` | 종목 정보, 전체 목록(하루 1회 캐시 권장) | STOCK, STOCK_ALL 1 |
| GET | `/api/v1/exchange-rate` | 원/달러 기준 환율(1분 갱신) | MARKET_INFO |
| GET | `/api/v1/market-calendar/KR`, `/US` | 장 캘린더 | MARKET_INFO |

- 주문 계열(POST 생성, 정정 `.../modify`, 취소 `.../cancel`)은 ORDER 그룹(예시 10)이다. 매수와 매도가 합산된다. 일부 그룹은 09:00-09:10 KST에 더 낮다. 조건부 주문 그룹은 5로 예시되어 있다. 조건부 주문 조회 경로는 읽지 못했다. v1은 쓰지 않는다.
- 웹소켓은 계좌당 연결 2, 연결당 구독 100, 구독 선언 초당 5다. 개인 이벤트 피드(체결 알림)가 있다고 개요에 나오나 세부는 읽지 않았다.
- 읽기 전용 게이트웨이(M6)에 필요한 것은 `accounts`, `holdings`, `orders`, `buying-power`, `sellable-quantity`, `prices`, `exchange-rate`, `market-calendar/US`로 충분해 보인다. `ACCOUNT` 그룹이 초당 1이라 폴링 간격을 넉넉히 잡는다.
- **M5 실측:** 읽기 호출 성공 여부, 응답 필드(특히 `holdings`의 평가액 통화 처리, 달러 예수금 표시 위치), 헤더로 본 실제 제한값, 보유 종목이 아닌 `accounts`에서 달러 잔고가 어디에 나오는지.

### 1.8 레버리지 ETF(QLD) 주문 사전 요건
- **답:** 확인됨 (요건 존재), 구체 절차는 부분 확인
- **근거:** https://openapi.tossinvest.com/openapi-docs/faq.md, openapi.json(`prerequisite-required` 422)
- **요약:** 일부 미국 레버리지·인버스 ETF 주문은 사전 절차(투자자 정보 등록, 위험 고지, 약관 동의 등)가 끝나기 전에 `prerequisite-required`(422)로 거부된다. Open API로는 이 절차를 완료할 수 없고 앱의 해당 종목 구매 화면에서 해야 한다. QLD가 이 대상인지, 필요한 교육 이수 범위는 문서에 종목별로 나오지 않는다. `StockInfo`에 `leverageFactor` 필드가 있어 종목 조회로 배율은 읽을 수 있다. 언론 기사(2차 자료)는 ROADMAP 출처에 있다.
- **M5 실측:** 앱에서 QLD 구매 화면을 열어 요구되는 절차를 기록한다(주문은 하지 않아도 됨). `GET /api/v1/stocks`로 QLD의 `leverageFactor`와 경고 필드를 읽어 본다.

## 2. Tailscale

### 2.1 개인(Personal) 요금제에 Serve와 HTTPS 인증서 포함 여부
- **답:** 부분 확인 (공식 문구로 직접 확인하지 못함)
- **근거:** https://tailscale.com/pricing (Personal은 무료, 비상업 용도, 사용자 최대 6, 기기 무제한으로 표기), https://tailscale.com/docs/features/tailscale-serve, https://tailscale.com/docs/how-to/set-up-https-certificates
- **요약:** 요금제 페이지는 Personal이 거의 모든 기능을 포함한다고 쓰지만 HTTPS 인증서나 Serve를 플랜별로 나열하지 않는다. Serve와 인증서 문서에도 플랜 제한 언급이 없다(제한이 없다는 간접 근거). Serve는 tailnet에서 HTTPS 인증서를 켜야 하고, CLI가 이를 안내한다. 2차 자료(Open WebUI 문서)는 무료 개인 사용자가 관리 콘솔 DNS 설정에서 HTTPS를 켜는 흐름을 표준으로 설명한다. 사용자 수는 2차 자료마다 3과 6으로 달라 공식 페이지(6) 기준이다.
- **M5 실측:** 관리 콘솔 DNS 페이지에서 HTTPS 인증서 켜기가 가능한지, `tailscale serve`가 막히지 않는지 확인한다. 이것이 결정적 근거다.

### 2.2 Serve의 127.0.0.1 프록시와 tailnet 전용 근거
- **답:** 확인됨
- **근거:** https://tailscale.com/docs/reference/tailscale-cli/serve, https://tailscale.com/docs/features/tailscale-serve
- **요약:** `tailscale serve --bg <포트>` 형태로 로컬 서비스를 프록시한다. 문서는 프록시 대상으로 `http://127.0.0.1`만 지원한다고 쓴다(예시는 localhost). `serve`는 tailnet 안에서만 공유하고, 인터넷 공개는 `funnel`이라고 구분한다. `--bg`는 재부팅이나 `tailscale down/up` 뒤에도 유지된다. tailnet에서 온 요청에는 로그인명 등 식별 헤더가 붙고 들어온 같은 이름의 헤더는 제거된다(위조 방지). 문서는 백엔드를 localhost에만 열어 우회를 막으라고 권한다. 태그 기기나 Funnel 트래픽에는 이 헤더가 붙지 않는다.
- **M5 실측:** `tailscale serve status`로 공개 노출이 없음을 확인하고, tailnet 밖(예: 폰의 셀룰러에서 Tailscale 끔)에서 접속이 실패하는지 확인한다. 식별 헤더는 보조 정보로만 쓰고 승인 근거는 패스키로 둔다(ROADMAP 설계와 일치).

### 2.3 기기 이름이 인증서 투명성 로그에 남는 범위
- **답:** 확인됨
- **근거:** https://tailscale.com/docs/how-to/set-up-https-certificates
- **요약:** `tailscale cert`(또는 Serve가 인증서를 받을 때)를 실행한 기기의 전체 도메인 이름이 공개 CT 로그에 올라간다. 인증서를 받지 않은 기기는 나오지 않는다. tailnet 이름은 `tailNNNN.ts.net`이나 무작위 이름이라 조직명은 가려지지만 기기 이름은 가려지지 않는다. 로그에는 이름만 나오고 접근 권한은 Tailscale 규칙이 그대로 통제한다. 문서는 기기 이름에 민감한 정보가 있으면 HTTPS를 켜지 말고, 인증서 발급 전에 이름을 바꾸라고 한다. 인증서는 Let's Encrypt 발급, 90일 만료이며 Serve가 쓰는 경우의 자동 갱신 여부는 이 페이지에서 확인하지 못했다.
- **M5 실측:** 기기 이름을 중립적으로 정한 뒤 HTTPS를 켠다. 켠 뒤 이름 변경이 이미 올라간 로그를 지우지 못한다는 점을 소유자가 인지한다. Serve 사용 중 인증서 갱신이 자동인지 며칠 뒤 확인한다.

## 3. iOS 홈 화면 웹앱

### 3.1 푸시 (16.4 이상)
- **답:** 확인됨
- **근거:** https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/, https://developer.apple.com/videos/play/wwdc2023/10120/ (Apple 공식)
- **요약:** iOS/iPadOS 16.4부터 홈 화면에 추가한 웹앱에서 표준 Web Push를 쓴다. 표준 디스플레이 모드(manifest `display: standalone`)가 필요하다. 권한 요청은 탭 같은 직접 사용자 동작 안에서만 가능하다. 배지는 같은 권한에 포함된다. 전달은 APNs를 거치며 Apple 개발자 프로그램 가입은 필요 없다(서버는 `*.push.apple.com`을 허용해야 한다). 잠금 화면, 알림 센터, 집중 모드와 연동된다. Apple 문서 페이지(developer.apple.com/documentation)는 본문을 읽지 못했다.
- **M5 실측:** 홈 화면 앱에서 구독, 폰 잠금 상태 수신, 알림 탭 시 앱이 올바른 화면으로 열리는지. 푸시 서비스(APNs)는 인터넷 경유라 tailnet 밖으로 나가는 통신이 생긴다. 내용은 "검토할 계획이 있습니다"만 보낸다는 설계가 이를 전제한다. 서버 쪽 VAPID 키를 쓰는 게이트웨이가 푸시 엔드포인트로 직접 나가는지도 확인한다.

### 3.2 패스키(WebAuthn)가 홈 화면 앱에서 동작하는지
- **답:** 부분 확인 (공식 확정 문구 미확인, 문제 보고 있음)
- **근거:** https://developer.apple.com/videos/play/wwdc2023/10120/ (패스키는 로그인 권장으로만 언급, 홈 화면 앱 보증 문구 없음), https://developer.apple.com/forums/thread/815784 (개발자 포럼 보고, 2차), https://progressier.com/pwa-capabilities/biometric-authentication-with-passkeys (업체 데모, 2차)
- **요약:** Apple 공식 자료에서 "홈 화면 웹앱의 WebAuthn이 지원된다"는 명시 문구를 찾지 못했다. 업체 데모는 홈 화면 설치 후 패스키를 만든다고 안내한다. 포럼에는 iOS 18.6.2에서 홈 화면 바로가기로 연 로그인 페이지에서 패스키 시트가 두 번 뜨거나 첫 인증 뒤 로그인이 진행되지 않는 문제가 보고되어 있다(응답 없음, 일반 브라우저에서도 발생할 수 있다고 함, 바로가기가 독립 웹앱인지 불명). 따라서 "된다"도 "안 된다"도 확정할 수 없다.
- **M5 실측(필수):** iOS 26 계열 포함 현재 기기에서, 홈 화면 앱 안에서 패스키 등록과 인증이 끝까지 되는지. 이중 시트나 멈춤 재현 여부. Safari에서 등록한 패스키가 홈 화면 앱에서 보이는지(패스키는 iCloud 키체인에 있고 사이트 도메인에 묶이므로 가능성이 높지만 확인 필요). 안 되면 ROADMAP대로 Safari 승인 화면으로 대체한다.

### 3.3 알려진 제약 (Safari와의 분리, 도메인 연결)
- **답:** 부분 확인
- **근거:** WWDC23 10120(위 URL), WebKit 블로그(위 URL)
- **요약:** 홈 화면 웹앱은 Safari와 쿠키·저장소가 분리된다. 홈 화면에 추가할 때 Safari 세션이 복사된다는 설명은 Mac 웹앱에만 있고 iOS에는 없다. 즉 홈 화면 앱에서는 새로 로그인(패스키 인증)해야 한다. manifest `id`는 같은 도메인의 서로 다른 웹앱을 구분하는 용도다. 범위 밖 링크는 Safari View Controller로 열린다. 네이티브 앱용 `apple-app-site-association` 도메인 연결은 웹앱 패스키에 필요한지 근거를 찾지 못했다(2차 자료 Ory는 네이티브 앱 한정으로 설명). 패스키의 RP ID는 도메인(여기서는 `*.ts.net`의 기기 주소)에 묶인다. 기기 이름이나 tailnet 이름이 바뀌면 기존 패스키가 무효가 되므로 이름을 먼저 확정해야 한다는 것은 WebAuthn 일반 원리에서 온 추론이고 이 조사에서 문서로 확인한 것은 아니다.
- **M5 실측:** 도메인(기기 이름)을 확정한 뒤 패스키를 등록한다. 홈 화면 앱을 지웠다 다시 설치했을 때 세션과 저장소가 어떻게 되는지, Safari 세션과 별개임을 확인한다. 푸시 구독이 앱 삭제·재설치 후 다시 필요한지.

## 읽지 못했거나 확인하지 못한 목록 (미확인)

1. 토스 개인 신청 자격과 승인 절차
2. 토스 허용 IP 최대 개수, 변경 반영 시간과 본인 인증 요구
3. 토스 매도 대금 재사용 시점 (`buying-power`의 미결제 처리)
4. LOC 접수 마감 시각 (미국 종목 `CLS` 지정가라는 형식만 확인)
5. 미국 확장 시간 정수 주 주문 가능 여부
6. 토스 `holdings`·`accounts`의 달러 잔고 표시 위치, ASSET·ORDER_HISTORY·ORDER_INFO 그룹의 속도 제한 값
7. QLD가 사전 요건 대상인지와 절차의 구체적 내용
8. 조건부 주문·체결 이력 경로 (명세 일부 구간 미독)
9. Tailscale Personal에서 Serve와 HTTPS가 포함되는지의 공식 명시 문구, Serve 사용 중 인증서 자동 갱신
10. 홈 화면 앱에서 패스키 동작에 대한 Apple 공식 확정 문구

## `docs/ROADMAP.md` "아직 모르는 것" 수정 제안 (직접 고치지 않음)

현재 첫 두 항목을 아래처럼 바꾸면 된다.

- 토스(읽기 전용 호출로 M5에서 확인): 개인 신청 자격·승인 절차, 허용 IP 최대 개수·반영 시간. 문서에 없음.
- 토스(M7 소액 파일럿으로만 확인 가능): 매도 대금 재사용 시점, LOC 접수 마감 시각, 정수 주 미국 확장 시간 주문, UNKNOWN 주문 복구(조회 경로에 `clientOrderId` 필터가 없으므로 `orders` 목록에서 기간·종목으로 찾아 응답 필드로 맞춰 보는 방식을 검증), QLD 사전 절차 범위(앱 화면에서 M5에 확인 가능).
- 삭제하거나 "확인됨"으로 옮길 것: "`clientOrderId`로 주문 조회가 되는지"(조회 경로 없음, 단 응답 필드 포함 여부는 가짜 서버 설계 전 원문 확인), "대상 ETF 거래 가능 여부"는 문구를 "QLD 사전 요건 절차 범위"로 좁힌다. 요건 존재는 FAQ로 확인되었으므로 "조사로 확정된 제약" 표에 한 줄 추가한다(`prerequisite-required` 422, Open API로 해소 불가, 앱 구매 화면에서 처리).
- Tailscale·iOS 항목 분리: (a) Personal 요금제의 Serve·HTTPS는 문서에 제한 언급이 없고 공식 확정 문구도 없으니 M5에서 관리 콘솔로 확인, (b) 푸시는 Apple 공식 자료로 확인됨(16.4 이상, 표준 모드, 사용자 동작 안에서 권한 요청)이라 "아직 모르는 것"에서 빼고, (c) 패스키만 홈 화면 앱 실측 대상으로 남긴다(공식 확정 문구 없음, 포럼 보고 있음). 도메인(기기 이름)을 확정한 뒤 패스키를 등록해야 한다는 순서 제약을 M5에 적는다.
- 확정 제약 표에 추가 후보: 토스 속도 제한이 클라이언트·그룹별 초당 값이고 `ACCOUNT` 그룹이 초당 1 수준이라는 것, 시간외 종가 주문은 Open API 불가, Serve의 프록시 대상은 `http://127.0.0.1`만 지원, 홈 화면 앱은 Safari와 세션을 공유하지 않으므로 패스키 인증을 새로 한다.
