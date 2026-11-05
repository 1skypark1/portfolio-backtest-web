//! The band decision (docs/CONTRACT.md section 4, "밴드", interpretation 12).

/// One asset's weight limits in percent of the portfolio, already validated (`None` is no limit on that side).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct AssetBounds {
    pub min_pct: Option<f64>,
    pub max_pct: Option<f64>,
}

/// Whether an asset with weight `weight` (a share of the whole portfolio) is outside its band.
///
/// Units: `weight`, `target` and `band` are fractions (`bandPct / 100`); `bounds` are percent, as in the contract.
///
/// A side with a limit uses it, strictly; a side without keeps the band around the target. With no limits the two
/// inequalities together are exactly `|w - target| > band`, bit for bit. Touching a limit or the band is not a breach.
pub fn is_breached(weight: f64, target: f64, bounds: &AssetBounds, band: f64) -> bool {
    let above = match bounds.max_pct {
        Some(max) => weight > max / 100.0,
        None => weight - target > band,
    };
    let below = match bounds.min_pct {
        Some(min) => weight < min / 100.0,
        None => target - weight > band,
    };
    above || below
}

/// The assets outside their band at one close: `holdings` are the asset values then, `total` the portfolio value
/// including any reinvest-off cash (해석 확정 11), `target` the decimal targets and `bounds` the limits, all aligned.
pub fn breached_assets(
    holdings: &[f64],
    total: f64,
    target: &[f64],
    bounds: &[AssetBounds],
    band: f64,
) -> Vec<bool> {
    (0..target.len())
        .map(|a| is_breached(holdings[a] / total, target[a], &bounds[a], band))
        .collect()
}
