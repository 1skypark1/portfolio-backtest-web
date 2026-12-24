# Portfolio Backtest Lab

모든 코딩 에이전트에 적용하는 지침이다. Claude Code는 `CLAUDE.md`를 통해 이 파일을 읽는다.
문서는 한국어로, 코드 주석은 기존처럼 영어로 쓴다.

시작점: [README](README.md), [현재 상태](docs/progress.md), [구현 계약](docs/CONTRACT.md). 작업에 필요한 링크만 따라간다.
개발 흐름은 `mattpocock-skills` 원본 스킬을 따른다(길잡이 `/mattpocock-skills:ask-matt`). 스킬 본문은 고치지 않는다. 스킬이 이름으로 부르는 스킬(`code-review` 등)은 `mattpocock-skills:` 버전이다. 그 위에 얹는 프로젝트 층(역할, 라우팅, 게이트 대응, 병합, 브랜치)은 [프로세스](docs/harness/process.md)에 있고, 이 파일이 우선한다.
Agent skills 설정(Codex는 이 파일만 읽는다): 이슈 트래커 GitHub Issues `docs/agents/issue-tracker.md`, 라벨 `docs/agents/triage-labels.md`, 도메인 문서 `docs/agents/domain.md`(single-context). `CLAUDE.md`에 같은 블록이 있다.
우선순위: 데이터 신뢰성 → 계산 정확성 → UI 완성도 → 부가 기능. 저장소 기록(이 저장소의 GitHub Issues 포함)만으로 새 세션이 이어받을 수 있어야 한다.

## 권한

**자율:** 로컬 작업, 테스트, 커밋, `claude/*`·`codex/*`·`1skypark1/*`(Orca) 브랜치 작업, 검사와 검토를 통과한 뒤 PR로 `develop`에 병합([병합](docs/harness/process.md#구현-세션의-병합)), 설치를 마친 릴리스 태그로 `main` fast-forward([브랜치](docs/harness/process.md#브랜치)), 필요할 때 원본 체크아웃에서 `scripts/update_data.py --incremental`·`--full`.

**승인 필요:**
- 레지스트리의 검토·면제 항목(`reviewed*`, `externalCheckWaiver`, `*Exceptions`) 추가
- 레지스트리 분배 정정(`distributionCorrections`)의 추가·변경
- 의존성·비밀값 검사의 면제(`deny.toml`의 `ignore`·`exceptions`, `.gitleaksignore`, `#gitleaks:allow`) 추가
- `data/` 아래 파일 삭제
- 공개 배포, 저장소 공개 전환
- 일간 시계열과 원본(`data/raw`, `data/normalized`, `public/data`)의 커밋이나 외부 전송
- 계좌·장부 데이터(잔고, 주문, 체결, 장부 DB)의 커밋이나 외부 전송. 인생 계획(전망 탭의 입력, 게이트웨이의 `life-plan.json`, 내보낸 `pbl-life-plan*.json`)은 계좌 데이터와 같은 등급이다
- 결제, 새 계정
- 전역 설정과 다른 프로젝트 변경

소유자 tailnet 기기로의 전달(Tailscale Serve)은 외부 전송으로 보지 않는다. Funnel은 공개 경로이므로 쓰지 않는다.

**소유자만 실행:** `--accept-restatement`, `--init-baseline`, `pbl resume`, `pbl ack`, `pbl resolve`, `pbl key import`, `pbl passkey enroll`, `pbl passkey revoke`, `pbl ledger init`, (M7) `pbl arm`. 에이전트는 검사 결과와 근거를 정리해 주고, 소유자가 터미널에서 직접 실행한다. `.claude/settings.json`의 deny는 실수를 막는 장치이지 경계가 아니다. 다른 경로로 같은 효과를 내는 것(함수 직접 호출 포함)도 금지다.
소유자 명령과 `sudo`는 [운영 런북의 창 규칙](docs/m6/runbook.md#먼저-읽는다)에 따라 별도 Terminal.app 창에서 실행하도록 안내하고, 작업이 끝나면 그 창에서 `sudo -k`를 실행하도록 알린다.

**에이전트가 하지 않는 일:** 실주문, 키 등록·열람·취급, 주문 무장, 소유자 대신 로그인. 이것들은 소유자가 자기 터미널, 증권사 화면, 패스키 승인으로만 일으킨다. 승인된 주문을 게이트웨이가 보내는 것은 소유자가 일으킨 실행이다.

Paradev 워크스페이스와 Orca 워크트리의 세션은 권한 확인과 샌드박스 없이 돈다. 아무것도 묻지 않으므로 위 승인 항목과 소유자 전용 명령 앞에서 스스로 멈추고 보고한다. `pkill`·`killall`은 같은 기기의 다른 워커 프로세스까지 죽이므로 훅이 거부한다. 자기가 시작한 프로세스는 `kill <pid>`로 멈춘다.

force push와 이력 재작성은 금지한다. 관련 없는 작업과 검증된 결과를 보존한다.

## 게이트

- `npm run check`: 타입 검사, vitest, cargo(fmt, clippy, test), pytest, 도구 테스트. 모든 변경에 실행하고 건너뛴 테스트 수를 보고한다. `cargo`를 못 찾으면 `. "$HOME/.cargo/env"`로 PATH를 잡는다. 브라우저 엔진(wasm)은 `typecheck`·`test`·`build`가 `npm run build:wasm`으로 먼저 만든다. `wasm32-unknown-unknown` 타깃(`rust-toolchain.toml`)과 `wasm-bindgen` CLI 0.2.130(`cargo install wasm-bindgen-cli --version 0.2.130 --locked`)이 필요하다.
- `npm run check:data`: 실제 데이터 검증과 엔진 대조(Rust `run_cases` ↔ Python 계산기). 데이터·엔진 변경에 실행한다. 데이터가 5거래일 넘게 밀리면 `calendar.fresh`로 실패하므로 먼저 `--incremental`을 돌린다.
- Paradev 워크스페이스와 setup을 돌린 Orca 워크트리에는 `.venv`와 `node_modules`가 있고 실제 데이터만 없다([프로세스](docs/harness/process.md#paradev-워크스페이스)). 그 밖의 워크트리에는 셋 다 없다. 어느 쪽이든 실제 데이터 테스트를 조용히 건너뛰어 `check`가 통과하므로, 워크스페이스와 워크트리의 결과는 데이터·엔진 변경의 근거가 되지 못한다. 건너뛴 수를 보고한다.
- `update_data.py`와 `check:data`는 원본 체크아웃에서만 돌린다. 워크스페이스와 워크트리에는 기준선이 없어 업데이트가 실패한다. PR 커밋의 `check:data`는 `ops/original-checkout.sh check-data <커밋> --wait 1800`으로 돌린다.
- 병합은 PR과 필수 CI를 거친다. 전체 검사는 CI가 하고 로컬에서는 `check`를 한 번만 돌린다. 데이터·엔진 변경은 `check:data` 상태가 올라온 뒤에 병합된다. 필수 검사가 통과하고 `data-gate` 상태가 `success`인 것을 본 뒤 머리 커밋을 고정해 병합한다. 자동 병합은 쓰지 않는다([CI](docs/harness/ci.md#data-gate-상태-확인)).

## 모델과 effort

모든 세션과, 정의 파일에 모델이 고정되지 않은 서브에이전트는 호출과 브리프에 model과 effort를 적는다. [라우팅 표](docs/harness/process.md#모델과-effort-라우팅)에서 고르고, 호출자 설정을 물려받게 두지 않는다(F1). Orca 워커의 값은 소유자의 전역 규칙이 정한다([Orca 세션](docs/harness/process.md#orca-세션)). `model`과 `effort`가 없는 세션 시작은 프로젝트 훅이 도는 곳에서 `.claude/hooks/require-model-effort.mjs`가 거부한다. 데스크톱 `start_session`뿐 아니라 Bash의 `superset|paradev workspaces create`와 `agents create`(`--agent` 있음. 이어 가기·포크·`--agent superset`은 제외)도 검사한다. 구현자의 모델과 effort는 티켓의 난이도 분류(일반·까다로움)에 따라 [라우팅 표](docs/harness/process.md#모델과-effort-라우팅)에서 고르고, 병합 보고마다 [분류 기록](docs/harness/routing-state.md)에 한 줄을 더한다([적응 규칙](docs/harness/process.md#effort-적응-규칙)).

Codex(Sol)는 지휘와 회고를 뺀 모든 라우팅 줄(구현자, reviewer, data-auditor, scout, 설계·계획)에 쓴다. 제외 경로는 없다(2026-11-19 소유자 결정). 데이터·엔진·계산·게이트웨이·장부·주문·키 경로 티켓은 `data-auditor`를 필수로 하고(데이터·엔진 경로는 `check:data`도), Codex 워커는 데이터 업데이트를 하지 않는다([라우팅](docs/harness/process.md#codex-워커)). Codex에는 Claude의 deny와 훅이 걸리지 않으므로 소유자 전용 명령과 승인 항목은 지시문과 브리프의 금지 항목이 유일한 장치다. 프로젝트 설정과 역할은 `.codex/`에 있다. Gemini 좌석(`agy`)은 워크트리에서만 돌리고, 가드는 `.agents/hooks.json`이 건다([Gemini 좌석](docs/harness/process.md#gemini-좌석)).

독립적인 일은 요청받지 않아도 나눈다. 읽기 전용 조사와 독립 검토는 곧바로 서브에이전트에 맡기고, 긴 독립 구현은 세션 카드로 제안한다(F2).

## 기록과 자기개선

- `docs/progress.md`는 현재 상태만 두고 덮어쓴다. 무슨 일이 있었는지는 `docs/history.md`에 최신순으로 추가한다.
- 의미 있는 마찰은 `docs/harness/friction-log.md`에 한 번만 적는다. 재발하면 **Seen**에 날짜를 더하고, 도구·지침·런북을 바꾸거나 거부 사유를 남긴다. **Status**를 최신으로 유지한다.
- 소유자에게 지적받은 내용은 프로젝트 메모리(`feedback`)와 마찰 기록에 함께 남긴다.
- 새 근거나 바뀐 접근 없이 같은 시도를 되풀이하지 않는다.
- 도구 생성, 역할, 주기, 개선 할당량을 억지로 만들지 않는다.

## 완료

완료는 실행, 자체 검토, 수정, 검증으로 뒷받침된 실제 결과다. 실질적인 마일스톤과 중요한 하네스 변경에는 새 컨텍스트의 읽기 전용 검토를 받는다. 검토자는 지적만 하고 고치지 않는다.

결과, 근거, 한계, 마찰과 결정(없으면 없음)을 보고한다. 초기 준비 완료와 입증된 장기 개선을 구분한다.
