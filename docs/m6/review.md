# M6 S12 통합 검토와 회고 (2026-11-06)

대상은 main `e05d348`다. 검토는 읽기 전용이었고 코드와 계약은 고치지 않았다. 고칠 일은 지휘 세션이 나눠 맡긴다.

검토자는 넷이다. 서로의 결론을 받지 않았다.
- reviewer (Opus high): 요구사항과 코드 전체
- data-auditor (Fable high): 계산과 장부
- 보안 검토 (`/security-review` 방법, Opus high): M6 전체
- planner (Opus high): 회고

지휘(S12) 세션은 지적마다 근거 줄을 한 번 더 열어 봤다. 차단 B1, B2, SEC1과 수정 권장 DA1, DA3이 대상이다.

## 게이트

- **원본 체크아웃 `npm run check`:** `e05d348`에서 통과했다.

  | 묶음 | 결과 | 건너뜀 |
  |---|---|---|
  | vitest | 714 통과 | 1 (wasm↔native 비교. `check:data`가 돌린다) |
  | cargo | 558 통과 | ignored 0 |
  | pytest | 767 통과 | 0 |
  | 도구 시험 | 20 통과 | 1 |

  도구 시험에서 건너뛴 1건은 `canary: loopback listener passes, wildcard listener fails`다. "netstat shows no TCP sockets in this environment"라는 이유로 macOS 원본 체크아웃에서 건너뛰었다. 이 시험은 Linux CI에서도 건너뛴다(`docs/history.md` 2026-11-06 ops 항목). 그래서 카나리 리스너 판정은 지금 어디서도 실행되지 않는다(아래 G1).
- **CI:** main `e05d348`의 실행 42153671969가 success다(`verify` 작업 success).
- `check:data`는 데이터·엔진 변경이 없어 돌리지 않았다.

## 완료 조건 판정

| # | 조건 | 판정 | 근거 |
|---|---|---|---|
| 1 | 게이트 통과, CI 통과, `pbl-toss`에 주문 생성 함수 없음 | **충족** | 위 게이트와 CI. reviewer와 보안 검토 모두 `pbl-toss`의 POST가 `request_token`(`crates/pbl-toss/src/client.rs:343-348`) 하나뿐임을 확인했다. 게이트웨이 HTTP(`crates/pbl-gateway/src/http.rs:540-563`), 관리 소켓, CLI에도 주문 쓰기 경로가 없다 |
| 2 | 가짜 서버 F1~F13, F26, F27이 게이트웨이 통합 시험으로 통과 | **미충족** | B1. F8, F9, F11, F26, F27은 기대 결과를 일부만 단언하고, F3과 F4는 약하다 |
| 3 | 장부: 변조·삭제·자르기·옛 사본 복원 탐지, 쓰는 중 kill 무손상 | **미충족** | B2. 탐지 시험(47건)은 있다. kill은 트랜잭션을 drop하는 흉내만 있다. data-auditor는 이것을 충족으로 봤다. 지휘 세션은 조건 문구(kill)를 뒷받침하는 시험이 없다는 reviewer 판단을 따른다 |
| 4 | P10 proptest, 손계산 골든, Python 독립 검증기와 차이 0, data-auditor 차단 0 | **충족** | data-auditor 차단 0. 벡터 56건 차이 0이고 `npm run check`가 조용한 건너뛰기 없이 강제한다(`crates/pbl-account/tests/vectors.rs:26`, `:325`). 벡터가 비켜 간 경계는 DA4, DA5에 있다 |
| 5 | API·알림 화이트리스트 시험, 비밀 표식 0회 | **충족** | 키 집합 비교(`http.rs:399-453`, `:959`)와 N6 바이트 비교(`crates/pbl-notify`)가 있다. 빈틈은 R-O6 |
| 6 | 섀도 `shadow report --redacted`가 D5 충족 | **소유자 대기** | 설치 전이다. 섀도를 시작하기 전에 DA1을 고쳐야 한다. 고치지 않으면 첫날이 영구 오류로 남을 수 있다 |
| 7 | 폰 확인 | **소유자 대기** | 설치 전이다. SEC1을 먼저 고친다 |
| 8 | 수동 실행 두 건 `MANUAL_MATCHED`, 대사 OK | **소유자 대기** | DA2(종가 대비 차이 없음)를 정해야 기록 탭이 완전해진다 |
| 9 | reviewer, data-auditor, `/security-review` 차단 0 | **미충족** | reviewer 차단 2, 보안 차단 1, data-auditor 차단 0 |

## 지적

각 줄의 `→`는 고칠 단위다. 파일 경로는 저장소 기준이다.

### reviewer (요구사항·코드)

**차단**
- **R-B1. 완료 조건 2의 시나리오 단언이 빠졌다.** → `crates/pbl-gateway/tests`, `docs/history.md` 정정
  - F27(`crates/pbl-gateway/tests/scenarios.rs:381-411`): `RECONCILE_MISMATCH` 정지와 ack 목록까지만 본다. 다음 세 가지를 단언하지 않는다.
    - ack 전 resume 거부
    - ack 뒤 대사 OK와 resume 성공
    - 같은 어긋남으로 다시 멈추지 않음

    `f27_fill_shrinks`(`crates/pbl-toss-fake/src/scenarios.rs:236`)는 어디서도 쓰지 않는다.
  - F8(`scenarios.rs:206-241`): 다리 수량 전부를 체결해 `CLOSED_PARTIAL`이 생기지 않는다. `DONE` 단언은 `plan.legs.len()==1` 조건 안에 있어 아무것도 확인하지 않고 통과할 수 있다.
  - F11(`scenarios.rs:298-313`): 페이지 넘김만 본다. 목록 지연(`a9_list_delay_ms`)과 A10 토글(`a10_manual_orders_listed`)의 참·거짓 실행이 없다.
  - F26(`tests/engine.rs:94-116`, `scenarios.rs:352-378`): 다음 변형이 없다.
    - `--recover` 장부(`tests/common/mod.rs:74`는 `recovered:false`만 만든다)
    - 일부만 ack한 뒤의 resume 거부
    - ack 뒤 resume 전 `PLAN_PROPOSED` 0건
    - `HALT` 뒤 kill
    - 재시작 뒤 `UNKNOWN_ORDER` 유지
  - `docs/history.md:126`의 "F1~F13·F26·F27을 모두 통합 시험으로 돌렸다"는 과장이다.
  - 실패 시나리오: 섀도 중 CLOSED 반영이 늦으면 R3가 거짓 정지를 낼 수 있다. 또 ack→resume 뒤 같은 정지가 되풀이될 수 있다. 두 경로 모두 한 번도 실행되지 않았다.
- **R-B2. "쓰는 중 kill" 시험이 없다.** → `crates/pbl-ledger`
  - 저장소에 프로세스를 죽이는 시험이 없다.
  - `crates/pbl-ledger/src/tests.rs:672-692`(`an_uncommitted_transaction_is_not_an_event`)는 주석은 kill을 말하지만, 실제로는 트랜잭션을 drop해 정상 롤백시킨다. `:643`은 앵커 지연만 흉내 낸다.
  - 고치는 방법: 자식 프로세스가 append를 반복하는 동안 SIGKILL을 보내고, 다시 열어 verify한다.

**수정 권장**
- **R-S1. F9와 P11: 이전 계획이 `SUPERSEDED`되지 않고 `PROPOSED`로 남는다.** → 계약(초안 F9 행), `docs/decisions.md`, 시험
  - 충돌하는 미체결 주문이 있으면 계획을 `PROPOSED`로 둔다. 이것은 S8이 스스로 정한 9번이다.
  - 시험 `scenarios.rs:256-262`는 `SUPERSEDED` 대신 `OPEN_ORDERS_PRESENT`를 단언한다.
  - `tests/rules.rs:212`의 supersede 단언은 `if !r.proposed.is_empty()` 안에 있어 아무것도 확인하지 않고 통과할 수 있다.
- **R-S2. `IP_NOT_ALLOWED` 재개에 서비스 재시작이 필요하고, 런북이 재시도를 틀리게 안내한다.** → `docs/m6/runbook.md` 7절, 계약 §8.14 행 또는 decisions
  - 재시작이 필요한 이유는 래치다(`crates/pbl-toss/src/client.rs:325-327`, `:478`).
  - IP 반영 전에 resume하면 다시 래치된다. 그 뒤 resume은 모두 `read-failed`로 끝난다.
  - `runbook.md:202`는 이 상태에서 "재시작부터 다시"를 말하지 않는다.
- **R-S3. CLI에 `halt`와 `sessions revoke`가 없다.** → `crates/pbl`, 런북
  - 게이트웨이는 두 요청을 처리한다(`crates/pbl-gateway/src/admin.rs:79`, `:141`). 그러나 CLI 파서(`crates/pbl/src/args.rs:166-218`)에 없다.
  - 그래서 H2의 Mac 정지와 W3의 전부 폐기를 소유자가 실행할 길이 없다.
- **R-S4. R8 `diffVsCloseBp`가 늘 `None`이다(`crates/pbl-gateway/src/engine.rs:744`).** → 게이트웨이, 또는 계약과 decisions에 미룸을 기록. data-auditor DA2와 같은 지적이다.
- **R-S5. F3과 F4 시험이 약하다.** → 게이트웨이 시험
  - F3(`tests/start.rs:94-100`): "토큰 발급 1회"를 단언하지 않고, `f03_concurrent_start`를 쓰지 않는다.
  - F4(`scenarios.rs:88-101`): `Retry-After`만큼 기다리는지, 창을 넘기면 놓친 점검이 되는지 단언하지 않는다.

**선택**
- **R-O1.** `crates/pbl-gateway/api/examples/README.md`의 오류 단어가 밑줄형이다. 코드(`http.rs:240-241`, `:266`, `:281`)와 화면은 하이픈형이다. → 문서
- **R-O2.** `liveOrders`를 미체결 주문 수로 구현했다(`api.rs:69`, `HomeScreen.tsx:169`). §8.12는 뜻을 정하지 않았고, M7의 `live-orders`와 헷갈린다. → decisions
- **R-O3.** P13 `DONE`은 묶인 주문이 모두 `FILLED`여야 한다(`engine.rs:749-777`). `CLOSED_PARTIAL`이면 계획은 `EXPIRED`로 끝난다. 계약에도 decisions에도 없다. → decisions
- **R-O4.** 런북에 첫날 형태 점검(`toss shape-check`) 단계가 없다. 항목 이름이 `gateway.log`의 `SHAPE` 줄에만 나온다는 것(`admin.rs:190-192`)도 적혀 있지 않다. → 런북
- **R-O5.** CONTRACT §8.2 관리 행(`docs/CONTRACT.md:498`)은 장부 초기화를 소켓 전용이라고 적는다. L7의 예외(`:750`)와 어긋난다. → 계약
- **R-O6.** 비밀 표식 시험(`http.rs:832-844`)이 다음 응답을 덮지 않는다. → 게이트웨이 시험
  - `/api/v1/target`
  - `/api/v1/push/key`
  - POST 응답과 오류 본문
- **R-O7.** 런북 3절의 "깨끗한 작업 트리"를 새 clone으로 하면 `dist/data`가 비고, 폰의 실험실 탭이 빈다. 원본 체크아웃에서 빌드하라고 적는다. → 런북
- **R-O8.** 저장소 밖 S8 세션 메모(`m6-s8-interfaces.md`)는 거절 사유를 밑줄형으로 적고 `SuccessfulExit=false`를 권한다. 저장소 자체는 하이픈형과 `Crashed`로 일관된다. → 메모만 낡았다(조치 없음)

**확인한 일치:** 아래는 지적이 없었다.
- 소켓 경로: CLI `crates/pbl/src/run.rs:38-49`와 게이트웨이 `admin.rs:21`이 같다.
- 소켓 0600, peer uid 확인, 같은 `pbl_account::admin` 타입
- 하이픈형 고정 거절 사유. 시험이 강제한다.
- 런북의 출력 문구, 레이블, Keychain 이름, 포트, 종료 코드 2
- HTTP 경로 ↔ `src/api/gateway.ts`

### data-auditor (계산·장부)

**차단:** 없음.

**수정 권장**
- **DA1. 섀도 시작일이 장 마감 뒤면 그날이 영구 "놓친 점검"이 된다.** → `crates/pbl-gateway` `shadow.rs`, decisions D5 보충
  - 원인: `crates/pbl-gateway/src/shadow.rs:180-218`이 `since_day = ny_date(since)`부터 평일을 모두 예정으로 센다. 완료는 OPEN 세션 점검만 넣는다(`view.rs:301-304`). 장 마감 뒤 관측은 `day_closed=false`다(`view.rs:283-286`).
  - 실패 예: KST 오전에 처음 띄우면 since가 NY의 전날 저녁이 된다. 그날은 예정 1·완료 0이 되고 `errors=1`이 영구히 남는다. 새 장부 없이는 D5를 맞출 수 없다.
  - 지휘 판단: 한국 시간대에서는 이 경우가 흔하다. 섀도를 시작하기 전에 반드시 고친다.
- **DA2. R8 `diffVsCloseBp`가 영원히 비어 있다(`engine.rs:744`).** 종가는 마감 뒤 점검 때 존재한다. 그래서 수동 실행 두 건(조건 8)의 기록 탭에서 "체결과 시뮬레이션 가정"의 절반이 빈다. → 게이트웨이, 또는 계약에서 M7로 미룸
- **DA3. `shadow report`가 재현 실패를 조용히 0으로 친다.** → `crates/pbl-gateway` `admin.rs`
  - `crates/pbl-gateway/src/admin.rs:160`의 `.ok()`와 `shadow.rs:222`의 `unwrap_or(0)` 때문이다.
  - 장부 읽기 오류가 나면 `errors=0`, `replayDiffs=null`이 된다. 이것이 "재현 차이 0"으로 읽힐 수 있다.

**선택**
- **DA4.** 납입 μ의 반올림 순서가 Python(`scripts/verify_plan.py:281-283`, 두 번 내림)과 Rust(`crates/pbl-account/src/plan.rs:392`, 한 번 내림)에서 다르다.
  - 계약 3f는 두 방식을 모두 허용한다.
  - 무작위 2만 건에서 최종 다리는 같았다.

  → 계약에 한 문장, 벡터에 μ가 µ 단위로 떨어지지 않는 경우 1건
- **DA5.** 벡터가 다루지 않는 경계가 있다. → 벡터, 필요하면 계약 한 줄
  - `GET /contribution?usd=` 미리보기와 `trim_to_budget`(`plan.rs:499`, `:622-658`)를 벡터가 전혀 돌리지 않는다.
  - 음수 `usdBuyingPower`: Rust는 막고(`snapshot.rs:198`), Python은 계획을 만든다(`verify_plan.py:206`).
  - CLOSED이면서 cutoff도 지난 경우: Rust는 `{MARKET_CLOSED}`, Python은 `{MARKET_CLOSED, PAST_CUTOFF}`다.
  - 목표 밖 종목의 다리: Rust는 위반으로 보고(`plan.rs:923-928`), Python은 위반으로 보지 않는다(`verify_plan.py:378`).
  - 과체중 종목을 빼는 납입 케이스(k<n)는 Rust 단위 시험에만 있다.
- **DA6.** 섀도 일수 세기의 가장자리 두 가지다. → 게이트웨이 또는 D5 보충
  - 게이트웨이가 하루 종일 꺼져 있던 휴일은 "놓친 점검"이 된다(`shadow.rs:204`).
  - 마지막 날 마감 뒤에 뽑은 보고서는 그날의 누락을 숨긴다(`shadow.rs:209`).
- **DA7.** 앵커 뒤의 위조 꼬리는 알려진 한계다(`crates/pbl-ledger/src/lib.rs:735-738`). 그런데 게이트웨이가 `anchor_lag > 1`을 로그로도 알림으로도 내지 않는다(`core.rs:97`). → 게이트웨이

**확인한 것:** 아래는 지적이 없었다.
- 검증기 독립성: 표준 라이브러리만 쓰고, Rust 코드나 골든을 가져오지 않는다.
- P10 proptest(`plan/tests.rs:862-925`)는 의미 있는 단언을 한다.
- 장부 체인과 앵커 검사(`lib.rs:395-529`)
- R3~R9의 부호, 기준선, 조회 창
- 섀도 재현(P1, `shadow.rs:80-141`)의 입력 일치
- 조기 마감과 DST 처리

### 보안 검토 (M6 전체)

**차단**
- **SEC1. 루프백 포트를 선점하면 소유자 세션 쿠키를 가로채 재사용할 수 있다.** → ops(plist, canary), 계약 §8.2·§8.15, `crates/pbl-gateway`
  - **원인**
    - 게이트웨이는 아무 로컬 사용자나 잡을 수 있는 TCP `127.0.0.1:8787`로 받는다(`crates/pbl-gateway/src/settings.rs:9-10`, `run.rs:273-276`).
    - bind에 실패하면 `CONFIG_INVALID`로 종료 코드 2를 낸다. plist `KeepAlive{Crashed}`(`ops/pbl-gateway.plist.tmpl`)는 이 종료를 재시작하지 않는다.
    - 리스너 소유자를 확인하는 곳이 없다. 카나리(`ops/canary.sh:80-112`)는 루프백인지만 본다.
    - 세션(`session.rs:212-230`)은 기기나 채널에 묶여 있지 않다.
  - **시나리오**
    - 재부팅, `kickstart -k`, 크래시 뒤 스로틀 같은 틈에 개발 계정 프로세스가 8787을 먼저 잡는다. 그러면 Tailscale Serve가 폰 요청과 `__Host-pbl` 쿠키를 그 프로세스로 넘긴다.
    - 진짜 게이트웨이가 다시 뜬 뒤에는 공격자가 Host와 Origin을 위조해 최대 7일 동안 열람, halt, skip, 대기 목표 취소, push 구독을 할 수 있다.
    - 위협 모델 `docs/CONTRACT.md:868`의 "같은 Mac의 에이전트"에 해당한다.
  - **고치는 방향(설계 결정 필요)**
    - Serve가 서비스 사용자 전용 Unix 소켓으로 프록시하게 한다. 설치된 Tailscale이 `unix:` 대상을 지원하는지는 확인하지 않았다.
    - 안 되면 부팅 때 서비스 사용자로 도는 LaunchDaemon이 포트를 계속 쥐게 한다.
    - 보조: 카나리가 리스너 uid를 확인하고, 런북에 "포트가 이미 쓰이면 침해로 보고 세션 전부 폐기"를 넣는다.
    - 피해 축소: skip, 목표 취소, 구독에도 step-up을 요구한다.
  - 판정 신뢰도는 7/10이다. Serve와 서비스 워커의 실제 동작은 실측하지 않았다.

**수정 권장**
- **SEC2. 등록 코드 하나로 아무 로컬 프로세스나 소프트웨어 패스키를 즉시 활성으로 등록할 수 있다.** → `crates/pbl-gateway`, `crates/pbl`, 계약 §8.12 enroll, 런북
  - **원인**
    - 코드는 터미널에 평문으로 찍히는 10분짜리 값이다(`crates/pbl/src/render.rs:122`).
    - 등록은 코드만 확인한다(`http.rs:410`, `:426`).
    - attestation None이라 `fmt:none` 인증기도 통과한다(`tests/webauthn.rs:98-108`).
    - 등록 즉시 활성이 된다(`http.rs:441-451`).
  - **시나리오:** 에이전트가 읽을 수 있는 터미널 패널에서 등록 명령을 실행하면, 에이전트가 코드를 읽고 먼저 등록할 수 있다. M7에서는 이 자격이 주문 승인 자격이 된다.
  - **고치는 방향**
    - 새 자격을 대기 상태로 두고, 소유자가 TTY에서 지문을 확인한 뒤 활성화한다. 또는 방향을 뒤집어 폰이 코드를 보이고 CLI가 그 코드를 입력받는다.
    - 등록 알림을 보낸다.
  - 판정 신뢰도는 6/10이다.

**선택**
- **SEC3. 소유자 전용 명령이 터미널 패널 도구로는 deny를 거치지 않는다.** → 런북, 설정
  - deny는 `Bash(...)` 패턴뿐이다. `mcp__terminal__run_in_terminal`은 막지 않는다.
  - 런북 별칭 `pblx`는 `*pbl resume*` 같은 패턴에 걸리지 않는다.
  - CLI의 유일한 검사는 stdin이 TTY인지다(`crates/pbl/src/run.rs:148`). 터미널 패널은 TTY다.
  - 고치는 방향
    - 런북: 소유자 명령과 sudo는 별도 Terminal.app에서만 실행하고, 끝나면 `sudo -k`
    - `.claude/settings.json` deny에 `mcp__terminal__run_in_terminal`과 `pblx` 패턴 추가
    - sudoers 설정(소유자 몫)
  - 판정 신뢰도는 4/10이다.

**확인한 것:** 아래는 결함이 없었다.
- WebAuthn UV Required, 1회용 challenge, origin·rpId 결속, 카운터 역행 거부
- 세션: 32바이트 토큰, 해시만 저장, 상수 시간 비교, `__Host-` Secure HttpOnly SameSite=Strict, step-up 1회용
- Host, Origin, X-PBL-Request 검사
- CSP와 보안 헤더
- 정적 파일 경로 거부
- 관리 소켓: 0700 폴더, 0600 소켓, peer uid
- 비밀 가림: Debug 가림, 고정 로그 단어, CLI 사유 화이트리스트
- 서비스 워커: fetch 핸들러가 없다.
- 비루프백 bind 거부
- Funnel을 켜는 코드 없음
- `deny.toml` 면제는 decisions에 승인 기록이 있다.

### 지휘(S12) 세션이 게이트에서 본 것

- **G1 (수정 권장).** 카나리 리스너 시험(`ops/ops.test.mjs`)은 Linux CI에서 건너뛴다. 이 Mac의 원본 체크아웃에서도 "netstat shows no TCP sockets in this environment"로 건너뛰었다(샌드박스 셸로 보인다). 그래서 카나리의 와일드카드 리스너 판정을 실행한 기록이 없다. 정해진 입력(`netstat` 출력 고정)으로 플랫폼과 무관하게 돌게 하거나, 건너뛰는 것을 실패로 바꾼다. → ops

## 수정 묶음 제안 (지휘 세션용)

| 순서 | 묶음 | 지적 | 단위 | 라우팅 제안 |
|---|---|---|---|---|
| 1 | 계약·결정 정리 | R-S1(F9 행), R-S2(§8.14 재시작), R-S4·DA2(`diffVsCloseBp` 구현 또는 M7로 미룸), R-O2, R-O3, R-O5, DA4(μ 순서), DA1·DA6(D5 보충의 시작일·휴일 규칙), SEC1 방향(§8.2·§8.15), SEC2 방향(§8.12 enroll), 남은 임시 코드(`LEDGER_LOCKED`·`LEDGER_INVALID_INPUT`, `CLOCK_SKEW`) | `docs/CONTRACT.md`, `docs/decisions.md`, 초안 F9 행 | 지휘 세션. SEC1은 소유자 결정 뒤 |
| 2 | 섀도 집계 | DA1, DA3, DA6, DA7 | `crates/pbl-gateway` `shadow.rs`·`admin.rs`·시작 로그 | Sonnet high. Rust 크레이트 현재 값은 medium이지만 D5 숫자에 직결되므로 한 단계 올린다. data-auditor 검토. **섀도를 시작하기 전에 병합한다** |
| 3 | 시나리오 시험 | R-B1, R-S1 시험, R-S5, R-O6, `docs/history.md:126` 정정 | `crates/pbl-gateway/tests` | Sonnet medium. 2번과 같은 크레이트라 2번 뒤에 연다(파일이 겹칠 수 있다) |
| 4 | 장부 kill 시험 | R-B2 | `crates/pbl-ledger` 시험 | Sonnet medium. 2·3과 병렬로 해도 된다 |
| 5 | 루프백 선점과 등록 | SEC1, SEC2 (+ G1 카나리 uid·시험) | ops, `crates/pbl-gateway`, `crates/pbl`, 런북 | 1번의 결정 뒤에 연다. Opus high(보안 설계와 인증 흐름). 보안 재검토를 받는다 |
| 6 | CLI와 런북 | R-S3(`halt`, `sessions revoke`), R-S2 런북 7절, R-O4, R-O7, R-O1, SEC3 런북 문구 | `crates/pbl`, `docs/m6/runbook.md`, API README | Sonnet medium. 5번과 런북이 겹치므로 5번 뒤에 하거나 5번에 합친다 |
| 7 | 벡터 경계 | DA4 벡터, DA5 | `scripts/verify_plan.py`, `data/verification/plan_cases.json`, `crates/pbl-account/tests` | Sonnet medium(엔진·계산·데이터). 1번의 DA4 문장 뒤에 연다. data-auditor 검토 |
| 8 | 하네스 기록 | 회고의 기록 누락(F15 Seen, F12 Status, 새 마찰 두 건, `routing-state.md:56` 요약) | `docs/harness/**` | 지휘 세션 |

다시 검토할 조건: 2, 3, 4, 5번이 병합되면 reviewer와 보안 검토를 다시 받는다. 이번에는 차단을 고친 부분만 좁게 본다. 그래야 완료 조건 2, 3, 9를 다시 판정할 수 있다.

## 소유자가 정할 것

1. **SEC1 고치는 방식:** Serve를 Unix 소켓으로 보낼지(Tailscale 지원 확인 필요), 아니면 서비스 사용자 LaunchDaemon이 포트를 계속 쥐게 할지. 설치 구조가 바뀌므로 소유자가 정한다.
2. **설치와 섀도 시작 시점:** 2번 묶음(DA1)과 5번 묶음(SEC1)을 병합한 뒤에 설치하고 섀도를 시작한다. 권장이다. 그 전에 설치하면 첫날 오류가 영구히 남을 수 있고, 쿠키가 노출될 틈이 생긴다. M7 착수 전에 섀도(D5)와 수동 두 건(D6)을 끝낼지도 함께 정한다. 회고의 권장은 끝내는 것이다.
3. **`diffVsCloseBp`:** M6에서 구현할지, M7로 미룰지(완료 조건 8의 기록 탭 범위).
4. **sudoers 설정(SEC3):** `timestamp_timeout=0` 또는 Touch ID sudo. 전역 설정이라 소유자만 할 수 있다.
5. **effort 강등 계수:** 좁은 후속 검토를 무결함으로 셀지. 문턱 조정은 소유자 결정이다(`docs/harness/routing-state.md`).
6. **shellcheck 전역 설치:** 회고의 권장은 하지 않고 CI로 대신하는 것이다.

## 회고 요약 (planner)

**핵심**
- S0a~S11은 이틀(2026-11-05~06) 만에 모두 병합됐다. 그러나 계획상 S11보다 먼저 와야 했던 설치, 섀도 14일, 수동 두 건, 폰 확인이 아직 시작되지 않아 M6는 완료가 아니다(`docs/m6/contract-8-draft.md:510-515`).
- 다시 한 작업의 대부분은 계약 §8의 빈칸이었다.
  - 구현 뒤에 드러난 빈칸이 9건이다.
  - 그 결과 후속 구현 세션 8개와 CI 수정 2개가 생겼다.
  - 대부분 그 인터페이스를 쓰는 다음 단계가 찾았다: S6↔S2, S10→S9, S11→S8.
- 라우팅 상태표에는 규칙이 생긴 뒤의 병합 11건이 모두 있다. 승격과 강등은 규칙대로 적용됐다.
  - 갱신은 병합마다가 아니라 몇 건씩 묶어서 했다.
  - Rust 크레이트를 medium으로 내린 근거인 무결함은 대부분 좁은 후속 검토였다. 큰 작업은 모두 중간이거나 결함이었다(S8 수정 권장 17, S10 차단 2, S11 차단 1).
- 마찰 기록에 빠진 것이 있다.
  - F15가 다시 일어났는데(ops 시험의 Linux 실패) Seen을 더하지 않았다.
  - 세 번 넘게 되풀이된 마찰 둘이 기록에 없다. 하나는 deny 패턴이 커밋 문구까지 막은 것(3회)이고, 다른 하나는 시험을 먼저 실패시키는 확인을 못 한 것(5회)이다.

**구현 뒤에 드러난 계약 빈칸 9건**
1. S2↔S6의 §8.5 11개 항목
2. P7 단계 3의 범위
3. `ruleVersion` 타입과 0달러 지정가 매도
4. 푸시 공개키 경로
5. S8이 스스로 정한 14개
6. 장부 최초 생성
7. SIGTERM과 키 교체
8. S11의 빈칸 4개
9. 체결 행 `symbol`

근거는 `docs/decisions.md`의 "§8.5 해석 확정", "M6 S8", "M6 S11" 절과 `docs/history.md`의 각 후속 항목이다.

**그 밖의 기록 공백**
- S0a 2차 검토의 차단 2건은 고친 뒤 다시 검토받지 않았다.
- S6 후속 2는 독립 검토가 없었다.
- S11 후속을 high로 연 근거가 기록에 없다(React UI 현재 값은 medium).
- F12 Status의 "훅은 아직 검토하지 않았다"는 낡았다.
- CI 확인 단계를 넣은 뒤의 병합에도 history에 CI 실행 번호가 없다.

**M7에 가져갈 것**
1. 단계 브리프를 쓰기 전에, 그 인터페이스를 쓰는 화면·CLI·런북이 §8 문장만으로 끝까지 흐르는지 읽기 전용으로 따라가 본다. 근거는 빈칸 4, 6, 7, 8이다.
2. 승인·주문 상태 기계의 독립 검증기 벡터와 `READING:` 확정을 주 구현보다 먼저 끝낸다. 근거는 빈칸 1~3이다.
3. 계산·주문 경로는 후속도 독립 검토 없이 병합하지 않는다. 차단을 고친 뒤에는 다시 검토받는다.
4. 모든 병합의 history에 CI 실행 번호와 결과를 적는다. 지휘 세션 자신의 push도 포함한다.
5. 마찰 기록을 정리한다(위 8번 묶음). 브리프에 "커밋 메시지는 파일로 넘긴다"를 넣는다.
6. 주문 코드는 라우팅 표의 "까다로우면 high"로 다룬다.

이번 검토로 더할 것이 있다. 섀도 집계(DA1)와 포트 선점(SEC1)은 둘 다 단위 시험이 아니라 "소유자가 실제로 설치하는 순서"를 따라가야 보이는 결함이었다. 그래서 M7 브리프에는 "설치 첫날의 시각과 순서를 시나리오로 적은 시험"을 넣는다.

## 재검토 (2026-11-06, `528ee65..a8696b6`)

수정 묶음이 모두 main에 들어간 뒤(`a8696b6`), 고친 부분만 좁게 다시 검토받았다. 각 검토자에게는 고친 커밋 범위와 자기의 원래 지적만 주었다. 다른 검토자의 결론은 주지 않았다. 위의 지난 내용은 고치지 않았다.

- reviewer (Opus high): 차단 0, 수정 권장 4, 선택 4
- data-auditor (Fable high): 차단 0, 수정 권장 1, 선택 6
- 보안 검토 (`/security-review` 방법, Opus high): 차단 0, 수정 권장 1, 선택 1

검토자들이 직접 돌린 시험은 모두 통과했고 건너뜀은 0이다.
- `pbl-gateway`: `gaps` 15, `scenarios` 21, `rules` 12, `close` 7, `shadow` 6, `admin` 12, `start` 12, `webauthn` 7
- `pbl-ledger`: 49. SIGKILL 24회 가운데 21회가 앵커 복구를 거쳤다.
- `pbl-account`: `vectors` 1
- `verify_plan.py`: 63/63

main CI의 마지막 실행은 `dd3fb86`의 42172221047이고 success다. 그 뒤 커밋은 문서만 바꿔 CI가 돌지 않았다.

### 완료 조건 판정 (갱신)

| # | 판정 | 근거 |
|---|---|---|
| 1 | **충족** | 지난 판정과 같다. 고친 범위에도 주문 쓰기 경로가 없다. 보안 재검토가 게이트웨이의 리스너는 launchd 소켓 하나뿐임을 확인했다 |
| 2 | **충족** | reviewer. F27은 ack 전 거부, ack 뒤 resume, 이어지는 대사 2회 OK를 단언한다(`crates/pbl-gateway/tests/gaps.rs:70-101`). F8은 `DONE`과 `CLOSED_PARTIAL`→`EXPIRED`(`:289-364`), F11은 A9 지연과 A10 참·거짓(`:391-435`), F26은 `--recover`·일부 ack·재시작·정지 뒤 재시작(`:126-196`), F3은 토큰 발급 1회, F4는 `Retry-After` 대기와 놓친 점검(`:441-586`)을 단언한다. 남은 빈틈은 수정 권장 N1~N3이다 |
| 3 | **충족** | reviewer와 data-auditor가 같은 판정이다. 실제 SIGKILL 시험이 있다(`crates/pbl-ledger/src/tests.rs:1003-1101`): 24회 죽인 뒤 다시 열어 `verify`하고, 끝 seq를 확인하고, 다음 append가 되는지 본다. 전원 차단은 범위 밖으로 적혀 있다 |
| 4 | **충족** | data-auditor. 벡터 63건 차이 0, 검증기의 독립성도 유지된다. DA4가 닫혔다. DA5에서 남은 `trim_to_budget`은 납입 경로에서 닿지 않는 코드다 |
| 5 | **충족** | 지난 판정과 같다. R-O6이 닫혔다(`no_marker_reaches_target_push_key_post_or_error_answers`) |
| 6 | **소유자 대기** | 섀도 집계 DA1, DA3, DA6이 닫혔다. 설치를 막던 것이 없다. 아래 R2-O3(주말 설치)과 SEC-R1(포트 빈 창)을 설치 전에 본다 |
| 7 | **소유자 대기** | SEC1이 닫혔다. launchd의 실제 동작은 소유자 첫날 실측 항목이다 |
| 8 | **소유자 대기** | `diffVsCloseBp`가 장부에 채워진다(DA2). 아래 R2-N3(목록 지연 중 보유 변화)은 수동 실행 첫날에 걸릴 수 있다 |
| 9 | **충족** | 세 재검토 모두 차단 0이다 |

### 원래 지적의 처리

- **reviewer**
  - 해결: R-B2, R-S1~R-S5, R-O1, R-O3~R-O7, G1
  - 부분 해결
    - R-B1: 차단은 풀렸고, 남은 것은 N1~N3이다.
    - R-O2: `liveOrders`의 뜻이 decisions에만 있고, CONTRACT §8.12(`docs/CONTRACT.md:778`)에는 없다.
- **data-auditor**
  - 해결: DA1~DA4, DA6, DA7
  - 부분 해결: DA5. `trim_to_budget`(`crates/pbl-account/src/plan.rs:502`)은 벡터가 돌리지 않는다. 다만 납입 경로에서 닿지 않는다는 근거가 있다.
- **보안**
  - 해결: SEC2, SEC3
  - 부분 해결: SEC1. 차단은 풀렸다. 남은 것은 SEC-R1이다.

### 새 지적

**차단:** 없음.

**수정 권장**
- **R2-N1. F27 체결 감소 변형이 정지에서 끝난다.** → `crates/pbl-gateway/tests`, `docs/history.md` 정정
  - 위치: `crates/pbl-gateway/tests/gaps.rs:104-120`
  - 체결 감소 쪽의 ack는 `Some(seen)` 갈래(`crates/pbl-gateway/src/ops.rs:224-225`)로 기준을 다시 잡는다. 이 갈래 뒤의 resume과 대사를 시험하지 않는다.
  - `docs/history.md`의 "F27 전 과정"은 아직 조금 과장이다.
- **R2-N2. F26의 "resume 전 `PLAN_PROPOSED` 0건"이 결과와 상관없이 늘 맞는다.** → `crates/pbl-gateway/tests`
  - 위치: `gaps.rs:150-179`
  - 열린 주문의 `OPEN_ORDERS_PRESENT`도 계획을 막는다. 그래서 정지가 계획을 막지 못하게 회귀해도 이 단언은 통과한다.
  - 고치는 방법: 열린 주문이 없는 변형으로 돌리고, resume 뒤에 계획이 나오는지도 단언한다.
- **R2-N3. 수동 주문이 체결돼 보유가 바뀌었는데 A9 지연으로 목록에 아직 없으면 R5가 `POSITION_UNEXPLAINED`를 낸다.** → 계약 §8.9 R5·R7, 필요하면 `crates/pbl-account`·`crates/pbl-gateway`와 시험
  - 근거: `crates/pbl-account/src/reconcile.rs:284-330`, `halt.rs:44-48`
  - 이 정지는 주문이 나중에 목록에 보여도 `PositionAck` 전까지 남는다. F11의 기대 결과 "지연 동안 거짓 불일치 0"과 맞지 않는다.
  - F11 지연 시험(`gaps.rs:391-413`)은 보유 순변화가 0인 세계라 이 경우를 다루지 않는다.
  - 수동 실행 첫날(D6)에 걸릴 수 있다. A9 지연은 아직 실측하지 않았다.
  - 계약에서 정할 것: 막고 ack로 받아들일지, 목록 유예 동안 R5를 미룰지.
- **R2-N4. `docs/progress.md`가 낡았었다.** "2, 3, 9 미충족", "계약 초안을 옮긴다"가 남아 있었다. → 문서. 이 재검토 커밋에서 S12 문단을 고쳤다. 계약 초안 줄은 SEC 세션 문단이라 지휘 세션이 정리한다.
- **DA-R1. 같은 `(orderId, observedAt)`의 뒤 `FILL_OBSERVED` 행이 앞 행을 통째로 대체한다.** → 계약 §8.3 체결 행 또는 R8, `crates/pbl-gateway` `view.rs`
  - 위치: `crates/pbl-gateway/src/view.rs:417-427`
  - 필드가 같은지 검사하지 않는다. 그래서 뒤 행의 `filledQty`나 `avgPriceUsd`가 다르면 뷰, `fills/summary`, `/log`가 조용히 바뀐 값을 보인다.
  - 계약(`docs/CONTRACT.md:530`, `:723`)에는 같은 키의 재기록 규칙이 없다.
  - 고치는 방법: 계약에 "뒤 행은 `diffVsCloseBp`만 더한다"를 적는다. 다른 필드가 다르면 대체하지 않고 재현 차이로 센다.
- **SEC-R1. 포트가 비는 창에 쿠키를 가로챈 뒤, 흔적 없이 포트를 놓을 수 있다.** → `crates/pbl-gateway`, 또는 ops·런북
  - 창은 둘이다.
    - 재부팅 뒤 서비스 사용자가 로그인하기 전
    - `bootout`으로 멈춘 동안
  - 그 창에 개발 계정 프로세스가 `127.0.0.1:8787`을 잡으면 쿠키를 받는다. 그리고 놓으면 launchd와 게이트웨이가 정상으로 뜬다. 런북 7절의 감지 신호가 하나도 생기지 않는다.
  - 세션은 재시작을 넘어 유지된다(`crates/pbl-gateway/src/session.rs:3`). 그래서 공격자가 나중에 쿠키를 다시 보낼 수 있고, 열람과 정지·건너뛰기를 할 수 있다. 목표 변경은 UV가 필요하다.
  - 계약(`docs/CONTRACT.md:497`)과 런북(`runbook.md:274`)이 이 창을 사실로 적었지만 자동 방어는 없다.
  - 고치는 방법
    - 게이트웨이가 시작할 때마다 `SESSIONS_REVOKED`를 커밋한다.
    - 또는 런북에 넣는다: 재부팅이나 bootstrap 뒤 폰을 쓰기 전에 `sessions revoke`, 장기 정지에는 Serve 해제.

**선택**
- **R2-O1.** F9 기대 결과의 글귀가 아직 `SUPERSEDED`다. 위치는 `docs/m6/contract-8-draft.md:555`, `crates/pbl-toss-fake/src/scenarios.rs:119-120`, 시험 이름 `scenarios.rs:246`이다. → 문서, crate
- **R2-O2.** `IP_NOT_ALLOWED` 뒤 서비스를 재시작하고 resume이 성공하는 시험이 없다. → 게이트웨이 시험
- **R2-O3.** `engine.rs:422-424`의 문서 주석이 엉뚱한 함수 위에 붙어 있다. → crate(외형)
- **R2-O4.** F11의 페이지 넘김과 목록 지연을 함께 돌리는 시험이 없다. → 게이트웨이 시험
- **DA-R2.** 섀도 보고는 읽기가 멈춘 동안(`IP_NOT_ALLOWED`, 브로커 없음, 달력 오류) 모두 거부된다(`admin.rs:108-130`, `:233-246`). → 런북 또는 게이트웨이
- **DA-R3.** 주말이나 휴일에 설치하면 첫 달력 질의가 `today.date == query`를 요구한다(`shadow.rs:189-193`). 토스가 비영업일 `date`를 다음 영업일로 바꿔 돌려주면, 보고가 영구히 `calendar-unreadable`이 될 수 있다. 응답의 뜻은 `docs/m6/toss-shape.md:38`에 없다. → 게이트웨이, 또는 설치 첫날 실측 항목
- **DA-R4.** `diffVsCloseBp`가 장부에만 있다. `/log`와 `fills/summary`에는 나오지 않는다(`api.rs:547`, `:602`). → 계약 §8.12 키, 화면
- **DA-R5.** 벡터 설명 `READING: reported as "h"`와 이름 `check_h_leg_outside_the_target`이 글자 `i`와 어긋난다(`scripts/verify_plan.py:924`). → 벡터
- **DA-R6.** `candle_day`가 일봉 타임스탬프의 KST 날짜를 쓴다(`broker.rs:590-593`, A21). 하루 어긋나면 다른 날 종가를 조용히 고른다. → 런북: 첫 실제 마감 뒤 점검에서 장부 값과 브로커 화면의 종가를 손으로 대조
- **DA-R7.** 일봉 읽기가 `spread_ok`의 시각 범위 밖에 있다(`engine.rs:388-389`). 값이 틀리지는 않는다. → crate
- **SEC-R2.** 카나리의 "pid 1, root" PASS는 게이트웨이가 떠 있다는 증거가 못 된다(`ops/canary.sh:141-154`). 그런데 런북 133줄은 "포트 항목이 증명한다"고 적는다. → 런북 문장, 또는 ops

### 수정 묶음 제안 (재검토 뒤)

| 순서 | 묶음 | 지적 | 단위 | 라우팅 제안 |
|---|---|---|---|---|
| 1 | 계약 | R2-N3(R5와 목록 지연), DA-R1(같은 키 재기록), R-O2(`liveOrders` 뜻), DA-R4(`diffVsCloseBp` 키) | `docs/CONTRACT.md`, `docs/decisions.md` | 지휘 세션. 수동 실행(D6) 전에 정한다 |
| 2 | 게이트웨이 | SEC-R1(시작 때 세션 폐기 또는 런북), DA-R1 코드, R2-N3 코드(계약이 미루기로 정하면), DA-R3, DA-R7, R2-O3 | `crates/pbl-gateway`, `crates/pbl-account` | Sonnet high(보안·대사). 보안 검토와 data-auditor 검토 |
| 3 | 시험 | R2-N1, R2-N2, R2-O2, R2-O4, R2-O1 이름·주석 | `crates/pbl-gateway/tests`, `crates/pbl-toss-fake` | Sonnet medium. 2번 뒤 |
| 4 | 문서 | R2-N4 남은 줄, R2-N1 history 정정, SEC-R2, DA-R2, DA-R6 런북, DA-R5 | `docs/progress.md`, `docs/m6/runbook.md`, `scripts/verify_plan.py` 설명 | 지휘 세션 또는 Sonnet medium |

설치와 섀도 시작에 대해: 차단은 없다. 그래도 SEC-R1과 DA-R3은 설치 첫날에 닿는 지적이다. 그래서 2번 묶음이나 런북 문장 하나를 먼저 넣는 것을 권한다. R2-N3은 수동 실행(D6) 전에 계약으로 정한다.
