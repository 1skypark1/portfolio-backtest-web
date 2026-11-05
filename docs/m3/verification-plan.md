# M3 검증 계획

상태: 소유자가 [설계 질문](README.md#소유자-결정)을 확정했다(2026-11-05). M3-1, M3-2가 이 계획을 쓴다. 골든의 숫자는 이 설계 세션에서 `fractions.Fraction`으로 계산해 확인했지만 기대값 파일은 구현 세션이 손계산 `derivation`과 함께 다시 만든다. 이 문서의 숫자를 그대로 복사하지 않는다(같은 작성자의 계약 해석이기 때문이다, [골든 README](../../vectors/golden/README.md)의 한계).

세 겹으로 잡는다. 골든은 손으로 계산한 값, 불변식은 값 없이 관계, Python 대조는 같은 입력의 다른 구현이다. M1 측정에서 같은 버그를 두 구현에 넣으면 대조는 놓치고 골든·불변식만 잡았으므로 셋 다 필요하다.

## 골든 벡터 후보 (`vectors/golden/`)

공통: 며칠짜리 합성 데이터, `fx` 1000 고정(환율 시험 제외), 세율 22%. 파일 하나에 효과 하나. 달의 마지막 거래일에 실행하는 케이스는 다음 달 행을 데이터셋에 둔다.

| id | 시나리오 | 확인한 값 | 잡으려는 버그 |
|---|---|---|---|
| `bounds_asymmetric_max_triggers_where_band_does_not` | 목표 60/40, `bandPct` 10, A `maxPct` 65. A 매일 +10% | 3일째 0.66628에서 판정, 4일째 실행 전 0.68712, 평가액 127.846 → 76.7076/51.1384 | 경계를 무시하고 밴드만 봄, 당일 실행 |
| `bounds_min_only_lower_side` | B에 `minPct`만. 위쪽은 `bandPct` | B가 하한 아래에서 판정, A는 밴드 안 | 한쪽 경계가 다른 쪽 임계까지 대체 |
| `bounds_unused_warning_on_calendar` | `calendar`에 `bounds` | `bounds` 없는 결과와 같은 값 + `bounds_unused` | 경계를 달력 규칙에 적용, 경고 누락 |
| `bounds_partial_breached_only` | `partial`, 경계 이탈 자산 1개 | 이탈 자산은 목표, 나머지는 비례 | 경계 값으로 복원, 전체 복원 |
| `fail_invalid_bounds_target_outside` | `maxPct < target%` | `invalid_bounds` | 검사 누락 |
| `fail_invalid_bounds_zero_weight_key` | 비중 0 자산에 경계 | `invalid_bounds` | 검사 누락 |
| `contribution_shortfall_water_fill` | 초기금 100 [50/30/20], A +20%, C −50%로 [60, 30, 10], 납입 14 | μ=108, 매수 B 2.4·C 11.6, [60, 32.4, 21.6] | 비례 배분(3.46, 10.54), 목표 비중 매수([67, 34.2, 12.8]) |
| `contribution_shortfall_one_asset` | 같은 보유, 납입 6 | μ=80, C만 6 | 수준을 전 자산에 적용 |
| `contribution_shortfall_all_reach_target` | 같은 보유, 납입 30 | μ=130, A 5·B 9·C 16, [65, 39, 26] | 초과 없는데 비례 |
| `contribution_shortfall_with_cost` | 비용 c > 0 | `N = C/(1+c)`로 채움, 비용 `c·N` | 총액 `C`로 채움, 비용 누락 |
| `contribution_shortfall_with_cash` | 재투자 OFF 현금 있음 | 현금은 `H`에 안 듦 | 현금을 분모에 넣거나 납입에 씀 |
| `korea_tax_single_sale_deduction` | 초기금 24,000 → A 24,000(원가 12,000)·B 6,000, 공제 2,500,000원 | `V'` 29,534.3915, 세금 465.6085달러 | 공제 누락(1,047.62달러가 된다), 공제를 사건마다 |
| `korea_tax_two_assets_net_in_event` | 한 사건에서 이익·손실 자산 동시 매도 | 사건 안에서 통산 | 자산별 과세 |
| `korea_tax_refund_raises_post_value` | 두 사건, 공제 0 | 2번째 세금 −590.5071달러, `V'` 37,362.9939 > 평가액 36,772.4868, 연 합 2,319,545.82원 | 환급 하한 0, 해 구간 `[0, total]` |
| `korea_tax_year_boundary` | 12월 말·다음 해 1월 초 매도 | 해마다 공제, `X` 초기화 | 누적을 넘김, 거래연도 혼동 |
| `korea_tax_net_loss_year_no_carryforward` | 손실 해 다음 이익 해 | 다음 해에 손실 미공제 | 이월 |
| `korea_tax_fx_gain_with_flat_usd` | 달러 가격 그대로, `fx` 1000 → 1100, `fxMode='none'`, 공제 0 | 원화 차익에 과세 | 달러 기준 차익 |
| `korea_tax_buy_fx_differs_from_sell` | 취득일과 양도일 환율이 다름 | 원가는 취득일 환율 | 양도일 환율 하나로 환산, `κ`를 `fx_시작일`로 |
| `korea_tax_fx_applied_matches_simple_when_no_deduction` | `fxApplied`, 공제 0, 손실 없음 | `simple`과 세금 같음 | `κ` 오류 |
| `korea_fifo_vs_moving_average` | 1월 마지막 거래일 시작, 초기금 20,000, 2월 첫 거래일 A +100%와 납입 20,000, 2월 마지막 거래일에 복원, `options.end`는 그날(데이터셋에는 3월 행이 있다), 공제 1,000,000원 | `V'` 49,847.7509, 이동평균 실현 1,692,041.52원·세금 152,249.13원, FIFO 실현 2,538,062.28원·세금 338,373.70원 | LIFO, FIFO를 경로에 반영 |
| `korea_fifo_drip_lot` | 재투자 ON의 분배 로트 | 분배 로트의 가치·취득가 | 분배 로트 누락 |
| `korea_fifo_worthless_lot` | 자산이 `−100%`, 다시 매수한 뒤 매도 | 가치 0 로트의 취득가가 손실로 먼저 실현, 0으로 나누기 없음 | 지수 나눗셈, 로트 누락 |
| `korea_tax_negative_distribution` | 재투자 ON, `y < 0` | `B_a`와 로트 원가가 같은 금액 감소, `dividendKrw`에 미포함 | 음수 분배를 받은 돈으로 셈 |
| `korea_withholding_estimate_not_in_path` | 분배 있음, 15% | 경로는 0%와 같음, `withholdingKrw`만 다름 | 원천징수가 경로에 들어감 |
| `fail_korea_fx_null_with_fx_none` | `fxMode='none'`에 환율 null | `null_gap` | 환율 없이 진행 |
| `fail_invalid_bounds_null_and_shape` | `minPct: null`, 문자열 `minPct` | `invalid_bounds`(경계 무시나 `invalid_weights`가 아니다) | `null`을 없음으로 읽기, 파싱 실패 분류 |
| `fail_invalid_options_null_deduction` | `taxDeductionKrw: null` | `invalid_options` | `NaN` 공제가 250만원으로 |
| `bounds_flow_day_clears_breach_no_event` | 목표 50/50, `bandPct` 5, 보유 130/100, 판정 다음 날 `shortfall` 납입 100 | 35와 65를 사서 납입 뒤 165/165, 사건 없음 | 실행일 재확인 없이 사건 생성 |

## 불변식 후보 (`vectors/invariants/`)

`cases.json`은 고정 파일이므로 데이터셋과 기존 케이스 152건은 그대로 두고 새 케이스를 덧붙이고 이유를 적는다. 적용 범위는 기존과 같이 식으로 판정한다.

| # | 이름 | 식(요약) | 잡는 버그 |
|---|---|---|---|
| INV-32 | 기본값 동치 | 새 필드 없음 = 명시한 기본값(`target`, `simple`, `bounds: {}`). 허용오차 0 | 기본값 경로가 기존과 다름 |
| INV-33 | 경계로 쓴 밴드 | 모든 자산에 `minPct = max(0, target−band)`, `maxPct = min(100, target+band)`이면 경계 없는 실행과 같다(범위 밖 값은 `invalid_bounds`이므로 자른다. 자른 쪽은 어차피 이탈할 수 없다). 판정 비중이 경계에서 `1e-12` 안인 케이스는 뺀다(부동소수점 칼날) | 판정식 오류 |
| INV-34 | 효력 없는 경계 | `none`·`calendar`·`interval`에서 `bounds`를 줘도 숫자 결과가 같고(허용오차 0) 경고는 `bounds_unused`만 더해진다 | 경계가 달력 규칙을 바꿈 |
| INV-35 | 납입 매도 없음·합계 | `shortfall`, `real = false`, 그 날 사건이 없는 흐름일에서 `Δ_a = weights[d][a]·value[d] − h_a` ≥ `−TOL`이고 `Σ Δ_a = F/(1+c)`. `h_a`는 그날 ①②단계 뒤 보유이고 결과와 데이터셋으로 만든다: `w = weights[d−1][a]·value[d−1]·(1 + 움직임)`, 움직임은 `none`이면 `r_a(i)`, `fxApplied`이면 `(1+r_a(i))·fx_i/fx_{i−1} − 1`이고, 재투자 OFF이면 `h_a = w/(1+y)`, 재투자 ON이면 `h_a = w`다 | 납입에서 매도, 비용 이중, 금액 누락 |
| INV-36 | 납입 수준 오라클 | INV-35와 같은 행에서 `Δ_a`가 러너의 독립 구현(이분법)의 `max(0, μt_a − h_a)`와 같다. 매수한 자산만 납입 뒤 `h_a/H' ≤ t_a`(사지 않은 자산은 목표를 넘어 있을 수 있다) | 수준 계산 오류 |
| INV-37 | 납입 동치 | 자산 하나, 납입 0, 또는 초기금 0의 첫 납입까지는 `shortfall = target`(닫힌 해와 `target·N`의 부동소수점이 달라 상대 허용오차 1e-12) | 경계 사례 분기 오류 |
| INV-38 | 연간 세액 | 해마다 `Σ 사건 taxKrw = f(Σ 사건 realizedGainKrw)`, `byYear`와 `total`이 사건 합과 같고 `taxableKrw = max(0, realized − D)`. `byYear` 행은 시작 연도부터 종료 연도까지 빠짐없다 | 통산 누락, 공제 중복, 연 초기화 누락, 환급 하한 |
| INV-39 | `korea`와 `simple`의 차등 | `fxApplied`, `real = false`, 공제 0, `basisClipped = false`이고, INV-40의 재생에서 **모든 매도 자산의** 실현손익이 0 이상이면(사건 합이 아니라 자산별이다) 사건과 경로가 `simple`과 같다(`1e-9`) | 원화 환산, 방정식 일반화 오류 |
| INV-40 | 원화 이동평균 재생 | INV-29처럼 결과에서 `B_a`를 다시 쌓아(`B_a`의 0 하한 포함) 사건의 `realizedGainKrw`, `taxKrw`, `tax = taxKrw/κ_i`를 재계산한다. `real = false`, `fxMode`는 둘 다(`κ_i` 정의대로, 분배 재투자의 움직임은 INV-35와 같다). 납입 매수는 INV-35의 `Δ_a`로 읽어 `target`과 `shortfall`을 함께 다룬다. 재생에서 잘림이 일어나는 것과 `basisClipped`가 일치한다(FIFO 쪽에서만 잘린 경우를 빼면) | 원가 갱신, 환율 날짜 오류 |
| INV-41 | FIFO 보존과 단일 로트 | `basisClipped = false`이면 `Σ realized + unrealized`가 두 방법에서 같다(`1e-9`). 사건이 하나뿐이고 납입과 재투자가 없으면 두 방법의 값이 같다. `basisClipped`는 결과 필드이므로 `real`에서도 적용 여부를 정할 수 있다 | 로트 소진, 로트 누락 |
| INV-42 | 추정은 경로를 바꾸지 않는다 | `dividendWithholdingPct`를 바꿔도 `withholding*` 밖의 값이 같다(허용오차 0). `withholdingKrw = dividendKrw × pct/100` | 추정이 경로에 샘 |
| INV-43 | 방정식 잔차 | 사건마다 `postValue = preValue − cost − tax`(부호 있는 세금)이고 `tax = (taxKrw/κ_i) × 그날 표시 계수`다(`real`이 아니면 1). 환급이면 `postValue`가 `preValue − cost`보다 크다 | 해 구간 오류, 부호 오류 |

### 기존 불변식의 적용 조건 변경

| 불변식 | 변경 |
|---|---|
| INV-02 | `totalTax ≥ 0`을 `simple`만. `korea`는 INV-38이 연도별 원화 세액의 부호를 본다 |
| INV-03 | 5항(`0 ≤ tax ≤ t·…`)을 `simple`만. 나머지 항은 그대로 |
| INV-05 | 5항의 이탈 집합 `B`를 계약의 쪽별 정의로 일반화 |
| INV-17, INV-18 | `simple`만. `korea`의 환급과 원화 기준에서는 부호와 단조성이 다르다 |
| INV-16 | 재투자·납입 정책과 무관하게 적용하되 `simple`만. `korea`의 비용 단조성은 증명하지 못했다(검토자의 무작위 40,000회에서 위반은 없었다). `shortfall`은 매수액이 `N`에 대해 자산별로 단조이고 보유가 많은 쪽의 `μ`가 더 크므로 납입이 대소 관계를 뒤집지 않는다 |
| INV-20 | `simple`만. `korea`는 `noDist`가 `dividendKrw`와 원가를 바꾼다 |
| INV-28 | `bounds`가 있으면 `ruleNone`에 `bounds_unused`가 더해지므로 경고를 빼고 비교한다 |
| INV-29 | `simple`이고 `target`일 때만. 재생이 `target·C/(1+c)`를 더하기 때문이다(`korea`와 `shortfall`은 INV-40) |
| INV-31 | 이탈 집합을 쪽별 정의로 일반화. **3항을 고친다:** "판정 행 `d`에 이탈이 있고 `d+1 ≤ n−1`이면, 행 `d+1`에 사건이 있거나, 사건 없이 행 `d+1`의 비중이 거래 후 비중과 `2e-10` 안이다"(`full`은 `target`, `partial`은 `B(d)`와 행 `d+1` 비중으로 계산한 값). `shortfall`의 납입은 이탈을 평범하게 없앨 수 있어서 기존 한계 문구로는 부족하다. 한계에 "partial 뒤 비이탈 자산의 경계 이탈" 추가 |
| INV-14 | `korea`는 공제가 절대 금액이라 규모 불변이 아니다. 공제 0이거나 공제도 같은 배수일 때만. 원화 필드도 7로 나눠 비교한다 |
| INV-22, INV-23 | 새 케이스에 그대로 적용하고 사건의 원화 필드를 비교한다. `byYear`는 컷이 든 해보다 앞의 **완결된 해**만 같음을 요구한다. 컷이 든 해의 값은 달라진다 |
| INV-24, INV-25, INV-26 | 새 케이스에 그대로 적용. `bounds`는 id 키라 `reversed`의 영향을 받지 않는다. `ov`는 `bounds`를 그대로 가져가고 규칙만 바꾼다 |
| INV-27 | 환율 null 조항에 `korea`를 더한다 |
| INV-07 | `target`만 오라클로 쓴다(규칙 `none`이므로 매도가 없어 `taxMode`와는 무관하다) |

`korea`에서 일부러 만들지 않는 불변식: 고정 일정 규칙에서 공제나 세율에 대한 `finalValue` 단조성. 세금이 보유를 바꿔 다음 실현손익을 바꾸므로 환급이 있으면 증명할 수 없다. 관측값으로 믿지 않는다.

주의: 이 목록은 설계 검토로 정리한 것이고 `cases.json`에 돌려 보지 않았다. M3-2는 새 케이스에서 틀린 불변식이 나오면 엔진을 맞추기 전에 불변식과 계약 중 어느 쪽이 틀렸는지 먼저 가린다.

## Python 독립 계산기 변경 (`scripts/verify_engine.py`)

**독립성:** 작성자는 계약(M3-0이 옮긴 §4)만 읽고 Rust 변경을 읽지 않는다. 해석이 필요한 곳은 기존처럼 `READING:` 주석을 남기고, 계약이 갈리면 계약부터 고친다. 알고리즘을 일부러 다르게 쓴다(아래 표).

| 위치 | 변경 |
|---|---|
| `options_error` | `contributionPolicy`, `taxMode`, `taxDeductionKrw`, `dividendWithholdingPct` 검사 |
| 새 `bounds_error` | `invalid_bounds` 판정. 순서는 규칙 뒤 |
| `run_backtest` 초기 검사 | `korea`이면 구간 환율 null도 `null_gap` |
| `breached_assets` | 자산별 쪽별 임계. 경계 없는 쪽은 기존 식 |
| 납입 | 새 `shortfall_purchases`: **이분법**으로 `μ`를 구한다(Rust는 정렬과 누적합의 닫힌 해). 비교 허용오차 안에서 같아야 한다 |
| 원화 원가 | 새 자산별 `basis_krw`, 시작일·납입·리밸런싱 매수·재투자 분배 갱신 |
| `trade_cost_and_tax`·`solve_rebalance` | `korea` 분기: 부호 있는 실현손익, `f`, 해 구간 `[0, total + f(X)/κ]`의 **이분법**. 기존 고정점 반복은 손실이 큰 자산에서 수렴을 보장하지 못하므로 `korea`에 쓰지 않는다 |
| 연간 상태 | `X`, 연도 초기화, `byYear` |
| FIFO | 새 로트 큐. 로트는 `(현재 가치, 원화 취득가)`. 분배·음수 분배·가치 0 로트 규칙 포함 |
| 분배 추정 | `dividendKrw`, `withholdingKrw` |
| `LedgerMismatch` 장부 검산 | 부호 있는 세금으로 일반화. 납입 시 매수 합계 검산 |
| `build_cases` | 새 케이스 추가(아래). 기존 288건의 id와 입력은 그대로 |
| `compare_results` | 새 옵션을 쓰는 케이스(판정과 키 이름은 [CONTRACT §1](../CONTRACT.md)의 `run_cases` 설명)에 한해 새 필드 비교: `rebalances`(날짜, 트리거, 판정일, 체결, 비용, 세금, `realizedGainKrw`, `taxKrw`), `taxEstimate.*`, 경고 코드(집합으로). 지금의 프로토콜에는 사건과 경고가 없어 Rust 쪽 `run_cases.rs`의 `to_protocol`도 같은 필드를 내야 한다(M3-0이 맡는다). 기존 288건의 프로토콜은 그대로 둔다 |
| `tests/test_verify_engine.py` | 새 규칙의 계산기 자체 시험(골든 일부 재현) |

### 대조 케이스 추가 후보 (실제 데이터 약 60건)

- `bounds`: 포트폴리오 4종 × `band`/`composite` × `full`/`partial` × 경계 3종(대칭·비대칭·한쪽만), 대표 18건.
- `shortfall`: 납입 3종 × 규칙 4종(`none`, 분기, `band`, `composite`) × 재투자 ON/OFF, 대표 16건.
- `korea`: 규칙 4종 × `fxMode` 2종 × 공제 3종(0, 250만, 매우 큼) × 재투자, `real` 조합 대표 20건.
- 조합과 실패: `bounds`+`shortfall`+`korea`+`real` 대표 4건, `invalid_bounds`와 `korea` 환율 null 변형 4건.

## 변이 시험 (M3 구현 뒤, Rust 대상)

측정 결과: [m3-mutation-results.md](../m3-mutation-results.md)(20개 중 테스트 20, 실제 데이터 대조 16).

M1의 변이 46개는 TS 엔진 대상이었고 Rust에는 다시 하지 않았다. 새 규칙에 아래 변이를 Rust에 넣어 골든·불변식·대조가 잡는지 측정해 기록한다(`docs/m1-mutation-results.md` 형식). 기존 46개를 Rust로 옮기는 일은 범위 밖으로, 원하면 별도로 한다.

| 변이 | 기대하는 탐지 |
|---|---|
| 경계 판정 `>`를 `>=`로 | 단위 시험(합성으로는 잡히지 않음, INV-33 칼날 제외의 한계) |
| 경계를 자산 id가 아니라 인덱스로 조회 | INV-24, 골든 |
| 위쪽 경계를 아래쪽에도 사용 | 골든 |
| 경계가 달력 규칙에도 적용 | INV-34 |
| `partial` 복원이 경계 값으로 | 골든, INV-05 |
| `μ`에 현금 포함 | 골든, 대조 |
| 수준 채우기를 부족분 비례로 | 골든, INV-36 |
| `N` 대신 총액 `C`로 채움 | INV-35 |
| 납입 원가를 `buy_a` 대신 목표 비중으로 | INV-40 |
| 공제를 사건마다 적용 | INV-38 |
| 연도 초기화 누락 | 골든, INV-38 |
| 손실을 0으로 잘라 통산 안 함 | INV-38, INV-40 |
| 환급 하한 0 | INV-38, INV-43 |
| 해 구간 상한을 `total`로 | `korea_tax_refund_raises_post_value` |
| `fxMode='none'`에 `κ = fx_시작일` | INV-40 |
| 취득 환율을 양도일로 | 골든, INV-40 |
| 재투자 분배를 원화 원가에서 누락 | INV-40 |
| FIFO를 LIFO로 | 골든 |
| 분배 로트 누락 | INV-41 |
| 원천징수가 경로에 들어감 | INV-42 |

## 확인하지 못하는 것 (한계로 남긴다)

- 세제의 정확성은 완료 조건이 아니다(결정 기록). 계산이 "계약대로"임을 확인할 뿐 세법과 맞는지는 확인하지 않는다. 그래서 화면에 추정으로 표시한다.
- 실제 데이터 대조(`check:data`)는 원본 체크아웃에서만 돈다. 워크트리 결과는 근거가 되지 못한다.
- 골든과 Python은 같은 계약 문장을 읽는다. 계약 문장 자체의 오독은 어느 쪽도 잡지 못한다. `data-auditor`가 계약을 처음 읽는 독자로 그 위험을 일부 줄인다.
