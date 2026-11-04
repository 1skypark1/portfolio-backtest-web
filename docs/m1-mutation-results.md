# M1 변이 시험 결과

시험일: 2026-11-04 밤. 로드맵 M1의 완료 조건 "일부러 넣은 돈 회계 버그를 새 테스트가 잡음, 기존 252건의 탐지 여부 기록"에 대한 기록이다. 대조 케이스는 그 사이 273건이 되었고(실패 분류·검사 순서 21건 추가), 이 시험의 결과로 276건이 되었다(아래 M30).

## 방법

- 임시 워크트리(`main`에 `claude/m1-golden`과 `claude/m1-invariants`를 합친 것)에서 `src/engine/simulate.ts`와 `metrics.ts`에 버그를 하나씩 넣고 매번 원상 복구했다. 저장소의 엔진은 바꾸지 않았다.
- 버그 40개의 치환 목록은 불변식 세션이 만든 [vectors/invariants/README.md](../vectors/invariants/README.md)의 부록이다. 같은 치환을 지휘 세션이 스크립트로 다시 적용해 아래 네 열을 직접 확인했다. 불변식 열은 불변식 세션의 보고와 일치한다.
- 열의 뜻:
  - **기존 vitest**: 이 두 스위트를 뺀 기존 `src/engine` 테스트(불변식 세션이 측정, 실제 데이터 테스트 제외).
  - **기존 대조 273건**: `tsx scripts/run_engine_cases.ts`가 낸 TS 결과를 독립 Python 계산기(`scripts/verify_engine.py`) 결과와 비교(`--compare`). 차이가 나온 케이스 수.
  - **골든**: `src/engine/__tests__/golden.test.ts`(손계산 벡터 32개).
  - **불변식**: `src/engine/__tests__/invariants.test.ts`(불변식 29개, 괄호는 실패한 번호).

## 40개 결과

| 번호 | 파일 | 넣은 버그 | 기존 vitest | 기존 대조 273건 | 골든 | 불변식 |
|---|---|---|---|---|---|---|
| M01 | simulate.ts | contribution cost counted but not charged (net = flow) | 잡음 6건 | 잡음 18건 | 잡음 | 잡음(01, 02, 07, 09, 16, 29) |
| M02 | simulate.ts | contribution cost neither charged nor counted | 잡음 5건 | 잡음 18건 | 잡음 | 잡음(02, 07, 09, 16, 29) |
| M03 | simulate.ts | tax left out of the post-trade solve (tax still reported) | 잡음 5건 | 잡음 18건 | 잡음 | 잡음(01, 03, 09, 11, 17) |
| M04 | simulate.ts | reinvested distribution not added to the cost basis | 잡음 2건 | 잡음 15건 | 잡음 | 잡음(18, 29) |
| M05 | simulate.ts | cost equation solved with V instead of V' (post = V - c*sum|a V - h|) | 잡음 6건 | 잡음 48건 | 잡음 | 잡음(01, 03, 09, 11, 17) |
| M06 | simulate.ts | slippage charged twice | 잡음 1건 | 잡음 38건 | 잡음 | 잡음(02, 03, 07, 09, 10, 15, 16, 29) |
| M07 | simulate.ts | event turnover counts buys only | 잡음 5건 | 잡음 39건 | 잡음 | 잡음(01, 03, 09, 11) |
| M08 | simulate.ts | loss sells earn a tax credit (no max(0, gain)) | **못 잡음** | 잡음 16건 | 잡음 | 잡음(02, 03, 09, 11, 17, 18, 29) |
| M09 | simulate.ts | reinvest off: paid distribution stays in the position as well as in cash | 잡음 5건 | 잡음 18건 | 잡음 | 잡음(01, 03, 07, 09, 11, 18) |
| M10 | simulate.ts | contribution not added to invested | 잡음 4건 | 잡음 48건 | 잡음 | 잡음(01, 02, 07, 08) |
| M11 | simulate.ts | contribution buys only the first asset | 잡음 2건 | 잡음 32건 | 잡음 | 잡음(07, 24, 29) |
| M12 | simulate.ts | TWR starts at 1 instead of 1/(1+c) | 잡음 2건 | 잡음 52건 | 잡음 | 잡음(10, 11) |
| M13 | simulate.ts | daily-return cost measured against yesterday's value | 잡음 4건 | 잡음 18건 | 잡음 | 잡음(09) |
| M14 | simulate.ts | cash not swept at a rebalance (stays as cash and as positions) | 잡음 3건 | 잡음 13건 | 잡음 | 잡음(01, 05, 09, 11, 23) |
| M15 | simulate.ts | an extra contribution on the day after the start | 잡음 11건 | 잡음 66건 | **못 잡음** | 잡음(04, 07, 08, 09, 12, 29) |
| M16 | simulate.ts | returns read one day ahead (look-ahead) | 잡음 114건 | 잡음 222건 | 잡음 | 잡음(07, 18, 22, 23, 29) |
| M17 | simulate.ts | average cost not reduced after a sale | 잡음 1건 | 잡음 18건 | 잡음 | 잡음(29) |
| M18 | simulate.ts | purchases at a rebalance not added to the cost basis | **못 잡음** | 잡음 18건 | 잡음 | 잡음(18, 29) |
| M19 | simulate.ts | totalCost not converted to display units (real mode) | **못 잡음** | 잡음 4건 | **못 잡음** | 잡음(01, 02) |
| M20 | simulate.ts | tax computed on the whole sale, not on the gain | 잡음 5건 | 잡음 18건 | 잡음 | 잡음(01, 03, 09, 11, 17, 18, 29) |
| M21 | simulate.ts | slippage ignored on contributions | 잡음 3건 | 잡음 18건 | 잡음 | 잡음(01, 02, 07) |
| M22 | simulate.ts | fx contribution converted at the wrong day (start rate) | 잡음 2건 | 잡음 6건 | 잡음 | 잡음(08, 09, 12) |
| M23 | simulate.ts | tax charged on the post-trade value but not removed from holdings (tax reported only in event) | 잡음 1건 | 잡음 18건 | **못 잡음** | 잡음(09, 11) |
| M24 | simulate.ts | distribution yield sign flipped in the reinvest-off payout | 잡음 5건 | 잡음 33건 | 잡음 | 잡음(07, 29) |
| M25 | simulate.ts | partial band: the non-breached share the remainder by target, not by value | 잡음 3건 | 잡음 31건 | 잡음 | 잡음(05) |
| M26 | simulate.ts | composite restore day follows the band policy instead of a full restore | 잡음 2건 | 잡음 11건 | 잡음 | 잡음(05) |
| M27 | simulate.ts | reinvested distribution also credited to cash (double count) | 잡음 3건 | 잡음 200건 | 잡음 | 잡음(01, 06, 07, 09, 11, 20, 28) |
| M28 | simulate.ts | next day's return base is the pre-flow value | 잡음 8건 | 잡음 84건 | 잡음 | 잡음(09, 11, 27) |
| M29 | simulate.ts | quarterly rebalance in months 1,4,7,10 (wrong month set) | 잡음 5건 | 잡음 38건 | **못 잡음** | 잡음(04) |
| M30 | simulate.ts | interval counted from January, not from the start month | 잡음 1건 | 273건에선 **못 잡음**, 시험 뒤 추가한 3건은 잡음 | **못 잡음** | 잡음(04) |
| M31 | simulate.ts | zero-trade checks count as rebalance events | 잡음 1건 | 잡음 9건 | 잡음 | 잡음(03, 05, 14, 15, 19, 21, 24, 25, 26, 28) |
| M32 | simulate.ts | cash P&L not converted to display units | **못 잡음** | 잡음 2건 | **못 잡음** | 잡음(01) |
| M33 | simulate.ts | band decision uses the previous day's weights (stale decision) | 잡음 11건 | 잡음 52건 | 잡음 | 잡음(05, 23) |
| M34 | simulate.ts | contribution cost counted on the gross flow | 잡음 3건 | 잡음 18건 | 잡음 | 잡음(01, 02, 07) |
| M35 | simulate.ts | initial purchase without cost (v0 = initial) | 잡음 8건 | 잡음 50건 | 잡음 | 잡음(01, 02, 07, 11, 16, 29) |
| M36 | simulate.ts | contribution not added to the cost basis | 잡음 1건 | 잡음 8건 | 잡음 | 잡음(18, 29) |
| M37 | simulate.ts | calendar rebalance allowed on the last data day | 잡음 2건 | 잡음 19건 | 잡음 | 잡음(04) |
| M38 | simulate.ts | sale proceeds lose the cost: trades booked at post value but cost = c * pre-trade turnover | 잡음 5건 | 잡음 39건 | 잡음 | 잡음(01, 03, 09, 11) |
| M39 | metrics.ts | CAGR uses 365 days instead of 365.25 | **못 잡음** | 잡음 219건 | 잡음 | 잡음(13) |
| M40 | metrics.ts | volatility annualised with sqrt(250) | **못 잡음** | 잡음 217건 | 잡음 | 잡음(13) |

## 요약

- **불변식 스위트는 40개를 모두 잡았다.** 골든은 34개를 잡고 M15, M19, M23, M29, M30, M32를 놓쳤다(골든은 케이스 32개의 손계산이라 일정·표시 단위 버그가 빠질 수 있다). 기존 대조 273건은 39개를 잡고 M30을 놓쳤다. 기존 vitest는 34개를 잡고 M08, M18, M19, M32, M39, M40를 놓쳤다.
- **대조가 놓친 M30(지정 주기를 시작 월이 아닌 1월부터 셈).** 대조 케이스의 지정 주기 규칙이 모두 1월 시작이라 두 방식의 결과가 같다. 이 틈을 닫는 케이스 3건(4월·8월·11월 시작의 지정 주기, `interval*_from_*`)을 대조 행렬에 더했고, 같은 치환에서 3건이 차이를 낸다. 대조는 276건에서 차이 0이다.
- **같은 일을 양쪽에 넣은 공통 버그.** 지금까지 대조의 구조적 약점이었던 부분이다. TS와 Python 계산기에 같은 버그를 함께 넣어 보았다.

| 공통 버그(TS와 Python 모두) | 기존 대조 273건 | Python 장부 검산 | 골든 | 불변식 |
|---|---|---|---|---|
| CM1 재투자한 분배금을 원가에 더하지 않음 | **못 잡음** | **못 잡음** | 잡음 | 잡음 |
| CM2 납입 비용을 차감하지도 세지도 않음 | **못 잡음** | **못 잡음** | 잡음 | 잡음 |
| CM3 세금을 거래 후 가치 방정식에서 빼지 않고 보고만 함 | 잡음 18건 | 잡음 18건(`ledger_mismatch`) | 잡음 | 잡음 |

공통 버그 CM1·CM2는 두 계산기가 서로 같은 값을 내므로 대조도, 내부 일관성만 보는 장부 검산도 통과한다. 골든과 불변식만 잡는다. 이것이 M1이 필요했던 이유이고, 장부 검산의 한계(`LedgerMismatch` docstring)와도 맞는다. CM3처럼 보유액과 보고된 비용이 어긋나는 종류는 장부 검산이 잡는다.

## 한계

- 변이는 `simulate.ts`와 `metrics.ts`의 한 줄 치환이다. 여러 곳이 겹친 버그, 계약 문장 자체의 오독, `index.ts`·`prepare.ts`의 오류는 이 시험이 보지 않는다.
- 골든의 기대값과 독립 계산기는 같은 작성자가 CONTRACT의 같은 문장을 읽고 썼다. 문장의 오독이 양쪽에 같게 들어가면 못 잡는다.
- 불변식의 허용오차와 케이스는 합성 데이터이므로 실제 데이터에서의 수치 안정성을 보증하지 않는다. 실제 데이터는 `check:data`의 몫이다.
