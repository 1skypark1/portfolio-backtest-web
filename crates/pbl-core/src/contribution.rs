//! Contribution policies (docs/CONTRACT.md section 4, interpretation 13).
//!
//! `shortfall` spends the net purchase `N` on the assets furthest below their target first, with no sale: the level
//! `mu` solves `sum_a max(0, mu * t_a - h_a) = N` and asset `a` buys `max(0, mu * t_a - h_a)`.

/// Purchases per asset (engine units) that fill the assets with the lowest `h_a / t_a` up to a common level.
///
/// `holdings` are the asset values after steps ① and ② (reinvest-off cash is not part of them), `target` the decimal
/// targets (all positive). The level is found in closed form: sorted by `h_a / t_a`, the first `j` assets are filled
/// to `mu_j = (N + H_j) / T_j` as long as `mu_j` does not pass the next ratio. The solution is unique for `N > 0`.
pub fn shortfall_purchases(holdings: &[f64], target: &[f64], net: f64) -> Vec<f64> {
    let k = holdings.len();
    let mut order: Vec<usize> = (0..k).collect();
    order.sort_by(|&a, &b| {
        (holdings[a] / target[a])
            .total_cmp(&(holdings[b] / target[b]))
            .then(a.cmp(&b))
    });
    let mut held = 0.0;
    let mut weight = 0.0;
    let mut level = 0.0;
    for (position, &a) in order.iter().enumerate() {
        held += holdings[a];
        weight += target[a];
        level = (net + held) / weight;
        match order.get(position + 1) {
            Some(&next) if level > holdings[next] / target[next] => {}
            _ => break,
        }
    }
    (0..k)
        .map(|a| (level * target[a] - holdings[a]).max(0.0))
        .collect()
}
