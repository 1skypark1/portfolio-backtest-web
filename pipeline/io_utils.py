"""Atomic writes (temp file, then os.replace) and the raw cache format."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path

import pandas as pd


def _temp_beside(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    os.close(fd)
    os.chmod(name, 0o644)
    return Path(name)


def atomic_write_bytes(path: Path, data: bytes) -> None:
    tmp = _temp_beside(path)
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def atomic_write_json(path: Path, obj, indent: int | None = 2) -> None:
    text = json.dumps(obj, ensure_ascii=False, indent=indent, allow_nan=False)
    atomic_write_bytes(path, text.encode("utf-8"))


def atomic_write_parquet(path: Path, df: pd.DataFrame) -> None:
    tmp = _temp_beside(path)
    try:
        df.to_parquet(tmp, index=False)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def sha256_file(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def safe_id(symbol: str) -> str:
    """File name for a symbol: ^IRX -> IRX, KRW=X -> KRW_X, GC=F -> GC_F."""
    return symbol.replace("^", "").replace("=", "_")


def raw_paths(raw_dir: Path, source_id: str, symbol: str) -> tuple[Path, Path]:
    stem = safe_id(symbol)
    folder = Path(raw_dir) / source_id
    return folder / f"{stem}.parquet", folder / f"{stem}.meta.json"


def write_raw(raw_dir: Path, source_id: str, symbol: str, df: pd.DataFrame, meta: dict) -> dict:
    """Store a raw frame with retrievedAt, URL, rows, sha256 and the processing note."""
    data_path, meta_path = raw_paths(raw_dir, source_id, symbol)
    atomic_write_parquet(data_path, df)
    full = dict(meta)
    full.update(
        rows=int(len(df)),
        sha256=sha256_file(data_path),
        firstDate=str(df["date"].min()) if len(df) else None,
        lastDate=str(df["date"].max()) if len(df) else None,
    )
    atomic_write_json(meta_path, full)
    return full


def read_raw(raw_dir: Path, source_id: str, symbol: str) -> tuple[pd.DataFrame, dict] | None:
    data_path, meta_path = raw_paths(raw_dir, source_id, symbol)
    if not data_path.exists() or not meta_path.exists():
        return None
    return pd.read_parquet(data_path), json.loads(meta_path.read_text(encoding="utf-8"))
