"""Raw frames onto the NYSE calendar. null stays null; nothing is filled with 0."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd

from .config import Layout
from .io_utils import read_raw

PAIR_ANY_AMOUNT_DAYS = 3
PAIR_WINDOW_DAYS = 10
PAIR_AMOUNT_TOLERANCE = 0.25
CORRECTION_MATCH_DAYS = 5
CORRECTION_AMOUNT_TOLERANCE = 0.02  # below the smallest part of a correction (VDIGX 2026: income is 3.6%), so a partial record is a conflict
CORRECTION_PENDING_DAYS = 10  # how far past the source's last row an add may wait; further off is a mistyped date


def date_array(dates) -> np.ndarray:
    return np.array(list(dates), dtype="datetime64[D]")


def carry_asof(dates, observations: pd.Series, max_stale: int) -> pd.DataFrame:
    """For each session, the latest observation dated on or before it.

    stale = sessions since that observation (0 means observed that day). More than max_stale gives NaN, never a guess.
    """
    obs = observations.dropna().sort_index()
    session_days = date_array(dates)
    obs_days = date_array(obs.index)
    values = obs.to_numpy(dtype=float)
    position = np.searchsorted(obs_days, session_days, side="right") - 1
    has_obs = position >= 0
    value = np.full(len(session_days), np.nan)
    stale = np.full(len(session_days), -1, dtype=int)
    value[has_obs] = values[position[has_obs]]
    first_after = np.searchsorted(session_days, obs_days[position[has_obs]], side="right")
    stale[has_obs] = np.arange(len(session_days))[has_obs] - first_after + 1
    value[stale > max_stale] = np.nan
    return pd.DataFrame({"value": value, "stale": stale})


def tbill_daily_returns(dates, discount_rate_pct: pd.Series, max_stale: int = 5, maturity_days: int = 91, basis: int = 360) -> np.ndarray:
    """CONTRACT T-bill: d is the latest value observed through the previous session, never the current one.

    P = 1 - d*91/360, r_t = (1/P)^(calendar days/91) - 1.
    """
    carried = carry_asof(dates, discount_rate_pct, max_stale)["value"].to_numpy()
    days = date_array(dates)
    out = np.full(len(days), np.nan)
    d = carried[:-1] / 100.0
    price = 1.0 - d * maturity_days / basis
    delta = (days[1:] - days[:-1]).astype(int)
    out[1:] = np.power(1.0 / price, delta / maturity_days) - 1.0
    return out


def gold_returns(dates, prices: pd.Series, max_stale: int = 5) -> tuple[np.ndarray, np.ndarray]:
    """Benchmark return on the NYSE calendar and a mask of sessions with no London fix (their return is 0)."""
    carried = carry_asof(dates, prices, max_stale)
    level = carried["value"].to_numpy().copy()
    days = date_array(dates)
    obs = prices.dropna()
    if len(obs):
        # After the source's last row there is no fix to carry, as opposed to a London holiday.
        level[days > np.datetime64(sorted(obs.index)[-1])] = np.nan
    returns = np.full(len(days), np.nan)
    returns[1:] = level[1:] / level[:-1] - 1.0
    stale = (carried["stale"].to_numpy() > 0) & np.isfinite(level)
    return returns, stale


def with_total_returns(raw: pd.DataFrame) -> pd.DataFrame:
    """tr and pr from split-adjusted close and dividends, inside one frame (CONTRACT 3).

    1+tr = (close_t + D_t) / close_{t-1}: the distribution is reinvested at the ex-date close, as a fund reports it.
    adjclose is not an input. Its ratio stays in the frame as adj_return, as a cross-check only.
    """
    df = raw.reset_index(drop=True).copy()
    previous = df["close"].shift(1)
    df["tr_return"] = (df["close"] + df["dividend"] + df["capital_gain"]) / previous - 1.0
    df["pr_return"] = df["close"] / previous - 1.0
    return df


def splits_after(raw: pd.DataFrame, as_of: str | None) -> float:
    """How many of today's shares one share of as_of became. Yahoo's closes and dividends are all on today's share basis."""
    if as_of is None or "split" not in raw:
        return 1.0
    later = raw.loc[(raw["date"] > as_of) & (raw["split"] != 1.0), "split"]
    return float(later.astype(float).prod()) if len(later) else 1.0


def apply_corrections(raw: pd.DataFrame, corrections: list[dict] | None, shares_as_of: str | None = None) -> tuple[pd.DataFrame, list[dict]]:
    """Reviewed registry corrections to Yahoo's dividend record. The raw cache keeps exactly what Yahoo sent.

    Each result carries a status: applied, or one that says the correction no longer fits the source.
    superseded: Yahoo now records the event, so nothing is added. stale or conflict: validation fails until reviewed.
    pending: an add for a day up to CORRECTION_PENDING_DAYS after the source's last row, so nothing is added yet; the run
    that brings the day applies it.
    An amount is per share as of sharesAsOf (the entry's own, else shares_as_of), so a later split converts it (CONTRACT 3).
    """
    df = raw.reset_index(drop=True).copy()
    df["corrected"] = False
    results = []
    if not corrections:
        return df, results
    positions = {day: i for i, day in enumerate(df["date"])}
    days = pd.to_datetime(df["date"])
    for fix in corrections:
        action, day = fix["action"], fix["date"]
        amount = float(fix["amount"]) / splits_after(df, fix.get("sharesAsOf", shares_as_of))
        i = positions.get(day)
        result = {**fix, "status": "applied"}
        ahead = (pd.Timestamp(day) - days.iloc[-1]).days if len(df) else 0
        if action == "add" and 0 < ahead <= CORRECTION_PENDING_DAYS:
            result["status"] = "pending"
            result["statusDetail"] = f"원본이 {df['date'].iloc[-1]}까지라 아직 더하지 않음"
        elif i is None or i == 0:
            result["status"] = "stale"
            result["statusDetail"] = "해당 거래일 행 없음"
        elif action == "remove":
            recorded = float(df.at[i, "dividend"])
            if abs(recorded - amount) > max(1e-4, 0.01 * amount):
                result["status"] = "stale"
                result["statusDetail"] = f"Yahoo 기록 {recorded:.6f}, 삭제 대상 {amount:.6f}"
            else:
                df.at[i, "dividend"] = 0.0
                df.at[i, "corrected"] = True
        else:
            paid = df["dividend"] + df["capital_gain"]
            near = (days - pd.Timestamp(day)).abs() <= pd.Timedelta(days=CORRECTION_MATCH_DAYS)
            recorded = paid[near & (paid > 0) & ~df["corrected"]]
            if recorded.empty:
                df.at[i, "dividend"] = amount
                df.at[i, "corrected"] = True
            elif (abs(recorded - amount) <= max(1e-3, CORRECTION_AMOUNT_TOLERANCE * amount)).any():
                result["status"] = "superseded"
                result["statusDetail"] = "Yahoo가 이제 이 분배를 기록함. 정정 항목을 지울 것"
            else:
                result["status"] = "conflict"
                result["statusDetail"] = f"근처 Yahoo 기록 {recorded.round(6).tolist()}, 정정액 {amount:.6f}"
        results.append(result)
    return df, results


def pair_distributions(record: pd.DataFrame, issuer: pd.DataFrame) -> dict[int, int]:
    """One-to-one pairs of issuer-published distributions and recorded events: issuer row position -> record row position.

    An event within PAIR_WINDOW_DAYS of an issuer distribution can be the same distribution: Yahoo sometimes
    dates an event late. Closer candidates pair first: within PAIR_ANY_AMOUNT_DAYS whatever the amount, then within the
    wide window an amount within PAIR_AMOUNT_TOLERANCE, then any amount, each nearest first. Each side pairs once,
    so one event never stands for two issuer distributions, and an event far off in amount but still unpaired counts as
    the same distribution (a wrong amount, not a second payment). The supplement and the issuer check both pair here.
    An issuer distribution after the record's last row pairs with nothing: Yahoo dates late, not early, so letting it
    take an event would leave that event's own distribution to be supplemented on top of it.
    """
    rows = record.reset_index(drop=True)
    last = rows["date"].iloc[-1] if len(rows) else ""
    paid = (rows["dividend"] + rows["capital_gain"]).to_numpy(dtype=float)
    events = np.flatnonzero(paid > 0)
    days = pd.to_datetime(rows["date"]).to_numpy()[events]
    candidates = []
    for k, (date, amount) in enumerate(zip(issuer["date"], issuer["amount"])):
        if date > last:
            continue
        distance = np.abs((days - np.datetime64(pd.Timestamp(date))) // np.timedelta64(1, "D"))
        gap = np.abs(paid[events] - amount)
        for j in np.flatnonzero(distance <= PAIR_WINDOW_DAYS):
            tier = 0 if distance[j] <= PAIR_ANY_AMOUNT_DAYS else 1 if gap[j] <= PAIR_AMOUNT_TOLERANCE * amount else 2
            candidates.append((tier, int(distance[j]), float(gap[j]), k, int(events[j])))
    pairs: dict[int, int] = {}
    taken: set[int] = set()
    for _, _, _, k, i in sorted(candidates):
        if k not in pairs and i not in taken:
            pairs[k] = i
            taken.add(i)
    return pairs


def apply_supplement(raw: pd.DataFrame, supplement: pd.DataFrame | None) -> tuple[pd.DataFrame, list[dict]]:
    """Add issuer-published distributions that pair with no Yahoo event (pair_distributions). The raw cache stays exactly as Yahoo sent it."""
    df = raw.reset_index(drop=True).copy()
    df["supplemented"] = False
    if supplement is None or supplement.empty:
        return df, []
    pairs = pair_distributions(df, supplement)
    positions = {day: i for i, day in enumerate(df["date"])}
    applied = []
    for k, (date, amount) in enumerate(zip(supplement["date"], supplement["amount"])):
        i = positions.get(date)
        # Nearest pairs first, so an event on an issuer date pairs with that date. Only a second issuer row on the same
        # date finds the day taken, by Yahoo or by the first one filled here: it is not added on top, and the check fails it.
        if k in pairs or i is None or i == 0 or df.at[i, "dividend"] + df.at[i, "capital_gain"] > 0:
            continue
        df.at[i, "dividend"] = amount
        df.at[i, "supplemented"] = True
        applied.append({"date": date, "amount": float(amount)})
    return df, applied


def align_etf(raw: pd.DataFrame, dates) -> pd.DataFrame:
    """Calendar-aligned tr, pr and distribution yield. A missing session gives NaN there and on the next session.

    Each is built from per-row return ratios, so no adjclose level from different fetches is ever spliced.
    """
    frame = raw.set_index("date")
    index = pd.Index(list(dates))

    def on_calendar(column: str) -> pd.Series:
        # Only the first row may lack a return. An inner NaN stays NaN and takes the next session with it.
        growth = 1.0 + frame[column]
        growth.iloc[0] = 1.0
        level = growth.cumprod().reindex(index)
        return level / level.shift(1) - 1.0

    out = pd.DataFrame({"tr": on_calendar("tr_return"), "pr": on_calendar("pr_return")}, index=index)
    event = (frame["dividend"] + frame["capital_gain"]).reindex(index).fillna(0.0) > 0
    out["event"] = event
    out["y"] = np.where(event, (1.0 + out["tr"]) / (1.0 + out["pr"]) - 1.0, np.nan)
    out["supplemented"] = frame["supplemented"].reindex(index).fillna(False).astype(bool) if "supplemented" in frame else False
    return out


@dataclass
class Bundle:
    """Everything the chain builder needs, rebuilt from the raw cache and sources_used.json."""

    registry: dict
    dates: list[str]
    used: dict
    raw: dict[str, pd.DataFrame] = field(default_factory=dict)
    etf: dict[str, pd.DataFrame] = field(default_factory=dict)
    supplements: dict[str, list[dict]] = field(default_factory=dict)
    corrections: dict[str, list[dict]] = field(default_factory=dict)
    scalars: dict[str, pd.Series] = field(default_factory=dict)
    tbill: np.ndarray | None = None
    gold: np.ndarray | None = None
    gold_stale: np.ndarray | None = None
    gold_base_fix: str | None = None
    fx: np.ndarray | None = None
    cpi_months: list[str] = field(default_factory=list)
    cpi_values: list[float] = field(default_factory=list)

    def primary(self, series_id: str) -> list[dict]:
        return [e for e in self.used["series"].get(series_id, []) if e["role"] == "primary"]

    def source_id(self, series_id: str) -> str:
        return "+".join(e["sourceId"] for e in self.primary(series_id))

    def source_label(self, series_id: str) -> str:
        """Each source with the observations actually used: the first is the one in force on the first date, even if older."""
        first = self.registry["firstDate"]
        cfg = self.registry["series"].get(series_id, {})
        # A chain that needs a source only through some date (the gold mirror) did not use the rest of it.
        through = cfg.get("requiredThrough", "9999-12-31")
        observed = self.scalars[series_id].dropna().sort_index().index
        monthly = cfg.get("kind") == "cpi"
        parts = []
        for entry in self.primary(series_id):
            days = [str(d) for d in observed if entry["usedFirst"] <= d <= entry["usedLast"] and d <= through]
            days = [d for d in days if d >= first[:7] + "-01"] if monthly else days
            before = [d for d in days if d <= first]
            start = before[-1] if before else days[0] if days else entry["usedFirst"]
            end = days[-1] if days else entry["usedLast"]
            parts.append(f"{entry['label']} ({start[:7]}~{end[:7]})" if monthly else f"{entry['label']} ({start}~{end})")
        return ", ".join(parts)

    def max_carry(self, series_id: str) -> int:
        """Sessions a value may be carried. A fallback source with known holes can widen it, and says so in the registry."""
        default = self.registry["maxCarrySessions"]
        return max([default] + [e["maxCarrySessions"] for e in self.primary(series_id) if "maxCarrySessions" in e])


def read_used(layout: Layout) -> dict:
    return json.loads((layout.normalized_dir / "sources_used.json").read_text(encoding="utf-8"))


def _read_series_raw(layout: Layout, entry: dict) -> pd.DataFrame:
    stored = read_raw(layout.raw_dir, entry["sourceKey"], entry["symbol"])
    if stored is None:
        raise FileNotFoundError(f"원본 캐시 없음: {entry['sourceId']}")
    return stored[0]


def align_rows(rows: pd.DataFrame, spec: dict) -> pd.DataFrame:
    """A source whose dates run behind its reference carries each value on an earlier date (registry dateShiftRows).

    The raw cache keeps the source's own dates. The newest row keeps a date and the oldest value falls off.
    """
    shift = int(spec.get("dateShiftRows", 0))
    if not shift or rows.empty:
        return rows
    moved = rows.assign(date=rows["date"].shift(shift))
    return moved.dropna(subset=["date"]).reset_index(drop=True)


def stitch_scalar(layout: Layout, entries: list[dict]) -> pd.Series:
    parts = []
    for entry in entries:
        df = align_rows(_read_series_raw(layout, entry), entry)
        parts.append(df[(df["date"] >= entry["usedFirst"]) & (df["date"] <= entry["usedLast"])].set_index("date")["value"])
    return pd.concat(parts).sort_index().astype(float)


def choose_calendar(spy_raw: pd.DataFrame, others: dict[str, pd.DataFrame], first_date: str) -> tuple[list[str], str]:
    """SPY sessions from first_date, ending on the last session every actual series has reported."""
    dates = [d for d in spy_raw["date"] if d >= first_date]
    common_last = min([dates[-1]] + [str(df["date"].max()) for df in others.values()])
    trimmed = [d for d in dates if d <= common_last]
    note = "" if common_last == dates[-1] else f"{dates[-1]} 자료가 일부 종목에 없어 {common_last}까지만 사용"
    return trimmed, note


def build_bundle(layout: Layout, registry: dict, used: dict) -> tuple[Bundle, str]:
    series_cfg = registry["series"]
    raw_frames: dict[str, pd.DataFrame] = {}
    supplements: dict[str, list[dict]] = {}
    corrections: dict[str, list[dict]] = {}
    for series_id, cfg in series_cfg.items():
        if cfg["kind"] != "etf":
            continue
        entries = used["series"].get(series_id, [])
        primary = [e for e in entries if e["role"] == "primary"]
        if not primary:
            raise FileNotFoundError(f"{series_id}: 사용 가능한 원본 없음")
        supplement_entry = next((e for e in entries if e["role"] == "supplement"), None)
        supplement = _read_series_raw(layout, supplement_entry) if supplement_entry else None
        corrected, corrections[series_id] = apply_corrections(_read_series_raw(layout, primary[0]), cfg.get("distributionCorrections"), registry.get("sharesAsOf"))
        supplemented, supplements[series_id] = apply_supplement(corrected, supplement)
        raw_frames[series_id] = with_total_returns(supplemented)
    spy = raw_frames["SPY"]
    dates, note = choose_calendar(spy, {k: v for k, v in raw_frames.items() if k != "SPY"}, registry["firstDate"])
    bundle = Bundle(registry=registry, dates=dates, used=used, raw=raw_frames, supplements=supplements, corrections=corrections)
    bundle.etf = {series_id: align_etf(frame, dates) for series_id, frame in raw_frames.items()}

    max_carry = registry["maxCarrySessions"]
    rate = stitch_scalar(layout, bundle.primary("TBILL3M"))
    bundle.scalars["TBILL3M"] = rate
    params = registry["parameters"]["tbill"]
    bundle.tbill = tbill_daily_returns(dates, rate, bundle.max_carry("TBILL3M"), params["maturityDays"], params["dayCountBasis"])
    gold = stitch_scalar(layout, bundle.primary("GOLD"))
    bundle.scalars["GOLD"] = gold
    bundle.gold, bundle.gold_stale = gold_returns(dates, gold, max_carry)
    # The first return starts from the last fix on or before the first session, which can predate the calendar.
    fixes = gold.dropna().index
    bundle.gold_base_fix = str(max(fixes[fixes <= dates[0]])) if (fixes <= dates[0]).any() else None
    fx = stitch_scalar(layout, bundle.primary("USDKRW"))
    bundle.scalars["USDKRW"] = fx
    bundle.fx = carry_asof(dates, fx, max_carry)["value"].to_numpy()
    cpi = stitch_scalar(layout, bundle.primary("CPI"))
    bundle.scalars["CPI"] = cpi
    cpi = cpi[cpi.index >= registry["firstDate"][:7] + "-01"]
    bundle.cpi_months = [d[:7] for d in cpi.index]
    bundle.cpi_values = [float(v) for v in cpi]
    return bundle, note


def write_normalized(directory: Path, frames: dict[str, pd.DataFrame]) -> None:
    from .io_utils import atomic_write_parquet

    for name, frame in frames.items():
        atomic_write_parquet(Path(directory) / f"{name}.parquet", frame)
