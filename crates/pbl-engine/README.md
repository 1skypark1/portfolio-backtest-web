# pbl-engine

백테스트 엔진의 Rust 구현이다. [docs/CONTRACT.md](../../docs/CONTRACT.md) §2~§4(해석 확정 1~11 포함)에서 새로 작성했고, TS 엔진을 옮겨 적은 것이 아니다. `crates/pbl-wasm`이 이 크레이트를 감싸 브라우저 Worker에서 돌리고, TS 엔진(`src/engine/*.ts`)은 M2에서 제거했다([ROADMAP](../../docs/ROADMAP.md)).

- 의존성: `serde`(derive), `serde_json`(`preserve_order`, `float_roundtrip`)뿐이다. `unsafe` 금지(`#![forbid(unsafe_code)]`), 입력이 틀려도 패닉하지 않고 실패(`BacktestFailure`)를 돌려준다. 시계·시간대·`Date`는 쓰지 않는다(날짜는 문자열과 UTC 일수).
- 결과에 `NaN`·무한대가 나오면 부분 결과 대신 `non_finite_result`로 실패한다. `null`을 0으로 바꾸지 않는다(내부에서는 `NaN`으로 표시하고, 분석 구간에 있으면 계산 전에 `null_gap`으로 거절한다).

## 구성

| 파일 | 역할 |
|---|---|
| `src/types.rs` | serde 타입. `camelCase` JSON 키는 `src/engine/types.ts`와 같다. `Dataset`, `Portfolio`, `BacktestOptions`, `RebalanceRule`, `BacktestResult`, `BacktestFailure`, `CompareResult`, 경고·실패 사유. 순서가 의미를 갖는 객체(`weights`, `contributionUsd`, `byLevel`)는 `OrderedMap` |
| `src/dataset.rs` | `PreparedDataset`: CONTRACT "데이터셋 검사"를 한 번 하고 읽기 전용으로 둔다. 같은 인스턴스로 몇 번이든 실행·비교할 수 있다 |
| `src/calendar.rs` | 날짜 문자열 검사, UTC 일수, 달 인덱스, 이진 탐색 |
| `src/simulate.rs` | 일별 루프 ① 수익률 ② 분배 ③ 납입 ④ 리밸런싱 ⑤ 기록. 엔진 단위(명목, `fxApplied`는 시작일 환율 달러)로 돌리고 나갈 때 그날의 표시 계수(`cpi_시작/cpi_t`)를 곱한다 |
| `src/rebalance.rs` | 비용과 세금을 방정식 안에서 푼 거래 후 평가액. 밴드 판정, 날짜 규칙, 거래 후 비중, 부족분 납입은 `pbl-core`에 있다 |
| `src/metrics.rs` | CAGR, 변동성, MDD, Sharpe·Sortino·Calmar, XIRR, 기간 수익률, Rolling, 상관계수, 신뢰도 |
| `src/engine.rs` | `run_backtest`, `compare_backtests`, 옵션·비중·규칙·구간·null·CPI 검사와 실패 사유 |
| `src/bin/run_cases.rs` | 대조 케이스 실행기(`npm run check:data`가 release로 돌린다). 제거한 `scripts/run_engine_cases.ts`와 같은 명령줄·출력 |
| `tests/golden.rs` | 손계산 골든 벡터 32개와 `expectedFailure` 규칙 |
| `tests/invariants.rs` | 불변식 31개 × 케이스 152건과 coverage |
| `tests/realdata.rs` | 실제 데이터 검사. 데이터가 없으면 건너뛰었다고 크게 출력한다 |
| `tests/internals.rs` | TS 엔진 시절 `xirr`, `computeDrawdown`, `solvePostTradeValue` 테스트를 옮긴 것(무작위 상태 2000건, XIRR 4000건 포함) |
| `tests/result_meta.rs` | `BacktestResult::meta()`가 날짜·일별 시계열(`DAILY_SERIES`)을 뺀 나머지와 키 순서까지 같은지, null 숫자(NaN) 읽기 |
| `tests/ts_shape.rs` | TS 결과 타입과 맞대는 결과 모양 표본 `src/engine/resultShape.generated.ts`가 최신인지(갱신: `PBL_UPDATE_SHAPE=1 cargo test -p pbl-engine --test ts_shape`) |
| `tests/single_equals_run.rs` | 한 건짜리 `compare_backtests`가 `run_backtest`와 완전히 같은지(불변식 케이스 208건과 읽히는 골든 벡터 68건) |
| `tests/summary_equals_run.rs` | 탐색 요약(`evaluate_summary`)이 `run_backtest`와 비트까지 같은지, 거절도 같은지(위와 같은 사례) |

### API

```rust
let prepared = PreparedDataset::from_json_str(&text)?;            // 또는 from_value, from_dataset
let outcome = run_backtest(&prepared, &portfolio, &options);       // BacktestOutcome::{Ok(Box<BacktestResult>), Failure}
let compared = compare_backtests(&prepared, &portfolios, &options); // CompareResult
```

일별 시계열은 `Vec<f64>`로 두고, 이름 목록 `DAILY_SERIES`(`value`, `twr`, `drawdown`, `dailyReturns`, `weights`(일자 우선 평면 배열), `cashWeight`)가 유일한 원천이다. `BacktestResult::daily_series(이름)`으로 슬라이스를 꺼낸다. `crates/pbl-wasm`은 이 슬라이스를 `Float64Array`로 JSON 없이 넘기고(TS는 목록을 wasm의 `dailySeriesKeys()`에서 받는다), 나머지는 `BacktestResult::meta()`(날짜와 이 시계열을 뺀 직렬화)로 JSON에 싣는다. `tests/ts_shape.rs`는 결과 모양 표본 `src/engine/resultShape.generated.ts`를 쓰고(`PBL_UPDATE_SHAPE=1`로 갱신), TS가 `satisfies`로 `types.ts`와 맞대어 본다. `serde_json::to_value(&outcome)`는 TS 엔진이 내던 모양과 같다(실패·성공 모두 `status`로 구분).

`Portfolio::weights`의 키 순서가 모든 자산별 배열의 순서를 정한다. JSON에서 읽을 때 `OrderedMap`이 순서를 지킨다.
`BacktestOptions`의 금액·비용 숫자와 `Portfolio::weights`의 값은 JSON `null`을 `NaN`으로 읽는다(`JSON.stringify`가 NaN·무한대를 `null`로 쓰므로, 요청이 파싱 오류가 되지 않고 `invalid_options`·`invalid_weights`로 돌아오게 한다). `PreparedDataset::from_json_str`/`from_value`는 틀린 `schemaVersion`을 필드 누락보다 먼저 알린다. `schemaVersion`은 숫자 1이면 `1.0`으로 써도 된다. `generatedAt`, `sourceId`, `sourceLabel`, `seasonallyAdjusted`, `note`, `staleDays`는 표시용 메타데이터라 없거나 형식이 달라도 숫자가 유효한 데이터셋을 거절하지 않는다(계약의 필수 필드 목록을 따른다). 세그먼트의 `level`·`start`·`end`는 그대로 필수다.
`RebalanceRule`의 `period`·`policy`와 옵션의 `data_mode`·`fx_mode`는 문자열이다. 알 수 없는 값이 파싱 오류가 되지 않고 `invalid_rule`·`invalid_options`로 돌아오게 하려는 것이다.

## 실행

```bash
. "$HOME/.cargo/env"
cargo test --locked -p pbl-engine                    # 단위 30, 골든 9, 불변식 36, internals 8, result_meta 2, ts_shape 1, single_equals_run 2, 실제 데이터 1(바이너리 하니스)
cargo fmt --all --check && cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
```

대조 케이스 실행(원본 체크아웃에서만 실제 데이터가 있다. `npm run check:data`가 첫 줄과 마지막 줄을 한 번에 돌린다):

```bash
cargo run --release --locked -p pbl-engine --bin run_cases -- \
  [--cases data/verification/engine_cases.json] [--out data/verification/engine_output_rust.json] [--data public/data/dataset.json]
# 같은 케이스의 파이썬 독립 계산기 출력과 대조(옵션은 scripts/verify_engine.py 머리말):
.venv/bin/python scripts/verify_engine.py --compare   # 기본값이 engine_output_rust.json, 라벨 rust
```

`tests/realdata.rs`는 `harness = false`라 `cargo test`가 stdout을 그대로 보여 준다. `public/data/dataset.json`이 없으면 `REAL-DATA TESTS SKIPPED`를 큰 글씨로 찍고 0으로 끝난다(`PBL_REQUIRE_REAL_DATA=1`이면 실패). 데이터가 있으면 전 구간 4자산 실행, 복합 밴드 실행, 빈 대조는 실패한다는 자기 점검을 돌린다. 동결된 TS 출력과의 대조는 `PBL_RECONCILE_TS=1`일 때만 돌고, 아니면 `NOT REQUESTED`를 찍는다(통과도 건너뜀도 아니다). 그 기록(`data/verification/engine_output_ts.json`)은 2026-11-05의 TS 엔진 출력이고 TS 엔진이 없어 다시 만들 수 없으므로, 재표명이나 케이스 id 변경 뒤에는 어긋날 수 있어 `check`에 넣지 않았다. 대조가 0건이면 실패한다. 상시 대조는 파이썬 독립 계산기(`verify_engine.py --compare`)다. 경로는 `PBL_REAL_DATASET`, `PBL_REAL_TS_OUTPUT`으로 바꾼다.
워크트리 결과는 데이터·엔진 변경의 근거가 되지 못한다(AGENTS.md 게이트). 근거는 원본 체크아웃에서 `check`와 `check:data`로 만든다.

## 결과

(이 워크트리에서, 2026-11-05)

- 골든 32개: 차이 0(`expectedFailure` 사용 없음). 불변식 31개 × 152건: 위반 0, 관측 최대 오차는 `INV-03` 2.1e-11, `INV-14` 2.4e-12, `INV-24` 2.9e-12, 나머지 1e-13 아래. coverage 하한(적용 케이스 수, 일정 허용일 540, 이탈 판정 291 등)은 `vectors/invariants/README.md`의 수치와 같다.
- 대조 288건(처음 276건에 메타데이터·`schemaVersion` 변형 12건을 더했다): 실제 데이터셋을 읽기 전용으로 써서 확인했다(원본 체크아웃의 `public/data/dataset.json`). Rust 출력은 파이썬 독립 계산기와 `verify_engine.py --compare`의 필드 규칙에서 차이 0. 고정된 TS 출력은 처음 276건만 갖고 있어 그 276건에서 차이 0이다(`tests/realdata.rs`는 TS 기록에 있는 케이스만 비교한다). 공식 근거는 원본 체크아웃에서 `check:data`와 함께 다시 만든다.
- 전체 구간 4종목 한 번(2000-01-03~2026-11-03, 6,750거래일, 분기 리밸런싱 107건, 세금 22%, 월 납입): release 중앙값 1.5ms, debug 7ms. 케이스 전체(처음 276건 기준)가 0.4초다.

## TS consulted for

(여기 적힌 TS 파일은 M2에서 지웠다. git 이력에 있다.)

계약만으로 정해지지 않아 `src/engine/*.ts`를 읽은 곳이다. 아래에 없는 파일·함수(`simulate.ts`, `rebalance.ts`, `computeMetrics`, `computeCorrelation`, `computeReliability`)는 읽지 않았다.

| 파일 | 읽은 이유 |
|---|---|
| `src/engine/types.ts` | 결과·옵션의 필드 이름과 모양(JSON 키), 실패 사유와 경고 코드 목록 |
| `src/engine/index.ts` 전체 | 한국어 `message` 문구, 실패 판정의 순서(데이터셋 → 옵션 → 비중·자산·규칙 → 구간 → null 구간 → 초기금 0의 빈 구간 → CPI → 루프의 전액 손실 → 유한성), 옵션·규칙 검사 항목, `compareBacktests`의 처리(비중 오류는 공통 시작일에서 빼고, `actualOnly`는 포트폴리오별로 거절, 경고 중복 제거), `non_finite_result`가 검사하는 필드 목록 |
| `src/engine/prepare.ts` 전체 | 데이터셋 검사의 문구와 순서, CPI 달 분류(정확·빠진 달·최신월 이후·첫 달 이전)와 경고에 적는 달 |
| `src/engine/metrics.ts`의 `computeDrawdown`, `xirr` 앞부분 | MDD 동률 처리(첫 고점·첫 저점)와 회복 기준(`>=`), XIRR의 탐색 상한과 지수 축소 방식 |
| `src/engine/metrics.ts`의 `computePeriodReturns`, `computeRolling` | CONTRACT가 정하지 않은 `partial` 표시와 Rolling 표본 규칙(아래 "계약 모호함") |
| `src/engine/__tests__/golden.test.ts`, `invariants.test.ts` | 러너 이식(지시 사항). `invariants.test.ts`는 `generateSuite()`를 이식하지 않았다 |
| `scripts/run_engine_cases.ts` | 대조 출력 프로토콜(`toProtocol`)과 명령줄, 변형(mutation) 적용 방식 |

계약 문장의 독립 진술로 `scripts/verify_engine.py`(파이썬 계산기)의 `period_returns`, `drawdown_stats`, `monthly_correlation`, `reliability_by_level`, `xirr`, `options_error`·`rule_error`·`actual_history_error`, 비교 함수도 읽었다. 이 파일은 `src/engine`을 보지 않고 쓴 것이다.

## 계약 모호함과 정한 읽기

| 곳 | 읽기 |
|---|---|
| §4 `partial` 정책의 거래 후 비중, 해석 확정 11 | 이탈 자산은 목표, 나머지는 실행일 비중에 비례(비중 기준, `V'`와 무관). 거래 후 평가액은 그 비중 벡터로 방정식을 풀어 구한다. 불변식 INV-05의 정의가 이 읽기를 고정한다(골든 README "해석이 갈릴 수 있는 곳" 4번과 같은 쟁점) |
| §4 지표 `PeriodReturn.partial` | 정의가 없다. 첫 기간은 시작(첫 자금)일이 그 달·해 안에 있으면 부분, 마지막 기간은 데이터셋 달력으로 마지막 거래일이 아니면(데이터 끝 포함) 부분. TS 구현을 따랐다 |
| §4 Rolling "월말 표본" | 창(756·1260일) 안의 수익률 수가 찰 때부터, 데이터셋 달력 기준 월의 마지막 거래일에서만 표본을 낸다. 구간 끝이 월말이 아니면 마지막 행은 표본이 아니다. TS 구현을 따랐다 |
| §4 MDD | 동률이면 첫 고점·첫 저점의 날짜, 회복은 지수가 고점 이상으로 돌아온 첫 날. 낙폭이 없으면 고점과 저점이 첫 자금일이고 회복일은 null |
| §4 Calmar, Sortino | `mdd = 0`이면 Calmar는 null, 하방이 없으면 Sortino는 null |
| 해석 확정 7 초기금 0, 첫 납입 전 행 | 비중은 목표 비중으로 둔다(INV-06이 모든 행에서 비중 합 1을 요구한다). 평가액·수익률은 0, TWR은 평평하다 |
| 해석 확정 1 `real`의 자산별 `contributionUsd` | 자산 손익은 보유 평가액이 물가 때문에 줄어든 몫을 포함한 표시 단위 변화(`h·((1+수익률)·d_t − d_{t−1})`)다. 그래야 항등식 INV-01이 `real`에서도 성립한다. 현금 손익도 같다 |
| 해석 확정 3 `fxApplied`의 분배 원가 | 분배 `y`는 자산 비율이라 환율로 바꾸지 않는다. 원가·이익은 엔진 단위(원화 기준)로 쌓는다 |
| §4 이벤트의 `preValue` | 같은 날 납입이 있으면 납입 뒤의 평가액이다(순서 ①②③④) |
| XIRR의 −1 | 탐색 하한(`l = −2²⁴`)에는 닿을 수 없다. −1은 하한이 아니라 `exp_m1`에서 나온다: 근 `l = ln(1 + 수익률)`이 약 −700보다 아래이면 `1 + 수익률`이 double의 최솟값 아래로 내려가 `exp_m1(l)`이 −1이 된다. Rust, 파이썬 계산기, 옛 TS 엔진이 같은 값을 낸다 |

## 알려진 한계

- `cargo deny`는 이 환경에 설치되어 있지 않아 돌리지 못했다. `cargo metadata`로 본 라이선스는 전부 MIT·Apache-2.0·BSL-1.0 OR Apache-2.0(ryu)·Unlicense OR MIT(memchr)·`(MIT OR Apache-2.0) AND Unicode-3.0`(unicode-ident)이고 와일드카드 의존은 없다. 지금은 CI의 `linux` 검사(`ci.yml`)가 돌린다.
- `PeriodReturn.partial`과 Rolling은 독립 계산기와 대조되지 않는다(`verify_engine.py` 프로토콜에 없다). 불변식도 자기 자신과의 일관성과 유한성만 본다.
- Worker 연동과 UI는 `crates/pbl-wasm`과 `src/engine-client`의 일이다. 날짜는 `Vec<String>`으로 나가 메타 JSON에 실린다(typed array 접근자는 숫자 시계열만).
- `tests/realdata.rs`의 TS 출력 대조는 `data/verification/engine_output_ts.json`이 있을 때만 돈다. TS 엔진과 `scripts/run_engine_cases.ts`를 지웠으므로 그 파일은 더 만들 수 없는 고정된 기록이다.
- 실제 데이터 대조는 워크트리에서 읽기 전용 확인만 했다. 완료 근거는 원본 체크아웃의 `check`, `check:data`와 새 컨텍스트 검토가 필요하다.
