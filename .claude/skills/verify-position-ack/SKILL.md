---
name: verify-position-ack
description: 설명되지 않는 보유 변화(POSITION_UNEXPLAINED)의 보고·대기·ack 순서를 TLA+ 모델로 검사한다(CONTRACT §8.9 R5·R7). crates/pbl-gateway나 crates/pbl-account에서 대사(reconcile), 목록 지연 대기(listGraceSec, unexplained_since), `pbl ack --position`과 `pbl ack <orderId>`, 대사 기준선(baseline), 계획 게이트, 메모리 정지(memory_halts)를 바꾸거나 검토할 때 쓴다.
---

# 보유 변화 ack 검증

**규칙:** 주문 목록으로 설명되지 않는 보유 변화는 먼저 `RECONCILE`에 `POSITION_UNEXPLAINED`로 보고되고, 소유자가 ack한 뒤에만 계획에 쓰인다.
**깨지면:** 소유자가 모르는 분할·이체·목록에 없는 주문이 든 수량으로 계획이 나오고, 소유자가 그 계획대로 실제 주문을 낸다.

시험은 정해 둔 순서 몇 개를 본다. 이 모델은 점검 하나가 브로커를 읽는 동안 브로커, 소유자, 재시작, 쓰기 실패가 끼어드는 순서를 5절의 범위 안에서 **모두** 본다.

## 1. 검사한다

```sh
node .claude/skills/verify-position-ack/check.mjs
```

2분 안에 끝난다. `--deep`은 두 주짜리 주문과 다른 변화를 함께 보며 몇 분 더 걸린다. 첫 실행은 TLC 1.7.4와 Java 21(약 50MB)을 체크섬을 확인해 `.runtime/formal/`(커밋 안 함)에 받는다. macOS 전용이고 실제 데이터와 계좌는 쓰지 않는다.

| 종료 코드 | 뜻 | 할 일 |
|---|---|---|
| 0 | 결과가 기록과 같고 덮는 파일도 그대로다 | 끝. 덮는 파일 밖의 변경이 4절의 값을 쓰거나 읽으면 2절 |
| 3 | 덮는 파일이 바뀌었다. 결과는 아직 **옛 코드**의 것이다 | 2절 |
| 1 | 결과가 기록과 다르다(`DIFFERENT`) | 3절 |
| 2 | 도구나 모델이 돌지 않았다 | 메시지가 가리키는 `.out` 파일을 읽는다 |

TLC는 모델을 읽고 Rust 코드는 읽지 않는다. 스크립트는 코드가 바뀐 것만 알려 주고 뜻은 모른다. **종료 코드 3은 통과가 아니다.**

## 2. 모델을 바뀐 코드에 맞춘다

1. 검사가 찍은 `git diff`로 바뀐 곳을 읽는다. 커밋하지 않은 변경도 나온다. 4절에 적힌 함수나 그 함수가 쓰는 값이 아니면 대개 무관하다(로그, 이름, 다른 필드). 무관하면 5번으로 간다.
2. `model/PositionAck.tla`에서 그 함수 이름이 적힌 동작을 찾아 같은 변경을 넣는다. 새 코드의 잠금 범위와 커밋 단위도 본다. 모델의 한 동작은 코드에서 `core` 잠금 안의 커밋 하나나 브로커 읽기 하나다.
3. 이미 있는 `Broken` 변형과 같은 변경이면 그 변형의 결과가 답이다. 규칙이 깨진다.
4. 다시 검사한다. `rest`가 깨지면 3절로 간다. 지나가면 새로 넣은 방어를 뺀 변형을 `Broken`에 더하고, 그 변형이 실패하는 것을 본다. `ack_position`이나 불일치 때의 기준선을 바꿨으면 `rest`만으로는 부족하다. `rest`는 지금 코드가 아니라 F1과 F4를 고친 변형 `fixed`를 돌기 때문이다. 3절 끝의 "발견을 고치면"을 따른다.
5. 모델이 새 코드를 그대로 말한다고 확인한 뒤에만, 코드 변경을 커밋하고 4절의 `sync`를 그 커밋으로 옮긴다. 확인하지 않았으면 옮기지 않고 그렇게 보고한다.

규칙(`NoChangeAbsorbedUnreported`, `NoPlanOnUnacceptedChange`, `NoPlanWhileReportUnacked`)을 약하게 고쳐 통과시키지 않는다. 규칙을 바꾸려면 CONTRACT §8.9가 먼저 바뀌어야 한다.

## 3. 깨진 결과를 읽는다

검사는 깨진 순서를 단계 문장으로 찍는다. 설정과 TLC 원문은 `.runtime/formal/position-ack/<이름>.cfg`와 `.out`에 있다. TLC 결과는 pstack `/statechart` 스킬로 읽는다. 그 폴더의 `PositionAck.tla`와 해당 `.cfg`를 준다. 그 스킬이 TLC나 Java를 찾지 못하면, 설치하지 말고 검사가 마지막에 찍은 두 경로를 그 스킬이 안내하는 방법으로 넘긴다. 상태가 많은 설정은 깨진 순서만 그린다.

**실제 버그인지 모델 오류인지** 가른다.

1. 단계마다 모델 동작의 주석이 가리키는 함수를 열고, 그 상태에서 코드가 그 단계를 정말 할 수 있는지 본다. `core` 잠금이나 `check_gate`가 막으면 모델 오류다.
2. 남으면 실제 게이트웨이로 재현한다. `replay_position_ack.rs`가 본보기다. 쓸 호출: 보유 변화 `h.ctl.apply_split`·`transfer_in`, 주문과 체결 `inject_manual_order`·`fill_order`·`close_order`, 목록 지연 `sc::f11_scenario`, 시간 `h.advance`, 재시작 `h.restart`, ack `h.gw.ack_position`·`ack_order`. `h.check`는 점검 **전체**를 한 번에 돌린다. 점검 중간에 끼어드는 단계는 `h.ctl.add_hook`으로 그 읽기 바로 뒤에 넣는다.

   ```sh
   cp .claude/skills/verify-position-ack/replay_position_ack.rs crates/pbl-gateway/tests/
   . "$HOME/.cargo/env"; cargo test --locked -p pbl-gateway --test replay_position_ack
   rm crates/pbl-gateway/tests/replay_position_ack.rs
   ```
3. 재현되면 발견이다. 순서를 코드의 말로 보고하고, 제품 코드는 요청받았을 때만 고친다. 재현되지 않으면 막은 것이 코드인지 시험의 순서인지 먼저 가른다. 코드의 어느 줄이 막는지 댈 수 있을 때만 모델을 고치고, 댈 수 없으면 재현하지 못한 발견으로 보고한다.

### 열린 발견 (2026-12-17)

이슈: F1 #74, F2 #75, F3 #76, F4 #77. 소유자 지시로 고치는 중이다(2026-12-17). 여기 남은 문단이 아직 열린 발견이다.

네 건 모두 실제 게이트웨이에서 재현된다. `replay_position_ack.rs`의 `f1_…`부터 `f4_…`까지가 그 순서이고, 고쳐지기 전에는 실패한다.

**F1. ack가 보고되지 않은 변화까지 받아들인다.** 모델의 `code`가 찍는다. `pbl ack --position`이 보고된 변화가 아니라 마지막 `SNAPSHOT`을 기준선으로 삼는다(`ops.rs`의 `ack_position`). R7로 기다리는 점검도 `SNAPSHOT`은 쓰므로, 아직 보고되지 않은 변화가 ack에 딸려 들어간다.

1. QQQ 3주가 이체로 들어오고, 대기 뒤 `POSITION_UNEXPLAINED`로 보고된다.
2. SPY가 분할된다. 다음 점검이 처음 보고 기다린다(`RECONCILE_STALE`). `SNAPSHOT`은 쓰고 `RECONCILE`은 쓰지 않는다.
3. 소유자가 QQQ를 보고 `pbl ack --position`을 실행한다. 기준선이 2의 `SNAPSHOT`이 된다.
4. 다음 점검은 차이를 보지 못하고 계획을 낸다. SPY 변화는 어느 `RECONCILE`에도 없다.

QQQ 없이 2의 대기 중에 ack해도 같다. 제안: ack가 차단만 풀고 기준선은 건드리지 않는다(`RECONCILE`이 이미 자기 관측을 기준선으로 남긴다). 실제 코드에서 시험해 보니 `f1_…`이 통과하고 `pbl-gateway`·`pbl` 시험은 `tests/rules.rs`의 `p12_a_skipped_plan_is_not_announced_again_until_the_breached_set_changes` 하나만 깨졌다. 그 시험이 대기 중 ack를 준비 단계의 지름길로 쓰므로, 대기를 넘긴 뒤 ack하도록 함께 고친다.

**F2. 두 목록에 겹쳐 읽힌 체결이 두 번 세어진다.** 모델 밖이다. `Broker::orders`는 OPEN을 읽고 나서 CLOSED를 읽고, 같은 주문을 합치지 않는다. 그 사이에 주문이 닫히면 `fill_deltas`가 그 체결을 두 번 더한다. 같은 종목에 설명되지 않는 변화가 정확히 그만큼 있으면 보고 없이 묻히고 계획이 나온다. 수량이 맞지 않으면 `POSITION_UNEXPLAINED`가 나므로 막히는 쪽이다(설명된 수량은 틀린다).

**F3. 목록이 보유보다 앞서도 계획이 나온다.** 이 규칙 밖이지만 R5의 "보유 변화 = 체결 변화의 합"에는 어긋난다. 직전 대사보다 먼저 낸 주문이 그 대사 뒤에야 체결로 목록에 나오면(첫 대사만이 아니라 언제든), `fill_deltas`는 그 체결이 기준선 보유에 이미 들어 있다고 본다. 보유에 아직 없어도 대사는 OK이고, 체결된 주식을 뺀 수량으로 계획이 나온다. CONTRACT R7의 "한계"는 거짓 양성 쪽만 적고 있다.

**F4. 불일치 때 본 체결이 다음 변화도 설명한다.** 모델의 `code-mismatch`가 찍는다. 닫힌 주문에 체결이 새로 나오거나 목록이 체결을 되돌리면 `RECONCILE_MISMATCH`로 멈추고, 장부의 체결 수(`order_fills`)와 기준선의 체결 수는 옛 값으로 남는다. 다음 점검은 같은 체결을 다시 변화로 세므로, 그사이 같은 종목에 주문 없이 생긴 같은 방향, 같은 수량의 변화가 보고 없이 묻힌다. 불일치를 ack하고 재개하면 계획이 나온다. 제안: `RECONCILE`의 기준선에 장부의 값이 아니라 그때 목록에서 본 체결 수를 넣는다. 지금 `RECONCILE` 이벤트에는 그 값이 없으므로 장부에도 남겨야 한다. 메모리의 뷰만 고치면 재시작할 때 옛 값으로 돌아간다(모델의 `fixed`는 장부에 남는다고 본다). 모델에서만 확인했고 Rust로는 시험하지 않았다.

**발견을 고치면** 검사는 종료 코드 3을 낸다. 모델은 저절로 바뀌지 않으므로 `code`와 `code-mismatch`는 그대로 깨진다.

- 고친 방법이 모델의 `fixed`와 다르면 `fixed`를 먼저 새 코드에 맞춘다.
- F1: `"code"`를 `Variants`에서 `Broken`으로 옮기고 `OwnerAcksPosition`에서 옛 동작을 말하는 이름으로 바꾼다. `CheckReconciles`의 `{"code", "f4-open"}`에서는 이름을 바꾸지 말고 뺀다. 남겨 두면 F4 때문에 깨져 F1을 보지 못한다. `check.mjs`의 `code` 줄을 지운다.
- F4: `"f4-open"`도 같은 방법으로 옮기고 `check.mjs`의 `code-mismatch` 줄을 지운다.
- 해당 문단을 지우고, 재현 시험은 `crates/pbl-gateway/tests/`로 옮겨 회귀 시험으로 남긴다.

## 4. 덮는 코드와 sync 커밋

`sync`는 모델이 코드를 맞게 말한다고 마지막으로 확인한 커밋이다. `check.mjs`가 이 블록을 읽어 그 커밋과 지금 작업 트리를 파일마다 비교한다(시험 모듈, 한 줄을 다 쓰는 주석, 줄바꿈은 무시). 콜론 뒤는 모델이 말하는 함수다.

```coverage
sync 8328b6a1e1b816f1748f42c3f6a629ed1134d41f
crates/pbl-gateway/src/ops.rs: ack_position ack_order resume commit_action
crates/pbl-gateway/src/engine.rs: run_check_inner process reconcile_phase record_plan finish_check commit_list
crates/pbl-gateway/src/core.rs: open commit_all all_halt_codes flush_system_halts
crates/pbl-gateway/src/judgment.rs: judge_observation judge_reconcile judge_plan defer_unexplained
crates/pbl-gateway/src/view.rs: apply apply_reconcile make_baseline snapshot_by_hash baseline position_unexplained reconcile_mark ledger_orders
crates/pbl-gateway/src/broker.rs: observe orders holding_quantities
crates/pbl-account/src/reconcile.rs: check_ledger_orders fill_deltas explain_positions reconcile
crates/pbl-account/src/halt.rs: apply is_halted codes pending_acks ack_targets mismatch_halt resume_check
crates/pbl-account/src/order.rs: observed_state apply_observation rebase is_terminal
crates/pbl-account/src/plan.rs: gate make_plan
```

이 파일들 밖의 변경은 잡지 못한다. 다른 파일이 `LedgerView`의 `baseline`·`last_snapshot`·`last_reconcile`·`order_fills`, `HaltState`의 `position_unexplained`, `Gateway`의 `unexplained_since`를 쓰거나 읽기 시작하면, 또는 `event.rs`에서 `RECONCILE`·`POSITION_ACK`·`ORDER_ACK`의 형식이 바뀌면 2절을 직접 시작하고 그 파일을 이 블록에 더한다.

## 5. 범위

**검사하는 것:** 두 종목(QQQ, SPY), 종목마다 주문 없는 변화 한 번(장애 없이는 두 번), SPY 수동 매수 하나(한 주. 두 주짜리는 주문 없는 변화 없이 보고, `--deep`은 함께 본다), 목록이 체결을 되돌리거나 주문을 잃거나 닫힌 주문을 바꾸는 일 한 번. 주문의 체결은 목록에 늦게 나오거나 끝내 나오지 않을 수 있다. 재시작과 쓰기 실패(기록 안 됨, 앵커만 실패)는 몇 번이든 일어난다. 점검, ack, 재개 횟수에 제한이 없다.

**가정:**
- 첫 대사(L8)는 이미 OK로 끝났다.
- 분할·이체와 체결이 같은 종목에서 정확히 상쇄되지 않는다. R5는 합만 비교하므로 상쇄는 원래 보지 못한다.
- OPEN과 CLOSED 목록은 한 번에 읽힌다(F2).
- 쓰기에 실패하면 메모리 정지가 선다. 이벤트를 인코딩하지 못한 실패(`CommitError::Encode`)만 예외인데, 실제로 일어나는 입력을 찾지 못해 뺐다.
- R7의 대기는 어느 점검에서든 끝날 수 있다. 재개(H4)는 주문 ack만 조건으로 두고, 대사의 신선도는 늘 충족으로 본다. 셋 다 코드보다 넓게 허용한다.

**검사하지 않는 것:** 목록이 보유보다 앞선 상태(F3), 보고가 제때 나오는지(대기가 끝나지 않는 버그는 계획도 막으므로 이 규칙을 깨지 않는다. `tests/recheck.rs`가 본다), 이미 나온 계획을 그 뒤의 변화가 무효로 하는지, 계획의 수량 계산, 수동 주문 묶기(P13), H4의 재개 조건, 장부 파일의 내구성, 거짓 양성. 소유자가 무엇을 보고 ack했는지도 보지 않는다. `AckPosition` 요청에 무엇을 받아들이는지가 없어서, 소유자가 확인한 뒤 ack하기 전에 새 보고가 나오면 그것도 함께 받아들여진다.

이 검사의 통과는 이 모델의 통과이지 게이트웨이 전체의 통과가 아니다. `npm run check`를 대신하지 않고 그 안에서 돌지도 않는다.
