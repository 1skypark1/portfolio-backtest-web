//! The order lists of one check (section 8.9 R4, R5). OPEN and the pages of CLOSED are separate reads, so an order that moves
//! between them is read more than once (issue #75).

mod common;

use common::*;
use pbl_account::code::Code;
use pbl_account::event::Event;
use pbl_account::money::Decimal;
use pbl_account::order::ListKind;
use pbl_gateway::broker::OrderLists;
use pbl_gateway::schedule::CheckKind;
use pbl_toss_fake::{OrderSpec, Scenario};

/// The unexplained changes that some RECONCILE reported, per symbol.
fn reported(h: &Harness, symbol: &str) -> bool {
    h.events().iter().any(|(_, _, e)| match e {
        Event::Reconcile(r) => r
            .positions
            .iter()
            .any(|p| p.symbol == symbol && p.delta_qty != p.explained_qty),
        _ => false,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_read_on_both_lists_does_not_explain_a_change_twice() {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.gw.propose_target(target_3()).unwrap();
    h.past_first_reconcile_grace();
    h.check(CheckKind::Probe).await;
    h.advance(1_000);
    let id = h.ctl.inject_manual_order("SPY", "BUY", 2, "500.00");
    h.advance(60_000);
    assert_eq!(h.check(CheckKind::Probe).await.reconcile_ok, Some(true));

    // one share of the order fills, and one more share arrives with no order
    h.ctl.fill_order(&id, 1, "500.00");
    h.ctl.transfer_in("SPY", 1, "500.00");
    // the third order-list read of a check is the OPEN list of `Broker::orders`; the order closes before CLOSED is read
    h.ctl.reset_counts();
    h.ctl.add_hook("/api/v1/orders", 3, false, move |c| {
        c.close_order(&id);
    });
    h.advance(60_000);
    h.check(CheckKind::Probe).await;

    h.advance(30 * 60_000);
    let r = h.check(CheckKind::Regular).await;
    assert!(
        r.proposed.is_empty() || reported(&h, "SPY"),
        "a plan was proposed from a SPY transfer that the doubled fill explained away: {:?}",
        r.proposed
    );
}

/// A gateway whose first check got the token, with no order-list read counted yet.
async fn connected() -> Harness {
    let h = start(Scenario::baseline_fixed(T0)).await;
    h.check(CheckKind::Probe).await;
    h.ctl.reset_counts();
    h
}

/// `Broker::orders` over the days around `T0`.
async fn read_lists(h: &Harness) -> OrderLists {
    let broker = h.gw.broker.read().unwrap().clone().unwrap();
    let clock = h.clock.clone();
    tokio::task::spawn_blocking(move || broker.orders("2026-11-01", "2026-11-06", &*clock))
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_that_fills_and_closes_between_the_lists_is_kept_as_closed_shows_it() {
    let h = connected().await;
    let id = h.ctl.inject_manual_order("SPY", "BUY", 3, "520.00");
    h.ctl.fill_order(&id, 1, "500.00");
    let closing = id.clone();
    h.ctl.add_hook("/api/v1/orders", 1, false, move |c| {
        c.fill_order(&closing, 2, "510.00");
        c.close_order(&closing);
    });

    let lists = read_lists(&h).await;
    assert_eq!(lists.orders.len(), 1, "{:?}", lists.orders);
    let row = &lists.orders[0];
    assert_eq!((row.list, row.filled_qty), (ListKind::Closed, 2));
    // the fill details are of the same reading as the row
    assert_eq!(
        lists.fills[&id].avg_price,
        Some(Decimal::parse("510.00").unwrap())
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_on_two_pages_of_closed_is_kept_once_as_the_later_page_shows_it() {
    let h = connected().await;
    // 101 closed orders, newest first: the newest is on the first page of 100
    let ids: Vec<String> = (0..101)
        .map(|i| {
            let mut o = OrderSpec::pending("SPY", "BUY", 2, "500.00", T0 - i * 1_000);
            o.status = "CANCELED".into();
            h.ctl.inject_order(o)
        })
        .collect();
    // after the first page the broker moves that order to the end of the list and shows a fill of it (request 1 is OPEN)
    let moved = ids[0].clone();
    h.ctl.add_hook("/api/v1/orders", 2, false, move |c| {
        c.edit_order(&moved, |o| o.ordered_at_ms = T0 - 200_000);
        c.fill_order(&moved, 1, "500.00");
    });

    let lists = read_lists(&h).await;
    assert_eq!(h.ctl.requests_to("/api/v1/orders").len(), 3);
    assert_eq!(lists.orders.len(), ids.len());
    let row = lists.orders.iter().find(|b| b.order_id == ids[0]).unwrap();
    assert_eq!(row.filled_qty, 1);
    assert_eq!(
        lists.fills[&ids[0]].avg_price,
        Some(Decimal::parse("500.00").unwrap())
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_order_seen_open_by_the_first_reconcile_halts_it_even_when_closed_shows_it_next() {
    // placed on the trading day before the ledger was created: only being open makes it a target (L8)
    let h = start(Scenario::baseline_fixed(T0)).await;
    let day_before = T0 - 20 * 3_600_000;
    let id = h
        .ctl
        .inject_order(OrderSpec::pending("SPY", "BUY", 1, "500.00", day_before));
    h.past_first_reconcile_grace();
    // the third order-list read of a check is the OPEN list of `Broker::orders`; the order closes before CLOSED is read
    let closing = id.clone();
    h.ctl.add_hook("/api/v1/orders", 3, false, move |c| {
        c.close_order(&closing);
    });
    let r = h.check(CheckKind::Probe).await;
    assert_eq!(r.reconcile_ok, Some(false));
    assert!(h.halt_codes().contains(&Code::UnknownOrder));
    let pending: Vec<String> = h.gw.ack_list().into_iter().map(|(id, _)| id).collect();
    assert_eq!(pending, vec![id]);
}
