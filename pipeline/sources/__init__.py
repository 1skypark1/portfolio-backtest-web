"""Adapter lookup. The registry names adapters by key and orders them by priority."""
from __future__ import annotations

from .base import FetchResult, SourceAdapter, SourceError
from .fred import FredAdapter
from .other import BlsAdapter, FedH10Adapter, GoldMirrorAdapter, ISharesDistributionsAdapter, MonthlyGoldCsvAdapter
from .yahoo import YahooChartAdapter, YahooValueAdapter

__all__ = ["FetchResult", "SourceAdapter", "SourceError", "default_adapters"]


def default_adapters() -> dict[str, SourceAdapter]:
    return {
        "yahoo": YahooChartAdapter(),
        "yahoo_value": YahooValueAdapter(),
        "fred": FredAdapter(),
        "gold_mirror": GoldMirrorAdapter(),
        "fed_h10": FedH10Adapter(),
        "bls": BlsAdapter(),
        "ishares_distributions": ISharesDistributionsAdapter(),
        "monthly_gold_csv": MonthlyGoldCsvAdapter(),
    }
