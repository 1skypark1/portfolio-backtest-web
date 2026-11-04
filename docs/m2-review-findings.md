# M2 검토 지적

`crates/pbl-engine`(커밋 `e0916e3`)에 대한 독립 감사(data-auditor, Fable high, 읽기 전용)의 지적과 처리 상태다. 감사는 CONTRACT §2–§4만 기준으로 삼았고, 골든 32·불변식 31·대조 276건을 다시 돌려 차이 0을 확인했다(대조는 실제 데이터셋을 읽기 전용으로 썼다). 차단 발견은 없다.

| # | 등급 | 지적 | 처리 |
|---|---|---|---|
| S1 | should-fix | 데이터셋 검사가 계약의 필수 필드 목록보다 엄격하다. `generatedAt`, `sourceId`, `sourceLabel`, `seasonallyAdjusted`, `staleDays` 형식, `schemaVersion: 1.0`을 Rust만 거절한다. TS와 Python은 통과시킨다. 공개 배포 모드에서 사용자가 만든 `dataset.json`이 Rust(wasm)에서만 거절된다 | 처리함. 표시용 메타 필드를 선택으로 바꾸고(`schemaVersion` 1·1.0만 허용), 대조 케이스 12개를 더해 Rust와 Python의 분류를 고정했다(대조는 288건). Python은 `schemaVersion: true`도 거절하게 고쳤다 |
| O1 | optional | 리밸런싱(④) 뒤 평가액이 0 이하이면 `total_loss`가 아니라 `non_finite_result`로 끝난다. 종료일에 따라 사유가 갈린다. TS도 같은 구조다 | **보류.** ④ 뒤 평가액이 0 이하가 되는 입력은 재투자 OFF에서 분배 수익률이 −1에 가까울 때뿐이다. 바꾸려면 계약 해석 확정 10과 Python 계산기를 함께 고쳐야 한다. 소유자가 필요하다고 보면 별도로 한다 |
| O2 | optional | interval `months` 상한 1e9는 Rust에만 있다 | **보류.** 1e9개월(약 8천만 년)은 실사용 입력이 아니다. 대조 케이스에 큰 값을 넣을 일이 생기면 Python과 함께 맞춘다 |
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
| M-O1 | optional | `distributions.i`의 `3.0`을 Python은 거절하고 Rust는 받는다 | 보류. 파이프라인은 int를 쓰고 JS 원본도 같다. 계약의 "정수" 해석이 갈리므로 Python과 함께 정할 때 처리한다 |
| M-O2 | optional | `types.ts`의 세그먼트 `sourceId`·`sourceLabel`이 필수인데 Rust는 없으면 생략해, 라벨 없는 사용자 데이터셋에서 신뢰도 패널에 "출처 undefined"가 찍힌다 | 미처리. 타입을 선택으로 하고 대체 문구를 둔다 |
| M-O3 | optional | wasm 초기화가 실패하면 클라이언트가 이미 데이터셋을 올린 것으로 표시해 이후 요청이 모두 같은 오류로 거절된다 | 미처리. 로드 실패 응답이면 `loaded`를 되돌린다 |
| M-O4 | optional | TS 기록이 `{"results":{}}`이면 0건 일치로 통과한다 | M-S1과 함께 해결 |
| M-O5 | optional | `wasm-opt`가 PATH에 있을 때만 `-O3`가 적용돼 기계마다 바이너리가 다르다 | 기록만. 수치에는 안전하다 |
| M-O6 | optional | `docs/progress.md`가 M2 이전 상태다 | 병합 전에 덮어쓴다 |

감사가 확인하지 못한 것: 원본 체크아웃의 `check`·`check:data`, 입력 지연 수치, Worker의 실제 브라우저 동작, 장시간 반복 실행 시 wasm 메모리, CI 변경, `cargo deny`. rolling·drawdown·weights 시계열은 대조 프로토콜에 없어 길이와 마지막 값만 wasm과 native를 비교했다.
