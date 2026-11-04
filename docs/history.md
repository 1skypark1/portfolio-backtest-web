# 이력

최신순이다. 바뀔 때마다 맨 위에 추가하고, 지난 항목은 고치지 않는다(정정은 날짜를 적어 새로 쓴다). 현재 상태는 [progress](progress.md)에 있다.

## 2026-11-04: git과 하네스 구축 (Claude Opus 5.5)

- 소유자의 계획대로 git을 시작했다. 첫 커밋은 기존 코드, 둘째 커밋은 하네스다.
- 변경 전 기준선은 모두 통과했다: `tsc`, vitest 155건, pytest 374건, `validate_data.py` 314건, 엔진 대조 191건 차이 0건.
- `scripts/update_data.py`가 `--a`를 `--accept-restatement`로 받아들이던 문제를 `allow_abbrev=False`로 막고 테스트를 더했다.
