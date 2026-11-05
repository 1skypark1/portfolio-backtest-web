# 손계산 골든 벡터

언어에 독립적인 엔진 테스트 벡터다. M2의 Rust 엔진(`crates/pbl-engine`)이 이 파일들을 통과한다. M1 시점에는 TS 엔진이 같은 파일을 통과했고 그 엔진은 M2에서 제거했다. 기준은 [CONTRACT §2·§4](../../docs/CONTRACT.md)다.

- 기대값은 엔진 출력을 복사한 것이 아니다. CONTRACT의 규칙(계산 규칙, 해석 확정 1–11, 지표)에서 따로 유도했다. 모든 값은 Python `fractions.Fraction`으로 정확 산술한 독립 계산기(엔진 코드를 읽지 않고 CONTRACT 문장만으로 작성, 저장소에 넣지 않음)와 손계산 `derivation`의 두 경로로 맞췄다. 계산기의 한계는 아래 "한계"에 적었다.
- 데이터는 며칠짜리 합성뿐이다. `data/`, `public/data`는 쓰지 않았다.
- 한 케이스는 한 가지 돈 회계 효과를 격리한다(맨 끝의 `identity_all_flows_combined`만 일부러 겹쳤다).
- 러너: [`crates/pbl-engine/tests/golden.rs`](../../crates/pbl-engine/tests/golden.rs). `cargo test -p pbl-engine --test golden`. 새 케이스는 이 디렉터리에 파일을 하나 더하면 자동으로 돈다.

## 파일 형식

파일 하나가 케이스 하나다. 파일 이름은 `<id>.json`이고 `id`와 같다. 형식에 TS 전용 요소는 없다(NaN·Infinity·undefined 없음, 순수 JSON).

| 필드 | 뜻 |
|---|---|
| `id` | 케이스 식별자(파일 이름과 같다, 디렉터리 안에서 유일) |
| `description` | 한 줄 설명: 무엇을 고정하는가 |
| `tags` | 분류 태그(`tax`, `cost`, `fx`, `real`, `failure` 등). 러너는 `m3-<가족>` 태그만 쓴다(아래 "M3 벡터"). 나머지는 사람이 읽는 표지다 |
| `derivation` | 손계산 과정. 문자열 배열, 한 줄이 한 단계. 사람이 따라 계산해 기대값에 도달할 수 있게 쓴다. `≈`는 나누어떨어지지 않는 값의 근삿값 표시다 |
| `dataset` | CONTRACT §3 `Dataset` 전체(스키마 v1). 합성이며 날짜는 평일이다 |
| `portfolio` | `{ id, name, weights, rebalance?, bounds? }` (§4, `bounds`는 M3) |
| `options` | `BacktestOptions` 전체(§4). M3 벡터는 `contributionPolicy`, `taxMode`, `taxDeductionKrw`, `dividendWithholdingPct`를 쓸 수 있다 |
| `expected` | 아래 "기대값 비교" 규칙으로 검증할 필드와 값 |
| `tolerance` | (선택) 필드별 허용오차 |
| `expectedFailure` | (선택) 손계산과 엔진의 알려진 불일치. 어긋나는 경로의 문자열 배열(`["metrics.cagr"]`). 불리언이 아니다. 규칙은 "기대값 비교"의 마지막 항목, 사유는 "불일치" 표. 지금은 없다 |

필드 이름과 열거값(`trigger`, `dateIndex`, `decisionDate`, `warnings[].code`, `reason`, `mddRecoveryDays` 등)은 [`src/engine/types.ts`](../../src/engine/types.ts)를 따른다. CONTRACT §4는 결과 스키마를 `types.ts` 참조로만 둔다. Rust 엔진은 이 이름을 JSON 키로 그대로 내야 한다.

실행은 `runBacktest(dataset, portfolio, options)`이고 `compareBacktests`는 쓰지 않는다. 한 실행에 대한 입출력만 고정한다.

## 기대값 비교

`expected`는 `runBacktest`가 돌려주는 객체(`BacktestResult` 또는 `BacktestFailure`, `src/engine/types.ts`)와 같은 필드 이름·구조를 쓴다. 비교는 다음 규칙을 따른다. Rust 쪽 러너도 같은 규칙을 따른다.

- **부분집합 비교.** `expected`에 적힌 키만 검사한다. 결과에 더 있는 키는 무시한다. 키가 결과에 없으면 불일치다.
- **`status`.** 항상 적는다. `failure`이면 `reason`을 정확히 같아야 한다(문자열 일치). `message`와 `gaps`는 비교하지 않는다(`message`는 한국어 표시 문구).
- **배열.** 길이가 같아야 하고 원소를 순서대로 비교한다. 객체 원소는 위와 같이 부분집합이다. 시계열(`value`, `twr`, `dailyReturns`, `drawdown`, `cashWeight`)은 평범한 숫자 배열이다. `weights`는 일자 우선 평면 배열이다(`weights[d * assetIds.length + a]`).
- **문자열·불리언·`null`.** 정확히 같아야 한다(날짜 `YYYY-MM-DD` 포함). `null`은 `null`만 허용한다(`undefined`나 0이 아니다).
- **`warnings`.** `[{ "code": "zero_capital_days" }]`처럼 `code`만 적는다. 목록 길이가 같아야 하므로 적은 케이스는 경고 전체를 고정한다. `"warnings": []`는 경고가 하나도 없어야 한다는 뜻이다(불필요한 경고를 잡는다). 경고가 정당하게 나오는 케이스에는 적지 않았다.
- **숫자.** `|실제 − 기대| ≤ tol · max(1, |기대|)`. 1 이상의 값은 상대오차, 1 미만은 절대오차다. 기본 `tol = 1e-9`. 기대값이 0이어도 정확히 0일 필요가 없다. 실제 값은 유한해야 한다.
- **`tolerance`.** `{ "default": 1e-9, "metrics.cagr": 1e-8, "rebalances.cost": 1e-12 }`처럼 경로로 지정한다. 경로는 점과 `[i]`로 쓴다(`rebalances[0].cost`). 찾는 순서는 ① 정확한 경로 ② 인덱스를 뺀 경로(`rebalances.cost`) ③ `default` ④ 1e-9다. 지금 케이스는 모두 기본값이다.
- **`expectedFailure`.** 손계산과 엔진이 어긋난다고 확인된 케이스다. 값은 어긋나는 경로의 배열이다(`["metrics.cagr"]`, `["rebalances[0].cost", "finalValue"]`). 경로는 `tolerance`와 같은 문법이고, 한 불일치의 경로는 실패한 가장 안쪽 비교의 경로다. 숫자·문자열·불리언·`null` 값은 그 값의 경로(`value[2]`, `metrics.mddPeakDate`), 배열 길이가 다르거나 배열이 아니면 그 배열의 경로, 결과에 키가 없으면 그 키의 경로(`rebalances[0].tax`), `status`가 다르면 `status`다. 러너는 케이스를 끝까지 비교해 불일치 경로의 집합을 모은다(개수 제한 없음). **그 집합이 목록과 정확히 같을 때만 통과한다.** 목록에 없는 경로가 어긋나면 실패한다(문서화된 불일치에 가려진 회귀). 목록에 있는데 일치해 버린 경로가 있으면 실패한다(그 경로를 목록에서 지운다). 목록이 비었거나 불리언이면 형식 오류다. 통과한 케이스의 불일치는 `console.warn`으로 따로 보고한다. 플래그가 없는 케이스는 불일치가 하나라도 있으면 실패한다. Rust 러너도 같은 규칙을 따른다. 현재 플래그가 있는 케이스가 없어서 규칙은 `golden.test.ts`의 합성 케이스(목록과 일치, 목록 밖 불일치, 불일치 소멸)로 시험한다.

돈 필드의 단위는 CONTRACT 해석 확정 1을 따른다(`fxApplied`면 시작일 환율의 달러, `real`이면 시작일 물가 기준, 각 금액은 발생일의 환율·CPI로 환산).

**돈 항등식 필드.** `fxMode = none`이고 `real = false`인 성공 케이스는 `invested`, `contributionUsd`, `contributionCash`를 `expected`에 적는다(`finalValue = invested − totalCost − totalTax + Σ contributionUsd + contributionCash`). `contributionUsd[a]`는 자산 a의 시장 손익의 합, 곧 전일 종가 보유 × 그날 수익률의 합이다. 비용과 세금은 자산 손익에 넣지 않고 `totalCost`·`totalTax`에만 있다. 재투자 ON의 분배금은 총수익률 안에 들어 있다. `contributionCash`는 현금 보유가 없으면 0이다. 값은 `derivation`의 한 줄로 유도했다. `fxApplied`·`real` 케이스는 자산별 값이 단위 환산에 걸려 있어 일부만 고정했다(아래 "다루지 않는 영역").

## 케이스 목록

대상은 돈 회계 버그다. "잡으려는 버그"는 그 케이스가 어긋나게 만드는 구현 오류다. 아래 "민감도"에서 실제로 그런 오류를 엔진에 넣어 확인했다.

| id | 시나리오 | 잡으려는 돈 회계 버그 |
|---|---|---|
| `buy_and_hold_no_cost` | 무비용 매수후보유, rf 반영 | 평가액·TWR 지수·일간수익률 연결 오류, MDD 저점·회복일·회복 일수, CAGR(365.25)과 MWR(365)의 일수 혼동, Sharpe/Sortino에서 rf 누락, 월간·연간 수익률 기준, 자산별 손익 합 |
| `start_purchase_cost` | 시작일 매수 비용(해석 확정 2) | 순매수액을 `초기금/(1+c)` 대신 `초기금·(1−c)`로 계산, 매수 비용이 TWR 지수·`twrEnd`에서 빠짐, 일간수익률·변동성에 비용이 섞임, 매수가 거래 횟수에 셈, 첫 기간 수익률의 기준 지수, MWR의 시작 현금흐름 |
| `calendar_rebalance_cost_fixed_point` | 월간 달력 리밸런싱 + 수수료·슬리피지, 매도 2·매수 1 | `V′ = V − c·Σ|w_iV′ − h_i|` 방정식을 근사(1차)로 풀거나 사전 평가액 기준으로 비용을 매김, 비용을 낸 뒤 비중이 목표에서 벗어남, `totalCost`에 이벤트 비용 누락 |
| `calendar_zero_turnover_no_event` | 체결액 0인 점검일 | 체결이 없는 점검을 이벤트로 세거나 비용을 매김(해석 확정 8) |
| `tax_average_cost_lots` | 20% 세금, 매도→재매수→매도(로트 2개) | 평균단가 대신 선입선출·최근 로트 원가 사용, 매도 시 원가를 비례 차감하지 않음, 매수 시 원가 누적 누락, 세금을 방정식 밖(사후)에서 계산 |
| `tax_loss_sale_no_offset` | 이익 매도 + 손실 매도 + 매수 | 손실 매도를 음의 세금으로 처리, 같은 날 자산 간 이익·손실 상계 |
| `band_full_decide_t_execute_t1` | 밴드 full, 판정 t · 실행 t+1 | 같은 날 실행(미래정보), 판정일의 이탈이 실행일 비중에서 사라졌다고 취소, 실행일 대신 판정일 비중으로 체결액 계산, 이벤트의 판정·실행 날짜 |
| `band_partial_proportional_remainder` | 밴드 partial | 이탈 자산 목록을 실행일에 다시 정함, 차액을 목표 비중(대신 평가액 비례)으로 나눔 |
| `composite_month_end_overlaps_restore_day` | composite, 월말 판정의 실행일이 7월 첫 거래일 | 겹친 날 2건 실행, 겹칠 때 partial 정책이 이김(전체 복원이 이겨야 함) |
| `composite_month_end_band_partial` | composite 월말 판정 → 다음 거래일 partial | 월 중간 이탈로 판정, 복원일이 아닌 달의 복원, 판정일 기록 |
| `distribution_reinvest_on_price_flat_no_tax` | 재투자 ON, 가격 그대로 분배금만(해석 확정 3) | 재투자된 분배금을 원가에 더하지 않아 분배금이 차익으로 과세됨 |
| `distribution_reinvest_on_price_gain_tax` | 재투자 ON + 가격 상승 | 원가 가산 누락·이중 가산, 분배금 몫의 과세 |
| `distribution_reinvest_off_cash_swept` | 재투자 OFF, 현금 편입 | 분배금 현금의 합계 누락, 현금 비중, 원가를 줄이거나 늘림, 현금 편입 후 방정식 |
| `contribution_cost_daily_return` | 납입 비용의 일간수익률(해석 확정 9) | 비용을 전일 평가액으로 나눔(−100% 아래·TWR이 초기금에 의존), 납입 순매수 `F/(1+c)`, `invested`·`totalCost` 합산, 항등식 |
| `fx_applied_money_units` | fxApplied 금액 단위(해석 확정 1) | 납입을 환산하지 않음(`C·fx_t/fx_0`), 돈 필드를 원화 또는 발생일 환율로 표시, 지표와 금액의 단위 불일치, 항등식 |
| `fx_applied_tax_krw_gain_usd_flat` | 달러 차익 0, 환차익 과세(해석 확정 4) | 세금을 달러 원가·차익으로 계산 |
| `fx_applied_tax_usd_gain_krw_loss` | 달러 차익, 원화 손실 비과세 | 같은 버그의 반대 방향 |
| `real_money_deflated_at_event_date` | real, 납입과 시작일 물가 환산(해석 확정 1) | 금액을 종료일 CPI로 일괄 환산, 납입을 디플레이트하지 않음, 일간수익률 `cpi_{t−1}/cpi_t` 누락, 항등식 |
| `real_tax_on_nominal_gain` | real, 세금은 명목 차익(해석 확정 4) | 실질 차익에 세금을 매김, 세금·이벤트 금액을 발생일 CPI로 환산하지 않음 |
| `zero_initial_contributions_only` | 초기금 0(해석 확정 7) | 첫 납입일(과 그 전)의 수익률 적용, CAGR의 달력일을 요청 시작일부터 셈, 납입 비용 누락 |
| `partial_loss_one_asset_ok` | 자산 하나 −100%(해석 확정 10) | 일부 자산의 전액 손실을 `total_loss`로 거절, 비중·MDD·Sharpe |
| `identity_all_flows_combined` | 비용·세금·납입·분배·리밸런싱을 겹친 항등식 | `finalValue = invested − totalCost − totalTax + Σ contributionUsd + contributionCash`가 깨지는 모든 이중·누락 회계 |
| `actual_only_starts_at_latest_actual_from` | actualOnly 공통 시작일 | 대체 수익률 구간의 사용, 시작일 이동, 신뢰도 비율 |
| `fail_invalid_options_date_not_on_calendar` | 달력에 없는 날 | 2023-02-30을 휴장일로 취급해 조정 |
| `fail_invalid_options_nothing_invested` | 초기금·납입 모두 0 | 빈 포트폴리오가 결과를 냄 |
| `fail_invalid_options_negative_amount` | 음수 초기금 | 음수 금액이 통과 |
| `fail_invalid_dataset_return_below_minus_one` | 수익률 < −1 | 불가능한 수익률이 통과 |
| `fail_invalid_dataset_dates_not_ascending` | 날짜 순서(어느 검사가 걸렸는지는 구별되지 않는다, 아래 "한계") | 정렬 안 된 달력이 통과(이진 탐색 전제) |
| `fail_empty_range_single_trading_day` | 거래일 하나 | 수익률 없는 구간이 결과를 냄(해석 확정 11) |
| `fail_no_actual_data_actual_from_null` | actualOnly, `actualFrom` null(세그먼트는 전 구간 SYNTHETIC) | 실제 이력이 없는 자산이 대체 수익률로 계산됨 |
| `fail_total_loss_all_assets` | 평가액 0(해석 확정 10) | 0/0 수익률 뒤로 계산을 이어 가거나 마지막 날이라고 통과 |
| `fail_non_finite_result_cagr_overflow` | 달력일 2일에 twrEnd 48.85의 CAGR(10^308.43)만 넘침. 일간수익률 2개라 변동성·Sharpe는 유한하고, MWR(10^308.22)은 간신히 표현된다 | 부분 결과 또는 Infinity를 돌려줌 |

실패 케이스는 `reason` 정확 일치만 본다.

## M3 벡터 (태그 `m3-*`)

종목별 상하한, 부족분 우선 납입, 한국 세제([CONTRACT §4 "M3 타입"](../../docs/CONTRACT.md), 해석 확정 12-17)의 골든 38개다. 위의 32개와 같은 형식이고 같은 비교 규칙을 따른다. 태그 `m3-<가족>`이 가족을 정한다. 기존 테스트 `every_golden_vector_matches`는 `m3-` 태그가 없는 벡터만 돌고, 가족마다 테스트가 따로 있어 아직 구현되지 않은 규칙이 다른 가족을 가리지 않는다.

| 가족(태그) | 테스트 | 벡터 수 | 규칙 |
|---|---|---|---|
| `m3-bounds` | `m3_bounds_goldens_match` | 12 | 판정의 쪽별 임계, `invalid_bounds` (M3-3a) |
| `m3-options` | `m3_options_goldens_match` | 5 | 새 옵션의 형식 검사(`invalid_options`) (M3-0) |
| `m3-shortfall` | `m3_shortfall_goldens_match` | 6 | 부족분 우선 납입 (M3-3b) |
| `m3-korea` | `m3_korea_goldens_match` | 12 | 원화 이동평균 세금, 연간 통산, 환급, 원천징수 추정 (M3-3c) |
| `m3-fifo` | `m3_fifo_goldens_match` | 3 | 선입선출 참고 열 `fifo*` (M3-3d) |

**독립성과 유도.** 이 벡터는 CONTRACT §4(M3 타입, 밴드·납입·세금 규칙, 해석 확정 12-17, 경계 사례, 호환)와 M3 검증 계획의 시나리오 설명만 읽고 썼다. 엔진 소스(`crates/pbl-engine/src`)도 계획의 숫자도 보지 않았다. 모든 기대값은 `fractions.Fraction`의 정확 산술 시뮬레이터(일 단위 순서 ①~⑤, 방정식은 구간 이분법 220회)로 계산하고, 각 `derivation`의 대수 풀이(예: `V′ = 27,910/0.945`)를 코드로 따로 확인했다. 시뮬레이터는 저장소에 넣지 않았다. 시뮬레이터가 기존 골든 가운데 다루는 20개(`real`과 초기금 0은 지원하지 않는다)에서 `actualOnly` 공통 시작일(시뮬레이터에 없는 기능) 하나를 뺀 19개의 `value`, 체결, 세금, 항등식 필드와 일치함을 먼저 확인했다. CONTRACT가 숫자 예시를 든 시나리오(`korea_tax_single_sale_deduction` 29,534.3915, `korea_tax_refund_raises_post_value` 37,362.9939, `korea_fifo_vs_moving_average` 49,847.7509, 수준 채우기 μ = 108·130, 상한 0.66628·0.68712)는 같은 규칙에서 다시 유도해도 계약의 숫자와 일치했다. 파일 속 숫자는 이 유도의 결과다.

| id | 시나리오 | 잡으려는 버그 |
|---|---|---|
| `bounds_asymmetric_max_triggers_where_band_does_not` | A 60/B 40, band 10, `A.maxPct` 65. A +10% 3일이면 0.6663 > 0.65에서 판정, 다음 날 목표로 복원(경계 값 65%가 아니다) | 경계를 무시하고 밴드만 봄, 당일 실행, 경계 값으로 복원 |
| `bounds_min_only_lower_side` | B에 `minPct`만. 하한(0.35)에서 판정하고 위쪽은 band로 판정 | 한쪽 경계가 반대쪽 임계까지 대체 |
| `bounds_unused_warning_on_calendar` | 달력에 `bounds`: 숫자는 같고 `bounds_unused`만 붙음 | 경계를 달력 규칙에 적용, 경고 누락 |
| `bounds_partial_breached_only` | partial, 경계로만 이탈한 자산 하나는 목표로, 나머지는 실행일 평가액 비례 | 경계 값으로 복원, 전체 복원, 목표 비율로 나눔 |
| `bounds_pinned_to_target_any_drift_breaches` | `minPct = maxPct = 목표`는 통과하고 1% 이탈도 판정 | 닿는 것만으로 이탈, 목표를 경계 밖으로 보고 거절 |
| `fail_invalid_bounds_*` (7) | 목표 밖 `maxPct`·`minPct`, 비중 0 키, 알 수 없는 id, `null`, 문자열, 객체 아님 | 검사 누락, `null`을 없음으로 읽음, 파싱 실패를 `invalid_weights`로 분류 |
| `contribution_shortfall_water_fill` | 보유 [60, 30, 10], 납입 14 → μ = 108, [60, 32.4, 21.6] | 부족분 비례, 목표 비중 매수 |
| `contribution_shortfall_one_asset` | 납입 6 → C만 6 | 수준을 전 자산에 적용 |
| `contribution_shortfall_all_reach_target` | 납입 30 → μ = H+N, 정확히 목표 비중 | 초과 없는데 비례 |
| `contribution_shortfall_with_cost` | 수수료 100bp, `N = C/(1+c)`로 채우고 비용 `c·N` | 총액 `C`로 채움, 비용 누락 |
| `contribution_shortfall_with_cash` | 재투자 OFF 현금은 `H`에 안 들고 납입에 안 쓴다 | 현금을 분모에 넣음 |
| `bounds_flow_day_clears_breach_no_event` | 판정 다음 날 납입(shortfall)이 이탈을 없애 체결 0, 사건 없음(이 벡터는 납입 규칙이 필요해 `m3-shortfall`이다) | 실행일에 재확인 없이 사건 생성 |
| `korea_tax_single_sale_deduction` | 한 사건, 공제 250만원, `V′ = 27,910/0.945` | 공제 누락, 사건 뒤 세금을 방정식 밖에서 계산 |
| `korea_tax_two_assets_net_in_event` | 이익 자산과 손실 자산을 한 사건에서 팔면 통산 | 자산별 과세 |
| `korea_tax_refund_raises_post_value` | 두 번째 사건 세금 −590.5달러, `V′ > total` | 환급 하한 0, 해 구간 `[0, total]` |
| `korea_tax_year_boundary` | 12월 말·1월 초 사건, 공제 100만원, `X` 초기화 | 누적을 넘김, 공제를 사건마다 줌 |
| `korea_tax_net_loss_year_no_carryforward` | 순손실 해 다음 이익 해에 손실 미공제 | 이월 |
| `korea_tax_fx_gain_with_flat_usd` | `fxMode none`, 달러 가격 그대로, 환율 1000 → 1100: 원화 차익 과세 | 달러 기준 차익 |
| `korea_tax_buy_fx_differs_from_sell` | 취득 환율 1000·1200, 양도 환율 1500, 원가는 취득일 환율 | 원가를 양도일 환율로 환산, `κ`를 시작일 환율로 |
| `korea_tax_fx_applied_matches_simple_when_no_deduction` | `fxApplied`, 공제 0, 손실 없음: `simple`과 같은 세금 | `κ` 오류 |
| `korea_tax_negative_distribution` | 재투자 ON, `y < 0`: 원가가 같은 금액 감소, `dividendKrw`에 미포함 | 음수 분배를 받은 돈으로 셈 |
| `korea_withholding_estimate_not_in_path` | 분배 있음: 경로는 0%와 같고 `withholdingKrw`만 다름(분배일 환율) | 원천징수가 경로에 들어감 |
| `korea_real_tax_nominal_krw_display_deflated` | `real`: `taxKrw`는 명목 원화, 표시 금액만 CPI 환산 | 실질 차익에 과세 |
| `fail_korea_fx_null_with_fx_none` | `fxMode none`에서 구간 환율 null | `null_gap`을 놓침 |
| `fail_invalid_options_*` (5) | `taxDeductionKrw`가 `null`·음수, 원천징수율 100, 알 수 없는 `taxMode`·`contributionPolicy` | `null`을 없음으로 읽음(`NaN` 공제가 250만원) |
| `korea_fifo_vs_moving_average` | 로트 둘, FIFO 실현 2,538,062 vs 이동평균 1,692,042 | LIFO, FIFO를 경로에 반영 |
| `korea_fifo_drip_lot` | 큰 매도가 첫 로트를 다 쓰고 분배 로트로 넘어감 | 분배 로트 누락 |
| `korea_fifo_worthless_lot` | −100% 로트의 원가가 먼저 손실, 합계(실현+미실현)는 같음 | 지수 나눗셈, 로트 누락 |

`expected`에는 `taxEstimate`(연도별 행, 합계, 미실현, `basisClipped`)와 사건의 `realizedGainKrw`·`taxKrw`가 들어간다. FIFO 열은 `m3-fifo`에서만 적는다(구현 전에는 필드가 없다). 항등식 필드(`invested`, `contributionUsd`, `contributionCash`)는 `fxMode none`·`real false`인 성공 벡터마다 적었고 부호 있는 세금으로 `finalValue = invested − totalCost − totalTax + Σ contributionUsd + contributionCash`가 성립함을 생성 때 확인했다.

**구현 상태.** M3-3a~3d가 합쳐진 뒤 `m3-bounds`(12), `m3-options`(5), `m3-shortfall`(6), `m3-korea`(12), `m3-fifo`(3) 가족이 모두 통과한다. 골든은 계약만 읽은 독립 작성자의 Fraction 시뮬레이터 값이고 Python 계산기도 38개 모두 재현한다(검토자 확인). 변이 시험은 [M3 변이 결과](../../docs/m3-mutation-results.md)에 있다.

**계획 목록 밖의 벡터.** `bounds_pinned_to_target_any_drift_breaches`는 계획의 후보 표에 없다. 계약의 경계 사례 "`minPct = target%`, `maxPct = target%`는 통과, 조금이라도 벗어나면 이탈"을 고정하려고 더했다. 목표에 정확히 붙은 경계는 전체 복원 직후의 비중이 반올림 오차 하나로 경계를 넘나들어 판정이 마지막 비트에 달려 있다(체결이 문턱 이하라 사건은 생기지 않는다). 그래서 이 벡터는 복원이 한 번뿐인 짧은 데이터로 두고 대칭성 불변식에는 쓰지 않았다(불변식 README).

## 불일치

손계산(CONTRACT에서 유도)과 엔진 출력이 어긋난 케이스. 엔진은 고치지 않고 여기에 적는다.

| 케이스 id | 어긋나는 경로(`expectedFailure`) | 손계산 값 | 엔진 값 | 어느 쪽이 CONTRACT와 맞는가 |
|---|---|---|---|---|
| 없음 | | | | |

케이스를 표시하는 방법: `expectedFailure`에 어긋나는 경로를 모두 적고(목록과 실제 불일치 집합이 같아야 통과), 이 표에 경로마다 한 줄씩 값과 근거를 적는다. 어긋남이 없어지면 목록(과 표의 줄)을 지운다. 문서화하지 않은 경로가 어긋나면 실패하므로, 새 회귀는 이 표로 숨길 수 없다.

2026-11-04 현재 32개 케이스 전부 TS 엔진과 허용오차 안에서 일치한다. `expectedFailure`로 표시된 케이스는 없다. 일치한다는 것은 엔진이 CONTRACT 문장을 이 독립 계산기와 같게 읽는다는 뜻이지 CONTRACT 문장이 옳다는 뜻은 아니다(아래 "한계").

## 민감도: 엔진에 넣어 본 오류

골든이 실제로 돈 회계 오류를 잡는지, 일회용 worktree에서 엔진(`src/engine/simulate.ts`, `metrics.ts`)에 한 줄 오류를 넣고 `golden.test.ts`를 돌려 확인했다(저장소의 엔진은 바꾸지 않았다). 넣은 13가지 모두 잡혔다.

| 넣은 오류 | 실패한 케이스 |
|---|---|
| 재투자 분배금을 원가에 더하지 않음 | `distribution_reinvest_on_price_flat_no_tax`, `distribution_reinvest_on_price_gain_tax`, `identity_all_flows_combined` |
| 손실 매도를 음의 이익으로 과세(0 하한 제거) | `tax_loss_sale_no_offset`, `fx_applied_tax_usd_gain_krw_loss` |
| 납입 비용을 그날 비용에서 뺌 | `contribution_cost_daily_return`, `zero_initial_contributions_only` |
| partial 잔여를 평가액 대신 목표 비중으로 나눔 | `band_partial_proportional_remainder`, `composite_month_end_band_partial` |
| 겹친 복원일에 band 정책이 이김 | `composite_month_end_overlaps_restore_day` |
| 매도 시 원가를 비례가 아니라 매도액만큼 차감 | `tax_average_cost_lots`, `identity_all_flows_combined` |
| 시작일 매수 비용을 TWR 시작값에서 뺌 | `start_purchase_cost`, `contribution_cost_daily_return`, `zero_initial_contributions_only` |
| fxApplied 납입을 환산하지 않음 | `fx_applied_money_units` |
| real의 `invested`를 디플레이트하지 않음 | `real_money_deflated_at_event_date` |
| 세금을 비용 방정식 밖으로 뺌(방정식에서 0으로 취급) | 세금이 있는 일곱 케이스 |
| 0 체결 점검 제외 규칙 삭제 | `calendar_zero_turnover_no_event` |
| 전액 손실 거절 삭제 | `fail_total_loss_all_assets` |
| CAGR을 365일로 / XIRR을 365.25일로 | `buy_and_hold_no_cost` 등 |

## 한계

- 독립 계산기와 `derivation`은 같은 사람이 같은 CONTRACT 문장을 읽고 썼다. 문장의 오독은 엔진과 계산기가 같이 틀리게 하지는 않지만, CONTRACT 자체가 현실의 규칙과 다른 부분은 이 벡터로 알 수 없다.
- 계산기는 근삿값 없이 유리수로 풀고(방정식은 매도/매수 방향을 가정해 정확히 풀고 방향을 검증), 표준편차·거듭제곱만 70자리 십진수로 계산했다. JSON 값은 이를 배정밀도로 반올림한 것이다.
- **일부러 피한 모호한 곳** (CONTRACT가 정하지 않아 한쪽으로 단정하지 않았다. 소유자가 정하면 케이스를 더하면 된다):
  1. 리밸런싱 매수 체결 원가에 거래 비용이 포함되는지. 세금 케이스는 비용 0으로, 항등식 케이스는 매수 자산이 다시 팔리지 않게 잡았다.
  2. 재투자 OFF 현금의 `fxApplied`·`real` 환산(현금 수익률). 두 모드와 OFF를 겹친 케이스가 없다. `contributionCash`는 이 때문에 모든 케이스에서 0이다.
  3. 같은 날 납입과 리밸런싱이 겹칠 때 이벤트의 `preValue`에 납입이 포함되는지. 그런 날은 총계만 고정하고 이벤트 필드는 비교하지 않았다.
  4. `real`에서 자산별 `contributionUsd` 분배(합계는 항등식으로 정해진다). real 케이스 중 자산별 손익을 고정한 것은 단일 자산 `real_money_deflated_at_event_date`뿐이다.
  5. `composite_restore` 이벤트의 `decisionDate`(월말 판정과 겹친 경우). 기대값에 적지 않았다.
  6. 초기금 0에서 첫 납입 전의 `twr`·`weights` 값. `twr` 시계열은 고정하지 않았고 `dailyReturns`는 첫 납입일까지 0이다(타입 주석과 해석 확정 7).
- 덮지 않은 것은 아래 "다루지 않는 영역"에 모았다.
- `fail_invalid_dataset_dates_not_ascending`은 `reason`이 `invalid_dataset`인지만 본다. 어느 검사가 걸렸는지는 이 벡터로 구별되지 않는다. 날짜 순서가 틀리면 세그먼트가 거래일을 빈틈·겹침 없이 덮는다는 검사(날짜 위치를 이진 탐색으로 찾는다)도 함께 위반될 수 있어서, 다른 데이터셋 검사가 걸리지 않는 입력을 구현에 독립적으로 만들 수 없었다. 날짜 순서 검사를 지워도 세그먼트 검사가 같은 `reason`을 낼 수 있다. 이 검사만 따로 지키는 시험은 이 저장소에 아직 없다.
- 합성 데이터라 날짜가 드문드문하다. 월말 판정은 데이터셋의 날짜로 한다.

## 해석이 갈릴 수 있는 곳

독립 감사(CONTRACT 문장만으로 17개 케이스의 274개 수치를 다시 계산, 전부 일치)가 찾은 곳이다. CONTRACT 문장이 둘 이상으로 읽히는데 이 벡터는 한쪽으로 읽은 값을 고정했다. TS 엔진과 이 벡터는 같은 쪽으로 읽는다. Rust 엔진이 다르게 읽으면 여기서 어긋나므로, 어긋나면 엔진을 맞추기 전에 CONTRACT 문장부터 확정한다. 이 절은 기록일 뿐 CONTRACT는 고치지 않았다.

1. **`mddRecoveryDays`의 단위.** `buy_and_hold_no_cost`는 저점부터 회복일까지의 달력일(3)을 기대한다. CONTRACT는 "회복 일수"라고만 쓰고 달력일인지 거래일인지 정하지 않았다.
2. **신뢰도의 시작일 포함 여부.** `actual_only_starts_at_latest_actual_from`은 분석 구간을 수익률이 쓰인 날(시작일 다음 거래일부터)로 세어 비율 1을 기대한다. 시작일을 포함해 세면 B의 시작일은 대체 구간이라 비율이 달라진다. CONTRACT는 "분석 구간에서 자산별 등급 일수"라고만 쓴다(초기금 0은 해석 확정 7이 다음 거래일부터로 정했다).
3. **밴드의 실행일 재판정과 전/후 비중.** 판정일 t에 이탈이면 실행일 t+1의 비중이 밴드 안으로 돌아왔어도 실행하는 것으로 읽었다(`band_full_decide_t_execute_t1`). CONTRACT의 "실행일 비중으로 다시 계산한다"가 체결액만 다시 구한다는 뜻인지, 이탈 여부도 다시 따지는지 불분명하다. 이벤트의 `preWeights`가 실행일 ①②③ 단계 뒤(④ 직전) 비중이라는 것도 같은 읽기다.
4. **partial에 거래비용이 있을 때 `V′`.** partial의 비이탈 자산 몫은 `V′`에 의존하는데(차액을 비이탈 자산의 평가액 비례로 나눈다) 비용·세금이 있을 때 그 몫을 `V`로 나누는지 `V′`로 나누는지 CONTRACT가 말하지 않는다. partial·composite 케이스는 모두 비용·세금 0이다.
5. **재투자 OFF 현금 편입의 거래비용.** 리밸런싱이 현금을 자산으로 옮길 때 그 체결액에 비용을 매기는지, `turnover`에 현금 매수가 들어가는지 정하지 않았다. `distribution_reinvest_off_cash_swept`는 비용 0이다(`derivation`에도 적었다).
6. **시작일의 분배 처리.** 시작일 종가의 분배 `y`(수익률은 시작일 다음 거래일부터 쓴다)를 시작일에 처리하는지 무시하는지 CONTRACT가 정하지 않았다. 어떤 케이스도 시작일에 분배를 두지 않았다.
7. **시작일이 월말 마지막 거래일일 때의 달력 리밸런싱.** 시작일이 그 달의 마지막 거래일이면 시작일 매수와 같은 날이라 리밸런싱이 없다고 읽었다(`identity_all_flows_combined`의 01-31). CONTRACT는 "해당 기간의 마지막 거래일 종가에 실행"이라고만 쓴다.

## 다루지 않는 영역

이 벡터가 고정하지 않은 것이다. "일부러 피한 모호한 곳"(위 한계)은 규칙이 정해지면 케이스를 더할 자리이고, 아래는 아직 케이스를 쓰지 않은 영역이다.

- **비용·세금 조합.** partial과 composite 케이스에 거래비용·세금이 있는 경우(위 4번). 밴드 판정 분모에 재투자 OFF 현금이 들어가는 경우(해석 확정 11).
- **fxApplied·real과의 조합.** 시작일 매수 비용 × fxApplied/real. 납입 비용 × fxApplied. 재투자 OFF × fxApplied/real. rf ≠ 0 × fxApplied/real(rf ≠ 0인 케이스는 `buy_and_hold_no_cost`뿐이고 fxMode none). `fxApplied`·`real` 케이스의 돈 항등식 필드는 일부만 고정했다.
- **분배.** 음수 분배(T-bill 음수 금리, §3).
- **전액 손실.** 납입일의 `total_loss`(해석 확정 10, 같은 날 납입이 있어도 실패해야 한다).
- **달력.** 분기·반기·연간·interval 리밸런싱(`calendar.test.ts`에 손계산이 있다). 실제 휴장일 달력과 `start_adjusted`·`end_adjusted`·`start_before_data`·`end_after_data` 등 경고.
- **CPI.** 최신월 이후 이월, 중간에 빠진 달(2025-10), `cpi_unavailable`.
- **지표.** 부분 기간(첫 기간의 표시), `longestLosingMonths`, Rolling, 상관계수 행렬, MWR(XIRR)의 납입이 있는 경우(근을 정확 산술로 풀지 않았다. 납입 없는 두 케이스의 닫힌 형태만).
- **신뢰도.** 한 등급이 아닌 혼합 등급과 세그먼트 목록(`actualOnly` 케이스는 한 등급 100%의 `byLevel`만).
- **그 밖.** `compareBacktests`. `null_gap`·`invalid_weights`·`unknown_asset`·`invalid_rule` 실패(`modes.test.ts`, `regressions.test.ts`가 덮는다).

## 케이스 추가

1. `dataset`·`portfolio`·`options`를 쓴다. 날짜는 평일, 며칠짜리로 줄인다.
2. 값을 손으로(또는 정확 산술 스크립트로) CONTRACT에서 유도하고, 단계를 `derivation`에 적는다. 엔진 출력을 보고 쓰지 않는다. `derivation`만으로 `expected`의 모든 값을 재현할 수 있어야 한다(적지 않은 입력이나 가정이 필요하면 안 된다). 새로 넣은 값마다 근거를 한 줄 둔다.
3. `expected`에 검증할 필드만 적는다(모호한 필드는 적지 않는다).
4. 엔진과 어긋나면 엔진을 고치지 않고 `expectedFailure`에 어긋나는 경로를 모두 적고(`["metrics.cagr"]`) 위 "불일치" 표에 근거를 적는다. 목록 밖의 경로가 어긋나면 케이스가 실패한다.
