#!/usr/bin/env python3
"""Run every check on data/normalized, the raw cache and public/data. Prints every check; exits 1 on any failure."""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.config import PROJECT_ROOT, Layout  # noqa: E402
from pipeline.io_utils import atomic_write_json  # noqa: E402
from pipeline.validation import run_full_validation  # noqa: E402


def main() -> int:
    layout = Layout(PROJECT_ROOT)
    try:
        report = run_full_validation(layout)
    except (FileNotFoundError, KeyError, ValueError) as exc:
        print(f"[FAIL] 검증을 실행하지 못함: {type(exc).__name__}: {exc}")
        return 1
    for check in report.checks:
        print(f"[{'PASS' if check['passed'] else 'FAIL'}] {check['name']}: {check['detail']}")
    atomic_write_json(layout.reports_dir / "validation.json", report.to_dict())
    print(f"\n검사 {len(report.checks)}건, 실패 {len(report.failures)}건")
    return 0 if report.passed else 1


if __name__ == "__main__":
    sys.exit(main())
