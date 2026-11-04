# M2 검토 지적

`crates/pbl-engine`(커밋 `e0916e3`)에 대한 독립 감사(data-auditor, Fable high, 읽기 전용)의 지적과 처리 상태다. 감사는 CONTRACT §2–§4만 기준으로 삼았고, 골든 32·불변식 31·대조 276건을 다시 돌려 차이 0을 확인했다(대조는 실제 데이터셋을 읽기 전용으로 썼다). 차단 발견은 없다.

| # | 등급 | 지적 | 처리 |
|---|---|---|---|
| S1 | should-fix | 데이터셋 검사가 계약의 필수 필드 목록보다 엄격하다. `generatedAt`, `sourceId`, `sourceLabel`, `seasonallyAdjusted`, `staleDays` 형식, `schemaVersion: 1.0`을 Rust만 거절한다. TS와 Python은 통과시킨다. 공개 배포 모드에서 사용자가 만든 `dataset.json`이 Rust(wasm)에서만 거절된다 | 미처리. 계약을 따라 이 필드를 선택으로 바꾸고, 대조 케이스 변형으로 세 구현의 분류를 고정한다 |
| O1 | optional | 리밸런싱(④) 뒤 평가액이 0 이하이면 `total_loss`가 아니라 `non_finite_result`로 끝난다. 종료일에 따라 사유가 갈린다. TS도 같은 구조다 | 미처리. ④ 뒤 `total <= 0`을 `total_loss`로 잡을지 결정한다(계약 한 줄 추가가 따른다) |
| O2 | optional | interval `months` 상한 1e9는 Rust에만 있다 | 미처리. 세 구현이 같은 상한을 갖게 한다 |
| O3 | optional | README의 XIRR 하한 설명이 코드와 다르다. 코드는 하한에 닿지 않고 −1은 `exp_m1`의 결과다 | 미처리. 문장 수정 |
| O4 | optional | serde가 `null`을 f64 NaN으로 읽는 성질에 의존한다. 지금은 모든 경로가 유한성 검사에 걸린다 | 미처리. `types.rs` 머리 주석과 테스트 설명에 적는다 |
| O5 | optional | `non_finite_result` 검사 목록에 `rolling.volatility`, `correlation.matrix`, `reliability.byLevel`이 없다. 분산 곱이 언더플로하면 상관이 null로 나간다 | 미처리. 분산 곱이 0이거나 비유한이면 `None` |

## 감사가 확인하지 못한 것

- `cargo deny`(도구 없음), `check`·`check:data` 전체(원본 체크아웃 전용).
- Rolling, `PeriodReturn.partial`, MDD 동률 규칙은 독립 계산기가 없어 TS와 같다는 것만 확인했다.
- `tests/invariants.rs` 31개 식을 `invariants.md`와 한 줄씩 대조하지 않았다. 아주 긴 `dates`의 메모리와 시간은 재지 않았다.
