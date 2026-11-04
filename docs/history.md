# 이력

최신순이다. 바뀔 때마다 맨 위에 추가하고, 지난 항목은 고치지 않는다(정정은 날짜를 적어 새로 쓴다). 현재 상태는 [progress](progress.md)에 있다.

## 2026-11-04: Phase 2 커밋, 감사, 원격 (Claude Opus 5.5)

- 웹앱 세션이 일관된 상태라고 알린 Phase 2 변경을 경로 지정으로 커밋했다(`b79c365`). 원본 체크아웃과 깨끗한 클론(vitest 262건 통과·37건 건너뜀, pytest 430건 통과·30건 건너뜀)에서 게이트가 통과했다.
- 데이터 감사(Fable high): 차단 0건, 수정 권장 2건, 선택 4건. 엔진 파일이라 웹앱 세션에 넘겼다. `/code-review` low: 지적 0건, 실행 코드만 봤다.
- 비공개 원격을 만들고 push했다. 첫 CI(`f031b0f`)가 통과했다.
- 새 세션 확인: 훅 거부, deny 차단, `scout` 검색이 모두 동작했다(F1). `AGENTS.md`와 `progress.md`만으로 현재 상태와 다음 할 일을 말했다.

## 2026-11-04: 독립 검토 반영과 기준선 정정 (Claude Opus 5.5)

- 정정: 아래 항목의 기준선은 첫 커밋 전 트리에서 잰 값이다. 그 뒤 다른 세션의 엔진 변경이 첫 커밋에 섞여 HEAD의 `npm run check`는 실패한다(F3).
- 깨끗한 클론(`f3578a3`): `tsc`와 `build:public` 통과, pytest 356건 통과·28건 건너뜀, 도구 테스트 4건 통과, vitest 123건 통과·31건 건너뜀·`flows.test.ts` 1건 실패.
- 독립 검토(Opus high, 새 컨텍스트): 차단 1건과 수정 권장 1건, 선택 2건을 기록과 `process.md`에 반영했다. scout와 planner의 도구 지적은 새 세션 확인에서 판단한다.

## 2026-11-04: git과 하네스 구축 (Claude Opus 5.5)

- 소유자의 계획대로 git을 시작했다. 첫 커밋은 기존 코드, 둘째 커밋은 하네스다.
- 변경 전 기준선은 모두 통과했다: `tsc`, vitest 155건, pytest 374건, `validate_data.py` 314건, 엔진 대조 191건 차이 0건.
- `scripts/update_data.py`가 `--a`를 `--accept-restatement`로 받아들이던 문제를 `allow_abbrev=False`로 막고 테스트를 더했다.
