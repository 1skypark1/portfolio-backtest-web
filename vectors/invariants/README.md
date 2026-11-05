# 돈 회계 불변식 스위트 (M1)

손으로 계산한 정답 없이 **돈 회계 버그를 잡는** 테스트 벡터다. 정답 숫자 대신 결과 안의 항등식, 입력을 바꿨을 때의 대칭성, 단순한 재생 오라클을 쓴다. 손계산 골든은 `vectors/golden/`(다른 세션), Python 독립 계산기 대조는 `scripts/verify_engine.py`가 맡는다.
M2의 `crates/pbl-engine`이 같은 파일을 읽어 불변식을 확인한다(러너 `crates/pbl-engine/tests/invariants.rs`). 아래의 TS 러너와 생성기는 M1 시점의 기록이다. TS 엔진은 M2에서 제거했고 `cases.json`은 고정 파일이며 생성기는 git 이력(`e0916e3`까지)에만 있다.

| 파일 | 내용 |
|---|---|
| `invariants.md` | 불변식 43개(INV-32~43은 M3)의 명세: 식, 적용 케이스, 허용오차, 잡으려는 버그. 언어 독립 |
| `cases.json` | 합성 데이터셋 9개(D09는 M3)와 케이스 208건(152건 + M3 56건). **생성해서 저장한 파일**이다. Rust는 재생성하지 않고 이 파일을 읽는다 |
| `crates/pbl-engine/tests/invariants.rs` | Rust 러너. `cases.json`을 읽기만 한다(생성기는 M2에서 TS 엔진과 함께 제거했다) |

실제 데이터(`data/`, `public/data`)는 쓰지 않는다. 모든 입력은 아래 PRNG로 만든 합성 값이다. 그래서 이 스위트는 워크트리와 데이터 없는 환경에서도 전부 돈다(`npm test`의 일부).

## 실행

```bash
cargo test -p pbl-engine --test invariants
```

실패하면 `INV-07 [c042-D02] value[17]: actual … expected …`처럼 불변식 번호, 케이스 id, 어디가 어긋났는지가 바로 나온다.
마지막 `summary` 테스트는 불변식별 적용 케이스 수와 허용오차 사용량의 최댓값을 `cargo test -p pbl-engine --test invariants -- --nocapture`로 보여 준다. 같은 테스트가 "기대한 위반만 정확히 났는가"(예기치 않은 위반 0, 기대 위반이 모두 확인됨)도 단언한다.

`cases.json`은 고정 파일이다. M1의 생성기는 TS 엔진과 함께 제거했고 git 이력(`e0916e3`까지)에만 있다. 케이스를 바꿔야 하면 새 케이스를 파일에 더하고 이유를 기록한다.

## cases.json

```
{ "schemaVersion": 1,
  "generator": { "prng": "mulberry32", "seed": 20261104, "normal": "(u1+u2+u3+u4-2)*1.7320508075688772" },
  "expectedFailures": [ { "invariant", "caseId", "note" } ],
  "datasets": { "D01": Dataset, ... },                 // 계약 §3 형식
  "cases": [ { "id", "dataset", "portfolio", "options", "expectFailure", "tags", "family"?, "reason"? } ] }
```

`family`와 `reason`은 M3 케이스(c153~)만 가진다(아래 "M3 케이스 56건"). `portfolio`에는 `bounds`, `options`에는 `contributionPolicy`·`taxMode`·`taxDeductionKrw`가 들어갈 수 있다.

사람이 diff를 읽도록 데이터셋 하나와 케이스 하나를 한 줄에 쓴다. 수익률은 소수 8자리(계약 §3), 환율은 소수 2자리, CPI는 소수 3자리로 반올림해 저장했다. 숫자 표기는 JSON 그대로 읽으면 된다(double 왕복에 손실이 없다).

**읽는 쪽의 전제 둘.** Rust에서 `cases.json`을 읽을 때 지켜야 한다.
- **객체 키 순서를 보존한다.** `reversed`, `padded`와 자산 순서(`assetIds`, `targetWeights`, 열 순서)는 `portfolio.weights`의 JSON 키 순서에 의존한다. `serde_json`은 `preserve_order` 기능을 켜서 읽어야 한다(기본은 키를 정렬한 맵이라 순서가 사라지고 INV-24의 `reversed`가 아무것도 바꾸지 못한다). 데이터셋의 `assets` 키 순서는 결과에 영향이 없다(`padded`가 고르는 자산은 id의 사전순으로 정한다).
- **double을 왕복 정확하게 읽는다.** TS 결과와 Rust 결과를 값으로 대조하려면(허용오차 0 비교를 포함해) `serde_json`의 `float_roundtrip` 기능이 필요하다. 기본 파서는 마지막 자리에서 1 ulp 틀릴 수 있다.
`expectFailure`는 케이스가 성공해야 하면 null, 거절돼야 하면 그 `FailureReason`이다. `tags`는 사람이 읽는 표지이고 러너는 쓰지 않는다.

## 재현: 생성 알고리즘

**PRNG: mulberry32.** 32비트 상태 하나, 시드 `20261104`.

```js
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
```

난수 하나 `u`는 `[0, 1)`의 double이다. 유도 연산은 다음뿐이다. 초월함수를 쓰지 않아 플랫폼에 따라 값이 달라지지 않는다.

| 이름 | 정의 |
|---|---|
| `uniform(lo, hi)` | `lo + u·(hi − lo)` |
| `int(lo, hi)` | `lo + floor(u·(hi − lo + 1))`, 양끝 포함 |
| `chance(p)` | `u < p` |
| `pick(list)` | `list[floor(u·길이)]` |
| `normal()` | `(u₁+u₂+u₃+u₄ − 2) · 1.7320508075688772` (평균 0, 분산 1에 가까운 근사. 꼬리는 ±3.46으로 잘림) |
| `shuffle(list)` | Fisher–Yates: `i = 길이−1 … 1`에서 `j = floor(u·(i+1))`, `list[i]`와 `list[j]` 교환 |
| `round8(x)` | `Math.round(x·1e8) / 1e8` |

**생성 순서**(한 스트림을 순서대로 소비한다). 1) 데이터셋 `D01…D08`을 차례로 만든다. 2) 무작위 케이스를 데이터셋별 계획(`D01 24, D02 16, D03 16, D05 24, D06 14, D07 8`)대로 만든다. 3) 명시 케이스를 정해진 순서로 덧붙인다. 정확한 순서와 상수는 테스트 파일의 `generateSuite()`가 기준이다.

**이 설명만으로는 `cases.json`을 다시 만들 수 없다.** 한계가 둘 있다.
1. 생성 알고리즘이 문서에 다 있지 않다. 휴장 건너뛰기에서 휴장일에도 난수를 쓴다(평일마다 `holidayRate`용 `u` 하나를 먼저 뽑고, 그 날이 닫혀 있어도 소비한다), 월 첫 평일에서 월초 장기 휴장 판정에 `u`를 쓰며 그 날도 건너뛴 평일에 들어간다, 점프 부호는 `u < 0.5`이면 −, 자산이 바깥 루프이고 행이 안쪽 루프다, 데이터셋별 `holidayRate`·`μ`·`σ`·점프 크기·분배 범위, 케이스 단계의 난수 소비 순서(요청 시작·종료일, 규칙, 비용, 세금 등을 뽑는 순서와 성공하지 못한 케이스를 버리고 다시 뽑는 규칙)는 `generateSuite()`와 `DATASET_SPECS`에만 있다.
2. 무작위 케이스는 **TS 엔진이 성공한 것만 남긴다.** 엔진의 거절 판정을 같은 쓰임으로 재현하지 않으면 어느 난수가 버려졌는지 알 수 없어 뒤 케이스가 어긋난다. 따라서 TS 엔진 없이는 같은 파일이 나오지 않는다.

그래서 Rust는 `cases.json`을 **읽기만** 해야 한다. 재생성하지 않는다. 파일이 이 저장소의 기준 입력이고, TS 러너의 바이트 일치 테스트가 생성기와의 일치를 지킨다.

**달력.** 시작일부터 평일을 하루씩 훑는다. 평일마다 `u`를 뽑아 `holidayRate` 미만이면 휴장으로 뺀다. 새 달의 첫 평일에서 `closureRate`로 `u`를 뽑아 걸리면 다음 `int(2,5)`개 평일을 닫는다(D06만 `closureRate 0.5`, 월초 장기 휴장). 휴장 간격이 달의 경계에 걸리는 경우가 이렇게 생긴다.
**자산 수익률.** 행 `i = 1…n−1`마다 항상 난수 8개를 쓴다(`normal` 4, 점프 확률, 점프 부호, 점프 크기, 분배 크기). 모드에 따라 일부는 버린다.
- `normal`: `pr = μ + σ·normal()`, 점프 확률이 걸리면 `pr += ±jumpSize·(0.5 + 0.5·u)`, `pr = max(pr, −0.6)`. `quarterly`이면 `i mod 63 = (20 + 7·자산순번) mod 63`인 날 `y = round8(0.002 + u·0.01)`를 분배로 기록하고 `r = round8((1+pr)(1+y) − 1)`, 아니면 `r = round8(pr)`.
- `pureDist`: `y = round8(lo + u·(hi − lo))`, `r = y`. 가격이 움직이지 않고 매일 분배만 한다. 음수 `y`(T-bill 음수 금리)도 있다.
- `decline`: `r = round8(−|μ + σ·normal()|)`. 모든 수익률이 0 이하.
- `zero`: `r = 0`.
- 행 0은 null. `CRASH`는 220번 행의 수익률이 −1(전액 손실). `N`은 0…90번 행이 null이고 `actualFrom`이 90번 행 날짜, `X`는 150번 행까지 `PROXY_ASSET` 세그먼트 뒤 `ACTUAL_ETF`, `Z`는 `actualFrom = null`.
**무위험·환율·CPI.** 무위험은 행마다 `uniform(rf)`를 `round8`하고 행 0은 null. 환율은 `fx ← fx·(1 + σ_fx·normal())`을 소수 2자리로 반올림(D05는 250번 행에서 ×1.06). CPI는 달마다 `×(1 + uniform(cpiGrowth))`(D05는 10번째 달을 통째로 빼서 `cpi_missing_month`가 난다).
**D08.** 만든 뒤 환율 40–42번 행과 무위험 120번 행을 null로 바꾼다(null 거절 케이스용).

### 데이터셋

| id | 기간(행 수) | 자산 | 의도 |
|---|---|---|---|
| D01 | 2019-01-02…2020-09-29 (440) | S, B, G, T(분배만), E(분기 분배) | 잔잔한 혼합. 주식·채권·금·단기채·배당주 |
| D02 | 2020-02-03…2021-07-26 (380) | V1–V3(σ 2–3.5%, ±20% 점프), V4, CRASH(−100% 하루) | 변동성 큰 구간. 밴드가 자주 걸린다. 부분 전액 손실 |
| D03 | 2018-06-01…2020-01-23 (420) | P1–P3(분배만), N1(음수 분배), Q(수익률 0), M(분기 분배) | 가격 이익 없음 → 세금 0 불변식(INV-18) |
| D04 | 2017-03-01…2019-03-19 (520) | N(null 접두), X(대체→실제), Y, Z(실제 없음), W | `actualFrom` 이전 null, `actualOnly` 공통 시작일, 거절 |
| D05 | 2018-01-03…2020-03-13 (560) | U1–U4 | 환율 변동(점프 포함)·CPI 변동(빠진 달 포함). `fxApplied`, `real` |
| D06 | 2021-11-15…2023-05-08 (330) | H1–H3 | 월초 장기 휴장이 있는 달력, 복합 규칙 |
| D07 | 2022-01-03…2023-03-01 (300) | L1–L3 | 모든 수익률 ≤ 0(손실 매도 세금 0) |
| D08 | 2023-01-03…2023-07-06 (130) | A, B | 환율·무위험 null 거절 |

### 케이스 152건

무작위 혼합 102건(요청 시작·종료일은 때로 휴장일, 규칙 13종 중 하나, 초기금 0 약 8%, 납입 약 절반, 비용·세금 유무, 재투자 ON/OFF, `fxApplied` 약 20%, `real` 약 20%, `actualOnly` 약 20%, 포트폴리오별 규칙 덮어쓰기 약 10%. 엔진에서 성공한 것만 남김)과 명시 케이스 50건(분배만 하는 자산에서 매도가 일어나는 세금 케이스, 전액 손실 하루가 있는 자산, 초기금 0, 납입이 포트폴리오보다 훨씬 큰 케이스, 매수 후 보유, 장기 주기, 자산 하나, `actualOnly` 이동, 재투자 OFF 현금이 환율에 따라 움직이는 4건, 거절 11건). 거절 11건의 사유는 7가지(`null_gap` 5건, `no_actual_data`, `invalid_weights`, `unknown_asset`, `invalid_options`, `empty_range`, `total_loss`)이다. **다루지 않는 사유**는 `invalid_dataset`, `invalid_rule`, `cpi_unavailable`, `non_finite_result`다(거절 사유 11가지 가운데 4가지. 이 스위트는 이 사유들을 검사하지 않는다).
적용 현황(`summary` 테스트가 출력): 불변식당 적용 케이스 수는 INV-28이 11건으로 가장 적고(자산 하나이고 규칙 `none` 아님), INV-07과 INV-20이 16건, 나머지는 19건 이상이다. 어떤 불변식도 조용히 적용되지 않게 `coverage` 테스트가 최소 케이스 수와 이벤트·세금·매도·현금 유무를 확인한다.

새 불변식 INV-30, INV-31이 실제로 일하는 정도는 `coverage`의 하한이 지킨다. 아래는 관측값(하한): 허용된 날 540행(400, `calendar`/`interval`, INV-30), 이탈한 판정 행 291행(200, INV-31의 "이탈하면 사건이 있다"), 이탈하지 않은 판정 행 1만 1,964행(5,000, "사건이 없다"), 복원 행 50행(30), 이탈이 있는 케이스 수(25). INV-22와 INV-23은 사건 직전 날(22)과 사건 날(23)을 컷으로 274건씩 검사하고(200), 그중 밴드·복합 사건이 있는 케이스가 34건이다(25). 재투자 OFF 현금이 환율에 따라 움직이는 매수 후 보유 케이스(INV-07)는 5건이다(4).

### M3 케이스 56건 (c153~c208, 데이터셋 D09)

`cases.json`은 고정 파일이므로 데이터셋 D01~D08과 앞의 152건은 그대로 두고 **끝에 덧붙였다.** 새 케이스는 `family`(`bounds`, `shortfall`, `korea`)와 `reason`(왜 이 입력인가)을 가진다. 러너는 `family`로 테스트를 가른다. `inv_01`~`inv_32`와 `coverage_*`, `summary`는 `family`가 없는 152건에서만 돌고, `inv_33`·`inv_34`는 152건과 `bounds` 가족에서 돈다. 가족마다 `m3_<가족>_*` 테스트가 따로 있어서 아직 구현되지 않은 규칙이 다른 가족을 가리지 않는다(`m3_bounds_cases_satisfy_inv_01_to_34`, `m3_shortfall_cases_satisfy_inv_01_to_36`, `m3_korea_cases_satisfy_inv_01_to_43_except_the_fifo_columns`, 새 불변식마다 `m3_shortfall_inv_35_*` ... `m3_korea_inv_43_*`, FIFO 열이 필요한 INV-41은 `m3_fifo_inv_41_*`). 각 테스트는 먼저 "결과를 기대한 케이스가 결과를 냈는가"를 보고, 못 냈으면 엔진의 사유와 함께 실패한다(규칙이 없어서 케이스가 조용히 빠지는 일이 없다). 사람이 읽는 `reason`과 `tags`는 러너가 쓰지 않는다. 입력은 모두 명시한 값이고 D09만 `random.Random(20261105)`로 한 번 만들어 그대로 저장했다(재생성하지 않는다).

| 가족 | 건수 | 내용 |
|---|---|---|
| `bounds` | 18 | band·composite 11건(full/partial, 한쪽만·양쪽·좁은 경계, 수수료·세금·납입(target), `fxApplied`, `real`, 재투자 OFF, −100% 하루 자산, 하락장), 효력 없는 `bounds_unused` 3건(`calendar`, `none`, `interval`), 거절 4건(`invalid_bounds`: 목표 밖, 비중 0 키, `null`, 문자열). 경계가 사건 날짜를 바꾸는 케이스가 9건이다 |
| `shortfall` | 14 | 규칙 `none`·`calendar`·`band`·`composite`·`interval`, 비용·세금, 재투자 OFF 현금(매일 분배 D03), `fxApplied`, `real`, 납입이 포트폴리오보다 훨씬 큼(μ = H+N), −100% 하루 자산, 초기금 0, 자산 하나, `bounds`와 함께 |
| `korea` | 24 | 규칙 5종, 공제 0·250만·100만·매우 큼(1e12), `fxApplied`/`none`, 재투자 ON/OFF, 납입 target/shortfall, `real`, 환급이 생기는 변동 데이터(D02), 원가가 잘리는 D09(`basisClipped`), 사건이 하나뿐인 케이스(INV-41), `fxApplied`·공제 0·손실 없는 D09(INV-39), `fxMode none`의 환율 null 거절 1건 |

**D09**(2020-11-02 ~ 2021-04-16, 120행): G1·G2는 꾸준히 오르는 자산(G2는 분기 분배), N은 손실 자산, Q는 열 거래일 동안 두 배가 된 뒤 70번 행에 분배 `y = −0.6`(가격 0%)이다. 재투자 ON이면 이 음수 분배가 원화 원가를 0 아래로 내려 `basisClipped`가 켜진다(해석 확정 14.2는 D01~D08의 음수 분배(T-bill, `y` ≈ −1e-4)로는 닿지 않는다). 환율은 꾸준히 오른다(손실 매도가 없는 `fxApplied` 케이스가 INV-39를 채운다).

**경계에 정확히 붙인 경계(`minPct = maxPct = 목표`)를 케이스에 쓰지 않았다.** 처음 넣었다가 INV-14(규모 불변)가 걸렸다: 전체 복원 직후의 비중이 목표와 반올림 오차 하나 차이라 `w > maxPct/100`이 마지막 비트에 따라 달라지고, 판정이 하루 어긋나 값이 달라졌다. 엔진 버그가 아니라 입력이 수치적으로 불안정한 것이다. 계약상 이 경계는 유효하고(경계 사례 표) 골든 `bounds_pinned_to_target_any_drift_breaches`가 이 사례를 고정한다. 케이스 c166은 ±0.2%p로 붙였다.

## 엔진 위반

원본 TS 엔진에서 31개 불변식 모두 152건에서 위반 없음.

**M3(Rust, 이 브랜치).** INV-32~34와 `bounds` 가족(INV-01~34 전부)은 위반 없이 통과한다. INV-35~43과 `shortfall`·`korea` 가족은 규칙이 아직 `invalid_options`로 거절되어 시험이 실패한다. 실패는 `m3_*` 테스트가 첫 줄에 엔진의 거절 사유를 보여 주는 형태다(`[c185-D01] expected a result, got invalid_options: ...`). 엔진을 맞춰 통과시키지 않았다. INV-35~43의 Rust 검사는 엔진으로 한 번도 돌지 않았다. 대신 같은 식을 Python으로 옮겨(저장소에 넣지 않음) 계약만으로 쓴 정확 산술 시뮬레이터의 결과 56건에 돌려 위반이 없음을 확인했고, Rust 쪽 보조 함수(이전 행에서 보유를 다시 쌓기, 원화 원가 재생)는 엔진이 이미 있는 기능으로 따로 시험했다(`m3_helpers_*`). 계획의 후보 중 틀린 불변식은 찾지 못했고, 아래 두 곳을 계획보다 넓게 썼다.
- INV-14, INV-24: 원화 필드(`taxEstimate`, 사건의 `realizedGainKrw`·`taxKrw`)는 큰 항의 차라 합산 순서나 곱셈에서 반올림 오차가 결과 크기보다 커질 수 있어 `1e-8`로 비교한다(나머지는 기존 허용오차). INV-14는 `korea`에서 공제도 같은 배수로 키운다.
- INV-31 3항의 "사건 없음" 분기는 비중이 거래 후 비중과 같을 뿐 아니라 현금 비중도 0이어야 한다(재투자 OFF 현금이 남았다면 편입 체결이 생긴다).

| 불변식 | 케이스 id | 기대 / 실제 | 판정(엔진 버그 / 명세 해석) 근거 |
|---|---|---|---|
| (없음) | | | |

위반을 발견하면 이 표에 적고 테스트 파일의 `EXPECTED_FAILURES`에도 `{invariant, caseId, label, note}`로 올린다. `label`은 위반 메시지에서 첫 `': '` 앞부분이다(`INV-07 [c042-D02] value[17]: actual …`이면 `value[17]`). 그러면 `cases.json`의 `expectedFailures`로 나가 TS와 Rust가 같은 목록을 쓴다. 러너는 `(불변식, 케이스, label)`이 모두 같은 위반만 허용하므로 같은 쌍에 새 위반이 생겨도 가려지지 않는다. 목록에 없는 위반, 더 이상 실패하지 않는 항목(제거 필요), 존재하지 않는 불변식 id나 케이스 id(오타), 빈 `label`·`note`, 중복을 모두 실패로 센다. `summary` 테스트는 "기대한 위반이 모두 확인됐고 그 밖의 위반은 0"을 정확히 단언한다. 허용오차를 늘려 통과시키지 않는다.
명세가 틀렸다고 판명되면 `invariants.md`를 고치고 근거를 이 절에 남긴다.

생성 중에 명세를 고친 곳은 두 곳이다. 둘 다 엔진 버그가 아니라 처음 쓴 명세의 오류였다.
- INV-21: `dataMode = actualOnly`인 원 실행에서 요청 시작일이 실제 시작일보다 앞서면 `extended`와 시작일이 달라 같지 않다. 비교 기준을 결과 시작일이 아니라 "요청 시작일 이후 첫 거래일 `s0`"로 바꿨다.
- INV-07 적용 케이스가 8건에 못 미쳐 매수 후 보유 명시 케이스를 4건 더했다(명세는 그대로).

새 컨텍스트의 독립 검토(Opus)가 지적한 것을 고친 곳이다. 엔진은 어느 쪽에서도 위반하지 않았다.
- INV-23의 "컷 다음 날 사건" 조항은 논리 오류였다. `trunc`의 결과는 종료일이 컷이라 컷 다음 날 사건을 가질 수 없는데, 원 결과의 컷 다음 날 사건과 비교했으므로 올바른 엔진도 컷 위치에 따라 거짓 위반이 났다(비율 0.6에서만 우연히 0건). 지금은 `trunc`가 컷 이전 사건만 비교하고 컷 다음 날 조항은 `future`(INV-22)에만 둔다. INV-22는 케이스마다 "사건 직전 날"도 컷으로 써서 조항이 비지 않게 했고, INV-23은 "사건이 마지막 날인" 컷을 써서 종료일 의존 버그(M46)를 잡는다.
- INV-04와 INV-05는 "있는 사건이 허용된 날인가"만 보았다. 일정을 부분집합으로 줄이거나(M42, M43) 누락해도, 이탈이 없는데 밴드가 발동해도(M41) 통과했다. 완전성을 INV-30, INV-31로 추가했다.
- INV-07은 `fxApplied`를 제외했고, INV-01은 `contributionCash`가 같은 값으로 쌓여 장부가 스스로 맞으므로 재투자 OFF 현금의 환율 손익 누락(M44)을 어느 쪽도 잡지 못했다. INV-07의 재생을 `fxApplied`로 넓혔다. 이를 위해 재투자 OFF 현금이 환율에 따라 움직이는 매수 후 보유 케이스 4건을 `cases.json` 끝에 더했다(c149–c152. 기존 케이스 id는 그대로. 생성기는 이 4건을 `generateSuite()` 끝에 덧붙이는 것으로만 바꿨다).
- INV-24는 명세(padded 자산 = 키 사전순 첫째)와 러너(삽입 순서)가 달랐다(성공 137건 중 47건에서 다른 자산). 러너를 명세에 맞췄다. `reversed` 비교는 `correlation`, `reliability`, `targetWeights`, 사건의 `preValue`·`postValue`·`turnover`·`preCashWeight`까지 넓혔고 허용오차 두 묶음을 명세와 일치시켰다.
- `EXPECTED_FAILURES`는 오타 id를 검사하지 않았고 같은 (불변식, 케이스)의 새 위반을 가렸으며 summary가 `found.length >= expected.length`라는 약한 단언이었다. 위 "엔진 위반" 절의 규칙으로 바꿨다.

## 변이 시험

목적: 일부러 넣은 돈 회계 버그를 이 스위트가 잡는지 본다. `src/engine/simulate.ts`(M39–M40은 `metrics.ts`)에 버그를 하나씩 작업 트리에 임시로 넣고(문자열 치환, 치환 대상이 정확히 한 군데인지 확인) 불변식 테스트만 돌렸다. 한 번 돌 때마다 해당 파일을 원상 복구했고, 마지막에 `git diff src/engine/*.ts`가 비어 있음을 확인했다. 31개 불변식으로 한 재측정(M41–M46 포함)은 같은 작업 트리를 다른 작업이 쓰고 있어서 `src`를 복사한 디렉터리에서 같은 치환으로 돌렸다. 아래 표의 "실패한 불변식"은 31개 불변식으로 다시 잰 값이다. M01–M40의 "기존 테스트 실패 수"는 처음 잰 값을 그대로 둔다.
"기존 테스트"는 `src/engine` 아래 이 스위트를 뺀 기존 테스트 전부(실제 데이터 테스트는 이 환경에서 건너뜀)다. 실패한 테스트 수를 적었다.

| 번호 | 파일 | 넣은 버그 | 실패한 불변식 | 개수 | 기존 테스트 실패 수 |
|---|---|---|---|---|---|
| M01 | simulate.ts | contribution cost counted but not charged (net = flow) | 01, 02, 07, 09, 16, 29 | 6 | 6 |
| M02 | simulate.ts | contribution cost neither charged nor counted (two replacements, see the appendix) | 02, 07, 09, 16, 29 | 5 | 5 |
| M03 | simulate.ts | tax left out of the post-trade solve (tax still reported) | 01, 03, 09, 11, 17 | 5 | 5 |
| M04 | simulate.ts | reinvested distribution not added to the cost basis | 18, 29 | 2 | 2 |
| M05 | simulate.ts | cost equation solved with V instead of V' (post = V - c*sum|a V - h|) | 01, 03, 09, 11, 17 | 5 | 6 |
| M06 | simulate.ts | slippage charged twice | 02, 03, 07, 09, 10, 15, 16, 29 | 8 | 1 |
| M07 | simulate.ts | event turnover counts buys only | 01, 03, 09, 11, 24 | 5 | 5 |
| M08 | simulate.ts | loss sells earn a tax credit (no max(0, gain)) | 02, 03, 09, 11, 17, 18, 29 | 7 | 0 |
| M09 | simulate.ts | reinvest off: paid distribution stays in the position as well as in cash | 01, 03, 07, 09, 11, 18 | 6 | 5 |
| M10 | simulate.ts | contribution not added to invested | 01, 02, 07, 08 | 4 | 4 |
| M11 | simulate.ts | contribution buys only the first asset | 07, 24, 29 | 3 | 2 |
| M12 | simulate.ts | TWR starts at 1 instead of 1/(1+c) | 10, 11 | 2 | 2 |
| M13 | simulate.ts | daily-return cost measured against yesterday's value | 09 | 1 | 4 |
| M14 | simulate.ts | cash not swept at a rebalance (stays as cash and as positions) | 01, 05, 09, 11, 30, 31 | 6 | 3 |
| M15 | simulate.ts | an extra contribution on the day after the start | 04, 07, 08, 09, 12, 29 | 6 | 11 |
| M16 | simulate.ts | returns read one day ahead (look-ahead) | 07, 18, 22, 29 | 4 | 114 |
| M17 | simulate.ts | average cost not reduced after a sale | 29 | 1 | 1 |
| M18 | simulate.ts | purchases at a rebalance not added to the cost basis | 18, 29 | 2 | 0 |
| M19 | simulate.ts | totalCost not converted to display units (real mode) | 01, 02 | 2 | 0 |
| M20 | simulate.ts | tax computed on the whole sale, not on the gain | 01, 03, 09, 11, 17, 18, 29 | 7 | 5 |
| M21 | simulate.ts | slippage ignored on contributions | 01, 02, 07 | 3 | 3 |
| M22 | simulate.ts | fx contribution converted at the wrong day (start rate) | 07, 08, 09, 12 | 4 | 2 |
| M23 | simulate.ts | tax left out of the day's cost (`dayCost`): holdings and the event still carry it, but the daily return and TWR ignore it | 09, 11 | 2 | 1 |
| M24 | simulate.ts | distribution yield sign flipped in the reinvest-off payout | 07, 29 | 2 | 5 |
| M25 | simulate.ts | partial band: the non-breached share the remainder by target, not by value | 05 | 1 | 3 |
| M26 | simulate.ts | composite restore day follows the band policy instead of a full restore | 05, 31 | 2 | 2 |
| M27 | simulate.ts | reinvested distribution also credited to cash (double count) | 01, 06, 07, 09, 11, 20, 28 | 7 | 3 |
| M28 | simulate.ts | next day's return base is the pre-flow value | 09, 11, 27 | 3 | 8 |
| M29 | simulate.ts | quarterly rebalance in months 1,4,7,10 (wrong month set) | 04, 30 | 2 | 5 |
| M30 | simulate.ts | interval counted from January, not from the start month | 04, 30 | 2 | 1 |
| M31 | simulate.ts | zero-trade checks count as rebalance events | 03, 05, 14, 15, 19, 21, 24, 25, 26, 28 | 10 | 1 |
| M32 | simulate.ts | cash P&L not converted to display units | 01 | 1 | 0 |
| M33 | simulate.ts | band decision uses the previous day's weights (stale decision) | 05, 31 | 2 | 11 |
| M34 | simulate.ts | contribution cost counted on the gross flow | 01, 02, 07 | 3 | 3 |
| M35 | simulate.ts | initial purchase without cost (v0 = initial) | 01, 02, 07, 11, 16, 29 | 6 | 8 |
| M36 | simulate.ts | contribution not added to the cost basis | 18, 29 | 2 | 1 |
| M37 | simulate.ts | calendar rebalance allowed on the last data day | 04 | 1 | 2 |
| M38 | simulate.ts | the event's reported cost is half of c * turnover (`cost = c * turnover * 0.5`), while the post-trade value was solved with the full cost | 01, 03, 09, 11 | 4 | 5 |
| M39 | metrics.ts | CAGR uses 365 days instead of 365.25 | 13 | 1 | 0 |
| M40 | metrics.ts | volatility annualised with sqrt(250) | 13 | 1 | 0 |
| M41 | simulate.ts | band: a decision is made even without a breach (the band rule fires every day) | 24, 31 | 2 | 10 |
| M42 | simulate.ts | quarterly calendar only in June and December (a subset of the month set) | 30 | 1 | 3 |
| M43 | simulate.ts | interval period doubled (2 * months) | 30 | 1 | 3 |
| M44 | simulate.ts | fxApplied: cash held back from reinvestment does not move with the exchange rate (cashMove = 0) | 07 | 1 | 1 |
| M45 | simulate.ts | band executes only if the first asset is still breached on the execution day (reads the execution-day value) | 04, 05, 22, 24, 31 | 5 | 16 |
| M46 | simulate.ts | calendar and composite month-end test takes the run's end for the data end (i < e) | 23, 30 | 2 | 9 |

**요약.** 버그 46개(`simulate.ts` 44, `metrics.ts` 2)를 모두 이 스위트가 잡았다. 한 버그당 평균 3.4개, 중앙값 2.5개 불변식이 실패한다. 하나의 불변식만 잡은 것은 M13, M17, M25, M32, M37, M39, M40, M42, M43, M44다. 각 불변식은 적어도 한 버그에서 실패했다. M41–M46은 독립 검토 뒤에 더한 변이다(M41–M44는 검토자가 찾은 것이고 M45, M46은 INV-22의 "컷 다음 날"과 INV-23의 "사건 날 종료" 조항이 비어 있지 않은지 보려고 더했다).
- **처음에 놓친 것.** 불변식 28개로 돌린 첫 시험에서 M17(매도 뒤 평균단가를 줄이지 않음)이 아무 불변식에도 걸리지 않았다. 세금의 크기를 직접 확인하는 식이 없었기 때문이다. 이를 잡으려고 **INV-29(평균단가 세금 재생)** 를 추가했다. 추가한 뒤 M17은 INV-29에서 실패한다. 그 전까지 분배 원가·매수 원가 버그(M04, M18, M36)는 가격 이익이 없는 데이터에서만 도는 INV-18에만 걸렸고, 지금은 INV-29도 걸친다.
- **검토에서 놓친 것.** 독립 검토자가 메모리 변이로 확인했다: quarterly를 6·12월에만 실행(M42), interval 주기를 두 배(M43), 이탈 없이도 밴드가 매일 발동(M41)은 29개 불변식 모두를 통과했다. INV-04·05는 "있는 사건이 허용된 날인가"만 보았기 때문이다. 재투자 OFF 현금의 환율 손익 누락(M44)도 INV-01(장부가 스스로 맞음)과 INV-07(`fxApplied` 제외)을 모두 통과했다. 완전성 INV-30·INV-31과 INV-07의 확장으로 각각 잡힌다. 그리고 INV-23의 거짓 위반을 고치면서 INV-23이 잡던 변이가 사실은 그 거짓 조항에 걸린 것임이 드러났다(M14, M16, M33이 INV-23에서 더 이상 실패하지 않는다). 그래서 사건 날을 종료일로 삼는 컷을 넣고 종료일 의존 변이 M46으로 INV-23을 확인했다. INV-23이 잡는 변이는 M46뿐이다(M46은 INV-30도 잡으므로 INV-23만의 방어는 아니다).
- **기존 테스트가 못 잡은 것.** 기존 `src/engine` 테스트 299건(건너뜀 37건 포함, 실제 데이터 테스트 제외)이 M08, M18, M19, M32, M39, M40를 놓쳤다. M08(손실 매도에 세금 환급), M18(리밸런싱 매수를 원가에 안 더함), M19(`real`에서 `totalCost` 환산 누락), M32(`real`에서 현금 손익 환산 누락)는 돈 회계 버그이고, M39·M40은 CAGR 일수 기준과 √252 상수를 바꿔도 기존 테스트가 통과한다는 뜻이다(지표 상수를 숫자로 고정하는 테스트가 없다). 이 둘은 이 스위트의 INV-13이 잡는다. 기존 테스트의 이 구멍은 이 브랜치에서 고치지 않았다(`src/engine/__tests__`의 다른 파일은 범위 밖). M41–M46은 기존 테스트가 모두 잡았다.
- **단일 방어선.** 부분 복원의 배분(M25)은 INV-05 하나, 데이터 마지막 날 실행(M37)은 INV-04 하나에만 걸린다. 일정의 부분집합(M42, M43)은 INV-30 하나, 재투자 OFF 현금의 환율 손익(M44)은 INV-07 하나가 지킨다.
- **재현.** 치환은 아래 부록의 `-` 줄을 `+` 줄로 바꾸는 것이다(원문에 정확히 한 군데). 한 치환은 이어진 `-` 줄 묶음 하나와 바로 뒤의 `+` 줄 묶음 하나다. 줄 앞의 `- `나 `+ `를 떼고 남은 글자가 원문·치환 텍스트이며, 여러 줄이면 줄바꿈으로 잇는다(첫 줄 앞의 들여쓰기는 쓰지 않는다). 한 변이에 치환이 둘 이상이면 `-` 묶음과 `+` 묶음의 쌍이 이어서 나온다(M02만 그렇다. 소스에서 떨어진 두 곳이다). 시험마다 파일을 원상 복구했고 마지막에 `git diff src/engine/*.ts`가 비어 있음을 확인했다. 치환 자체는 커밋하지 않았다.

### 부록: 변이 치환 목록

```diff
# M01 (simulate.ts)
- const net = flow / (1 + c)
+ const net = flow
# M02 (simulate.ts)
- const net = flow / (1 + c)
+ const net = flow
- totalCost += c * net * dNow
+ totalCost += 0
# M03 (simulate.ts)
- solvePostTradeValue(total, h, alloc, gainRatio, c, taxRate, k, scratch)
+ solvePostTradeValue(total, h, alloc, gainRatio, c, 0, k, scratch)
# M04 (simulate.ts)
- if (reinvest) {
-         basis[a] = basis[a]! + paid
-       } else {
+ if (reinvest) {
+         // dropped
+       } else {
# M05 (simulate.ts)
- const post = solvePostTradeValue(total, h, alloc, gainRatio, c, taxRate, k, scratch)
+ const post = total - c * drift
# M06 (simulate.ts)
- const c = (options.feeBps + options.slippageBps) / 10000
+ const c = (options.feeBps + 2 * options.slippageBps) / 10000
# M07 (simulate.ts)
- turnover += Math.abs(trade)
+ turnover += Math.max(trade, 0)
# M08 (simulate.ts)
- gainRatio[a] = held > 0 ? Math.max(0, 1 - basis[a]! / held) : 0
+ gainRatio[a] = held > 0 ? 1 - basis[a]! / held : 0
# M09 (simulate.ts)
-         h[a] = h[a]! - paid
-         total -= paid
-         cash += paid
+         total -= paid
+         cash += paid
# M10 (simulate.ts)
- invested += flow * dNow
+ invested += 0
# M11 (simulate.ts)
- const buy = target[a]! * net
+ const buy = (a === 0 ? 1 : 0) * net
# M12 (simulate.ts)
- twr[0] = 1 / (1 + c)
+ twr[0] = 1
# M13 (simulate.ts)
- ((1 + market) * dayCost) / (preFlowTotal + flow)
+ dayCost / previousValue
# M14 (simulate.ts)
-     dayCost += cost + tax
-     cash = 0
+     dayCost += cost + tax
# M15 (simulate.ts)
- const firstOfMonth = mi[i - 1] !== monthNow
+ const firstOfMonth = mi[i - 1] !== monthNow || i === s + 1
# M16 (simulate.ts)
- const move = returns[a]![i]! * fxRatio + (fxRatio - 1)
+ const move = returns[a]![Math.min(i + 1, n - 1)]! * fxRatio + (fxRatio - 1)
# M17 (simulate.ts)
- basis[a] = basis[a]! * (next / held)
+ basis[a] = basis[a]!
# M18 (simulate.ts)
- basis[a] = basis[a]! + trade
-       }
-       h[a] = next
+ basis[a] = basis[a]!
+       }
+       h[a] = next
# M19 (simulate.ts)
- totalCost += cost * scale
+ totalCost += cost
# M20 (simulate.ts)
- tax += -trade * gainRatio[a]!
+ tax += -trade
# M21 (simulate.ts)
- dayCost += flow - net
-       totalCost += c * net * dNow
+ dayCost += flow - net
+       totalCost += 0
# M22 (simulate.ts)
- flow = fxApplied ? (contribution * fx[i]!) / fx[s]! : contribution
+ flow = contribution
# M23 (simulate.ts)
-     tax *= taxRate
-     const cost = c * turnover
-     dayCost += cost + tax
+     tax *= taxRate
+     const cost = c * turnover
+     dayCost += cost
# M24 (simulate.ts)
- const paid = (h[a]! * y) / (1 + y)
+ const paid = (h[a]! * y) / (1 - y)
# M25 (simulate.ts)
- else alloc[a] = heldOther > 0 ? (h[a]! / heldOther) * remainder : (target[a]! / targetOther) * remainder
+ else alloc[a] = (target[a]! / targetOther) * remainder
# M26 (simulate.ts)
- execute(i, 'composite_restore', true, pendingDecision, total)
+ execute(i, 'composite_restore', policy === 'full', pendingDecision, total)
# M27 (simulate.ts)
- basis[a] = basis[a]! + paid
-       } else {
+ basis[a] = basis[a]! + paid
+         cash += paid
+       } else {
# M28 (simulate.ts)
- value[row] = total * dNow
-     previousValue = total
+ value[row] = total * dNow
+     previousValue = preFlowTotal
# M29 (simulate.ts)
- return (monthIndex % 12) % months === months - 1
+ return (monthIndex % 12) % months === 0
# M30 (simulate.ts)
- (monthNow - mi[s]!) % intervalMonths === 0
+ monthNow % intervalMonths === 0
# M31 (simulate.ts)
- if (drift <= TRADE_EPSILON * total) return total
+ if (drift < 0) return total
# M32 (simulate.ts)
- cashPnl += cashGain * dNow + cash * (dNow - dPrev)
+ cashPnl += cashGain
# M33 (simulate.ts)
- const out = Math.abs(weights[offset + a]! - target[a]!) > band ? 1 : 0
+ const out = Math.abs(weights[Math.max(0, offset - k) + a]! - target[a]!) > band ? 1 : 0
# M34 (simulate.ts)
- totalCost += c * net * dNow
+ totalCost += c * flow * dNow
# M35 (simulate.ts)
- const v0 = initial / (1 + c)
+ const v0 = initial
# M36 (simulate.ts)
- h[a] = h[a]! + buy
-         basis[a] = basis[a]! + buy
+ h[a] = h[a]! + buy
# M37 (simulate.ts)
- const lastOfMonth = i < n - 1 && mi[i + 1] !== monthNow
+ const lastOfMonth = mi[i + 1] !== monthNow
# M38 (simulate.ts)
- const cost = c * turnover
-     dayCost
+ const cost = c * turnover * 0.5
+     dayCost
# M39 (metrics.ts)
- const DAYS_PER_YEAR_CAGR = 365.25
+ const DAYS_PER_YEAR_CAGR = 365
# M40 (metrics.ts)
- const TRADING_DAYS_PER_YEAR = 252
+ const TRADING_DAYS_PER_YEAR = 250
# M41 (simulate.ts)
- if (any) pendingDecision = i
+ pendingDecision = i
# M42 (simulate.ts)
- return (monthIndex % 12) % months === months - 1
+ return (monthIndex % 12) % months === months - 1 && (months !== 3 || (monthIndex % 12) % 6 === 5)
# M43 (simulate.ts)
- (monthNow - mi[s]!) % intervalMonths === 0
+ (monthNow - mi[s]!) % (2 * intervalMonths) === 0
# M44 (simulate.ts)
- const cashMove = fxRatio - 1
+ const cashMove = 0
# M45 (simulate.ts)
- } else if (isBand) {
-       if (pendingDecision >= 0) {
+ } else if (isBand) {
+       if (pendingDecision >= 0 && Math.abs(h[0]! / total - target[0]!) > band) {
# M46 (simulate.ts)
- const lastOfMonth = i < n - 1 && mi[i + 1] !== monthNow
+ const lastOfMonth = i < e && mi[i + 1] !== monthNow
```

## 한계

- 같은 계약을 읽은 오라클이라 **계약 해석 자체가 틀리면 잡지 못한다**(독립 구현 대조는 `verify_engine.py`의 몫이다). INV-07과 INV-29의 재생은 계약 문장의 직접 구현일 뿐이다.
- 밴드·복합 규칙의 비용·세금 단조성, 재투자 ON/OFF 대소, 환율 적용·실질 환산의 세금은 성립하지 않거나 달러 결과만으로 재생할 수 없어 쓰지 않았다(`invariants.md` 부록).
- `fxApplied`에서는 INV-18과 INV-29(세금 기준이 원화 원가)만 적용하지 않고 나머지는 모두 적용한다. `real`에서는 INV-07, 08, 12, 29를 적용하지 않고 INV-09는 흐름일을 건너뛴다. 환율 적용 세금은 원화 원가 기준 재생이 없어 해당 버그를 이 스위트가 잡는 보장이 약하다.
- **재투자 OFF 현금의 손익.** 원래 이 구멍이 있었다. 계약(해석 확정 9)은 "재투자 OFF 현금의 수익률은 환율 변화뿐"인데, INV-01은 `contributionCash`가 같은 값으로 쌓여 장부가 스스로 맞으므로 그 값이 틀려도 못 잡고, 재생 오라클 INV-07은 `fxApplied`를 제외해서 못 잡았다(M44). INV-07의 재생을 `fxApplied`로 넓혀 해소했다(`ρ = fx_i/fx_{i−1}`로 자산과 현금을 함께 움직이고 `cashPnl`을 `contributionCash`와 대조). 남은 구멍은 `real`이다. 재투자 OFF 현금의 CPI 환산(`cash·(dNow − dPrev)`)은 재생이 없고 INV-01이 장부 항등식으로만 지킨다(M32는 이 중 `contributionCash` 환산을 INV-01이 잡는다).
- 완전성(INV-30, INV-31)은 비중이 목표에서 이탈하는 케이스에서만 누락을 구별한다. 자산 하나이거나 자금이 아직 없는 구간은 기여하지 않는다. INV-31의 "이탈하면 사건이 있다"는 하루 사이 정확히 목표로 돌아오는 이론상의 예외를 합성 데이터에서 만나지 못했다.
- **M3의 한계.** (1) INV-35·36은 `real`을 제외한다(표시 금액이 CPI로 환산되어 이전 행에서 보유를 다시 쌓을 수 없다). INV-40은 `real`에서 사건의 원화 금액과 `basisClipped`만 보고 달러 세금과 미실현은 보지 않는다. INV-43은 `real`에서 `tax = taxKrw/κ`를 보지 않는다(그날 표시 계수를 결과만으로 알 수 없다). (2) INV-39의 적용은 재생이 "손실 매도 없음, 원가 잘림 없음"을 보인 케이스뿐이다(D09 3건). (3) INV-41의 단일 로트 조항은 사건이 하나이고 납입이 없고 분배 재투자가 없는 케이스(D09 1건)에서만 일한다. (4) 목표에 정확히 붙인 경계는 수치적으로 불안정해 대칭성 불변식 입력에 쓰지 않았다(위). (5) INV-37의 "초기금 0의 첫 납입" 조항은 첫 자금 행까지의 접두만 비교한다. 이후는 정책이 달라 같지 않다. (6) 계획의 변이 시험(M3 구현 뒤)은 아직 하지 않았다.
- 합성 데이터라 실제 시장의 꼬리(2008, 2020)와 분배 달력은 없다. 대신 점프·전액 손실·장기 휴장·음수 분배를 넣었다.
- 경계 판정(밴드 `>` 대 `≥`)은 합성 수익률이 경계에 정확히 걸리지 않아 다루지 않는다. 기존 손계산 테스트가 있다.
- 케이스 152건은 TS 엔진 실행 시간 1초 안팎이다. Rust가 같은 불변식을 구현할 때 `compare`, `future`, `trunc` 같은 변형은 Rust 쪽에서 직접 다시 실행해야 한다(변형 정의는 `invariants.md`).
