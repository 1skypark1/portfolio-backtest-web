# 손계산 골든 벡터

언어에 독립적인 엔진 테스트 벡터다. TS 엔진(`src/engine`)이 지금 이 파일들을 통과하고, M2의 Rust 엔진(`crates/pbl-engine`)도 같은 JSON을 읽어 같은 값을 내야 한다. 기준은 [CONTRACT §2·§4](../../docs/CONTRACT.md)다.

- 기대값은 엔진 출력을 복사한 것이 아니다. CONTRACT의 규칙(계산 규칙, 해석 확정 1–11, 지표)에서 따로 유도했다. 모든 값은 Python `fractions.Fraction`으로 정확 산술한 독립 계산기(엔진 코드를 읽지 않고 CONTRACT 문장만으로 작성, 저장소에 넣지 않음)와 손계산 `derivation`의 두 경로로 맞췄다. 계산기의 한계는 아래 "한계"에 적었다.
- 데이터는 며칠짜리 합성뿐이다. `data/`, `public/data`는 쓰지 않았다.
- 한 케이스는 한 가지 돈 회계 효과를 격리한다(맨 끝의 `identity_all_flows_combined`만 일부러 겹쳤다).
- 러너: [`src/engine/__tests__/golden.test.ts`](../../src/engine/__tests__/golden.test.ts). `npx vitest run src/engine/__tests__/golden.test.ts`. 새 케이스는 이 디렉터리에 파일을 하나 더하면 자동으로 돈다.

## 파일 형식

파일 하나가 케이스 하나다. 파일 이름은 `<id>.json`이고 `id`와 같다. 형식에 TS 전용 요소는 없다(NaN·Infinity·undefined 없음, 순수 JSON).

| 필드 | 뜻 |
|---|---|
| `id` | 케이스 식별자(파일 이름과 같다, 디렉터리 안에서 유일) |
| `description` | 한 줄 설명: 무엇을 고정하는가 |
| `tags` | 분류 태그(`tax`, `cost`, `fx`, `real`, `failure` 등). 러너는 쓰지 않는다 |
| `derivation` | 손계산 과정. 문자열 배열, 한 줄이 한 단계. 사람이 따라 계산해 기대값에 도달할 수 있게 쓴다. `≈`는 나누어떨어지지 않는 값의 근삿값 표시다 |
| `dataset` | CONTRACT §3 `Dataset` 전체(스키마 v1). 합성이며 날짜는 평일이다 |
| `portfolio` | `{ id, name, weights, rebalance? }` (§4) |
| `options` | `BacktestOptions` 전체(§4) |
| `expected` | 아래 "기대값 비교" 규칙으로 검증할 필드와 값 |
| `tolerance` | (선택) 필드별 허용오차 |
| `expectedFailure` | (선택) `true`면 손계산과 엔진의 알려진 불일치(아래 표). 지금은 없다 |

실행은 `runBacktest(dataset, portfolio, options)`이고 `compareBacktests`는 쓰지 않는다. 한 실행에 대한 입출력만 고정한다.

## 기대값 비교

`expected`는 `runBacktest`가 돌려주는 객체(`BacktestResult` 또는 `BacktestFailure`, `src/engine/types.ts`)와 같은 필드 이름·구조를 쓴다. 비교는 다음 규칙을 따른다. Rust 쪽 러너도 같은 규칙을 따른다.

- **부분집합 비교.** `expected`에 적힌 키만 검사한다. 결과에 더 있는 키는 무시한다. 키가 결과에 없으면 불일치다.
- **`status`.** 항상 적는다. `failure`이면 `reason`을 정확히 같아야 한다(문자열 일치). `message`와 `gaps`는 비교하지 않는다(`message`는 한국어 표시 문구).
- **배열.** 길이가 같아야 하고 원소를 순서대로 비교한다. 객체 원소는 위와 같이 부분집합이다. 시계열(`value`, `twr`, `dailyReturns`, `drawdown`, `cashWeight`)은 평범한 숫자 배열이다. `weights`는 일자 우선 평면 배열이다(`weights[d * assetIds.length + a]`).
- **문자열·불리언·`null`.** 정확히 같아야 한다(날짜 `YYYY-MM-DD` 포함). `null`은 `null`만 허용한다(`undefined`나 0이 아니다).
- **`warnings`.** `[{ "code": "zero_capital_days" }]`처럼 `code`만 적는다. 목록 길이가 같아야 하므로 적은 케이스는 경고 전체를 고정한다.
- **숫자.** `|실제 − 기대| ≤ tol · max(1, |기대|)`. 1 이상의 값은 상대오차, 1 미만은 절대오차다. 기본 `tol = 1e-9`. 기대값이 0이어도 정확히 0일 필요가 없다. 실제 값은 유한해야 한다.
- **`tolerance`.** `{ "default": 1e-9, "metrics.cagr": 1e-8, "rebalances.cost": 1e-12 }`처럼 경로로 지정한다. 경로는 점과 `[i]`로 쓴다(`rebalances[0].cost`). 찾는 순서는 ① 정확한 경로 ② 인덱스를 뺀 경로(`rebalances.cost`) ③ `default` ④ 1e-9다. 지금 케이스는 모두 기본값이다.
- **`expectedFailure: true`.** 손계산과 엔진이 어긋난다고 확인된 케이스다. 러너는 이 케이스를 실행해 불일치를 `console.warn`으로 따로 보고하고 테스트는 통과시킨다. 반대로 어긋남이 사라져 일치해 버리면 플래그를 지우라고 실패한다.

돈 필드의 단위는 CONTRACT 해석 확정 1을 따른다(`fxApplied`면 시작일 환율의 달러, `real`이면 시작일 물가 기준, 각 금액은 발생일의 환율·CPI로 환산).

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
| `fail_invalid_dataset_dates_not_ascending` | 날짜 순서 | 정렬 안 된 달력이 통과(이진 탐색 전제) |
| `fail_empty_range_single_trading_day` | 거래일 하나 | 수익률 없는 구간이 결과를 냄(해석 확정 11) |
| `fail_no_actual_data_actual_from_null` | actualOnly, `actualFrom` null | 실제 이력이 없는 자산이 대체 수익률로 계산됨 |
| `fail_total_loss_all_assets` | 평가액 0(해석 확정 10) | 0/0 수익률 뒤로 계산을 이어 가거나 마지막 날이라고 통과 |
| `fail_non_finite_result_cagr_overflow` | 1일 +900%의 CAGR | 부분 결과 또는 Infinity를 돌려줌 |

실패 케이스는 `reason` 정확 일치만 본다.

## 불일치

손계산(CONTRACT에서 유도)과 엔진 출력이 어긋난 케이스. 엔진은 고치지 않고 여기에 적는다.

| 케이스 id | 손계산 값 | 엔진 값 | 어느 쪽이 CONTRACT와 맞는가 |
|---|---|---|---|
| 없음 | | | |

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
- 덮지 않은 것: `compareBacktests`, Rolling, 상관계수 행렬, 신뢰도 구간 분할(actualOnly 케이스의 `byLevel`만), 월간 이외의 달력 주기와 interval(`src/engine/__tests__/calendar.test.ts`에 손계산이 있다), 실제 휴장일 달력과 `start_adjusted`/`end_adjusted`, `null_gap`·`cpi_unavailable`·`invalid_weights`·`unknown_asset`·`invalid_rule` 실패(`modes.test.ts`, `regressions.test.ts`가 덮는다), MWR(XIRR)의 납입이 있는 경우(근을 정확 산술로 풀지 않았다. 납입 없는 두 케이스의 닫힌 형태만).
- 합성 데이터라 날짜가 드문드문하다. 월말 판정은 데이터셋의 날짜로 한다.

## 케이스 추가

1. `dataset`·`portfolio`·`options`를 쓴다. 날짜는 평일, 며칠짜리로 줄인다.
2. 값을 손으로(또는 정확 산술 스크립트로) CONTRACT에서 유도하고, 단계를 `derivation`에 적는다. 엔진 출력을 보고 쓰지 않는다.
3. `expected`에 검증할 필드만 적는다(모호한 필드는 적지 않는다).
4. 엔진과 어긋나면 엔진을 고치지 않고 `expectedFailure: true`를 달고 위 "불일치" 표에 근거를 적는다.
