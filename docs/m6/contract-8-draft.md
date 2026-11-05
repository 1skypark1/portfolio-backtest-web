# M6 설계 초안: CONTRACT §8과 구현 분할

상태: **§8은 채택해 옮겼다(2026-11-05, M6 S0a).** 기준은 [`CONTRACT.md` §8](../CONTRACT.md)이고, 아래 1절은 옮기기 전 원본이라 M5와 S0c로 고친 내용이 없다(`pbl1-`로 가려내는 규칙, R6의 이유, 가정 상태 등). 2026-11-06 S2·S6 해석 확정([결정](../decisions.md))도 없다. 1절의 §8.3 해시(`planHash` 대상, 10진수 정준형)·이벤트 필드·`rule`, P4 판정 분모·T0·가격 기준, P6 `feeReserveUsd`, P7 단계 1~3, P8 금액 추정과 수수료, P9 `funded`·`shortUsd`·`legNo`, P10 (e)·(f)와 `partial`, P11 `EXPIRED`는 계약과 다르다. 규칙은 1절을 읽지 말고 계약을 읽는다. 2~6절의 범위, 구현 브리프, 가짜 서버 시나리오는 계속 쓴다. `planner`(Opus xhigh, 읽기 전용)가 2026-11-04 밤에 쓴 설계안이고, D1~D12는 2026-11-05에 권장값으로 확정됐다([결정](../decisions.md)).

주의:
- 이 문서는 `AGENTS.md`와 `.claude/settings.json`의 변경(소유자 전용 명령 추가, deny 추가)과 `deny.toml` 라이선스 확대를 제안한다. D10, D11은 권장값으로 결정됐다. D11(`AGENTS.md`, `.claude/settings.json`)은 M6 S0a에서 바꿨고, D10(`deny.toml`)은 S0b에서 바꾼다.
- 토스·macOS·Tailscale 사실의 현재 상태는 `CONTRACT.md` §8.16에 있다. 이 문서의 가정 설명은 원문 대조 전에 썼다.
- 초안이 로드맵에 제기한 이견(재전송 문구, 섀도 정의, M6의 패스키 필요, 토큰 재발급 문구, M6a/M6b 분할, 세금 추정의 완료 조건 제외)은 5절에 있다. 소유자 결정은 바꾸지 않았다.

---

# M6 설계안: CONTRACT §8 초안과 파일 소유별 구현 브리프

planner, Opus xhigh, 읽기 전용. 파일은 하나도 고치지 않았다. 아래 내용은 지휘 세션이 기록할 초안이다.

**핵심 판단 다섯 가지**
1. **계좌 쪽 크레이트를 7개로 나눈다.** 계좌 쪽의 순수 논리는 `pbl-core`에 넣지 않고 새 크레이트 `pbl-account`에 둔다. `pbl-core`는 M2·M3와 함께 쓰는 규칙만 담는다. 장부(`pbl-ledger`), 가짜 서버(`pbl-toss-fake`), 알림(`pbl-notify`)도 크레이트로 떼어 작성자를 하나씩 둔다. 그래서 로드맵의 크레이트 목록(`docs/ROADMAP.md:85`)과 `docs/CONTRACT.md:22`을 고쳐야 한다. 하네스가 정할 수 있는 일이다.
2. **M6 읽기 API도 패스키 로그인이 필요하다.** 127.0.0.1은 같은 Mac의 모든 프로세스가 닿는다. 에이전트도 닿고, Serve 식별 헤더는 로컬에서 위조할 수 있다. 그래서 패스키는 M7 승인만이 아니라 M6에도 필요하다. 소유자 결정 D2다.
3. **토스 호출은 게이트웨이만 한다.** 형태 점검 같은 CLI 도구도 관리 소켓을 거친다. CLI가 토큰을 따로 받으면 게이트웨이의 토큰이 즉시 무효가 된다(`docs/ROADMAP.md:55`).
4. **자동 재전송은 같은 `clientOrderId`로도 하지 않는다.** 로드맵의 "10분 뒤 자동 재전송 금지"(`docs/ROADMAP.md:58`)와 "자동 재전송 없음"(`docs/ROADMAP.md:145`)을 더 엄격한 쪽으로 통일한다.
5. **판정과 실행 시점을 §4와 맞춘다.** 밴드 판정은 직전 거래일 종가로 하고, 수량은 지금 시세로 다시 계산해 그날 종가 LOC로 낸다. §4의 "t 종가 판정, t+1 종가 실행"(`docs/CONTRACT.md:170`)과 같은 구조라 백테스트와 실계좌의 차이가 줄어든다.

**M6을 시작하기 전에 필요한 것**
- M5 완료와 명세 원문 대조(`docs/m5/research.md:5`).
- §4 개정. 종목별 상하한과 부족분 우선 납입을 넣는다(`docs/ROADMAP.md:187`).
- 소유자 결정 D1~D11.

---

## 1. CONTRACT §8 초안 본문

---- §8 초안 시작 ----

## 8. 계획·승인·주문 상태·대사

실계좌 쪽 크레이트(`pbl-account`, `pbl-ledger`, `pbl-toss`, `pbl-notify`, `pbl-gateway`, `pbl`)가 따르는 계약이다. 언제 리밸런싱하고 목표를 어디로 맞추는지는 §4가 정한다. 이 절은 그 결과를 실제 계좌의 정수 주 주문으로 바꾸고, 기록하고, 브로커와 맞춰 보는 규칙을 정한다. 필드나 규칙을 바꾸려면 이 절을 먼저 고친다.

토스 API에 관한 문장 가운데 공식 원문으로 확인하지 않은 것은 (가정 A#)로 표시하고 §8.16에 모은다. 가정이 틀린 것으로 드러나면 그 가정을 쓰는 규칙부터 고친다.

**단계:** M6은 읽기 전용이다. 다음은 M7에서 구현한다.
- 승인(§8.6)
- 주문 전송과 그 상태(§8.7의 `INTENDED`·`UNKNOWN`·`ABSENT`)
- 응답 분류(§8.8)

M7 전에는 어떤 빌드에도 주문 생성 호출이 없다. 장부 형식(§8.11)은 M7 이벤트까지 지금 정해 두어, 형식을 옮기지 않고 이어 간다.

### 8.1 원칙

1. **브로커가 기준이다.** 잔고, 주문, 체결은 브로커가 준 값이 기준이다. 장부는 관측과 우리 의도를 기록할 뿐 브로커 값을 덮어쓰지 않는다.
2. **모르면 보내지 않는다.** 결과를 모르는 주문은 `UNKNOWN`이고, 어떤 경우에도 자동으로 다시 보내지 않는다.
3. **기록이 먼저다.** 밖으로 나가는 쓰기(주문, 알림)는 그 의도를 장부에 내구적으로 쓴 뒤에만 한다.
4. **승인한 그대로 보낸다.** 승인은 계획 해시 하나에 묶인다. 계획이 바뀌면 승인은 무효이고, 승인 뒤에는 수량과 가격을 다시 계산하지 않는다.
5. **계좌 데이터는 서비스 사용자 밖으로 나가지 않는다.** 예외는 소유자 tailnet 기기로의 전달뿐이다. 알림에는 계좌 데이터를 넣지 않는다.

### 8.2 경계

| 항목 | 규칙 |
|---|---|
| 프로세스 | `pbl-gateway` 하나가 별도 macOS 사용자(이하 서비스 사용자)로 돈다. 토큰 보유, 장부 쓰기, 토스 호출은 이 프로세스만 한다. 형태 점검 같은 CLI 도구도 관리 소켓을 거쳐 게이트웨이에 맡긴다. 토큰을 따로 받지 않는다 |
| 토큰 잠금 | 게이트웨이는 시작할 때 서비스 사용자 폴더의 `token.lock`에 배타 잠금(flock)을 잡고, 끝날 때까지 놓지 않는다. 잠금을 못 잡으면 시작하지 않는다(`TOKEN_LOCK_HELD`). 토큰은 메모리에만 둔다. 만료 전에 미리 다시 받는 것만 허용하고, 401을 받으면 다시 받지 않는다(§8.10 H5) |
| 저장 위치 | 장부, 앵커, 설정, 패스키 공개키, 세션 해시, 푸시 구독은 서비스 사용자 홈의 `Library/Application Support/pbl/`(권한 0700)에 둔다. 토스 키와 VAPID 개인키는 서비스 사용자의 Keychain에 둔다(가정 S1). 저장소, `data/`, 개발 계정 홈에는 두지 않는다 |
| 시작 거부 | 다음 중 하나면 시작하지 않는다(`CONFIG_INVALID`). 저장 폴더가 git 작업 트리 안에 있다(상위에 `.git`). 그룹이나 기타 사용자에게 읽기·쓰기 권한이 있다. 바인드 주소가 루프백이 아니다 |
| 네트워크 | HTTP는 `127.0.0.1`에만 연다. 외부 접근은 Tailscale Serve뿐이고 Funnel은 쓰지 않는다. 나가는 연결은 코드의 허용 목록에 있는 곳만 간다. 토스 API 호스트와 저장된 Web Push 구독의 엔드포인트다 |
| 관리 | 다음 명령은 서비스 사용자가 소유한 Unix 소켓(권한 0600)으로만 받는다. HTTP 경로는 두지 않는다. 재개, 확인(ack), UNKNOWN 해소, 키 가져오기, 패스키 등록 코드 발급·폐기, 장부 초기화, 섀도 보고 |
| 커밋 금지 | 장부, 관측, 계획, 실제 브로커 응답은 커밋하지 않는다(AGENTS.md:20). 저장소에는 합성 픽스처만 둔다. 픽스처의 가짜 비밀은 실제 형식(`tsck_live_` 등)과 다르게 만들어, 비밀 스캔 면제가 필요 없게 한다 |
| 로그 | 프로세스 로그에는 코드, 이벤트 번호, 해시 앞 8자만 쓴다. 금액, 수량, 종목, 토큰, 계좌 번호는 쓰지 않는다. 비밀을 담는 타입은 `Debug` 출력에서 값을 가린다 |
| 진단 반출 | 서비스 사용자 밖으로 내보내는 진단은 `pbl status --redacted`와 `pbl shadow report --redacted`의 출력뿐이다. 코드, 개수, 시각, 해시 앞자리만 담는다 |
| 배포 | 게이트웨이와 그것이 제공하는 앱 파일은 소유자가 태그를 받아 깨끗한 빌드로 서비스 사용자 영역에 설치한다. 개발 계정은 설치 경로에 쓸 수 없다 |

### 8.3 공통 형식과 데이터 모델

**형식**
- 시각은 UTC RFC 3339 밀리초다. 거래일은 뉴욕 기준 `YYYY-MM-DD`다.
- 금액과 가격은 10진수 문자열이고, 수량은 정수 주다. 목표 비중은 정수 bp이고 합이 10000이다. 화면에 내는 백분율만 소수다.
- 해시 대상에는 부동소수점을 넣지 않는다. 정준 직렬화는 RFC 8785(JCS), 해시는 SHA-256이다. 객체마다 영역 문자열을 앞에 붙인다(`pbl/target/v1`, `pbl/snapshot/v1`, `pbl/plan/v1`, `pbl/approve/v1`, `pbl/ledger/v1`).

| 객체 | 필드(요지) | 식별 |
|---|---|---|
| 목표 Target | `assets[{symbol, weightBp, lowerBp, upperBp}]`, `rule`(§4), `cooldownHours` | `targetHash` |
| 관측 Snapshot | `takenAt`, `tradingDate`, `session{state, closeAt, cutoffAt}`, `holdings[{symbol, qty, sellableQty, avgPriceUsd?}]`, `cash{usdBuyingPower, krwBuyingPower}`, `openOrders[]`, `quotes[{symbol, priceUsd, quoteAt?}]`, `prevClose[{symbol, closeUsd}]`, `fxUsdKrw`, `parts{이름: 읽은 시각}` | `snapshotHash`. `holdingsHash`는 종목과 수량만 덮는다 |
| 계획 Plan | `ruleVersion`, `targetHash`, `snapshotHash`, `holdingsHash`, `reason`(`band`·`calendar`·`contribution`), `variant`(`full`·`sellsOnly`·`buysOnly`), `funded`, `shortUsd`, `legs[]`, `caps`, `cutoffAt`, `createdAt` | `planId`(ULID), `planHash` |
| 다리 Leg | `legNo`, `symbol`, `side`(`BUY`·`SELL`), `qty`, `orderType`(`LIMIT`), `timeInForce`(`CLS`·`DAY`), `limitPriceUsd`, `refPriceUsd`, `refPriceAt`, `estNotionalUsd` | `(planId, legNo)` |
| 승인 Approval (M7) | `planId`, `planHash`, `nonce`, `issuedAt`, `expiresAt`, `credentialId`, `uv`, 검증 결과 | `approvalId` |
| 주문 Order | `origin`(`ours`·`manual`·`external`), `planId?`, `legNo?`, `clientOrderId?`, `requestHash?`, `orderId?`, `state`, `filledQty`, `avgFillPriceUsd?` | `clientOrderId` 또는 `orderId` |
| 체결 Fill | `orderId`, `filledQty`, `avgPriceUsd`, `feeUsd?`, `settlementDate?`, `observedAt`, `diffVsRefBp`, `diffVsCloseBp` | `(orderId, observedAt)` |
| 대사 Reconcile | `snapshotId`, `ok`, `codes[]`, `positions[{symbol, deltaQty, explainedBy[]}]`, `cashDeltaUsd` | 이벤트 번호 |
| 정지 Halt | `codes[]`, `by`(`owner-phone`·`owner-mac`·`system`) | 이벤트 번호 |

`clientOrderId`는 `pbl1-`에 무작위 Crockford base32 26자를 붙인 31자다(가정 A3). 다리마다 하나이고 다시 쓰지 않는다. 계좌, 금액, 종목 정보를 담지 않는다. 접두사 `pbl1-`는 브로커 목록에서 우리 주문을 가려내는 데 쓴다.

### 8.4 목표

- **T1.** 유효한 목표는 하나다. 비중 합은 10000bp이고, 상하한은 §4의 종목별 규칙을 따른다.
- **T2.** 목표를 바꾸면 `TARGET_PROPOSED`로 기록하고, 제안 시각에 대기 시간(기본 72시간)을 더한 때에 유효해진다. 대기는 Mac에서만 끌 수 있다. 첫 목표는 대기 없이 유효하다. 대기 중인 변경은 폰에서 취소할 수 있다(`TARGET_CANCELED`).
- **T3.** 목표 변경 요청은 로그인 세션만으로 받지 않는다. 그 요청을 위한 새 패스키 서명(UV=1)이 있어야 한다.
- **T4.** 계획은 지금 유효한 목표만 쓴다. 대기 중인 목표로는 계획을 만들지 않는다.

### 8.5 계획

- **P1. 결정적이다.** 계획은 목표, 관측, 설정, `ruleVersion`의 함수다. 입력이 같으면 `planHash`도 같다. `pbl shadow verify`와 독립 검증기가 이 성질을 이용한다.
- **P2. 만들 수 있는 조건.** 아래를 모두 지켜야 계획을 만든다. 하나라도 어기면 해당 막음 코드를 기록하고 만들지 않는다.
  - 정규장이 열린 거래일이고 지금이 `cutoffAt` 이전이다.
  - 시세가 `maxQuoteAgeSec`(기본 60) 안에 갱신됐다.
  - 관측의 각 부분을 `maxSpreadSec`(기본 20) 안에 읽었고, 읽기 전후의 미체결 목록이 같다.
  - 계획에 든 종목에 미체결 주문이 없다.
  - 마지막 대사가 OK이고 `maxReconcileAgeSec`(기본 600) 안에 했다.
  - UNKNOWN 주문이 없고 정지 상태가 아니다.
- **P3. 마감.** `cutoffAt`은 정규장 마감에서 `leadMin`(기본 60분)을 뺀 시각이다. 마감 시각은 브로커 장 캘린더 값을 쓰고, 조기 마감일도 그 값을 따른다(가정 A11·A19).
- **P4. 판정과 크기.** 언제 하고 목표를 어디로 맞추는지는 §4가 정한다.
  - 밴드 판정은 직전 거래일 종가(`prevClose`, 가정 A21)로 계산한 비중으로 한다. 수량은 지금 시세로 다시 계산하고, 그날 종가에 체결되게 낸다. §4의 "t 종가 판정, t+1 종가 실행"과 같은 구조다.
  - 달력 규칙은 해당 기간의 마지막 거래일에 지금 시세로 계산한다.
- **P5. 매도 수량.** `floor(|차이| / refPrice)`로 정하고, 보유 수량과 매도 가능 수량 중 작은 쪽을 넘지 않는다.
- **P6. 매수에 쓸 돈.** 관측의 USD 매수 가능 금액에서 수수료 예비를 뺀 값이다. 같은 계획의 매도 대금은 넣지 않는다. 같은 날 매도 대금을 다시 쓸 수 있다는 가정 A6이 확인되기 전까지 그렇다.
- **P7. 매수 수량.**
  1. 종목마다 먼저 `floor(차이 / limitPrice)`주를 잡는다.
  2. 남은 돈으로 한 번에 1주씩 더한다. 대상은 목표 대비 부족 금액이 가장 큰 종목이고, 동률이면 종목 코드 오름차순으로 고른다.
  3. 그 1주가 해당 종목의 목표 이탈을 줄이고 돈이 남을 때만 더한다.
- **P8. 지정가.** 매수는 `ceilTick(ref × (1 + slipBp/10000))`, 매도는 `floorTick(ref × (1 − slipBp/10000))`이다. `slipBp` 기본값은 100이고, 호가 단위는 0.01달러다(가정 A12). 매수 금액은 지정가로 계산한다.
- **P9. 계획 변형.**
  - `full`: 매수 한도를 풀고 계산한 계획이다. 필요한 돈이 P6 이하면 `funded=true`다.
  - 필요한 돈이 P6을 넘으면 `full`은 `funded=false`와 부족 달러 `shortUsd`를 달고 표시만 한다. 이때 승인할 수 있는 `sellsOnly` 계획을 따로 낸다.
  - 매수는 매도 대금을 쓸 수 있게 된 뒤 새 계획으로 낸다. 소유자가 환전하면 다음 점검에서 `full`을 다시 계산한다.
  - 납입은 `buysOnly`다.
- **P10. 불변식.** 계획을 만든 직후 검사한다. 어기면 그 계획을 버리고 `PLAN_INVARIANT`로 정지한다. (c)는 `funded=true`인 계획에만 적용한다.
  - (a) 수량은 양의 정수다.
  - (b) 매도 수량은 보유 수량과 매도 가능 수량 중 작은 쪽 이하다.
  - (c) 매수 지정가 금액의 합과 수수료 추정의 합이 P6 이하다.
  - (d) 한 계획에서 같은 종목을 사고팔지 않는다.
  - (e) 실행 뒤 Σ|비중 − 목표|가 실행 전보다 크지 않다.
  - (f) 범위 안에 있던 종목을 범위 밖으로 밀지 않는다.
  - (g) 다리 수와 금액이 `caps` 안이다. M6에서는 넘으면 표시만 하고, M7에서는 막는다.
  - (h) (M7) 허용 목록에 없는 종목이 없다.
- **P11. 계획 상태.**
  - M6: `PROPOSED`에서 `DONE`, `SKIPPED`, `EXPIRED`, `SUPERSEDED` 중 하나로 끝난다.
  - M7: `PROPOSED`에서 `APPROVED`, `EXECUTING`을 거쳐 `DONE`이나 `HALTED`로 간다. `APPROVED`에서 `VOID`로도 갈 수 있다.
  - 새 계획이 나오면 같은 이유의 이전 계획은 `SUPERSEDED`가 된다. `cutoffAt`이 지나면 `EXPIRED`가 된다.
- **P12. 건너뛰기.** 소유자가 건너뛰면 계획은 `SKIPPED`다. 이유와 이탈 종목 집합이 같은 계획은 다시 알리지 않고 화면에 "건너뜀"으로 보인다. 이탈 종목 집합이 바뀌거나 달력 리밸런싱일이 오면 다시 알린다.
- **P13. 수동 실행(M6).**
  - 브로커 주문 목록에 `pbl1-` 접두사가 없는 주문이 있고, `PROPOSED` 계획의 다리와 종목, 방향, 수량이 같고, 그 계획의 거래일에 생겼으면 `MANUAL_MATCHED`로 묶는다. 수량이 다르면 `MANUAL_DIFFERENT`로 보여 준다.
  - 모든 다리가 묶이고 체결 뒤 대사가 OK이면 계획은 `DONE`이다.
  - 이 규칙은 토스 앱에서 낸 주문이 API 목록에 보인다는 가정 A10에 기댄다.

### 8.6 승인 (M7에서 구현)

- **A1. 승인 대상.** 승인은 `planHash` 하나에 대한 것이다. `planHash`는 목표 해시, 관측 해시, 보유 해시, 모든 다리, 상한, `cutoffAt`, `ruleVersion`을 덮는다. 다리 일부만 승인하지 않는다. "매도만" 승인은 별도 `sellsOnly` 계획을 승인하는 것이다. `funded=false` 계획은 승인할 수 없다.
- **A2. 도전값.** `SHA-256("pbl/approve/v1" ‖ planHash ‖ nonce ‖ expiresAt)`이다. nonce는 32바이트 무작위 값이고 서버가 만든다. 한 번만 쓸 수 있다.
- **A3. 유효 조건.** 아래를 모두 만족해야 한다. 동기화 패스키는 서명 횟수가 0일 수 있으므로 서명 횟수는 근거로 쓰지 않는다.
  - 등록돼 있고 폐기되지 않은 자격 증명이다.
  - UV=1이다.
  - origin과 RP ID가 설정값과 같다.
  - 지금이 `expiresAt` 이전이다. `expiresAt`은 발급 시각에 15분을 더한 값과 `cutoffAt` 중 이른 쪽이다.
  - 계획이 `PROPOSED`다.
- **A4. 세션만으로는 승인하지 않는다.** 승인마다 새 서명이 필요하다. 승인 화면이 보여 주는 내용은 서버가 `planId`로 다시 만든 것이다.
- **A5. 보내기 직전 점검.** 새로 관측해서 아래를 모두 확인한다. 하나라도 어기면 계획은 `VOID`가 되고(`SNAPSHOT_DRIFT` 등), 새 계획과 새 승인이 필요하다. 승인된 수량과 지정가는 다시 계산하지 않는다.
  - `holdingsHash`와 목표 해시가 계획과 같다.
  - 각 시세가 refPrice의 ±`driftBp`(기본 50) 안이다.
  - P2와 P6이 지금도 맞다.
- **A6. 재사용 금지.** 쓴 nonce, 폐기된 자격 증명, 이미 `APPROVED`나 `EXECUTING`인 계획에 대한 승인은 거부한다.

### 8.7 주문 상태 기계

| 상태 | 뜻 | 끝 상태 |
|---|---|---|
| `INTENDED` | 보낼 의도를 내구 기록했다. 실제로 보냈는지는 모른다 | 아님 |
| `ACCEPTED` | 브로커가 `orderId`를 주었다 | 아님 |
| `PARTIAL` | 미체결로 남은 채 일부 체결됐다 | 아님 |
| `UNKNOWN` | 접수됐는지 모른다 | 아님 |
| `FILLED` | 전량 체결됐다 | 끝 |
| `CLOSED_PARTIAL` | 일부 체결된 뒤 닫혔다(만료·취소) | 끝 |
| `CLOSED_UNFILLED` | 체결 없이 닫혔다 | 끝 |
| `REJECTED` | 확정 거절됐다(§8.8). 주문이 만들어지지 않았다 | 끝 |
| `ABSENT` | `UNKNOWN`이었으나 만들어지지 않았다고 확정했다(U4) | 끝 |

| 시작 | 사건 | 도착 | 조건과 부수 효과 |
|---|---|---|---|
| (없음) | 의도 기록 | `INTENDED` | A5를 통과했고 `ORDER_INTENDED`를 내구 커밋했다(O2) |
| `INTENDED` | 접수 응답 | `ACCEPTED` | `orderId`를 기록한다(가정 A7) |
| `INTENDED` | 확정 거절 | `REJECTED` | §8.8의 처리를 따른다 |
| `INTENDED` | 그 밖의 모든 결과 | `UNKNOWN` | 시간 초과, 연결 끊김, 5xx, `request-in-progress`, 해석할 수 없는 응답, 시간 초과 뒤 늦게 온 응답 |
| `INTENDED` | 재시작 때 응답 기록 없음 | `UNKNOWN` | 장부를 다시 읽을 때 정한다 |
| `ACCEPTED` | 관측: 체결 수량 > 0이고 미체결 | `PARTIAL` | 가정 A8 |
| `ACCEPTED`, `PARTIAL` | 관측: 체결 수량 = 수량 | `FILLED` | `FILL_OBSERVED`를 기록한다 |
| `ACCEPTED`, `PARTIAL` | 관측: 닫힘, 0 < 체결 < 수량 | `CLOSED_PARTIAL` | 남은 수량은 다시 내지 않는다(O5) |
| `ACCEPTED` | 관측: 닫힘, 체결 0 | `CLOSED_UNFILLED` | |
| `UNKNOWN` | 대사에서 브로커 주문 하나와 맞음 | 관측한 상태 | U2와 U3 |
| `UNKNOWN` | U4의 세 조건을 모두 충족 | `ABSENT` | 소유자가 Mac에서 확인한다 |
| 끝이 아닌 상태 | 대사 모순 | (그대로) | `RECONCILE_MISMATCH`로 정지한다 |

수동 주문과 외부 주문(`origin` ≠ `ours`)은 처음 관측될 때 `ACCEPTED` 이후의 관측 상태로 들어온다. `INTENDED`, `UNKNOWN`, `ABSENT`를 거치지 않는다.

- **O1.** 다리 하나에 주문은 하나다. 한 다리의 `ORDER_INTENDED`는 장부에 한 번만 있을 수 있다.
- **O2. 보내기 전에 기록한다.** `ORDER_INTENDED`(`clientOrderId`, 요청 본문 해시)를 내구 커밋(§8.11 L3)한 뒤에야 네트워크 호출을 시작한다.
- **O3. 응답을 기록한 뒤 다음으로 간다.** 결과를 `ORDER_RESPONSE`로 커밋한 뒤에야 다음 다리를 보낸다.
- **O4.** §8.8에서 "확정 거절"이 아닌 결과는 모두 `UNKNOWN`이다.
- **O5. 자동 재전송은 없다.** 같은 `clientOrderId`로든 새 ID로든, 10분 멱등 창 안이든 밖이든 다시 보내지 않는다. 부분 체결의 남은 수량도 다시 보내지 않는다. 다시 주문하려면 새 계획과 새 승인이 필요하다.
- **O6.** `UNKNOWN`이 하나라도 있으면 어떤 다리도 보내지 않는다(`ORDER_UNKNOWN`으로 정지).
- **O7. 보내는 순서.** `full` 계획은 매수 다리를 먼저 보낸다. P6에 따라 매수는 이미 있는 달러로 충당된다. 매수가 하나라도 확정 거절되면 매도는 보내지 않고 정지한다. 매수를 모두 보낸 뒤 매도를 보낸다.
- **O8.** 끝 상태에서 나가는 전이는 없다.
- **O9.** 관측에 따른 전이는 한 방향으로만 간다. 체결 수량은 줄지 않고, 끝 상태는 되돌아가지 않는다. 어기면 `RECONCILE_MISMATCH`다.

**UNKNOWN 해소 (M7)**
- **U1.** `UNKNOWN`에 들어가면 그 계획은 `HALTED`가 되고, 정지 코드는 `ORDER_UNKNOWN`이며, 알림 `attention`을 보낸다.
- **U2.** 읽기만으로 찾는다. `listGraceSec`(기본 120초)가 지난 뒤, 5분 뒤, 그 뒤로는 점검 때마다 해당 종목과 거래일의 OPEN·CLOSED 목록을 읽는다. 목록 항목에 `clientOrderId`가 있으면 그것으로 맞추고(가정 A1), 없으면 종목, 방향, 수량, 지정가, 유형, 시각 창으로 맞춘다.
- **U3.** 후보가 정확히 하나면 그 상태로 옮기고 `ORDER_RESOLVED{by}`를 기록한다. 둘 이상이면 `UNKNOWN`으로 두고 소유자가 Mac에서 정한다.
- **U4.** 후보가 없으면 아래 셋을 모두 충족할 때까지 `UNKNOWN`으로 둔다. 셋이 모두 맞아야 `ABSENT`가 된다.
  - (a) 그 주문이 살아 있을 수 있는 거래 세션이 끝났다.
  - (b) 그 종목의 보유 수량이 보내기 직전 관측과 같다.
  - (c) 소유자가 Mac에서 `pbl resolve <intent> --absent`를 실행했다.
- **U5.** 해소는 읽기만으로 한다. 해소 과정에서 아무것도 보내지 않는다.

### 8.8 응답 분류 (M7, 가정 A4·A5)

여기서 "확정 거절"은 아래 표에 확정 거절로 적힌 결과만이다. 표에 없는 결과는 `UNKNOWN`이다.

| 결과 | 분류 | 주문 | 계획과 전역 |
|---|---|---|---|
| 2xx, `orderId` 있음 | 접수 | `ACCEPTED` | 다음 다리로 간다 |
| 422 `insufficient-buying-power` | 확정 거절 | `REJECTED` | `BUY_REJECTED`로 정지하고 남은 다리를 보내지 않는다 |
| 422 `prerequisite-required` | 확정 거절 | `REJECTED` | 위와 같다. 그 종목은 허용 목록에서 뺀다 |
| `order-hours-closed` | 확정 거절 | `REJECTED` | 첫 다리면 `PAST_CUTOFF`로 막는다. 아니면 `PLAN_PARTIAL`로 정지한다 |
| 403 `ip-not-allowed` | 확정 거절(가정 A5) | `REJECTED` | `IP_NOT_ALLOWED`로 정지한다 |
| 401 | 확정 거절(가정 A5) | `REJECTED` | `AUTH_INVALID`로 정지한다 |
| 400, 요청 형식 오류 | 확정 거절 | `REJECTED` | 우리 버그이므로 `PLAN_INVARIANT`로 정지한다 |
| `idempotency-key-conflict` | 모름 | `UNKNOWN` | `IDEMPOTENCY_CONFLICT`로 정지한다 |
| `request-in-progress` | 모름 | `UNKNOWN` | U1을 따른다 |
| 429 | 모름(가정 A5가 확인될 때까지) | `UNKNOWN` | U1을 따른다 |
| 5xx, 시간 초과, 연결 끊김, 해석 불가, 늦게 온 응답 | 모름 | `UNKNOWN` | U1을 따른다 |
| 표에 없는 4xx와 코드 | 모름 | `UNKNOWN` | `UNCLASSIFIED_RESPONSE`로 정지한다 |

### 8.9 대사

- **R1.** 브로커 값이 기준이다. 화면의 잔고, 주문, 체결은 마지막으로 관측한 브로커 값이다.
- **R2. 시점.** 게이트웨이 시작 때, 정기 점검에서 계획을 만들기 전, (M7) 주문 응답마다, 장 마감 뒤 첫 점검(기본 마감 30분 뒤)에 한다.
- **R3. 우리 주문.** 장부에서 `orderId`가 있는 주문은 모두 브로커 목록이나 상세에 있어야 하고, 상태가 O9를 지켜야 한다. 어기면 `RECONCILE_MISMATCH`다.
- **R4. 모르는 우리 주문.** 브로커 목록에 `pbl1-` 접두사 주문이 있는데 장부에 그 `clientOrderId`가 없으면 `UNKNOWN_ORDER`다. 가정 A1이 거짓이면 이 점검은 할 수 없고, R5가 대신 잡는다.
- **R5. 보유 변화 설명.** 직전 대사 관측과 이번 관측 사이의 종목별 보유 변화는, 그 사이 관측된 모든 주문(우리, 수동, 외부)의 체결 수량 변화의 합과 같아야 한다. 차이가 남으면 `POSITION_UNEXPLAINED`다. 분할과 이체가 여기에 걸린다(가정 A16). 소유자가 Mac에서 `pbl ack`로 새 기준을 받아들일 때까지 계획을 만들지 않는다. M7에서는 정지한다.
- **R6. 현금은 맞추지 않는다.** 배당(목록 API 없음), 환전, 입금이 보이지 않기 때문이다. 변화는 `cashDeltaUsd`로 기록만 한다. 계획은 언제나 새 관측의 매수 가능 금액을 쓴다.
- **R7. 목록 반영 지연.** 주문이 생긴 뒤 `listGraceSec` 동안은 목록에 없어도 불일치로 보지 않는다(가정 A9).
- **R8. 체결 기록.** 주문당 평균 1행을 `FILL_OBSERVED`로 기록한다. 계획의 refPrice와 그날 종가(브로커 일봉, 가정 A21) 대비 차이를 bp로 남긴다. 이 값이 기록 탭의 "체결과 시뮬레이션 가정"이다.
- **R9.** 결과는 `RECONCILE{ok, codes}`로 남긴다. 계획(P2)과 재개(H4)에는 OK이고 신선한 대사가 필요하다.

### 8.10 정지와 재개

- **H1.** 정지 여부는 장부에서 계산한다. 마지막 `RESUME` 뒤에 `HALT`가 있으면 정지 상태이고, 재시작해도 유지된다.
- **H2. 정지할 수 있는 쪽.**
  - 시스템: §8.14의 정지 코드.
  - 폰의 소유자: 로그인 세션이면 된다(`OWNER_HALT`).
  - Mac의 소유자.
- **H3. 정지 중 동작.**
  - 승인할 계획을 내지 않는다. M6에서는 "정지 중, 참고용"으로만 보여 준다.
  - 아무것도 보내지 않는다.
  - 읽기와 대사는 계속한다. 단 `IP_NOT_ALLOWED`와 `AUTH_INVALID`일 때는 읽기도 멈춘다.
  - 브로커에 이미 있는 주문을 자동으로 취소하지 않는다.
- **H4. 재개.** Mac의 관리 소켓에서 `pbl resume --codes …`로만 한다. 폰과 HTTP에는 재개 경로가 없다.
  - 조건: 체인과 앵커 검증이 OK, 새 대사가 OK, `UNKNOWN` 없음, 코드별 조건(§8.14) 충족.
  - 재개하면 `RESUME{codes}`를 기록한다.
- **H5.** `AUTH_INVALID`에서 재개할 때는 토큰을 한 번 다시 받는다. 다른 발급자가 없다는 소유자 확인(`--confirm-single-issuer`)이 필요하다.
- **H6.** 정지할 때마다 알림 `attention`을 한 번 보낸다(N4의 빈도 제한 안에서).

### 8.11 장부

- **L1. 형식.** SQLite 파일 하나다. 이벤트 표는 `events(seq INTEGER PRIMARY KEY, ts TEXT, kind TEXT, v INTEGER, payload BLOB, prev BLOB, hash BLOB)`이고, `payload`는 JCS 바이트다.
- **L2. 해시.** `hash = SHA-256("pbl/ledger/v1" ‖ 0x00 ‖ u64be(seq) ‖ ts ‖ 0x00 ‖ kind ‖ 0x00 ‖ u16be(v) ‖ payload ‖ prev)`다. 첫 이벤트 `GENESIS`의 `prev`는 0으로 채운 32바이트다. `seq`는 1부터 빈틈없이 붙는다.
- **L3. 내구 커밋.** WAL, `synchronous=FULL`, macOS의 `fullfsync`와 `checkpoint_fullfsync`를 켠다. 커밋이 돌아온 뒤에만 그 이벤트가 기록된 것으로 본다. 쓰기에 실패하면 `LEDGER_WRITE_FAILED`로 정지한다.
- **L4. 추가 전용.** 이벤트 표의 UPDATE와 DELETE는 트리거로 막는다. 계획과 주문의 현재 상태를 담는 투영 표는 장부에서 다시 만들 수 있는 캐시이고, 해시 체인에 들지 않는다. 시작할 때마다 다시 만든다.
- **L5. 앵커.** 커밋할 때마다 `ledger.anchor`(seq, hash)를 임시 파일에 쓰고 이름을 바꾼 뒤 fullfsync로 갱신한다. 시작할 때 체인 전체를 검증하고, 앵커의 seq가 장부에 있으며 해시가 같은지 본다. 어긋나면 `LEDGER_CHAIN_BROKEN`이나 `LEDGER_ANCHOR_MISMATCH`로 정지한다.
- **L6. 시각.** 이벤트 시각은 지금과 직전 이벤트 시각 중 늦은 쪽이다. 시스템 시계가 직전 시각보다 5초 넘게 이르면 `CLOCK_SKEW`로 정지한다.
- **L7. 쓰는 프로세스는 게이트웨이 하나다.** SQLite 배타 잠금을 잡는다. CLI는 관리 소켓으로 요청하고, 게이트웨이가 멈춰 있을 때만 읽기 전용으로 검증한다.
- **L8. 없으면 만들지 않는다.** 장부가 없으면 게이트웨이는 시작하지 않는다(`LEDGER_MISSING`). 새 장부는 소유자의 `pbl ledger init`으로만 만든다. §7의 기준선 규칙과 같다.
  - 체인이 깨진 뒤에는 `pbl ledger init --recover`를 쓴다. 옛 장부는 지우지 않고 이름을 바꿔 읽기 전용으로 보관한다.
  - 소실이나 복구 뒤 만든 장부는 `GENESIS.recovered=true`를 단다. 첫 대사에서 `pbl1-` 주문이 보이면 `UNKNOWN_ORDER`로 정지한다.
- **L9. 백업은 없다**(ROADMAP:46). 장부를 잃으면 이력은 사라지고, 현재 상태는 브로커에서 다시 읽는다.
- **L10. 이벤트 종류.** 예약한 것까지 포함한 목록이다.

| 종류 | 단계 | 종류 | 단계 |
|---|---|---|---|
| `GENESIS`, `CONFIG_SET` | M6 | `HALT`, `RESUME`, `POSITION_ACK` | M6 |
| `TARGET_PROPOSED`, `TARGET_EFFECTIVE`, `TARGET_CANCELED` | M6 | `PASSKEY_ENROLLED`, `PASSKEY_REVOKED`, `SESSIONS_REVOKED` | M6 |
| `SNAPSHOT`, `RECONCILE`, `CHECK` | M6 | `NOTIFY_SENT`, `ERROR` | M6 |
| `PLAN_PROPOSED`, `PLAN_STATE` | M6 | `APPROVAL_CHALLENGE`, `APPROVAL_ACCEPTED`, `APPROVAL_REJECTED` | M7 |
| `ORDER_OBSERVED`, `FILL_OBSERVED`, `MANUAL_MATCHED`, `EXTERNAL_ORDER` | M6 | `ORDER_INTENDED`, `ORDER_RESPONSE`, `ORDER_RESOLVED` | M7 |

`CHECK`는 정기 점검 하나의 결과다. 담는 것은 막음·미룸 코드, 계획 해시(있으면), 강제 시험 계획의 해시다. 강제 시험 계획은 이탈이 없어도 전체 복원을 계산한 것으로, 섀도가 계획 경로를 매일 거치게 하려고 둔다. 화면에는 보이지 않는다.

### 8.12 읽기 API와 세션

| 경로 | 인증 | 응답 키(이 목록 밖의 키는 없다) |
|---|---|---|
| `GET /api/v1/status` | 세션 | `mode`(`readOnly`·`armed`), `liveOrders`, `halted`, `haltCodes[]`, `haltedAt`, `haltedBy`, `lastSnapshotAt`, `quoteAgeSec`, `nextCheckAt`, `ledger{chainOk, headSeq, headHashPrefix, lastReconcileAt, reconcileOk}`, `targetPending{effectiveAt}` 또는 null |
| `GET /api/v1/account` | 세션 | `asOf`, `stale`, `totalUsd`, `totalKrw`, `fxUsdKrw`, `cashUsd`, `cashKrw`, `positions[{symbol, qty, priceUsd, valueUsd, weightPct, targetPct, lowerPct, upperPct, band}]`, `curve[{date, totalUsd}]` |
| `GET /api/v1/plans/current` | 세션 | `plan`: null 또는 `{planId, planHashPrefix, state, variant, funded, reason, createdAt, cutoffAt, legs[{legNo, symbol, side, qty, orderType, timeInForce, limitPriceUsd, estNotionalUsd, match}], totals{sellUsd, buyUsd, feeUsd, slippageUsd}, dollars{haveUsd, needUsd, shortUsd}, after[{symbol, weightPct}], alternatives[{variant, planId, funded}]}` |
| `POST /api/v1/plans/{planId}/skip` | 세션 | 204 |
| `GET /api/v1/contribution?usd=` | 세션 | `usd`, `asOf`, `legs[{symbol, qty, costUsd, weightAfterPct}]`, `leftUsd` |
| `GET /api/v1/log?kind=&before=` | 세션 | `items[{seq, at, kind, code, symbol?, side?, qty?, priceUsd?, diffPct?}]`, `next` |
| `GET /api/v1/fills/summary` | 세션 | `count`, `since`, `meanDiffPct`, `assumedSlipPct` |
| `GET /api/v1/tax/estimate`(선택, §4 세금 옵션 뒤) | 세션 | `year`, `fifoKrw`, `movingAvgKrw`, `estimate: true` |
| `POST /api/v1/halt` | 세션 | 204 |
| `POST /api/v1/target`, `DELETE /api/v1/target/pending` | 세션 + UV / 세션 | `effectiveAt` / 204 |
| `POST /api/v1/auth/options`, `/auth/verify`, `/auth/logout` | 없음 / 세션 | WebAuthn 표준 필드만 |
| `POST /api/v1/enroll/options`, `/enroll/verify` | Mac에서 발급한 1회 코드(10분) | WebAuthn 등록 필드만 |
| `POST /api/v1/push/subscribe` | 세션 | 204 |
| (M7) `POST /api/v1/plans/{planId}/challenge`, `/approve` | 세션 + UV | `challenge`, `expiresAt` / `approvalId` |

- **W1.** 응답은 표의 키만 갖는다. 브로커 응답을 그대로 넘기지 않고, 필드마다 새로 만든다.
- **W2.** 어떤 응답에도 다음이 없다. 계좌 번호와 계좌 순번, client id와 secret, 토큰, `orderId`와 `clientOrderId` 전체, 장부 원문, 파일 경로, VAPID 개인키.
- **W3. 세션.** 패스키 인증(UV=1) 뒤 `__Host-` 쿠키를 준다(Secure, HttpOnly, SameSite=Strict). 서버에는 토큰의 해시만 둔다. 유지 기간은 기본 7일이고, Mac에서 전부 폐기할 수 있다(`SESSIONS_REVOKED`).
- **W4.** 상태를 바꾸는 요청은 `Origin`이 설정한 Serve 주소와 같고 `X-PBL-Request: 1` 헤더가 있어야 받는다. `Host`가 설정값이 아니면 모든 요청을 거부한다.
- **W5.** Serve 식별 헤더의 로그인 이름이 설정한 소유자와 다르면 거부한다. 이 헤더는 로컬에서 위조할 수 있으므로 인증 근거로 쓰지 않는다(가정 S5).
- **W6.** 앱 정적 파일과 실험실 데이터는 같은 origin에서 제공한다. 실험실은 로그인이 없어도 된다. CSP는 `default-src 'self'`, `connect-src 'self'`이고 외부 스크립트는 없다.
- **W7. 시험.**
  - 경로마다 JSON 키 집합이 `crates/pbl-gateway/api/examples/`의 예시와 같은지 본다.
  - 가짜 서버가 심은 비밀 표식(가짜 토큰, 가짜 계좌 번호)이 어떤 응답 바이트에도 나오지 않는지 본다.

### 8.13 알림

- **N1.** 알림 본문은 종류 열거값 하나로만 만든다. 만드는 함수는 계좌 데이터를 인자로 받지 않는다.
- **N2.** 허용 키는 `k`, `t`, `u` 셋뿐이다.

| `k` | `t` | `u` |
|---|---|---|
| `plan_ready` | 검토할 계획이 있습니다 | `/#/rebalance` |
| `attention` | 확인할 일이 있습니다 | `/#/home` |

- **N3.** 금액, 수량, 종목, 코드, 시각, 개수를 넣지 않는다.
- **N4.** 보내기 전에 `NOTIFY_SENT{k}`를 커밋한다. 같은 `k`는 6시간에 한 번까지만 보낸다.
- **N5.** 본문은 Web Push 표준 암호화(RFC 8291)와 VAPID(RFC 8292)를 쓴다. 보내는 곳은 구독이 준 엔드포인트뿐이다.
- **N6. 시험.** 모든 `k`의 직렬화가 위 표와 바이트 단위로 같은지 본다.

### 8.14 오류·정지 코드

종류는 넷이다.
- **정지:** 전역이고 재시작에도 유지된다. 재개는 Mac에서만 한다.
- **막음:** 이번 계획만 막는다. 다음 점검에서 다시 본다.
- **미룸:** 일시적인 문제다. 읽기만 자동으로 다시 시도하고, 주문 전송은 다시 시도하지 않는다.
- **거부:** 앱의 요청을 거절한다. 상태는 바뀌지 않는다.

| 코드 | 종류 | 원인 | 풀리는 조건 | 단계 |
|---|---|---|---|---|
| `OWNER_HALT` | 정지 | 소유자가 폰이나 Mac에서 정지 | `pbl resume` | M6 |
| `IP_NOT_ALLOWED` | 정지(읽기도 멈춤) | 403 `ip-not-allowed`(A4) | 소유자가 IP를 다시 등록한 뒤 `pbl resume`. 재개 때 읽기가 한 번 성공해야 한다 | M6 |
| `AUTH_INVALID` | 정지(읽기도 멈춤) | 만료 전 401 | `pbl resume --confirm-single-issuer`(H5) | M6 |
| `CLOCK_SKEW` | 정지 | 브로커 `Date`와 30초 넘게 차이(A17) 또는 L6 | 시계를 고친 뒤 resume | M6 |
| `LEDGER_CHAIN_BROKEN`, `LEDGER_ANCHOR_MISMATCH` | 정지 | L5 | 소유자 조사 뒤 `pbl ledger init --recover` | M6 |
| `LEDGER_WRITE_FAILED` | 정지 | L3 | 쓰기 시험이 성공한 뒤 resume | M6 |
| `RECONCILE_MISMATCH` | 정지 | R3, O9 | `pbl ack` 뒤 resume | M6·M7 |
| `UNKNOWN_ORDER` | 정지 | R4, L8 | `pbl ack <order>` 뒤 resume | M6 |
| `POSITION_UNEXPLAINED` | M6 막음, M7 정지 | R5 | `pbl ack` | M6 |
| `PLAN_INVARIANT` | 정지 | P10 위반, 400 응답 | 수정본을 배포한 뒤 resume | M6 |
| `UNCLASSIFIED_RESPONSE` | 읽기: 미룸과 기록, 주문: 정지 | 분류표에 없는 응답 | 분류표를 갱신 | M6·M7 |
| `ORDER_UNKNOWN` | 정지 | O6, U1 | U2~U4로 해소한 뒤 resume | M7 |
| `BUY_REJECTED` | 정지 | §8.8의 422 | 소유자가 환전이나 사전 절차를 마친 뒤 resume | M7 |
| `PLAN_PARTIAL` | 정지 | 첫 다리 뒤 거절 | 대사 OK 뒤 resume | M7 |
| `IDEMPOTENCY_CONFLICT` | 정지 | §8.8 | 해소하고 버그를 고친 뒤 | M7 |
| `MARKET_CLOSED`, `PAST_CUTOFF`, `STALE_QUOTE`, `SNAPSHOT_INCONSISTENT`, `OPEN_ORDERS_PRESENT`, `RECONCILE_STALE` | 막음 | P2, P3 | 다음 점검 | M6 |
| `TARGET_PENDING` | 표시만 | T2 | `effectiveAt` | M6 |
| `CAP_EXCEEDED` | M6 표시, M7 막음 | P10(g) | | M6·M7 |
| `NOT_ALLOWLISTED`, `SNAPSHOT_DRIFT` | 막음 | P10(h), A5 | 새 계획 | M7 |
| `RATE_LIMITED`, `BROKER_UNAVAILABLE` | 미룸 | 읽기의 429, 5xx, 시간 초과 | 자동. 점검 창을 넘기면 놓친 점검으로 기록한다 | M6 |
| `SESSION_REQUIRED`, `UV_REQUIRED`, `ORIGIN_MISMATCH`, `CREDENTIAL_REVOKED`, `ENROLL_CODE_INVALID` | 거부 | W3~W5 | | M6 |
| `APPROVAL_EXPIRED`, `APPROVAL_REPLAYED`, `PLAN_NOT_APPROVABLE` | 거부 | A3, A6 | | M7 |
| `CONFIG_INVALID`, `LEDGER_MISSING`, `TOKEN_LOCK_HELD` | 시작 안 함 | §8.2, L8 | 원인을 없앤다 | M6 |

### 8.15 위험 대응표 (ROADMAP:143-154)

| 위험 | 막는 규칙 | 시험 | 단계 |
|---|---|---|---|
| 중복 주문 | O1~O6, U1~U5, R4, L3 | 가짜 서버 F18~F20, F22, F23. 다리마다 브로커 주문이 1건 이하이고 POST가 1회다 | M7(L3과 R4는 M6) |
| 수량 오류 | P5~P10, A1·A3·A5, §8.3의 정수와 10진수 | P10 proptest, 손계산 골든, Python 독립 검증 차이 0, 분할일 픽스처(F10) | M6, M7 |
| 매도만 체결 | P6, P9, O7, `BUY_REJECTED`, O5, 허용 목록 | F14, F15, F21. 매도 POST 0회, 재시도 0회 | M7 |
| 폰 분실·탈취 | W3, A2~A4, A6, H2·H4(재개는 Mac에서만), `pbl passkey revoke`, Tailscale 기기 제거(소유자) | 폐기된 자격 증명, 쓴 도전값, 세션만으로 한 승인이 모두 거부된다 | M6(세션), M7 |
| 원격 노출 | §8.2 네트워크, W4~W6 | 루프백이 아닌 바인드면 시작 거부, 잘못된 Host·Origin 거부. 소유자가 tailnet 밖 접속 실패와 `serve status`를 확인 | M6 |
| 알림 내용 유출 | N1~N6 | 직렬화 바이트 비교 | M6 |
| 키 노출 | §8.2 저장 위치·관리·로그, W2, (M7) 태그 빌드와 무장 | 비밀 표식 0회. 개발 계정에서 카나리 Keychain 항목과 관리 소켓에 접근하면 실패한다 | M6, M7 |
| 토큰 충돌 | §8.2 토큰 잠금과 게이트웨이 단독 호출, H5 | F2, F3. 토큰 발급 1회 | M6 |
| 장부 훼손 | L1~L8, R1 | 바이트 변조, 행 삭제, 끝 자르기, 옛 사본 복원, 쓰는 중 kill | M6 |
| 오래된 데이터 | P2, P3, R7 | F5~F7. 휴장, 조기 마감, 지연 시세 픽스처 | M6 |
| (추가) 같은 Mac의 에이전트 | §8.2(별도 사용자, 0700, 관리 소켓), W3 | 개발 계정에서 세션 없이 API를 부르면 401, 소켓 접근은 실패 | M6 |
| (추가) 배포 경로 | §8.2 배포, W6의 CSP | 설치 스크립트가 태그와 깨끗한 작업 트리만 받는다 | M6 |
| (추가) 장부 소실 | L8, L9 | 장부 없이는 시작을 거부한다 | M6 |

### 8.16 이 절이 기대는 가정

출처는 `docs/m5/research.md`다. 경로와 열거값은 요약 도구를 거쳐 읽은 것이고, 원문과 대조하기 전이다.

| ID | 내용 | 근거 | 쓰는 규칙 |
|---|---|---|---|
| A1 | `GET /orders` 목록 항목에 `clientOrderId`가 온다 | research:24 | R4, U2 |
| A2 | `clientOrderId`로 조회하는 경로는 없다 | research:24 | U2 |
| A3 | `clientOrderId`는 36자 이하이고 영문, 숫자, `-`, `_`만 쓴다 | research:24 | §8.3 |
| A4 | 거절 코드 문자열과 HTTP 상태, 오류 본문에서 코드 필드의 위치 | research:24,30,36,75 | §8.8, §8.14 |
| A5 | 표에서 확정 거절로 둔 4xx는 주문을 만들지 않았다. 429는 처리 전에 거절한 것이다 | 미확인 | §8.8 |
| A6 | 매도 대금을 같은 날 다시 쓸 수 있는지, `buying-power`가 미결제 대금을 어떻게 다루는지 | research:27-31 | P6, P9 |
| A7 | 주문 생성 응답이 동기적으로 `orderId`를 준다 | 미확인 | §8.7 |
| A8 | 주문 상태 열거값과 부분 체결 표현. 체결은 주문당 평균 1행이다 | ROADMAP:60 | §8.7, R8 |
| A9 | 주문이 목록에 반영되기까지의 지연, 페이지 처리, `from`·`to` 범위 | 미확인 | R7, U2 |
| A10 | 토스 앱에서 낸 주문이 Open API 주문 목록에 보인다 | 미확인 | P13, R5 |
| A11 | 장 캘린더가 정규장 마감을 KST로 주고 조기 마감을 반영한다 | research:42 | P3 |
| A12 | 호가 단위 0.01달러이고, 정수 주 `LIMIT`+`CLS`를 받는다 | research:36 | P8 |
| A13 | 시세 응답에 시세 시각이 있다 | 미확인 | P2 |
| A14 | 토큰 응답에 `expires_in`이 있다. 다시 받으면 이전 토큰은 즉시 무효다(확인됨) | ROADMAP:55 | §8.2, H5 |
| A15 | 보유 응답의 수량, 평균 단가, 통화. USD 현금이 나오는 위치. 수수료율 형식 | research:70,125 | §8.3, P6 |
| A16 | 분할 같은 기업 행위가 보유에 반영되는 시점. 기업 행위 API는 없다 | 미확인 | R5 |
| A17 | 응답 헤더에 `Date`가 있다 | 미확인 | `CLOCK_SKEW` |
| A18 | ASSET, ORDER_HISTORY, ORDER_INFO 그룹의 속도 제한 값 | research:54-59 | 클라이언트의 속도 제한 |
| A19 | LOC 접수 마감 시각 | research:33-37 | P3 |
| A20 | `X-Tossinvest-Account` 계좌 순번이 바뀌지 않는다 | research:48 | 설정 |
| A21 | 일봉(`candles` 1일)의 종가가 공식 종가다 | 미확인 | P4, R8 |
| S1 | 서비스 사용자의 Keychain을 백그라운드 서비스가 읽을 수 있다. launchd 종류에 따라 다르다 | 미확인 | §8.2 |
| S2 | FileVault가 켜져 있으면 정전 뒤 재시동이 잠금 화면에서 멈춘다 | 미확인 | 섀도 정의 |
| S3 | 홈 화면 앱에서 패스키 등록과 인증이 된다 | research:106-110 | W3, A3 |
| S4 | 홈 화면 앱에서 Web Push를 받는다. 게이트웨이가 APNs 엔드포인트로 직접 보낸다 | research:100-104 | N5 |
| S5 | Serve 식별 헤더는 Serve를 거친 요청에만 붙는다. 로컬 프로세스는 127.0.0.1로 직접 와서 이 헤더를 위조할 수 있다 | research:89와 추론 | W5 |
| S6 | Serve가 쓰는 인증서는 자동으로 갱신된다 | research:95 | 운영 |

---- §8 초안 끝 ----

---

## 2. M6 범위와 M7 경계

| 항목 | M6 | M7 |
|---|---|---|
| 토스 호출 | 읽기만. accounts, holdings, orders, orders/{id}, buying-power, sellable-quantity, commissions, prices, exchange-rate, market-calendar/US, candles(1일) | 주문 생성을 더한다. 정정과 취소는 v1에서 보내지 않는다(ROADMAP:158) |
| 빌드 | 어느 빌드에도 주문 생성 코드가 없다 | `live-orders` 기능, 소유자 태그 빌드, CI 금지 강제(ROADMAP:189) |
| 계획 | 생성, 표시, 건너뛰기, 수동 실행 묶기(P13) | 승인, 보내기 직전 점검(A5), 실행(O7) |
| 상태 기계 | 관측 전이(`ACCEPTED` 이후), 수동·외부 주문 | `INTENDED`, `UNKNOWN`, `ABSENT`, 응답 분류, U1~U5 |
| 인증 | 패스키 로그인 세션, 목표 변경의 UV, 등록과 폐기 | 승인마다 UV 서명, 도전값, 재사용 거부 |
| 정지 | 폰 정지, Mac 재개, 읽기 계열 정지 코드 | 주문 계열 정지 코드 |
| 장부 | 전체 형식과 모든 이벤트 종류를 예약 | 주문 이벤트를 실제로 기록 |
| 알림 | `plan_ready`, `attention` | 같다 |
| 허용 목록과 상한 | 계산하고 표시만 | 강제. 수동 매수가 성공한 종목만 허용(ROADMAP:101) |
| 가짜 서버 | 읽기 시나리오 F1~F13, F26, F27 | 주문 시나리오 F14~F25 |
| 소유자 실행 | 서비스 사용자, 키 가져오기, 설치, 패스키 등록, 섀도, 수동 주문 2건 | 무장, 태그 빌드, 사전 절차, 소액 파일럿 |

**M6 완료 조건.** 로드맵의 M6 조건(ROADMAP:130)을 확인할 수 있는 형태로 풀었다.
1. `npm run check`가 통과하고, 건너뛴 테스트 수를 보고한다. CI가 통과한다. 검토자가 `pbl-toss`에 주문 생성 함수가 없음을 확인한다.
2. 가짜 서버 시나리오 F1~F13과 F26, F27이 게이트웨이 통합 시험으로 통과한다.
3. 장부 시험을 모두 통과한다. 변조, 삭제, 자르기, 옛 사본 복원은 탐지되고, 쓰는 중 kill은 손상을 남기지 않는다.
4. 계획 계산: P10 proptest, 손계산 골든, Python 독립 검증기와 차이가 0이다. data-auditor 차단 지적이 0이다.
5. API와 알림 화이트리스트 시험이 통과하고, 비밀 표식이 0회 나온다.
6. 섀도: 소유자가 실행한 `pbl shadow report --redacted`가 D5를 충족한다(시작 시점은 [결정 기록](../decisions.md)의 D5 보충). 오류 0, 완료한 점검 수가 예정 수와 같다, `shadow verify` 재현 차이 0.
7. 폰: 소유자가 홈 화면 앱에서 패스키로 로그인해 네 탭을 확인한다. tailnet 밖에서는 접속이 실패하고, `serve status`에 Funnel이 없다. 그 전에 에이전트가 가짜 게이트웨이로 브라우저에서 먼저 확인한다.
8. 수동 실행: D6 기준 두 건이 `MANUAL_MATCHED`이고 대사가 OK다.
9. 검토: reviewer Opus high, data-auditor Fable high, `/security-review`에서 차단 지적이 0이다.

---

## 3. M6 구현 브리프 (파일 소유별)

**한 쪽 요약**
- **범위:** 2절의 M6 열.
- **선행:** M5 완료와 명세 원문 대조, §4 개정(M3 설계 세션, Opus xhigh), 결정 D1~D11. S11만 M4 셸 병합이 더 필요하다.
- **나누기:** 하네스가 정할 수 있는 일이다. M6a(크레이트와 섀도 시작)와 M6b(화면, 알림, 수동 실행, 폰 확인)로 나누면, 섀도 2주가 도는 동안 화면을 만들 수 있다.
- **승인 필요:** `deny.toml` 라이선스 확대(D10), `AGENTS.md` 소유자 전용 명령 추가(D11).

**크레이트 의존:** 화살표는 왼쪽이 오른쪽을 쓴다는 뜻이다.
- `pbl-gateway` → `pbl-account`, `pbl-ledger`, `pbl-toss`, `pbl-notify`
- `pbl-account` → `pbl-core`
- `pbl` → `pbl-account`(관리 프로토콜 타입만 쓴다)
- `pbl-gateway`의 시험은 `pbl-toss-fake`를 개발 의존성으로 쓴다.
- `pbl-toss`와 `pbl-toss-fake`는 서로 코드를 공유하지 않는다. 독립성을 지키기 위해서다.

| 단계 | 내용 | 쓰는 파일(작성자 하나) | 모델/effort | 선행 | 병렬 | 검토 |
|---|---|---|---|---|---|---|
| S0a | §8 기록, §1 크레이트 목록, 로드맵 Rust 배치 줄과 :58 문구, settings deny, 승인 뒤 `AGENTS.md` | `docs/CONTRACT.md`, `docs/ROADMAP.md`, `.claude/settings.json`, `AGENTS.md`, `docs/progress.md`, `docs/history.md` | 지휘 세션 | D1~D11 | S0b, S0c | reviewer Opus high |
| S0b | 워크스페이스 의존성, 크레이트 뼈대 7개와 각자의 의존성 선언, `Cargo.lock`, 승인 뒤 `deny.toml`, `.gitignore`에 장부 패턴, gitleaks 규칙 추가(면제 아님), API 예시 JSON | 최상위 `Cargo.toml`, `Cargo.lock`, `deny.toml`, `.gitignore`, `.gitleaks.toml`, `.github/workflows/ci.yml`, `crates/{pbl-account,pbl-ledger,pbl-toss,pbl-toss-fake,pbl-notify,pbl-gateway,pbl}/Cargo.toml`과 빈 진입점, `crates/pbl-gateway/api/examples/*.json` | Sonnet high | S0a의 §8 | S0c | reviewer Opus high |
| S0c | 토스 응답 형태 표(경로, 헤더, 키 경로, 형식, 열거값, 오류 코드)와 소유자 대조 체크리스트 | `docs/m6/toss-shape.json`, `docs/m6/toss-shape.md` | Sonnet medium | 없음 | S0a, S0b | 소유자가 원문과 대조 |
| S1 | 공유 규칙: §4 판정, 목표 금액 차이, 부족분 우선 납입 | `crates/pbl-core/**` | Sonnet high | §4 개정 | S2~S7. M3 세션과는 한 시점에 한 쪽만 쓴다 | data-auditor Fable high |
| S2 | 계좌 순수 논리: JCS와 해시, 관측, P5~P10, 계획 상태, 관측 전이, R3~R7, L8의 새 장부 첫 대사 판정과 ack 전이, 코드, 이벤트 타입, 관리 프로토콜 | `crates/pbl-account/**` | Sonnet high | S0b, S1 인터페이스 | S1, S3~S7 | data-auditor Fable high, reviewer Opus high |
| S3 | 장부 저장: L1~L8 중 저장 규칙(L8은 `GENESIS` 쓰기와 옛 장부 보관까지. 첫 대사 판정은 S2), 검증, 앵커 | `crates/pbl-ledger/**` | Sonnet high | S0b | 전부 | data-auditor Fable high |
| S4 | 토스 읽기 클라이언트: 토큰과 잠금, 그룹별 속도 제한, 읽기 오류 분류, 비밀 가림, 호스트 허용 목록 | `crates/pbl-toss/**` | Sonnet high | S0b, S0c | 전부. S5의 코드는 보지 않는다 | reviewer Opus high |
| S5 | 가짜 서버: 읽기 경로, 상태 모형, 시나리오, 가정 토글, 주입 API, 호출 횟수 계수 | `crates/pbl-toss-fake/**` | Sonnet medium | S0b, S0c | 전부. S4의 코드는 보지 않는다 | reviewer Opus high |
| S6 | 독립 계획 검증기와 벡터(합성, 표준 라이브러리만 사용) | `scripts/verify_plan.py`, `tests/test_verify_plan.py`, `data/verification/plan_cases.json` | Sonnet high, S2와 다른 세션 | §8.5 | 전부 | data-auditor Fable high |
| S7 | 알림: N1~N6, VAPID, RFC 8291 | `crates/pbl-notify/**` | Sonnet medium | S0b | 전부 | reviewer Opus high |
| S8 | **시작할 때 지휘 세션이 소유자 승인을 받은 뒤 최상위 `Cargo.toml`·`Cargo.lock`에 `webauthn-rs`를 더한다(S0b는 뺐다. 승인은 MPL-2.0과 RUSTSEC-2023-0071 상태에 달려 있고, 권고의 `ignore`는 별도 승인 항목이다. [결정](../decisions.md)). S8 세션은 이 두 파일과 `deny.toml`을 직접 고치지 않는다**. 게이트웨이: 점검 일정(섀도 시작 시점은 D5 보충), 관측 조립, 대사와 계획 연결, 정지·재개, 읽기 API, 패스키 세션과 등록, 정적 제공과 CSP, 관리 소켓, 섀도 보고와 재현, 형태 점검, 가짜 서버 통합 시험 | `crates/pbl-gateway/**`(S0b 뒤에는 예시 JSON도 이 단계가 소유) | Sonnet high | S2, S3, S4 병합 | S9, S10 | reviewer Opus high, data-auditor Fable high(대사와 섀도), `/security-review` |
| S9 | CLI: `status --redacted`, `resume`, `ack`(`--list`, `<orderId>`, `--position`), `key import`, `passkey enroll·list·revoke`, `ledger init·verify`, `shadow report·verify`, `toss shape-check`(게이트웨이에 위임) | `crates/pbl/**` | Sonnet medium | S2의 관리 프로토콜 | S8 | reviewer Opus high |
| S10 | 운영: 런북(설치한 날 새 장부의 첫 대사에서 ack가 필요할 수 있음을 적는다), launchd 틀(비밀 없음), 설치 스크립트, 경계 점검(카나리). 서비스 사용자 이름이 정해지면 그 홈 전체의 deny를 지휘 세션에 요청한다(D1, `.claude/settings.json`은 지휘 세션 소유) | `docs/m6/runbook.md`, `ops/**` | Sonnet medium | S8과 S9의 인터페이스 | S8 | reviewer Opus high |
| S11 (M6b) | 화면: 로그인과 등록, 홈, 리밸런스(수동 실행 안내, 묶임 표시, 추가 자금), 기록, 서비스 워커, E2E | `src/features/account/**`, `src/api/gateway.ts`, `public/sw.js`, `e2e/account.spec.ts`, 셸의 탭 활성화 한 곳 | Sonnet medium(인증 흐름은 high) | M4 병합, S0b 예시 | S8 이후 통합 | reviewer Opus high, 소유자 폰 확인 |
| S12 | 통합 검토와 회고 | 읽기 전용 | reviewer Opus high, data-auditor Fable high, planner Opus high | 전부 | | |

긴 출력 요약이나 민감 필드 로그 검색 같은 탐색은 scout(Haiku low)에 맡긴다.

**한 세션만 고치는 공유 파일**

| 파일 | 소유 | 규칙 |
|---|---|---|
| 최상위 `Cargo.toml`, `Cargo.lock` | S0b, 그 뒤는 지휘 세션 | S0b가 예상되는 의존성을 각 크레이트에 미리 선언한다. 나중에 의존성을 더하려면 지휘 세션에 요청한다. 잠금 파일이 충돌하면 손으로 고치지 않는다. main 쪽을 받고 `cargo metadata`로 다시 만든 뒤, 항목만 늘었는지 diff로 확인한다 |
| `package.json` | 지휘 세션 | 바꿀 일이 생기면 그때 한다. `test:py`가 S6 테스트를 이미 포함한다(`package.json:14`) |
| `deny.toml`, `.github/workflows/ci.yml`, `.gitignore`, `.gitleaks.toml` | S0b | 라이선스 허용 목록을 넓히려면 소유자 승인(D10)이 필요하다 |
| `.claude/settings.json`, `AGENTS.md`, `docs/CONTRACT.md`, 기록 문서 | 지휘 세션 | §4는 규칙 소유 세션이 고친다 |
| `crates/pbl-core/**` | 규칙 소유 세션 하나 | M3가 돌고 있으면 S1을 그 세션에 넘긴다. pbl-engine이 pbl-core를 쓰게 되면, 원본 체크아웃에서 `check:data`를 통과한 뒤 병합한다(AGENTS.md:38) |
| `src/` 셸과 `public/` 매니페스트 | M4 | S11은 M4가 병합된 뒤에 탭 활성화 한 곳만 고친다 |

**크레이트 사이의 접점.** S0에서 고정하고, 브리프에 그대로 적는다.
- `pbl-ledger`
  - `open`: 장부가 없으면 실패한다.
  - `init(genesis)`
  - `append(kind, v, payload) -> (seq, hash)`: 돌아오면 내구 기록이 끝난 상태다.
  - `verify`, `events(from)`, `head`
  - 이벤트 스키마는 모른다.
- `pbl-account`
  - `Event`와 (kind, v, JCS 바이트) 사이의 변환
  - `plan(target, snapshot, config) -> PlanOutcome`
  - `reconcile(...)`
  - `Code`, `admin::{Request, Response}`
- `pbl-toss`: `ReadApi` 트레이트. DTO는 `docs/m6/toss-shape.json`을 따르고, pbl-account 타입으로 바꾸는 일은 게이트웨이가 한다.
- `pbl-notify`: `payload(Kind) -> &[u8]`, `may_send(last_sent_unix, now_unix)`, `Subscription::from_json`, `VapidKey`, `Sender::send(&Subscription, Kind, now_unix)`. 호출하는 쪽이 `NOTIFY_SENT{k}`를 먼저 커밋한 뒤 `send`를 부른다(N4). 구현은 S7.
- `pbl-toss-fake`: `start(scenario) -> addr`, 주입 API, 토큰 발급 횟수와 POST 횟수 계수기.

**순서**
1. 0단계: S0a~S0c를 병렬로 한다.
2. 1단계: S1~S7을 병렬로 한다.
3. 2단계: S8을 하고, S9·S10을 병렬로 한다.
4. 3단계: 통합 시험과 검토를 하면 M6a가 끝난다. 소유자가 설치하고 섀도를 시작한다.
5. 4단계: 섀도가 도는 동안 S11, 알림 연결, 수동 실행 2건, 폰 확인, 최종 검토를 한다. M6b가 끝난다.

---

## 4. 미확인 가정 목록과 가짜 서버 시나리오

| ID | 틀리면 바뀌는 곳 | 확인 방법과 시점 |
|---|---|---|
| A1 | **거짓으로 확정(S0c, M5).** R4를 하지 않고, U2는 속성 대조만 쓴다. U2의 속성(종목, 방향, 수량, 지정가, 유형, 시각 창)이 모두 같은 주문이 둘이면 소유자가 정한다. 새 장부는 L8이 막는다 | M6 수동 주문에서 필드가 생겼는지 형태 점검. M7 파일럿 |
| A4, A5 | §8.8에서 확정 거절로 둔 행이 `UNKNOWN`으로 바뀌어 정지가 늘어난다 | 원문 대조. M7 가짜 서버 토글, 파일럿 |
| A6 | P6과 P9. 확인되면 같은 날 매도 후 매수를 허용할지 따로 정한다 | M7 파일럿에서만 확인할 수 있다(research:31) |
| A7, A8 | §8.7 표의 매핑 | 원문 대조, M6 수동 주문 관측 |
| A9 | `listGraceSec` 값. 지연이 길면 U2 간격도 늘린다 | M6 수동 주문으로 실측 |
| A10 | M6 완료 조건 8. 거짓이면 P13을 보유 변화만으로 묶는 방식으로 바꾼다 | M6 첫 수동 주문(가장 먼저 확인) |
| A11, A19 | P3. 조기 마감이 빠져 있으면 NYSE 조기 마감 표를 따로 두거나 `leadMin`을 늘린다 | 원문 대조, 조기 마감일의 캘린더 응답 |
| A12 | P8의 반올림 | 원문 대조 |
| A13 | 필드는 있으나 null일 수 있다(S0c). null이면 `STALE_QUOTE`로 막는다(F6). 정규장에 null이 잦으면 P2의 기준을 읽은 시각으로 바꿀지 다시 본다 | 형태 점검, 섀도 |
| A14 | 토큰 수명이 짧으면 미리 받는 주기를 줄인다 | 형태 점검(값은 보지 않는다) |
| A15 | 관측 모형의 USD 현금 위치 | M5 실측(research:70) |
| A16 | R5의 `pbl ack`가 잦아진다 | 분할일 픽스처. 실제로는 처음 분할이 생길 때 확인 |
| A17 | `CLOCK_SKEW`를 NTP 상태 점검으로 바꾼다 | 형태 점검 |
| A18 | 속도 제한 기본값. 모르는 그룹은 초당 1 | 응답 헤더(research:48) |
| A21 | P4의 판정과 R8의 차이 계산. 맞지 않으면 파이프라인 종가와 대조한다 | M6 섀도에서 dataset 종가와 비교 |
| S1 | 키 보관 방식(D3) | M6 설치 첫날 소유자 실측 |
| S2 | 섀도 기간 정의와 상시 가동 기대 | 소유자 실측(전원 재시작 1회) |
| S3, S4 | W3과 N5. M5에서 당일 동작을 확인했다. 패스키가 안 되면 Safari 승인 화면으로 대체한다 | 하루 뒤는 M6에서 처음 쓸 때 |
| S5 | W5가 보조 수단이라는 판단이 이 가정에 기댄다 | 추론. 개발 계정에서 위조 헤더로 요청했을 때 세션 없이 401이 나는지 시험 |

**가짜 서버 시나리오.** 열쇠가 되는 가정은 토글(A5, A6, A9, A10, A13)로 참과 거짓을 모두 돌린다. A1은 거짓으로 확정됐으므로 가짜 서버의 목록과 상세에 `clientOrderId`를 넣지 않는다.

| # | 시나리오 | 가짜 서버 동작 | 기대 결과 | 단계 |
|---|---|---|---|---|
| F1 | `ip-not-allowed` | 모든 요청에 403 | `IP_NOT_ALLOWED` 정지 1건, 그 뒤 호출 0, `attention` 1회 | M6 |
| F2 | 다른 발급자 | 실행 중 토큰 무효 처리, 401 | `AUTH_INVALID` 정지, 토큰 발급 횟수 변화 없음 | M6 |
| F3 | 동시 시작 | 게이트웨이 2개 | 두 번째는 `TOKEN_LOCK_HELD`, 토큰 발급 1회 | M6 |
| F4 | 429와 `Retry-After` | 읽기에 429 | 그 시간 이상 기다린다. 정지하지 않는다. 창을 넘기면 놓친 점검으로 기록 | M6 |
| F5 | 휴장, 조기 마감, 장외 | 캘린더 변형 | `MARKET_CLOSED`, 조기 마감에 맞는 `cutoffAt` | M6 |
| F6 | 지연 시세, 시세 시각 없음 | `quoteAt`이 오래됨 또는 없음 | `STALE_QUOTE` | M6 |
| F7 | 관측 불일치 | 읽는 사이에 보유 변경 | 다시 읽은 뒤 `SNAPSHOT_INCONSISTENT` | M6 |
| F8 | 수동 주문과 부분 체결 | 장부에 `orderId`가 없고 다리와 맞는 주문 주입, 5주 중 3주 체결 뒤 닫힘 | `MANUAL_MATCHED`, `CLOSED_PARTIAL`, 대사가 보유 변화를 설명 | M6 |
| F9 | 외부 주문 | 다리와 맞지 않는 주문 | `EXTERNAL_ORDER`, 다음 점검에서 계획 `SUPERSEDED` | M6 |
| F10 | 분할, 이체 | 주문 없이 보유 2배 | `POSITION_UNEXPLAINED`, `pbl ack --position` 전까지 계획 없음 | M6 |
| F11 | 목록 지연과 페이지 | N초 뒤에 노출, 여러 페이지 | 지연 동안 거짓 불일치 0 | M6 |
| F12 | 시계 차이 | `Date`가 2분 어긋남 | `CLOCK_SKEW` | M6 |
| F13 | 모르는 코드 | 읽기에 표에 없는 4xx | 미룸과 `UNCLASSIFIED_RESPONSE` 기록(섀도 오류) | M6 |
| F26 | 새 장부와 구별할 수 없는 주문 | 새 장부(첫 설치와 `--recover` 둘 다)로 시작하고, 미체결 주문 또는 생성 거래일 이후 주문을 주입 | 첫 대사에서 `UNKNOWN_ORDER` 정지. 대상 일부만 ack하면 resume 거부. ack 뒤 resume 전까지 `PLAN_PROPOSED` 0건. 재시작해도 정지 유지. 변형: 첫 읽기가 429여도 다음 시도에서 정지하고, `HALT` 뒤 kill해도 정지한다. 같은 주문을 첫 대사 뒤에 주입하면 `EXTERNAL_ORDER`이고 정지하지 않는다 | M6 |
| F27 | 어긋남을 받아들인 뒤 재개 | 장부의 주문이 브로커에서 사라짐, 체결 수량이 줄어듦 | `RECONCILE_MISMATCH`, ack 전 resume 거부, ack 뒤 새 대사 OK와 resume 성공, 같은 어긋남으로 다시 멈추지 않는다 | M6 |
| F14 | 매수 422 `insufficient-buying-power` | 매수 거절 | `BUY_REJECTED`, 매도 POST 0, 재시도 0 | M7 |
| F15 | 매수 422 `prerequisite-required` | 같다 | 같다. 그 종목은 허용 목록에서 빠진다 | M7 |
| F16 | `idempotency-key-conflict` | | `UNKNOWN`과 정지, 그 뒤 POST 0 | M7 |
| F17 | `request-in-progress` | 처리 중 응답 | `UNKNOWN`, 목록으로 해소 | M7 |
| F18 | 생성 후 응답 유실 | 주문을 만든 뒤 연결을 끊음 | `UNKNOWN`에서 목록으로 해소, POST 1 | M7 |
| F19 | 생성 전 응답 유실 | 처리 전에 끊음 | `UNKNOWN` 유지, U4를 충족한 뒤 `ABSENT`, POST 1 | M7 |
| F20 | 늦게 온 성공 | 시간 초과 뒤 응답 | `UNKNOWN`에서 해소 | M7 |
| F21 | 부분 체결 | LOC 5주 중 3주 | `CLOSED_PARTIAL`, 남은 2주 재전송 0 | M7 |
| F22 | kill 4지점 | 커밋 전, 커밋 후 전송 전, 전송 후 응답 전, 응답 후 커밋 전 | 다리마다 브로커 주문 1건 이하, 상태는 표대로 | M7 |
| F23 | 주문 POST에 5xx | | `UNKNOWN` | M7 |
| F24 | 두 번째 다리에서 `order-hours-closed` | | `PLAN_PARTIAL` | M7 |
| F25 | 구별 안 되는 두 주문 | U2의 속성이 모두 같은 수동 주문과 우리 주문. 지정가만 다른 변형도 돌린다 | 같으면 `UNKNOWN` 유지, 소유자가 정함. 지정가가 다르면 후보가 하나이므로 U3대로 해소하고, 수동 주문은 `EXTERNAL_ORDER`로 남는다 | M7 |

---

## 5. 위험과 반론

**가장 큰 위험 세 가지**
1. **`UNKNOWN`과 대사가 확인되지 않은 브로커 동작에 기대고 있다.** A5, A9이다. A1은 거짓으로, A10은 문서상 참으로 확인됐고 A10의 실측이 남았다. "없다"를 잘못 판단하면 중복 주문이 나고, 반대로 보수적으로 판단하면 정지가 잦아진다.
   - 대응: 재전송을 절대 하지 않는다. `ABSENT`는 세션 종료, 보유 증거, 소유자 확인을 모두 요구한다.
   - M6의 수동 주문 2건으로 A9과 A10을 먼저 실측한다.
2. **키, 장부와 에이전트가 같은 Mac에 있다.**
   - 127.0.0.1은 누구나 닿는다. 정적 앱 코드는 폰 세션에서 돌기 때문에 신뢰 기반의 일부다. Keychain의 백그라운드 접근(S1), FileVault와 정전(S2), 장부의 단일 사본(L9)도 걸린다.
   - 대응: OS 사용자 분리, 관리 소켓, 패스키 세션, 소유자의 태그 배포, CSP, 앵커, 카나리 점검을 둔다.
3. **계획 계산의 정확성과 섀도 기간의 공백.**
   - 종목별 상하한과 정수·현금 제약은 새 규칙이다. §4에도 엔진에도 아직 없다.
   - 2주 동안 밴드를 한 번도 넘지 않으면 섀도는 계획 경로를 증명하지 못한다.
   - 대응: §4를 먼저 개정한다. S6 독립 검증기, 골든, proptest, data-auditor로 검증한다. 매일 강제 시험 계획을 만들고(§8.11 `CHECK`) `shadow verify`로 재현한다.

**로드맵에 대한 이견.** 소유자 결정은 바꾸지 않고 이견만 적는다.
1. **재전송 문구가 서로 다르다.** ROADMAP:58의 "10분 뒤 자동 재전송 금지"는 10분 안에는 다시 보내도 되는 것처럼 읽힌다. ROADMAP:145는 "자동 재전송 없음"이다. 같은 키로 다시 보냈을 때 원래 결과를 돌려주는지는 확인되지 않았다(research:24). :58을 "어떤 경우에도 자동 재전송 없음"으로 고치기를 권한다.
2. **"섀도 2주 오류 0"은 지금 문장으로는 검증할 수 없다.** D5처럼 정의하고, 강제 시험 계획을 넣기를 권한다.
3. **M6에도 패스키가 필요하다.** 로드맵은 패스키를 M7 승인용으로만 본다. 하지만 읽기 API를 세션 없이 열면 같은 Mac의 에이전트가 계좌 데이터를 읽을 수 있다. 그래서 D2가 사실상 M6의 필수 요건이다.
4. **"실행 중 재발급 금지"(ROADMAP:55)는 토큰 만료와 부딪친다.** "게이트웨이만 발급하고, 만료 전에 미리 갱신만 하며, 401에는 다시 받지 않는다"로 고쳐 쓰기를 권한다.
5. **M6은 한 마일스톤으로 크다.** M6a와 M6b로 나누면 섀도 기간을 화면 작업과 겹칠 수 있다.
6. **기록 탭의 세금 추정은 M6 완료 조건에서 빼기를 권한다.** 소유자의 세무 확인(ROADMAP:197)과 §4 세금 옵션 뒤에 하는 선택 항목으로 둔다.

---

## 6. 소유자 게이트

**소유자 결정.** 괄호 안이 권장 기본값이다.

| # | 결정 | 권장 |
|---|---|---|
| D1 | 에이전트가 실제 장부나 계좌 내용을 읽는 것을 외부 전송으로 볼지(ROADMAP:207) | 본다. 에이전트는 합성 데이터와 `--redacted` 출력만 받는다. deny에 서비스 사용자 홈을 넣고, 실제 경계는 OS 권한으로 둔다 |
| D2 | M6 읽기에도 패스키 로그인을 요구할지 | 요구한다. 실험실은 로그인 없이 연다 |
| D3 | 서비스 실행 방식(Keychain 접근, S1) | 그 사용자의 로그인 세션을 유지하고 LaunchAgent로 띄운다. M6 설치 첫날 실측한 뒤 확정한다 |
| D4 | FileVault 때문에 정전 뒤 잠금 해제 전까지 게이트웨이가 멈추는 것을 받아들일지 | 받아들인다. 멈추면 아무것도 보내지 않는 쪽이라 안전하다. 기록된 정전은 오류로 세지 않고 섀도 기간을 늘린다 |
| D5 | 섀도 완료 정의 | 14일 연속, 그 안에 점검을 마친 NYSE 거래일이 10일 이상. 오류는 다섯 가지다: `OWNER_HALT`가 아닌 정지, 놓친 점검, 재현 차이, 체인 실패, 분류 안 된 응답 |
| D6 | "수동 실행 2건"의 뜻 | 두 다리가 각각 `MANUAL_MATCHED`이고 대사 OK, 그중 하나 이상은 매수. 가능하면 목표 종목마다 수동 매수를 한 번씩 해서 M7 허용 목록 조건을 미리 채운다 |
| D7 | 목표 변경 대기 72시간 | 켠다. 첫 목표는 대기 없이 유효하다 |
| D8 | 알림 문구 두 가지 | `plan_ready`와 `attention` 둘 다 둔다. 로드맵은 첫 문구만 정했다 |
| D9 | 배포 방식 | 소유자가 태그에서 서비스 사용자로 설치하는 한 줄 명령 |
| D10 | WebAuthn, TLS, Web Push 라이브러리의 라이선스가 허용 목록(deny.toml:8) 밖일 때 | 첫 의존성 때 cargo-deny 결과를 보고 항목별로 승인한다. 후보 `webauthn-rs`는 MPL-2.0으로 알고 있으나 확인이 필요하다. 암호 검증을 직접 구현하지는 않는다 |
| D11 | 소유자 전용 명령(AGENTS.md:26)에 `pbl resume`, `ack`, `resolve`, `key import`, `passkey enroll·revoke`, `ledger init`, (M7) `arm`을 추가하고 deny에도 넣을지 | 추가한다 |
| D12 (M7 전) | 상한, `driftBp`, `slipBp`, 승인 만료 | 주문당 총액의 25%, 계획 회전율 30%, 파일럿 절대 상한, `driftBp` 50, `slipBp` 100, 15분 |

**하네스가 정할 수 있는 것:** 크레이트 분할, 이벤트와 코드 이름, P2와 R7의 기본 시간값, 세션 7일, 시나리오 구성, M6a/M6b 나누기.

**승인 필요(AGENTS.md:14-22):** D10의 허용 목록 확대(AGENTS.md:16의 취지로 판단), D11의 `AGENTS.md` 변경. 실제 응답과 장부는 커밋하지 않으므로 그 승인은 쓰이지 않는다.

**소유자만 할 수 있는 일과 에이전트가 미리 준비할 것**

| 단계 | 소유자만 | 에이전트가 미리 준비 |
|---|---|---|
| 명세 원문 대조 | `openapi.json` 원문과 §8.16 대조 | S0c 체크리스트 |
| 서비스 사용자 | macOS 사용자 생성과 비밀번호, D3과 D4 실측 | 런북, 권한 점검 스크립트 |
| 키 | 서비스 사용자 터미널에서 `pbl key import`에 표준 입력으로 붙여 넣기 | 명령, Keychain 항목 이름, 비밀 표식 시험, 카나리 항목 |
| 설치와 자동 시작 | `pbl-install <tag>`, launchd 등록, "정전 후 자동 시작" 켜기(ROADMAP:196) | 설치 스크립트, plist 틀, 재시동 확인 절차 |
| 장부 | `pbl ledger init`, 첫 대사가 멈추면 `pbl ack`와 `pbl resume` | 명령, 시작 거부 시험, 런북 |
| Serve | 게이트웨이 포트를 `tailscale serve --bg`에 지정, `serve status` 확인 | Host 설정과 점검 항목 |
| 패스키 | Mac에서 `pbl passkey enroll`, 폰에서 등록, 폐기 시험 | 등록 흐름, 가상 인증기 E2E |
| 형태 점검 | `pbl toss shape-check` 실행, 불일치 목록만 전달 | 도구(키 경로와 형식만 출력, 값 없음) |
| 섀도 | Mac을 켜 두고, 끝에 `shadow report --redacted` 전달 | 보고와 재현 도구, D5 정의 |
| 정지 재개 | `pbl resume`, `pbl ack` | 코드별 런북 |
| 수동 주문 | 토스 앱에서 직접 2건 | 계획 화면, 묶임 표시 |
| 폰 확인 | 홈 화면 앱 전체 확인, tailnet 밖 실패 확인 | 점검표, 에이전트의 사전 브라우저 확인 |
| M7 | 무장 파일, `live-orders` 태그 빌드, QLD 사전 절차, 소액 파일럿 | 무장 점검 코드, 주문 시나리오, 파일럿 대사 보고 |

에이전트가 하지 않는 일(AGENTS.md:28): 서비스 사용자로 실행하기, 그 파일 읽기, 키 보기, 패스키 등록, 토스·Tailscale 로그인, 주문.

---

## 7. 지휘 세션이 기록할 곳

- **§8 본문:** `~/Projects/portfolio-backtest-web/docs/CONTRACT.md` 끝(§7 뒤). §1의 크레이트 줄(`docs/CONTRACT.md:22`)도 고친다.
- **로드맵:** `~/Projects/portfolio-backtest-web/docs/ROADMAP.md`의 Rust 배치 줄(:85), 재전송 문구(:58), 섀도 정의(:130), M6a/M6b 나누기.
- **상태와 이력:** `~/Projects/portfolio-backtest-web/docs/progress.md`, `~/Projects/portfolio-backtest-web/docs/history.md`.
- **승인 뒤:** `~/Projects/portfolio-backtest-web/AGENTS.md`, `~/Projects/portfolio-backtest-web/.claude/settings.json`.
- **새 문서:** `~/Projects/portfolio-backtest-web/docs/m6/`(S0c, S10).

참고한 파일:
- `~/Projects/portfolio-backtest-web/docs/m5/research.md`
- `~/Projects/portfolio-backtest-web/docs/design/screen-structure.md`
- `~/Projects/portfolio-backtest-web/docs/design/src/option-a.html`(:838-927)
- `~/Projects/portfolio-backtest-web/Cargo.toml`
- `~/Projects/portfolio-backtest-web/deny.toml`
- `~/Projects/portfolio-backtest-web/.github/workflows/ci.yml`
- `~/Projects/portfolio-backtest-web/crates/pbl-core/src/lib.rs`

**한계:** 토스, macOS, Tailscale에 관한 사실은 저장소 기록과 일반 지식에서 왔다. 웹으로 확인하지 않았고, 확인하지 못한 것은 모두 가정(A·S)으로 표시했다. 라이브러리 라이선스와 SQLite·macOS 동작은 구현 단계에서 확인해야 한다.

**마찰:** 없음.

**결정:** D1~D12는 2026-11-05에 권장값으로 확정됐다. [결정 기록](../decisions.md).
