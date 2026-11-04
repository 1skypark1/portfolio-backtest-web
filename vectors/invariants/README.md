# 돈 회계 불변식 스위트 (M1)

손으로 계산한 정답 없이 **돈 회계 버그를 잡는** 테스트 벡터다. 정답 숫자 대신 결과 안의 항등식, 입력을 바꿨을 때의 대칭성, 단순한 재생 오라클을 쓴다. 손계산 골든은 `vectors/golden/`(다른 세션), Python 독립 계산기 대조는 `scripts/verify_engine.py`가 맡는다.
M2에서 `crates/pbl-engine`을 새로 쓸 때 같은 파일을 읽어 TS 엔진과 같은 불변식을 확인한다.

| 파일 | 내용 |
|---|---|
| `invariants.md` | 불변식 29개의 명세: 식, 적용 케이스, 허용오차, 잡으려는 버그. 언어 독립 |
| `cases.json` | 합성 데이터셋 8개와 케이스 148건. **생성해서 저장한 파일**이다. Rust는 재생성하지 않고 이 파일을 읽는다 |
| `src/engine/__tests__/invariants.test.ts` | TS 러너와 `cases.json` 생성기 |

실제 데이터(`data/`, `public/data`)는 쓰지 않는다. 모든 입력은 아래 PRNG로 만든 합성 값이다. 그래서 이 스위트는 워크트리와 데이터 없는 환경에서도 전부 돈다(`npm test`의 일부).

## 실행

```bash
npx vitest run src/engine/__tests__/invariants.test.ts
```

실패하면 `INV-07 [c042-D02] value[17]: actual … expected …`처럼 불변식 번호, 케이스 id, 어디가 어긋났는지가 바로 나온다.
마지막 `summary` 테스트는 불변식별 적용 케이스 수와 허용오차 사용량의 최댓값을 `--silent=false`로 보여 준다.

`cases.json`을 일부러 바꿀 때만 재생성한다.

```bash
UPDATE_INVARIANT_CASES=1 npx vitest run src/engine/__tests__/invariants.test.ts
```

생성기를 바꾸고 파일을 갱신하지 않으면 `cases.json is what the generator makes` 테스트가 바이트 비교로 실패한다. 생성기는 엔진을 한 번 돌려 "성공해야 할 무작위 케이스"만 남기므로 엔진 규칙이 바뀌면 케이스가 달라질 수 있다. 엔진이 바뀌어도 이 파일을 임의로 다시 만들지 말고, 바꾼 이유를 기록한다.

## cases.json

```
{ "schemaVersion": 1,
  "generator": { "prng": "mulberry32", "seed": 20261104, "normal": "(u1+u2+u3+u4-2)*1.7320508075688772" },
  "expectedFailures": [ { "invariant", "caseId", "note" } ],
  "datasets": { "D01": Dataset, ... },                 // 계약 §3 형식
  "cases": [ { "id", "dataset", "portfolio", "options", "expectFailure", "tags" } ] }
```

사람이 diff를 읽도록 데이터셋 하나와 케이스 하나를 한 줄에 쓴다. 수익률은 소수 8자리(계약 §3), 환율은 소수 2자리, CPI는 소수 3자리로 반올림해 저장했다. 숫자 표기는 JSON 그대로 읽으면 된다(double 왕복에 손실이 없다).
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

### 케이스 148건

무작위 혼합 102건(요청 시작·종료일은 때로 휴장일, 규칙 13종 중 하나, 초기금 0 약 8%, 납입 약 절반, 비용·세금 유무, 재투자 ON/OFF, `fxApplied` 약 20%, `real` 약 20%, `actualOnly` 약 20%, 포트폴리오별 규칙 덮어쓰기 약 10%. 엔진에서 성공한 것만 남김)과 명시 케이스 46건(분배만 하는 자산에서 매도가 일어나는 세금 케이스, 전액 손실 하루가 있는 자산, 초기금 0, 납입이 포트폴리오보다 훨씬 큰 케이스, 매수 후 보유, 장기 주기, 자산 하나, `actualOnly` 이동, 거절 사유 8가지와 null 거절 5건).
적용 현황(`summary` 테스트가 출력): 불변식당 적용 케이스 수는 INV-07이 10건으로 가장 적고(규칙 `none`·환율 없음·명목 조건), INV-28이 11건, 나머지는 16건 이상이다. 어떤 불변식도 조용히 적용되지 않게 `coverage` 테스트가 최소 케이스 수와 이벤트·세금·매도·현금 유무를 확인한다.

## 엔진 위반

원본 TS 엔진에서 29개 불변식 모두 148건에서 위반 없음.

| 불변식 | 케이스 id | 기대 / 실제 | 판정(엔진 버그 / 명세 해석) 근거 |
|---|---|---|---|
| (없음) | | | |

위반을 발견하면 이 표에 적고 테스트 파일의 `EXPECTED_FAILURES`에도 `{invariant, caseId, note}`로 올린다. 그러면 `cases.json`의 `expectedFailures`로 나가 TS와 Rust가 같은 목록을 쓴다. 러너는 `expectedFailures`에 있는 위반만 허용하고, 목록에 없는 위반과 더 이상 실패하지 않는 항목(제거 필요)을 모두 실패로 센다. 허용오차를 늘려 통과시키지 않는다.
명세가 틀렸다고 판명되면 `invariants.md`를 고치고 근거를 이 절에 남긴다.

생성 중에 명세를 고친 곳은 두 곳이다. 둘 다 엔진 버그가 아니라 처음 쓴 명세의 오류였다.
- INV-21: `dataMode = actualOnly`인 원 실행에서 요청 시작일이 실제 시작일보다 앞서면 `extended`와 시작일이 달라 같지 않다. 비교 기준을 결과 시작일이 아니라 "요청 시작일 이후 첫 거래일 `s0`"로 바꿨다.
- INV-07 적용 케이스가 8건에 못 미쳐 매수 후 보유 명시 케이스를 4건 더했다(명세는 그대로).

## 변이 시험

목적: 일부러 넣은 돈 회계 버그를 이 스위트가 잡는지 본다. `src/engine/simulate.ts`에 버그를 하나씩 작업 트리에 임시로 넣고(문자열 치환, 치환 대상이 정확히 한 군데인지 확인) 불변식 테스트만 돌렸다. 한 번 돌 때마다 `simulate.ts`를 원상 복구했고, 마지막에 `git diff src/engine/*.ts`가 비어 있음을 확인했다.
"기존 테스트"는 `src/engine` 아래 이 스위트를 뺀 기존 테스트 전부(실제 데이터 테스트는 이 환경에서 건너뜀)다. 실패한 테스트 수를 적었다.

| 번호 | 파일 | 넣은 버그 | 실패한 불변식 | 개수 | 기존 테스트 실패 수 |
|---|---|---|---|---|---|
| M01 | simulate.ts | contribution cost counted but not charged (net = flow) | 01, 02, 07, 09, 16, 29 | 6 | 6 |
| M02 | simulate.ts | contribution cost neither charged nor counted | 02, 07, 09, 16, 29 | 5 | 5 |
| M03 | simulate.ts | tax left out of the post-trade solve (tax still reported) | 01, 03, 09, 11, 17 | 5 | 5 |
| M04 | simulate.ts | reinvested distribution not added to the cost basis | 18, 29 | 2 | 2 |
| M05 | simulate.ts | cost equation solved with V instead of V' (post = V - c*sum|a V - h|) | 01, 03, 09, 11, 17 | 5 | 6 |
| M06 | simulate.ts | slippage charged twice | 02, 03, 07, 09, 10, 15, 16, 29 | 8 | 1 |
| M07 | simulate.ts | event turnover counts buys only | 01, 03, 09, 11 | 4 | 5 |
| M08 | simulate.ts | loss sells earn a tax credit (no max(0, gain)) | 02, 03, 09, 11, 17, 18, 29 | 7 | 0 |
| M09 | simulate.ts | reinvest off: paid distribution stays in the position as well as in cash | 01, 03, 07, 09, 11, 18 | 6 | 5 |
| M10 | simulate.ts | contribution not added to invested | 01, 02, 07, 08 | 4 | 4 |
| M11 | simulate.ts | contribution buys only the first asset | 07, 24, 29 | 3 | 2 |
| M12 | simulate.ts | TWR starts at 1 instead of 1/(1+c) | 10, 11 | 2 | 2 |
| M13 | simulate.ts | daily-return cost measured against yesterday's value | 09 | 1 | 4 |
| M14 | simulate.ts | cash not swept at a rebalance (stays as cash and as positions) | 01, 05, 09, 11, 23 | 5 | 3 |
| M15 | simulate.ts | an extra contribution on the day after the start | 04, 07, 08, 09, 12, 29 | 6 | 11 |
| M16 | simulate.ts | returns read one day ahead (look-ahead) | 07, 18, 22, 23, 29 | 5 | 114 |
| M17 | simulate.ts | average cost not reduced after a sale | 29 | 1 | 1 |
| M18 | simulate.ts | purchases at a rebalance not added to the cost basis | 18, 29 | 2 | 0 |
| M19 | simulate.ts | totalCost not converted to display units (real mode) | 01, 02 | 2 | 0 |
| M20 | simulate.ts | tax computed on the whole sale, not on the gain | 01, 03, 09, 11, 17, 18, 29 | 7 | 5 |
| M21 | simulate.ts | slippage ignored on contributions | 01, 02, 07 | 3 | 3 |
| M22 | simulate.ts | fx contribution converted at the wrong day (start rate) | 08, 09, 12 | 3 | 2 |
| M23 | simulate.ts | tax charged on the post-trade value but not removed from holdings (tax reported only in event) | 09, 11 | 2 | 1 |
| M24 | simulate.ts | distribution yield sign flipped in the reinvest-off payout | 07, 29 | 2 | 5 |
| M25 | simulate.ts | partial band: the non-breached share the remainder by target, not by value | 05 | 1 | 3 |
| M26 | simulate.ts | composite restore day follows the band policy instead of a full restore | 05 | 1 | 2 |
| M27 | simulate.ts | reinvested distribution also credited to cash (double count) | 01, 06, 07, 09, 11, 20, 28 | 7 | 3 |
| M28 | simulate.ts | next day's return base is the pre-flow value | 09, 11, 27 | 3 | 8 |
| M29 | simulate.ts | quarterly rebalance in months 1,4,7,10 (wrong month set) | 04 | 1 | 5 |
| M30 | simulate.ts | interval counted from January, not from the start month | 04 | 1 | 1 |
| M31 | simulate.ts | zero-trade checks count as rebalance events | 03, 05, 14, 15, 19, 21, 24, 25, 26, 28 | 10 | 1 |
| M32 | simulate.ts | cash P&L not converted to display units | 01 | 1 | 0 |
| M33 | simulate.ts | band decision uses the previous day's weights (stale decision) | 05, 23 | 2 | 11 |
| M34 | simulate.ts | contribution cost counted on the gross flow | 01, 02, 07 | 3 | 3 |
| M35 | simulate.ts | initial purchase without cost (v0 = initial) | 01, 02, 07, 11, 16, 29 | 6 | 8 |
| M36 | simulate.ts | contribution not added to the cost basis | 18, 29 | 2 | 1 |
| M37 | simulate.ts | calendar rebalance allowed on the last data day | 04 | 1 | 2 |
| M38 | simulate.ts | sale proceeds lose the cost: trades booked at post value but cost = c * pre-trade turnover | 01, 03, 09, 11 | 4 | 5 |
| M39 | metrics.ts | CAGR uses 365 days instead of 365.25 | 13 | 1 | 0 |
| M40 | metrics.ts | volatility annualised with sqrt(250) | 13 | 1 | 0 |

**요약.** 버그 40개(`simulate.ts` 38, `metrics.ts` 2)를 모두 이 스위트가 잡았다. 한 버그당 평균 3.5개, 중앙값 3개 불변식이 실패한다. 하나의 불변식만 잡은 것은 M13, M17, M25, M26, M29, M30, M32, M37, M39, M40다. 각 불변식은 적어도 한 버그에서 실패했다.
- **처음에 놓친 것.** 불변식 28개로 돌린 첫 시험에서 M17(매도 뒤 평균단가를 줄이지 않음)이 아무 불변식에도 걸리지 않았다. 세금의 크기를 직접 확인하는 식이 없었기 때문이다. 이를 잡으려고 **INV-29(평균단가 세금 재생)** 를 추가했다. 추가한 뒤 M17은 INV-29에서 실패한다. 그 전까지 분배 원가·매수 원가 버그(M04, M18, M36)는 가격 이익이 없는 데이터에서만 도는 INV-18에만 걸렸고, 지금은 INV-29도 걸친다.
- **기존 테스트가 못 잡은 것.** 기존 `src/engine` 테스트 299건(건너뜀 37건 포함, 실제 데이터 테스트 제외)이 M08, M18, M19, M32, M39, M40를 놓쳤다. M08(손실 매도에 세금 환급), M18(리밸런싱 매수를 원가에 안 더함), M19(`real`에서 `totalCost` 환산 누락), M32(`real`에서 현금 손익 환산 누락)는 돈 회계 버그이고, M39·M40은 CAGR 일수 기준과 √252 상수를 바꿔도 기존 테스트가 통과한다는 뜻이다(지표 상수를 숫자로 고정하는 테스트가 없다). 이 둘은 이 스위트의 INV-13이 잡는다. 기존 테스트의 이 구멍은 이 브랜치에서 고치지 않았다(`src/engine/__tests__`의 다른 파일은 범위 밖).
- **예상과 달리 약한 부분.** 부분 복원의 배분(M25)과 복합 복원의 정책(M26)은 INV-05 하나에만 걸리고, 일정 버그(M29, M30, M37)는 INV-04 하나에만 걸린다. 이 둘이 이 스위트의 단일 방어선이다.
- **재현.** 치환은 아래 부록의 `-` 줄을 `+` 줄로 바꾸는 것이다(원문에 정확히 한 군데). 시험마다 파일을 원상 복구했고 마지막에 `git diff src/engine/*.ts`가 비어 있음을 확인했다. 치환 자체는 커밋하지 않았다.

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
```

## 한계

- 같은 계약을 읽은 오라클이라 **계약 해석 자체가 틀리면 잡지 못한다**(독립 구현 대조는 `verify_engine.py`의 몫이다). INV-07과 INV-29의 재생은 계약 문장의 직접 구현일 뿐이다.
- 밴드·복합 규칙의 비용·세금 단조성, 재투자 ON/OFF 대소, 환율 적용·실질 환산의 세금은 성립하지 않거나 달러 결과만으로 재생할 수 없어 쓰지 않았다(`invariants.md` 부록).
- `fxApplied`와 `real`에서는 INV-01–03, 05, 06, 09(흐름 없는 날), 10, 14, 21–28이 돈의 흐름을 막지만 INV-07, 08(real), 12(real), 29는 적용하지 않는다. 환율 적용 세금은 원화 원가 기준 재생이 없어 해당 버그를 이 스위트가 잡는 보장이 약하다.
- 합성 데이터라 실제 시장의 꼬리(2008, 2020)와 분배 달력은 없다. 대신 점프·전액 손실·장기 휴장·음수 분배를 넣었다.
- 경계 판정(밴드 `>` 대 `≥`)은 합성 수익률이 경계에 정확히 걸리지 않아 다루지 않는다. 기존 손계산 테스트가 있다.
- 케이스 148건은 TS 엔진 실행 시간 3초 안팎이다. Rust가 같은 불변식을 구현할 때 `compare`, `future`, `trunc` 같은 변형은 Rust 쪽에서 직접 다시 실행해야 한다(변형 정의는 `invariants.md`).
