# 현재 상태

이 파일은 현재 상태만 담고, 바뀔 때마다 덮어쓴다. 지나간 일은 [이력](history.md)에 있다.

## 어디까지 왔나

- **파이프라인:** 완성, 여러 차례 감사 완료. 데이터는 2026-11-03까지 들어 있다. 기준선이 없으면 업데이트가 실패하고, 새 기준선은 소유자의 `--init-baseline`으로만 쓴다(`CONTRACT.md` §7).
- **엔진:** M2 완료(2026-11-05). Rust `pbl-engine`을 계약에서 새로 작성했고 브라우저는 `pbl-wasm`을 Worker에서 쓴다. TS 엔진은 제거했다. 원본 체크아웃 게이트: `check` vitest 602(건너뜀 1: wasm↔native 비교, `check:data`가 돌린다)·cargo(엔진 단위 35, 골든 9, 불변식 36, internals 8, 실데이터 하니스 4/4)·pytest 528·도구 9, 건너뜀 0(위 1건 제외). `check:data`: 대조 288건(276 + 데이터셋 변형 12) Rust↔Python 차이 0, wasm↔native 4/4. 골든 32개와 불변식 31개는 `crates/pbl-engine/tests`가 돌린다.
- **엔진 검증:** M1 완료, M2에서 Rust 엔진이 같은 벡터를 통과했다. 손계산 골든, 불변식, 대조 도구의 실패 이유 비교와 독립 장부 검산이 있고, 변이 46개를 불변식과 대조가 모두 잡는다(TS 엔진 대상 측정, [결과](m1-mutation-results.md)). Rust 엔진에는 변이 시험을 다시 하지 않았다. 한계는 한 줄 치환 변이만 시험했고, 골든과 독립 계산기가 같은 작성자의 계약 해석이라는 점이다. 골든이 다루지 않는 영역과 CONTRACT 해석이 갈리는 곳은 `vectors/golden/README.md`에 있다.
- **UI:** M4a 완료·병합(2026-11-05, 독립 검토 13건 반영, e2e 31건). 시안 A의 셸(하단 탭·아이콘 레일·사이드바, 고정 화면부와 패널 전환), 홈 화면 앱 파일, 레이아웃 지적 상당수를 고쳤다. 남은 지적과 미처리 항목은 [리뷰 기록](ui-review-2026-11.md)과 [이력](history.md)에 있다. 탐색·walk-forward(M4b)는 완료·병합했다(2026-11-05, 독립 검토 Opus high 차단 4 반영, [지적 기록](m4b-review-findings.md)). M2에서 엔진 호출이 Worker 뒤 비동기 이음새(`src/engine-client`)가 됐고 창 크기 변경이 새 호출 경로에서 결과를 잃던 회귀(B1)를 고쳤다. 전체 2차 리뷰는 하지 않았다.
- **로드맵:** [M0](ROADMAP.md#마일스톤), D, M1, M2 완료. M4a(UI 셸)는 병합했고 M4a, M4b(탐색·walk-forward)는 병합했다. 원본 체크아웃 게이트(M4b 병합 뒤): `check` vitest 617(건너뜀 1: wasm↔native, `check:data`가 돌린다)·cargo·pytest 528·도구 9, `check:data`는 UI만 바뀌어 생략. 탐색 시간: 후보 286개 × 5구간 1.1초, walk-forward 6,048회 1.3초(실제 데이터, [이력](history.md)). M3(엔진 규칙: 종목별 상하한, 부족분 우선 납입, 한국 세제 추정)는 구현을 마쳤다([설계](m3/README.md), [변이 결과](m3-mutation-results.md)). `main`에 병합했다(2026-11-05, `1bb9aaf`). 원본 체크아웃 게이트: `check` vitest 648(건너뜀 1: wasm↔native, `check:data`가 돌린다)·cargo(엔진 단위 48, 골든 15, 불변식 56, internals 8, 실데이터 4/4)·pytest 692·도구 통과, `check:data` 대조 365건 Rust↔Python 차이 0, wasm↔native 4/4. M3 뒤 UI 작은 수정(프리셋 상하한, CSV 상하한 열, 환급 표기, korea 세율 기억)은 [이력](history.md)에 있다. M2 잔여 처리 뒤 게이트(원본 체크아웃): `check` vitest 663(건너뜀 1: wasm↔native, `check:data`가 돌린다)·cargo(엔진 단위 49, 골든 15, 불변식 56, internals 9, 실데이터 4/4)·pytest 697·도구 통과, 건너뜀 0(위 1건 제외). `check:data` 대조 371건(365 + 6) Rust↔Python 차이 0(rolling·`partial` 포함), wasm↔native 4/4. M5는 소유자 실측을 마쳤다([결과](m5/results.md)). M6 설계는 [결정 기록](decisions.md)에서 채택했다.
- **하네스:** git과 게이트, 기록, 역할, 훅을 2026-11-04에 준비했다. 초기 준비가 끝난 것이고, 장기 개선이 입증된 것은 아니다.
- **개발 흐름:** 2026-11-06부터 `mattpocock-skills` 1.3.1 원본 스킬(grill-with-docs → to-spec → to-tickets → 티켓마다 `/implement`, 검토는 `mattpocock-skills:code-review`)을 쓴다. 명세와 티켓은 GitHub Issues에 있다. 프로젝트 층은 [프로세스](harness/process.md#개발-흐름)에 있다. 첫 기능 티켓 #4에서 처음 끝까지 돌렸다(2026-11-06, [이력](history.md)).
- **원격:** 비공개 `1skypark1/portfolio-backtest-web`, 브랜치 `main`. 새 단계를 포함한 CI가 `8982b5d`에서 통과했다.

## 다음 할 일

**첫 기능:** 진행 중인 명세 이슈: [#1 시장 탭, 입력 중 쉼표, 차트 확대 복귀](https://github.com/1skypark1/portfolio-backtest-web/issues/1). 티켓은 #1의 하위 이슈 #2–#11이고 선행 관계는 GitHub 의존성으로 걸었다. #2 입력 중 쉼표, #3 차트 확대 복귀, #5 자동 업데이트 준비는 완료·병합했다(2026-11-06). #4 시장 탭 첫 줄은 완료·병합했다(2026-11-06): 업데이트에 시장 단계가 생겼고(백테스트 단계가 승격한 뒤 원본 캐시에서 `public/data/market.json`을 만든다. 실패해도 백테스트 단계의 결과와 종료 코드는 그대로), 「시장」 탭(홈 · 시장 · 리밸런스 · 실험실 · 기록, `#/market`)이 S&P500·나스닥100·금·원/달러·SCHD의 현재가, 기준일, 1D, YTD를 보인다. 계약은 [CONTRACT §9](CONTRACT.md), 시장 자산 목록은 `data/registry/market.json`이다. 실데이터 `market.json`은 5개 자산(S&P500 6,795일, 나스닥100 6,795일, 금 6,572일, 원/달러 6,770일(기준일 2026-10-30), SCHD 3,783일, 기준일 2026-11-05, 약 0.78MB)이다. 바로 시작할 수 있는 것: #6 시장 검사와 지난 데이터 경고, 그 뒤 #7 요약 지표, #8 새 시장 자산. 시장 검사는 아직 `source`(원천을 읽을 수 있는가) 하나뿐이다. 금은 백테스트의 `GOLD`(2026-02-25에서 끝남) 대신 `GC=F` 선물이고, 원/달러는 FRED 주 단위 갱신이라 기준일이 며칠 늦다(CONTRACT §9.2). #5는 launchd 작업의 정의와 설치·제거 스크립트만 만들었고 설치는 하지 않았다([안내](data-auto-update.md)). #11 자동 업데이트 설치는 소유자 티켓(`ready-for-human`)이고, 설치 점검표는 [안내](data-auto-update.md#설치-점검표-11)에 있다. 남은 티켓은 소유자 부재 중에도 지휘 세션이 frontier 순서로 연다([프로세스](harness/process.md#소유자-부재-중-진행)). 용어는 [GLOSSARY](../GLOSSARY.md), 시장 시계열 분리는 [ADR 0001](adr/0001-separate-market-series.md).

**게이트웨이 시험 경합(2026-11-07):** `every_start_revokes_all_sessions_and_writes_it_down`이 Linux CI에서 가끔 `TokenLockHeld`로 실패하던 것을 시험의 재시작 재시도로 고쳤다. 제품 코드는 그대로이고 실사용 게이트웨이에 영향이 없다([이력](history.md)).

**M6 S12 통합 검토와 재검토(2026-11-06, 재검토 대상 `70e8a04..8e820d6`):** 지적과 판정은 [M6 검토](m6/review.md)의 "재검토" 절에 있다.
- 완료 조건: 1~5와 9는 충족이다. 6~8은 소유자 대기다(설치, 섀도, 폰, 수동 두 건).
- 세 재검토 모두 차단 0이다.
- 남은 수정 권장은 6건이다. 검토 문서의 재검토 뒤 묶음 1~4로 맡긴다.
  - SEC-R1(포트가 비는 창의 쿠키)과 DA-R3(주말 설치의 달력 질의)은 설치 첫날에 닿는다. 먼저 넣기를 권한다.
  - R2-N3(목록 지연 중 보유 변화로 R5 정지)은 수동 실행 전에 계약으로 정한다.
- **묶음 5·6(SEC1·SEC2, CLI·런북) 완료(2026-11-06, SEC 세션):** 게이트웨이는 launchd가 쥔 소켓만 받고 스스로 포트를 열지 않는다. 폰에서 등록한 패스키는 Mac의 `passkey enroll`에서 지문을 보고 `yes`로 승인해야 활성화된다. CLI에 `halt`·`sessions revoke`가 생겼고, 런북에 포트 선점 대응·첫날 `toss shape-check`·원본 체크아웃 빌드·별도 Terminal.app과 `sudo -k`를 넣었다([결정](decisions.md), [이력](history.md)).
  - **계약:** [초안](m6/sec-contract-draft.md)을 §8.2·§8.12·W3a·§8.15에 옮겼다(3c13b5d).
  - **실측하지 않은 것(소유자 첫날):** launchd의 실제 동작. 포트 선점 시 `bootstrap` 실패 여부, 거부 뒤 재기동 간격, 비root `netstat -anv`가 다른 사용자 소켓의 pid를 보이는지(런북 첫날 실측 3·4).

**M3 진행:** 호환 증거(기준 커밋 `ea822e4`와 비교): 기존 288건의 `--full` 출력(일별 시계열·사건·경고 전체, 실제 데이터)이 바이트까지 같다. Rust↔Python 대조는 365건(기존 288 + M3 77) 차이 0(독립 작성 계산기, 실제 데이터). 골든 38개와 불변식 INV-32~43, 변이 20개(테스트 20/20, 대조 16/20)를 마쳤다. 한계: 환급과 원가 0 하한은 실제 데이터 대조 케이스에 닿지 않는다(골든·불변식이 지킨다). M4b는 엔진 파일을 건드리지 않았으므로 M3 엔진 조각과 겹치지 않고 M3-5(UI)만 `src/`가 겹친다. M2에서 입력 지연을 쟀다(실제 데이터 6,750거래일, 이 Mac, Chromium, 편집 한 건씩 렌더까지): 옵션 키 입력은 키 입력에서 화면 반영까지 p50 48.6ms·p95 50.9ms·최대 51.3ms(워커 왕복 18.2ms 중 엔진 2.5ms), 비중 슬라이더 이동 전체는 42.5/50.9/73.8ms(엔진 1.4ms), 합이 100이 되는 비중 편집은 44.1/51.1/51.2ms(엔진 2.4ms)다. 왕복 18ms 중 엔진 밖 시간의 원인은 확인하지 못했다. wasm은 483KB(gzip 147KB)다. 재측정은 `npm run perf:e2e`(`PBL_REAL_DATA_DIR`로 실제 데이터)다.

**M2 뒤에 남은 일(2026-11-05 처리):** CI의 새 단계와 `cargo deny`는 main 실행 41959552735에서 통과했다. 보류 지적 O1·O2·M-O1과 N1은 고쳤다([기록](m2-review-findings.md)). rolling, `PeriodReturn.partial`, MDD 동률은 독립 계산기를 더했고 대조에 들어갔다(해석 확정 18). 남은 것: 동결된 `engine_output_ts.json`(gitignore된 이 Mac의 사본)은 소유자가 지워도 된다고 정할 때까지 둔다. 지워도 되는 근거는 [이력](history.md)에 있다.

**M6 S1 완료(2026-11-05):** 공유 규칙(밴드 이탈 판정, 날짜 규칙 술어, 거래 후 비중과 목표 금액 차이, 부족분 우선 납입)을 `crates/pbl-core`로 옮기고 `pbl-engine`이 쓴다([결정](decisions.md#m6-s1-공유-규칙을-pbl-core로-옮긴다-2026-11-05)). **예외:** M6 설계 문서의 "M5 완료" 선행 조건 앞에서 소유자가 S1만 앞당기기로 결정했다(2026-11-05). S0a·S0b와 S2 이후는 그대로 M5 뒤다. 동작은 그대로다: `run_cases --full` 371건이 시작 커밋과 바이트까지 같고, 원본 체크아웃 게이트 `check` vitest 663(건너뜀 1: wasm↔native, `check:data`가 돌린다)·cargo(core 16, 엔진 단위 46(3개가 core로 감), 골든 15, 불변식 56, internals 9, 실데이터 4/4)·pytest 697·도구 통과, `check:data` 대조 371건 Rust↔Python 차이 0, wasm↔native 4/4. 이후 규칙 변경은 `pbl-core`에서 한다.

**M6 S0c 완료:** [토스 응답 형태 표](m6/toss-shape.md)와 [json](m6/toss-shape.json)을 명세 원문(v1.2.28)에서 뽑았다. 소유자 대조 체크리스트가 있고 [M5 runbook 4단계](m5/runbook.md)에서 링크한다. 설계에 영향: 주문 목록·상세에 `clientOrderId`가 없다(A1 거짓).

**M5 완료(2026-11-05):** 잔고 조회, 홈 화면 앱 패스키 등록·인증, 푸시 수신을 확인했다([결과](m5/results.md)). 하루 뒤 측정과 IP 안정성은 소유자 결정으로 하지 않았고, 많은 항목이 소유자 보고에 기대며, 미확인 항목의 답은 일부만 있다.

**M6 S0a 완료(2026-11-05):** [계약 §8](CONTRACT.md)을 M5와 S0c 사실로 고쳐 기록했다. 주문 목록에 `clientOrderId`가 없어 R4는 하지 않고, 새 장부의 첫 대사는 구별할 수 없는 주문이 있으면 멈춘다([결정](decisions.md#m6-s0a-clientorderid가-목록에-없을-때-새-장부-2026-11-05)). `AGENTS.md`와 `.claude/settings.json`에 소유자 전용 명령과 장부 경로 deny를 넣었다(D1, D11). 로드맵의 사실 오류(토큰, 재전송, 배당, 응답 필드)를 고쳤다. 다음은 S0b(크레이트 뼈대 7개)다. `deny.toml` 라이선스는 초안이 "소유자 승인 뒤"라 하고 [D10](decisions.md)은 항목별로 넣는다고 하므로, 항목 추가에 승인이 더 필요한지 지휘 세션이 S0b 브리프에서 정한다. 서비스 사용자 이름이 정해지면 그 홈 전체를 deny에 더한다(D1, S10).

**M6 S3 완료(장부 저장, 브랜치):** `crates/pbl-ledger`에 L1~L8 저장소를 구현했다(해시 체인, 앵커, 배타 쓰기, 시계 규칙, `init`·`init_recover`; [이력](history.md)). S8 인터페이스: `Ledger::{init, init_recover, open, verify_readonly, append(now_ms, kind, v, payload), verify, events_since, last_of_kind, has_kind, with_projection}`, 오류는 `LedgerError::code()`. 이벤트는 바이트만 받는다. L8 첫 대사 판정은 호출하는 쪽이 `has_kind("RECONCILE")`로 한다. **한계:** 앵커 뒤에 붙은 형식이 맞는 위조 이벤트는 크래시와 구별할 수 없어 열 때 받아들인다. `LEDGER_LOCKED`·`LEDGER_INVALID_INPUT`은 §8.14에 없는 임시 코드다.

**M6 S7 완료(알림, 브랜치):** `crates/pbl-notify`에 N1~N6, RFC 8291(부록 A 벡터 일치), VAPID, 호스트 제한 `Sender`를 구현했다([이력](history.md)). S8 인터페이스: `payload(Kind)`, `may_send(last, now)`, `Subscription::from_json`, `VapidKey::from_private_bytes(raw32, subject)`, `Sender::send(&Subscription, Kind, now_unix)`. 호출하는 쪽이 `NOTIFY_SENT{k}`를 먼저 커밋하고, `SubscriptionGone`이 오면 구독을 지운다.

**M6 S0b 완료(브랜치, 병합 전 검토 중):** 크레이트 뼈대 7개와 의존성 선언, 장부 `.gitignore`, `.gitleaks.toml` 규칙, API 예시 JSON을 만들었다. 소유자가 `deny.toml`에 `Zlib`만 승인했고 `webauthn-rs`(MPL-2.0, RUSTSEC-2023-0071)는 S8로 미뤘다([결정](decisions.md)). **`webauthn-rs` 0.6.2(기본 기능)는 2026-11-06 소유자 사전 승인대로 지휘 세션이 더했다(MPL-2.0 크레이트별 `exceptions` 5개, RUSTSEC-2023-0071 `ignore` 1개).** `cargo deny --locked check` 통과. S2~S7은 각자 크레이트에 이미 선언된 의존성만 쓰고, 더 필요하면 지휘 세션에 요청한다. TLS는 `native-tls`라 호출하는 쪽이 `TlsProvider::NativeTls`와 `RootCerts::PlatformVerifier`를 둘 다 고른다. 검토 뒤 `proptest`(S2 개발), `getrandom`, axum `query`, gateway의 `sha2`·`base64`도 미리 선언했다. **선언하지 않은 것:** 뉴욕·서울 시간대 변환, 10진수 금액 연산, 키체인 접근. S2·S8이 필요하면 지휘 세션에 요청하거나 직접 구현 여부를 정한다.

M6 설계 결정 D1~D12, M4a 팔레트·슬라이더·점선·기본 테마, 세금 처리 방향은 소유자 위임으로, M3 설계 질문은 소유자 답으로 [결정 기록](decisions.md)에 확정했다(2026-11-05). 자세한 상황은 [야간 보고서](overnight-report.md).

전면 재작성은 하지 않는다. 계약은 [CONTRACT.md](CONTRACT.md)를 따른다.

## 알고 있어야 할 한계

- **데이터는 git이 지켜 주지 않는다.** 사람이 검토한 이력 기준선(`data/normalized/history_baseline*.parquet`)과 원본 캐시는 GitHub에 올라가지 않아 이 Mac이 유일한 사본이다. 소유자 결정으로 외장 디스크 백업은 하지 않는다. 잃으면 업데이트가 멈출 뿐 값을 되살리지는 못한다.
- **소량 수치의 권리는 확인하지 않았다.** 비공개 저장소에 두는 것은 소유자 결정이고, 법적 판단은 아니다. 공개 전환 전에 다시 점검한다.
- **CI는 실제 데이터를 검사하지 못한다.** 합성 데이터 테스트까지만 증명한다. 깨끗한 클론에서 pytest 30건을 포함한 실제 데이터 테스트를 건너뛴다. 실제 데이터 검증은 로컬 `npm run check:data`의 몫이다.
- **E2E는 `npm run check`에 없다.** 합성 픽스처의 Playwright 34건(완료 흐름 1, 레이아웃·창 크기)은 CI의 별도 단계와 `npm run test:e2e`가 돌린다. 입력 지연 실측(`perf:e2e`)은 CI에 넣지 않았다. WebKit(iPad)은 아직 보지 못했다.
- **deny는 문자열 패턴이다.** `.claude/settings.json`의 소유자 전용 명령 패턴은 커밋 메시지와 `grep`의 같은 문구, `cargo test -p pbl ack` 같은 시험 필터도 막는다. 시험 이름과 커밋 문구에서 이 문자열을 피하거나 메시지를 파일로 넘긴다. 실행 중인 세션에는 다시 시작할 때까지 적용되지 않는다.
- **주문 기능 빌드 금지는 아직 CI 주석뿐이다.** 주문 코드가 처음 생길 때 강제한다(로드맵 "선행 변경").
- **Rust PATH:** rustup 설치 전에 시작한 셸에서는 `cargo`를 못 찾는다. `. "$HOME/.cargo/env"`로 잡는다.
- **커밋이 GitHub 계정에 연결되지 않는다.** 자동 신원을 쓰기 때문이며, 다른 프로젝트와 같은 상태다.

**M6 S4 완료(브랜치, 병합 시 갱신):** `pbl-toss` 읽기 클라이언트를 구현했다([이력](history.md)). 토큰 잠금·래치·벽시계 기한, 그룹별 속도 제한, 오류 분류, 비밀 가림, 호스트 허용 목록. S8은 `ReadApi`와 `TossClient::new(Config, ClientCredentials, TokenLock, Arc<dyn Clock>)`를 쓴다. 401·IP 차단 래치는 `auth_latched()`로 보고, 소유자가 재개할 때만 `reissue_after_auth_invalid`를 부른다. 실제 토스 호출로는 아직 검증하지 않았다.
**M6 S6 완료(2026-11-06 §8.5 해석 확정에 맞춤):** 독립 계획 검증기와 손계산 벡터 56건이 있다(`scripts/verify_plan.py`, `data/verification/plan_cases.json`). 계약이 정하지 않은 읽기 선택은 스크립트의 `READING:`에 있고 S2와 대조하기 전에 확정해야 한다. S2와의 실제 대조 연결은 S2·S6이 모두 병합된 뒤 한다.

**M6 S2 완료(2026-11-06):** `crates/pbl-account`에 계좌 순수 논리를 구현했다: 정수 금액·JCS 해시, 관측, P2~P10(계약 §8.3·§8.5 해석 확정대로), 계획·주문 상태 기계, R3~R7과 L8 첫 대사, 정지·재개, 이벤트 타입(`to_parts`/`from_parts`), 관리 프로토콜. 네트워크·파일·시계에 닿지 않는다. 독립 검증기 벡터 56건과 차이 0(`tests/vectors.rs`). S8 인터페이스: `plan::make_plan`·`gate`·`check_invariants`(`Outcome::Plans`가 `check` 문맥을 준다)·`invariant_context`, `reconcile::{reconcile, first_reconcile, first_reconcile_due, closed_query_from}`, `halt::{HaltState, resume_check, mismatch_halt}`, `Event::{to_parts, from_parts}`, `admin::{Request, Response, encode, decode}`. **알아 둘 것:** (1) `Debug`는 계좌 데이터를 찍으니 로그에 코드·이벤트 번호·`canon::prefix8`만 쓴다. (2) `commissionRate`는 게이트웨이가 문자열 그대로 `Rate`로 넘긴다. (3) 밴드·납입 의미는 f64인 `pbl-core`를 쓰지 않고 정수로 다시 구현했고 시험에서 `pbl-core`와 대조한다([결정](decisions.md)). (4) 점검일 판정(`rule`이 오늘 계획을 내는지)은 게이트웨이가 `pbl-core::schedule`로 한다. (5) 납입 계획은 band·calendar 계획이 없을 때만 부른다. (6) 수동 주문 매칭(P13)은 오래된 계획 순으로 넘긴다.

**M6 S9 후속(2026-11-06, 장부 생성):** `ledger init [--recover] --trading-date YYYY-MM-DD`가 게이트웨이를 멈춘 폴더에서 `Ledger::init`·`init_recover`로 장부를 만든다(소유자 터미널 전용). 게이트웨이 소켓이 응답하거나 `token.lock`이 잡혀 있으면 거절하고, 생성 동안 `token.lock`을 쥐어 게이트웨이가 뜨지 못하게 한다. 폴더는 있어야 하고 0700이며 실행 사용자 소유이고 git 저장소 밖이어야 한다. 이미 장부가 있으면 덮어쓰지 않고, 만든 뒤 읽어 확인한다. 거래일은 CLI에 달력이 없어 소유자가 주며(평일, 오늘 이하, 10일 이내만 받음) 휴장일은 거르지 못하니 모를 때는 더 이른 거래일을 쓴다. `ledger verify --offline`은 읽기 전용이다. **남은 일(지휘 세션):** 런북 4절과 "막힌 곳", CONTRACT L7에 "게이트웨이가 멈춘 상태의 생성(L8)은 예외" 문장, deny 패턴에 전역 옵션(`--dir`, `--socket`)이 끼어도 걸리는 형태.

**M6 S9 완료(2026-11-06, CLI):** `crates/pbl`에 소유자 CLI를 구현했다(`status`, `resume`, `ack`, `key import`, `passkey enroll·list·revoke`, `ledger init·verify`, `shadow report·verify`, `toss shape-check`; [이력](history.md)). 관리 소켓으로 요청 하나를 보내고 답을 찍는 얇은 층이다. S10이 알아 둘 것: (1) 소켓 경로는 `--socket PATH`, 없으면 `$PBL_ADMIN_SOCKET`, 없으면 `$HOME/Library/Application Support/pbl/admin.sock`(S8이 같은 경로에 만들어야 한다). (2) 소유자 전용 명령은 stdin이 터미널이어야 하며 경계가 아니라 보조 장치다. 실제 경계는 서비스 사용자 소유 0600 소켓이니 경계 점검이 개발 계정의 접속 실패를 확인한다. (3) `key import`는 터미널에서 숨김 입력 두 번(client id, secret)이고 인자와 환경 변수는 받지 않는다. 숨김은 `/bin/stty`를 쓴다. 입력 중 Ctrl-C를 누르면 에코가 꺼진 채 남을 수 있어 런북에 `stty echo`를 적는다. (4) `ledger init`과 `ledger verify --offline`은 소켓 없이 저장 폴더(`--dir PATH`, 없으면 `$PBL_DIR`, 없으면 서비스 사용자의 `Library/Application Support/pbl`)에서 `pbl-ledger`로 직접 한다(아래 후속). 소켓으로 하는 `ledger verify`는 게이트웨이가 떠 있어야 한다. `pbl resolve`는 CLI에 없다(`halt`·`sessions revoke`는 SEC 세션이 더했다). **한계:** `--redacted` 출력의 `headHashPrefix`가 16자 이하 숫자뿐이면 계좌 번호와 구별할 수 없고, 거절 사유가 영문 소문자뿐이면 종목 코드가 실릴 수 있다. S8은 사유를 `pbl-account::admin`의 고정 열거형으로 바꾸는 것이 좋다.

**M6 S5 완료(브랜치):** `crates/pbl-toss-fake`에 읽기 가짜 서버와 F1~F13, F26, F27이 있다([이력](history.md)). S8 주입 API: `start(scenario).await`(핸들을 살려 둘 것), `Control`(주문·보유·시세·시계 변경, `add_fault`, `add_hook`, `token_issues()`, `post_order_count()`, `requests()`, `canaries()`). 시계는 `baseline()`(실시간) 또는 `baseline_fixed(ms)`(게이트웨이도 같은 시각을 써야 `Date` 비교가 맞다).

**M6 S8 완료(2026-11-06, 게이트웨이):** `crates/pbl-gateway`가 점검 일정, 관측 조립, 대사·계획 연결, 정지·재개, 읽기 API, 패스키 세션·등록, 정적 제공과 CSP, 관리 소켓, 섀도 보고·재현, 형태 점검을 한다. 가짜 서버 통합 시험 113개(F1~F13, F26, F27 포함), 주문 POST 0회. 실행: `pbl-gateway --dir <서비스 사용자 폴더>`, 설정은 그 폴더의 `settings.json`([이력](history.md)에 스스로 정한 것). 관리 소켓은 폴더의 `admin.sock`(0600)이고 `pbl`은 같은 경로를 쓴다. **S10에 넘길 것:** 키가 없으면 시작은 되고 점검은 쉰다(`key import`로 켠다). 장부는 게이트웨이를 멈춘 채 폴더에서 만든다. `IP_NOT_ALLOWED` 뒤에는 서비스를 다시 시작한 다음 `pbl resume`. **S11에 넘길 것:** 푸시 구독용 공개키는 `GET /api/v1/push/key`(키가 없으면 404 `no-push-key`). 응답 형태와 열거값은 `crates/pbl-gateway/api/examples/README.md`. **재검토 후속(2026-11-06):** 시작마다 세션 전부 폐기(SEC-R1), 목록 지연을 기다리는 R5(`RECONCILE_STALE`), 체결 행 병합 규칙, `/log`의 `closeDiffPct?`와 `fills/summary`의 `meanCloseDiffPct?`(S11이 보일 수 있다), 비영업일 시작의 달력 걷기가 들어갔다([이력](history.md)).

**M6 S10 완료(2026-11-06, 운영):** `docs/m6/runbook.md`와 `ops/`(plist 틀, `install.sh`, `canary.sh`, 설정 예시, 시험)가 있다. **막힘은 풀렸다(S9 후속):** `pbl ledger init`이 폴더에서 직접 동작한다. 런북은 S8·S9 후속(장부 생성 순서, 키 갱신의 `stored-restart-required`)에 맞췄다. 서비스 사용자 이름은 `pblsvc`를 제안했다. D3은 설치 첫날 실측(런북 "첫날 실측")으로 확정한다.

**M6 S11 완료(2026-11-06, 계좌 화면, 병합):** 실험실 밖 세 탭(홈, 리밸런스, 기록)이 열렸고 로그인 화면(패스키, Mac의 1회 코드로 등록), 정지 버튼, 목표 변경(재서명), 푸시 구독과 `public/sw.js`가 있다. 코드는 `src/features/account/`, `src/api/gateway.ts`, E2E는 `e2e/account.spec.ts`(가짜 게이트웨이는 `e2e/fixtures/account/`, 응답은 `api/examples` JSON). 실험실은 로그인 없이 열리고 게이트웨이를 부르지 않는다. 읽기 전용이라 주문·승인·무장 UI와 `/challenge`·`/approve` 요청이 없다. **남은 일:** 소유자 폰 확인(점검표는 [이력](history.md)). 홈 화면 앱의 푸시와 패스키는 WebKit이라 이 시험이 못 본다. **후속(같은 날):** 목표 변경 창은 열 때 `GET /api/v1/target`으로 지금 목표(비중, 상하한, 규칙)를 읽어 채우고 `cooldownHours`는 그대로 보낸다. 대기 중 변경의 내용과 취소가 홈에 있다. 체결 행은 매수·매도와 불리한 쪽이 양수인 부호를 보인다. 테마 스크립트는 `public/theme-init.js`라 게이트웨이 CSP에 막히지 않는다. **남은 부탁:** 목표 POST에 기준 `targetHash`를 실어 게이트웨이가 비교하면(계약 변경) 읽은 뒤 목표가 바뀐 경우를 서버가 막는다. 체결 행에 `symbol`이 없다. **종가 후속(같은 날):** 기록 탭이 체결 행의 `closeDiffPct`와 요약의 `meanCloseDiffPct`를 같은 부호로 보인다(없으면 "종가 전", 요약은 줄을 숨김).
