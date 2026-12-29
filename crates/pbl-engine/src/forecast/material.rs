//! The months the history is resampled from and the random draw of them (CONTRACT 10.5).

use super::{ForecastFailure, ForecastFailureReason as Reason, GapSeries, Material, MaterialGap};
use crate::dataset::PreparedDataset;

/// The months `A+1 ..= Z-1`: each has the previous month's last close and a later month in the data.
pub struct Months {
    /// `(previous month's last row, this month's last row)` by material number.
    rows: Vec<(usize, usize)>,
    labels: Vec<String>,
}

/// What one material month does to every used asset: `growth[m][a] = G_a(m) * E(m)`, the KRW total-return multiple
/// before the plan's return adjustment.
pub struct Factors<'a> {
    pub asset_ids: &'a [String],
    pub growth: Vec<Vec<f64>>,
    /// `asset_growth[m][a] = G_a(m)`, the dollar total-return multiple.
    pub asset_growth: Vec<Vec<f64>>,
    /// `fx_ratio[m] = E(m)`, one month end over the one before.
    pub fx_ratio: Vec<f64>,
    /// Contiguous row-major `yields[m * stride + a] = Y_a(m)`, the month's distributions as a share of the price.
    pub yields: Vec<f64>,
    pub stride: usize,
    pub labels: Vec<String>,
    /// The latest `min(12, N)` material months, for the dividends of the next twelve months (10.14 item 1).
    pub recent: Vec<RecentMonth>,
}

impl Factors<'_> {
    /// The yields slice of material month `m`.
    #[inline]
    pub fn yields_row(&self, m: usize) -> &[f64] {
        let start = m * self.stride;
        &self.yields[start..start + self.stride]
    }

    /// The material numbers of the months `first ..= last`, or `None` when the material does not hold all of them. The
    /// months run without a gap, so the two ends are enough.
    pub fn months_between(&self, first: &str, last: &str) -> Option<std::ops::Range<usize>> {
        let at = |month: &str| self.labels.iter().position(|label| label == month);
        Some(at(first)?..at(last)? + 1)
    }
}

/// What the distributions of one recent month would pay per won held now.
pub struct RecentMonth {
    /// 0 for January.
    pub calendar_month: i64,
    /// Per used asset; `None` when a price ratio on the way has no divisor.
    pub paid_per_won: Vec<Option<f64>>,
}

fn short() -> ForecastFailure {
    ForecastFailure::new(
        Reason::InsufficientHistory,
        None,
        "과거 재추출에 쓸 완결된 달이 없습니다. 거래일이 하나도 없는 달이 있거나 데이터가 너무 짧습니다.",
    )
}

impl Months {
    pub fn of(dataset: &PreparedDataset) -> Result<Months, ForecastFailure> {
        let months = dataset.month_indices();
        // The last row of every month, in order; a skipped month number is a month without a single session.
        let mut last_rows: Vec<usize> = Vec::new();
        for i in 0..months.len() {
            if i + 1 == months.len() || months[i + 1] != months[i] {
                if let Some(&previous) = last_rows.last()
                    && months[i] != months[previous] + 1
                {
                    return Err(short());
                }
                last_rows.push(i);
            }
        }
        // `A` and `Z` are only the edges, so N = (number of months) - 2.
        if last_rows.len() < 3 {
            return Err(short());
        }
        let rows: Vec<(usize, usize)> = (1..last_rows.len() - 1)
            .map(|m| (last_rows[m - 1], last_rows[m]))
            .collect();
        let labels = rows
            .iter()
            .map(|&(_, e)| dataset.dates()[e][..7].to_string())
            .collect();
        Ok(Months { rows, labels })
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    pub fn summary(&self) -> Material {
        Material {
            first_month: self.labels[0].clone(),
            last_month: self.labels[self.labels.len() - 1].clone(),
            months: self.labels.len(),
        }
    }

    /// Refuses a null in any material row of a used asset or any month-end exchange rate, then builds the monthly
    /// multiples. A plan that uses no asset looks at neither.
    pub fn factors<'a>(
        &self,
        dataset: &PreparedDataset,
        asset_ids: &'a [String],
    ) -> Result<Factors<'a>, ForecastFailure> {
        let dates = dataset.dates();
        let first = self.rows[0].0 + 1;
        let last = self.rows[self.rows.len() - 1].1;
        let series: Vec<&[f64]> = asset_ids
            .iter()
            .map(|id| {
                // The plan check has already refused unknown ids.
                dataset
                    .asset(id)
                    .map_or(&[] as &[f64], |a| a.returns.as_slice())
            })
            .collect();
        let mut gaps = Vec::new();
        for (id, returns) in asset_ids.iter().zip(&series) {
            let mut i = first;
            while i <= last {
                if !returns[i].is_nan() {
                    i += 1;
                    continue;
                }
                let start = i;
                while i <= last && returns[i].is_nan() {
                    i += 1;
                }
                gaps.push(MaterialGap {
                    series: GapSeries::Asset,
                    id: id.clone(),
                    start: dates[start].clone(),
                    end: dates[i - 1].clone(),
                    days: i - start,
                });
            }
        }
        let fx = dataset.fx();
        if !asset_ids.is_empty() {
            let month_ends =
                std::iter::once(self.rows[0].0).chain(self.rows.iter().map(|&(_, e)| e));
            for e in month_ends {
                if fx[e].is_nan() {
                    gaps.push(MaterialGap {
                        series: GapSeries::Fx,
                        id: String::from("usdkrw"),
                        start: dates[e].clone(),
                        end: dates[e].clone(),
                        days: 1,
                    });
                }
            }
        }
        if let Some(gap) = gaps.first() {
            let mut failure = ForecastFailure::new(
                Reason::NullGap,
                None,
                format!(
                    "과거 재추출 재료에 빈 값이 있습니다: {} {}~{}.",
                    gap.id, gap.start, gap.end
                ),
            );
            failure.gaps = gaps;
            return Err(failure);
        }
        let asset_growth: Vec<Vec<f64>> = self
            .rows
            .iter()
            .map(|&(p, e)| {
                series
                    .iter()
                    .map(|returns| returns[p + 1..=e].iter().fold(1.0, |g, r| g * (1.0 + r)))
                    .collect()
            })
            .collect();
        let fx_ratio: Vec<f64> = self.rows.iter().map(|&(p, e)| fx[e] / fx[p]).collect();
        let growth = asset_growth
            .iter()
            .zip(&fx_ratio)
            .map(|(row, e)| row.iter().map(|g| g * e).collect())
            .collect();
        let stride = asset_ids.len();
        let mut yields = Vec::with_capacity(self.rows.len() * stride);
        for &(p, e) in &self.rows {
            for id in asset_ids {
                let y = dataset.asset(id).map_or(0.0, |a| {
                    a.yields[p + 1..=e].iter().fold(1.0, |g, y| g * (1.0 + y)) - 1.0
                });
                yields.push(y);
            }
        }
        let recent = self.recent(dataset, asset_ids);
        Ok(Factors {
            asset_ids,
            growth,
            asset_growth,
            fx_ratio,
            yields,
            stride,
            labels: self.labels.clone(),
            recent,
        })
    }

    /// The sum over the days of each recent month of `y_a[i]` times what that day's close was a multiple of the price at
    /// the end of the material. A day without a distribution needs no such ratio (10.18 item 27).
    fn recent(&self, dataset: &PreparedDataset, asset_ids: &[String]) -> Vec<RecentMonth> {
        let end = self.rows[self.rows.len() - 1].1;
        let first = self.rows.len().saturating_sub(12);
        let mut out: Vec<RecentMonth> = (first..self.rows.len())
            .map(|m| RecentMonth {
                // The labels are `YYYY-MM`, so the month number is the last two characters.
                calendar_month: self.labels[m][5..].parse::<i64>().unwrap_or(1) - 1,
                paid_per_won: Vec::with_capacity(asset_ids.len()),
            })
            .collect();
        for id in asset_ids {
            // The plan check has already refused unknown ids.
            let Some(series) = dataset.asset(id) else {
                out.iter_mut()
                    .for_each(|month| month.paid_per_won.push(None));
                continue;
            };
            // `ratio[end - i]`: the price of row `i` over the price of row `end`.
            let mut ratio = Some(1.0);
            let mut ratios = vec![ratio];
            for j in (self.rows[first].0 + 2..=end).rev() {
                let divisor = 1.0 + series.returns[j];
                ratio = ratio
                    .filter(|_| divisor != 0.0)
                    .map(|r| r * (1.0 + series.yields[j]) / divisor);
                ratios.push(ratio);
            }
            for (month, &(p, e)) in out.iter_mut().zip(&self.rows[first..]) {
                let paid = (p + 1..=e)
                    .filter(|&i| series.yields[i] != 0.0)
                    .try_fold(0.0, |sum, i| {
                        Some(sum + series.yields[i] * ratios[end - i]?)
                    });
                month.paid_per_won.push(paid);
            }
        }
        out
    }
}

/// SplitMix64 used as a counter: the `b`-th block of path `k` is value number `1024 k + b`.
fn split_mix(seed: u64, n: u64) -> u64 {
    let mut z = seed.wrapping_add((n + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15));
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// The first material month of block `block` of path `path`: `floor(u * months / 2^64)`.
pub fn block_start(seed: u64, path: usize, block: usize, months: usize) -> usize {
    let u = split_mix(seed, 1024 * path as u64 + block as u64);
    ((u128::from(u) * months as u128) >> 64) as usize
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_draw_matches_the_contract_check_values() {
        assert_eq!(split_mix(0, 0), 0xE220_A839_7B1D_CDAF);
        // (path, block, u, s for N = 322, 3, 5) with seed 20261224.
        for (k, b, u, s) in [
            (0, 0, 0xC98C_8BF3_E5FE_32B0_u64, [253, 2, 3]),
            (0, 1, 0xEF6A_E4C4_9C8C_C2EB, [301, 2, 4]),
            (0, 2, 0xB596_C624_C269_7C34, [228, 2, 3]),
            (1, 0, 0x3107_C42A_D267_8722, [61, 0, 0]),
            (4999, 0, 0xE162_D104_A3C1_5BA7, [283, 2, 4]),
        ] {
            assert_eq!(split_mix(20261224, 1024 * k as u64 + b as u64), u);
            for (n, want) in [322, 3, 5].into_iter().zip(s) {
                assert_eq!(block_start(20261224, k, b, n), want, "{k} {b} {n}");
            }
        }
    }
}
