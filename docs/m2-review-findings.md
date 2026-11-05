# M2 검토 지적

`crates/pbl-engine`(커밋 `e0916e3`)에 대한 독립 감사(data-auditor, Fable high, 읽기 전용)의 지적과 처리 상태다. 감사는 CONTRACT §2–§4만 기준으로 삼았고, 골든 32·불변식 31·대조 276건을 다시 돌려 차이 0을 확인했다(대조는 실제 데이터셋을 읽기 전용으로 썼다). 차단 발견은 없다.

| # | 등급 | 지적 | 처리 |
|---|---|---|---|
| S1 | should-fix | 데이터셋 검사가 계약의 필수 필드 목록보다 엄격하다. `generatedAt`, `sourceId`, `sourceLabel`, `seasonallyAdjusted`, `staleDays` 형식, `schemaVersion: 1.0`을 Rust만 거절한다. TS와 Python은 통과시킨다. 공개 배포 모드에서 사용자가 만든 `dataset.json`이 Rust(wasm)에서만 거절된다 | 처리함. 표시용 메타 필드를 선택으로 바꾸고(`schemaVersion` 1·1.0만 허용), 대조 케이스 12개를 더해 Rust와 Python의 분류를 고정했다(대조는 288건). Python은 `schemaVersion: true`도 거절하게 고쳤다 |
| O1 | optional | 리밸런싱(④) 뒤 평가액이 0 이하이면 `total_loss`가 아니라 `non_finite_result`로 끝난다. 종료일에 따라 사유가 갈린다. TS도 같은 구조다 | 처리함(M2 잔여). 재현: 재투자 OFF에서 −99% 분배로 음수 현금이 큰 날 월말 복원에 비용 50%를 주면 ④ 뒤 평가액이 0 이하가 된다. 종료일이 그날이면 `non_finite_result`, 그 뒤면 다음 날 `total_loss`였다. 이제 둘 다 같은 날의 `total_loss`다(해석 확정 10, Rust `simulate.rs`, Python). 대조 케이스 `after_rebalance_nothing_left_ends_on_the_day`·`..._ends_later`가 옛 Rust를 잡는 것을 확인했다(옛 Rust는 앞 케이스에서 `non_finite_result`로 갈린다) |
| O2 | optional | interval `months` 상한 1e9는 Rust에만 있다 | 처리함(M2 잔여). 상한을 계약에 적었다(1 이상 1e9 미만의 정수). Python도 같은 상한으로 `invalid_rule`을 낸다. 대조 케이스 `rule_interval_at_the_limit`·`rule_interval_below_the_limit` |
| O3 | optional | README의 XIRR 하한 설명이 코드와 다르다. 코드는 하한에 닿지 않고 −1은 `exp_m1`의 결과다 | 처리함 |
| O4 | optional | serde가 `null`을 f64 NaN으로 읽는 성질에 의존한다. 지금은 모든 경로가 유한성 검사에 걸린다 | 처리함. `types.rs` 머리 주석 |
| O5 | optional | `non_finite_result` 검사 목록에 `rolling.volatility`, `correlation.matrix`, `reliability.byLevel`이 없다. 분산 곱이 언더플로하면 상관이 null로 나간다 | 처리함. 분산 곱이 양의 유한수가 아니면 `None`(단위 테스트) |

## 감사가 확인하지 못한 것

- `cargo deny`(도구 없음), `check`·`check:data` 전체(원본 체크아웃 전용).
- Rolling, `PeriodReturn.partial`, MDD 동률 규칙은 독립 계산기가 없어 TS와 같다는 것만 확인했다.
- `tests/invariants.rs` 31개 식을 `invariants.md`와 한 줄씩 대조하지 않았다. 아주 긴 `dates`의 메모리와 시간은 재지 않았다.

## 마일스톤 감사: 계산·데이터 경로와 wasm 경계 (Fable high, 범위 `0d78bb3..9b2d9d6`)

결론: 병합 차단 없음. 직접 확인한 것: Rust 288건과 Python 288건 차이 0, 동결 TS 기록과 276건 일치, 새 케이스 12건의 분류가 Rust와 Python에서 같음, 이 커밋에서 직접 빌드한 wasm으로 288건을 돌리면 native와 status·reason 288건이 모두 같고 수치 49,970개 중 67개만 상대 4.7e-15 이하로 다름(wasm32 libm의 exp·ln·powf, `mwr` 최대 23 ulp).

| # | 등급 | 지적 | 처리 |
|---|---|---|---|
| M-S1 | should-fix | `crates/pbl-engine/tests/realdata.rs`의 TS 기록 대조가 `cargo test`(=`check`)에 들어 있고, 기록(`engine_output_ts.json`)은 다시 만들 수 없다. 재표명이나 케이스 id 변경 뒤 `check`가 깨지고 고치려면 `data/` 파일 삭제(승인 항목)뿐이다 | 미처리. `PBL_RECONCILE_TS=1`일 때만 돌린다. 기록용 산출물임을 적는다 |
| M-S2 | should-fix | 출하되는 wasm 바이너리를 케이스 행렬로 돌리는 게이트가 없다(대조는 native만) | 미처리. 실데이터가 있으면 `engine_cases.json`을 wasm으로 돌려 Rust 출력과 허용오차로 비교하는 vitest 하나를 더한다 |
| M-O1 | optional | `distributions.i`의 `3.0`을 Python은 거절하고 Rust는 받는다 | 처리함(M2 잔여). 값이 정수인 수(`3.0`)는 정수다. JSON에는 구분이 없고 `JSON.stringify(3.0)`은 `3`이다. Python이 Rust와 같이 받는다. 소수와 불리언은 둘 다 거절한다(대조 케이스 `dataset_distribution_index_float_whole`·`..._fraction`) |
| M-O2 | optional | `types.ts`의 세그먼트 `sourceId`·`sourceLabel`이 필수인데 Rust는 없으면 생략해, 라벨 없는 사용자 데이터셋에서 신뢰도 패널에 "출처 undefined"가 찍힌다 | 처리함(M3 UI 작업에서 `types.ts`를 선택으로 하고 `sourceLabelOf`가 대체 문구를 낸다, 2026-11-05 확인) |
| M-O3 | optional | wasm 초기화가 실패하면 클라이언트가 이미 데이터셋을 올린 것으로 표시해 이후 요청이 모두 같은 오류로 거절된다 | 미처리. 로드 실패 응답이면 `loaded`를 되돌린다 |
| M-O4 | optional | TS 기록이 `{"results":{}}`이면 0건 일치로 통과한다 | M-S1과 함께 해결 |
| M-O5 | optional | `wasm-opt`가 PATH에 있을 때만 `-O3`가 적용돼 기계마다 바이너리가 다르다 | 기록만. 수치에는 안전하다 |
| M-O6 | optional | `docs/progress.md`가 M2 이전 상태다 | 병합 전에 덮어쓴다 |

감사가 확인하지 못한 것: 원본 체크아웃의 `check`·`check:data`, 입력 지연 수치, Worker의 실제 브라우저 동작, 장시간 반복 실행 시 wasm 메모리, CI 변경, `cargo deny`. rolling·drawdown·weights 시계열은 대조 프로토콜에 없어 길이와 마지막 값만 wasm과 native를 비교했다.

## 마일스톤 검토: UI·빌드·CI·테스트·기록 (Opus high, 범위 `0d78bb3..9b2d9d6`)

직접 돌린 것: `check`의 타입 검사·vitest 538·cargo 통과(실데이터 하니스는 건너뜀), pytest 497(30 건너뜀), 도구 6, 실데이터 vitest 576(2 건너뜀), e2e 32, 빌드 결과물 프로브. 워커 차단은 in-process로 정상 대체됐다.

| # | 등급 | 지적 | 처리 |
|---|---|---|---|
| B1 | **차단** | 첫 화면을 splash로 바꾸면서 `useAppWidth`가 ResizeObserver를 붙이지 못한다(`AppShell.tsx:36-42`, `shell/useAppWidth.ts:10-20`). 800px로 열고 1440px로 넓히면 결과 패널이 마운트되지 않고, 반대로 줄이면 탭이어야 할 패널이 남는다. 새로 고침 전까지 복구되지 않는다. 기존 e2e는 뷰포트를 먼저 정하고 열어서 못 잡는다 | 미처리. appRef div가 항상 마운트되게 하고, "로드 뒤 뷰포트 변경" e2e를 더한다 |
| S1 | should-fix | TS 기록 대조가 `check`에 있다(M-S1과 같다) | 미처리 |
| S2 | should-fix | `verify_engine.py --compare`의 기본값이 죽은 TS 출력이다 | 미처리. 기본값을 `engine_output_rust.json`·`rust`로 |
| S3 | should-fix | wasm을 못 불러오면 "데이터 파일을 믿을 수 없다"고 안내해 멀쩡한 데이터를 다시 만들게 유도한다(`datasetCheck.ts:27-33`, `loadData.ts:104`) | 미처리. 엔진 로드 실패를 별도 상태로 분리한다 |
| S4 | should-fix | `validateDataset`이 try 밖이고 호출부가 거절을 처리하지 않는다. 트랩이 나면 "데이터를 읽는 중" 화면이 영원히 남는다(`App.tsx:21`, `MissingDataScreen.tsx:14`) | 미처리 |
| S5 | should-fix | wasm 트랩 뒤 워커가 교체되지 않는데 화면은 "설정을 바꾸면 다시 계산합니다"라고 안내한다(`wasmEngine.ts:64-75`, `RunStatus.tsx:52`). 클라이언트가 load 성공 여부를 모르고 `loaded`를 표시하는 문제(M-O3)도 같다 | 미처리 |
| S6 | should-fix | `tools/build-wasm.mjs:20`이 `<root>/target`을 하드코딩해, `CARGO_TARGET_DIR`을 쓰면 옛 wasm으로 조용히 글루를 만들 수 있다 | 미처리. `cargo metadata`의 `target_directory`를 쓴다 |
| S7 | should-fix | `PBL_E2E_PORT`가 없으면 `reuseExistingServer: true`라 다른 워크트리의 옛 preview로 통과할 수 있다(`playwright.config.ts`) | 미처리 |
| S8 | should-fix | 기록이 지금과 다르다: progress, ROADMAP(252건, `simulate.ts:285`), 입력 지연 수치가 저장소에 없음, `invariants.md`, CONTRACT §4 API 블록, `crates/pbl-engine/README.md:55` | 소유자 병합 전에 갱신 |
| O1~O7 | optional | CI의 taiki-e 도구 이름과 20분 제한은 실제 CI 실행으로만 확인된다. build-wasm 스탬프가 `pbl_wasm.js`만 본다. wasm-opt 경로는 한 번도 실행되지 않았다. `resultCount`는 미사용이고 pbl-engine의 공개 표면이 넓다. 첫 실행 실패 때 "이전 결과" 문구. `runComparison.test.ts:168`이 `PBL_REAL_DATA_DIR`을 따르지 않는다. `7bfbdbf` 단독으로는 `npm test`가 깨진다(이력 재작성 금지로 기록만) | 일부 처리, 나머지는 기록 |

검토가 확인하지 못한 것: CI 실제 실행, `cargo deny`, 새 클론의 `npm ci`, WebKit(iPad)에서 module worker와 wasm 실행, `check:data`, `perf:e2e` 수치.

## M2 잔여 처리 (2026-11-05, Sonnet high)

- **독립 계산기의 공백 메움.** rolling(3·5년 CAGR·변동성), `PeriodReturn.partial`(연·월), MDD 동률을 계약 문장만으로 `scripts/verify_engine.py`에 새로 썼다. 대조 프로토콜에 `periodPartial`과 `rolling`을 더했다(Rust `run_cases`도 같이 낸다). 계약이 비어 해석이 갈릴 수 있는 곳은 해석 확정 18에 적었다. 처음 대조에서 차이 0이었다(실제 데이터 365건, rolling 표본 70,504개, 월간 `partial` 516개 참, 46,866개 거짓). 해석이 갈린 곳은 없었고, 계약에 없던 규칙(시작일이 달의 첫 거래일이면 `partial`, 종료일이 데이터 끝이면 `partial`, 월말 표본에서 데이터 마지막 행 제외, 회복은 이상)은 Rust가 이미 그렇게 하고 있어 글로 옮겼다. 한계: 같은 작성자가 계약을 읽은 두 번째 해석이라는 점은 그대로고, 첫 윈도의 기준(매수 후 지수)과 다음 행이 없는 종료일의 `partial`은 계약에 없던 선택이다.
- **N1.** in-process 대체 모드는 같은 wasm 모듈을 쓰므로 트랩 뒤에 새 엔진을 만들어도 모듈은 그대로다. wasm-bindgen 글루는 한 번 초기화한 모듈을 다시 만들지 않는다. 그래서 in-process의 비정상 종료는 최종으로 하고(`client.ts`) 이후 요청은 "페이지를 새로 고쳐 주세요"로 거절한다. 워커 모드는 그대로 새 워커로 교체한다.
- **CI.** main의 최신 실행(CI 실행 41959552735, 커밋 `54b0684`, 2026-11-05 03:07Z)이 `Build the wasm engine`·`Check`·`E2E (Playwright)`·`Dependency policy (cargo-deny)`·`Public build`를 포함해 모두 성공했다. 새 단계의 첫 실행 결과 확인은 닫는다.
- **감사 지적(Fable high, `54b0684..94e0d04`: 차단·수정 권장 없음)와 검토(Opus high: 차단 없음)의 처리.** 반영: 계약 18.2에 Rolling CAGR이 매수 비용을 지니지 않는다는 문장, 클라이언트의 첫 in-process 충돌 메시지, 대조의 새 키 비교는 두 쪽이 갖고 있을 때만, 프로토콜 기록, interval 오류 문구. 반영하지 않음: Python이 TWR 지수가 0 이하일 때 분류 없이 TypeError를 내는 경로(이번 수정으로 닿지 않는다. 같은 증상이 다시 나타나면 보강), `rolling.volatility`가 유한성 검사 목록에 없는 것(윈도 표준편차가 비유한이려면 지수가 먼저 비유한이다. O5 처리는 상관계수에 한한다).
