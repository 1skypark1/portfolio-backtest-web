//! Percentiles and the success probability (CONTRACT 10.11).

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Bands {
    pub p5: f64,
    pub p25: f64,
    pub p50: f64,
    pub p75: f64,
    pub p95: f64,
}

/// Type 7 linear interpolation at the integer percentile `p` of sorted values: `h = (n - 1) p` in integers.
fn percentile(sorted: &[f64], p: usize) -> f64 {
    let h = (sorted.len() - 1) * p;
    let (lo, rest) = (h / 100, h % 100);
    if rest == 0 {
        sorted[lo]
    } else {
        sorted[lo] + (rest as f64 / 100.0) * (sorted[lo + 1] - sorted[lo])
    }
}

/// Sorts `values` in place; it must not be empty.
pub fn bands(values: &mut [f64]) -> Bands {
    values.sort_unstable_by(f64::total_cmp);
    Bands {
        p5: percentile(values, 5),
        p25: percentile(values, 25),
        p50: percentile(values, 50),
        p75: percentile(values, 75),
        p95: percentile(values, 95),
    }
}

/// The same value as `bands(values).p50` without sorting it all; reorders `values`, which must not be empty.
pub fn median(values: &mut [f64]) -> f64 {
    let h = (values.len() - 1) * 50;
    let (lo, rest) = (h / 100, h % 100);
    let (_, &mut low, above) = values.select_nth_unstable_by(lo, f64::total_cmp);
    if rest == 0 {
        low
    } else {
        let next = above.iter().copied().min_by(f64::total_cmp).unwrap_or(low);
        low + (rest as f64 / 100.0) * (next - low)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probability {
    pub successes: usize,
    pub paths: usize,
    pub value: f64,
    pub low95: f64,
    pub high95: f64,
}

const Z95: f64 = 1.959963984540054;

/// The Wilson 95 % interval of the error that comes from the number of paths.
pub fn probability(successes: usize, paths: usize) -> Probability {
    let n = paths as f64;
    let q = successes as f64 / n;
    let z2 = Z95 * Z95;
    let d = 1.0 + z2 / n;
    let centre = (q + z2 / (2.0 * n)) / d;
    let half = (Z95 / d) * (q * (1.0 - q) / n + z2 / (4.0 * n * n)).sqrt();
    Probability {
        successes,
        paths,
        value: q,
        low95: (centre - half).clamp(0.0, 1.0),
        high95: (centre + half).clamp(0.0, 1.0),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wilson_interval_matches_the_contract_examples() {
        let p = probability(4500, 5000);
        assert!((p.low95 - 0.8913750184).abs() < 1e-9 && (p.high95 - 0.9080108200).abs() < 1e-9);
        let p = probability(5000, 5000);
        assert!((p.low95 - 0.9992322981).abs() < 1e-9 && p.high95 == 1.0);
    }
}
