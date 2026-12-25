//! Homes (CONTRACT 10.9, issue #135): every step pays for exactly one home. Every order of the kinds of home and every
//! moving step on short horizons is run through the engine and compared with a ledger that walks the months one by one.

use pbl_engine::{PreparedDataset, run_forecast};
use serde_json::{Value, json};

const INFLATION: f64 = 3.0;
const LIVING: f64 = 1_000_000.0;
const WAGE: f64 = 500_000.0;
/// Far more than any combination spends, so that no path fails.
const CASH: f64 = 100_000_000_000.0;

/// A market that never moves, from 2000-01 to 2003-12.
fn dataset() -> PreparedDataset {
    let dates: Vec<String> = (0..48)
        .map(|m| format!("{}-{:02}-28", 2000 + m / 12, m % 12 + 1))
        .collect();
    PreparedDataset::from_value(&json!({
        "schemaVersion": 1, "dates": dates, "assets": {},
        "riskFree": { "returns": vec![0.0; 48] }, "fx": { "usdkrw": vec![1000.0; 48] },
        "cpi": { "months": ["2000-01"], "values": [100] },
    }))
    .expect("synthetic dataset")
}

#[derive(Clone, Copy, Debug)]
enum Kind {
    Rent {
        deposit: f64,
        rent: f64,
        growth: Option<f64>,
    },
    Own {
        price: f64,
        growth: Option<f64>,
        acquisition: f64,
        upkeep: f64,
        loan: Option<(f64, f64, usize)>,
    },
}

fn kinds() -> [Kind; 6] {
    let own = |loan| Kind::Own {
        price: 400e6,
        growth: Some(4.0),
        acquisition: 2.0,
        upkeep: 0.6,
        loan,
    };
    [
        Kind::Rent {
            deposit: 300e6,
            rent: 0.0,
            growth: Some(5.0),
        },
        Kind::Rent {
            deposit: 20e6,
            rent: 900_000.0,
            growth: None,
        },
        own(None),
        // Ends before most horizons do, and before most moves.
        own(Some((200e6, 4.0, 5))),
        // Outlives every horizon.
        own(Some((200e6, 6.0, 120))),
        Kind::Own {
            price: 250e6,
            growth: None,
            acquisition: 1.0,
            upkeep: 0.2,
            loan: Some((100e6, 0.0, 13)),
        },
    ]
}

fn stay_json(kind: Kind, from: Option<i64>) -> Value {
    let mut out = match kind {
        Kind::Rent {
            deposit,
            rent,
            growth,
        } => {
            let name = if rent == 0.0 { "jeonse" } else { "monthlyRent" };
            let mut v = json!({ "kind": name, "depositKrw": deposit, "monthlyRentKrw": rent });
            if let Some(g) = growth {
                v["growthPct"] = json!(g);
            }
            v
        }
        Kind::Own {
            price,
            growth,
            acquisition,
            upkeep,
            loan,
        } => {
            // Nothing is paid to buy the home already lived in.
            let acquisition = if from.is_none() { 0.0 } else { acquisition };
            let mut v = json!({ "kind": "own", "priceKrw": price, "acquisitionCostPct": acquisition,
                "holdingCostPct": upkeep });
            if let Some(g) = growth {
                v["priceGrowthPct"] = json!(g);
            }
            if let Some((amount, rate, months)) = loan {
                v["loan"] = json!({ "amountKrw": amount, "annualRatePct": rate, "months": months });
            }
            v
        }
    };
    if let Some(age) = from {
        out["from"] = json!(age);
    }
    out
}

/// What one month takes and gives, and what is tied up in the home at its end.
#[derive(Clone, Copy, Default, Debug)]
struct Month {
    rent: f64,
    upkeep: f64,
    repayment: f64,
    deposit_paid: f64,
    deposit_returned: f64,
    bought: f64,
    sold: f64,
    equity: f64,
    loan_ends: bool,
}

struct Ledger {
    /// Index 0 is point 0.
    months: Vec<Month>,
}

/// The home lived in, as the ledger carries it from one month to the next.
enum Home {
    Rented {
        deposit: f64,
        rent: f64,
        since: usize,
        kind: Kind,
    },
    Owned {
        balance: f64,
        monthly: f64,
        rate: f64,
        left: usize,
        kind: Kind,
    },
}

fn grown(pct: Option<f64>, t: usize) -> f64 {
    (1.0 + pct.unwrap_or(INFLATION) / 100.0).powf(t as f64 / 12.0)
}

/// Moves in at point `t`, adding to `month` what that takes.
fn move_in(kind: Kind, t: usize, month: &mut Month) -> Home {
    match kind {
        Kind::Rent {
            deposit,
            rent,
            growth,
        } => {
            let deposit = deposit * grown(growth, t);
            if t > 0 {
                month.deposit_paid += deposit;
            }
            Home::Rented {
                deposit,
                rent: rent * grown(growth, t),
                since: t,
                kind,
            }
        }
        Kind::Own {
            price,
            growth,
            acquisition,
            loan,
            ..
        } => {
            let (amount, rate, left) = loan.map_or((0.0, 0.0, 0), |(a, r, n)| {
                (a * grown(growth, t), r / 1200.0, n)
            });
            let monthly = if left == 0 {
                0.0
            } else if rate == 0.0 {
                amount / left as f64
            } else {
                amount * rate / (1.0 - (1.0 + rate).powi(-(left as i32)))
            };
            if t > 0 {
                month.bought += price * grown(growth, t) * (1.0 + acquisition / 100.0) - amount;
            }
            Home::Owned {
                balance: amount,
                monthly,
                rate,
                left,
                kind,
            }
        }
    }
}

fn equity(home: &Home, t: usize) -> f64 {
    match *home {
        Home::Rented { deposit, .. } => deposit,
        Home::Owned {
            balance,
            kind: Kind::Own { price, growth, .. },
            ..
        } => price * grown(growth, t) - balance,
        Home::Owned { .. } => unreachable!(),
    }
}

/// `moves`: the step each later home is moved into, with its kind.
fn ledger(first: Kind, moves: &[(usize, Kind)], steps: usize) -> Ledger {
    let mut opening = Month::default();
    let mut home = move_in(first, 0, &mut opening);
    opening.equity = equity(&home, 0);
    let mut months = vec![opening];
    for t in 1..=steps {
        let mut month = Month::default();
        // The month's costs are those of the home lived in as it starts.
        match &mut home {
            Home::Rented { rent, .. } => month.rent = *rent,
            Home::Owned {
                balance,
                monthly,
                rate,
                left,
                kind:
                    Kind::Own {
                        price,
                        growth,
                        upkeep,
                        ..
                    },
            } => {
                month.upkeep = *price * grown(*growth, t) * *upkeep / 1200.0;
                if *left > 0 {
                    month.repayment = *monthly;
                    *balance = *balance * (1.0 + *rate) - *monthly;
                    *left -= 1;
                    if *left == 0 {
                        *balance = 0.0;
                        month.loan_ends = true;
                    }
                }
            }
            Home::Owned { .. } => unreachable!(),
        }
        if let Some(&(_, next)) = moves.iter().find(|(at, _)| *at == t) {
            match home {
                Home::Rented { deposit, .. } => month.deposit_returned += deposit,
                Home::Owned {
                    balance,
                    left,
                    kind: Kind::Own { price, growth, .. },
                    ..
                } => {
                    month.sold += price * grown(growth, t) - balance;
                    month.loan_ends |= left > 0;
                }
                Home::Owned { .. } => unreachable!(),
            }
            home = move_in(next, t, &mut month);
        } else if let Home::Rented {
            deposit,
            rent,
            since,
            kind:
                Kind::Rent {
                    deposit: d,
                    rent: r,
                    growth,
                },
        } = &mut home
            && t == *since + 24
        {
            let renewed = *d * grown(*growth, t);
            if renewed > *deposit {
                month.deposit_paid += renewed - *deposit;
            } else {
                month.deposit_returned += *deposit - renewed;
            }
            (*deposit, *rent, *since) = (renewed, *r * grown(*growth, t), t);
        }
        month.equity = equity(&home, t);
        months.push(month);
    }
    Ledger { months }
}

fn close(got: &Value, want: f64, what: &str) {
    let got = got.as_f64().unwrap_or_else(|| panic!("{what}: {got}"));
    // Balances walked month by month against the closed form drift in the last digits.
    assert!(
        (got - want).abs() <= 0.01_f64.max(1e-9 * want.abs()),
        "{what}: {got} != {want}"
    );
}

/// The spending of step `t` that a retiree would have to meet: the living costs and the home's monthly ones.
fn yearly_need(ledger: &Ledger, t: usize) -> f64 {
    let m = &ledger.months[t];
    LIVING * grown(None, t) + m.rent + m.upkeep + m.repayment
}

struct Case {
    age_months: i64,
    end_age: i64,
    stays: Vec<(Option<i64>, Kind)>,
}

impl Case {
    fn steps(&self) -> usize {
        (12 * (self.end_age - 40) - self.age_months) as usize
    }

    fn moves(&self) -> Vec<(usize, Kind)> {
        self.stays[1..]
            .iter()
            .map(|&(from, kind)| {
                let step = (12 * from.expect("age") - (12 * 40 + self.age_months) + 1).max(1);
                (step as usize, kind)
            })
            .collect()
    }
}

fn check(data: &PreparedDataset, case: &Case) {
    let steps = case.steps();
    let ledger = ledger(case.stays[0].1, &case.moves(), steps);
    let label = format!("months {}, {:?}", case.age_months, case.stays);
    // Investments that cover 25 years of what is spent in a month half way through, and no month dearer than that: the
    // first point whose next step is that cheap is the one that counts.
    let needs: Vec<f64> = (1..=steps).map(|t| yearly_need(&ledger, t)).collect();
    let invested = 300.0 * needs[steps / 2] * (1.0 + 1e-9);
    let first_covered = needs.iter().position(|&need| invested >= 300.0 * need);
    let plan = json!({
        "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12",
        "currentAge": 40, "currentAgeMonths": case.age_months, "endAge": case.end_age, "retirementAge": case.end_age,
        "inflationPct": INFLATION, "returnAdjustPct": 0, "successThresholdPct": 90, "fiMultiple": 25,
        "cash": { "amountKrw": CASH, "annualRatePct": 0 },
        "assets": [{ "id": "i", "name": "i", "kind": "investment", "amountKrw": invested,
            "growth": { "kind": "fixed", "annualRatePct": 0 } }],
        "monthlyInvestment": { "amountKrw": 0 },
        "incomes": [{ "id": "w", "name": "w", "kind": "work", "monthlyKrw": WAGE, "growthPct": 0 }],
        "expenses": [{ "id": "l", "name": "l", "monthlyKrw": LIVING }],
        "housing": { "stays": case.stays.iter().map(|&(from, kind)| stay_json(kind, from)).collect::<Vec<_>>() },
    });
    let options = json!({ "paths": 1, "seed": 1, "tracePaths": [0], "cashflow": true });
    let out = serde_json::to_value(run_forecast(data, &plan, &options)).expect("serialise");
    assert_eq!(out["status"], "ok", "{label}: {out}");
    let main = &out["base"]["main"];
    assert_eq!(main["success"]["successes"], 1, "{label}");
    assert_eq!(main["purchaseShortfallPaths"], 0, "{label}");

    let trace = main["traces"][0]["steps"].as_array().expect("steps");
    assert_eq!(trace.len(), steps + 1, "{label}");
    let mut cash = CASH;
    for (t, m) in ledger.months.iter().enumerate() {
        let what = format!("{label}, step {t}");
        if t > 0 {
            let inflow = WAGE + m.deposit_returned + m.sold.max(0.0);
            let outflow = LIVING * grown(None, t)
                + m.rent
                + m.upkeep
                + m.repayment
                + m.deposit_paid
                + m.bought
                + (-m.sold).max(0.0);
            close(&trace[t]["inflowKrw"], inflow, &what);
            close(&trace[t]["outflowKrw"], outflow, &what);
            cash += inflow - outflow;
        }
        close(&trace[t]["spendableKrw"], cash + invested, &what);
        close(&trace[t]["netWorthKrw"], cash + invested + m.equity, &what);
    }

    let fi = &main["fi"];
    assert_eq!(fi["p50Step"], json!(first_covered), "{label}: {needs:?}");

    let next = out["base"]["next12"].as_array().expect("next12");
    assert_eq!(next.len(), steps.min(12), "{label}");
    for row in next {
        let t = row["step"].as_u64().expect("step") as usize;
        let m = &ledger.months[t];
        let what = format!("{label}, next {t}");
        close(&row["incomeKrw"], WAGE, &what);
        close(
            &row["spendingKrw"],
            LIVING * grown(None, t) + m.rent + m.upkeep,
            &what,
        );
        close(&row["loanKrw"], m.repayment, &what);
        close(
            &row["housingOneOffKrw"],
            m.bought + m.deposit_paid - m.deposit_returned - m.sold,
            &what,
        );
    }

    // asOf is December, so step 1 is a January and every twelve steps are a calendar year.
    let years = main["years"].as_array().expect("years");
    for (y, row) in years.iter().enumerate() {
        let in_year = || (12 * y + 1..=(12 * y + 12).min(steps)).map(|t| (t, ledger.months[t]));
        let what = format!("{label}, year {y}");
        let sum = |of: &dyn Fn(usize, Month) -> f64| in_year().map(|(t, m)| of(t, m)).sum::<f64>();
        let nominal = &row["nominal"];
        close(
            &nominal["spendingKrw"],
            sum(&|t, m| LIVING * grown(None, t) + m.rent + m.upkeep),
            &what,
        );
        close(&nominal["loanKrw"], sum(&|_, m| m.repayment), &what);
        close(
            &nominal["housingOneOffKrw"],
            sum(&|_, m| m.bought + m.deposit_paid - m.deposit_returned - m.sold),
            &what,
        );
        close(
            &row["real"]["loanKrw"],
            sum(&|t, m| m.repayment / grown(None, t)),
            &what,
        );
        let marked = row["marks"]
            .as_array()
            .expect("marks")
            .contains(&json!("loanEnd"));
        assert_eq!(marked, in_year().any(|(_, m)| m.loan_ends), "{what}");
    }
}

/// The first home, then none, one or two more at strictly later ages under `end_age`.
fn cases(end_age: i64, age_months: i64) -> Vec<Case> {
    let kinds = kinds();
    let ages: Vec<i64> = (40..end_age).collect();
    let mut out = Vec::new();
    for first in kinds {
        let case = |later: &[(i64, Kind)]| {
            let mut stays = vec![(None, first)];
            stays.extend(later.iter().map(|&(age, kind)| (Some(age), kind)));
            Case {
                age_months,
                end_age,
                stays,
            }
        };
        out.push(case(&[]));
        for (i, &a) in ages.iter().enumerate() {
            for second in kinds {
                out.push(case(&[(a, second)]));
                for &b in &ages[i + 1..] {
                    for third in kinds {
                        out.push(case(&[(a, second), (b, third)]));
                    }
                }
            }
        }
    }
    out
}

#[test]
fn every_order_of_homes_and_every_moving_step_pays_for_one_home_a_month() {
    let data = dataset();
    let mut run = 0;
    // Every alignment of the birthdays, and so of the moving steps, on three years.
    for age_months in 0..12 {
        for case in cases(43, age_months) {
            check(&data, &case);
            run += 1;
        }
    }
    // Five years, long enough for a rented home to be renewed twice.
    for age_months in [0, 11] {
        for case in cases(45, age_months) {
            check(&data, &case);
            run += 1;
        }
    }
    assert!(run > 10_000, "{run}");
}

/// Rent until 41, then a home bought without a loan, out of cash alone.
fn buying(cash: f64, living: f64) -> Value {
    json!({
        "kind": "life-plan", "schemaVersion": 1, "asOf": "2026-12",
        "currentAge": 40, "currentAgeMonths": 0, "endAge": 43, "retirementAge": 40,
        "inflationPct": 0, "returnAdjustPct": 0, "successThresholdPct": 90, "fiMultiple": 25,
        "cash": { "amountKrw": cash, "annualRatePct": 0 }, "assets": [], "incomes": [],
        "expenses": [{ "id": "l", "name": "l", "monthlyKrw": living }],
        "housing": { "stays": [
            { "kind": "jeonse", "depositKrw": 100_000_000, "monthlyRentKrw": 0 },
            { "kind": "own", "from": 41, "priceKrw": 400_000_000, "acquisitionCostPct": 0, "holdingCostPct": 0 },
        ] },
    })
}

#[test]
fn only_a_failure_in_the_step_that_buys_is_a_purchase_shortfall_and_a_failed_path_keeps_no_home() {
    let data = dataset();
    let options = json!({ "paths": 3, "seed": 1, "tracePaths": [0] });
    let run = |plan: &Value| {
        serde_json::to_value(run_forecast(&data, plan, &options)).expect("serialise")
    };
    // The purchase is step 13: 400M less the 100M deposit back, and a month of living.
    let price_gap = 300_000_000.0 + 13.0 * 1_000_000.0;
    let broke_at_purchase = run(&buying(price_gap - 1.0, 1_000_000.0));
    let main = &broke_at_purchase["base"]["main"];
    assert_eq!(main["purchaseShortfallPaths"], 3, "{main}");
    assert_eq!(main["traces"][0]["failedStep"], 13);
    assert_eq!(main["traces"][0]["steps"][13]["netWorthKrw"], 0.0);
    // Enough to buy, then broke two months later: the home is not the money for living, and it is gone from the net worth.
    let broke_after = run(&buying(price_gap + 1_500_000.0, 1_000_000.0));
    let main = &broke_after["base"]["main"];
    assert_eq!(main["purchaseShortfallPaths"], 0, "{main}");
    assert_eq!(main["traces"][0]["failedStep"], 15);
    assert_eq!(main["traces"][0]["steps"][14]["netWorthKrw"], 400_500_000.0);
    assert_eq!(main["traces"][0]["steps"][15]["netWorthKrw"], 0.0);
    let last = main["rows"].as_array().expect("rows").last().expect("row");
    assert_eq!(last["netWorthKrw"]["p95"], 0.0);
    // Broke in the step that is also a birthday, so that the result row of that point holds no home either.
    let broke_on_a_birthday = run(&buying(price_gap + 10_500_000.0, 1_000_000.0));
    let main = &broke_on_a_birthday["base"]["main"];
    assert_eq!(main["traces"][0]["failedStep"], 24);
    assert_eq!(main["rows"][2]["step"], 24);
    assert_eq!(main["rows"][2]["netWorthKrw"]["p95"], 0.0);
}
