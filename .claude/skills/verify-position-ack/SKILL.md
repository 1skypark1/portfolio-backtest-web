---
name: verify-position-ack
description: 설명되지 않는 보유 변화(POSITION_UNEXPLAINED)의 보고·대기·ack 순서를 TLA+ 모델로 검사한다(CONTRACT §8.9 R5·R7). crates/pbl-gateway나 crates/pbl-account에서 대사(reconcile), 목록 지연 대기(listGraceSec, unexplained_waits, fill_waits), `pbl ack --position`과 `pbl ack <orderId>`, 대사 기준선(baseline), CLOSED 조회 창(order_window, ack_window), 계획 게이트, 메모리 정지(memory_halts)를 바꾸거나 검토할 때 쓴다.
---

# 보유 변화 ack 검증

**규칙:** 주문 목록으로 설명되지 않는 보유 변화는 먼저 `RECONCILE`에 `POSITION_UNEXPLAINED`로 보고되고, 소유자가 ack한 뒤에만 계획에 쓰인다.
**깨지면:** 소유자가 모르는 분할·이체·목록에 없는 주문이 든 수량으로 계획이 나오고, 소유자가 그 계획대로 실제 주문을 낸다.

시험은 정해 둔 순서 몇 개를 본다. 이 모델은 점검 하나가 브로커를 읽는 동안 브로커, 소유자, 재시작, 쓰기 실패가 끼어드는 순서를 5절의 범위 안에서 **모두** 본다.

## 1. 검사한다

```sh
node .claude/skills/verify-position-ack/check.mjs
```

7~10분에 끝난다(#96에서 되돌린 체결을 나중에 따라오는 보유를, #104에서 목록에서 빠지는 주문을 더해 상태가 늘었다). `--deep`은 두 주짜리 주문과 다른 변화를 함께 보며 몇 분 더 걸린다. 첫 실행은 TLC 1.7.4와 Java 21(약 50MB)을 체크섬을 확인해 `.runtime/formal/`(커밋 안 함)에 받는다. macOS 전용이고 실제 데이터와 계좌는 쓰지 않는다.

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
4. 다시 검사한다. `rest`가 깨지면 3절로 간다. 지나가면 새로 넣은 방어를 뺀 변형을 `Broken`에 더하고, 그 변형이 실패하는 것을 본다.
5. 모델이 새 코드를 그대로 말한다고 확인한 뒤에만, 코드 변경을 커밋하고 4절의 `sync`를 그 커밋으로 옮긴다. 확인하지 않았으면 옮기지 않고 그렇게 보고한다.

규칙(`NoChangeAbsorbedUnreported`, `NoPlanOnUnacceptedChange`, `NoPlanWhileReportUnacked`, `BaselineIsOneReconcile`)을 약하게 고쳐 통과시키지 않는다. 규칙을 바꾸려면 CONTRACT §8.9가 먼저 바뀌어야 한다.

## 3. 깨진 결과를 읽는다

검사는 깨진 순서를 단계 문장으로 찍는다. 설정과 TLC 원문은 `.runtime/formal/position-ack/<이름>.cfg`와 `.out`에 있다. 깨진 순서는 이 둘로 읽는다. 상태 그림이 필요하면 pstack `/statechart`를 쓰는데, 사용자 호출 전용이라 Skill 도구로 부를 수 없다. 소유자에게 그 폴더의 `PositionAck.tla`와 해당 `.cfg`를 넣은 명령 줄을 적어 주고 쳐 달라고 한다. 그 스킬이 TLC나 Java를 찾지 못하면, 설치하지 말고 검사가 마지막에 찍은 두 경로를 그 스킬이 안내하는 방법으로 넘긴다. 상태가 많은 설정은 깨진 순서만 그린다.

**실제 버그인지 모델 오류인지** 가른다.

1. 단계마다 모델 동작의 주석이 가리키는 함수를 열고, 그 상태에서 코드가 그 단계를 정말 할 수 있는지 본다. `core` 잠금이나 `check_gate`가 막으면 모델 오류다.
2. 남으면 실제 게이트웨이로 재현한다. `crates/pbl-gateway/tests/`의 `mismatch_fill.rs`와 `ack_unreported_change.rs`가 본보기다. 같은 폴더에 새 이름으로 시험을 쓰고 `. "$HOME/.cargo/env"; cargo test --locked -p pbl-gateway --test <이름>`으로 돌린다. 쓸 호출: 보유 변화 `h.ctl.apply_split`·`transfer_in`, 주문과 체결 `inject_manual_order`·`fill_order`·`close_order`, 목록에서 빼고 다시 넣기 `remove_order`·`inject_order`, 목록 지연 `sc::f11_scenario`, 시간 `h.advance`, 재시작 `h.restart`, ack `h.gw.ack_position`·`ack_order`. `h.check`는 점검 **전체**를 한 번에 돌린다. 점검 중간에 끼어드는 단계는 `h.ctl.add_hook`으로 그 읽기 바로 뒤에 넣는다.
3. 재현되면 발견이다. 순서를 코드의 말로 보고하고, 제품 코드는 요청받았을 때만 고친다. 재현되지 않으면 막은 것이 코드인지 시험의 순서인지 먼저 가른다. 코드의 어느 줄이 막는지 댈 수 있을 때만 모델을 고치고, 댈 수 없으면 재현하지 못한 발견으로 보고한다.

### 발견의 기록

지금 깨지는 채로 기록된 설정은 없다(2026-12-18). F1~F11(#74~#77, #86, #88~#93)과 #94, #95, #96, #104, #121, #123을 모두 고쳤고, 옛 동작은 `crates/pbl-gateway/tests/`의 회귀 시험으로 남아 있다.

| 발견 | 옛 동작을 잡는 것 |
|---|---|
| F1 #74, F2 #75, F4 #77, F7 #89 | `Broken` 변형과 시험 |
| #96 목록이 되돌린 체결 | ack가 기준선을 낮추던 것은 `Broken` 변형과 시험(`fill_taken_back.rs`). 보유를 기다리는지는 시험만 |
| #95 주문 ack가 기준선에 올린 체결 | `Broken` 변형(`order-ack-absorbs-new-fill`)과 시험(`ack_keeps_change.rs`). 이 변형은 `BaselineIsOneReconcile`만 깬다. 나머지 세 규칙은 정확한 상쇄와 앞선 체결을 세지 않는다(5절) |
| #104 기다리던 점검이 본 체결, 목록에서 빠진 주문의 체결 | `Broken` 변형 둘(`waiting-check-forgets-fill`, `unlisted-fill-not-compared`)과 시험(`unlisted_fill.rs`). 기다리는 동안의 조회 창과 기다림의 시작 시각은 시험만(`unlisted_fill.rs`, `slow_check.rs`) |
| F3 #76, F8 #90, F10 #92 보유를 기다리지 않는 체결 | 시험만(`late_fill.rs`, `fill_ahead.rs`). 모델은 이 기다림을 보지 않는다(5절) |
| #121 재시작 뒤 늦게 나온 주문을 지금의 체결로 비교한 것 | 시험만(`late_order_restart.rs`). 모델은 장부가 남기는 첫 체결(`firstFill`)로 맞췄지만, 옛 동작을 변형으로 돌려도 규칙이 깨지지 않는다. 보유가 따라오지 않은 늘어난 체결은 보유 변화가 아니어서 5절의 범위 밖이다 |
| #123 처음 체결을 장부가 모르는 늦은 주문(기록 실패, 꺼져 있던 게이트웨이)의 지금 체결을 기준선의 것으로 본 것 | 시험만(`late_order_missed.rs`, `judgment.rs`의 `r5_a_late_fill_is_in_the_baseline_only_when_the_broker_dates_it_before`). 모델에는 시각이 없어 처음 볼 때 기준선의 몫이 0인 것과 처음 체결인 것을 둘 다 허용한다. 옛 동작은 그 안에 들어 있고, 앞선 목록은 5절의 범위 밖이라 규칙이 깨지지 않는다 |
| #94 첫 대사가 본 체결, 앞의 체결이 기다리는 동안 나온 새 체결 | 시험만(`first_fill.rs`). 모델은 첫 대사 뒤에서 시작하고 이 기다림을 보지 않는다(5절) |
| F5 #86 체결이 기준선에 없는 주문의 조회 창 | 시험만(`query_window.rs`의 재시작 시험과 `judgment.rs`의 `r4_…`). 창이 그 주문을 놓쳐도 #104 뒤로는 R5가 마지막 목록 값으로 비교하므로 규칙이 깨지지 않는다. 변형 `window-forgets-waiting-fill`은 그래서 뺐다(2026-12-18) |
| F6 #88 주문 ack의 조회 창 | 시험만(`ack_window.rs`). ack가 주문을 놓쳐도 #89 뒤로는 세 규칙이 깨지지 않는다. `ABSENT`라는 기록이 틀릴 뿐이다 |
| F9 #91 연속 변화의 대기 시각, F11 #93 묶인 주문의 주문일 | 시험만(`second_change.rs`, `matched_window.rs`). 둘 다 거짓 양성이고 모델에는 시각과 날짜가 없다 |

**고치지 않고 열어 둘 때:** 이슈를 만들고, 지금 코드를 말하는 설정을 `check.mjs`의 `runs`에 깨지는 규칙(`breaks`)과 함께 더하고, 이 절에 순서를 적는다. 규칙을 적은 재현 시험은 고칠 때까지 실패하므로 `crates/`에 커밋하지 않고 이슈에 붙인다.
**고치면:** 모델을 2절대로 새 코드에 맞추고 옛 동작을 `Broken`으로 옮긴다. 그 설정과 이 절의 문단을 지우고, 재현 시험은 회귀 시험으로 남긴다.

## 4. 덮는 코드와 sync 커밋

`sync`는 모델이 코드를 맞게 말한다고 마지막으로 확인한 커밋이다. `check.mjs`가 이 블록을 읽어 그 커밋과 지금 작업 트리를 파일마다 비교한다(시험 모듈, 한 줄을 다 쓰는 주석, 줄바꿈은 무시). 콜론 뒤는 모델이 말하는 함수다.

```coverage
sync d717ff86d91af2dcdee73d5009ebac6e7721f9e7
crates/pbl-gateway/src/ops.rs: ack_position ack_order resume commit_action
crates/pbl-gateway/src/engine.rs: run_check_inner process reconcile_phase record_plan finish_check commit_judged commit_list
crates/pbl-gateway/src/core.rs: open commit_all all_halt_codes flush_system_halts drop_halts_in_force
crates/pbl-gateway/src/judgment.rs: order_window ack_window judge_observation judge_reconcile judge_plan defer_unexplained track_late_orders track_fill_waits LastShown unlisted_orders note_listed_fill note_first_fills fill_waits_at_start taken_back came_back wait_for_fill
crates/pbl-gateway/src/view.rs: apply apply_reconcile make_baseline snapshot_by_hash baseline position_unexplained reconcile_mark ledger_orders listed_fill_qty unlisted_unbaselined_orders order_kst_day oldest_live_order_day oldest_unbaselined_order_kst_day
crates/pbl-gateway/src/broker.rs: observe orders holding_quantities
crates/pbl-account/src/reconcile.rs: check_ledger_orders fill_of fill_deltas missed_orders unrecorded_fills explain_positions closed_query_from reconcile
crates/pbl-account/src/event.rs: ReconcileEvent PositionAck OrderAck
crates/pbl-account/src/halt.rs: apply is_halted codes pending_acks ack_targets mismatch_halt resume_check
crates/pbl-account/src/order.rs: observed_state apply_observation rebase is_terminal
crates/pbl-account/src/plan.rs: gate make_plan
```

이 파일들 밖의 변경은 잡지 못한다. 다른 파일이 `LedgerView`의 `baseline`·`last_snapshot`·`last_reconcile`·`order_fills`, `HaltState`의 `position_unexplained`, `Gateway`의 `unexplained_waits`·`late_orders`·`fill_waits`를 쓰거나 읽기 시작하면 2절을 직접 시작하고 그 파일을 이 블록에 더한다.

## 5. 범위

**검사하는 것:** 두 종목(QQQ, SPY), 종목마다 주문 없는 변화 한 번(장애 없이는 두 번), SPY 수동 매수 하나(한 주. 두 주짜리는 주문 없는 변화 없이 보고, `--deep`은 함께 본다), 목록이 체결을 되돌리거나 주문을 잃거나 닫힌 주문을 바꾸는 일 한 번. 보유는 되돌린 체결을 바로, 나중에, 또는 끝내 따라가지 않을 수 있다. 주문의 체결은 목록에 늦게 나오거나 끝내 나오지 않을 수 있다. OPEN과 CLOSED는 따로 읽히고, 그 사이에 주문이 닫힐 수 있다. 닫힌 주문은 목록이 마지막으로 보여 준 체결이 기준선에 들어간 뒤에 조회 창(R4) 밖으로 나가 목록에서 빠졌다가 다시 나올 수 있다(몇 번이든). 닫힌 주문은 언제든 목록에서 아주 빠질 수도 있다(R3, #104). 주문 ack는 아주 빠지지 않은 닫힌 주문을 늘 찾는다. 재시작과 쓰기 실패(기록 안 됨, 앵커만 실패)는 몇 번이든 일어난다. 점검, ack, 재개 횟수에 제한이 없다.

**목록의 마지막 값(R5):** 모델은 점검이나 주문 ack가 목록에서 본 값을, 그 이벤트가 장부에 들어갔으면 목록이 마지막으로 보여 준 값으로 본다. 기다리기만 한 점검도 같다(#104). 쓰기에 실패한 점검이 본 값은 세지 않는다.

**가정:**
- 첫 대사(L8)는 이미 OK로 끝났다. 그래서 첫 대사가 기록하지 않은 주문의 체결을 `RECONCILE`에 적는 부분과 첫 대사가 본 체결의 기다림(#94, 재시작 포함)은 보지 않는다(`tests/judgment.rs`의 `l8_…`와 `tests/first_fill.rs`가 본다).
- 분할·이체와 체결이 같은 종목에서 정확히 상쇄되지 않는다. R5는 합만 비교하므로 상쇄는 원래 보지 못한다. ack가 상쇄를 만들지 않는지는 `BaselineIsOneReconcile`이 본다.
- CLOSED 목록의 여러 페이지는 한 번에 읽힌다. 페이지 사이에 겹친 주문은 `tests/order_lists.rs`가 본다.
- 메모리 정지는 재시작 뒤에 파일(#116)에서 돌아오거나 사라진다. 모델은 둘 다 허용하므로 파일이 정지를 잃지 않는지는 보지 않는다(`tests/held_halts.rs`가 본다).
- 쓰기에 실패하면 메모리 정지가 선다. 같은 정지가 장부에서 이미 유효하면 서지 않을 수 있다(앵커만 실패한 쓰기, 장부에 남기지 못해 다시 하는 점검 #232). 그 밖의 예외는 둘이고 둘 다 장부에 아무것도 쓰지 않는다. 이벤트를 인코딩하지 못한 실패(`CommitError::Rejected(Rejection::Encode)`)는 실제로 일어나는 입력을 찾지 못해 뺐다. 풀려는 정지를 파일에 적지 못해 거부된 재개(`CommitError::Rejected(Rejection::HaltsNotKept)`, #118)는 정지를 풀지 않으므로 모델에서는 아무 일도 없는 것과 같다.
- R7의 대기는 어느 점검에서든 끝날 수 있다. 재개(H4)는 주문 ack만 조건으로 두고, 대사의 신선도는 늘 충족으로 본다. 셋 다 코드보다 넓게 허용한다.

**기준선의 짝(R5, #95):** `BaselineIsOneReconcile`은 기준선의 체결이 그 보유를 읽은 `RECONCILE`까지 목록이 마지막으로 보여 준 값인지 본다. ack가 기준선의 체결만 옮기면 깨진다. 상쇄나 따라오지 않는 보유가 실제로 보고되는지는 모델이 보지 않고 `tests/ack_keeps_change.rs`가 본다. 이 규칙은 다른 변형의 원래 깨짐을 가리지 않도록 그 변형들에서는 빼고 돌린다.

**검사하지 않는 것:** 목록이 보유보다 앞선 체결을 기다리는지(R7. 모델은 이 기다림이 다른 규칙을 깨지 않는지만 보고, 기다림을 빼도 실패하지 않는다. `tests/late_fill.rs`, `tests/late_order_missed.rs`, `tests/fill_ahead.rs`, `tests/fill_taken_back.rs`, `tests/first_fill.rs`, `tests/unlisted_fill.rs`, `tests/query_window.rs`, `tests/judgment.rs`의 `r7_…`·`r5_…`가 본다), 조회 창의 날짜 계산(모델에는 날짜가 없다. `tests/query_window.rs`, `tests/ack_window.rs`, `tests/matched_window.rs`와 `tests/judgment.rs`의 `r4_…`가 본다), 보고가 제때 나오는지(대기가 끝나지 않는 버그는 계획도 막으므로 이 규칙을 깨지 않는다. `tests/recheck.rs`와 `tests/second_change.rs`가 본다), 체결이 기다리는 주문을 조회 창에 두는 것(모델은 코드보다 넓게, 창 밖에 있을 수 있다고 본다), 이미 나온 계획을 그 뒤의 변화가 무효로 하는지, 계획의 수량 계산, 수동 주문 묶기(P13), H4의 재개 조건, 장부 파일의 내구성, 거짓 양성. 소유자가 무엇을 보고 ack했는지도 보지 않는다. `AckPosition` 요청에 무엇을 받아들이는지가 없어서, 소유자가 확인한 뒤 ack하기 전에 새 보고가 나오면 그것도 함께 받아들여진다.

이 검사의 통과는 이 모델의 통과이지 게이트웨이 전체의 통과가 아니다. `npm run check`를 대신하지 않고 그 안에서 돌지도 않는다.
