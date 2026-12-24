"""The forecast goldens (vectors/forecast, CONTRACT 10) have no engine to run against until #129. This keeps the files well formed
and their draws tied to the written generator, so a broken vector is not mistaken for a broken engine later."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from scripts.verify_engine import dataset_error

VECTORS = sorted((Path(__file__).resolve().parent.parent / "vectors" / "forecast").glob("*.json"))
MASK = (1 << 64) - 1


def draw(seed: int, path: int, block: int, months: int) -> int:
    """CONTRACT 10.5: the first material month of one block of one path."""
    z = (seed + (1024 * path + block + 1) * 0x9E3779B97F4A7C15) & MASK
    z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & MASK
    z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & MASK
    return ((z ^ (z >> 31)) * months) >> 64


def test_the_draws_match_the_numbers_written_in_the_contract() -> None:
    written = {(0, 0): 253, (0, 1): 301, (0, 2): 228, (1, 0): 61, (4999, 0): 283}
    assert {key: draw(20261224, *key, 322) for key in written} == written


def test_there_are_vectors() -> None:
    assert VECTORS


@pytest.mark.parametrize("file", VECTORS, ids=lambda file: file.stem)
def test_vector_is_well_formed(file: Path) -> None:
    vector = json.loads(file.read_text(encoding="utf-8"))
    assert set(vector) == {"id", "description", "tags", "derivation", "dataset", "plan", "options", "expected"}
    assert vector["id"] == file.stem
    assert any(tag.startswith("ticket-") for tag in vector["tags"])
    assert vector["derivation"]
    expected = vector["expected"]
    if expected["status"] == "failure":
        assert "path" in expected
        if expected["reason"] != "invalid_dataset":
            assert dataset_error(vector["dataset"]) is None
        return
    assert dataset_error(vector["dataset"]) is None
    plan = vector["plan"]
    horizon = 12 * (plan["endAge"] - plan["currentAge"]) - plan["currentAgeMonths"]
    for trace in expected["base"].get("main", {}).get("traces", []):
        if "blockStarts" in trace:
            months = expected["material"]["months"]
            starts = [draw(vector["options"]["seed"], trace["path"], b, months) for b in range(math.ceil(horizon / 12))]
            assert trace["blockStarts"] == starts
