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
