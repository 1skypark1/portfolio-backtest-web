"""Tests for docs/m6/toss-shape-extract.py using synthetic OpenAPI inputs only."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "docs" / "m6" / "toss-shape-extract.py"
READ_PATHS = (
    "/api/v1/accounts",
    "/api/v1/holdings",
    "/api/v1/orders",
    "/api/v1/orders/{orderId}",
    "/api/v1/buying-power",
    "/api/v1/sellable-quantity",
    "/api/v1/commissions",
    "/api/v1/transactions",
    "/api/v1/prices",
    "/api/v1/candles",
    "/api/v1/exchange-rate",
    "/api/v1/market-calendar/US",
    "/api/v1/stocks",
    "/api/v1/conditional-orders",
    "/api/v1/conditional-orders/{conditionalOrderId}",
)


def _write_spec(path: Path) -> None:
    spec = {
        "info": {"version": "0.0.1"},
        "servers": [{"url": "https://example.invalid"}],
        "paths": {
            p: {
                "get": {
                    "operationId": p.strip("/").replace("/", "_"),
                    "parameters": [],
                    "responses": {"200": {"description": "ok", "content": {"application/json": {"schema": {"type": "object", "properties": {}}}}}},
                }
            }
            for p in READ_PATHS
        },
    }
    path.write_text(json.dumps(spec), encoding="utf-8")


def test_corrupt_existing_output_is_not_overwritten(tmp_path: Path) -> None:
    spec = tmp_path / "spec.json"
    out = tmp_path / "toss-shape.json"
    _write_spec(spec)
    original = '{"errorCodes": {"E1": "keep"}, broken'
    out.write_text(original, encoding="utf-8")
    proc = subprocess.run([sys.executable, str(SCRIPT), str(spec), str(out)], capture_output=True, text=True)
    assert proc.returncode != 0
    assert out.read_text(encoding="utf-8") == original


def test_non_object_existing_output_is_not_overwritten(tmp_path: Path) -> None:
    spec = tmp_path / "spec.json"
    out = tmp_path / "toss-shape.json"
    _write_spec(spec)
    out.write_text("[]", encoding="utf-8")
    proc = subprocess.run([sys.executable, str(SCRIPT), str(spec), str(out)], capture_output=True, text=True)
    assert proc.returncode != 0
    assert out.read_text(encoding="utf-8") == "[]"


def test_missing_output_is_created_and_existing_sections_are_preserved(tmp_path: Path) -> None:
    spec = tmp_path / "spec.json"
    out = tmp_path / "toss-shape.json"
    _write_spec(spec)
    proc = subprocess.run([sys.executable, str(SCRIPT), str(spec), str(out)], capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data["specVersion"] == "0.0.1"
    assert "GET /api/v1/accounts" in data["endpoints"]

    data["errorCodes"] = {"E1": "keep"}
    data["endpoints"]["GET /api/v1/accounts"]["rateGroup"] = "acct"
    out.write_text(json.dumps(data), encoding="utf-8")
    proc = subprocess.run([sys.executable, str(SCRIPT), str(spec), str(out)], capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr
    updated = json.loads(out.read_text(encoding="utf-8"))
    assert updated["errorCodes"] == {"E1": "keep"}
    assert updated["endpoints"]["GET /api/v1/accounts"]["rateGroup"] == "acct"
