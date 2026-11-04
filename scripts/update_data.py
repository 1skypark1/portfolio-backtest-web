#!/usr/bin/env python3
"""Update the data. --incremental is the default. Any failure leaves data/normalized and public/data untouched and exits 1."""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pipeline.run import run_update  # noqa: E402


def main() -> int:
    # No abbreviations: `--a` must not reach --accept-restatement past the permission rule that names the full flag.
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--full", action="store_true", help="모든 소스를 처음부터 다시 수집")
    group.add_argument("--incremental", action="store_true", help="마지막 완료 거래일까지 뒤에 추가 (기본값)")
    parser.add_argument("--accept-restatement", action="store_true", help="이전 빌드와 달라진 과거 수익률·줄어든 분배·앞당겨진 dataThrough를 사람이 검토했다고 승인")
    parser.add_argument("--init-baseline", action="store_true", help="이력 기준선이 없을 때 소유자가 새 기준선을 시작하기로 정했다고 승인 (온전한 기준선이 있으면 실패)")
    args = parser.parse_args()
    return run_update("full" if args.full else "incremental", accept_restatement=args.accept_restatement, init_baseline=args.init_baseline)


if __name__ == "__main__":
    sys.exit(main())
