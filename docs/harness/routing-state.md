# 라우팅 상태

구현자 effort의 현재 값이다. 규칙은 [프로세스의 effort 적응 규칙](process.md#effort-적응-규칙)에 있다. 현재 상태만 두고 덮어쓴다. 바뀐 이력은 [history](../history.md)에 남긴다.

- 브리프를 쓸 때: 단위의 현재 effort를 적는다. "까다로우면 high"에 해당하면 한 단계 위로 적는다.
- 병합 보고를 받을 때(지휘 세션): 1차 독립 검토 결과로 연속 횟수를 갱신하고, 조건에 닿으면 effort를 바꾼다. 회고(`/retro`)에서 빠진 갱신이 없는지 확인한다.

| 단위 | 모델 | 현재 effort | 직전 effort | 연속 무결함 | 연속 결함 | 마지막 변경 |
|---|---|---|---|---|---|---|
| 엔진·계산·데이터 | Opus 5.5 | high | Sonnet high | 0 | 1 (#27) | 2026-11-09 #27(CI 주 1회 전환, `.github/`·`ops/`) 결함(차단 1, 수정 권장 3). 상한이라 승격 없음. 그 앞 B 승격(#15, #24로 Sonnet high → Opus high) |
| Rust 크레이트 | Opus 5.5 | high | Sonnet high | 0 | 2 (#29, #30) | 2026-11-09 #30 결함(차단 3, 수정 권장 2, Opus high). 상한에서 연속 결함 2회라 B대로 명세·브리프를 점검했다(history 2026-11-09 #30 판정). 그 앞 #29 결함(xhigh로 열림, 상한 밖), #25 무결함 |
| React UI | Sonnet 5.5 | high | medium | 0 | 0 | 2026-11-09 #28 중간(차단 0, 수정 권장 8, Sonnet high). 그 앞 #26 중간, #23 결함 |
| 문서·계약·하네스 | Sonnet 5.5 | medium | — | 0 | 1 (M6 S0c) | 2026-11-06 초기화 |

판정(2026-11-06부터 1차 독립 검토는 `mattpocock-skills:code-review` 두 축과 data-auditor, 지적은 [판정 대응](process.md#게이트와-검토)으로 센다): 무결함 = 차단 0 그리고 수정 권장 2건 이하. 결함 = 차단 1건 이상. 그 밖은 중간이다. 단위는 겹치지 않는다. Rust 크레이트는 `pbl-engine`, `pbl-core`, `pbl-wasm`을 뺀 `crates/pbl*`, React UI는 `src/`·`e2e/`, 문서·계약·하네스는 `docs/`·`.claude/`·`AGENTS.md`·`CLAUDE.md`·`GLOSSARY.md`·`.out-of-scope/`다. 엔진·계산·데이터는 그 밖의 모든 경로다(엔진 크레이트 셋, `scripts/`, `tools/`, `vectors/`, `public/`, `.github/`, 루트 설정).

초기 연속 횟수를 어떻게 정했는지는 [초기값 근거](routing-state-backfill.md)에 있다(2026-11-06 역추적, 바뀌지 않는 기록).
