# 토스 응답 형태 표와 소유자 대조 체크리스트 (M6 S0c)

조사일 2026-11-05. 재생성: 원문을 내려받아 [toss-shape-extract.py](toss-shape-extract.py)로 `endpoints`를 다시 만든다(사용법은 파일 머리말. 오류 코드·속도 제한·열거 절은 overview 기준 손으로 유지).  공개 페이지만 읽었다(로그인, 가입, 키 입력, 실호출 없음). 기계가 읽는 전체 표는 [toss-shape.json](toss-shape.json)이고, 이 문서는 그 요약과 체크리스트다.

## 근거 수준

- **원문:** `openapi.json`(v1.2.28, SHA-256 `c5918961…b036a`), `overview.md`, `faq.md`, `asyncapi.json`(v1.2.3)을 HTTP로 직접 내려받아 파싱했다. 요약 도구를 거치지 않았다. 아래 값은 모두 이 원문에서 나왔고, `docs/m5/research.md`의 요약 도구 값과 다르면 원문이 맞다.
- **명세에 없음 = 미확인:** 명세가 침묵하는 것은 추측하지 않고 "미확인"으로 둔다.
- **스키마일 뿐이다:** 실제 응답 본문은 본 적이 없다. 필드가 명세와 같은지는 M5 읽기 호출에서 확인한다.
- 명세 버전이 바뀌면 이 표를 다시 뽑아야 한다(체크리스트 1번).

## 먼저 알아야 할 것 (설계에 영향)

1. **`GET /orders`, `GET /orders/{orderId}`, 웹소켓 `personal:order`에 `clientOrderId`가 없다.** 생성 응답에만 나온다. 가정 A1은 거짓이다. R4는 불가능하고 U2는 속성 대조(종목, 방향, 수량, 가격, 시각)로만 한다. 조회 경로도 없다(A2).
2. **앱·WTS로 낸 주문도 주문 목록에 포함된다**(faq). A10은 문서상 참이다. 단 Open API가 지원하지 않는 호가 유형(시간외 종가 등)은 목록에 안 나온다.
3. **`holdings`에 현금이 없다.** USD 현금은 `buying-power?currency=USD`의 `cashBuyingPower`뿐이다(A15).
4. **`candles`의 `adjusted` 기본값이 `true`다.** 미국 종목은 기준가가 직전 종가와 5% 넘게 차이 날 때만 조정하고(faq), 제공 시작 이전 구간은 `adjusted=false`여도 수정된 값뿐이다(faq). 일봉 거래량에는 시간외 체결이 들어갈 수 있다. 미국 일봉 종가는 정규장 공식 종가다(faq). 종가 대조(P4, R8) 때 이 셋을 감안한다.
5. 속도 제한 값이 research와 다르다: ASSET 5, ORDER_HISTORY 5, ORDER_INFO 6(09:00~09:10 KST 3), MARKET_INFO 3, TRANSACTION 5, ACCOUNT 1.

## 경로와 키 (읽기만. 모든 응답은 `result` 아래, 숫자는 문자열 decimal)

공통: Bearer 토큰. `X-Tossinvest-Account`(accountSeq 정수)는 ★ 표시 경로에 필수. 속도 그룹은 괄호.

| 경로 | 쿼리 | 응답 키 경로(형식) |
|---|---|---|
| `POST /oauth2/token` (AUTH) | 본문 form: `grant_type`, `client_id`, `client_secret` | `access_token`, `token_type="Bearer"`, `expires_in`(초, 예시 86400). 오류는 OAuth2 형식 |
| `GET /accounts` (ACCOUNT) | 없음 | `result[].accountNo`, `accountSeq`(int), `accountType`(현재 BROKERAGE만) |
| ★`GET /holdings` (ASSET) | `symbol?` | `result.items[].symbol, name, marketCountry, currency, quantity, lastPrice, averagePurchasePrice`; `.marketValue.{purchaseAmount,amount,amountAfterCost}`, `.profitLoss.{amount,rate,…}`, `.dailyProfitLoss`, `.cost.{commission,tax(null 가능)}`; 요약 `result.marketValue.amount.{krw,usd(null 가능)}` 등 |
| ★`GET /orders` (ORDER_HISTORY) | `status`(OPEN\|CLOSED, 필수), `symbol`, `from`, `to`(date, 주문일 KST), `cursor`, `limit` | `result.orders[].orderId, symbol, side, orderType, timeInForce, status, price(null), quantity, orderAmount(null), currency, orderedAt, canceledAt(null)`; `.execution.{filledQuantity, averageFilledPrice, filledAmount, commission, tax, filledAt, settlementDate}`(`execution`은 항상 있다. 체결 전 `filledQuantity`="0", 나머지는 null. 웹소켓의 order에는 `filledAt`이 없다); `result.nextCursor, hasNext` |
| ★`GET /orders/{orderId}` (ORDER_HISTORY) | | 위 `orders[]` 한 건과 같은 모양, `result` 바로 아래 |
| ★`GET /buying-power` (ORDER_INFO) | `currency`(KRW\|USD, 필수) | `result.currency`, `result.cashBuyingPower`(현금 기준, 미수 제외. KRW 정수, USD 소수) |
| ★`GET /sellable-quantity` (ORDER_INFO) | `symbol`(필수) | `result.sellableQuantity` |
| ★`GET /commissions` (ORDER_INFO) | | `result[].marketCountry, commissionRate(0.00015=0.015%), startDate(null), endDate(null)` |
| ★`GET /transactions` (TRANSACTION) | `transactionTypes[]`, `from`, `to`, `cursor`, `limit` | `result.transactions[]`: `transactionType`(BUY, SELL, SECURITIES_TRANSFER_IN/OUT, DEPOSIT, WITHDRAWAL, EXCHANGE_IN/OUT, DIVIDEND, INTEREST, FEE), `symbol, quantity, filledPrice, amount, commission, tax, netAmount, exchangeRate, settlementDate, settled, transactionTime, isCancellation`; `nextCursor, hasNext` |
| `GET /prices` (MARKET_DATA) | `symbols`(쉼표, 최대 200) | `result[].symbol, timestamp(null 가능), lastPrice, currency` |
| `GET /candles` (MARKET_DATA_CHART) | `symbol`, `interval`(1m\|1d), `count`(기본 100, 최대 200), `before`, `adjusted`(기본 true) | `result.candles[].timestamp, openPrice, highPrice, lowPrice, closePrice, volume, currency`(최신순); `result.nextBefore` |
| `GET /exchange-rate` (MARKET_INFO) | `baseCurrency`, `quoteCurrency`(필수), `dateTime?` | `result.rate, midRate, basisPoint, rateChangeType(UP\|EQUAL\|DOWN), validFrom, validUntil` |
| `GET /market-calendar/US` (MARKET_INFO) | `date?`(미국 현지) | `result.{today,previousBusinessDay,nextBusinessDay}.{date, dayMarket, preMarket, regularMarket, afterMarket}`; 각 세션 `{startTime,endTime}`(KST, 휴장 null). date 생략 시 today는 한국 날짜(관측 2026-11-10, 가정 A22). 게이트웨이는 항상 뉴욕 날짜를 명시한다. 날짜 없이 부른 한국 토요일에는 그 토요일을 세션 null로 답했다(관측 2026-11-07) |
| `GET /stocks` (STOCK) | `symbols`(필수) | `result[].symbol, market, securityType, status, currency, leverageFactor(null), …` |
| ★`GET /conditional-orders` (CONDITIONAL_ORDER_HISTORY) | `status`(OPEN\|CLOSED) 등 | `result.conditionalOrders[]`, `nextCursor, hasNext`. v1은 쓰지 않는다. 형태는 json |
| `POST /orders` (ORDER, 쓰기. 가짜 서버 참고용) | 본문 JSON | 200 `result.orderId`(동기 반환), `result.clientOrderId`(요청값 또는 null) |

- 페이징: `OPEN`은 `limit`·`cursor`를 무시하고 전량을 준다. `CLOSED`는 기본 20, 최대 100, `cursor`로 잇는다. `from`·`to` 미지정 = 계좌 개설 이후 전체(faq, A9의 범위).
- 체결 이력은 주문당 1행(평균 체결가, 마지막 체결 시각)이다. 건별 체결 REST는 없다(faq). 웹소켓 `personal:order`는 주문 스냅샷과 이벤트(PENDING, PARTIAL_FILL, FILL, CANCELING, CANCELED, REPLACING, REPLACED, REJECTED 등)를 준다.
- 명세가 "모르는 값을 허용하라"고 적은 열거는 9개이고 나머지에는 주석이 없다. 구현은 전부 허용한다. 주문 상태 10종은 json의 `enums`에 있다.
- 헤더: 모든 응답 `X-Request-Id`, 정상·429 응답 `X-RateLimit-Limit/Remaining/Reset`, 429에만 `Retry-After`, 401에 `WWW-Authenticate`. **`Date`는 어디에도 선언되지 않았다.**

## 오류 형태와 코드

본문 `{"error":{"requestId","code","message","data?"}}`. `message`는 빈 문자열일 수 있다(명세에 `code`의 빈 값 언급은 없지만 구현은 받아 준다). 토큰 발급의 400, 401, 403만 OAuth2 형식(`error`, `error_description`)이고, 403은 `access_denied`다. 토큰 429는 위 봉투다.

| 상태 | 코드 |
|---|---|
| 400 | `invalid-request`, `confirm-high-value-required`, `account-header-required`, `unsupported-*` |
| 401 | `invalid-token`, `expired-token`, `token-revoked`, `login-user-not-found`, `edge-blocked`(Authorization 없음) |
| 403 | `ip-not-allowed`, `forbidden`, `edge-blocked` |
| 404 | `account-not-found`, `order-not-found`, `stock-not-found`, `exchange-rate-not-found`, `conditional-order-not-found`, `sector-not-found`, `edge-blocked` |
| 409 | `request-in-progress`, `already-filled/canceled/modified/rejected/processing`, `opposite-pending-order-exists`(국내만) |
| 422 | `insufficient-buying-power`, `order-hours-closed`, `prerequisite-required`, `idempotency-key-conflict`, `insufficient-sellable-quantity`, `price-out-of-range`, `account-restricted`, `max-order-amount-exceeded` 외 json 참조 |
| 414, 415 | `edge-blocked`, `unsupported-content-type` |
| 429 | `rate-limit-exceeded`, `edge-rate-limit-exceeded` |
| 500 | `internal-error`, `maintenance` |

## 미확인 가정(A) 연결

| A | 답 | 근거 |
|---|---|---|
| A1 | **거짓.** 목록·상세에 `clientOrderId` 없음 | openapi `Order` 스키마, asyncapi |
| A2 | 참(조회 경로 없음) | openapi 경로 전수 |
| A3 | 참: 36자, `[A-Za-z0-9_-]`, 멱등 10분 | `OrderCreateRequest` |
| A5 | **미확인.** 429가 주문을 만들지 않았다는 문구는 없다. 429 대응 권장은 `Retry-After` 후 재시도와 지수 백오프·jitter뿐이다. 401, 403의 "주문 미생성"도 명시 없음. 보수 분류 유지 | overview 429 절 |
| A7 | **원문 확인.** 생성 200이 `result.orderId`를 동기 반환 | `createOrder` 응답 |
| A9 | 부분: 범위는 확인(위 페이징). 반영 지연은 **미확인** | orders 설명, faq |
| A10 | **참(문서).** 앱·WTS 주문 포함. 실측으로 재확인 | faq "어떤 주문이 조회되나요?" |
| A13 | **부분.** 필드 `timestamp`는 있으나 `null` 가능(체결 미발생 등). 폴백 필요 | `prices` |
| A15 | 확인: 보유는 `quantity`, `averagePurchasePrice`, `currency`(KRW\|USD). USD 현금 = `buying-power`만. 수수료율 소수 비율 | holdings, buying-power, commissions |
| A16 | **미확인.** 분할 반영 시점 문구 없음(`transactions`에 액면분할 ISIN 언급뿐) | 전수 검색 |
| A17 | **미확인.** `Date` 헤더 선언 없음. M5 실호출에서 응답 헤더로 확인 | 헤더 선언 |
| A21 | **참(문서, 미국).** "정규장 공식 종가"(faq). 조건: `adjusted` 기본 true라 원값은 `adjusted=false`를 명시하고, 위 4번 한계가 있다. 1d `timestamp`는 현지 자정을 KST로 표기 | faq 캔들 절 |
| A4 | 코드 표기와 상태 위치는 위 표. 본문 `error.code` | overview |
| A6, A19 | 미확인(변화 없음) | |
| A8 | 상태 10종 확인. 부분 체결 = `PARTIAL_FILLED` + `execution.filledQuantity` | `OrderStatus` |
| A12 | 부분: US 지정가 $1 이상은 소수 둘째 자리(0.01달러)까지(초과 절삭). `CLS`는 미국 `LIMIT`만 | `price`, `timeInForce` |
| A14 | `expires_in` 있음(초) | 토큰 응답 |
| A18 | 확인: 위 속도 제한 | overview |

## 소유자 대조 체크리스트

M5에서 한다. 원문은 [openapi.json](https://openapi.tossinvest.com/openapi-docs/latest/openapi.json), [overview](https://openapi.tossinvest.com/openapi-docs/overview.md), [faq](https://openapi.tossinvest.com/openapi-docs/faq.md)이다. 표시는 `results.md`에 `N 일치` 또는 `N 차이: …` 한 줄이다. 실호출 항목은 M5 4단계의 `shape`(필드 이름, 개수)에서만 본다. 프로브는 값과 헤더를 출력하지 않는다.

| N | 열 곳 | 볼 것 | 표시 |
|---|---|---|---|
| 1 | openapi.json 맨 위 `info.version` | `1.2.28`인가 | 다르면 "버전 X"만 적는다(표 재생성 필요) |
| 2 | openapi.json의 `components.schemas.Order`(주문 항목 스키마, 파일 전체 검색 말고 이 스키마만) | `clientOrderId`가 **없는가** | 있으면 즉시 차이로 적는다(A1 뒤집힘) |
| 3 | 같은 파일 `POST /api/v1/orders` 200 | `result.orderId`와 `clientOrderId` 두 키 | 일치/차이 |
| 4 | overview "에러 응답" 표 | `ip-not-allowed`(403), `token-revoked`(401), `request-in-progress`(409), `idempotency-key-conflict`(422), `order-hours-closed`(422), `rate-limit-exceeded`(429)가 있는가 | 일치/없는 코드 |
| 5 | overview "Rate Limits" 표 | 호출할 경로의 그룹 값이 json의 `rateLimitsPerSecond`와 같은가(ACCOUNT 1, ASSET 5, ORDER_HISTORY 5, ORDER_INFO 6, MARKET_DATA 15, MARKET_INFO 3) | 일치/다른 값 |
| 6 | M5 4단계 `shape`(holdings, buying-power) | holdings 필드 이름에 현금이 **없고**, buying-power에 `cashBuyingPower`가 있는가. 값은 적지 않는다 | 일치/차이 |
| 7 | M5 4단계 `shape`(prices) | 필드 이름에 `timestamp`가 있는가(null 가능 여부는 프로브로 못 본다. 명세 확인으로 충분) | 있음/없음 |
| 8 | (M5에서 하지 않는다) | 프로브가 헤더를 출력하지 않아 `Date`(A17)와 `X-RateLimit-*` 실제값은 볼 수 없다 | S4 클라이언트 또는 M6 형태 점검으로 넘긴다고 `results.md`에 적는다 |
| 9 | faq "주문 · 체결 조회" 첫 줄 | "앱·WTS로 낸 주문도 포함" 문구가 있는가. 실측은 M6 첫 수동 주문에서 한다 | 일치/차이 |
| 10 | openapi.json `GET /api/v1/candles`의 `adjusted` | 기본값 `true`인가 | 일치/차이 |
| 11 | M5 4단계 `shape`(orders) | 주문이 있으면 `execution` 아래 필드 이름이 명세(5절 표)와 같은가. 없으면 "주문 없음" | 일치/없음 |

명세가 침묵하는 것(분할 반영 시점, 429·401·403이 주문을 만들었는지, 반영 지연, LOC 마감, 허용 IP)은 대조할 문구가 없다. 실측으로만 알 수 있어 체크리스트에서 뺐다.
