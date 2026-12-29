//! Reads and checks the life plan and the options (CONTRACT 10.2, 10.4). Fields are read in the order 10.2 declares
//! them, depth first, then keys that are not declared in input order, and the first violation is the only one returned.
//! A scenario is the base plan with whole fields replaced (10.10), read the same way, with its crash read last.

use serde_json::{Map, Value};

use super::{ForecastFailure, ForecastFailureReason as Reason};
use crate::calendar::{is_calendar_month, month_index};
use crate::dataset::PreparedDataset;
use crate::engine::{WEIGHT_SUM_TOLERANCE, parse_bounds, parse_rule};
use crate::simulate::Rule;
use crate::types::RebalanceRule;

use pbl_core::band::AssetBounds;

/// The age at which an income or expense starts or ends.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AgeBound {
    Age(i64),
    Retirement,
}

/// One income or expense item. `growth_pct` is nominal per year; without it the amount follows inflation.
#[derive(Debug, Clone)]
pub struct Flow {
    pub amount: f64,
    pub growth_pct: Option<f64>,
    pub from: Option<AgeBound>,
    pub to: Option<AgeBound>,
    /// Work income stops at retirement whatever `to` says.
    pub work: bool,
    /// A pension income marks the year it starts (10.14).
    pub pension: bool,
}

/// What a pension item adds every month before retirement (10.6).
#[derive(Debug, Clone)]
pub struct Contribution {
    pub amount: f64,
    pub growth_pct: Option<f64>,
    /// Paid by the employer on top of the income; otherwise by the household out of what is left.
    pub employer: bool,
}

/// How an item grows. A `proxy` is a mix of one asset.
#[derive(Debug, Clone)]
pub enum Growth {
    /// `assets` indexes [`Plan::asset_ids`]; `target` and `bounds` are aligned with it.
    Mix {
        assets: Vec<usize>,
        target: Vec<f64>,
        bounds: Vec<AssetBounds>,
        rule: Rule,
        proxy: bool,
    },
    /// A fixed nominal yearly return, without an exchange rate or a return adjustment.
    Fixed { annual_rate_pct: f64 },
}

/// One `assets` item: an investment, or a pension (which has an `access_age`).
#[derive(Debug, Clone)]
pub struct Item {
    pub amount: f64,
    pub growth: Growth,
    /// `Some` only for a pension: the age it can be taken out at.
    pub access_age: Option<i64>,
    pub contribution: Option<Contribution>,
    /// What an investment cost in total; without it the start is at cost.
    pub cost_basis: Option<f64>,
}

impl Item {
    pub fn is_pension(&self) -> bool {
        self.access_age.is_some()
    }

    /// The target weight of every holding of the item; a fixed item is one holding.
    pub fn target(&self) -> &[f64] {
        match &self.growth {
            Growth::Mix { target, .. } => target,
            Growth::Fixed { .. } => &[1.0],
        }
    }
}

#[derive(Debug, Clone)]
pub struct Cap {
    pub amount: f64,
    pub growth_pct: Option<f64>,
}

/// The tax settings, the rates as fractions.
#[derive(Debug, Clone, Copy)]
pub struct Tax {
    pub gains_rate: f64,
    pub deduction: f64,
    pub withholding: f64,
    pub pension_rate: f64,
}

/// One home of `housing.stays`, lived in from `from` on; the first one has none and is lived in now.
#[derive(Debug, Clone)]
pub struct Stay {
    pub from: Option<i64>,
    pub home: Home,
}

/// Amounts are in today's money; `growth_pct` is nominal per year, and without it they follow inflation.
#[derive(Debug, Clone)]
pub enum Home {
    /// `jeonse` (no monthly rent) or `monthlyRent`.
    Rented {
        deposit: f64,
        rent: f64,
        growth_pct: Option<f64>,
    },
    Owned {
        price: f64,
        growth_pct: Option<f64>,
        acquisition_cost_pct: f64,
        upkeep_pct: f64,
        loan: Option<Loan>,
    },
}

/// Repaid in equal monthly amounts.
#[derive(Debug, Clone, Copy)]
pub struct Loan {
    pub amount: f64,
    pub annual_rate_pct: f64,
    pub months: usize,
}

#[derive(Debug, Clone)]
pub struct Plan {
    /// `asOf` as `year * 12 + (month - 1)`.
    pub as_of: i64,
    /// `M0`: the age in months at point 0.
    pub age_months: i64,
    pub end_age: i64,
    pub retirement_age: i64,
    pub inflation_pct: f64,
    pub return_adjust_pct: f64,
    pub cash: f64,
    pub cash_rate_pct: f64,
    pub assets: Vec<Item>,
    /// The item surplus money is invested in.
    pub surplus: Option<usize>,
    pub monthly_investment: Option<Cap>,
    /// The share of successful paths a retirement age needs (10.12).
    pub success_threshold_pct: f64,
    /// Financial independence: investments worth this many years of spending (10.13).
    pub fi_multiple: f64,
    pub incomes: Vec<Flow>,
    pub expenses: Vec<Flow>,
    /// `None` computes no tax at all.
    pub tax: Option<Tax>,
    /// The homes in the order they are lived in; empty without `housing`.
    pub stays: Vec<Stay>,
    /// Every dataset asset with a positive weight, in the order the plan first names it.
    pub asset_ids: Vec<String>,
    /// What the plan adds to the base plan; the base plan's own list. Only a selected one is read further.
    pub scenarios: Vec<Scenario>,
    /// Only a scenario has one.
    pub crash: Option<Crash>,
}

#[derive(Debug, Clone)]
pub struct Scenario {
    pub id: String,
    pub changes: Map<String, Value>,
}

/// A crash overwrites the months from its step on (10.8).
#[derive(Debug, Clone, Copy)]
pub struct Crash {
    pub at: AgeBound,
    pub kind: CrashKind,
}

#[derive(Debug, Clone, Copy)]
pub enum CrashKind {
    Historical {
        episode: Episode,
        flat_fx: bool,
    },
    /// The KRW total-return multiple falls by `drop` (a fraction) over `months`.
    Custom {
        drop: f64,
        months: usize,
    },
}

#[derive(Debug, Clone, Copy)]
pub enum Episode {
    Dotcom,
    Gfc,
    Covid,
    Y2022,
}

impl Episode {
    /// The first and the last month the history replaces (10.8).
    pub fn months(self) -> (&'static str, &'static str) {
        match self {
            Episode::Dotcom => ("2000-09", "2002-09"),
            Episode::Gfc => ("2007-11", "2009-02"),
            Episode::Covid => ("2020-01", "2020-03"),
            Episode::Y2022 => ("2022-01", "2022-09"),
        }
    }
}

impl CrashKind {
    /// `K`: the steps it overwrites.
    pub fn steps(self) -> usize {
        match self {
            CrashKind::Historical { episode, .. } => {
                let (first, last) = episode.months();
                (month_index(last) - month_index(first) + 1) as usize
            }
            CrashKind::Custom { months, .. } => months,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Options {
    pub paths: usize,
    pub seed: u64,
    /// The scenarios to compute beside the base plan.
    pub scenario_ids: Vec<String>,
    /// Also run every candidate retirement age (10.12).
    pub retirement_search: bool,
    /// When searching retirement ages, stop once the earliest passing age is found and skip `byAge`.
    pub earliest_age_only: bool,
    /// Reuse the cached base plan result when available instead of recomputing it for scenario comparison requests.
    pub skip_base: bool,
    /// Also the dividends of the next twelve months and the yearly flows (10.14).
    pub cashflow: bool,
    pub trace_paths: Option<Vec<usize>>,
}

const MAX_AMOUNT: f64 = 1e13;
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

type Checked<T> = Result<T, ForecastFailure>;

/// An object being read: its fields and the path that leads to it ("" for the root).
#[derive(Clone, Copy)]
struct Object<'a, 'p> {
    map: &'a Map<String, Value>,
    path: &'p str,
    reason: Reason,
}

impl<'a, 'p> Object<'a, 'p> {
    fn at(self, key: &str) -> String {
        if self.path.is_empty() {
            key.to_string()
        } else {
            format!("{}.{key}", self.path)
        }
    }

    fn refuse(self, key: &str, message: impl Into<String>) -> ForecastFailure {
        ForecastFailure::new(self.reason, Some(&self.at(key)), message)
    }

    fn required(self, key: &str) -> Checked<&'a Value> {
        self.map
            .get(key)
            .ok_or_else(|| self.refuse(key, format!("{}이(가) 없습니다.", self.at(key))))
    }

    fn number(self, key: &str, value: &Value, min: f64, max: f64) -> Checked<f64> {
        match value.as_f64() {
            Some(x) if x.is_finite() && x >= min && x <= max => Ok(x),
            _ => Err(self.refuse(
                key,
                format!(
                    "{}은(는) {min} 이상 {max} 이하의 수여야 합니다.",
                    self.at(key)
                ),
            )),
        }
    }

    fn field(self, key: &str, min: f64, max: f64) -> Checked<f64> {
        self.number(key, self.required(key)?, min, max)
    }

    fn optional(self, key: &str, min: f64, max: f64) -> Checked<Option<f64>> {
        self.map
            .get(key)
            .map(|v| self.number(key, v, min, max))
            .transpose()
    }

    fn integer(self, key: &str, value: &Value, min: f64, max: f64) -> Checked<i64> {
        let x = self.number(key, value, min, max)?;
        if x.fract() != 0.0 {
            return Err(self.refuse(key, format!("{}은(는) 정수여야 합니다.", self.at(key))));
        }
        Ok(x as i64)
    }

    fn integer_field(self, key: &str, min: f64, max: f64) -> Checked<i64> {
        self.integer(key, self.required(key)?, min, max)
    }

    fn text(self, key: &str) -> Checked<&'a str> {
        self.required(key)?
            .as_str()
            .ok_or_else(|| self.refuse(key, format!("{}은(는) 문자열이어야 합니다.", self.at(key))))
    }

    /// The object held under `key`, with its path.
    fn child(self, key: &str, value: &'a Value) -> Checked<(&'a Map<String, Value>, String)> {
        match value.as_object() {
            Some(map) => Ok((map, self.at(key))),
            None => Err(self.refuse(key, format!("{}은(는) 객체여야 합니다.", self.at(key)))),
        }
    }

    fn array(self, key: &str, value: &'a Value, max: usize) -> Checked<&'a Vec<Value>> {
        match value.as_array() {
            Some(items) if items.len() <= max => Ok(items),
            _ => Err(self.refuse(
                key,
                format!("{}은(는) {max}개 이하의 배열이어야 합니다.", self.at(key)),
            )),
        }
    }

    /// Keys that no declared field names, in input order.
    fn no_others(self, declared: &[&str]) -> Checked<()> {
        match self.map.keys().find(|k| !declared.contains(&k.as_str())) {
            Some(key) => Err(self.refuse(key, format!("알 수 없는 항목입니다: {}", self.at(key)))),
            None => Ok(()),
        }
    }

    /// `id`: `[A-Za-z0-9_-]{1,64}`, unique in its array.
    fn id(self, seen: &mut Vec<&'a str>) -> Checked<()> {
        let id = self.text("id")?;
        let fits = !id.is_empty()
            && id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        if !fits || seen.contains(&id) {
            return Err(self.refuse(
                "id",
                format!(
                    "{}은(는) 겹치지 않는 1~64자의 영문, 숫자, _, - 이어야 합니다.",
                    self.at("id")
                ),
            ));
        }
        seen.push(id);
        Ok(())
    }
}

/// The options come before the plan (10.4 step 2).
pub fn options(value: &Value) -> Checked<Options> {
    let Some(map) = value.as_object() else {
        return Err(ForecastFailure::new(
            Reason::InvalidOptions,
            Some("options"),
            "옵션은 객체여야 합니다.",
        ));
    };
    let o = Object {
        map,
        path: "options",
        reason: Reason::InvalidOptions,
    };
    let paths = o.integer_field("paths", 1.0, 20_000.0)? as usize;
    let seed = o.integer_field("seed", 0.0, MAX_SAFE_INTEGER)? as u64;
    let mut scenario_ids: Vec<String> = Vec::new();
    if let Some(value) = map.get("scenarioIds") {
        for (i, item) in o.array("scenarioIds", value, 2)?.iter().enumerate() {
            let key = format!("scenarioIds[{i}]");
            let id = item
                .as_str()
                .filter(|id| !scenario_ids.iter().any(|known| known == id))
                .ok_or_else(|| o.refuse(&key, "시나리오 id는 겹치지 않는 문자열이어야 합니다."))?;
            scenario_ids.push(id.to_string());
        }
    }
    let flag = |key: &str| -> Checked<bool> {
        match map.get(key) {
            None => Ok(false),
            Some(value) => value.as_bool().ok_or_else(|| {
                o.refuse(
                    key,
                    format!("{}은(는) 참이나 거짓이어야 합니다.", o.at(key)),
                )
            }),
        }
    };
    let retirement_search = flag("retirementSearch")?;
    let earliest_age_only = flag("earliestAgeOnly")?;
    let skip_base = flag("skipBase")?;
    let cashflow = flag("cashflow")?;
    let trace_paths = match map.get("tracePaths") {
        None => None,
        Some(value) => {
            let items = o.array("tracePaths", value, 100)?;
            let mut out: Vec<usize> = Vec::with_capacity(items.len());
            for (i, item) in items.iter().enumerate() {
                let key = format!("tracePaths[{i}]");
                let path = o.integer(&key, item, 0.0, (paths - 1) as f64)? as usize;
                if out.contains(&path) {
                    return Err(o.refuse(&key, "기록을 볼 경로 번호가 겹칩니다."));
                }
                out.push(path);
            }
            Some(out)
        }
    };
    o.no_others(&[
        "paths",
        "seed",
        "scenarioIds",
        "retirementSearch",
        "earliestAgeOnly",
        "skipBase",
        "cashflow",
        "tracePaths",
    ])?;
    Ok(Options {
        paths,
        seed,
        scenario_ids,
        retirement_search,
        earliest_age_only,
        skip_base,
        cashflow,
        trace_paths,
    })
}

/// 10.4 step 3: is this a life plan of the version this engine reads?
fn version(value: &Value) -> Checked<&Map<String, Value>> {
    let refuse = |path: &str, message: &str| {
        Err(ForecastFailure::new(
            Reason::InvalidPlan,
            Some(path),
            message,
        ))
    };
    let Some(map) = value.as_object() else {
        return refuse("", "인생 계획이 아닙니다.");
    };
    if map.get("kind").and_then(Value::as_str) != Some("life-plan") {
        return refuse("kind", "인생 계획이 아닙니다.");
    }
    match map.get("schemaVersion").and_then(Value::as_f64) {
        Some(1.0) => Ok(map),
        Some(v) if v.fract() == 0.0 => Err(ForecastFailure::new(
            Reason::UnsupportedVersion,
            Some("schemaVersion"),
            "지원하지 않는 버전의 인생 계획입니다.",
        )),
        _ => refuse("schemaVersion", "인생 계획이 아닙니다."),
    }
}

pub fn plan(value: &Value, dataset: &PreparedDataset) -> Checked<Plan> {
    let map = version(value)?;
    let o = Object {
        map,
        path: "",
        reason: Reason::InvalidPlan,
    };
    let as_of = o.text("asOf")?;
    if !is_calendar_month(as_of) || !("2000-01"..="2100-12").contains(&as_of) {
        return Err(o.refuse(
            "asOf",
            "asOf는 2000-01부터 2100-12까지의 YYYY-MM이어야 합니다.",
        ));
    }
    let current_age = o.integer_field("currentAge", 0.0, 119.0)?;
    let current_age_months = o.integer_field("currentAgeMonths", 0.0, 11.0)?;
    let end_age = o.integer_field("endAge", (current_age + 1) as f64, 120.0)?;
    let retirement_age = o.integer_field("retirementAge", current_age as f64, end_age as f64)?;
    let inflation_pct = o.field("inflationPct", -50.0, 50.0)?;
    let return_adjust_pct = o.field("returnAdjustPct", -20.0, 20.0)?;
    let positive = |key: &str, max: f64| -> Checked<f64> {
        match o.field(key, 0.0, max)? {
            0.0 => Err(o.refuse(key, format!("{key}은(는) 0보다 커야 합니다."))),
            value => Ok(value),
        }
    };
    let success_threshold_pct = positive("successThresholdPct", 100.0)?;
    let fi_multiple = positive("fiMultiple", 1000.0)?;
    let (cash, cash_path) = o.child("cash", o.required("cash")?)?;
    let cash = Object {
        map: cash,
        path: &cash_path,
        ..o
    };
    let cash_amount = cash.field("amountKrw", 0.0, MAX_AMOUNT)?;
    let cash_rate_pct = cash.field("annualRatePct", -50.0, 50.0)?;
    cash.no_others(&["amountKrw", "annualRatePct"])?;

    let mut asset_ids = Vec::new();
    let mut ids = Vec::new();
    let mut assets = Vec::new();
    for (i, item) in o
        .array("assets", o.required("assets")?, 20)?
        .iter()
        .enumerate()
    {
        let key = format!("assets[{i}]");
        let (map, path) = o.child(&key, item)?;
        let item = Object {
            map,
            path: &path,
            ..o
        };
        assets.push(asset(item, &mut ids, &mut asset_ids, dataset)?);
    }
    let surplus = match map.get("surplusAssetId") {
        None => assets.iter().position(|item: &Item| !item.is_pension()),
        Some(value) => Some(
            value
                .as_str()
                .and_then(|id| ids.iter().position(|known| *known == id))
                .filter(|&at| !assets[at].is_pension())
                .ok_or_else(|| {
                    o.refuse(
                        "surplusAssetId",
                        "surplusAssetId는 투자자산의 id여야 합니다.",
                    )
                })?,
        ),
    };
    let monthly_investment = match map.get("monthlyInvestment") {
        None => None,
        Some(value) => {
            let (map, path) = o.child("monthlyInvestment", value)?;
            let cap = Object {
                map,
                path: &path,
                ..o
            };
            let amount = cap.field("amountKrw", 0.0, MAX_AMOUNT)?;
            let growth_pct = cap.optional("growthPct", -50.0, 50.0)?;
            cap.no_others(&["amountKrw", "growthPct"])?;
            Some(Cap { amount, growth_pct })
        }
    };
    let incomes = flows(o, "incomes", true)?;
    let expenses = flows(o, "expenses", false)?;
    let tax = map.get("tax").map(|value| read_tax(o, value)).transpose()?;
    let stays = map
        .get("housing")
        .map(|value| read_housing(o, value, current_age, end_age))
        .transpose()?
        .unwrap_or_default();
    let scenarios = map
        .get("scenarios")
        .map(|value| read_scenarios(o, value))
        .transpose()?
        .unwrap_or_default();
    o.no_others(&[
        "kind",
        "schemaVersion",
        "asOf",
        "currentAge",
        "currentAgeMonths",
        "endAge",
        "retirementAge",
        "inflationPct",
        "returnAdjustPct",
        "successThresholdPct",
        "fiMultiple",
        "cash",
        "assets",
        "surplusAssetId",
        "monthlyInvestment",
        "incomes",
        "expenses",
        "tax",
        "housing",
        "scenarios",
    ])?;
    Ok(Plan {
        as_of: month_index(as_of),
        age_months: 12 * current_age + current_age_months,
        end_age,
        retirement_age,
        inflation_pct,
        return_adjust_pct,
        cash: cash_amount,
        cash_rate_pct,
        assets,
        surplus,
        monthly_investment,
        success_threshold_pct,
        fi_multiple,
        incomes,
        expenses,
        tax,
        stays,
        asset_ids,
        scenarios,
        crash: None,
    })
}

/// `housing.stays`: one to ten homes in the order they are lived in (10.2, 10.4).
fn read_housing<'a>(
    plan: Object<'a, '_>,
    value: &'a Value,
    current_age: i64,
    end_age: i64,
) -> Checked<Vec<Stay>> {
    let (map, path) = plan.child("housing", value)?;
    let housing = Object {
        map,
        path: &path,
        ..plan
    };
    let items = housing.array("stays", housing.required("stays")?, 10)?;
    if items.is_empty() {
        return Err(housing.refuse("stays", "사는 곳이 하나 이상 있어야 합니다."));
    }
    let mut stays: Vec<Stay> = Vec::with_capacity(items.len());
    for (i, value) in items.iter().enumerate() {
        let (map, path) = housing.child(&format!("stays[{i}]"), value)?;
        let item = Object {
            map,
            path: &path,
            ..plan
        };
        let previous = stays.last().and_then(|stay| stay.from);
        stays.push(read_stay(item, i == 0, previous, current_age, end_age)?);
    }
    housing.no_others(&["stays"])?;
    Ok(stays)
}

fn read_stay<'a>(
    stay: Object<'a, '_>,
    first: bool,
    previous: Option<i64>,
    current_age: i64,
    end_age: i64,
) -> Checked<Stay> {
    let kind = stay.text("kind")?;
    if !["jeonse", "monthlyRent", "own"].contains(&kind) {
        return Err(stay.refuse(
            "kind",
            "kind는 jeonse, monthlyRent, own 중 하나여야 합니다.",
        ));
    }
    let from = if first {
        if stay.map.contains_key("from") {
            return Err(stay.refuse("from", "지금 사는 곳에는 시작하는 나이를 적지 않습니다."));
        }
        None
    } else {
        let from = stay.integer_field("from", current_age as f64, (end_age - 1) as f64)?;
        if previous.is_some_and(|previous| from <= previous) {
            return Err(stay.refuse("from", "이사하는 나이는 앞의 것보다 커야 합니다."));
        }
        Some(from)
    };
    let home = if kind == "own" {
        let price = stay.field("priceKrw", 0.0, MAX_AMOUNT)?;
        let growth_pct = stay.optional("priceGrowthPct", -50.0, 50.0)?;
        let acquisition_cost_pct = stay.field("acquisitionCostPct", 0.0, 100.0)?;
        if first && acquisition_cost_pct != 0.0 {
            return Err(stay.refuse(
                "acquisitionCostPct",
                "이미 사는 집은 취득 부대비용이 0이어야 합니다.",
            ));
        }
        let upkeep_pct = stay.field("holdingCostPct", 0.0, 100.0)?;
        let loan = stay
            .map
            .get("loan")
            .map(|value| read_loan(stay, value, price))
            .transpose()?;
        stay.no_others(&[
            "kind",
            "from",
            "priceKrw",
            "priceGrowthPct",
            "acquisitionCostPct",
            "holdingCostPct",
            "loan",
        ])?;
        Home::Owned {
            price,
            growth_pct,
            acquisition_cost_pct,
            upkeep_pct,
            loan,
        }
    } else {
        let deposit = stay.field("depositKrw", 0.0, MAX_AMOUNT)?;
        let rent = stay.field("monthlyRentKrw", 0.0, MAX_AMOUNT)?;
        if kind == "jeonse" && rent != 0.0 {
            return Err(stay.refuse("monthlyRentKrw", "전세의 월세는 0이어야 합니다."));
        }
        let growth_pct = stay.optional("growthPct", -50.0, 50.0)?;
        stay.no_others(&["kind", "from", "depositKrw", "monthlyRentKrw", "growthPct"])?;
        Home::Rented {
            deposit,
            rent,
            growth_pct,
        }
    };
    Ok(Stay { from, home })
}

fn read_loan<'a>(stay: Object<'a, '_>, value: &'a Value, price: f64) -> Checked<Loan> {
    let (map, path) = stay.child("loan", value)?;
    let loan = Object {
        map,
        path: &path,
        ..stay
    };
    let amount = loan.field("amountKrw", 0.0, MAX_AMOUNT)?;
    if amount > price {
        return Err(loan.refuse("amountKrw", "대출은 집값보다 클 수 없습니다."));
    }
    let annual_rate_pct = loan.field("annualRatePct", 0.0, 50.0)?;
    let months = loan.integer_field("months", 1.0, 600.0)? as usize;
    loan.no_others(&["amountKrw", "annualRatePct", "months"])?;
    Ok(Loan {
        amount,
        annual_rate_pct,
        months,
    })
}

/// Only `id`, `name` and that `changes` is an object (10.4); what a selected one changes is read with the plan.
fn read_scenarios<'a>(plan: Object<'a, '_>, value: &'a Value) -> Checked<Vec<Scenario>> {
    let mut ids = Vec::new();
    let mut out = Vec::new();
    for (i, value) in plan.array("scenarios", value, 10)?.iter().enumerate() {
        let (map, path) = plan.child(&format!("scenarios[{i}]"), value)?;
        let item = Object {
            map,
            path: &path,
            ..plan
        };
        item.id(&mut ids)?;
        item.text("name")?;
        let (changes, _) = item.child("changes", item.required("changes")?)?;
        item.no_others(&["id", "name", "changes"])?;
        out.push(Scenario {
            id: ids[ids.len() - 1].to_string(),
            changes: changes.clone(),
        });
    }
    Ok(out)
}

/// The position in the plan of every chosen scenario (10.4 step 2, checked after the plan).
pub fn chosen(plan: &Plan, options: &Options) -> Checked<Vec<usize>> {
    options
        .scenario_ids
        .iter()
        .enumerate()
        .map(|(i, id)| {
            plan.scenarios
                .iter()
                .position(|s| s.id == *id)
                .ok_or_else(|| {
                    ForecastFailure::new(
                        Reason::InvalidOptions,
                        Some(&format!("options.scenarioIds[{i}]")),
                        "인생 계획에 없는 시나리오입니다.",
                    )
                })
        })
        .collect()
}

/// The fields of the plan a scenario may replace. The others (`asOf`, the current age, the end age) are not its to move.
const CHANGEABLE: [&str; 13] = [
    "retirementAge",
    "inflationPct",
    "returnAdjustPct",
    "successThresholdPct",
    "fiMultiple",
    "cash",
    "assets",
    "surplusAssetId",
    "monthlyInvestment",
    "incomes",
    "expenses",
    "tax",
    "housing",
];

/// The base plan with `changes` laid over it, field by whole field, then checked like the base plan and, last, its crash
/// (10.4 step 6). `base` has already passed [`plan`]. Paths are those inside the merged plan.
pub fn scenario(
    base: &Value,
    changes: &Map<String, Value>,
    dataset: &PreparedDataset,
) -> Checked<Plan> {
    let mut merged = version(base)?.clone();
    merged.remove("scenarios");
    for key in CHANGEABLE {
        if let Some(value) = changes.get(key) {
            merged.insert(key.to_string(), value.clone());
        }
    }
    let mut out = plan(&Value::Object(merged), dataset)?;
    let o = Object {
        map: changes,
        path: "",
        reason: Reason::InvalidPlan,
    };
    let current_age = out.age_months / 12;
    out.crash = changes
        .get("crash")
        .map(|value| read_crash(o, value, current_age, out.end_age))
        .transpose()?;
    let declared: Vec<&str> = CHANGEABLE.iter().copied().chain(["crash"]).collect();
    o.no_others(&declared)?;
    Ok(out)
}

fn read_crash<'a>(
    changes: Object<'a, '_>,
    value: &'a Value,
    current_age: i64,
    end_age: i64,
) -> Checked<Crash> {
    let (map, path) = changes.child("crash", value)?;
    let c = Object {
        map,
        path: &path,
        ..changes
    };
    let historical = match c.text("kind")? {
        "historical" => true,
        "custom" => false,
        _ => return Err(c.refuse("kind", "kind는 historical이나 custom이어야 합니다.")),
    };
    let at = match c.required("at")? {
        Value::String(s) if s == "retirement" => AgeBound::Retirement,
        value => AgeBound::Age(c.integer("at", value, current_age as f64, (end_age - 1) as f64)?),
    };
    let kind = if historical {
        let episode = match c.text("episode")? {
            "dotcom" => Episode::Dotcom,
            "gfc" => Episode::Gfc,
            "covid" => Episode::Covid,
            "y2022" => Episode::Y2022,
            _ => return Err(c.refuse("episode", "없는 위기 구간입니다.")),
        };
        let flat_fx = match c.text("fx")? {
            "actual" => false,
            "flat" => true,
            _ => return Err(c.refuse("fx", "fx는 actual이나 flat이어야 합니다.")),
        };
        c.no_others(&["kind", "at", "episode", "fx"])?;
        CrashKind::Historical { episode, flat_fx }
    } else {
        let drop = match c.field("dropPct", 0.0, 100.0)? {
            pct if pct > 0.0 && pct < 100.0 => pct / 100.0,
            _ => {
                return Err(c.refuse(
                    "dropPct",
                    format!(
                        "{}은(는) 0보다 크고 100보다 작아야 합니다.",
                        c.at("dropPct")
                    ),
                ));
            }
        };
        let months = c.integer_field("months", 1.0, 120.0)? as usize;
        c.no_others(&["kind", "at", "dropPct", "months"])?;
        CrashKind::Custom { drop, months }
    };
    Ok(Crash { at, kind })
}

fn read_tax<'a>(plan: Object<'a, '_>, value: &'a Value) -> Checked<Tax> {
    let (map, path) = plan.child("tax", value)?;
    let t = Object {
        map,
        path: &path,
        ..plan
    };
    // A rate of 100 % or more would leave nothing of a sale to pay with.
    let rate = |key: &str| -> Checked<f64> {
        match t.field(key, 0.0, 100.0)? {
            100.0 => Err(t.refuse(key, format!("{}은(는) 100보다 작아야 합니다.", t.at(key)))),
            pct => Ok(pct / 100.0),
        }
    };
    let gains_rate = rate("capitalGainsPct")?;
    let deduction = t.field("deductionKrw", 0.0, MAX_AMOUNT)?;
    let withholding = rate("withholdingPct")?;
    let pension_rate = rate("pensionPct")?;
    t.no_others(&[
        "capitalGainsPct",
        "deductionKrw",
        "withholdingPct",
        "pensionPct",
    ])?;
    Ok(Tax {
        gains_rate,
        deduction,
        withholding,
        pension_rate,
    })
}

fn asset<'a>(
    item: Object<'a, '_>,
    ids: &mut Vec<&'a str>,
    asset_ids: &mut Vec<String>,
    dataset: &PreparedDataset,
) -> Checked<Item> {
    item.id(ids)?;
    item.text("name")?;
    let pension = match item.text("kind")? {
        "investment" => false,
        "pension" => true,
        _ => return Err(item.refuse("kind", "kind는 investment나 pension이어야 합니다.")),
    };
    let amount = item.field("amountKrw", 0.0, MAX_AMOUNT)?;
    let growth = growth(item, asset_ids, dataset)?;
    let (mut access_age, mut contribution, mut cost_basis) = (None, None, None);
    if pension {
        access_age = Some(item.integer_field("accessAge", 0.0, 120.0)?);
        if let Some(value) = item.map.get("contribution") {
            contribution = Some(read_contribution(item, value)?);
        }
        item.no_others(&[
            "id",
            "name",
            "kind",
            "amountKrw",
            "growth",
            "accessAge",
            "contribution",
        ])?;
    } else {
        cost_basis = item.optional("costBasisKrw", 0.0, MAX_AMOUNT)?;
        item.no_others(&["id", "name", "kind", "amountKrw", "growth", "costBasisKrw"])?;
    }
    Ok(Item {
        amount,
        growth,
        access_age,
        contribution,
        cost_basis,
    })
}

fn read_contribution<'a>(item: Object<'a, '_>, value: &'a Value) -> Checked<Contribution> {
    let (map, path) = item.child("contribution", value)?;
    let c = Object {
        map,
        path: &path,
        ..item
    };
    let amount = c.field("monthlyKrw", 0.0, MAX_AMOUNT)?;
    let growth_pct = c.optional("growthPct", -50.0, 50.0)?;
    let employer = match c.text("source")? {
        "household" => false,
        "employer" => true,
        _ => return Err(c.refuse("source", "source는 household나 employer여야 합니다.")),
    };
    c.no_others(&["monthlyKrw", "growthPct", "source"])?;
    Ok(Contribution {
        amount,
        growth_pct,
        employer,
    })
}

fn growth<'a>(
    item: Object<'a, '_>,
    asset_ids: &mut Vec<String>,
    dataset: &PreparedDataset,
) -> Checked<Growth> {
    let (map, path) = item.child("growth", item.required("growth")?)?;
    let growth = Object {
        map,
        path: &path,
        ..item
    };
    match growth.text("kind")? {
        "portfolio" => {
            let mix = portfolio(growth, asset_ids, dataset)?;
            growth.no_others(&["kind", "weights", "rebalance", "bounds"])?;
            Ok(mix)
        }
        "proxy" => {
            let id = growth.text("assetId")?;
            if dataset.asset(id).is_none() {
                return Err(ForecastFailure::new(
                    Reason::UnknownAsset,
                    Some(&growth.at("assetId")),
                    format!("데이터셋에 없는 자산입니다: {id}"),
                ));
            }
            let asset = use_asset(asset_ids, id);
            growth.no_others(&["kind", "assetId"])?;
            Ok(Growth::Mix {
                assets: vec![asset],
                target: vec![1.0],
                bounds: parse_bounds(&None, &[id.to_string()], &[100.0])
                    .map_err(|message| growth.refuse("assetId", message))?,
                rule: Rule::None,
                proxy: true,
            })
        }
        "fixed" => {
            let annual_rate_pct = growth.field("annualRatePct", -50.0, 50.0)?;
            growth.no_others(&["kind", "annualRatePct"])?;
            Ok(Growth::Fixed { annual_rate_pct })
        }
        _ => Err(growth.refuse("kind", "kind는 portfolio, proxy, fixed 중 하나여야 합니다.")),
    }
}

/// The index of `id` among the used assets, adding it the first time the plan names it.
fn use_asset(asset_ids: &mut Vec<String>, id: &str) -> usize {
    asset_ids
        .iter()
        .position(|known| known == id)
        .unwrap_or_else(|| {
            asset_ids.push(id.to_string());
            asset_ids.len() - 1
        })
}

/// `weights`, then the assets, then `rebalance`, then `bounds`, with the reasons of the backtest (10.4).
fn portfolio(
    growth: Object<'_, '_>,
    asset_ids: &mut Vec<String>,
    dataset: &PreparedDataset,
) -> Checked<Growth> {
    let refuse = |reason, key: &str, message: String| {
        ForecastFailure::new(reason, Some(&growth.at(key)), message)
    };
    let bad_weights = |message: String| refuse(Reason::InvalidWeights, "weights", message);
    let weights = growth
        .map
        .get("weights")
        .and_then(Value::as_object)
        .ok_or_else(|| bad_weights(String::from("비중이 없습니다.")))?;
    let mut sum = 0.0;
    let mut held: Vec<(&String, f64)> = Vec::new();
    for (id, value) in weights {
        let weight = value
            .as_f64()
            .filter(|w| w.is_finite() && *w >= 0.0)
            .ok_or_else(|| bad_weights(format!("{id} 비중이 올바르지 않습니다.")))?;
        sum += weight;
        if weight > 0.0 {
            held.push((id, weight));
        }
    }
    if held.is_empty() {
        return Err(bad_weights(String::from("비중이 있는 자산이 없습니다.")));
    }
    if (sum - 100.0).abs() > WEIGHT_SUM_TOLERANCE {
        return Err(bad_weights(format!("비중 합이 100이 아닙니다: {sum}")));
    }
    if let Some((id, _)) = held.iter().find(|(id, _)| dataset.asset(id).is_none()) {
        return Err(refuse(
            Reason::UnknownAsset,
            &format!("weights.{id}"),
            format!("데이터셋에 없는 자산입니다: {id}"),
        ));
    }
    let rule = rebalance(growth.map.get("rebalance"))
        .map_err(|message| refuse(Reason::InvalidRule, "rebalance", message))?;
    let names: Vec<String> = held.iter().map(|(id, _)| (*id).clone()).collect();
    let percents: Vec<f64> = held.iter().map(|(_, w)| w / sum * 100.0).collect();
    let bounds = parse_bounds(&growth.map.get("bounds").cloned(), &names, &percents)
        .map_err(|message| refuse(Reason::InvalidBounds, "bounds", message))?;
    let assets = names.iter().map(|id| use_asset(asset_ids, id)).collect();
    Ok(Growth::Mix {
        assets,
        target: held.iter().map(|(_, w)| w / sum).collect(),
        bounds,
        rule,
        proxy: false,
    })
}

/// The backtest's rules, but a key the rule does not have is refused instead of ignored.
fn rebalance(value: Option<&Value>) -> Result<Rule, String> {
    let Some(value) = value else {
        return Err(String::from("리밸런싱 규칙이 없습니다."));
    };
    let rule = RebalanceRule::from_value(value);
    let keys: &[&str] = match rule {
        RebalanceRule::None | RebalanceRule::Unknown { .. } => &["kind"],
        RebalanceRule::Calendar { .. } => &["kind", "period"],
        RebalanceRule::Interval { .. } => &["kind", "months"],
        RebalanceRule::Band { .. } | RebalanceRule::Composite { .. } => {
            &["kind", "bandPct", "policy"]
        }
    };
    if let Some(key) = value
        .as_object()
        .and_then(|o| o.keys().find(|k| !keys.contains(&k.as_str())))
    {
        return Err(format!("리밸런싱 규칙에 알 수 없는 항목이 있습니다: {key}"));
    }
    parse_rule(&rule)
}

/// `incomes` (which have a `kind`) or `expenses`.
fn flows(plan: Object<'_, '_>, key: &str, income: bool) -> Checked<Vec<Flow>> {
    let mut ids = Vec::new();
    let mut out = Vec::new();
    for (i, value) in plan.array(key, plan.required(key)?, 50)?.iter().enumerate() {
        let (map, path) = plan.child(&format!("{key}[{i}]"), value)?;
        let item = Object {
            map,
            path: &path,
            ..plan
        };
        item.id(&mut ids)?;
        item.text("name")?;
        let (mut work, mut pension) = (false, false);
        if income {
            (work, pension) = match item.text("kind")? {
                "work" => (true, false),
                "pension" => (false, true),
                "other" => (false, false),
                _ => {
                    return Err(
                        item.refuse("kind", "kind는 work, pension, other 중 하나여야 합니다.")
                    );
                }
            };
        }
        let amount = item.field("monthlyKrw", 0.0, MAX_AMOUNT)?;
        let growth_pct = item.optional("growthPct", -50.0, 50.0)?;
        let bound = |name: &str| -> Checked<Option<AgeBound>> {
            match map.get(name) {
                None => Ok(None),
                Some(Value::String(s)) if s == "retirement" => Ok(Some(AgeBound::Retirement)),
                Some(v) => item
                    .integer(name, v, 0.0, 120.0)
                    .map(|a| Some(AgeBound::Age(a))),
            }
        };
        let from = bound("from")?;
        let to = bound("to")?;
        let reversed = match (from, to) {
            (Some(AgeBound::Age(a)), Some(AgeBound::Age(b))) => b <= a,
            (Some(AgeBound::Retirement), Some(AgeBound::Retirement)) => true,
            _ => false,
        };
        if reversed {
            return Err(item.refuse("to", "끝나는 나이는 시작하는 나이보다 커야 합니다."));
        }
        let declared: &[&str] = if income {
            &[
                "id",
                "name",
                "kind",
                "monthlyKrw",
                "growthPct",
                "from",
                "to",
            ]
        } else {
            &["id", "name", "monthlyKrw", "growthPct", "from", "to"]
        };
        item.no_others(declared)?;
        out.push(Flow {
            amount,
            growth_pct,
            from,
            to,
            work,
            pension,
        });
    }
    Ok(out)
}
