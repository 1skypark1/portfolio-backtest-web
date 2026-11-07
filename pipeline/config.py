"""Paths and registry loading."""
from __future__ import annotations

import datetime as dt
import json
from dataclasses import dataclass
from pathlib import Path

from .nyse_calendar import is_session

PROJECT_ROOT = Path(__file__).resolve().parents[1]
KINDS_WITH_LEVEL = {"series", "qld_synthetic", "tbill"}
DATA_LEVELS = {"ACTUAL_ETF", "OFFICIAL_INDEX", "BACKTESTED_INDEX", "PROXY_ASSET", "SYNTHETIC"}
# CONTRACT 2 fixes these. The registry exposes them, but changing one there is a contract change, not a tweak.
CONTRACT_PARAMETERS = {
    "qldSynthetic": {"leverage": 2, "underlying": "QQQ", "underlyingSpreadPctPerYear": 0.20, "financingMultiple": 1, "expensePctPerYear": 0.95, "tradingDaysPerYear": 252},
    "goldSpot": {"feePctPerYear": 0.40, "tradingDaysPerYear": 252},
    "tbill": {"maturityDays": 91, "dayCountBasis": 360},
}
CORRECTION_ACTIONS = {"add", "remove"}


@dataclass(frozen=True)
class Layout:
    """The project tree, rooted either at the project or at a staging directory."""

    root: Path

    @property
    def registry_path(self) -> Path:
        return self.root / "data" / "registry" / "assets.json"

    @property
    def market_config_path(self) -> Path:
        return self.root / "data" / "registry" / "market.json"

    @property
    def market_raw_dir(self) -> Path:
        return self.root / "data" / "market_raw"

    @property
    def market_path(self) -> Path:
        return self.public_data_dir / "market.json"

    @property
    def market_run_path(self) -> Path:
        return self.reports_dir / "market_run.json"

    @property
    def raw_dir(self) -> Path:
        return self.root / "data" / "raw"

    @property
    def normalized_dir(self) -> Path:
        return self.root / "data" / "normalized"

    @property
    def state_path(self) -> Path:
        return self.root / "data" / "state" / "update_state.json"

    @property
    def reports_dir(self) -> Path:
        return self.root / "data" / "reports"

    @property
    def public_data_dir(self) -> Path:
        return self.root / "public" / "data"

    @property
    def staging_dir(self) -> Path:
        return self.root / "data" / ".staging"

    @property
    def verification_dir(self) -> Path:
        return self.root / "data" / "verification"

    @property
    def lock_path(self) -> Path:
        return self.root / "data" / ".update.lock"

    @property
    def promote_journal_path(self) -> Path:
        return self.root / "data" / ".promote_journal.json"

    @property
    def history_baseline_path(self) -> Path:
        return self.normalized_dir / "history_baseline.parquet"

    @property
    def history_baseline_cpi_path(self) -> Path:
        return self.normalized_dir / "history_baseline_cpi.parquet"


class RegistryError(ValueError):
    pass


def load_registry(path: Path) -> dict:
    registry = json.loads(Path(path).read_text(encoding="utf-8"))
    check_registry(registry)
    return registry


def _session_or_raise(owner: str, field: str, day: str) -> None:
    try:
        parsed = dt.date.fromisoformat(day)
    except (TypeError, ValueError) as exc:
        raise RegistryError(f"{owner}: {field} {day!r}는 YYYY-MM-DD 날짜가 아님") from exc
    if not is_session(parsed):
        raise RegistryError(f"{owner}: {field} {day}는 NYSE 거래일이 아님")


def _check_series(series_id: str, cfg: dict) -> None:
    if cfg["kind"] != "etf":
        return
    for required in ("maxAbsDailyReturn", "maxFlatCloseStreak"):
        if required not in cfg:
            raise RegistryError(f"{series_id}: etf 시계열에는 {required}이 필요함")
    for fix in cfg.get("distributionCorrections", []):
        if fix.get("action") not in CORRECTION_ACTIONS:
            raise RegistryError(f"{series_id}: 분배 정정 action은 {sorted(CORRECTION_ACTIONS)} 중 하나여야 함: {fix}")
        missing = {"date", "amount", "source", "basis"} - fix.keys()
        if missing:
            raise RegistryError(f"{series_id}: 분배 정정 필드 누락 {sorted(missing)}: {fix}")
        _session_or_raise(series_id, "분배 정정 날짜", fix["date"])
    for day in cfg.get("reviewedLargeReturns", {}):
        _session_or_raise(series_id, "reviewedLargeReturns", day)
    for day in cfg.get("flatCloseExceptions", {}):
        _session_or_raise(series_id, "flatCloseExceptions", day)


def _check_reviewed_restatements(registry: dict) -> None:
    """Each entry acknowledges one value on one date, so the same date changing again still needs a person."""
    for column, entries in registry.get("reviewedRestatements", {}).items():
        for day, entry in entries.items():
            missing = {"value", "reason"} - entry.keys()
            if missing:
                raise RegistryError(f"reviewedRestatements.{column}.{day}: 필드 누락 {sorted(missing)}")


def _check_external_references(registry: dict) -> None:
    """A selectable product needs something outside its own feed to disagree with, or a written reason why not (CONTRACT 7)."""
    series = registry["series"]
    compared = {c["series"] for c in registry.get("peerChecks", [])} | {c["peer"] for c in registry.get("peerChecks", [])}
    for asset_id, asset in registry["assets"].items():
        if not asset.get("selectable"):
            continue
        for segment in asset["chain"]:
            series_id = segment.get("series")
            if series_id is None or series[series_id]["kind"] != "etf":
                continue
            cfg = series[series_id]
            if series_id not in compared and "indexCrossCheck" not in cfg and not cfg.get("externalCheckWaiver"):
                raise RegistryError(f"{asset_id}: {series_id}에 peerChecks·indexCrossCheck가 없음. 외부 대조를 추가하거나 사유를 externalCheckWaiver에 적을 것")


def check_registry(registry: dict) -> None:
    """Reject a registry that the chain builder could not honour, with a message instead of a KeyError later."""
    required = {"ticker", "nameKo", "displayName", "index", "productType", "provider", "expenseRatioPct",
                "expenseRatio", "inceptionDate", "actualFrom", "selectable", "chain"}
    series = registry["series"]
    parameters = registry.get("parameters", {})
    for group, pinned in CONTRACT_PARAMETERS.items():
        for key, value in pinned.items():
            if parameters.get(group, {}).get(key) != value:
                raise RegistryError(f"parameters.{group}.{key} = {parameters.get(group, {}).get(key)!r}, 계약 고정값 {value!r} (CONTRACT 2를 먼저 고칠 것)")
    for key in ("sharesAsOf", "historySettleSessions"):
        if key not in registry:
            raise RegistryError(f"레지스트리에 {key}가 필요함")
    for series_id, cfg in series.items():
        _check_series(series_id, cfg)
    _check_reviewed_restatements(registry)
    for asset_id, asset in registry["assets"].items():
        missing = required - asset.keys()
        if missing:
            raise RegistryError(f"{asset_id}: 필드 누락 {sorted(missing)}")
        _session_or_raise(asset_id, "actualFrom", asset["actualFrom"])
        chain = asset["chain"]
        if not chain:
            raise RegistryError(f"{asset_id}: chain이 비어 있음")
        if chain[-1].get("end") is not None:
            raise RegistryError(f"{asset_id}: 마지막 세그먼트는 end를 두지 않는다")
        ends = [seg["end"] for seg in chain[:-1] if "end" in seg]
        if len(ends) != len(chain) - 1 or ends != sorted(set(ends)):
            raise RegistryError(f"{asset_id}: 세그먼트 end는 오름차순이어야 함")
        for end in ends:
            _session_or_raise(asset_id, "세그먼트 end", end)
        # A fund's own record can be split for disclosure (VDIGX before and after its mandate change) without a proxy.
        substitutes = [seg["end"] for seg in chain[:-1] if seg.get("level") != "ACTUAL_ETF"]
        if substitutes and substitutes[-1] != asset["actualFrom"]:
            raise RegistryError(f"{asset_id}: 대체 세그먼트의 end는 actualFrom과 같아야 함")
        if "dataFrom" in asset:
            _session_or_raise(asset_id, "dataFrom", asset["dataFrom"])
        for seg in chain:
            kind = seg["kind"]
            if kind == "series" and seg["series"] not in series:
                raise RegistryError(f"{asset_id}: 등록되지 않은 시계열 {seg['series']}")
            if kind in KINDS_WITH_LEVEL and seg.get("level") not in DATA_LEVELS:
                raise RegistryError(f"{asset_id}: 잘못된 level {seg.get('level')}")
            if kind not in KINDS_WITH_LEVEL | {"gold_spot"}:
                raise RegistryError(f"{asset_id}: 알 수 없는 세그먼트 종류 {kind}")
    _check_external_references(registry)
