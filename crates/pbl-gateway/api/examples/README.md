# API 예시 (합성 값)

`docs/CONTRACT.md` §8.12의 응답 키 집합을 고정하는 예시다. 시험(W7)은 경로마다 JSON의 키 집합이 이 파일의 키 집합과 같은지만 본다.

- 값은 전부 합성이다. 2000년 날짜, 종목 `AAA`, 0과 10 단위의 숫자, 영(0)으로 채운 해시를 쓴다. 실제 응답, 계좌, 금액이 아니다. 실제 값으로 바꾸지 않는다.
- 형식은 §8.3을 따른다: 금액과 가격은 10진수 문자열, 시각은 밀리초가 붙은 UTC RFC 3339, 백분율은 숫자다. 시험은 키만 비교하지만 S11은 이 형식으로 코드를 쓴다.
- 열거값(`band`, `match`, `state` 등)의 도메인은 S8이 정한다. 값을 바꿔도 되지만 키는 §8.12와 같아야 한다.
- `null`이 올 수 있는 필드(`haltedAt`, `haltedBy`, `next`)는 예시에서 `null`이고, `targetPending`은 채워져 있다. 키 집합 비교는 `null` 값도 키로 센다.
- `plans-current.none.json`은 계획이 없을 때의 응답이다. `tax-estimate.json`은 선택 경로다.
- 이 폴더는 S0b가 만들었고 S8이 이어받았다. 시험(`crates/pbl-gateway/tests/http.rs`의 `responses_have_the_contract_keys`)은 실제 응답의 키 집합을 이 파일과 비교한다. 응답의 모든 키가 예시에 있어야 하고, 예시의 키는 응답에 있어야 한다. 단 응답이 비워 둔 배열 아래의 키와 계약이 `?`로 표시한 키(`log.json`의 `symbol`, `side`, `qty`, `priceUsd`, `diffPct`, `closeDiffPct`, `fills-summary.json`의 `meanCloseDiffPct`), 비어 있을 때 `null`인 `targetPending`의 `effectiveAt`은 빠질 수 있다.
- S8이 정한 열거값: `band`는 `inside`·`above`·`below`·`untracked`(목표 밖 보유), `match`는 `none`·`matched`·`different`, `state`는 `PROPOSED`·`EXECUTING`·`SKIPPED`·`DONE`(M6에서 화면에 나오는 것. `EXECUTING`은 모든 다리가 묶인 계획으로, 날짜와 변형에 관계없이 먼저 나온다), `variant`는 `full`·`sellsOnly`·`buysOnly`, `reason`은 `band`·`calendar`·`contribution`, `haltedBy`는 `owner-phone`·`owner-mac`·`system`이다.
- `GET /api/v1/target`은 `current`(지금 유효한 목표와 유효해진 시각)와 `pending`(대기 중인 변경과 제안·유효 시각)을 돌려주고, 없는 쪽은 `null`이다(`target.json`). `rule`은 §8.3의 정수 모양이고 `lowerBp`·`upperBp`는 없으면 빠진다. `/log`의 체결 행은 `symbol`과 `side`가 있고 `diffPct`는 불리한 쪽이 양수다(매수 (평균−기준)/기준, 매도 (기준−평균)/기준).
- `GET /api/v1/push/key`는 VAPID 공개키(압축하지 않은 P-256 점, base64url, 패딩 없음) 하나만 돌려준다(`push-key.json`의 값은 합성이다). 키가 없으면 404 `{"error":"no-push-key"}`다.
- `life-plan.json`(저장된 인생 계획), `life-plan.none.json`(없을 때), `life-plan-saved.json`(`PUT`의 응답)은 인생 계획 경로다(§8.12 W8). `plan`은 게이트웨이가 해석하지 않으므로 빈 객체로 둔다. `DELETE`는 204다.
- `GET /api/v1/tax/estimate`는 계약의 선택 경로이고 M6에는 없다. 404 `{"error":"not_implemented"}`를 돌려준다. `tax-estimate.json`은 그 경로를 만들 때의 형태를 고정해 둔다.
- 오류 응답은 `{"error": "<§8.14 코드나 고정 단어>"}` 하나뿐이다: `SESSION_REQUIRED`(401), `UV_REQUIRED`·`ORIGIN_MISMATCH`·`CREDENTIAL_REVOKED`·`ENROLL_CODE_INVALID`(403), `RATE_LIMITED`(429), `INTERNAL`·`LEDGER_WRITE_FAILED`(500), `push-write-failed`(500). 그 밖의 고정 단어는 코드(`crates/pbl-gateway/src/http.rs`)와 같다. 요청 형식 오류는 밑줄형 `invalid_*`(400), 경로·메서드는 `not_found`·`not_implemented`(404)와 `method_not_allowed`(405)이고, 상태 거절은 하이픈형 `unknown-plan`·`no-push-key`(404), `plan-not-open`·`target-unchanged`·`nothing-pending`·`pending-changed`(409)다. 인생 계획 경로는 `invalid_version`·`invalid_plan`(400), `version-conflict`(409), `plan-too-large`(413), `life-plan-unreadable`·`life-plan-write-failed`(500)를 더한다.
- 로그인은 `POST /auth/options`(본문 없음) → `POST /auth/verify`(`{"credential": <WebAuthn 응답>}`), 성공하면 204와 `Set-Cookie: __Host-pbl=…`다. 목표 변경 직전 서명은 같은 `/auth/options` 뒤 `/auth/verify`에 `"purpose":"target"`을 더해 세션에 2분짜리 1회권을 붙인다(T3). 등록은 `POST /enroll/options` `{"code"}` → `POST /enroll/verify` `{"code","credential"}`이고 204다. 204는 등록이 대기에 들어갔다는 뜻이다. 소유자가 Mac의 `passkey enroll`에서 지문(자격 id의 SHA-256 앞 8바이트, 폰 화면에도 같은 값)을 보고 승인해야 로그인할 수 있다(SEC2). 코드는 이때 쓰여 없어진다. `POST /target`의 본문은 `target-post.json`이 아니라 §8.3의 Target이다(`target-post.json`은 응답이다).
