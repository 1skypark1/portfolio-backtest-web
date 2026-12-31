---------------------------- MODULE PositionAck ----------------------------
(* Contract section 8.9 R5 and R7: a holding change that the order lists do not explain is reported to the owner as
   POSITION_UNEXPLAINED, and no plan is made from it until the owner accepts it with POSITION_ACK.

   The model is the order of steps in crates/pbl-gateway and crates/pbl-account: one check reading the broker while the owner,
   the broker and a crash act in between. Each action names the code it stands for. SKILL.md in the folder above lists the
   covered functions, the bounds and what is left out.

   The model starts on a ledger whose first RECONCILE (L8) was clean. *)
EXTENDS Integers, TLC

CONSTANTS
  Symbols,      \* symbols the account holds
  OrderSymbol,  \* the symbol of the one manual order
  MaxMoves,     \* changes without any order (split, transfer) per symbol
  OrderQty,     \* shares of the manual order
  Faults,       \* TRUE: the process can crash and a ledger write can fail at any point
  Variant       \* "code" is the code as it is; each broken variant leaves out one of its guards

Broken == {
  "ack-takes-last-snapshot",      \* Gateway::ack_position: the last SNAPSHOT becomes the baseline, reported or not (#74)
  "clean-reconcile-lifts-block",  \* HaltState::apply: a clean RECONCILE clears position_unexplained
  "mismatch-hides-position",      \* reconcile(): POSITION_UNEXPLAINED left out when RECONCILE_MISMATCH is there
  "wait-writes-reconcile",        \* judge_reconcile: the emptied RECONCILE is written during the R7 wait
  "plan-during-wait",             \* judge_plan: reconcile_deferred no longer removes the reconcile mark
  "order-ack-lifts-block",        \* HaltState::apply: an ORDER_ACK clears position_unexplained
  "gate-ignores-block",           \* plan::gate or LedgerState::position_unexplained: the block is not seen
  "baseline-not-read",            \* LedgerState::baseline answers None: every reconcile is a first one
  "failed-write-no-halt",         \* Core::commit_all: a failed write raises no memory halt
  "late-fill-loss-explains",      \* track_late_orders: a late fill that the lists take back explains a loss of the holdings
  "lists-not-merged",             \* Broker::orders: an order read on OPEN and then on CLOSED stays there twice
  "mismatch-keeps-ledger-fill",   \* apply_reconcile: after a mismatch the baseline has the fill of the order events (F4, #77)
  "listed-fill-not-in-ledger",    \* RECONCILE without unrecordedFills: the listed fill is in the view only and a restart loses it
  "unlisted-order-loses-fill",    \* apply_reconcile: an order that is off the lists goes back to the fill of the order events
  "order-ack-absorbs-take-back",  \* LedgerView::apply: the ack of an order takes a fill that the lists took back out of the baseline (#96)
  "order-ack-absorbs-new-fill",   \* LedgerView::apply: the ack of an order puts a fill that the lists show since into the baseline (#95)
  "absent-ack-empties-baseline",  \* LedgerView::apply: the ack of an order off the lists sets its baseline fill to zero (F7, #89)
  "waiting-check-forgets-fill",   \* check_ledger_orders: no order event when the lists are back at the ledger's own fill (#104)
  "unlisted-fill-not-compared"    \* judge_reconcile: unlisted_orders is empty, R5 leaves an order that is off the lists out (#104)
}
ASSUME Variant \in {"code"} \cup Broken
ASSUME OrderSymbol \in Symbols /\ Faults \in BOOLEAN

(* A change without an order is worth more shares than the order has, so the two never add up to nothing. R5 compares sums, and
   a change that fills of the same symbol cancel exactly is invisible to it by design. *)
MoveSize == 10 * (OrderQty + 1)

NotListed == -1
Fill == NotListed..OrderQty
Moves == [Symbols -> 0..MaxMoves]
Shares(fill) == IF fill = NotListed THEN 0 ELSE fill

VARIABLES
  (* the broker *)
  moved,       \* moved[s]: changes of s without an order so far
  placed,      \* the manual order exists
  holdFill,    \* its fills as the holdings show them
  listFill,    \* its fills as the order lists show them; NotListed when it is on neither list
  listClosed,  \* it is on the CLOSED list
  wentBack,    \* the lists contradicted themselves (once)
  gone,        \* the closed order dropped off the lists for good; listFill and listClosed stay as they last were
  (* the ledger: survives a crash *)
  orderFill,   \* OrderRec.tracked.filled_qty, what the order events say; NotListed when the ledger does not know the order
  listedFill,  \* LedgerView.order_fills, what the lists last showed: the order events but ABSENT, and RECONCILE.unrecordedFills
  orderState,  \* its OrderState: "none", "live" (ACCEPTED, PARTIAL), "filled", "closed" (CLOSED_*), "absent"
  firstFill,   \* OrderRec.first_shown_fill, the fill of the order event that first recorded the order
  base,        \* LedgerView.baseline
  lastSnap,    \* LedgerView.last_snapshot
  lastOk,      \* LedgerView.last_reconcile.ok
  blocked,     \* HaltState.position_unexplained
  halted,      \* HaltState.halts is not empty
  ackDue,      \* HaltState.pending_acks is not empty
  (* memory: lost in a crash *)
  memHalt,     \* Core.memory_halts is not empty
  pc,          \* where the holder of check_gate is; "idle" when the gate is free
  obs,         \* the observation of the running check
  seenFill, seenClosed,  \* the order's row of the lists that the running check or order ack read
  secondRowFill,   \* the fills of its second row; NotListed when there is none (always, except in "lists-not-merged")
  deferred,    \* CheckReport.reconcile_deferred
  firstSeen,   \* Gateway.late_orders: the fills of the order that count as the baseline's; NotListed unless the baseline missed it
  (* bookkeeping of the rules; not in the code *)
  unacked,     \* a RECONCILE with POSITION_UNEXPLAINED follows the last POSITION_ACK
  reported,    \* the holdings as the owner was last told of them, or as the lists explained them
  accepted,    \* the same, as of the owner's last ack
  lastShown,   \* the order's fills as the lists last showed them to a check or order ack whose events are in the ledger (R5), also
               \* to a check that only waited; 0 before that
  baseShown    \* lastShown as of the last RECONCILE, the one that the baseline's holdings are from

broker == <<moved, placed, holdFill, listFill, listClosed, wentBack, gone>>
order == <<orderFill, listedFill, orderState, firstFill>>
ledger == <<order, base, lastSnap, lastOk, blocked, halted, ackDue>>
check == <<pc, obs, seenFill, seenClosed, secondRowFill, deferred>>
ghosts == <<unacked, reported, accepted, lastShown, baseShown>>
vars == <<broker, ledger, memHalt, check, firstSeen, ghosts>>

None == [s \in Symbols |-> 0]
NoObs == [moved |-> None, fill |-> 0, placed |-> FALSE]
Observation == [moved |-> moved, fill |-> holdFill, placed |-> placed]
Holding(o, s) == MoveSize * o.moved[s] + (IF s = OrderSymbol THEN o.fill ELSE 0)
SameHoldings(a, b) == \A s \in Symbols : Holding(a, s) = Holding(b, s)
NoNews == [moved |-> None, fill |-> 0, listed |-> 0]

Init ==
  /\ moved = None /\ placed = FALSE /\ holdFill = 0 /\ listFill = NotListed /\ listClosed = FALSE /\ wentBack = FALSE /\ gone = FALSE
  /\ orderFill = NotListed /\ listedFill = NotListed /\ orderState = "none" /\ firstFill = NotListed
  /\ base = [snap |-> NoObs, orderFill |-> NotListed]
  /\ lastSnap = NoObs /\ lastOk = TRUE
  /\ blocked = FALSE /\ halted = FALSE /\ ackDue = FALSE /\ memHalt = FALSE
  /\ pc = "idle" /\ obs = NoObs /\ seenFill = NotListed /\ seenClosed = FALSE /\ secondRowFill = NotListed /\ deferred = FALSE
  /\ firstSeen = NotListed
  /\ unacked = FALSE /\ reported = NoNews /\ accepted = NoNews /\ lastShown = 0 /\ baseShown = 0

-----------------------------------------------------------------------------
(* The broker. Holdings and order lists move independently (assumption A9), and a list may never catch up (A10). *)

BrokerMovesHolding(s) ==  \* a split or a transfer: no order
  /\ moved[s] < MaxMoves
  /\ moved' = [moved EXCEPT ![s] = @ + 1]
  /\ UNCHANGED <<firstSeen, gone, placed, holdFill, listFill, listClosed, wentBack, ledger, memHalt, check, ghosts>>

OwnerPlacesOrder ==
  /\ ~placed /\ placed' = TRUE
  /\ UNCHANGED <<firstSeen, gone, moved, holdFill, listFill, listClosed, wentBack, ledger, memHalt, check, ghosts>>

HoldingsShowFill ==
  /\ placed /\ holdFill < OrderQty /\ holdFill' = holdFill + 1
  /\ UNCHANGED <<firstSeen, gone, moved, placed, listFill, listClosed, wentBack, ledger, memHalt, check, ghosts>>

ListsShowOrder ==  \* the order appears on the OPEN list, or one more of its fills shows
  /\ placed /\ listFill < OrderQty /\ ~listClosed /\ listFill' = listFill + 1
  /\ UNCHANGED <<firstSeen, gone, moved, placed, holdFill, listClosed, wentBack, ledger, memHalt, check, ghosts>>

ListsCloseOrder ==
  /\ listFill # NotListed /\ ~listClosed /\ listClosed' = TRUE
  /\ UNCHANGED <<firstSeen, gone, moved, placed, holdFill, listFill, wentBack, ledger, memHalt, check, ghosts>>

ListsContradict ==  \* O9 broken: a fill is taken back, the order vanishes, or a closed order opens again or fills on
  /\ listFill # NotListed /\ ~gone /\ ~wentBack /\ wentBack' = TRUE
  /\ \/ listFill' \in NotListed..(listFill - 1) /\ listClosed' = (listClosed /\ listFill' # NotListed)
     \/ listClosed /\ listClosed' = FALSE /\ listFill' = listFill
     \/ listClosed /\ listFill < OrderQty /\ listFill' = listFill + 1 /\ listClosed' = TRUE
  /\ holdFill' \in {holdFill} \cup (IF holdFill > 0 THEN {holdFill - 1} ELSE {})
  /\ UNCHANGED <<firstSeen, moved, placed, gone, ledger, memHalt, check, ghosts>>

ListsDropOrder ==  \* a closed order leaves the lists, which R3 allows; what it filled stays as it was
  /\ listClosed /\ ~gone /\ gone' = TRUE
  /\ UNCHANGED <<firstSeen, moved, placed, holdFill, listFill, listClosed, wentBack, ledger, memHalt, check, ghosts>>

HoldingsFollowTakeBack ==  \* the share of a fill that the lists took back, or of an order that vanished, leaves the holdings later
  /\ wentBack /\ holdFill > Shares(listFill) /\ holdFill' = holdFill - 1
  /\ UNCHANGED <<firstSeen, gone, moved, placed, listFill, listClosed, wentBack, ledger, memHalt, check, ghosts>>

-----------------------------------------------------------------------------
(* Core::commit_all: "ok"; "lost" wrote nothing and raised a memory halt; "unanchored" is in the ledger and in the view, and
   raised a memory halt because the anchor write failed, unless the ledger has that halt in force already
   (raise_write_failure). Halts have no codes here, so with any halt in force both can happen. *)
Commits == IF Faults THEN {"ok", "lost", "unanchored"} ELSE {"ok"}
InForce(c) == c # "lost"
MemHaltAfter(c) ==
  IF memHalt \/ (c = "lost" /\ Variant # "failed-write-no-halt") THEN {TRUE}
  ELSE IF c = "unanchored" THEN {TRUE} \cup (IF halted THEN {FALSE} ELSE {})
  ELSE {FALSE}
(* A check that the ledger did not take is tried again, and at its end it drops the memory halts that the ledger has in force already
   (Core::drop_halts_in_force, #232), also one that another write raised meanwhile. *)
MemHaltAfterCheck(c) == MemHaltAfter(c) \cup (IF c # "ok" /\ halted THEN {FALSE} ELSE {})

AnotherWriteFails ==  \* any other commit that fails: CHECK, plan events, the owner's other actions
  /\ Faults /\ ~memHalt /\ memHalt' = TRUE
  /\ UNCHANGED <<firstSeen, broker, ledger, check, ghosts>>

(* Gateway::process holds the core lock from the SNAPSHOT commit to the end of the plan phase; nothing but a crash and the
   broker can happen there. *)
CoreFree == pc \notin {"reconcile", "plan"}

(* Gateway::run_check_inner *)
CheckReadsHoldings ==  \* broker.observe
  /\ pc = "idle" /\ pc' = "holdings-read" /\ obs' = Observation
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, seenFill, seenClosed, secondRowFill, deferred, ghosts>>

(* Broker::orders: OPEN and CLOSED are two reads, and the broker can move the order between them. The later row replaces the
   earlier one. The CLOSED list is read from a day on (order_window, R4): early enough for every order placed after the last
   reconcile, for every order that is live in the ledger and for every order whose last listed fill is not the baseline's
   (oldest_unbaselined_order_kst_day). Any other closed order can be too old for one read and back on a later one, when the window gets
   wider again. The code also reads back to an order whose fill waits (fill_waits, #104). The model has no such wait to look at and
   lets the order be too old then, which allows more than the code does. An order ack reads back to the day of its order as well
   (ack_window, O10), so it finds every closed order. *)
TooOldForCheck ==
  /\ base.snap.placed /\ orderState # "live"
  /\ listedFill = base.orderFill

ReadsOpen ==
  /\ seenFill' = IF listClosed THEN NotListed ELSE listFill
  /\ seenClosed' = FALSE /\ secondRowFill' = NotListed
ReadsClosed(tooOld) ==
  \/ /\ listClosed /\ ~gone
     /\ seenFill' = listFill /\ seenClosed' = TRUE
     /\ secondRowFill' = IF Variant = "lists-not-merged" THEN seenFill ELSE NotListed
  \/ /\ ~listClosed \/ gone \/ tooOld
     /\ UNCHANGED <<seenFill, seenClosed, secondRowFill>>

CheckReadsOpen ==  \* broker.orders, the OPEN list
  /\ pc = "holdings-read" /\ pc' = "open-read" /\ ReadsOpen
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, obs, deferred, ghosts>>

CheckReadsClosed ==  \* broker.orders, the CLOSED list to its end
  /\ pc = "open-read" /\ pc' = "lists-read" /\ ReadsClosed(TooOldForCheck)
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, obs, deferred, ghosts>>

EndCheck ==
  /\ pc' = "idle" /\ obs' = NoObs /\ seenFill' = NotListed /\ seenClosed' = FALSE /\ secondRowFill' = NotListed
  /\ deferred' = FALSE

CheckReadsHoldingsAgain ==  \* broker.holding_quantities and the comparison of judge_observation
  /\ pc = "lists-read"
  /\ IF SameHoldings(Observation, obs)
     THEN pc' = "observed" /\ UNCHANGED <<obs, seenFill, seenClosed, secondRowFill, deferred>>  \* broker.closes is read here, unlocked
     ELSE EndCheck                                                               \* SNAPSHOT_INCONSISTENT
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, ghosts>>

CheckWritesSnapshot ==  \* process takes the core lock and commits SNAPSHOT. "unanchored" is two answers here: with only the anchor
                        \* missing the check goes on (#232), and with a commit that answered with an error it ends
  /\ pc = "observed"
  /\ \E c \in Commits :
       /\ lastSnap' = IF InForce(c) THEN obs ELSE lastSnap
       /\ memHalt' \in MemHaltAfterCheck(c)
       /\ \/ InForce(c) /\ pc' = "reconcile" /\ UNCHANGED <<obs, seenFill, seenClosed, secondRowFill, deferred>>
          \/ c # "ok" /\ EndCheck
  /\ UNCHANGED <<firstSeen, broker, order, base, lastOk, blocked, halted, ackDue, ghosts>>

(* order::observed_state *)
StateOf(fill, closed) == IF fill = OrderQty THEN "filled" ELSE IF closed THEN "closed" ELSE "live"

(* reconcile::check_ledger_orders with order::apply_observation. A missing order inside listGraceSec is no finding, so a missing
   live order may go either way. *)
FindingChoices ==
  CASE orderState = "none" -> {FALSE}
    [] orderState # "none" /\ seenFill = NotListed -> IF orderState = "live" THEN {TRUE, FALSE} ELSE {FALSE}
    [] orderState = "live" /\ seenFill # NotListed -> {seenFill < orderFill}
    [] orderState \in {"filled", "closed"} /\ seenFill # NotListed ->
         {seenFill # orderFill \/ StateOf(seenFill, seenClosed) # orderState}
    [] orderState = "absent" /\ seenFill # NotListed -> {TRUE}

(* judgment::LastShown: the order's row of the lists or, when it is off them, the fills that they last showed (unlisted_orders). The
   code leaves an unlisted order out whose last listed fill is the baseline's: its delta is nothing. *)
LastRow == IF seenFill = NotListed /\ Variant # "unlisted-fill-not-compared" THEN listedFill ELSE seenFill

(* judgment::track_late_orders: an order that was placed before the baseline and that the baseline did not see counts in it with the
   fills that it first showed. After a restart the ledger still has them: the fill of the order event that first recorded the order,
   and not the fill that the order events recorded last (#121). When the broker does not date the order's last fill before the baseline,
   none of it counts there (#123). The model has no times, so either may happen at the first sight, which allows more than the code. *)
Missed == base.orderFill = NotListed /\ base.snap.placed /\ LastRow # NotListed
FirstSeenChoices ==
  IF ~Missed THEN {NotListed}
  ELSE LET firsts == IF firstSeen # NotListed THEN {firstSeen}
                     ELSE {0, IF orderFill # NotListed THEN firstFill ELSE LastRow}
       IN {IF LastRow < first /\ Variant # "late-fill-loss-explains" THEN LastRow ELSE first : first \in firsts}  \* a fill that the lists take back explains nothing

(* LedgerView::apply: the first order event of the order sets its first fill, and later ones keep it *)
FirstFillAfter(fill) == IF firstFill = NotListed THEN Shares(fill) ELSE firstFill

(* reconcile::fill_deltas against the baseline with the late orders: the sum over the rows *)
RowDelta(fill, first) ==
  IF fill = NotListed THEN 0
  ELSE fill - (IF base.orderFill # NotListed THEN base.orderFill
               ELSE IF ~base.snap.placed THEN 0
               ELSE first)
Explained(s, first) == IF s = OrderSymbol THEN RowDelta(LastRow, first) + RowDelta(secondRowFill, first) ELSE 0

(* reconcile::explain_positions: the symbols whose change the fills do not explain *)
UnexplainedWith(first) ==
  IF Variant = "baseline-not-read" THEN {}
  ELSE {s \in Symbols : Holding(obs, s) - Holding(base.snap, s) # Explained(s, first)}

(* The wait for a listed fill that the holdings may lack (Gateway.fill_waits: track_late_orders, track_fill_waits, ack_order). Wider
   than the code, which waits only for a fill that a missed order first showed, that runs ahead of the holdings, that the lists took
   back or that an order ack saw first. It goes on when the order drops off the lists or its fill gets into the baseline meanwhile. *)
FillMayLead == placed
(* Off the lists and not in the ledger (its event was not written), the entry stays while its wait runs and is dropped after it. *)
NextFirstSeen(first) ==
  IF LastRow = NotListed /\ base.orderFill = NotListed THEN {firstSeen, NotListed} ELSE {first}

(* The order's fills as the lists show them. An order that is off the lists keeps the fills that they last showed (R5). *)
Listed(fill) == IF fill = NotListed THEN lastShown ELSE fill

(* Holdings with `held` fills, read with the lists showing `listed`, hold no change of the order's shares that the lists leave
   unexplained: nothing changed and the lists took nothing back, or the holdings moved by the same shares as the lists, or every
   share that came in has its fill on the lists. Lists that run ahead of the holdings are no holding change; they are outside the
   rules (SKILL.md, section 5). *)
NoNewFill(held, listed, known) ==
  \/ held = known.fill /\ listed >= known.listed
  \/ held - known.fill = listed - known.listed
  \/ known.fill < held /\ held <= listed

(* The picture `known` after a RECONCILE that named the symbols in `verdict`. Fills that need no verdict join it without one. This
   looks at the broker's truth and not at what the code judged, so a change that the code misses stays out of it. *)
Update(known, verdict) ==
  LET listed == Listed(seenFill)
      fills == OrderSymbol \in verdict \/ NoNewFill(obs.fill, listed, known)
  IN [moved |-> [s \in Symbols |-> IF s \in verdict THEN obs.moved[s] ELSE known.moved[s]],
      fill |-> IF fills THEN obs.fill ELSE known.fill,
      listed |-> IF fills THEN listed ELSE known.listed]

CheckReconciles ==  \* judge_reconcile with defer_unexplained, committed as one list in reconcile_phase
  /\ pc = "reconcile"
  /\ \E finding \in FindingChoices, c \in Commits, first \in FirstSeenChoices :
     LET Unexplained == UnexplainedWith(first) IN
     (* R7: the wait of each symbol can end at any check, because listGraceSec and the time between checks are left open *)
     \E waiting \in IF (Unexplained # {} \/ FillMayLead) /\ ~finding THEN BOOLEAN ELSE {FALSE} :
       LET written == ~waiting \/ Variant = "wait-writes-reconcile"
           verdict == IF waiting \/ (Variant = "mismatch-hides-position" /\ finding) THEN {} ELSE Unexplained
           ok == verdict = {} /\ ~finding
           (* ORDER_OBSERVED or EXTERNAL_ORDER is written: the order is new to the ledger, moved legally, or is back at the ledger's own
              fill after the lists showed another one *)
           recorded == ~finding /\ seenFill # NotListed
                       /\ \/ seenFill # orderFill \/ StateOf(seenFill, seenClosed) # orderState
                          \/ seenFill # listedFill /\ Variant # "waiting-check-forgets-fill"
           newFill == IF recorded THEN seenFill ELSE orderFill
           (* a RECONCILE names the listed fill when no order event says it (unrecorded_fills) *)
           newListed == IF recorded \/ (written /\ seenFill # NotListed) THEN seenFill
                        ELSE IF written /\ Variant = "unlisted-order-loses-fill" THEN newFill
                        ELSE listedFill
       IN /\ deferred' = waiting
          /\ firstSeen' \in NextFirstSeen(first)
          /\ memHalt' \in MemHaltAfterCheck(c)
          /\ IF ~InForce(c)
             THEN UNCHANGED <<ledger, ghosts>>
             ELSE /\ orderFill' = newFill
                  /\ listedFill' = newListed
                  /\ orderState' = IF recorded THEN StateOf(seenFill, seenClosed) ELSE orderState
                  /\ firstFill' = IF recorded THEN FirstFillAfter(seenFill) ELSE firstFill
                  /\ halted' = (halted \/ finding)
                  /\ ackDue' = (ackDue \/ finding)
                  /\ lastShown' = Listed(seenFill)
                  /\ IF written
                     THEN /\ base' = [snap |-> obs,
                                      orderFill |-> IF Variant = "mismatch-keeps-ledger-fill" THEN newFill ELSE newListed]
                          /\ lastOk' = ok
                          /\ blocked' = IF verdict # {} THEN TRUE
                                        ELSE IF Variant = "clean-reconcile-lifts-block" /\ ok THEN FALSE
                                        ELSE blocked
                          /\ baseShown' = lastShown'
                          /\ unacked' = (unacked \/ verdict # {})
                          /\ reported' = Update(reported, verdict)
                          /\ accepted' = IF unacked' THEN accepted ELSE Update(accepted, {})
                     ELSE UNCHANGED <<base, lastOk, blocked, unacked, reported, accepted, baseShown>>
                  /\ UNCHANGED lastSnap
  /\ pc' = "plan"
  /\ UNCHANGED <<broker, obs, seenFill, seenClosed, secondRowFill>>

(* plan::gate with the context of judge_plan. The age of the reconcile mark is taken as fresh. *)
GateOpen ==
  /\ ~halted /\ ~memHalt
  /\ ~blocked \/ Variant = "gate-ignores-block"
  /\ lastOk
  /\ ~deferred \/ Variant = "plan-during-wait"

PlansNow == pc = "plan" /\ GateOpen  \* this check proposes a plan from obs

CheckEnds ==  \* judge_plan, record_plan, finish_check
  /\ pc = "plan" /\ EndCheck
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, ghosts>>

-----------------------------------------------------------------------------
(* The owner, at the Mac. *)

OwnerAcksPosition ==  \* Gateway::ack_position: takes the core lock but not check_gate; refused when no report is in force (#87)
  /\ CoreFree /\ blocked
  /\ \E c \in Commits :
       /\ memHalt' \in MemHaltAfter(c)
       /\ IF InForce(c)
          THEN /\ base' = IF Variant = "ack-takes-last-snapshot" THEN [snap |-> lastSnap, orderFill |-> listedFill] ELSE base
               /\ blocked' = FALSE
               /\ unacked' = FALSE
               /\ accepted' = reported
          ELSE UNCHANGED <<base, blocked, unacked, accepted>>
  /\ UNCHANGED <<firstSeen, broker, order, lastSnap, lastOk, halted, ackDue, check, reported, lastShown, baseShown>>

OwnerAckOrderReadsOpen ==  \* Gateway::ack_order up to the OPEN list of broker.orders; holds check_gate
  /\ pc = "idle" /\ ackDue
  /\ pc' = "ack-open" /\ ReadsOpen
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, obs, deferred, ghosts>>

OwnerAckOrderReadsClosed ==
  /\ pc = "ack-open" /\ pc' = "ack-order" /\ ReadsClosed(FALSE)
  /\ UNCHANGED <<firstSeen, broker, ledger, memHalt, obs, deferred, ghosts>>

OwnerAckOrderCommits ==  \* the O10 rebase and the ORDER_ACKs, one transaction
  /\ pc = "ack-order"
  /\ \E c \in Commits :
       /\ memHalt' \in MemHaltAfter(c)
       /\ IF InForce(c)
          THEN /\ orderFill' = Shares(seenFill)
               /\ orderState' = IF seenFill = NotListed THEN "absent" ELSE StateOf(seenFill, seenClosed)
               /\ firstFill' = FirstFillAfter(seenFill)
               (* An order off the lists keeps the fill that they last showed. *)
               /\ listedFill' = IF seenFill = NotListed /\ Variant # "absent-ack-empties-baseline" THEN listedFill ELSE Shares(seenFill)
               (* The baseline stays with the last RECONCILE, whether the lists showed more since (#95) or less (#96), or the order is off
                  them (#89): the next check compares the fills with the holdings. *)
               /\ base' = [base EXCEPT !.orderFill =
                            IF \/ Variant = "absent-ack-empties-baseline" /\ seenFill = NotListed
                               \/ Variant = "order-ack-absorbs-take-back" /\ seenFill # NotListed /\ seenFill < @
                               \/ Variant = "order-ack-absorbs-new-fill" /\ seenFill > @
                            THEN Shares(seenFill) ELSE @]
               /\ ackDue' = FALSE
               /\ blocked' = (blocked /\ Variant # "order-ack-lifts-block")
               (* The owner accepts the order as the lists show it. What its fills did to the holdings nobody has looked at yet, so
                  what the owner was told of them, and accepted, stays as it was. *)
               /\ lastShown' = Listed(seenFill)
          ELSE UNCHANGED <<order, base, ackDue, blocked, lastShown>>
  /\ EndCheck
  /\ UNCHANGED <<firstSeen, broker, lastSnap, lastOk, halted, unacked, reported, accepted, baseShown>>

OwnerResumes ==  \* Gateway::resume. Allowed more often than the code allows it: only the per-order acks are asked for here.
                 \* A RESUME whose write fails (#118) is AnotherWriteFails, after this step when it is in the ledger all the same.
                 \* So is a halt that a start takes from the file although its RESUME was written.
  /\ CoreFree /\ halted /\ ~ackDue
  /\ halted' = FALSE
  /\ UNCHANGED <<firstSeen, broker, order, base, lastSnap, lastOk, blocked, ackDue, memHalt, check, ghosts>>

-----------------------------------------------------------------------------
(* The process. *)

HaltIsFlushed ==  \* Core::flush_system_halts
  /\ CoreFree /\ memHalt /\ memHalt' = FALSE /\ halted' = TRUE
  /\ UNCHANGED <<firstSeen, broker, order, base, lastSnap, lastOk, blocked, ackDue, check, ghosts>>

Restart ==  \* a crash at any point, then Core::open: the ledger is folded again, the memory is gone. A memory halt comes back from
            \* its file (#116), unless the process died before the file was written
  /\ Faults /\ memHalt' \in {FALSE, memHalt} /\ EndCheck /\ firstSeen' = NotListed
  /\ IF Variant = "listed-fill-not-in-ledger"
     THEN base' = [base EXCEPT !.orderFill = IF @ = NotListed THEN @ ELSE orderFill] /\ listedFill' = orderFill
     ELSE UNCHANGED <<base, listedFill>>
  /\ UNCHANGED <<broker, orderFill, orderState, firstFill, lastSnap, lastOk, blocked, halted, ackDue, ghosts>>

Next ==
  \/ \E s \in Symbols : BrokerMovesHolding(s)
  \/ OwnerPlacesOrder \/ HoldingsShowFill \/ ListsShowOrder \/ ListsCloseOrder \/ ListsContradict \/ ListsDropOrder \/ HoldingsFollowTakeBack
  \/ CheckReadsHoldings \/ CheckReadsOpen \/ CheckReadsClosed \/ CheckReadsHoldingsAgain \/ CheckWritesSnapshot \/ CheckReconciles \/ CheckEnds
  \/ OwnerAcksPosition \/ OwnerAckOrderReadsOpen \/ OwnerAckOrderReadsClosed \/ OwnerAckOrderCommits \/ OwnerResumes
  \/ AnotherWriteFails \/ HaltIsFlushed \/ Restart

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
TypeOK ==
  /\ moved \in Moves /\ {holdFill, lastShown, baseShown} \subseteq 0..OrderQty /\ {listFill, orderFill, listedFill, seenFill, secondRowFill, firstSeen, firstFill, base.orderFill} \subseteq Fill
  /\ orderState \in {"none", "live", "filled", "closed", "absent"}
  /\ {placed, listClosed, wentBack, gone, lastOk, blocked, halted, ackDue, memHalt, seenClosed, deferred, unacked} \subseteq BOOLEAN
  /\ pc \in {"idle", "holdings-read", "open-read", "lists-read", "observed", "reconcile", "plan", "ack-open", "ack-order"}
  /\ {base.snap.moved, lastSnap.moved, obs.moved, reported.moved, accepted.moved} \subseteq Moves

NothingNew(o, listed, known) == o.moved = known.moved /\ NoNewFill(o.fill, listed, known)

(* A change that no RECONCILE has reported never becomes part of the baseline: from then on no check could see it. *)
NoChangeAbsorbedUnreported == NothingNew(base.snap, IF base.orderFill = NotListed THEN reported.listed ELSE base.orderFill, reported)

(* The baseline has the holdings and the fills of one RECONCILE: the order's fill in it is what the lists had last shown by then. With
   a later fill beside the older holdings, holdings that do not follow that fill, or a change that it cancels, are lost. The other
   rules cannot see that: they leave lists that run ahead, and changes that cancel a fill exactly, out (SKILL.md, section 5). *)
BaselineIsOneReconcile == Shares(base.orderFill) = baseShown

(* A plan is made only from holdings whose every unexplained change was reported and then accepted by the owner. *)
NoPlanOnUnacceptedChange == PlansNow => NothingNew(obs, Listed(seenFill), accepted)

(* After a report no plan is made until the owner acks, even when the lists explain the change later. *)
NoPlanWhileReportUnacked == PlansNow => ~unacked

(* Not a rule: reachability. TLC must find this one false, or the rules above hold only because no plan is ever made. *)
NeverPlansAfterAck == ~(PlansNow /\ \E s \in Symbols : accepted.moved[s] > 0 /\ obs.moved[s] = accepted.moved[s])
=============================================================================
