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

/// Reorders `values` in place using 5-way selection (identical to sorting); `values` must not be empty.
pub fn bands(values: &mut [f64]) -> Bands {
    let n = values.len();
    if n <= 16 {
        values.sort_unstable_by(f64::total_cmp);
        return Bands {
            p5: percentile(values, 5),
            p25: percentile(values, 25),
            p50: percentile(values, 50),
            p75: percentile(values, 75),
            p95: percentile(values, 95),
        };
    }
    let pick = |slice: &mut [f64], p: usize| -> (usize, f64) {
        let h = (n - 1) * p;
        let (lo, rest) = (h / 100, h % 100);
        let (_, &mut low, above) = slice.select_nth_unstable_by(lo, f64::total_cmp);
        let val = if rest == 0 {
            low
        } else {
            let next = above.iter().copied().min_by(f64::total_cmp).unwrap_or(low);
            low + (rest as f64 / 100.0) * (next - low)
        };
        (lo, val)
    };
    // For n > 16 the five indices are separated by at least 3 positions, so each slice still holds `lo + 1`.
    let (lo95, p95) = pick(values, 95);
    let (lo75, p75) = pick(&mut values[..lo95], 75);
    let (lo50, p50) = pick(&mut values[..lo75], 50);
    let (lo25, p25) = pick(&mut values[..lo50], 25);
    let (_, p5) = pick(&mut values[..lo25], 5);
    Bands {
        p5,
        p25,
        p50,
        p75,
        p95,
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

/// Whether `successes` of `paths` reach `threshold_pct` (10.12, 10.18 item 20): double precision, without a division.
pub fn reaches(successes: usize, paths: usize, threshold_pct: f64) -> bool {
    successes as f64 * 100.0 >= threshold_pct * paths as f64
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

    #[test]
    fn bands_matches_full_sort_bit_for_bit() {
        let mut seed = 0x1234_5678_9abc_def0_u64;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            ((seed >> 11) as f64) * (1.0 / (1u64 << 53) as f64) * 2000.0 - 1000.0
        };
        for n in [1, 2, 3, 5, 16, 17, 18, 25, 99, 100, 101, 500, 5000] {
            let data: Vec<f64> = (0..n)
                .map(|i| if i % 7 == 0 { 0.0 } else { next() })
                .collect();
            let mut sorted = data.clone();
            sorted.sort_unstable_by(f64::total_cmp);
            let want = Bands {
                p5: percentile(&sorted, 5),
                p25: percentile(&sorted, 25),
                p50: percentile(&sorted, 50),
                p75: percentile(&sorted, 75),
                p95: percentile(&sorted, 95),
            };
            let mut actual_buf = data;
            let got = bands(&mut actual_buf);
            assert_eq!(got.p5.to_bits(), want.p5.to_bits(), "n={n} p5");
            assert_eq!(got.p25.to_bits(), want.p25.to_bits(), "n={n} p25");
            assert_eq!(got.p50.to_bits(), want.p50.to_bits(), "n={n} p50");
            assert_eq!(got.p75.to_bits(), want.p75.to_bits(), "n={n} p75");
            assert_eq!(got.p95.to_bits(), want.p95.to_bits(), "n={n} p95");
        }
    }
}
