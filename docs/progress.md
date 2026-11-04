# 현재 상태

이 파일은 현재 상태만 담고, 바뀔 때마다 덮어쓴다. 지나간 일은 [이력](history.md)에 있다.

## 어디까지 왔나

- **파이프라인:** 완성, 여러 차례 감사 완료. 데이터는 2026-11-03까지 들어 있다.
- **엔진:** 수정 중이다. 세션 "Portfolio Backtest Lab 웹앱"의 Phase 2 워크플로우가 같은 체크아웃에서 `src/engine`과 엔진 대조 도구를 고치고 있다.
- **HEAD의 게이트는 실패한다.** 첫 커밋에 그 작업의 중간 상태가 들어갔다(F3). `src/engine/simulate.ts`는 새 수식인데 `scripts/verify_engine.py`와 `flows.test.ts`는 옛 수식이라, `npm run check`가 `flows.test.ts`의 "applies cost to contributions"에서 멈춘다. 대조 도구와 케이스의 수정본은 아직 커밋되지 않았다.
- **UI:** `src/App.tsx`에 제목뿐인 뼈대다. 같은 세션이 Phase 3·4에서 만들 예정이다.
- **하네스:** git과 게이트, 기록, 역할, 훅을 2026-11-04에 준비했다. 초기 준비가 끝난 것이고, 장기 개선이 입증된 것은 아니다.
- **원격:** 아직 없다. 대상은 비공개 `1skypark1/portfolio-backtest-web`이고, CI는 한 번도 돌지 않았다.

## 다음 할 일

1. 웹앱 세션의 Phase 2가 끝나면 그 변경을 커밋하고 `npm run check`, `npm run check:data`를 통과시킨다.
2. 원격 저장소를 만들어 push하고 CI 통과를 확인한다.
3. 웹앱 세션이 UI를 이어 간다. 계약은 [CONTRACT.md](CONTRACT.md) §3(데이터셋 스키마), §4(엔진 API), §6(공개 배포 모드)을 따른다.

## 알고 있어야 할 한계

- **데이터는 git이 지켜 주지 않는다.** 사람이 검토한 이력 기준선(`data/normalized/history_baseline*.parquet`)과 원본 캐시는 GitHub에 올라가지 않아 이 Mac이 유일한 사본이다. 이전 빌드가 없으면 업데이트가 비교를 생략하고 새 기준선을 쓰므로(`pipeline/validation.py:1087`), 잃으면 이력 보호가 조용히 초기화된다. 별도 백업은 아직 없다.
- **소량 수치의 권리는 확인하지 않았다.** 비공개 저장소에 두는 것은 소유자 결정이고, 법적 판단은 아니다. 공개 전환 전에 다시 점검한다.
- **훅이 이 Mac에서 안 돌 수 있다.** [F1](harness/friction-log.md)을 본다.
- **CI는 실제 데이터를 검사하지 못한다.** 돌기 시작해도 합성 데이터 테스트까지만 증명한다. 깨끗한 클론에서 pytest 28건과 vitest 31건을 건너뛴다. 실제 데이터 검증은 로컬 `npm run check:data`의 몫이다.
- **E2E는 게이트에서 뺐다.** 계약 문서는 `e2e/`, Playwright 설정은 `tests/e2e`로 경로가 다르고 스펙도 없다. UI 작업 때 정리한다.
- **커밋이 GitHub 계정에 연결되지 않는다.** 자동 신원을 쓰기 때문이며, 다른 프로젝트와 같은 상태다.
