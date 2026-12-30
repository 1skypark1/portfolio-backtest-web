"""An offline market. Fake adapters behave like the real ones, including Yahoo rescaling adjclose on each dividend."""
from __future__ import annotations

import datetime as dt
import json
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from pipeline.config import PROJECT_ROOT, Layout
from pipeline.market import load_market_config
from pipeline.nyse_calendar import sessions
from pipeline.run import run_update
from pipeline.sources.base import FetchResult, SourceAdapter, SourceError, clip_dates

@pytest.fixture
def update_cli_calls(monkeypatch):
    import scripts.update_data as script

    seen = []

    def update(mode, accept_restatement, init_baseline):
        seen.append((mode, accept_restatement, init_baseline))
        return 0

    monkeypatch.setattr(script, "run_update", update)
    return seen


@pytest.fixture(autouse=True)
def no_fred_key(monkeypatch):
    """Tests never read the owner's FRED key (env or Keychain): without one the adapter takes the fredgraph.csv path."""
    monkeypatch.setattr("pipeline.sources.fred.read_api_key", lambda: None)


# 22:00 UTC is 17:00 in New York in winter, after the close.
NOW = dt.datetime(2021, 2, 1, 22, 0, tzinfo=dt.timezone.utc)
LAST = "2021-02-01"
FETCH_START = "1999-11-01"
FIRST_BAR = {
    "SPY": FETCH_START, "QQQ": FETCH_START, "VDIGX": FETCH_START, "VOO": "2010-09-09", "QQQM": "2020-10-13",
    "QLD": "2006-06-21", "SCHD": "2011-10-20", "DVY": "2003-11-07", "GLD": "2004-11-18", "GLDM": "2018-06-26", "SGOV": "2020-06-01",
}
# Different price scales on purpose: a splice by level would show up as an enormous return.
START_PRICE = {"SPY": 140.0, "QQQ": 90.0, "VDIGX": 25.0, "VOO": 9000.0, "QQQM": 120.0, "QLD": 3.0, "SCHD": 25.0, "DVY": 50.0, "GLD": 44.0, "GLDM": 13.0, "SGOV": 100.0}
VOLATILITY = {"SGOV": 0.00001, "QLD": 0.02}
NO_DIVIDENDS = {"GLD", "GLDM"}
ALL_DATES = sessions(FETCH_START, "2021-03-31")


class FakeMarket:
    """Deterministic prices through the end of March 2021; `last_bar` is how far the market has traded."""

    def __init__(self, last_bar: str = LAST):
        self.last_bar = last_bar
        self.frames = {symbol: self._make(symbol) for symbol in FIRST_BAR}
        self.broken: set[str] = set()
        self.calls: list[tuple[str, str, str]] = []

    def _make(self, symbol: str) -> pd.DataFrame:
        seed = sum(ord(c) * (i + 1) for i, c in enumerate(symbol))
        rng = np.random.default_rng(seed)
        dates = [d for d in ALL_DATES if d >= FIRST_BAR[symbol]]
        vol = VOLATILITY.get(symbol, 0.01)
        drift = 0.00015 if symbol == "SGOV" else 0.0003
        moves = rng.normal(drift, vol, len(dates))
        # Exchange-style tick sizes make some days truly flat, which the tests rely on.
        close = np.round(START_PRICE[symbol] * np.cumprod(1 + moves), 2)
        frame = pd.DataFrame({"date": dates, "close": close, "dividend": 0.0, "capital_gain": 0.0, "split": 1.0})
        if symbol not in NO_DIVIDENDS:
            months = set(range(1, 13)) if symbol == "SGOV" else {3, 6, 9, 12}
            seen = set()
            for i, day in enumerate(dates):
                key = day[:7]
                if i > 0 and int(day[5:7]) in months and int(day[8:]) >= 1 and key not in seen:
                    seen.add(key)
                    frame.at[i, "dividend"] = round(float(close[i - 1]) * (0.002 if symbol == "SGOV" else 0.005), 4)
            if symbol == "SGOV":
                # The ex-day price falls by the dividend, as it would in the market.
                level = frame["close"].to_numpy().copy()
                drop = np.cumsum(frame["dividend"].to_numpy())
                frame["close"] = np.round(level - drop, 2)
        if symbol == "QLD":
            frame.loc[frame["date"] == "2012-05-11", "split"] = 2.0
        return frame

    def bars(self, symbol: str, start: str, end: str) -> pd.DataFrame:
        self.calls.append((symbol, start, end))
        if symbol in self.broken:
            raise SourceError(f"{symbol}: simulated outage")
        frame = self.frames[symbol]
        known = frame[frame["date"] <= self.last_bar].reset_index(drop=True)
        # adjclose level as of today's knowledge: the whole history rescales when a new dividend appears.
        prev = known["close"].shift(1)
        step = (1 - known["dividend"] / prev).fillna(1.0).to_numpy()
        factor = np.cumprod(step[::-1])[::-1]
        factor = np.append(factor[1:], 1.0)
        known = known.assign(adjclose=known["close"] * factor)
        window = known[(known["date"] >= start) & (known["date"] <= max(end, self.last_bar))].reset_index(drop=True)
        window["adj_return"] = window["adjclose"] / window["adjclose"].shift(1) - 1
        window["pr_return"] = window["close"] / window["close"].shift(1) - 1
        return window


class FakeYahoo(SourceAdapter):
    source_id = "yahoo"
    label = "Yahoo Finance"
    license = "test"

    def __init__(self, market: FakeMarket):
        self.market = market

    def url_for(self, spec):
        return f"fake://yahoo/{spec['symbol']}"

    def fetch(self, spec, start, end):
        # Like the real API this can return a bar for a session still in progress; the pipeline must drop it.
        return FetchResult(self.market.bars(spec["symbol"], start, end), self.url_for(spec), "fake")


class FakeValues(SourceAdapter):
    """Value series keyed by symbol. broken symbols raise, like a blocked or timed-out source."""

    license = "test"

    def __init__(self, source_id: str, label: str, market: FakeMarket, values: dict[str, pd.DataFrame]):
        self.source_id, self.label, self.market, self.values = source_id, label, market, values

    def url_for(self, spec):
        return f"fake://{self.source_id}/{spec['symbol']}"

    def fetch(self, spec, start, end):
        symbol = spec["symbol"]
        if symbol in self.market.broken:
            raise SourceError(f"{symbol}: simulated outage")
        frame = clip_dates(self.values[symbol], start, end)
        if frame.empty:
            raise SourceError(f"{symbol}: no rows")
        return FetchResult(frame, self.url_for(spec), "fake")


def _scalar_frames() -> dict[str, pd.DataFrame]:
    days = sessions("1999-11-01", "2021-03-31")
    rng = np.random.default_rng(7)
    rate = np.round(np.clip(3 + np.cumsum(rng.normal(0, 0.02, len(days))), 0.05, 7), 2)
    dtb3 = pd.DataFrame({"date": days, "value": rate})
    fx = pd.DataFrame({"date": days, "value": np.round(1150 * np.cumprod(1 + rng.normal(0, 0.003, len(days))), 2)})
    gold_price = np.round(290 * np.cumprod(1 + rng.normal(0.0002, 0.005, len(days))), 2)
    gold = pd.DataFrame({"date": days, "value": gold_price})
    # No fix on 2000-01-03, like the real mirror, plus a two-day London gap.
    mirror = gold[~gold["date"].isin(["1999-12-31", "2000-01-03", "2002-06-03", "2002-06-04"])].reset_index(drop=True)
    gc = gold[gold["date"] >= "2000-08-30"].reset_index(drop=True)
    months = pd.period_range("1999-11", "2021-01", freq="M")
    cpi = pd.DataFrame({"date": [f"{m}-01" for m in months], "value": np.round(170 * 1.002 ** np.arange(len(months)), 3)})
    monthly = gold.assign(month=gold["date"].str[:7]).groupby("month", as_index=False)["value"].mean()
    monthly_gold = pd.DataFrame({"date": monthly["month"] + "-01", "value": monthly["value"]})
    # Like the real series, Yahoo's value for a day shows up on the next row against DEXKOUS.
    krw = pd.DataFrame({"date": fx["date"].iloc[1:].to_numpy(), "value": fx["value"].iloc[:-1].to_numpy()})
    # Treasury yields for the market stage's 금리 자산 (percent levels, two decimals like FRED, steps far below the bp limits).
    yields = {f"DGS{y}": pd.DataFrame({"date": days, "value": np.round(np.clip(base + np.cumsum(rng.normal(0, 0.02, len(days))), 0.2, 8), 2)}) for y, base in ((2, 2.0), (5, 2.6), (10, 3.0), (30, 3.4))}
    return {**yields, "dtb3": dtb3, "fx": fx, "krw": krw, "mirror": mirror, "gc": gc, "cpi": cpi, "monthly_gold": monthly_gold}


STOCK_SYMBOLS = ("AAPL", "MSFT", "NVDA", "GOOGL", "AMZN", "META", "TSLA", "BRK-B")


STOCK_IDS = [*STOCK_SYMBOLS[:-1], "BRKB"]  # an id has no hyphen (CONTRACT 9.2)


def _market_only_frames() -> dict[str, pd.DataFrame]:
    """Closes for the symbols only the market stage fetches (CONTRACT 9.2 `fetch`). Bitcoin trades on weekends, like the real one."""
    rng = np.random.default_rng(11)
    days = sessions("1999-11-01", "2021-03-31")
    every_day = [d.strftime("%Y-%m-%d") for d in pd.date_range("2014-09-17", "2021-03-31")]
    frames = {}
    for symbol, start, base, dates in (*((symbol, "1999-11-01", 100.0, days) for symbol in STOCK_SYMBOLS), ("^KS11", "1999-11-01", 1000.0, days), ("^KQ11", "2000-10-16", 700.0, days), ("SI=F", "2000-08-30", 5.0, days), ("DX-Y.NYB", "1999-11-01", 90.0, days), ("BTC-USD", "2014-09-17", 400.0, every_day)):
        kept = [d for d in dates if d >= start]
        frames[symbol] = pd.DataFrame({"date": kept, "value": np.round(base * np.cumprod(1 + rng.normal(0, 0.003, len(kept))), 2)})
    return frames


def fake_adapters(market: FakeMarket) -> dict[str, SourceAdapter]:
    s = _scalar_frames()
    dividends = {
        symbol: market.frames[symbol].loc[market.frames[symbol]["dividend"] > 0, ["date", "dividend"]].rename(columns={"dividend": "amount"})
        for symbol in ("SGOV", "DVY")
    }
    fred = FakeValues("fred", "FRED", market, {"DTB3": s["dtb3"], "DEXKOUS": s["fx"], "CPIAUCSL": s["cpi"], **{k: v for k, v in s.items() if k.startswith("DGS")}})
    fred.full_payload = True  # like the real fredgraph.csv, the whole series every time
    return {
        "yahoo": FakeYahoo(market),
        "yahoo_value": FakeValues("yahoo", "Yahoo Finance", market, {"^IRX": s["dtb3"], "KRW=X": s["krw"], "GC=F": s["gc"], **_market_only_frames()}),
        "fred": fred,
        "gold_mirror": FakeValues("lbma_mirror", "금 미러", market, {"lbma_gold_daily": s["mirror"]}),
        "fed_h10": FakeValues("fed_h10", "H.10", market, {"dat00_ko": s["fx"][s["fx"]["date"] <= "2011-06-10"].reset_index(drop=True)}),
        "bls": FakeValues("bls", "BLS", market, {"CUUR0000SA0": s["cpi"]}),
        "ishares_distributions": FakeValues("ishares", "iShares", market, dividends),
        "monthly_gold_csv": FakeValues("datasets_gold", "월간 금값", market, {"datasets_gold_monthly": s["monthly_gold"]}),
    }


def fake_market_registry() -> dict:
    """The real registry without what was reviewed against real prices: those dates mean nothing in the fake market."""
    registry = json.loads((PROJECT_ROOT / "data" / "registry" / "assets.json").read_text(encoding="utf-8"))
    registry["peerChecks"] = []  # fake series are independent, so any two of them differ by a lot
    for cfg in registry["series"].values():
        for key in ("distributionCorrections", "reviewedLargeReturns", "distributionGapExceptions", "indexCrossCheck"):
            cfg.pop(key, None)
        if cfg["kind"] == "etf":
            cfg["externalCheckWaiver"] = "fake market"
            cfg["maxFlatCloseStreak"] = 1000  # penny-rounded random walks sit still far longer than real closes
    registry["series"]["VDIGX"]["distributionCadence"] = {"steps": [{"from": 2000, "perYear": 4}]}
    return registry


def new_project(path: Path, registry: dict | None = None) -> Layout:
    layout = Layout(path)
    layout.registry_path.parent.mkdir(parents=True, exist_ok=True)
    layout.registry_path.write_text(json.dumps(registry or fake_market_registry(), ensure_ascii=False), encoding="utf-8")
    # The market list is part of the project, not of the fake market: the real one is what the update reads.
    layout.market_config_path.write_text((PROJECT_ROOT / "data" / "registry" / "market.json").read_text(encoding="utf-8"), encoding="utf-8")
    # Issuer figures are about real prices, so the fake market has none to be compared with.
    layout.verification_dir.mkdir(parents=True, exist_ok=True)
    for name in ("published_returns.json", "filed_distributions.json"):
        (layout.verification_dir / name).write_text('{"assets": {}}', encoding="utf-8")
    return layout


def hash_tree(*roots: Path) -> dict[str, bytes]:
    out = {}
    for root in roots:
        if root.exists():
            for path in sorted(root.rglob("*")):
                if path.is_file():
                    out[str(path)] = path.read_bytes()
    return out


def shipped_market_config():
    return load_market_config(PROJECT_ROOT / "data" / "registry" / "market.json")


def by_id(doc):
    return {a["id"]: a for a in doc["assets"]}


def backtest_outputs(layout):
    """Everything the backtest stage owns that does not carry a wall-clock time."""
    out = {str(Path(path).relative_to(layout.root)): data for path, data in hash_tree(layout.normalized_dir, layout.raw_dir).items()}
    for name in ("dataset.json", "manifest.json"):
        out[name] = (layout.public_data_dir / name).read_bytes()
    return out


def edit_dataset(layout, change):
    path = layout.public_data_dir / "dataset.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    change(data)
    path.write_text(json.dumps(data), encoding="utf-8")


def read_json(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def built(tmp_path_factory):
    """One successful full build, for read-only tests."""
    root = tmp_path_factory.mktemp("built")
    layout = new_project(root)
    market = FakeMarket()
    code = run_update("full", root=root, adapters=fake_adapters(market), now=NOW, log=lambda *_: None, init_baseline=True)
    assert code == 0, read_json(layout.reports_dir / "last_run.json")
    return layout


@pytest.fixture
def project(built, tmp_path):
    """A private, writable copy of the built project."""
    target = tmp_path / "project"
    shutil.copytree(built.root, target)
    return Layout(target)


@pytest.fixture(scope="session")
def dataset(built):
    return read_json(built.public_data_dir / "dataset.json")


@pytest.fixture(scope="session")
def manifest(built):
    return read_json(built.public_data_dir / "manifest.json")
