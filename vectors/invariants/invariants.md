# 돈 회계 불변식 명세

`docs/CONTRACT.md` §4(계산 규칙, 해석 확정 1–11, 지표)에서 끌어낸 항등식과 대칭성이다. INV-32~43은 M3(종목별 상하한, 부족분 우선 납입, 한국 세제. "M3 타입", 해석 확정 12–17, 경계 사례, 호환)에서 끌어냈고, 기존 불변식 중 M3 모드에서 성립하지 않는 것은 각 항목의 "M3 적용"에 조건을 적었다. 구현 언어에 의존하지 않게 썼다. 러너는 `crates/pbl-engine/tests/invariants.rs`이고 `cases.json`을 읽어 같은 식을 확인한다(M1 때는 TS 러너였고 M2에서 제거했다).
데이터와 생성 방법은 [README](README.md)에 있다. 이 문서는 식, 적용 대상, 허용오차, 잡으려는 버그만 다룬다.

목적은 하나다. **돈이 새거나 두 번 세어지거나 틀린 기준으로 청구되는 버그를, 손으로 계산한 숫자 없이도 잡는 것.** 그래서 값을 외우지 않고 결과 안의 관계(장부 항등식), 입력을 바꿨을 때의 관계(대칭성), 다른 경로로 낸 결과와의 관계(오라클)만 쓴다.

## 표기

| 기호 | 뜻 |
|---|---|
| `R` | 성공한 `runBacktest` 결과. 필드 이름은 `src/engine/types.ts`의 `BacktestResult`와 같다 |
| `n`, `k` | `R.dates` 길이(행 수), `R.assetIds` 길이 |
| `d` | 행 번호 0…n−1. 행 0이 결과 시작일 |
| `s` | 결과 시작일의 `dataset.dates` 인덱스. 행 `d`의 데이터셋 인덱스는 `s+d` |
| `I`, `C` | `options.initialUsd`, `options.monthlyContributionUsd` |
| `c` | `(feeBps + slippageBps) / 10000` |
| `t` | `taxRatePct / 100` |
| `target` | `R.targetWeights` |
| 규칙 | `portfolio.rebalance`가 있으면 그것, 없으면 `options.rebalance` |
| 고정 일정 규칙 | `none`, `calendar`, `interval`. 실행일이 가격 경로에 의존하지 않는 규칙이다. `band`, `composite`는 제외 |
| `y_a(i)` | 자산 `a`의 `distributions`에서 데이터셋 인덱스 `i`의 `y`. 없으면 0 |
| `r_a(i)` | 자산 `a`의 `returns[i]` |
| `eq(x, y, tol)` | `abs(x−y) / max(1, abs(x), abs(y)) ≤ tol` |
| `κ_i` | (M3) 엔진 단위 1이 몇 원인지(해석 확정 14.1). `fxMode = none`이면 `fx[i]`, `fxApplied`이면 `fx[s]`(상수) |
| `move_a(i)` | (M3) 1단계의 움직임. `none`이면 `r_a(i)`, `fxApplied`이면 `(1+r_a(i))·fx[i]/fx[i−1] − 1` |
| `h_a(d)` | (M3) 행 `d`의 ①②단계 뒤 자산 `a`의 보유(엔진 단위, `real`이 아닐 때). 이전 행에서 `weights[d−1][a]·value[d−1]·(1+move)`로 쌓고, 재투자 OFF이고 `y ≠ 0`이면 `/(1+y)` |
| `f(X)` | (M3) `t · max(0, X − D)`, `D = taxDeductionKrw` |
| `eq_s(x, y, tol, S)` | (M3) `abs(x−y) / max(S, abs(x), abs(y), 1) ≤ tol`. 큰 항의 차(원화 이익, 원가)처럼 반올림 오차가 결과가 아니라 항의 크기 `S`로 정해지는 값에 쓴다 |

**흐름일(flow row).** `d ≥ 1`이고 `C > 0`이며 `dates[d]`와 `dates[d−1]`의 달(`YYYY-MM`)이 다른 행. 시작일(행 0)은 흐름일이 아니다.
**흐름 표시금액 `F_d`.** `fxMode = none`이면 `C`, `fxApplied`이면 `C · fx[s+d] / fx[s]`(`fx = dataset.fx.usdkrw`). `real`이면 정의하지 않으며, `F_d`를 쓰는 불변식은 `real`을 적용에서 뺀다.
**첫 자금 행 `f`.** `I > 0`이면 0. `I = 0`이면 `value[d] > 0`인 첫 행(해석 확정 7).
**사건.** `R.rebalances`의 한 항목. 사건의 행은 `R.dates`에서 `date`의 위치다.
**허용오차 0.** 숫자가 `==`로 같다는 뜻이다. `−0`과 `+0`은 같고, 한쪽에라도 `NaN`이 있으면 위반이다(`to_bits` 비교가 아니다). 문자열, 불리언, null, 배열 길이, 키 집합은 정확히 같아야 한다. 아래에서 "비트까지"나 "허용오차 0"은 모두 이 뜻이다.
**허용오차.** 표시한 `tol`은 `eq`의 상대/절대 혼합 오차다. 아래 "관측 최대"는 원본 TS 엔진에서 모든 케이스를 돌려 얻은 값이고, 허용오차는 그보다 한참 크게 잡았다. 허용오차를 늘려서 위반을 통과시키지 않는다.
**돈 허용오차 기본값.** `TOL = 1e-9`(계약의 "무비용이면 합계 보존 1e-9"와 같다).

## 케이스 입력

`cases.json`은 `datasets`(id → `Dataset`, 계약 §3 그대로)와 `cases`로 이뤄진다. 케이스 한 건은 다음과 같다.

```
{ "id": "c042-D02", "dataset": "D02",
  "portfolio": { "id", "name", "weights", "rebalance"? },
  "options": BacktestOptions 전체,
  "expectFailure": null | "<FailureReason>",
  "tags": ["rule:band-partial", "costs", ...] }
```

`expectFailure`가 null이면 성공해야 하고, 사유가 적혀 있으면 정확히 그 사유로 실패해야 한다(INV-27). `tags`는 사람이 읽는 표지이고 러너가 쓰지 않는다. 적용 여부는 항상 아래 식으로 판정한다.
"성공 케이스"는 `expectFailure = null`인 케이스다. 불변식 표의 "적용"이 "성공"이면 이 집합 전체다.

## 변형(variant)

대칭성 불변식은 케이스를 다음과 같이 바꿔 한 번 더 돌린다. 바꾸지 않은 것은 원 케이스 그대로다.

| 변형 | 바꾸는 것 |
|---|---|
| `scale` | `initialUsd × 7`, `monthlyContributionUsd × 7` |
| `fee0` | `feeBps = 0`, `slippageBps = 0` |
| `feeHigh` | `feeBps + 25` |
| `feeOnly` / `slipOnly` | `(feeBps+slippageBps, 0)` / `(0, feeBps+slippageBps)` |
| `tax0` / `taxHigh` | `taxRatePct = 0` / `taxRatePct + 10` |
| `flipReinvest` | `reinvestDistributions`를 뒤집는다 |
| `noDist` | 데이터셋의 모든 자산에서 `distributions = {i: [], y: []}` |
| `flipMode` | `dataMode`를 `extended`↔`actualOnly`로 뒤집는다 |
| `reversed` | `portfolio.weights`의 키 순서를 거꾸로(키 순서가 의미를 갖는 읽기 방식이 전제다. README "전제") |
| `padded` | 데이터셋에 있고 포트폴리오에 없는 자산 중 id가 코드 단위 사전순으로 첫 번째인 것을 비중 0으로 맨 앞에 추가. 그런 자산이 없으면 바꾸지 않는다 |
| `ruleNone` | `portfolio.rebalance = {kind:'none'}` |

**컷.** `n ≥ 4`인 케이스에서 컷 행 `cutRow`(`cutIndex = s + cutRow`)를 정한다. 컷은 두 종류다. 케이스에 사건이 `m`개 있으면 사건 번호 `0`, `floor((m−1)/2)`, `m−1`(중복은 하나로)의 사건 행을 `e_row`라 한다.
- 비율 컷: `cutRow = floor(0.6 · (n−1))`.
- 사건 컷: INV-22는 `cutRow = e_row − 1`(사건이 컷 바로 다음 날), INV-23은 `cutRow = e_row`(사건이 마지막 날). 사건이 없으면 비율 컷만 쓴다.

두 변형의 정의는 다음과 같다.
- `future`: 데이터셋 인덱스 `i > cutIndex`에서 모든 자산의 null이 아닌 `returns[i]`를 `−0.5·r + 0.001`로, `i > cutIndex`인 모든 분배 `y`를 `0.5·y`로, null이 아닌 `riskFree.returns[i]`를 `3·rf + 0.0001`로, null이 아닌 `fx.usdkrw[i]`를 `1.25·fx`로, `cutIndex`의 달(`YYYY-MM`)보다 뒤인 달의 `cpi.values`를 `1.5배`로 바꾼다. 날짜와 null 위치는 그대로다.
- `trunc`: `options.end = R.dates[cutRow]`.

**접두 동일.** 원 결과 `R`과 변형 결과 `R'`가 다음을 만족하는 것이다.
1. (공통) 행 0…cutRow의 `value`, `twr`, `dailyReturns`, `cashWeight`, `weights`(k열 모두)가 허용오차 0으로 같다.
2. (공통) `dateIndex ≤ cutIndex`인 사건이 모든 필드에서 허용오차 0으로 같다.
3. (`future`만) `dateIndex = cutIndex + 1`인 사건의 집합이 같고(둘 다 없거나 둘 다 있다), 있으면 `date`, `trigger`, `decisionDate`가 같다(금액은 다음 날 값을 쓰므로 비교하지 않는다). `trunc`의 `R'`는 컷 다음 날을 갖지 않으므로 이 조항을 쓰지 않는다. (형식 점검일 뿐이다: `trunc`의 `R'`는 컷에서 끝나므로 `dateIndex > cutIndex`인 사건이 있을 수 없고, 이 조항이 컷+1 조항의 대체는 아니다. 대체 검사는 사건 날을 종료일로 삼는 컷이다.)

3은 "컷 종가까지의 정보로 정해진 사건이 미래 값을 읽지 않는다"를 검사한다. 사건 컷이 없으면 비율 컷의 다음 날에 사건이 없는 케이스가 많아 이 조항이 비게 되므로, INV-22는 사건 직전 날을 컷으로 하는 컷을 케이스마다 더한다.

변형이 실패하면 위반이다. 단 `trunc`는 `empty_range`, `no_actual_data`로 실패해도 건너뛴다(구간이 짧아서 생기는 정상 거절).

---

## 장부 항등식

### INV-01 돈 항등식 (해석 확정 1)
- **식:** `finalValue = invested − totalCost − totalTax + Σ_a contributionUsd[a] + contributionCash`
- **적용:** 성공. 모든 `fxMode`, `real`, 재투자 ON/OFF.
- **허용오차:** `eq`, `1e-9`. 관측 최대 4e-15.
- **잡는 버그:** 비용·세금·납입·현금 손익이 평가액 경로와 장부 합계에서 갈라지는 모든 것. 납입 비용을 장부에만 올리고 평가액에서 안 빼기, 세금을 매도 대금에서 안 빼기, 재투자 OFF 분배금의 이중 계상, 전액 `real` 환산 누락, 비용 방정식 `V` 대 `V'`.

### INV-02 비용·세금 합계
- **식:** `totalCost = c/(1+c) · invested + Σ_events cost`, `totalTax = Σ_events tax`, `totalCost ≥ 0`, `totalTax ≥ 0`. `c = 0`이면 `abs(totalCost) ≤ 1e-12`, `t = 0`이면 `totalTax`가 정확히 0이다.
- **근거:** 시작 매수 비용 `c·I/(1+c)`, 납입 비용 `c·F/(1+c)`(둘 다 표시 단위), 나머지는 사건에서만 나온다. 세금은 사건 밖에서 생기지 않는다.
- **적용:** 성공.
- **허용오차:** `eq`, `1e-9`. 관측 최대 9e-16.
- **잡는 버그:** 슬리피지 이중 부과, 납입이나 시작 매수의 비용 누락, 비용을 총액 `F`에 매기기(`c·net` 대 `c·flow`), 표시 단위 환산 누락(`real`), 세금이 사건 없이 쌓이기.

### INV-03 리밸런싱 사건 장부
- **식(사건마다):**
  1. `postValue = preValue − cost − tax`
  2. `turnover = Σ_a abs(trades[a])`
  3. `cost = c · turnover`
  4. `Σ_a trades[a] = preCashWeight · preValue − cost − tax` (재투자 OFF의 현금이 매수에 쓰인다)
  5. `0 ≤ tax ≤ t · Σ_{trades[a]<0} abs(trades[a])` (여유 `1e-10·max(1,preValue)`), `cost ≥ 0`, `t = 0`이면 `tax = 0`
  6. `turnover > 1e-12 · preValue` (해석 확정 8: 체결 없는 점검은 사건이 아니다)
  7. `c = 0`이고 `t = 0`이면 `eq(postValue, preValue, 1e-12)`
  8. `Σ preWeights + preCashWeight = 1` (`1e-11`)
- **적용:** 사건이 하나 이상인 성공 케이스.
- **허용오차:** 1–4는 `TOL`. 관측 최대 2e-11.
- **잡는 버그:** 비용 방정식을 `V'` 대신 `V`로 풀기, 세금을 방정식에서 빼기, 회전율에서 매도나 매수 한쪽만 세기, 손실 매도에 세금 환급, 거래비용을 한쪽에만 청구, 거래가 없는 점검을 사건으로 세기.

### INV-04 일정과 사건 형식
- **식:**
  - `R.rebalanceRule`은 규칙(위 표)과 같고, `tradeCount = 길이(rebalances)`다. 규칙 `none`이면 사건이 없다.
  - 사건 날짜는 `(시작일, 종료일]` 안에서 순증가하고, `dateIndex`는 `dataset.dates`의 위치다.
  - `calendar`: `trigger = calendar`, `decisionDate = null`, 그 날이 달의 마지막 거래일(데이터셋의 다음 거래일이 다른 달이고 데이터 마지막 날이 아님)이며 달 번호(1–12)가 주기(월간 1, 분기 3, 반기 6, 연 12)의 배수다.
  - `interval(m)`: `trigger = interval`, 달의 마지막 거래일, `(달 인덱스(날짜) − 달 인덱스(R.start)) mod m = 0`. 달 인덱스는 `연·12 + 월 − 1`.
  - `band`: `trigger = band`, `decisionDate`는 데이터셋의 직전 거래일.
  - `composite`: `composite_band`면 `decisionDate`가 직전 거래일이고 그 날이 달의 마지막 거래일(다른 달)이며, 그 날이 1·7월 첫 거래일이 아니다. 아니면 `composite_restore`이고 그 날은 1월 또는 7월의 첫 거래일(직전 거래일이 다른 달)이며 `decisionDate`는 null이거나 직전 거래일이다.
- **적용:** 성공. **허용오차:** 정확히 일치.
- **잡는 버그:** 분기·반기 달 집합 오류, interval 기준 월 오류, 데이터 마지막 날 실행(다음 거래일을 모르는 날), 밴드의 당일 실행(미래정보), 복원일 겹침 처리.
- **한계:** 이 불변식은 "있는 사건이 허용된 날인가"(부분집합 방향)만 본다. 허용된 날에 실제로 실행됐는지는 INV-30(고정 일정)과 INV-31(밴드·복합)이 본다.

### INV-05 거래 후 비중
- **식(사건마다):**
  1. `(preWeights[a]·preValue + trades[a]) / postValue = postWeights[a]` (`1e-10`). 보유가 `preWeights·preValue`, 체결이 `trades`이므로, 비용·세금을 낸 뒤 실제 보유 비중이 보고된 비중과 같다는 뜻이다.
  2. `Σ postWeights = 1` (`1e-11`), `postCashWeight = 0`.
  3. 사건 날짜 행의 `weights[d][a] = postWeights[a]` (`1e-10`), `cashWeight[d] = 0`. 거래 후 현금은 모두 편입된다.
  4. 목표: `trigger`가 `calendar`, `interval`, `composite_restore`이거나 정책이 `full`이면 `postWeights = target` (`1e-10`).
  5. 정책 `partial`인 `band`/`composite_band`: `decisionDate` 행의 `weights`에서 이탈 집합 `B = {a : abs(weights − target[a]) > bandPct/100}`를 구한다. `|B| = 0` 또는 `|B| = k`면 `postWeights = target`. 아니면 `a ∈ B`는 `target[a]`, 나머지 `a ∉ B`는 `preWeights[a] / Σ_{b∉B} preWeights[b] · (1 − Σ_{b∈B} target[b])`. 단 비이탈 자산의 `preWeights` 합이 정확히 0이면 `target[a] / Σ_{b∉B} target[b] · (1 − Σ_{b∈B} target[b])`를 쓴다(두 경우 모두 `(1 − Σ_B target)`을 곱한다).
- **적용:** 사건이 하나 이상인 성공 케이스.
- **허용오차:** `1e-10`. 관측 최대 2e-16.
- **잡는 버그:** 비용 방정식의 `V'` 오류(체결은 맞는데 비중이 목표에서 벗어남), 재투자 OFF 현금이 편입되지 않아 이중으로 남는 것, 부분 복원에서 비이탈 자산 배분 오류, 복원일에 정책을 잘못 적용, 판정일을 하루 어긋나게 읽기.

### INV-06 일별 비중과 평가액
- **식(모든 행):** 자산 비중 ≥ −1e-12, `Σ_a weights[d][a] + cashWeight[d] = 1` (`1e-11`), `value[d]`는 유한하고 ≥ 0. 재투자 ON이면 `cashWeight[d] = 0`이 정확히 성립한다. (재투자 OFF에서 분배 `y`가 음수이면 현금 비중이 음수일 수 있으므로 현금 비중의 부호는 따지지 않는다.)
- **적용:** 성공. **허용오차:** 위 식.
- **잡는 버그:** 현금 이중 계상(재투자 ON인데 현금에도 쌓임), 비중 합 ≠ 1, 음의 평가액.

### INV-07 매수 후 보유 오라클
- **식:** 규칙 `none`, `real = false`인 케이스(`fxMode`는 `none` 또는 `fxApplied`)를 직접 재생한다. `ρ_i`는 `fxApplied`이면 `fx[i]/fx[i−1]`(`fx = dataset.fx.usdkrw`), `none`이면 1이다.
  ```
  h[a] = target[a] · I/(1+c);  cash = 0;  cashPnl = 0;  invested = I;  pnl[a] = 0;  value[0] = I/(1+c)
  d = 1…n−1 (i = s+d):
    각 a: gain = h[a]·(r_a(i)·ρ + ρ − 1);  pnl[a] += gain;  h[a] += gain
    cashGain = cash·(ρ − 1);  cashPnl += cashGain;  cash += cashGain      // 오늘 분배금이 쌓이기 전의 현금
    재투자 OFF이면 각 a: y = y_a(i) ≠ 0일 때  paid = h[a]·y/(1+y);  h[a] −= paid;  cash += paid
    흐름일이면: F = C·ρ_s,i (fxApplied이면 fx[i]/fx[s], none이면 1);  net = F/(1+c);  h[a] += target[a]·net (모든 a);  invested += F
    value[d] = Σ h[a] + cash
  ```
  결과가 `value[d]`, `invested`, `totalCost = c/(1+c)·invested`, `totalTax = 0`, `contributionCash = cashPnl`(`none`이면 0), `contributionUsd[a] = pnl[a]`와 같다.
- **근거:** 해석 확정 9의 "재투자 OFF 현금의 수익률은 환율 변화뿐"을 그대로 쓴 것이다. 현금은 환율로만 움직이고(`cash·(ρ−1)`), 자산은 `r·ρ + ρ − 1`로 움직인다.
- **적용:** 성공이고 규칙 `none`, `real = false`.
- **허용오차:** `TOL`(`totalTax`는 `1e-12`). 관측 최대 3.3e-15.
- **잡는 버그:** 납입 비용·시작 비용 오류, 납입을 목표 비중 대신 한 자산에 몰기, 재투자 OFF 분배금 처리(방향·이중 계상), 흐름일 판정 오류, 수익률을 하루 어긋나게 읽기(미래정보), **재투자 OFF 현금에 환율 손익이 붙지 않거나 두 번 붙는 것**(INV-01은 `contributionCash`가 같은 값으로 쌓여 장부가 스스로 맞으므로 이것을 못 잡는다. 재생이 평가액 경로를 따로 내야 잡힌다). `real`에서는 현금 손익의 CPI 환산이 재생에 없어 적용하지 않는다.

### INV-08 투입 원금
- **식:** `invested = I + Σ_{흐름일 d} F_d`
- **적용:** 성공이고 `real = false`. **허용오차:** `TOL`.
- **잡는 버그:** 납입이 `invested`에 안 들어가거나 중복, 시작일 직후 납입, 환율 적용 시 납입일이 아닌 날의 환율 사용.

### INV-09 일간 수익률 항등식 (해석 확정 9)
- **식(첫 자금 행 이후, 행 `d > f`):** 비용·세금 합 `K_d = F_d·c/(1+c) + Σ_{그 날 사건}(cost + tax)`로 두고,
  - 흐름일이 아니면 `dailyReturns[d] = value[d] / value[d−1] − 1` (모든 `fxMode`, `real` 포함).
  - 흐름일이고 `real = false`이면 `Vpre = value[d] + K_d − F_d`로 두고 `dailyReturns[d] = (Vpre / value[d−1]) · (value[d] / (Vpre + F_d)) − 1`.
  - `d ≤ f`인 행은 `dailyReturns[d] = 0`.
- **적용:** 성공. 흐름일이면서 `real`인 행은 `F_d`가 정의되지 않아 건너뛴다.
- **허용오차:** `eq`, `1e-11`(수익률이 1을 넘는 날은 상대 오차). `d ≤ f`인 행의 `0`은 정확히 0이어야 한다. 관측 최대 1.3e-15.
- **잡는 버그:** 비용·세금이 TWR에 안 들어가거나 기준이 틀림(납입 비용을 전날 평가액으로 나누기), 흐름이 수익률로 새기, 리밸런싱 비용이 다음 날로 밀림, 첫 자금 전 행이 통계에 들어감.

### INV-10 TWR 연쇄
- **식:** `twr[0] = 1/(1+c)` (`eq`, `1e-14`). `d ≤ f`이면 `twr[d] = twr[0]`, `d > f`이면 `twr[d] = twr[d−1]·(1 + dailyReturns[d])` (`eq`, `1e-13`. 지수가 1 이하면 절대 오차, 그보다 크면 상대 오차다). `metrics.twrEnd`는 마지막 `twr`와 정확히 같다(허용오차 0).
- **적용:** 성공.
- **잡는 버그:** 시작 매수 비용이 지수에 안 들어감(`twr[0] = 1`), 지수와 일간 수익률의 불일치.

### INV-11 무현금흐름의 TWR (해석 확정 2)
- **식:** `twrEnd = finalValue / I`
- **적용:** 성공이고 `I > 0`, `C = 0`. **허용오차:** `TOL`. 관측 최대 3.5e-15.
- **잡는 버그:** 비용·세금·리밸런싱이 평가액과 TWR 중 한쪽에만 반영, 시작 비용이 지수에서 빠짐, 분배금 재투자 처리 차이.

### INV-12 MWR은 현금흐름 방정식의 근
- **식:** `mwr`이 null이 아니고 `mwr > −0.999999`이면 `finalValue = Σ_j F_j · (1+mwr)^((끝날짜 − t_j)/365)`. 흐름은 `I`(시작일, `I > 0`일 때)와 흐름일의 `F_d`이고 날짜 차는 달력일 수다.
- **적용:** 성공이고 `real = false`. **허용오차:** `eq`, `1e-9`. 관측 최대 1e-15.
- **잡는 버그:** 납입일·금액 오류(INV-08과 별개로 XIRR에 넘기는 흐름), 시작일 흐름 누락, 일수 기준(365) 오류.

### INV-13 지표 재계산
- **식:** `cagr = twrEnd^(365.25/달력일) − 1`(달력일 = 끝날짜 − 시작 날짜), `volatility`는 `dailyReturns[1..]`의 표본표준편차 × √252(수익률이 둘보다 적으면 null), `drawdown[d] = twr[d]/max_{j≤d} twr[j] − 1`, `mdd = min drawdown`.
- **적용:** 성공이고 `I > 0`(초기금 0은 통계 구간이 달라 제외).
- **허용오차:** CAGR·변동성 `1e-9`, 낙폭 `1e-12`.
- **잡는 버그:** TWR 지수에서 낙폭을 잘못 세기(시작 매수 후 지수에서 시작해야 함), CAGR 일수 기준.

---

## 대칭성

### INV-14 규모 불변
- **식:** 변형 `scale`(×7)의 결과 `R'`에 대해, 돈 필드(`value`, `finalValue`, `invested`, `totalCost`, `totalTax`, `contributionUsd`, `contributionCash`, 사건의 `trades`, `turnover`, `cost`, `tax`, `preValue`, `postValue`)를 7로 나눈 것이 `R`과 같고, 나머지 모든 필드(`twr`, `dailyReturns`, `weights`, `cashWeight`, `drawdown`, 지표, 기간 수익률, 사건 날짜·트리거·비중, `tradeCount`, Rolling, 상관, 신뢰도)는 그대로다. `warnings`는 제외.
- **적용:** 성공. **허용오차:** `eq`, `1e-10`. 관측 최대 2.1e-12.
- **잡는 버그:** 절대 금액에 의존하는 문턱(예: 거래 판정 `1e-10`을 상대가 아닌 절대로 쓰기), 초기금 크기에 따라 TWR이 움직이는 기준 오류(해석 확정 9), 최소 거래 단위 가정.

### INV-15 수수료와 슬리피지는 서로 바꿔 쓸 수 있다
- **식:** `slippageBps > 0`인 케이스에서 변형 `feeOnly`, `slipOnly`의 결과가 원 결과와 같다(전 필드, `1e-12`).
- **적용:** 성공이고 `slippageBps > 0`. **허용오차:** `eq`, `1e-12`.
- **잡는 버그:** 슬리피지 이중 부과, 슬리피지를 납입이나 시작 매수에만(혹은 빼고) 적용.

### INV-16 비용 단조성
- **식:** 고정 일정 규칙(`none`, `calendar`, `interval`)이고 `c > 0`이면, 변형 `fee0`, `feeHigh`와 원 결과에 대해 `finalValue(fee0) > finalValue > finalValue(feeHigh)`(엄격). 규칙 `none`이면 추가로 `finalValue·(1+c) = finalValue(fee0)`와 `finalValue(feeHigh)·(1+c+0.0025) = finalValue(fee0)`.
- **근거:** 규칙 `none`에서는 매수 순액이 `금액/(1+c)`이고 이후는 선형이므로 정확히 성립한다. 고정 일정 규칙은 거래 날짜가 경로에 의존하지 않아 비용이 늘면 평가액이 준다. 밴드·복합은 경로가 비용에 따라 바뀌므로 제외한다.
- **적용:** 성공이고 고정 일정 규칙이고 `c > 0`.
- **허용오차:** 정확식 `TOL`, 부등식은 엄격.
- **잡는 버그:** 비용이 조용히 0이 되는 경로(납입 비용 누락, 시작 매수 비용 누락), 비용 방향 오류, 비용이 평가액이 아닌 보고에만 반영.

### INV-17 세금
- **식:** `S = max(1, finalValue)`로 두고 변형 `tax0`, `taxHigh`(`taxRatePct + 10`)를 돌린다.
  - 모든 규칙: `tax0`의 결과는 `totalTax = 0`이고 모든 사건의 `tax = 0`.
  - 고정 일정 규칙(`none`, `calendar`, `interval`)에서만(밴드·복합은 세금이 경로를 바꾼다): `finalValue(tax0) ≥ finalValue − 1e-10·S`, `finalValue(taxHigh) ≤ finalValue + 1e-10·S`, `totalTax(taxHigh) ≥ totalTax − 1e-10·S`.
  - 고정 일정 규칙에서만, 엄격 부등식: `totalTax > 1e-9·S`이면 `finalValue(tax0) > finalValue + 1e-12·S`. 세금이 거의 0이면 반올림에 가려지므로 `1e-9·S` 이하에서는 보지 않고, 위의 `1e-10·S` 여유와 달리 이쪽은 `+1e-12·S`만큼 더 벌어져야 한다.
- **적용:** 성공이고 `taxRatePct > 0`.
- **허용오차:** 위 여유가 허용오차다.
- **잡는 버그:** 세금이 보고되지만 평가액에서 안 빠지는 경우(엄격 부등식이 잡는다), 세율이 반대로 작용, 세율 0에서 세금 발생.

### INV-18 가격 이익이 없으면 세금도 없다 (해석 확정 3)
- **식:** 보유 자산 모두가 구간의 모든 날 `(1 + r_a(i)) / (1 + y_a(i)) − 1 ≤ 1e-12`(분배를 뺀 가격 수익률이 양이 아님)이고 `fxMode = none`이면 `totalTax / max(1,invested) ≤ 1e-9`이고 사건마다 `tax / max(1,preValue) ≤ 1e-9`.
- **근거:** 분배만으로 오른 자산이나 계속 내리는 자산은 평균단가 대비 이익이 없다. 재투자된 분배금은 원가에 더해야 한다(해석 확정 3).
- **적용:** 성공이고 위 조건. 합성 데이터셋 D03(분배만 있는 자산), D07(계속 하락)이 이 조건을 채운다.
- **허용오차:** `1e-9`.
- **잡는 버그:** 재투자 분배금을 원가에 안 더해 분배금이 이익으로 과세, 리밸런싱 매수나 납입을 원가에 안 더하기, 손실 매도에 세금(또는 환급).

### INV-19 분배가 없으면 재투자 ON/OFF는 같다
- **식:** 보유 자산 모두가 `(시작일, 종료일]`에서 0이 아닌 `y`를 갖지 않으면, 변형 `flipReinvest`의 결과가 원 결과와 전 필드에서 같다.
- **적용:** 성공이고 위 조건. **허용오차:** `1e-12`.
- **잡는 버그:** 재투자 플래그가 분배 없이도 현금·원가·사건에 영향.

### INV-20 재투자 ON, 세금 0이면 분배 기록은 결과에 영향이 없다
- **식:** `reinvestDistributions = true`이고 `t = 0`이면 변형 `noDist`의 결과가 원 결과와 전 필드에서 같다. 분배는 수익률에 이미 들어 있고, 재투자 ON에서는 원가(과세)에만 쓰이기 때문이다.
- **적용:** 성공이고 위 조건이고 구간에 분배가 있다. **허용오차:** `1e-12`.
- **잡는 버그:** 재투자 ON에서 분배금이 평가액이나 현금에 한 번 더 더해지기.

### INV-21 `extended` = `actualOnly` (실제 구간만 쓸 때)
- **식:** 요청 시작일 이후 첫 거래일을 `s0`라 하자. 보유 자산 모두 `actualFrom ≠ null`이고 `actualFrom ≤ s0`이면, 변형 `flipMode`의 결과가 원 결과와 전 필드에서 같다(허용오차 0, `warnings` 포함). `dataMode = actualOnly`로 성공한 결과는 `R.start ≥ 보유 자산의 모든 actualFrom`이다.
- **적용:** 성공. **허용오차:** 0.
- **잡는 버그:** `actualOnly`가 실제 구간 안에서도 수익률이나 시작일을 바꿈, 공통 시작일 계산 오류.

### INV-22 미래 수정 불변
- **식:** 컷마다(비율 컷과, 사건이 있으면 사건 직전 날 컷) 변형 `future`의 결과가 접두 동일의 1–3이다.
- **적용:** 성공이고 `n ≥ 4`. **허용오차:** 0.
- **잡는 버그:** 미래정보 사용. 수익률, 분배, 무위험, 환율, CPI 어느 하나라도 컷 이후 값을 읽는 모든 경로, 밴드 판정이 실행일 값을 읽는 것(조항 3: 사건이 컷 다음 날에 있을 때 그 사건이 있는지, 트리거와 판정일이 같은지를 본다).

### INV-23 종료일 절단 불변
- **식:** 컷마다(비율 컷과, 사건이 있으면 사건 날이 마지막 날이 되는 컷) 변형 `trunc`의 결과가 접두 동일의 1, 2와 "컷 이후 사건 없음"이다. 종료일을 앞당겨도 앞의 행과 사건은 그대로여야 한다. 특히 사건 날을 종료일로 삼아도 그 사건은 그대로 일어나야 한다(달력 리밸런싱의 "다음 거래일을 아는가"는 데이터셋 기준이고 분석 종료일과 무관).
- **적용:** 성공이고 `n ≥ 4`. **허용오차:** 0.
- **잡는 버그:** 종료일에 의존하는 실행 판정(종료일을 데이터 끝으로 착각해 종료일의 월말 사건을 빼기, M46), 구간 끝에서 계산한 값을 앞 행에 되돌려 쓰기, 정규화에 쓰는 마지막 값. 데이터셋 끝 너머를 읽는 미래정보는 `trunc`가 잡지 못한다(데이터셋은 그대로이므로). 그 몫은 INV-22다.

### INV-24 자산 순서와 0% 자산
- **식:** 변형 `reversed`, `padded`의 결과가 원 결과와 같다.
  - `padded`: 전 필드(`warnings` 포함) `eq`, `1e-12`.
  - `reversed`: 자산 id 집합이 같고, 자산별로 대응시켜(`assetIds`로 열을 맞춤) 비교한다. 두 묶음이다.
    - 자산별 값, `eq` `1e-10`: `targetWeights`, `weights`, `contributionUsd`, `correlation.matrix`(행과 열을 같은 순서로 맞춤), 사건의 `preWeights`, `postWeights`, `trades`.
    - 그 밖의 모든 필드, `eq` `1e-12`: 스칼라와 배열 전부, 사건의 `date`, `dateIndex`, `trigger`, `decisionDate`, `preCashWeight`, `postCashWeight`, `turnover`, `cost`, `tax`, `preValue`, `postValue`, `correlation.months`, `reliability.byLevel`, `reliability.segments`(`(assetId, usedStart)` 순으로 정렬해서), `warnings`. 문자열·null·길이는 정확히 같다.
- **적용:** 성공. **허용오차:** 위와 같다. 관측 최대는 자산별 값 1.8e-12, 나머지 4.5e-13(합산 순서 차이).
- **잡는 버그:** 인덱스 혼동(자산 배열 정렬 가정), 0% 자산이 거래·비용·밴드 판정에 들어가기.

### INV-25 비교 실행 = 단일 실행
- **식:** 포트폴리오 셋 `own`(케이스 포트폴리오, id를 `own`으로), `eq`(데이터셋 자산 id를 코드 단위 사전순으로 정렬한 앞 최대 3개, 비중 `100/개수`), `ov`(케이스 포트폴리오에 `rebalance = {band, 5, full}` 지정, id `ov`)를 `compareBacktests(dataset, [own, eq, ov], options)`로 돌린다. `results`에 있는 포트폴리오는 `runBacktest`를 `options.start := 비교 결과의 start`로 돌린 결과와 `warnings`를 뺀 전 필드에서 같다(허용오차 0). `failures`에 있는 포트폴리오는 같은 단일 실행이 같은 사유로 실패한다. 모든 포트폴리오가 `results` 또는 `failures` 한쪽에만 있다.
- **적용:** 모든 케이스(실패 케이스 포함). **허용오차:** 0.
- **잡는 버그:** 비교 경로의 공통 시작일·구간 처리 오류, 포트폴리오별 규칙 덮어쓰기 누락, 한 포트폴리오의 거절이 다른 숫자를 바꿈, 비교에서만 쓰는 캐시 오염.

### INV-26 결정성
- **식:** 같은 입력을 두 번 돌린 결과가 전 필드에서 허용오차 0으로 같다. 두 번째 실행은 입력 셋(데이터셋, 포트폴리오, 옵션)을 값이 같은 별개의 복사본으로 만들어 넘긴다. 원본이 동결되었거나 엔진이 호출 사이에 상태·캐시를 남겨도 결과가 같아야 한다는 뜻이다. TS 러너는 `structuredClone`과 JSON 왕복으로, Rust는 `clone()`으로 복사한다.
- **적용:** 모든 케이스(실패 케이스는 실패 결과가 같아야 한다). **허용오차:** 0.
- **잡는 버그:** 호출 사이에 남는 상태, 캐시 오염, 정렬 불안정, 객체 동결 부작용.

### INV-27 결과 분류와 null
- **식:** `expectFailure = null`이면 성공, 아니면 정확히 그 사유로 실패한다. 실패 결과는 `status`, `portfolioId`, `reason`, `message`, `gaps` 키만 갖고(숫자 결과 없음) `message`가 비어 있지 않으며, `gaps`는 `reason = null_gap`일 때 비어 있지 않고 그 밖의 사유에서는 비어 있다(필요충분). 성공 결과는 구간 `(시작일, 종료일]`의 보유 자산·무위험 수익률에 null이 없고, `fxApplied`이면 `[시작일, 종료일]`의 환율에 null이 없으며, `finalValue`, `invested`, `totalCost`, `totalTax`, `contributionCash`가 유한하다.
- **적용:** 모든 케이스. **허용오차:** 정확히 일치.
- **잡는 버그:** null을 0으로 채워 계산(§2 금지), 구간 밖 null에 대한 과잉 거절, 실패에 부분 결과가 섞임, 거절 사유 혼동.

### INV-28 자산 하나면 규칙은 영향이 없다
- **식:** 양의 비중 자산이 하나인 케이스에서 규칙이 `none`이 아니면 사건이 없고 `tradeCount = 0`이며, 변형 `ruleNone`의 결과와 `rebalanceRule`을 뺀 전 필드에서 같다(`1e-12`).
- **적용:** 성공이고 자산 하나이고 규칙이 `none`이 아니고, 재투자 ON이거나 구간에 분배가 없음(재투자 OFF의 현금은 리밸런싱이 편입하므로 제외).
- **허용오차:** `1e-12`.
- **잡는 버그:** 거래가 없는데 사건·비용·세금이 생김(거래 판정의 상대 문턱 오류), 자산 하나에서 비중 반올림으로 생긴 유령 거래.

### INV-29 평균단가 세금 재생 (해석 확정 3, 4)
- **식:** 사건의 보유와 체결을 결과에서 읽어 평균단가를 다시 쌓고, 사건마다 세금을 다시 계산한다.
  ```
  basis[a] = target[a] · I/(1+c)
  d = 1…n−1 (i = s+d), 각 a:
    y = y_a(i) ≠ 0이고 재투자 ON이면:  basis[a] += (weights[d−1][a]·value[d−1]·(1+r_a(i))) · y/(1+y)
    흐름일이면:                         basis[a] += target[a] · C/(1+c)
    그 날 사건이 있으면:  held = preWeights[a]·preValue
        trades[a] < 0:  sold += −trades[a] · max(0, 1 − basis[a]/held);  basis[a] *= (held + trades[a]) / held
        trades[a] ≥ 0:  basis[a] += trades[a]
        (모든 a를 처리한 뒤)  tax_기대 = t · sold
  ```
  `event.tax = tax_기대`.
- **적용:** 성공이고 `fxMode = none`, `real = false`, `t > 0`, 사건이 하나 이상. (환율 적용은 원화 원가 기준이라 이 재생이 달러 기준이 되어 제외, `real`은 표시 환산이라 제외.)
- **허용오차:** `eq`, `1e-9`. 관측 최대 2e-14.
- **잡는 버그:** 평균단가 갱신 오류(매도 뒤 원가 미조정, 매수·납입·재투자 분배가 원가에 안 들어감), 이익 비율 계산 오류, 이익이 아닌 매도액에 과세.

---

## 완전성

INV-04는 있는 사건이 허용된 날에 있는지만 본다. 허용된 날에 사건이 **없어도** 통과하므로 일정을 부분집합으로 줄이는 버그(분기 규칙을 6·12월에만, 주기를 두 배로)와 밴드의 누락·과잉 발동을 못 잡는다. 아래 두 불변식이 반대 방향을 맡는다. 둘 다 결과의 `weights`와 사건만으로 쓰므로 가격 경로를 다시 계산하지 않는다.
**무거래 문턱.** 엔진은 체결액 합 `Σ|목표 금액 − 보유|`가 평가액의 1e-10 이하인 점검을 사건으로 세지 않는다(해석 확정 8). 그래서 "사건이 없는 허용된 날"의 비중은 목표에서 1e-10 이상 벗어날 수 없고, 아래는 이를 `2e-10`으로 본다.

### INV-30 고정 일정 완전성
- **허용된 날.** 규칙이 `calendar`나 `interval`일 때, 행 `d ∈ [1, n−1]`(데이터셋 인덱스 `i = s+d`)이 다음을 만족하면 허용된 날이다: 달의 마지막 거래일(데이터셋의 다음 거래일이 다른 달이고 `i`가 데이터 마지막 날이 아님. 분석 종료일이 아니라 데이터셋 기준)이고, `calendar`이면 달 번호(1–12)가 주기(월간 1, 분기 3, 반기 6, 연 12)의 배수, `interval(m)`이면 `(달 인덱스(날짜) − 달 인덱스(R.start)) mod m = 0`.
- **식:** 허용된 날마다 사건이 있든 없든 모든 자산 `a`에 대해 `eq(weights[d][a], target[a], 2e-10)`이고 `eq(cashWeight[d], 0, 2e-10)`. (사건이 있으면 INV-05가 이미 정확히 목표를 요구한다. 사건이 없다는 것은 문턱 안이라는 뜻이므로 같은 식이 성립해야 한다.)
- **적용:** 성공이고 규칙이 `calendar` 또는 `interval`. **허용오차:** `eq`, `2e-10`. 관측 최대 2.2e-16.
- **잡는 버그:** 일정의 부분집합 실행(quarterly를 6·12월에만, interval 주기를 두 배로 — M42, M43), 허용된 날의 누락, 종료일을 데이터 끝으로 착각해 마지막 허용일을 빼기(M46). 한계: 시작 직후부터 목표 비중에서 벗어나지 않는 케이스(자산 하나, 초기금 0으로 아직 자금 없음)에서는 누락해도 식이 성립하므로 그 케이스들은 기여하지 않는다. README coverage가 적용 허용일 수를 하한으로 둔다.

### INV-31 밴드·복합 발동 완전성
- **판정 행.** 규칙이 `band`이면 행 `d ∈ [1, n−1]` 전부, `composite`이면 그중 달의 마지막 거래일(위와 같은 뜻, 데이터 마지막 날 아님)인 행. 판정 행 `d`의 이탈 집합은 INV-05와 같이 `B(d) = {a : abs(weights[d][a] − target[a]) > bandPct/100}`(엄격 부등호)다. **복원 행**은 `composite`에서 `d ∈ [1, n−1]`이고 `i = s+d`가 1월 또는 7월의 첫 거래일(직전 거래일이 다른 달)인 행이다.
- **식:**
  1. `decisionDate ≠ null`인 사건마다: 사건 행을 `d+1`이라 하면 `decisionDate = dates[d]`이고 `d`가 판정 행이며 `|B(d)| ≥ 1`.
  2. `decisionDate = null`인 사건은 `composite_restore`이고, 직전 행이 판정 행이면서 `|B| ≥ 1`인 경우가 아니다(기다리던 이탈이 있었다면 복원 사건도 그 판정일을 가진다).
  3. 판정 행 `d`가 `d+1 ≤ n−1`이고 `|B(d)| ≥ 1`이면 행 `d+1`에 사건이 있고 `decisionDate = dates[d]`이며 `trigger`는 `band` 규칙이면 `band`, `composite` 규칙이면 `composite_band` 또는 `composite_restore`(`d+1`이 복원 행이면 복원이 이기지만 판정일은 남는다).
  4. 복원 행마다 사건이 있든 없든 모든 `a`에 대해 `eq(weights[d][a], target[a], 2e-10)`이고 `eq(cashWeight[d], 0, 2e-10)`.
- **적용:** 성공이고 규칙이 `band` 또는 `composite`. **허용오차:** 위 부등호는 정확히 일치, 비중 비교는 `eq` `2e-10`. 관측 최대 1.1e-16.
- **잡는 버그:** 이탈이 없는데 밴드 발동(`if (any)`를 빼먹기 — M41, 1에서 잡힌다), 이탈했는데 누락(3), 판정일 오류, 복원일 누락(4), 실행일에 다시 확인해 사건을 빼는 것(M45, 3).
- **한계:** 3은 이탈한 다음 날 체결액 합이 무거래 문턱 이하이면 성립하지 않는다(예: 이탈 폭이 `bandPct`를 넘던 자산이 하루 만에 정확히 목표로 돌아오는 경우. 실행일의 납입이 평가액보다 수억 배쯤 커서 비중이 거의 목표로 돌아오는 경우에도 같다. 이 생성기에서는 납입이 최대 약 50배라 생기지 않는다). 합성 데이터에서는 한 번도 생기지 않았다. Rust가 이 식을 쓸 때 생기면 그 사례를 먼저 확인해야 한다.

---

---

## M3: 기존 불변식의 적용 조건 변경

위의 식과 허용오차는 그대로다. `korea`와 `shortfall`에서 성립하지 않거나 달라지는 것만 아래처럼 바꿨다(러너: `simple`은 `options.taxMode == "simple"`, `target`은 `contributionPolicy == "target"`).

| 불변식 | 변경 |
|---|---|
| INV-02 | `totalTax ≥ 0`을 `simple`만. `korea`는 환율이 다른 날의 환급과 세금을 달러로 합치면 음수가 될 수 있다(해석 확정 15.6). 연도별 원화 세액의 부호는 INV-38이 본다 |
| INV-03 | 5항(`0 ≤ tax ≤ t·…`)을 `simple`만. 나머지 항은 부호 있는 세금 그대로 |
| INV-05 | 5항의 이탈 집합 `B(d)`를 쪽별 정의로 일반화: 위쪽은 `maxPct`가 있으면 `w > maxPct/100`, 없으면 `w − target > bandPct/100`. 아래쪽은 `minPct`가 있으면 `w < minPct/100`, 없으면 `target − w > bandPct/100`. 경계가 없으면 기존 식과 같다 |
| INV-07 | `contributionPolicy = target`만(재생이 목표 비중으로 산다). 규칙 `none`에는 매도가 없어 `taxMode`와 무관 |
| INV-14 | `korea`는 공제가 절대 금액이므로 변형 `scale`이 `taxDeductionKrw`도 ×7 한다. 원화 필드(사건의 `realizedGainKrw`·`taxKrw`, `taxEstimate`의 금액)도 7로 나눠 비교하되 큰 항의 차이므로 `1e-8`로 본다(나머지는 `1e-10`) |
| INV-16 | `simple`만. `korea`의 비용 단조성은 증명하지 못했다. `shortfall`은 포함: 같은 일정에서 보유가 많은 쪽의 `μ`가 더 커서 `h' = max(h, μ·t)`의 대소가 유지되므로(자산별 우위가 보존된다) 납입이 대소 관계를 뒤집지 않는다 |
| INV-17, INV-18 | `simple`만. `korea`의 환급과 원화 기준에서는 부호와 단조성이 다르다(`fxMode none`에서 달러 가격이 그대로여도 환율 차익이 과세된다) |
| INV-20 | `simple`만. `korea`에서 `noDist`는 `dividendKrw`와 원가를 바꾼다 |
| INV-22, INV-23 | 새 케이스에 그대로 적용한다. 사건의 `realizedGainKrw`·`taxKrw`는 접두 동일의 2항에 들어간다(사건 전체 비교). 추가로 `taxEstimate.byYear`는 컷이 든 해보다 **앞의 완결된 해** 행만 같음을 요구한다(허용오차 0). 컷이 든 해의 값은 달라진다 |
| INV-24 | `bounds`는 id 키라 `reversed`의 영향을 받지 않는다. 원화 필드는 `1e-8`(INV-14와 같은 이유: 자산 합산 순서가 바뀐다) |
| INV-25 | `ov`는 케이스의 `bounds`를 그대로 가져가고 규칙만 band로 바꾼다 |
| INV-27 | 환율 null 조항에 `korea`를 더한다(`fxMode none`이어도 구간의 `fx.usdkrw`에 null이 있으면 `null_gap`). 성공 결과의 `taxEstimate` 숫자가 모두 유한하다(비유한 수는 null로 직렬화되므로 null이 없어야 한다) |
| INV-28 | `bounds`가 있으면 `ruleNone` 변형에 `bounds_unused`가 더해지므로 `warnings`를 빼고 비교한다 |
| INV-29 | `simple`이고 `target`일 때만(재생이 `target·C/(1+c)`를 더하고 `simple`의 세금을 읽는다). `korea`와 `shortfall`은 INV-40이 맡는다 |
| INV-31 | 이탈 집합 `B(d)`를 INV-05의 쪽별 정의로. **3항을 고쳤다:** 판정 행 `d`에 이탈이 있고 `d+1 ≤ n−1`이면 행 `d+1`에 (`trigger`, `decisionDate`가 맞는) 사건이 있거나, **사건 없이 행 `d+1`의 비중이 거래 후 비중과 `2e-10` 안이고 현금 비중이 0**이다. 거래 후 비중은 `full`·복원 행이면 `target`, `partial`이면 `B(d)`의 자산은 `target`, 나머지는 행 `d+1`의 비중에 비례해 `1 − Σ_{B}target`을 나눈 값이다. `shortfall` 납입이 이탈을 없애는 날(해석 확정 12.6)의 정상 결과다. 한계에 "`partial` 뒤 비이탈 자산의 경계 이탈"을 더한다: 그 자산이 곧바로 이탈일 수 있고 이는 다음 판정의 몫이라 거래 후 모든 자산이 경계 안이라고 요구하지 않는다 |

## M3: 새 불변식

변형(variant)을 더한다: `explicit`(새 필드를 명시한 기본값으로: `contributionPolicy: target`, `taxMode: simple`, `taxDeductionKrw: 2500000`, `dividendWithholdingPct: 15`, `bounds: {}`), `noBounds`(`bounds` 제거), `bandBounds`(모든 보유 자산에 `minPct = max(0, target% − bandPct)`, `maxPct = min(100, target% + bandPct)`), `spread5`(같은 식에서 `bandPct` 대신 5), `shortfall`(`contributionPolicy = shortfall`), `simple`(`taxMode = simple`), `wh`(`dividendWithholdingPct`를 다른 값으로: 원래 0이면 27.5, 아니면 0).

### INV-32 기본값 동치
- **식:** 새 필드가 하나도 없는 케이스에서 변형 `explicit`의 결과가 원 결과와 전 필드에서 허용오차 0으로 같다. `simple`에서 `taxDeductionKrw`와 `dividendWithholdingPct`를 0으로 바꿔도 같다(`korea`만 효력).
- **적용:** 새 필드(`bounds`, 네 옵션)가 없는 케이스(실패 케이스 포함). **허용오차:** 0.
- **잡는 버그:** 기본값 경로가 필드가 없을 때와 다름, `simple`이 공제·원천징수율을 읽음, `bounds: {}`가 경고나 판정을 바꿈.

### INV-33 경계로 쓴 밴드
- **식:** 규칙이 `band`·`composite`일 때 변형 `bandBounds`의 결과가 변형 `noBounds`의 결과와 전 필드에서 허용오차 0으로 같다(범위 밖 값은 `invalid_bounds`이므로 자른다. 자른 쪽은 어차피 이탈할 수 없다). `noBounds` 결과의 판정 행에 `abs(abs(w−target) − bandPct/100) < 1e-12`인 자산이 있으면 그 케이스는 뺀다(`w < minPct/100`과 `target − w > band`가 마지막 비트에서 갈릴 수 있다).
- **적용:** 성공이고 규칙이 `band` 또는 `composite`. **허용오차:** 0.
- **잡는 버그:** 판정식의 쪽 선택 오류(위쪽 경계를 아래쪽에도 씀), 경계를 id가 아니라 인덱스로 조회, 경계가 있는 쪽을 `bandPct`로 계속 판정.

### INV-34 효력 없는 경계
- **식:** 규칙이 `none`·`calendar`·`interval`일 때 변형 `spread5`의 숫자 결과가 `noBounds`와 같고(허용오차 0, `warnings` 제외) `warnings`의 코드 목록이 `noBounds`의 것에 `bounds_unused` 하나가 더해진 것과 같다.
- **적용:** 성공이고 규칙이 `none`, `calendar`, `interval`. **허용오차:** 0.
- **잡는 버그:** 경계가 달력 규칙을 바꿈, 경고 누락·중복.

### INV-35 납입은 매도하지 않고 합계가 맞다
- **식:** `contributionPolicy = shortfall`, `real = false`, 그 행에 사건이 없는 흐름일 `d`에서 `Δ_a = weights[d][a]·value[d] − h_a(d)`가 `Δ_a ≥ −TOL·max(1, value[d])`이고 `Σ_a Δ_a = F_d/(1+c)`(`eq_s`, `TOL`, `S = max(1, value[d])`).
- **적용:** 성공이고 `shortfall`이고 `real`이 아니고 위 조건의 행이 있다. **허용오차:** `TOL`.
- **잡는 버그:** 납입에서 매도, 납입 비용을 이중으로 뺌(`N` 대신 `C`로 채움), 금액 누락.

### INV-36 납입 수준 오라클
- **식:** INV-35와 같은 행에서 `Δ_a`가 독립 구현(`[0, H+N]`에서의 이분법)이 구한 `max(0, μ·t_a − h_a(d))`와 같다(`Σ_a max(0, μ·t_a − h_a) = N = F_d/(1+c)`). 사지 않은 자산은 목표를 넘어 있을 수 있고, 산 자산(`Δ_a > 1e-9·value`)만 납입 뒤 `(h_a+Δ_a)/(Σh+N) ≤ t_a + 1e-9`이다(해석 확정 13.2a).
- **적용:** INV-35와 같다. **허용오차:** `eq_s`, `TOL`.
- **잡는 버그:** 수준 계산 오류, 부족분에 비례해 나눔, 현금을 분모에 넣음.

### INV-37 부족분 우선은 할 일이 없으면 `target`과 같다
- **식:** `contributionPolicy = target`인 케이스의 변형 `shortfall`: (a) `C = 0`이면 전 필드 허용오차 0으로 같다. (b) 자산이 하나이면 `1e-12`로 같다. (c) `I = 0`, `C > 0`이면 첫 자금 행 `f`까지의 `value`, `twr`, `dailyReturns`, `weights`가 `1e-12`로 같다(첫 납입은 `H = 0`이라 목표 비중 매수. 이후는 정책이 달라 같지 않다).
- **적용:** 성공이고 `target`이고 `C = 0` 또는 자산 하나 또는 `I = 0`. **허용오차:** 위.
- **잡는 버그:** 경계 사례 분기 오류(`H = 0`, 납입 0, 자산 하나).

### INV-38 연간 세액
- **식:** `korea` 결과에서 (1) `taxEstimate.ratePct = taxRatePct`, `deductionKrw = taxDeductionKrw`, `estimate = true`. (2) `byYear` 행의 `year`가 결과 시작 연도부터 종료 연도까지 빠짐없다. (3) 해마다 `realized = Σ(그 해 사건의 realizedGainKrw)`, `byYear.realizedGainKrw = realized`, `taxableKrw = max(0, realized − D)`, `byYear.taxKrw = f(realized)`, `Σ(그 해 사건의 taxKrw) = f(realized)`, `byYear.taxKrw ≥ 0`. (4) 해 안에서 사건 순서대로 `taxKrw = f(X+Δ) − f(X)`(`X` = 그 해 앞 사건들의 실현 합. 공제는 사건마다가 아니라 해마다 한 번). (5) `total.taxKrw = Σ byYear.taxKrw`. (6) FIFO 열이 있으면 `fifoTaxKrw = f(fifoRealizedGainKrw)`. (연도는 사건 날짜의 달력연도.)
- **적용:** 성공이고 `korea`. **허용오차:** `eq_s`, `TOL`, `S = Σ|realized|`.
- **잡는 버그:** 통산 누락(자산별·사건별 과세), 공제 중복, 연 초기화 누락, 손실 이월, 환급 하한 0, `byYear` 행 누락.

### INV-39 `korea`와 `simple`의 차등
- **식:** `fxApplied`, `real = false`, `D = 0`이고 INV-40의 재생에서 **모든 매도 자산의** 실현손익이 0 이상(사건 합이 아니라 자산별: `gain/max(1, 항 크기) ≥ −1e-9`)이며 원가 잘림이 없으면, 변형 `simple`의 결과와 `warnings`, `taxEstimate`, 사건의 `realizedGainKrw`·`taxKrw`를 뺀 전 필드가 `1e-9`로 같다.
- **근거:** 해석 확정 15.5. `simple`은 자산별로 손실을 0으로 자르고 `korea`는 통산하므로 자산별 조건이 필요하다.
- **적용:** 위 조건을 재생이 확인한 케이스. **허용오차:** `eq`, `1e-9`.
- **잡는 버그:** 원화 환산 오류(`κ`), 방정식 일반화 오류.

### INV-40 원화 이동평균 재생
- **식:** `real = false`인 `korea` 결과에서 원가 `B_a`를 다시 쌓는다: `B_a = target_a·I/(1+c)·κ_s`; 행 `d`마다 재투자 ON이고 `y ≠ 0`이면 `paid = marked_a·y/(1+y)`(`marked_a` = ①단계 뒤 보유)로 `B_a += paid·κ_i`(0 아래는 0으로 자르고 `clipped`), 흐름일이면 `B_a += Δ_a·κ_i`(`target`은 `t_a·N`, `shortfall`은 INV-36의 오라클 `Δ_a`), 사건이 있으면 `held_a = preWeights[a]·preValue`로 `trade_a < 0`이면 `gain_a = S·κ_i − (S/held_a)·B_a`, `B_a *= (held_a+trade_a)/held_a`, 아니면 `B_a += trade_a·κ_i`. 그러면 사건의 `realizedGainKrw = Σ gain_a`, `taxKrw = f(X+Σ) − f(X)`(해마다 `X`), `tax = taxKrw/κ_i`, `taxEstimate.unrealizedGainKrw.movingAverage = Σ_a(h_a,끝·κ_끝 − B_a)`(자산만, 현금 제외)이다. `clipped`이면 `basisClipped`가 true이고, 재생이 잘리지 않았는데 true인 것은 FIFO 열이 있을 때만 허용한다(FIFO 로트가 따로 잘렸을 수 있다). 사건의 `real`이 아닌 금액은 모두 이 재생의 입력이다.
- **적용:** 성공이고 `korea`이고 `real`이 아니다. **허용오차:** `eq_s`, `TOL`, `S` = 항의 크기(`S·κ + (S/held)·B` 합 등).
- **잡는 버그:** 원가 갱신 오류(납입·재투자·리밸런싱 매수·매도 비율), 환율 날짜 오류(취득일 대신 양도일), `fxMode = none`에서 `κ = fx[s]`, 분배 재투자를 원가에서 누락, 미실현에 현금 포함.

### INV-41 FIFO 보존과 단일 로트
- **식:** `basisClipped = false`인 `korea` 결과에서 (1) FIFO 열(`byYear[].fifoRealizedGainKrw`·`fifoTaxKrw`, `unrealizedGainKrw.fifo`)이 있고 (2) `Σ realized + unrealized`가 두 방법에서 같다(`eq_s`, `TOL`). 사건이 하나이고 `C = 0`이고 분배 재투자가 없으면(재투자 OFF이거나 구간에 분배 없음) 모든 자산의 로트가 하나이므로 해마다 `fifoRealizedGainKrw = realizedGainKrw`, `fifoTaxKrw = taxKrw`이고 `fifo` 미실현 = 이동평균 미실현이다.
- **적용:** 성공이고 `korea`이고 `basisClipped = false`. `basisClipped`는 결과 필드이므로 `real`에서도 적용 여부를 정할 수 있다. **허용오차:** `TOL`.
- **잡는 버그:** 로트 소진, 분배 로트 누락, 가치 0 로트 처리, FIFO 값이 경로에 샘.

### INV-42 추정은 경로를 바꾸지 않는다
- **식:** `korea` 결과에서 (1) `taxEstimate.withholdingPct = dividendWithholdingPct`. (2) 해마다 `withholdingKrw = dividendKrw·pct/100`(`1e-12`), `dividendKrw ≥ 0`, `total.withholdingKrw = Σ`. (3) (`real`이 아니면) `dividendKrw`가 양수 분배의 합 `Σ_{y>0} paid·κ_i`와 같다(INV-40의 재생). (4) 변형 `wh`의 결과가 `withholdingPct`, `withholdingKrw`, `total.withholdingKrw`를 뺀 전 필드에서 허용오차 0으로 같다.
- **적용:** 성공이고 `korea`. **허용오차:** 위.
- **잡는 버그:** 추정이 경로에 샘, 음수 분배를 받은 돈으로 셈, 분배일이 아닌 환율 사용.

### INV-43 방정식 잔차
- **식:** `korea` 결과의 사건마다 `postValue = preValue − cost − tax`(부호 있는 세금, `TOL`), `real`이 아니면 `tax = taxKrw/κ_{dateIndex}`, `tax`와 `taxKrw`의 부호가 같고, 환급(`taxKrw < 0`)이면 `postValue > preValue − cost`. `real`은 그날 표시 계수를 결과만으로 알 수 없어 앞의 두 항과 부호만 본다.
- **적용:** 성공이고 `korea`이고 사건이 있다. **허용오차:** `TOL`.
- **잡는 버그:** 해 구간 오류(환급을 못 받는 `[0, total]`), 부호 오류, 세금을 방정식 밖에서 계산.

---

## 부록: 일부러 만들지 않은 불변식과 이유

- **밴드·복합 규칙의 비용·세금 단조성.** 비용이 경로를 바꿔 실행일이 달라지므로 일반적으로 성립하지 않는다(INV-16, INV-17은 고정 일정 규칙에 한정).
- **재투자 ON ≥ OFF.** 분배 `y`가 음수(T-bill 음수 금리)일 수 있고, 현금은 수익률 0이므로 부호가 갈린다.
- **환율 적용·실질 환산 세금 재생.** 세금 기준 통화가 원화 원가(해석 확정 4)라 달러 결과만으로 재생할 수 없다. INV-01, INV-02, INV-03은 이 모드들에서도 돈의 흐름을 막는다.
- **밴드 이탈 판정의 경계(`>`와 `≥`)**: 합성 수익률이 경계에 정확히 걸리지 않는다. 기존 `band.test.ts`의 손계산 케이스가 맡는다. M3의 경계(`w == maxPct/100`)도 같다. 목표에 정확히 붙인 경계(`minPct = maxPct = 목표`)는 전체 복원 직후 비중이 목표와 반올림 오차 하나 차이라 판정이 마지막 비트에 달려 있어 대칭성 불변식의 입력으로 쓰지 않는다(골든이 맡는다).
- **(M3) `korea`의 공제·세율에 대한 `finalValue` 단조성.** 세금이 보유를 바꿔 다음 실현손익을 바꾸므로 환급이 있으면 증명할 수 없다. 관측값으로 믿지 않는다.
- **(M3) `korea`·`shortfall`에서 `real`의 금액 재생.** 표시 금액이 그날 CPI로 환산되어 결과만으로 보유(엔진 단위)를 다시 쌓을 수 없다. INV-35·36은 `real`을 빼고, INV-40·43은 원화 필드와 부호만 본다.
