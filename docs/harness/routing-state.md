# 라우팅 상태

구현자 effort의 현재 값이다. 규칙은 [프로세스의 effort 적응 규칙](process.md#effort-적응-규칙)에 있다. 이 표는 Claude 구현자만 다룬다. Codex(Sol) 워커의 결과는 병합 보고와 history에 따로 적고 이 표와 연속 횟수에 넣지 않는다. 현재 상태만 두고 덮어쓴다. 바뀐 이력은 [history](../history.md)에 남긴다.

- 브리프를 쓸 때: 단위의 현재 effort를 적는다. "까다로우면 high"에 해당하면 한 단계 위로 적는다.
- 병합 보고를 받을 때(지휘 세션): 1차 독립 검토 결과로 연속 횟수를 갱신하고, 조건에 닿으면 effort를 바꾼다. 회고(`/retro`)에서 빠진 갱신이 없는지 확인한다.

| 단위 | 모델 | 현재 effort | 직전 effort | 연속 무결함 | 연속 결함 | 마지막 변경 |
|---|---|---|---|---|---|---|
| 엔진·계산·데이터 | Opus 5.5 | high | Sonnet high | 0 | 4 (#27, #35, #36, #37) | 2026-11-11 #37(문서 전용 push 분류와 재발 가드, `ops/` 163줄, Opus high) 결함(차단 2, 수정 권장 1). 상한이라 승격 없음. 상한 점검은 history 2026-11-11 #37–#42 지휘 기록. 그 앞 #36(Codex 설정·역할, `.codex/`·`tools/` 99줄이 문서 92줄보다 많아 이 단위. 티켓 라우팅대로 Sonnet medium으로 돌았다) 결함(차단 1, 수정 권장 6). 그 앞 #35(워커 감시 도구, Opus high) 결함(차단 4, 수정 권장 2). 상한이라 승격 없음. 상한 점검은 history 2026-11-11 지휘 기록. 그 앞 #27 결함, B 승격(#15, #24로 Sonnet high → Opus high) |
| Rust 크레이트 | Opus 5.5 | high | Sonnet high | 0 | 0 | 2026-11-10 #31 중간(차단 0, 수정 권장 3, Opus high). 연속 결함을 0으로 되돌림. 상한 점검(이슈 본문의 할 일을 모두 완료 조건 표로)을 적용한 첫 작업이고 Spec 차단 0이었다. 그 앞 #30·#29 결함, #25 무결함 |
| React UI | Opus 5.5 | high | Sonnet high | 0 | 0 | 2026-11-11 B 승격(#40, #42 연속 결함 2): Sonnet high → Opus high. #42(설명 문구 "?" 뒤로, Sonnet high) 결함(차단 6, 수정 권장 약 12), #40(넓은 화면 2단, Sonnet high) 결함(차단 3, 수정 권장 3), 그 앞 #41(시장 요약, Sonnet high) 중간(차단 0, 수정 권장 4)이 두 횟수를 0으로 되돌렸고, 그 앞 #38(PWA 상단 흐림, Sonnet high) 결함(차단 1, 수정 권장 5). 그 앞 2026-11-09 #28 중간(차단 0, 수정 권장 8, Sonnet high). 그 앞 #26 중간, #23 결함 |
| 문서·계약·하네스 | Sonnet 5.5 | medium | — | 0 | 0 | 2026-11-11 #34(워커 시작 훅, `.claude/hooks/`가 가장 많다. 까다로운 셸 판정이라 한 단계 위 Sonnet high로 돌았다) 중간(차단 0, 수정 권장 6). 연속 결함을 0으로 되돌림. 그 앞 2026-11-06 초기화(M6 S0c 결함) |

판정(2026-11-06부터 1차 독립 검토는 `mattpocock-skills:code-review` 두 축과 data-auditor, 지적은 [판정 대응](process.md#게이트와-검토)으로 센다): 무결함 = 차단 0 그리고 수정 권장 2건 이하. 결함 = 차단 1건 이상. 그 밖은 중간이다. 단위는 겹치지 않는다. Rust 크레이트는 `pbl-engine`, `pbl-core`, `pbl-wasm`을 뺀 `crates/pbl*`, React UI는 `src/`·`e2e/`, 문서·계약·하네스는 `docs/`·`.claude/`·`AGENTS.md`·`CLAUDE.md`·`GLOSSARY.md`·`.out-of-scope/`다. 엔진·계산·데이터는 그 밖의 모든 경로다(엔진 크레이트 셋, `scripts/`, `tools/`, `vectors/`, `public/`, `.github/`, 루트 설정).

초기 연속 횟수를 어떻게 정했는지는 [초기값 근거](routing-state-backfill.md)에 있다(2026-11-06 역추적, 바뀌지 않는 기록).
