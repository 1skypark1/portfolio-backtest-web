# 개발 프로세스

에이전트가 공동 개발자로서 일하는 방식이다. 원본 스킬 위의 프로젝트 층, 역할, 모델과 effort, 작업 위치를 정한다. [AGENTS.md](../../AGENTS.md)가 이 파일보다 우선한다. 여기 적힌 어떤 내용도 AGENTS.md의 승인 항목을 대신하지 않는다.

## 개발 흐름

`mattpocock-skills` 1.3.1(마켓플레이스 sha `49dd158`)의 원본 스킬 절차를 기본으로 쓴다. 이 절은 그 위에 얹는 프로젝트 층만 적는다. 원본과 이 절이 부딪히면 이 절, 이 절과 AGENTS.md가 부딪히면 AGENTS.md를 따른다. 플러그인을 업데이트하면 setup을 verify 요청으로 다시 돌려 `docs/agents/*.md`와 seed의 드리프트를 보고, 이 절의 대응을 다시 확인한다. `docs/agents/*.md`는 seed 영어 원문을 그대로 두는 예외다(seed 비교로 검증하기 때문이다). seed에 없는 이 저장소의 절은 `issue-tracker.md`의 "외부인의 이슈" 하나다(#85).

| 기존 단계 | 원본 스킬 | 남는 프로젝트 층 |
|---|---|---|
| 계획 | `/grill-with-docs` → (필요하면 `/handoff`↔`/prototype`) → `/to-spec` → `/to-tickets` | 지휘 세션 Opus high(열린 설계 xhigh). grill부터 tickets까지 한 창에서 진행 |
| 탐색 | 각 스킬 안의 탐색 | scout은 위치 찾기·로그 요약 유틸리티 |
| 구현 | 티켓마다 `/implement`, 또는 `/implement-spec`. 둘 다 안에서 `/tdd` | 티켓마다 [티켓 세션](#세션과-라우팅)(Paradev 워크스페이스 워커). model·effort는 티켓의 난이도 분류([라우팅](#모델과-effort-라우팅)), 기록은 [`routing-state.md`](routing-state.md) |
| 자체 검증 | implement의 "full test suite" | 워크트리에서 `npm run check` 한 번. 데이터·엔진 변경이면 [병합](#구현-세션의-병합)의 `check:data`도 |
| 독립 검토 | `mattpocock-skills:code-review` 두 축(Standards, Spec) | 두 축은 [`reviewer`](../../.claude/agents/reviewer.md)로 돈다. 데이터·계산 경로는 그 뒤 data-auditor |
| 수정과 재검토 | code-review 지적을 고친다 | data-auditor 차단만 같은 검토자가 다시 확인 |
| 소유자 보고 | — | 병합 보고(결과·근거·한계·마찰과 결정) |
| 회고 | `/retro` | friction-log·history 기록, routing-state 기록 표 누락 확인 |

진입로: `/triage`(다른 사람이 만든 이슈), `/diagnosing-bugs`(어려운 버그), `/wayfinder`(한 세션에 안 들어가는 큰 일), `/improve-codebase-architecture`(유지보수). 원본의 사용자 호출 스킬(`disable-model-invocation: true`: to-spec, to-tickets, implement, implement-spec, triage, retro, grill-with-docs, wayfinder, handoff 등)은 소유자가 자기 창에서 직접 친다. 데스크톱 앱에서 지휘 세션이 연 세션에서는 슬래시 명령이 펼쳐지지 않았다(`start_session` 첫 줄도 `send_message`도, F23). Paradev의 `--prompt`와 `terminals send`에서 펼쳐지는지는 **미확인**이다. 그래서 워커는 [브리프 틀](worker-brief.md)대로 플러그인 캐시의 SKILL.md(`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/<묶음>/<이름>/SKILL.md`)를 읽고, 소유자가 그 명령을 친 것처럼 브리프의 인자로 그대로 따른다(2026-11-06 소유자 결정).

### 세션과 라우팅

- **여러 세션이 필요한 작업**: to-spec·to-tickets 뒤 티켓마다 **티켓 세션**을 연다. 티켓 세션은 지휘 세션이 `superset` CLI로 여는 Paradev 워크스페이스 워커다([시작부터 보관까지](#워커-시작부터-보관까지)). 지휘 세션이 Orca 안에서 돌면(`ORCA_TERMINAL_HANDLE`이 있음) Paradev 대신 [Orca 워커](#orca-세션)로 연다. 데스크톱 앱에서 지휘할 때만 `start_session` 세션을 쓴다([데스크톱 앱 예비 경로](#데스크톱-앱-예비-경로)). 원본의 티켓 사이 `/clear` 자리를 이 새 세션이 맡는다. 지휘 세션에서 `/clear` 뒤 구현하면 난이도 분류가 아니라 지휘 세션 모델로 돈다(F22). 세션은 티켓의 난이도 값으로 열고 시작 직후 [배너로 확인](#워커-시작부터-보관까지)한다. 브리프는 [워커 브리프 틀](worker-brief.md)로 쓴다. 틀은 "`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/implement/SKILL.md`를 읽고 `/mattpocock-skills:implement #N`을 받은 것처럼 그대로 따르라"로 시작하고, 프로젝트 층을 붙인다: 소유자 전용 명령 목록, 게이트 대응, 검토 전 수용 기준 표, [병합](#구현-세션의-병합) 절차, history 판정 줄, 결과 블록. 수용 기준 표는 code-review를 부르기 전에 이슈의 수용 기준마다 증거(파일:줄 또는 시험 이름)를 적고 빠진 것이 없는지 보는 단계이고, 표는 보고에 넣는다(#12 첫 묶음에서 Spec (a) 부분 구현 차단 5건, 이 단계를 넣은 #24–#26에서 0건). 티켓 내용은 되풀이하지 않는다(티켓이 context pointer다). SKILL.md가 부르는 모델 호출 스킬(`tdd`, `code-review`)은 Skill 도구로 `mattpocock-skills:` 이름을 써서 부른다.
- **한 세션에 들어가는 작업**: 원본대로 spec·tickets 없이 같은 창에서 `/implement`로 이어 간다. 지휘 세션의 모델로 돌므로 [분류 기록](#effort-적응-규칙)의 표에 넣지 않고 판정만 history에 적는다.
- **`/implement-spec` 읽기** (2026-11-11 소유자 지적, F40): 원본의 구현 서브에이전트와 마지막 수정 구현자는 **티켓 세션**으로 읽는다. 통합 브랜치는 만들지 않고 `develop`으로 읽는다. 병합 서브에이전트도 쓰지 않는다. 티켓 세션마다 [PR](#구현-세션의-병합)으로 `develop`에 스스로 병합하고, 그 마지막 커밋의 `Closes #N`이 티켓을 닫는다. 원본의 단계는 이렇게 옮긴다: 1(과제 그래프 읽기)은 지휘 세션, 2(탐색)는 아래 표의 탐색 서브에이전트, 3(통합 브랜치)은 없음, 4·6(frontier의 구현자)은 막는 티켓이 닫힌 턴에 여는 티켓 세션, 5(병합)는 각 티켓 세션의 병합, 7(마지막 code-review와 수정)은 지휘 세션이 명세 범위(명세 시작의 `develop` SHA부터)를 code-review하고 그 지적을 새 티켓 세션 하나("명세 #N 마지막 수정")에 맡기는 것, 8(마무리)은 명세 이슈를 소유자 결정으로 닫는 것([트래커와 커밋](#트래커와-커밋)), 9(정리)는 [보관](#워커-시작부터-보관까지)이다. Agent 도구 서브에이전트는 scout, reviewer, data-auditor, 조사에만 쓴다. 티켓을 서브에이전트로 구현하지 않는다(같은 체크아웃을 나누고, 소유자가 화면으로 보거나 넘겨받을 수 없고, 지휘 세션의 컴팩션과 함께 사라진다).
- **서브에이전트 라우팅**: 원본 스킬은 서브에이전트의 모델을 정하지 않으므로 아래 값을 호출에 적는다.

| 스킬의 서브에이전트 | 이 저장소에서 (Claude) | model, effort | Codex 워커에서 |
|---|---|---|---|
| code-review Standards·Spec | `reviewer` 서브에이전트 | Opus high(정의 고정) | `reviewer` 역할, Sol high, 새 컨텍스트 |
| implement-spec 구현자, 마지막 수정 구현자 | 티켓 세션(Paradev 워크스페이스 워커). 서브에이전트가 아니다 | 티켓의 난이도 값(일반 Sonnet medium, 까다로움 Sonnet high) | [Codex 워커](#codex-워커) 어느 티켓이든 가능, 일반 Sol low, 까다로움 Sol medium |
| implement-spec 병합 | 쓰지 않는다. 티켓 세션이 스스로 병합한다 | — | 같다 |
| implement-spec 탐색, research | general-purpose 서브에이전트 | Sonnet medium | `scout` 역할(Luna medium) 또는 Sol low |
| 위치 찾기, 로그 요약 | `scout` 서브에이전트 | Haiku medium(정의 고정) | `scout` 역할, Luna medium |
| 데이터·계산·게이트웨이·장부·주문·키 경로 감사(code-review 뒤) | `data-auditor` 서브에이전트 | Opus high(정의 고정) | `data-auditor` 역할, Sol high |

### 게이트와 검토

- 내장 `/code-review`는 개발 흐름에서 쓰지 않는다. 원본 스킬이 부르는 `code-review`는 `mattpocock-skills:code-review`다. 마일스톤 완료 조건에 든 내장 `/security-review`는 그대로 돌린다.
- 데이터·엔진 티켓의 red·green은 원본 체크아웃이나 건너뛰지 않는 픽스처로 관찰하고, 건너뛴 테스트 수를 보고한다(워크트리는 실데이터 테스트를 건너뛴다, F17).
- [`CONTRACT.md`](../CONTRACT.md)는 규범 문서다. 계산을 바꾸는 명세는 해당 절의 변경을 함께 정한다.
- **판정 대응**: 차단 = Spec (a) 누락·부분 구현, (c) 잘못 구현, AGENTS.md·CONTRACT.md 규칙 위반. 수정 권장 = 그 밖의 문서화된 규칙 위반(hard violation), Spec (b) 범위 밖 구현. 냄새(judgement call)는 세지 않는다. code-review 두 축에서 기준 커밋(`develop`)에서도 같은 실패가 재현되는 지적은 `pre-existing`으로 표시하고 세지 않는다. 이 변경이 처음 도달하게 만든 약점은 코드가 옛것이어도 센다. 재검토의 새 지적은 `pre-existing`, `regression`(수정이 만듦), `missed-first-pass`(1차에서 놓침) 중 하나로 표시하고 뒤의 둘은 차단 등급을 유지한다. 세지 않은 `pre-existing`은 결과 블록의 `risks`와 history의 "보지 못한 것"에 적는다. data-auditor 결과는 `pre-existing` 여부와 상관없이 그 형식(차단·수정 권장) 그대로 더한다.
- **판정 횟수**: `develop` 병합 한 번을 1회 판정으로 센다. implement-spec도 티켓 세션마다 자기 병합이 1회다. 명세 끝의 code-review는 "마지막 수정" 세션의 1차 독립 검토로 보고 그 세션의 병합에 붙여 1회로 센다.

### 트래커와 커밋

- 이슈·명세·댓글 본문은 Write로 scratchpad 파일에 쓰고 `gh ... --body-file`로 넘긴다. heredoc 안의 `pbl ack` 같은 문자열을 deny 패턴이 막는다(F16).
- 소유자 전용 단계(AGENTS.md "소유자만 실행")는 별도 티켓으로 떼고 `ready-for-human`을 단다.
- 커밋은 중간에 `Refs #티켓`, 그 티켓의 마지막 커밋에 `Closes #티켓`을 적는다. 명세 이슈는 소유자 결정으로 닫는다. 이슈는 그 커밋이 `develop`에 병합될 때 닫힌다. 그 전에 `gh issue close`로 닫지 않는다. code-review의 고정점은 `develop`이다.
- [병합](#구현-세션의-병합)은 PR과 필수 CI를 거친다([CI](ci.md)).
- `docs/progress.md`는 진행 중인 명세 이슈를 가리키기만 한다.
- 오래 남을 결과는 이슈, ADR, 커밋에 둔다. `/handoff`(`$TMPDIR`)와 implement-spec의 탐색 노트, 워커 브리프(`.runtime/workers/`)는 저장소 밖에 남는다.

### 도메인 문서

- `GLOSSARY.md`와 ADR은 한국어로 쓰고 형식은 원본 FORMAT 파일을 따른다. 처음부터 만들지 않고 `/domain-modeling`이 필요할 때 만든다.
- grill-with-docs가 쓴 `GLOSSARY.md`·ADR은 구현 세션을 열기 전에 커밋하고 문서만 바꾼 PR로 `develop`에 병합한다. 구현 워크트리는 `develop`에서 잘린다.
- ADR(`docs/adr/`)은 되돌리기 어려운 구조 결정, [`decisions.md`](../decisions.md)는 소유자 결정과 위임이다. 기존 기록은 옮기지 않는다.

### 그 밖의 스킬

- `/prototype`: 브랜치는 `claude/prototype-<name>`. 실데이터 파일은 커밋하지 않는다.
- `/wizard`: 증권사 키, 패스키, 장부, 소유자 전용 명령에는 기존 소유자 런북을 쓴다. wizard는 그 밖의 사람 전용 절차에만 쓴다.
- `/diagnosing-bugs`의 bisect는 전용 워크트리에서만 한다. `/implement-spec`의 "구현자가 워크트리를 통합 브랜치로 reset"은 티켓 세션이 기준 SHA를 확인하고 다르면 `develop`을 merge하는 것으로 읽는다(reset하지 않는다).
- `/retro`: 채택한 항목은 friction-log(새 F 또는 Seen)와 history에 적고, 거절한 항목은 사유를 남긴다. GitHub 저장소 설정이나 전역 설정을 바꾸는 제안은 AGENTS.md 승인 항목으로 거른다.

## 역할

| 역할 | 하는 일 | 위치, 모델 |
|---|---|---|
| 지휘 | 소유자와 대화, grill·spec·tickets, 브리프, 워커 열기·감시·조종·보관, 기록, 같은 창 구현 | 메인 세션(Paradev 터미널). 소유자가 Opus high(열린 설계 xhigh)로 연다 |
| 구현자 | 티켓 하나의 `/implement`(implement-spec의 구현자와 마지막 수정 구현자 포함) | 티켓 세션(Paradev 워크스페이스 워커, 데스크톱 예비 경로에서는 `start_session` 세션), 티켓의 난이도 값. [Codex 워커](#codex-워커)(일반 Sol low, 까다로움 Sol medium, [`implementer`](../../.codex/agents/implementer.toml)) |
| scout | 위치 찾기, 긴 출력 요약, 형식 확인 | [`scout`](../../.claude/agents/scout.md), Haiku medium |
| reviewer | code-review 두 축, 그 밖의 새 컨텍스트 검토 | [`reviewer`](../../.claude/agents/reviewer.md), Opus high |
| data-auditor | 데이터 보존, 계산 정확성, 게이트웨이·장부·주문·키 경로의 승인 경계 읽기 전용 감사 | [`data-auditor`](../../.claude/agents/data-auditor.md), Opus high |

Codex 열: 구현자 [`implementer`](../../.codex/agents/implementer.toml)(Sol low, 까다로우면 medium), reviewer [`reviewer`](../../.codex/agents/reviewer.toml)(Sol high, 새 컨텍스트), data-auditor [`data-auditor`](../../.codex/agents/data-auditor.toml)(Sol high, 읽기 전용), scout [`scout`](../../.codex/agents/scout.toml)(Luna medium). 지휘 자리는 Codex에 없다. Codex 역할은 `.codex/agents/*.toml`에서 로드되고 Claude 정의는 읽지 않는다.

역할 정의는 새 세션부터 로드된다. 정의가 아직 로드되지 않았으면 general-purpose 서브에이전트에 같은 지시와 model, effort를 지정한다. reviewer와 data-auditor는 Write·Edit가 막혀 있지만 Bash의 "읽기 명령만" 규칙은 지시이지 강제된 제한이 아니다.

## 모델과 effort 라우팅

2026-11-19 소유자 결정: 단위(엔진, Rust, UI, 문서)별 effort 표를 없애고 다른 프로젝트처럼 **작업 난이도**로 나눈다. 다른 프로젝트 값에서 설계·계획 리뷰만 빼고 한 단계씩 낮췄고, 최근 모델의 공식 effort 가이던스(Sonnet 5.5 에이전트형 코딩은 `medium`으로 시작해 어려우면 `high`, Haiku 5.5는 `medium`으로 시작, `low`는 단순 대량 작업용)를 넘지 않게 맞췄다. 경위는 [history 2026-11-19](../history.md).

| 역할 | Claude | Codex |
|---|---|---|
| 위치 찾기, 로그 요약 (scout) | Haiku medium | Luna medium |
| 일반 구현, 테스트, 버그 수정, UI | Sonnet medium | Sol low |
| 까다로운 구현 | Sonnet high | Sol medium |
| 독립 코드 리뷰 (Standards·Spec) | Opus high | Sol high |
| 데이터·계산·보안 감사 | Opus high | Sol high |
| 계획, 분해, 열린 설계, 설계·계획 리뷰 | Opus high (열린 설계는 xhigh) | Sol high (열린 설계는 xhigh) |
| 지휘, 회고 | 소유자가 연 지휘 세션 모델 | 맡기지 않는다 |

- **난이도 분류:** 티켓을 쓸 때(`to-tickets`) 한 번 정하고 이슈의 "제안 라우팅"에 **분류(일반|까다로움)만** 적는다. 모델·effort 값은 이 표가 단일 출처이므로 티켓에 쓰지 않는다. **까다로움** = 돈·동시성(UI의 겹치는 비동기 요청, 복귀 재확인, 시간 제한 포함)·재시도·마이그레이션, 데이터·엔진·계산 경로, 게이트웨이·장부·주문·키 경로, 잠금·승격·되돌림·중단 처리, 명세나 수락 기준이 모호한 티켓. 그 밖은 **일반**이다. 헷갈리면 까다로움으로 둔다. 분류는 Claude와 Codex에 똑같이 적용하고, 같은 티켓이면 어느 쪽 열이든 위 표의 그 줄 값을 쓴다.
- **Codex:** 위 표의 모든 줄에 Codex 열이 있다. 지휘 세션만 Claude다. Codex에는 제외 경로가 없다([Codex 워커](#codex-워커)).
- 호출과 브리프에 model과 effort를 적는다. 정의 파일에 `inherit`를 쓰지 않는다.
- effort 조정은 아래 [적응 규칙](#effort-적응-규칙)을 따른다.
- **Fable:** 표에는 없다. 에스컬레이션의 마지막 단계(Opus high 2회 실패)와 소유자가 지정한 경우에만 Fable high를 쓴다. Fable을 headless로 돌리지 않는다. Paradev 워커는 대화형 터미널이라 headless가 아니므로 Fable 워커를 열어도 된다. 한도: Fable 한도가 차면 같은 작업을 Opus 같은 effort로 잇고 회고에 적는다. 구독 사용량이 한도에 가까우면 까다로운 구현자와 독립 코드 리뷰를 한 단계 낮춘다(일반 구현과 scout는 하한이라 낮추지 않고, 감사와 설계 리뷰도 낮추지 않는다).
- **감사:** 데이터·계산·보안 감사와 게이트웨이·장부·주문·키 경로의 승인 경계 감사(`data-auditor`)는 Claude가 Opus high([`data-auditor`](../../.claude/agents/data-auditor.md)), Codex 워커가 Sol high(`data-auditor` 역할)다. 어느 쪽도 한도 때문에 낮추지 않는다(우선순위 1: 데이터 신뢰성).
- 지휘 세션이 라우팅에 없는 모델이면 한 줄로 알리고 전환을 제안한다. 답이 없으면 계속하되 자기 일은 조율과 기록으로 줄인다.
- 구현자 브리프의 모델·effort는 티켓의 난이도 줄에서 가져온다. 워커 시작 명령에 `--model`과 `--effort`를 적고(없으면 훅이 거부한다), 시작 직후 워커 터미널의 배너로 실제 값을 확인한다. 다르면 그 터미널을 닫고 고친 값으로 다시 시작한다([워커: 시작부터 보관까지](#워커-시작부터-보관까지)의 모델 확인). 데스크톱 앱에서 지휘할 때의 확인 절차는 [데스크톱 앱 예비 경로](#데스크톱-앱-예비-경로)에 있다.

### effort 적응 규칙

조정 대상은 **구현자의 effort만**이다. 티켓 세션(과 2026-11-11 전의 구현 서브에이전트)이 여기에 든다. 역할 서브에이전트(reviewer, data-auditor, scout)와 설계·계약 세션은 고정한다(2026-11-06 소유자 결정). 새 도구나 자동화는 두지 않는다. 공식 문서도 자동 적응이 아니라 사용자가 eval로 조정하라고 한다.

사다리: Claude는 Sonnet medium → Sonnet high → Opus high → Fable high, Codex는 Sol low → Sol medium → Sol high다. 일반 티켓은 사다리의 낮은 칸, 까다로움 티켓은 그 위 칸에서 시작한다(위 표).

**A. 작업 안 에스컬레이션 (한 방향, 그 작업에만).** 구현자가 멈춰 알리고 지휘 세션이 올린다. 세션은 자기 effort를 바꾸지 못한다(F12).

- 트리거: 같은 구현자가 게이트나 자체 검증에 근거 없이 2회 실패한다. 또는 독립 검토의 차단을 고친 뒤 재검토에서 새 차단이 나온다. 구현자는 이때 작업을 멈추고 지휘 세션에 보고한다. 브리프에 이 지시를 넣는다([병합](#구현-세션의-병합) 참고).
- 순서: ① 브리프와 컨텍스트(프롬프트, 도구, 기록)를 먼저 점검하고 다시 쓴다. ② 일반으로 분류했던 티켓이면 분류가 틀렸는지 본다(틀렸으면 까다로움 줄의 값으로 올린다). ③ 아니면 사다리를 한 단계 올린다(Codex 워커가 사다리 끝 Sol high에서도 막히면 Claude 사다리의 까다로움 줄(Sonnet high)로 옮긴다). ④ Opus high에서도 막히면 Fable high로 옮기고 소유자에게 알린다. ②~④는 history에 한 줄 남긴다.
- 소유자 확인: 같은 티켓에서 위 트리거(고친 뒤 재검토의 새 차단)가 두 번째로 발동하면 ③·④로 사다리를 더 올리기 전에 지휘 세션이 소유자에게 잔여 위험 수용, 교체, 보류 중 하나를 묻는다. 수용한 항목은 `docs/decisions.md`와 history에 남긴다(경위: [history 2026-11-19 #65](../history.md)).
- 올릴 때는 이어 가던 세션의 effort를 바꾸지 않는다. 다시 쓴 브리프와 새 값으로 새 워커를 시작하고 배너로 확인한다. 같은 워크스페이스에서 이어 가려면 멈춘 워커 터미널을 닫고 `superset agents create`로 새 값의 에이전트를 연다(작업 트리와 커밋은 그대로 남는다). 새 워크스페이스가 필요하면 멈춘 것은 [보관 조건](#워커-시작부터-보관까지)이 맞지 않으므로 소유자 승인 없이 보관하지 않는다. effort를 바꾸면 캐시가 무효가 된다.
- A는 그 작업에만 적용한다. 작업 안에서는 내리지 않는다. 예외는 위의 한도 규칙이다. 한도 때문에 낮춘 것은 일시적이고, 한도 때문에 올릴 수 없으면 멈추고 소유자에게 보고한다.

**B. 분류 기록 (병합 때).** 단위별 연속 횟수와 승격·강등 표는 2026-11-19에 없앴다(마지막 값은 git 이력 `96eee30`의 `routing-state.md`). 대신 [`routing-state.md`](routing-state.md)의 기록 표에 티켓마다 한 줄을 남겨 분류와 effort가 맞았는지 본다.

- 갱신 시점: 지휘 세션이 구현자의 병합 보고를 받을 때마다 한 줄을 더한다(티켓, 분류, 모델·effort, 1차 검토 결과, 분류가 맞았나). 티켓 세션은 자기 history 항목에 "분류: 일반|까다로움, 1차 검토: 차단 N, 수정 권장 N"을 적는다.
- 판정은 그 작업의 1차 독립 검토(`mattpocock-skills:code-review` 두 축과 data-auditor 합산)로 하고, 지적은 [판정 대응](#게이트와-검토)으로 센다. **무결함** = 차단 0 그리고 수정 권장 2건 이하. **결함** = 차단 1건 이상. 그 밖은 **중간**이다.
- **분류 점검:** 일반 티켓에서 결함이 나오면 지휘 세션이 원인(분류 오류, 브리프·명세, 모델 한계)을 history에 한 줄 적는다. 분류 오류가 같은 종류로 2번 나오면 위 "난이도 분류"의 기준을 고친다. 까다로움 티켓이 연속 무결함 3번이어도 내리지 않는다(내리려면 소유자 결정).
- 토큰: 분류별 비교가 필요할 때(소유자가 요청하면) 지휘 세션이 워커 세션 기록(`~/.claude/projects/…paradev-worktrees-…`)의 사용량 합을 재어 기록 표에 더한다. 티켓 크기가 달라 거칠게만 비교한다.
- 리셋: 같은 모델 계열의 새 버전이 나오면(예: Sonnet 5.5 → Sonnet 6) 표의 그 모델 값을 공식 가이던스로 다시 정하고 기록 표에 한 줄 적는다.
- 세지 않는 것: 지휘 세션의 같은 창 구현([세션과 라우팅](#세션과-라우팅)), 자체 검증, 독립 검토가 없는 변경, 한 문장 변경.

## 구현 세션의 병합

소유자 지시(2026-11-05): 구현 세션(티켓 세션)은 검사와 독립 검토를 통과하면 소유자 확인 없이 자기 브랜치를 `develop`에 병합한다. 통합 브랜치는 없다(F40). `develop`은 PR로만 바뀌고 병합 판정은 PR의 필수 CI가 한다(2026-12-17, ADR 0003, #85). 필수 검사, 바꾼 경로별로 도는 검사, 저장소 설정은 [CI](ci.md)에 있다. 2026-11-18까지의 경위는 [이력](../history.md#2026-11-18-62-병합-절의-경위-이동-claude-sonnet-55)에 있다.

순서:

1. **자체 검증과 검토:** 워크트리에서 `npm run check`를 한 번 돌리고 건너뛴 테스트 수를 적는다. 이 뒤의 전체 검사는 CI가 하므로 원본 체크아웃에서 `check`를 다시 돌리지 않는다. 독립 검토를 받고 고친다.
2. **기록과 push:** progress·history(history에 "1차 검토: 차단 N, 수정 권장 N"과 건너뛴 테스트 수)를 같은 브랜치에 커밋하고, `git fetch origin develop` 뒤 `origin/develop`을 merge해 브랜치를 push한다.
3. **PR:** `gh pr create --base develop`. 커밋 메시지와 PR 글에 세션 링크를 넣지 않는다(push 전 유출 검사가 거부한다). 이슈를 닫을 브랜치면 `Closes #N` 커밋이 있는지 본다.
4. **`check:data`(데이터·엔진 경로만):** `bash ~/Projects/portfolio-backtest-web/ops/original-checkout.sh check-data <PR 머리 SHA> --wait 1800`. 원본 체크아웃을 그 커밋으로 옮겨 `check:data`를 돌리고 `check-data` 상태를 올린 뒤 `develop`으로 되돌린다([원본 체크아웃](#원본-체크아웃)). 실패하면 멈춘다.
5. **병합:** 자동 병합은 쓰지 않는다(GitHub이 이 계정에서 거부한다, #102). 명령과 이유는 [CI](ci.md#data-gate-상태-확인)에 있다.
   1. 필수 검사를 기다린다: `gh pr checks <N> --required --watch`(오래 걸리면 백그라운드로). 이 명령이 0으로 끝난 것은 통과의 증거가 아니다.
   2. 결과를 읽는다: [CI의 둘째 명령](ci.md#data-gate-상태-확인)(`gh pr checks <N> --required --json name,bucket`)이 `true`를 내야 한다. `secrets`, `linux`, `macos`, `data-gate`가 모두 있고 모두 `pass`라는 뜻이다. `false`면 병합하지 않고 어느 검사인지 본다. push 직후라 검사가 아직 없거나, 4 직후라 `data-gate`만 재판정 전의 실패로 보이면 잠시 뒤 1부터 다시 한다. GitHub이 러너를 주지 못한 실패는 [같은 머리에서 다시 돌린다](ci.md#러너를-받지-못한-실패). 실제로 돌고 실패한 검사는 원인을 알기 전에 다시 돌리지 않는다.
   3. 머리 커밋의 `data-gate` **상태**가 `success`인지 본다. 아니면 병합하지 않는다.
   4. 상태를 확인한 그 커밋에 고정해 병합한다: `gh pr merge <N> --merge --match-head-commit <PR 머리 SHA> --author-email "$(git config user.email)"`(GitHub noreply 주소여야 한다). 거부되면 `--admin`으로 넘지 않는다. `develop`이 앞서 가서 막힌 것이면 `origin/develop`을 merge해 push하고 4부터 다시 한다.
6. **병합 뒤:** `gh pr view <N> --json state,mergeCommit`로 병합을 확인하고, `bash ~/Projects/portfolio-backtest-web/ops/original-checkout.sh pull --wait 1800`으로 원본 체크아웃을 맞추고, 병합 커밋의 `develop` CI(모든 검사)를 지켜본다: `gh run list --branch develop --commit <병합 SHA>`, `gh run watch <id> --exit-status`. 실패하면 지휘 세션에 알린다([소유자 부재 중 진행](#소유자-부재-중-진행)의 수정 세션).

- **지휘 세션의 기록(문서만):** 자기 브랜치에 커밋하고 2, 3, 5, 6을 밟는다. CI는 비밀값 검사와 그 문서를 읽는 시험만 돈다. 원본 체크아웃의 `develop`에는 커밋하지 않는다. `.githooks/pre-commit`이 거부한다(F34). `develop`으로의 `git push`는 `.githooks/pre-push`와 GitHub 규칙 세트가 거부한다.
- **훅:** 원본 체크아웃에서 절대 경로로 한 번 켜 둔다(`git config core.hooksPath "$PWD/.githooks"`). 상대 경로로 켜면 옛 커밋에서 자른 워크트리가 옛 훅을 쓴다.
- **push 전 유출 검사**([ADR 0003](../adr/0003-publish-from-a-rewritten-repository.md), #79): pre-push 훅이 `develop`·`main` 규칙을 지난 모든 ref(새 브랜치, 기존 브랜치, 태그)의 새 커밋을 `.githooks/push-leak-check.sh`로 검사한다. 새 커밋은 `git ls-remote`가 알려 주는 원격 ref에서 닿지 않는 커밋이다(오래된 로컬 원격 추적 ref는 믿지 않는다. 원격보다 뒤처진 클론은 더 많이 검사해 거부할 수 있으니 `git fetch` 뒤에 다시 올린다). 하나라도 걸리면 push를 거부한다. ① gitleaks(커밋 변경과 커밋 메시지): 없거나 실패하거나 찾으면 거부한다. ② 저장소 밖 단어 목록(`~/Documents/pbl-private/push-blocklist.txt`, `PBL_PUSH_BLOCKLIST`로 바꾼다. 한 줄에 확장 정규식 하나, `#` 주석, 대소문자 구분): 추가된 줄, 파일 경로, 커밋 메시지, 작성자·커미터, 주석 태그 메시지, ref 이름을 본다. 목록이 없으면 경고하고 gitleaks만 돌린다(외부 참여자의 클론). 목록을 읽을 수 없거나 패턴이 깨졌으면 거부한다. 거부 문구는 커밋과 위치(파일:줄, 메시지, 작성자 등)만 알리고 값은 출력하지 않는다. 경로나 ref 이름 자체가 목록에 걸리면 번호로만 알린다. `git push --no-verify`는 훅 전체를 건너뛰므로 이 검사는 실수를 막는 장치이고 경계가 아니다. 커밋 훅 검사는 두지 않는다. 시험: [`ops/push-guard.test.mjs`](../../ops/push-guard.test.mjs).
- **멈춤:** 근거 없는 실패가 2회이거나 재검토에서 새 차단이 나오면 작업을 멈추고 보고한다([A](#effort-적응-규칙)). 지휘 세션은 병합 보고를 받으면 `routing-state.md`의 기록 표에 한 줄을 더한다. 실패하거나 AGENTS.md의 승인 항목에 걸리면 병합하지 않고 보고한다.

### 원본 체크아웃

원본 체크아웃은 하나뿐이고 병렬 세션이 같이 쓴다. `check:data`와 병합 뒤의 `pull`처럼 그것을 옮기는 일은 [`ops/original-checkout.sh`](../../ops/original-checkout.sh)로만 한다(F18). 어느 워크트리에서 불러도 원본 체크아웃에서 돈다.

- `check-data <커밋> [--wait 초]`: 락을 잡고, 원본이 깨끗한 `develop`인지 보고, 그 커밋에서 `check:data`를 돌리고 상태를 올린다. 성공, 실패, Ctrl-C, SIGTERM 어느 쪽이든 `develop`으로 되돌리고 락을 놓는다.
- `pull [--wait 초]`: 같은 락 안에서 `develop`을 `origin/develop`으로 fast-forward한다. ff가 안 되면 원본 `develop`에 다른 커밋이 있는 것이니 지휘 세션에 알린다.
- `check-data`와 `pull`은 파일을 바꾸기 전에 자동 업데이트 잠금(`data/.update.lock`)을 자기 pid로 만들어 `develop`으로 돌아올 때까지 잡는다. 도는 업데이트가 있으면 기다린다. `--wait`은 락과 업데이트를 합쳐 기다리는 시간이고(기본 0, 기다리지 않음), 지나면 업데이트의 잠금은 그대로 두고 락을 놓고 실패한다(#102). 그 pid가 업데이트가 아니면(`ps -p <pid>`) 지우지 말고 소유자에게 보고한다. 매일의 업데이트도 같은 잠금에 막힌다. 스크립트가 잠금을 잡은 사이 시작한 업데이트는 `다른 업데이트가 실행 중`으로 끝난다(다음 날 실행이 따라잡는다). 남의 잠금은 가져가지도 지우지도 않는다. 도는 프로세스가 없는 잠금이 보이면 아무것도 하지 않고 거부한다.
- **무시 파일 보호:** 실제 데이터는 원본의 무시 파일이다. 무시 규칙에 걸리는 경로를 추적하는 커밋은 거부하고, git에도 무시 파일을 덮어쓰지 않게 한다(`--no-overwrite-ignore`).
- `status`는 락을 잡은 쪽을 보여 준다. SIGKILL이나 `develop`으로 되돌리기 실패 뒤에만 락이 남는다. 되돌리기에 실패하면 `COULD NOT SWITCH BACK TO DEVELOP`을 출력하고 업데이트 잠금을 pid 1로 남겨 업데이트를 막는다. 체크아웃을 깨끗한 `develop`으로 고친 뒤 `release '<status가 보여 준 이름>'`(업데이트 잠금도 같이 푼다). 남이 돌리고 있을 수 있는 락은 지우지 말고 지휘 세션에 알린다.

### 릴리스 전 확인과 업데이트 잠금

2026-12-01 소유자 결정(F19, F57)으로 CI를 없앴다가(설치처는 macOS인데 Linux에서 검사했고, 비공개 저장소의 Actions 분이 모자랐다) 2026-12-17 공개 전환으로 다시 병합 판정으로 삼았다. 설치처의 시험은 macOS 러너가 돈다([CI](ci.md)).

- `develop`의 상태는 병합 뒤의 CI가 판정한다. 실패하면 지휘 세션이 바로 수정 세션을 열고, 고칠 때까지 새 티켓 세션은 열지 않는다.
- **새 릴리스 태그 설치 전**: 소유자에게 [설치](../m6/runbook.md#3-빌드와-설치)를 안내하기 전에 원본 체크아웃에서 `ops/release-check.sh <태그>`를 통과시킨다. 태그를 `/tmp`의 새 클론에 받아 이 저장소의 모든 ref(로컬·원격 브랜치, 태그, stash)의 전체 이력을 그 태그에 커밋된 gitleaks 설정으로 검사한 뒤, 새 venv와 `npm ci`, `check`, e2e, cargo-deny, `build:public`을 바꾼 경로와 상관없이 모두 돌린다. 호출한 셸의 `PBL_*`·`GITLEAKS_*` 변수는 지우고 e2e는 원본 체크아웃과 다른 포트(4273)를 쓰며, 검사가 추적 파일을 바꾸면 실패한다. 추적하지 않는 파일이나 예전 산출물에 기대는 변경은 여기서 드러난다. 전역 도구와 내려받기 캐시는 같이 쓰고, 클론에는 실제 데이터가 없어 실제 데이터 테스트를 건너뛴다(건너뛴 수를 보고한다). 실패하면 설치를 안내하지 않고, 고친 `develop`에서 새 태그를 만든다. 소유자가 설치와 확인을 마치면 `main`을 그 태그로 옮긴다([브랜치](#브랜치)). 다른 티켓 진행은 막지 않는다. 이미 설치한 적이 있는 태그로의 롤백에는 돌리지 않는다. CI가 못 잡은 실패가 나오면 그 차이를 CI에 더할지 판단해 friction-log에 남긴다.
- shellcheck 0.11.0은 필수다. 없거나 버전이 다르면 `ops/*.test.mjs`가 실패한다(macOS `brew install shellcheck`).
- 릴리스 전 확인은 gitleaks 8.30.1(`brew install gitleaks`)과 cargo-deny 0.20.2(`cargo install cargo-deny --version 0.20.2 --locked`)를 요구하고 버전이 다르면 시작하지 않는다(F27, F30, F31). gitleaks는 push 전 유출 검사도 쓴다.
- `brew upgrade` 등으로 도구 버전이 바뀌어 검사가 멈추면 고정 버전을 올린다. Homebrew에는 예전 버전이 없으므로 내리는 길은 쓰지 않는다. shellcheck는 `ops/ops.test.mjs`의 `shellcheckVersion`, gitleaks·cargo-deny는 `ops/tool-versions.sh`다. `ci.yml`의 내려받는 버전과 해시를 같이 고친다(`ops/ci-workflow.test.mjs`가 어긋남을 잡는다). 예방책으로 `brew pin shellcheck gitleaks`가 있지만 전역 설정이라 소유자 승인 항목이다.

## 소유자 부재 중 진행

소유자 지시(2026-11-07): 소유자가 지켜보지 않아도 계획된 세션은 지휘 세션이 알아서 연다. 2026-11-11부터(명세 #32) 지휘 세션은 Paradev 터미널에서 돌고 워커를 `superset` CLI로 연다. 아래 "방법"이 그 경로이고, 데스크톱 앱에서 지휘할 때는 [데스크톱 앱 예비 경로](#데스크톱-앱-예비-경로)를 따른다. 여는 것, 열지 않는 것, 멈출 때는 두 경로가 같다.
- **여는 것**: 승인된 명세의 티켓 중 막는 티켓이 모두 닫힌 것(frontier), 병합 뒤 `develop` CI 실패나 릴리스 전 확인 실패의 수정 세션, 소유자가 이미 승인한 카드. 함께 풀린 티켓은 파일 묶음이 겹치지 않으면 같은 턴에 동시에 연다. 병합 순서는 GitHub이 맞춘다(기준이 앞서면 새 머리에서 다시 통과해야 병합된다).
- **열지 않는 것**: 새로 발견한 일(카드로만 남긴다), `ready-for-human` 티켓, AGENTS.md 승인 항목에 걸리는 일.
- **방법**: 막는 티켓이 닫힌 그 턴에 워커를 연다. 소유자 턴이든 백그라운드 명령 알림 턴이든 상관없다. CLI 시작은 평범한 Bash 호출이라 데스크톱 앱의 제약(F25)이 없다(2026-11-11: #35 워커가 #34 감시의 알림 턴에서 열렸다). 그래서 미리 열기, 대기 브리프, `시작: #N` 메시지, 시작 뒤의 `get_session` 확인은 쓰지 않는다. 연 뒤에는 [감시](#워커-시작부터-보관까지)를 백그라운드로 하나 건다. 감시가 끝나 깨어나면 결과 블록과 `gh`로 병합을 확인하고, routing-state 기록 표에 한 줄을 더하고, 끝난 워커를 보관하고, 새 frontier를 열고, 기다리는 워커 전부에 감시를 다시 건다. 명세의 하위 이슈 상태는 `ops/frontier-watch.sh <명세>`가 본다. 워커 감시와 frontier-watch를 같이 걸어도 된다. 소유자는 Mac이 잠들지 않게 두고(시스템 설정) Paradev를 켜 둔다. keep-awake 요청(F33)은 데스크톱 앱의 도구라 이 경로에는 없다.
- **사용량 한도**: Paradev의 Claude Code CLI 세션은 사용량 한도에 걸리면 열린 터미널에서 기다렸다가 한도가 풀리면 스스로 이어 간다. 지휘 세션과 워커 모두 같다([공식 문서](https://code.claude.com/docs/en/interactive-mode.md#wait-for-a-usage-limit-to-reset), 다른 프로젝트에서 2026-11-10 확인. 이 저장소에서는 아직 겪지 않았다). 자동 이어 가기가 세 번을 넘거나, 한도가 풀리는 동안 기기가 30분쯤 넘게 잠들었으면 멈춘 채 남는다. 그때 소유자가 그 터미널에서 한 번 이어 준다(Enter). 주간 한도는 기다리거나 사지 않고 보고한다. 추가 사용량은 켜거나 사지 않는다. 자동 이어 가기는 어떤 승인도 대신하지 않는다.
- **기다릴 때**: 브리프에 적는다. 소유자 행동(키 저장, 설치, 승인)을 기다리는 워커는 확인하러 돌지 않고 턴을 끝내 지휘 세션의 메시지를 기다린다. 지휘 세션은 감시를 종류마다 하나만 둔다: 아직 처리하지 않은 워커 전부를 담은 `worker-watch` 하나(지휘 세션의 메시지를 기다리며 멈춘 워커는 빼고, 메시지를 보낸 뒤 다시 넣는다), 필요하면 `frontier-watch.sh` 하나. 감시가 끝날 때마다 지휘 세션이 깨어나기 때문이다(F31). 화면을 주기적으로 읽거나 cron·Monitor로 돌지 않는다.
- **멈출 때**: [A](#effort-적응-규칙)에 걸림(근거 없는 실패 2회, 재검토의 새 차단), 승인 항목, 수정 세션 한 번 뒤에도 `develop` CI 실패, `check:data` 실패. 이때 다음 세션을 열지 않고 휴대폰 알림을 한 번 보낸다(Paradev의 Claude Code CLI에는 `PushNotification` 도구가 있다. 휴대폰에 닿는지는 **미확인**이라 처음 쓸 때 확인한다). 소유자가 다시 보면 그동안의 병합, 게이트 결과, 멈춘 이유를 요약한다.

### 데스크톱 앱 예비 경로

Paradev 이전의 절차다. 소유자가 데스크톱 앱에서 지휘해야 할 때만 쓴다. Paradev 경로에서는 쓰지 않는다.

- **세션 시작**: `start_session`에 model과 effort를 적는다(훅이 거부한다). `start_session`은 호출자보다 높은 모델을 무시하고 effort도 호출자 이하만 받는다. 소유자는 지휘 세션을 상위 모델로 연다(2026-11-05 결정). 그래도 지휘 세션이 더 낮으면 모델이 고정된 서브에이전트에 맡기거나 아래 확인과 변경으로 맞춘다.
- **이중 확인**: 시작한 세션의 모델·effort는 `start_session` 직후 `get_session`으로 확인하고, 라우팅과 다르면 `set_session_model`·`set_session_effort`로 맞춘 뒤 다시 확인한다. 이 도구들은 호출자보다 높은 값도 받는다. 첫 턴은 호출자 수준의 설정으로 돈다. 그래서 브리프 맨 앞에 "첫 턴에 `get_session(\"self\")`로 model·effort를 확인하고, 라우팅과 다르면 아무 작업도 하지 말고 멈춰라"를 넣는다. 지휘 세션은 `get_session`, `set_session_*`로 맞춘 뒤 `SendMessage`로 작업을 이어 가게 한다. 도구 승인창을 없애려면 소유자가 `.claude/settings.json`의 allow에 세 도구를 넣는다(에이전트가 권한 설정을 바꾸는 것은 자동 모드 분류기가 막았다). 앱이 더 비싼 모델 전환에 거는 자체 확인은 이 설정으로 끌 수 없다. effort를 올려 새 세션을 열 때도 같은 확인을 한다.
- **깨우기**: 연 세션이 턴을 끝내면 앱이 지휘 세션을 다시 깨운다(side-sessions 이벤트). 그때 병합 보고를 확인하고 routing-state 기록 표에 한 줄을 더한 뒤 다음 frontier를 연다. 이벤트가 이어지면 앱이 깨우기를 멈추므로, 세션을 열거나 시작 메시지를 보낸 턴의 끝에 `ops/frontier-watch.sh <명세>`를 백그라운드로 돌린다. 하위 이슈의 상태가 바뀌면 종료해 지휘 세션을 깨운다. 그 알림 턴에서 세션은 열 수 없지만 대기 세션에 시작 메시지는 보낼 수 있다. 매번 `get_session`으로 model·effort를 확인한다. 세션은 소유자 메시지로 시작된 턴이나 그 뒤에 이어진 side-sessions 이벤트 턴에서만 열린다. 백그라운드 명령 알림 턴과 예약 실행 턴에서는 열 수 없다(F25). 그래서 소유자 턴에서 세션을 열 일이 있으면, 게이트를 백그라운드로 돌리고 턴을 끝내지 않는다. 그 턴 안에서 먼저 세션을 열거나 게이트를 포그라운드로 돌린다.
- **미리 열기**(2026-11-07 소유자 제안): to-tickets 뒤 소유자 턴에서 남은 티켓 세션을 모두 연다. 차례가 오지 않은 세션은 대기 브리프(0단계 model·effort 확인만 하고 멈춤)로 연다. 차례가 오면 지휘 세션이 `SendMessage`로 `시작: #N`(필요하면 바뀐 effort)을 보낸다. 시작 메시지를 받은 세션은 `origin/develop`을 merge하고, 막는 티켓이 닫혔는지 확인한 뒤 진행한다. effort를 바꿔야 하면 보내기 전에 `set_session_effort`로 맞춘다. `develop` 수정용 대기 세션도 하나 같이 열어 둔다(시작 메시지에 실패한 게이트 출력을 담는다). 소유자 승인(2026-11-07): 데스크톱 경로에서는 모든 티켓 묶음에 이렇게 한다. 소유자 메시지 없이 이벤트가 여러 번 이어져 앱이 깨우기를 멈추면, 진행은 소유자의 다음 메시지까지 기다린다.
- **잠들지 않기**: 지휘 세션은 keep-awake를 요청하고(F33), 소유자는 앱을 켜 두고 전원을 연결해 둔다.

## 작업 위치와 병렬

| 방법 | 쓰임 | 규칙 |
|---|---|---|
| 지휘 세션 직접 | 결정, 소유자 대화, 기록, 통합, 한두 파일 수정 | 긴 출력과 대량 읽기는 맡긴다 |
| 서브에이전트 | 독립 탐색, 새 컨텍스트 검토, 계획 중 조사 | model, effort, 파일 범위를 적고 요약만 받는다 |
| 티켓 세션 | 명세의 티켓마다, 긴 독립 구현, 서로 다른 파일의 병렬 작업, 소유자가 지켜볼 일 | Paradev 워크스페이스 하나에 워커 하나([Paradev 워크스페이스](#paradev-워크스페이스)). 파일 묶음마다 작성자는 하나다. 스스로 병합한다 |

작업을 시작할 때 지휘 세션이 스스로 독립 조각으로 나눈다(F2). 읽기 전용 조사와 검토는 곧바로 서브에이전트에 맡긴다. 명세의 티켓은 막는 티켓이 닫힌 턴에 티켓 세션으로 연다. 그 밖의 긴 독립 구현은 세션 카드로 제안하고(AGENTS.md. Paradev에서는 열 워크스페이스 이름, 모델·effort, 브리프 요약을 담은 제안 메시지가 카드다), 소유자가 승인하면 티켓 세션처럼 연다. 소유자가 병렬을 요청할 필요가 없어야 한다.

시각이 얽힌 버그(컷오프, 마감, 체결 관측, 재시작)는 조사 브리프에서 사건 순서를 실제 점검 일정([CONTRACT](../CONTRACT.md) R2와 P11의 정기 점검, 장 마감 뒤 점검, 재시작 탐침)으로 한 줄씩 재현하게 하고, 판정 함수의 분기 순서까지 따라간 결과로 단정한다(F38).

## 세션 경계와 기록 시점

- 여러 세션이 필요한 작업은 to-spec·to-tickets로 기록을 남긴 뒤 티켓마다 새 세션에서 구현한다. 한 세션에 들어가는 작업은 같은 창에서 이어 간다(원본 Continue, F4).
- 리뷰 지적은 받는 즉시 저장소에 적고, 코드는 일관된 지점마다 커밋한다. 세션을 멈춰도 저장소만으로 이어받을 수 있어야 한다(F5).
- 다른 작성자의 커밋은 병합 전에 diff 전체를 읽고, 보고에 없는 변경이 있으면 작성자에게 묻거나 되돌린다(F7).

## 브랜치

- 긴 수명의 `develop`·`main`(아래)과 작업용 `claude/*`, Codex 워커의 `codex/*`, Orca가 이름 붙이는 `1skypark1/*`만 쓴다. Claude 티켓 세션의 브랜치는 `claude/<N>-<slug>`, Codex 워커의 브랜치는 `codex/<N>-<slug>`다. implement-spec도 통합 브랜치를 만들지 않는다(F40). 하네스가 만드는 임시 브랜치(`worktree-agent-*`)는 로컬 전용이고 push·병합하지 않는다. 검사와 검토를 통과하면 에이전트가 [PR로](#구현-세션의-병합) `develop`에 병합한다.
- force push와 이력 재작성은 금지한다.
- 긴 수명의 브랜치는 둘이다(2026-12-17 소유자 지시로 `develop`을 나눴다. 구조는 다른 프로젝트와 같다).
  - `develop`: 통합 브랜치이자 GitHub 기본 브랜치다. 작업 브랜치는 여기서 자르고 PR로 여기에 병합한다. 원본 체크아웃은 `check:data`가 도는 동안을 빼면 `develop`에 있다. `Closes #N`은 기본 브랜치에 들어갈 때 이슈를 닫으므로 기본 브랜치를 바꾸지 않는다.
  - `main`: 릴리스한 코드만 둔다. 소유자가 새 릴리스 태그를 설치하고 확인을 마치면 에이전트가 그 태그로 fast-forward한다(원본 체크아웃에서 `git push origin '<태그>^{commit}:refs/heads/main'`). 직접 커밋하지 않는다. `.githooks/pre-push`는 `main`을 `origin/develop`에 있고 태그가 붙은 커밋으로 앞으로만 옮기게 하고, 두 브랜치의 삭제를 거부한다.

## 워크트리

- Paradev 워크스페이스([아래](#paradev-워크스페이스))와 setup을 돌린 Orca 워크트리([아래](#orca-세션))에는 `.venv`와 `node_modules`가 있고 실제 데이터만 없다. 그 밖의 워크트리(데스크톱 앱 세션의 `.claude/worktrees/`, 손으로 만든 것)에는 셋 다 없다. 어느 쪽이든 실제 데이터 테스트를 조용히 건너뛰어 `check`가 통과하므로, 데이터·엔진 변경의 근거가 되지 못한다. 건너뛴 수를 보고한다.
- `update_data.py`와 `check:data`는 원본 체크아웃에서만 돌린다. 워크스페이스와 워크트리에는 기준선이 없어 업데이트가 실패한다.
- 데이터·엔진 변경은 PR의 머리 커밋을 원본 체크아웃에서 [`check:data`](#구현-세션의-병합)로 재고 그 상태가 올라온 뒤에 병합한다.

## Paradev 워크스페이스

이 절은 Paradev에서 연 세션에 적용한다. Orca에서 연 세션은 [Orca 세션](#orca-세션)을 따른다. 소유자는 Mac의 Paradev에서 개발한다(2026-11-11 지시, 명세 [#32](https://github.com/1skypark1/portfolio-backtest-web/issues/32)). 워크스페이스는 `~/.paradev/worktrees/` 아래의 워크트리 하나와 그 터미널들이다. 이 절은 수명주기와 포트(#33), 워커 시작 훅과 권한(#34), 워커의 시작·모델 확인·감시·조종·보관(#35, [아래](#워커-시작부터-보관까지))을 다룬다. Codex 워커는 [아래](#codex-워커)에 있다(#36).

- **수명주기** ([`.paradev/config.toml`](../../.paradev/config.toml). 워크스페이스는 자기 브랜치의 설정을 읽는다):
  - 설치: `npm ci`, Python 3.12 venv(`/opt/homebrew/bin/python3.12`), `requirements.txt`.
  - setup: `node tools/paradev-workspace.mjs setup`. 원본 체크아웃의 무시된 로컬 Claude 설정(`.claude/settings.local.json`)을 있으면 복사하고(이미 있으면 덮어쓰지 않는다), 포트 블록을 예약한다.
  - Run 버튼: `npm run dev`. 그 워크스페이스의 포트로 뜬다.
  - 보관: `node tools/paradev-workspace.mjs archive`. 워크트리에 남은 프로세스를 멈추고([`tools/worktree-processes.mjs`](../../tools/worktree-processes.mjs)) 블록을 반납한다. 명령줄이 워크트리 경로를 가리키는 프로세스와, 부모를 잃은 채 워크트리 안에서 도는 프로세스가 대상이다. 셸, 에이전트, 편집기와 자기 조상은 건드리지 않는다.
  - 원본 체크아웃에서 setup이나 archive를 돌리면 아무것도 하지 않는다.
- **포트:** Paradev는 포트를 주지 않는다. 블록은 10개 단위이고 6100에서 시작한다(6100–6109, 6110–6119, … 6299까지, 20개). 블록의 첫 포트가 dev 서버, 둘째가 E2E 미리보기이고 나머지는 비워 둔다. setup이 워크스페이스의 `.runtime/paradev.env`에 `PBL_DEV_PORT`와 `PBL_E2E_PORT`를 쓰고, `vite.config.ts`와 `playwright.config.ts`가 [`tools/workspace-ports.mjs`](../../tools/workspace-ports.mjs)로 읽는다. 순서는 환경 변수, 이 파일, 기본값(5173, 4173)이다. 원본 체크아웃에는 파일이 없어 5173과 4173 그대로이고, `PBL_E2E_PORT`는 계속 우선한다. 워크스페이스의 dev 서버는 자기 포트가 쓰이고 있으면 옆 포트로 옮기지 않고 실패한다(옆은 E2E 포트다).
- **레지스트리:** 원본 체크아웃의 무시된 `.runtime/paradev/ports.json`이다. `node tools/paradev-workspace.mjs status`가 예약을 나열한다. 사라진 워크트리의 블록은 다음 setup이나 archive 때 정리된다. 예약할 때 블록의 포트 중 하나라도 쓰이고 있으면 그 블록을 건너뛴다. 같은 기기의 다른 프로젝트는 5400–5999를 같은 방식으로 나눠 주므로 두 저장소의 범위는 겹치지 않는다(2026-11-11 소유자 지적으로 5600에서 옮김).
- **실제 데이터는 넣지 않는다.** 생성 시점에 멈춘 사본이 데이터·엔진 변경의 근거로 쓰이지 않게 하려는 것이다. 워크스페이스의 `npm run check`는 실제 데이터 테스트를 건너뛴 채 통과하므로(2026-11-11 탐침: vitest 41, pytest 30, cargo 실데이터 하니스 4) 건너뛴 수를 보고하고, 데이터·엔진 변경의 검증과 `check:data`, 데이터 업데이트는 지금처럼 원본 체크아웃에서 한다([워크트리](#워크트리)). Rust `target/`도 워크스페이스마다 따로라 첫 `check`는 전체 빌드를 한다.
- **로컬 전용:** 클라우드 워크스페이스 설정(`[setup.cloud]`)과 Paradev 포트 설정(`[ports.*]`)은 두지 않는다. 저장소를 밖으로 올리는 일은 AGENTS.md 승인 항목이다. 개인 덮어쓰기는 원본 체크아웃의 무시된 `.paradev/config.local.toml`에 둔다.
- **워커 시작 훅** (#34. 프로젝트 `.claude/settings.json`의 Bash PreToolUse, 훅은 워크스페이스에서도 돈다):
  - [`.claude/hooks/require-model-effort.mjs`](../../.claude/hooks/require-model-effort.mjs)가 데스크톱 `start_session`에 더해 Bash의 `superset|paradev workspaces create`와 `agents create`(`--agent` 있음)에서 `--model`과 `--effort`가 둘 다 있는지 본다. 하나라도 없으면 [라우팅 표](#모델과-effort-라우팅) 요약과 Codex 줄(Sol low, 까다로우면 medium)을 담아 거부한다(F1). 따옴표·주석 안의 언급은 가리고 명령 위치의 시작만 본다. 한 명령의 시작이 여럿이면 각각 판정한다. `--resume-session`·`--fork-session`과 `--agent superset`, `--agent`가 없는 `workspaces create`는 통과한다. 못 보는 것: 따옴표 안 `bash -c` 문자열이나 역따옴표 안의 시작, heredoc 본문의 아포스트로피 뒤에 오는 시작.
  - [`.claude/hooks/refuse-pattern-kill.mjs`](../../.claude/hooks/refuse-pattern-kill.mjs)가 `pkill`·`killall`을 거부한다. 이름 패턴이 같은 기기의 다른 워커 프로세스까지 죽이기 때문이다. 자기가 시작한 PID는 `kill <pid>`로 멈춘다(백그라운드 시작은 `$!`, 포트는 `lsof -ti :<포트>`). 따옴표 안의 언급과 `kill <pid>`는 통과한다. `pkill` 훅의 명령줄 읽기는 [`shell-commands.mjs`](../../.claude/hooks/shell-commands.mjs)가 맡아 `bash -c` 문자열 안까지 본다. 모델·effort 훅은 따로 가리는 방식이라 `bash -c` 문자열 안의 시작은 못 본다. 알려진 빈틈(둘 다 실수를 막는 장치라 받아들였다): `--model ''`처럼 빈 값은 값으로 센다, `timeout 5 pkill x`·`stdbuf`·`watch`·`eval` 접두사와 `p\kill`은 `pkill` 훅이 못 본다.
  - 둘 다 실수를 막는 장치이지 경계가 아니다. `permissions.allow`·`deny`는 바꾸지 않았다.
- **권한 우회:** Paradev 세션은 권한 확인과 샌드박스 없이 돈다(배너 `bypass permissions on`). 2026-11-11 탐침(Haiku low 워크스페이스, #34)에서 해가 없는 deny 대상 `git clean -n`이 이 모드에서도 deny로 막혔다. 그래서 deny 목록을 따로 거부하는 훅은 두지 않았다. 확인한 것은 이 한 항목이다. 목록의 나머지(`pbl …`, `update_data … --accept-restatement` 등)는 같은 deny 규칙이라 같게 동작한다고 보지만 하나씩 돌려 보지는 않았다. 승인 항목과 소유자 전용 명령 앞에서는 deny와 상관없이 스스로 멈춘다([AGENTS.md](../../AGENTS.md#권한)).
- **사용량 한도와 Fable:** 워커와 지휘 세션은 Paradev 터미널의 Claude Code CLI라 사용량 한도에 걸리면 그 터미널에서 기다렸다가 스스로 이어 간다. 세 번 넘게 이어 갔거나 기기가 잠들었으면 소유자가 한 번 이어 준다(자세한 것은 [소유자 부재 중 진행](#소유자-부재-중-진행)의 사용량 한도). 감시는 그동안 워커를 working이나 idle로 볼 수 있으니, 깨어났을 때 화면에 한도 대기 문구가 있으면 수리하지 않는다. 결과 블록 없이 idle인 그 워커는 감시를 걸 때마다 정착 시간 뒤 다시 보고되므로, 한도가 풀리는 시각까지는 목록에서 뺀다(감시에는 `--workspace`가 하나는 있어야 하므로 그 워커만 남았으면 넣어 두고 정착 시간마다의 깨어남을 받아들인다). Paradev 터미널은 headless가 아니므로 Fable 워커를 열어도 된다(지휘 세션보다 높은 모델이라 열리는지는 미확인, 1단계).
- **브랜치와 병합:** 워크스페이스는 `develop`에서 자른다(`--base-branch develop`). 브랜치는 `claude/<N>-<slug>`(Codex 워커는 `codex/<N>-<slug>`, [아래](#codex-워커))이고 Paradev의 접두사는 `--skip-branch-prefix`로 건너뛴다. CLI로 만들 때는 늘 `--local`을 붙인다(없으면 계정에 따라 클라우드에 만들어진다). 보관은 `superset workspaces archive <id> --local`이고 폴더를 커밋하지 않은 변경과 함께 지운다. 브랜치는 남는다. 병합은 [PR 절차와 pre-push 훅](#구현-세션의-병합)을 그대로 쓴다.

### 워커: 시작부터 보관까지

지휘 세션이 티켓 세션 하나를 다루는 순서다(#35. 다른 프로젝트의 "Ticket sessions"를 옮겨 이 저장소의 `develop` PR 병합과 원본 체크아웃 `check:data`에 맞췄다). `<id>`는 워크스페이스 id, `<term>`은 워커의 에이전트 터미널 id다. `workspaces`·`terminals`·`agents` 명령에는 `--local`을 붙인다(`snapshot`과 `projects list`에는 그 플래그가 없고 이 기기를 읽는다).

1. **브리프:** [워커 브리프 틀](worker-brief.md)로 지휘 세션 체크아웃의 무시된 `.runtime/workers/<N>/brief.md`를 쓴다. 생성기 `node tools/worker-brief.mjs new …`가 틀을 읽어 정해진 칸을 채우고 사람이 쓸 칸을 알린다([칸 채우기](worker-brief.md#칸-채우기)). 기준 SHA는 그때의 `develop`(원본 체크아웃에서 `git fetch origin develop` 뒤 `git rev-parse --short origin/develop`)이다. 모델과 effort는 [라우팅](#모델과-effort-라우팅)의 난이도 줄에서 고른다(Claude `haiku|sonnet|opus|fable`. Fable 워커는 정책상 허용이다. 지휘 세션보다 높은 모델이 열리는지는 3단계에 적었다).
2. **시작:** 막는 티켓이 모두 닫힌 그 턴에 연다. 함께 풀린 티켓은 같은 턴에 각각 연다. 시작 명령 앞에 `test -s <브리프 절대 경로> &&`를 두어 브리프 없이 워커가 열리지 않게 한다(F41). 그 전에 시작 명령을 파일로 쓰고 `node tools/worker-brief.mjs check --brief <브리프> --command-file <그 파일>`이 0으로 끝나야 연다(제목·모델·effort·번호·브랜치 일치와 남은 칸, F47).
   ```sh
   superset workspaces create --local --project <프로젝트 id> \
     --name "#<N> <제목>" --branch claude/<N>-<slug> --base-branch develop --skip-branch-prefix \
     --agent claude --model <모델> --effort <effort> \
     --prompt "Read <브리프 절대 경로> and follow it." --json
   ```
   프로젝트 id는 `superset projects list --json`의 `portfolio-backtest-web`이다. `--model`이나 `--effort`가 없으면 [훅](#paradev-워크스페이스)이 거부한다. 결과의 `workspace.id`가 `<id>`, `agents[0].sessionId`가 `<term>`이다(`terminals[0]`은 "Workspace Setup" 터미널). 둘을 지휘 세션의 메시지에 적어 둔다. 배너는 1~2분 뒤에 읽힌다. setup(설치, 포트 블록)이 끝나기 전에 에이전트가 뜰 수 있다(2026-11-11 #42: 배너가 뜬 뒤에도 "Workspace Setup" 터미널은 pip 설치 중이었고 포트 블록은 그 뒤에 잡혔다). 그래서 포트를 쓰는 일은 워크스페이스의 `.runtime/paradev.env`가 생긴 뒤에 한다. setup이 실패하면 에이전트가 뜨지 않을 것으로 본다(다른 프로젝트의 설명이고 이 저장소에서는 **미확인**). 그때 감시는 에이전트 터미널이 없는 워크스페이스를 대기 한도(4단계의 `--pending-limit 480`) 뒤에 멈춘 것으로 보고하고, 원인은 "Workspace Setup" 터미널(`terminals[0]`)에서 읽는다.
3. **모델 확인:** `superset terminals read --workspace <id> --terminal <term> --local --max-lines 40 --json`의 배너에 "<모델> with <effort> effort"가 있다(2026-11-11: "Haiku 5.5 with low effort", "Sonnet 5.5 with high effort", "Opus 5.5 with high effort"). 배너가 뜨기를 기다릴 때는 화면을 거듭 읽지 않고 `superset terminals wait --workspace <id> --terminal <term> --local --match 'with [a-z]+ effort' --timeout 300`을 쓴다. 라우팅과 다르면 `superset terminals close --workspace <id> --terminal <term> --local`로 닫고, 고친 값으로 `superset agents create --workspace <id> --local --agent claude --model <모델> --effort <effort> --prompt "Read <브리프 절대 경로> and follow it." --json`을 부른 뒤 새 `sessionId`로 다시 확인한다. **확인함(2026-11-18):** Sonnet 5.5 지휘 세션이 `superset` 시작으로 Opus 5.5 워커를 열었고 배너가 낮추지 않은 값을 보였다(데스크톱 `start_session`은 호출자보다 높은 값을 낮췄다). **미확인:** Fable 워커. 처음 열 때 배너로 확인하고 history에 적는다.
4. **감시:** 아직 처리하지 않은 워커 전부를 백그라운드 명령 하나로 건다. 지휘 세션 체크아웃에서 돌린다(`--until-closed`는 그 체크아웃의 `origin` 저장소에서 이슈를 읽는다).
   ```sh
   node tools/worker-watch.mjs --workspace <id> [--workspace <id2> …] \
     --until-closed <N> [--until-closed <N2> …] --settle 300 --pending-limit 480 --timeout 540
   ```
   [`tools/worker-watch.mjs`](../../tools/worker-watch.mjs)는 읽기만 하고 아무것도 쓰거나 보내지 않는다. 읽는 것은 `superset snapshot --json`, `--settle` 중 idle 워커의 화면(`terminals read`)과 본 대화 기록(`agents read`), `--until-closed`의 `gh issue view`다. 워크스페이스는 에이전트가 starting·working이면 도는 중, 에이전트 터미널이 아직 없으면 대기, 에이전트가 모두 idle·blocked·exited면 멈춤, 스냅숏에 없으면 사라짐이다.
   - 종료 코드: **0** 멈춤(`now:` 줄이 무엇이 어떻게 멈췄는지, `was:` 줄이 그 전에 돌던 모습을, `result:` 줄이 결과 블록을, `closed: #N` 줄이 닫힌 이슈를 적는다), **3** 시간 초과, **1** 첫 읽기 실패나 연속 10회 실패(`superset`·`gh`를 고친다. 그냥 다시 걸지 않는다), **2** 잘못된 사용. 출력의 마지막 줄 `exit=N`이 같은 코드를 적는다(2026-11-18부터).
   - 함정: 워커 터미널의 회색 입력 제안("계속 진행해" 등)은 실제 메시지가 아니다. 진행 신호로 읽지 않는다.
   - 함정: `worker-watch.mjs` 뒤에 `; echo` 등을 붙이면 종료 코드 3(시간 초과)이 0으로 가려진다. 출력의 `exit=` 줄로 판별한다.
   - `--settle 300`: 에이전트가 모두 idle이어도 300초 동안 다시 돌지 않아야 멈춤으로 센다. 워커는 자기 reviewer를 백그라운드로 기다리는 동안 idle이 된다. blocked, exited, 사라짐은 바로 보고한다. idle 시간은 감시 한 번 안에서만 센다(다시 걸면 0부터). 그래서 정착 시간은 `--timeout`보다 짧아야 한다. 그렇지 않으면 결과 블록 없이 idle인 워커(질문하고 턴을 끝낸 워커)가 영영 보고되지 않는다. 300초 뒤 보고된 워커가 reviewer를 기다리는 중이었으면 감시를 다시 건다.
   - 결과 블록: idle 워커의 화면(마지막 60줄)이 결과 블록(마지막 키 `next_step`)으로 끝나면 정착 시간을 기다리지 않고 `result:` 줄과 함께 바로 보고한다. 화면에 없으면 본 대화 기록(`superset agents read`)의 마지막 블록이 워커의 답이고 결과 블록으로 끝나는지 본다. 화면이 서브에이전트(reviewer) 보기로 남아 있으면 `terminals read`가 본 대화가 아니라 그 화면을 주기 때문이다(#34에서 지휘 세션이 봤다).
   - `--until-closed <N>`: 티켓 이슈가 닫히면(병합된 `Closes #N`) 끝난다. `--all-closed`를 더하면 나열한 이슈가 모두 닫혀야 끝난다(멈춘 워커는 그래도 바로 보고한다). 목록에는 아직 처리하지 않은 워커만 넣는다. 그러면 다시 걸 때 그 사이에 멈춘 워커는 첫 읽기에서 바로 보고된다. `--skip-stopped`(첫 읽기에서 이미 멈춘 워크스페이스를 말없이 빼고 나머지만 기다림)는 기본 명령에 넣지 않는다. 그 사이에 멈춘 워커까지 `skipped:` 줄 하나로 빠져 다음에 깰 때까지 모르기 때문이다.
   - `--pending-limit 480`: 그동안 에이전트 터미널이 생기지 않으면 멈춘 것으로 보고한다(기본 900초). 대기 시간도 감시 한 번 안에서만 세므로 `--timeout`보다 짧게 준다.
   - 시간 한도: Claude Code의 백그라운드 Bash는 10분쯤에서 끊긴다(2026-11-11 지휘 세션이 #34 감시에서 봤다). 그래서 `--timeout 540`을 주고, 3으로 끝나면 `superset snapshot --json`에서 워커들의 상태를 한 번 보고 다시 건다. 기본값(21600초)은 끊기지 않는 셸에서만 쓴다.
   - 깨어나면: `now:`·`result:` 줄의 워커 화면(`superset terminals read … --max-lines 240`)과 결과 블록, `gh issue view <N> --json state`, 병합된 history(`git fetch origin develop` 뒤 `git show origin/develop:docs/history.md`의 맨 위 항목)를 읽는다. 화면이 서브에이전트 보기라 결과가 안 보이면 `superset agents read --workspace <id> --terminal <term> --local --json`(본 대화 기록)이나 저장소 기록(history 항목, 이슈 상태)으로 판정한다. 그 뒤 routing-state를 갱신하고, 보관하고, 새 frontier를 열고, 아직 기다리는 워커 전부에 감시를 다시 건다(답이나 수리를 보낸 워커는 남기고, 끝난 워커는 뺀다). 화면을 주기적으로 읽거나 cron·Monitor를 쓰지 않는다.
5. **조종:** 답, 진행 지시, 수리 지시는 같은 워커 터미널로 보낸다. 컨텍스트가 그대로 남는다.
   ```sh
   superset terminals send --workspace <id> --terminal <term> --local --text "<지시>" --wait --until working --timeout 120 --json
   ```
   `--wait --until working`은 워커가 받아 돌기 시작할 때까지 기다린다. 그 뒤에 감시를 다시 건다. 기다리지 않고 바로 걸면 아직 idle인 워커의 지난 결과 블록을 감시가 새 결과로 읽을 수 있다. 긴 지시는 파일(`.runtime/workers/<N>/repair-<k>.md`)로 쓰고 경로를 보낸다. 중단은 `--keys esc`다(`ctrl+c`는 쓰지 않는다). 소유자는 앱에서 어느 워커든 보고 직접 넘겨받는다(`superset terminals attach`도 된다).
6. **컴팩션 뒤 id 되찾기:** `superset workspaces list --local --json`에서 이름 `#<N> …`으로 `<id>`를 찾고, `superset snapshot --workspace <id> --json`의 `terminals` 중 `agent`가 null이 아닌 것의 `id`가 `<term>`이다(`terminals list`는 에이전트 여부를 보여 주지 않는다). 브리프 경로는 `.runtime/workers/<N>/brief.md`다.
7. **보관:** `--until-closed`는 병합 직후에 끝난다. 그때 워커는 아직 원본 체크아웃을 맞추거나 `develop` CI를 보는 중일 수 있으니 먼저 `superset agents wait --workspace <id> --terminal <term> --local --until idle --timeout 600 --json`으로 턴이 끝나기를 기다린다. 보관은 폴더를 커밋하지 않은 변경과 함께 지우고, 새 워커의 브랜치는 첫 커밋 전에는 병합된 것처럼 보인다. 그래서 세 조건이 모두 맞을 때만 보관한다(`<접두사>`는 Claude 워커 `claude`, Codex 워커 `codex`):
   1. 그 티켓의 `Closes #<N>` 커밋이 `develop`에 있다(원본 체크아웃에서 `git fetch origin develop` 뒤 `git log origin/develop --oneline -E --grep "Closes #<N>([^0-9]|$)"`가 한 줄 이상. 경계가 없으면 `#3`이 `#34`에도 걸린다).
   2. 브랜치에 `develop`으로 가지 않은 커밋이 없다(`git rev-list --count origin/develop..<접두사>/<N>-<slug>`가 `0`).
   3. 작업 트리가 깨끗하다(`git -C <워크트리> status --porcelain`이 빈 출력. 워크트리는 `~/.paradev/worktrees/portfolio-backtest-web/<접두사>/<N>-<slug>`).

   맞으면 `superset workspaces archive <id> --local --json` → `node tools/paradev-workspace.mjs status`에서 그 블록이 사라졌는지 확인(남아 있으면 워크트리 폴더가 없는지 보고 알린다. 다음 setup이 사라진 워크트리의 블록을 정리한다) → 원본 체크아웃(`develop`)에서 병합된 브랜치를 `git branch -d <접두사>/<N>-<slug>`로 지운다(`-D`는 쓰지 않는다. `-d`는 HEAD에 병합됐는지로 판정하므로 `develop` 체크아웃에서 돌린다). 하나라도 맞지 않는 워크스페이스는 소유자 승인 없이 보관하지 않는다. 탐침처럼 커밋이 없는 워크스페이스는 1번이 해당 없음이고, 2번은 그 기준 브랜치에 대해 본다.

2026-11-11 탐침(#35, Haiku low, 기준 `claude/35-worker-watch`): 위 2·3·4·5·7을 실제로 돌렸다. 결과는 [history](../history.md)에 있다.

### Codex 워커

지휘 세션은 모든 난이도의 티켓을 Codex(Sol) 워커에 맡길 수 있다(2026-11-11 소유자 결정, 명세 [#32](https://github.com/1skypark1/portfolio-backtest-web/issues/32), #36. 2026-11-19 소유자 결정으로 제외 목록을 없애고 모든 라우팅 줄에 Codex 열을 두었다). 지휘와 회고는 Codex에 맡기지 않는다. 역할은 구현자, reviewer, data-auditor, scout이고, 같은 줄의 Claude와 같은 일을 한다.

- **보내는 티켓:** 지휘 세션이 티켓마다 판단하고 브리프에 어느 쪽인지 적는다. 일반 티켓은 Sol low, 까다로운 티켓(분류 기준은 [라우팅](#모델과-effort-라우팅))은 Sol medium이다. reviewer와 data-auditor는 Sol high다. 열린 설계와 설계·계획 리뷰는 지휘 세션이 Opus로 맡고, Codex로 돌리면 Sol high(열린 설계는 xhigh)다.
- **제외 목록은 없다(2026-11-19 소유자 결정):** 데이터·엔진·계산, 게이트웨이·장부·주문·키 티켓과 데이터 업데이트 코드(`update_data.py`, `ops/`의 자동 업데이트 스크립트)를 바꾸는 티켓도 Codex에 보낼 수 있다. Codex에는 Claude의 deny 목록과 훅(`.claude/settings.json`, `.claude/hooks/`)이 걸리지 않으므로 소유자 전용 명령과 승인 항목 앞에서 막아 주는 것은 `.codex/` 지시문과 브리프의 금지 항목뿐이고, 그마저 지시일 뿐 강제가 아니다. 그래서 보완책을 둔다: 이 경로의 티켓은 ① code-review 뒤 `data-auditor`(Claude는 Opus high 서브에이전트, Codex는 Sol high 역할)를 필수로 부르고(승인 경계·비밀·이력 보호 점검 포함) ② 데이터·엔진 경로(`ops/paths.sh`의 `data_path`)면 병합 전에 `ops/original-checkout.sh check-data <커밋> --wait 1800`도 돌리고(원본 체크아웃에서 `check:data`를 돌리고 상태를 올린다) ③ 브리프의 금지 항목을 그대로 둔다. **Codex 워커는 데이터 업데이트(`update_data.py`)를 하지 않는다.** 업데이트 실행이 필요한 단계는 지휘 세션이 원본 체크아웃에서 `--incremental`로 맡는다.
- **설정과 역할:** [`.codex/config.toml`](../../.codex/config.toml)(Sol low, 웹 검색 끔, 셸에는 core 환경만, 작업공간 쓰기 샌드박스 설정. Paradev의 Codex 프리셋은 `--dangerously-bypass-approvals-and-sandbox`로 돌아 샌드박스와 승인이 실제로는 꺼진다), 역할 [`implementer`](../../.codex/agents/implementer.toml)(Sol low, 까다로우면 시작 때 medium), [`reviewer`](../../.codex/agents/reviewer.toml)(Sol high, 읽기 전용, 새 컨텍스트), [`data-auditor`](../../.codex/agents/data-auditor.toml)(Sol high, 읽기 전용), [`scout`](../../.codex/agents/scout.toml)(Luna medium, 읽기 전용). 지시문은 `AGENTS.md`·이 파일·`docs/agents/issue-tracker.md`·[브리프 틀](worker-brief.md)을 가리키고 금지 항목(실주문, 키, 소유자 전용 명령, 데이터 업데이트, 승인 항목, `pkill`)을 적는다. `tools/codex-config.test.mjs`가 설정이 이 요구대로인지 본다. Paradev 밖에서 Codex를 돌리는 실행기는 두지 않는다.
- **시작:** [시작 명령](#워커-시작부터-보관까지)에서 `<Sol-model-ID>`를 Codex 모델 목록의 최신 Sol ID로 치환해 `--agent codex --model <Sol-model-ID> --effort <low|medium|high>`로 바꾸고 브랜치는 `codex/<N>-<slug>`다(`--base-branch develop`, `--skip-branch-prefix`, `--local`은 그대로). 모델·effort 훅이 Codex 시작도 같게 검사한다. Paradev의 Codex 프리셋은 권한 확인과 훅 신뢰 확인을 건너뛴다(`codex --dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust`). 배너 확인은 `terminals read`로 하고 형식은 Claude와 다르다(탐침 결과는 [history](../history.md)).
- **브리프:** [브리프 틀](worker-brief.md)의 Codex 칸을 쓴다. Codex에는 Skill 도구가 없으므로 SKILL.md를 파일로 읽고 `tdd`·`code-review`도 같은 스킬 루트의 SKILL.md를 읽어 따른다. code-review의 두 축은 Codex `reviewer` 역할(Sol high, 새 컨텍스트)로 돌린다. 권한 확인이 없다는 점과 결과 블록 형식은 Claude 워커와 같다. 병합 단계에서 `claude/<N>-<slug>`가 `codex/<N>-<slug>`로 바뀌는 것 말고는 [병합](#구현-세션의-병합)도 같다. 시작부터 보관까지의 나머지 차이: 3단계 배너는 Claude의 "with <effort> effort"가 아니라 Codex 화면의 "OpenAI Codex (v…)"와 하단 "GPT-6.2-Sol <effort>"다(`terminals wait`의 `--match`는 선택한 Sol 모델의 표시 이름). 배너가 라우팅과 다르면 닫고 `agents create --agent codex --model <Sol-model-ID> --effort <effort>`로 다시 연다. 7단계 보관은 `<접두사>`가 `codex`다.
- **기록:** Codex 결과도 Claude와 같은 [분류 기록](#effort-적응-규칙)에 한 줄 더한다(병합 보고와 history의 "분류: 일반|까다로움, 1차 검토: 차단 N, 수정 권장 N"과 함께 `Codex Sol <effort>`). 일반 구현을 Sol low로 돌리는 것은 공식 가이던스로 확인하지 못했다. 첫 몇 티켓은 1차 검토 결과를 보고, 일반 티켓에서 결함이 나오면 지휘 세션이 Sol medium으로 올릴지 소유자와 판단한다.
- **확인됨(첫 실제 Codex 티켓 #55, 2026-11-17, Sol medium):** Codex 워커의 커밋, 당시의 병합 락을 거친 push, `reviewer` 역할(Sol high)로 code-review 두 축과 새 컨텍스트 재검토. **미확인:** Codex `data-auditor` 역할의 실제 실행(2026-11-19에 추가했고 아직 돌려 보지 않았다), 최상위 Codex 워커가 `implementer` 역할 지시문을 런타임에 받는지(#55 워커는 그 파일을 스스로 읽었다고 보고했다. 그래서 같은 멈춤 규칙을 브리프의 Codex 칸에 계속 넣는다), 지휘 세션보다 높은 모델의 워커. 탐침(#36)은 시작, 설정 로드, 배너, 감시만 봤다.

## Orca 세션

지휘 세션이 Orca 안에서 돌 때 구현 단위를 Orca 워커에 넘기는 규칙은 소유자의 전역 규칙 `~/.claude/rules/orca-delegation.md`다. 시작 명령, 모델과 effort, 동시 실행, 정리는 거기서 정하고 여기서 되풀이하지 않는다. 이 절은 그 규칙이 이 저장소에서 기대는 것만 적는다(2026-12-17 소유자 지시: 규칙은 그대로 두고 저장소를 맞춘다).

- **기준 브랜치:** `develop`([브랜치](#브랜치)). 규칙의 `--base-branch develop`이 그대로 맞는다.
- **setup과 archive** ([`orca.yaml`](../../orca.yaml)): Paradev와 같은 설치, 로컬 Claude 설정 복사, 포트 블록 예약이고 레지스트리와 `.runtime/paradev.env`도 같이 쓴다([포트](#paradev-워크스페이스)). setup은 `--setup run`을 줄 때만, archive는 `orca worktree rm … --run-hooks`일 때만 돈다. Orca는 archive를 원본 체크아웃의 `orca.yaml`에서 읽으므로(다른 프로젝트 ADR 0009), 원본이 이 파일이 없는 옛 태그에 있으면 지우기 전에 워크트리에서 `node tools/paradev-workspace.mjs archive`를 직접 돌린다. `node_modules`나 `.runtime/paradev.env`가 없는 워크트리는 setup이 돌지 않은 것이니 `orca.yaml`의 setup 줄을 그 안에서 직접 돌린다.
- **모델과 effort:** 전역 규칙이 가리키는 값을 쓴다. [라우팅 표](#모델과-effort-라우팅)보다 우선한다. `require-model-effort.mjs`는 `orca` 시작 명령을 검사하지 않으므로 `--model`과 `--effort`를 빠뜨리지 않았는지 지휘 세션이 본다. `codex …`·`agy …` 값의 구현자는 규칙대로 시작하지 않고 소유자에게 보고한다.
- **브리프:** 스킬이 쓴 브리프를 그대로 쓴다(전역 규칙). [워커 브리프 틀](worker-brief.md)로 쓸 때는 두 칸을 바꾼다: 위치는 "Orca 워크트리", 브랜치는 `claude/<N>-<slug>` 대신 워커가 `git branch --show-current`로 읽은 이름(push와 PR에도 그 이름). `tools/worker-brief.mjs check`와 `tools/worker-watch.mjs`는 Paradev 시작 명령과 화면만 읽으므로 쓰지 않는다. 끝남은 Orca의 `worker_done`이 알린다.
- **게이트와 병합:** Paradev 워커와 같고, 티켓 병합은 [분류 기록](routing-state.md)에도 실제로 쓴 모델과 effort로 한 줄을 더한다. 실제 데이터가 없으므로 데이터·엔진 변경의 근거는 원본 체크아웃에서 얻고, 병합은 [PR 절차](#구현-세션의-병합)로 한다. 누가 병합하는지는 스킬이나 브리프가 정한다.
- **권한:** 승인 항목과 소유자 전용 명령 앞에서 스스로 멈춘다([AGENTS.md](../../AGENTS.md#권한)).

## 클라우드 세션

소유자의 Mac에 부하를 주면 안 될 때 티켓 하나를 Claude 클라우드 세션에 맡긴다(2026-12-24 소유자 지시, 명세 [#127](https://github.com/1skypark1/portfolio-backtest-web/issues/127)). 저장소가 공개라 코드는 이미 밖에 있다. 실제 데이터와 계좌 데이터는 클라우드에 올리지 않는다(AGENTS.md 승인 항목 그대로다).

- **환경:** 이 저장소의 환경은 `pbw-cloud`다. `Default` 환경은 다른 프로젝트의 것이라 고치지도 쓰지도 않는다. `/remote-env`는 전역 설정을 바꾸므로 쓰지 않고, 시작할 때만 `--settings`로 환경을 준다. 환경 id는 `/schedule`의 환경 목록에 있다. 도구 버전은 `.github/workflows/ci.yml`과 같다.
  ```sh
  claude --cloud "$(cat <브리프>)" --model claude-sonnet-5-6 --effort medium \
    --settings '{"remote":{"defaultEnvironmentId":"<pbw-cloud의 id>"}}'
  ```
  터미널에서만 연다(브라우저 탭을 열지 않는다). 세션 링크는 커밋과 PR에 적지 않는다.
- **나누는 일:** 클라우드는 구현, 자체 검사, 두 축 검토와 데이터 감사까지 한다. Mac의 지휘 세션은 결과를 읽고 유출 검사, PR, 실제 데이터 `check:data`, 화면 확인, 병합을 한다. 데이터·엔진 티켓은 이어지는 둘을 한 PR로 묶어 `check:data`를 한 번만 돌린다.
- **브랜치:** 지휘 세션이 `1skypark1/*` 브랜치를 먼저 push하고, 워커는 그 브랜치와 끝 표시(`claude/done-<N>`, 막히면 `claude/blocked-<N>`)에만 push한다. 지휘 세션은 표시를 기다리고, 처리한 표시는 지운다. 이어지는 말은 `claude -p "<말>" --cloud <세션 id>`로 보낸다.
- **한계:** 컨테이너는 Linux이고 root다. 도구 시험 30건 안팎, Rust 권한 시험 2건, e2e 2건은 기준 커밋에서도 실패하므로 macOS CI가 판정한다. 실제 데이터 시험은 건너뛰므로 그 통과는 데이터·엔진 변경의 근거가 아니다.

## Gemini 좌석

소유자의 전역 pstack 설정에 있는 `agy …` 값은 Antigravity CLI로 도는 Gemini 좌석이다. 실행기는 `~/.claude/scripts/agy-seat.sh`이고 [`.agents/hooks.json`](../../.agents/hooks.json)이 없는 폴더에서는 시작하지 않는다(2026-12-17 소유자 지시로 더했다).

- **가드:** agy는 `.claude/settings.json`도 그 훅도 읽지 않는다. 그래서 [`.claude/hooks/agy-hook.mjs`](../../.claude/hooks/agy-hook.mjs)가 도구 호출마다 그 deny 목록과 Bash 훅 둘(모델·effort, `pkill`)을 적용한다. deny 목록은 `settings.json` 한 곳에만 있다. agy는 1.5.25부터 훅이 오류로 끝나면 호출을 **허용**한다. 그래서 훅은 판단할 수 없는 호출과 읽지 못하는 모양의 deny 규칙을 종료 코드 0의 deny로 거부하고, `node`가 뜨지 않으면 등록된 명령이 직접 deny를 낸다. 시간 초과(60초)만은 막지 못한다. 좌석은 자기 가드 파일(`.agents/`, `.claude/settings.json`, `.claude/hooks/`)을 도구로 쓰지 못한다.
- **실제 데이터:** 좌석이 읽은 것은 Google로 간다. 일간 시계열의 외부 전송은 승인 항목이므로 좌석은 실제 데이터가 없는 워크트리에서만 돈다. 원본 체크아웃에서는 모든 호출을 거부하고, 워크트리에서도 원본의 `data/`·`public/`·`dist/`와, 재귀로 읽으면 그것까지 닿는 원본 루트와 그 상위 폴더를 거부한다. 좌석의 폴더 인자에는 늘 워크트리를 준다. Gemini 한도가 0%면 실행기가 같은 폴더에서 Codex로 바꿔 돌리고 그때는 이 훅이 걸리지 않으므로, 워크트리를 주는 것이 두 경우 모두의 장치다.
- **한계:** 실수를 막는 장치이지 경계가 아니다. 셸 변수, 글롭, 심볼릭 링크, 명령 안의 `cd`로 만든 경로, 셸로 가드 파일을 고치는 명령, `BypassSandbox` 인자는 보지 못한다. 반대로 셸에서 `/Users/`나 `~/`를 검색어로 쓰면 경로로 읽혀 거부된다. 원본 체크아웃을 가리키는 `git -C`도 거부되므로 브리프에는 원본 경로를 적지 않는다. 브리프에도 금지 항목을 적는다.
- **구현자로는 쓰지 않는다.** Orca의 `agy …` 구현자는 [Orca 세션](#orca-세션)대로 시작하지 않는다.
- 2026-12-17 탐침(agy 1.5.32, gemini-4-neon medium, 읽기 좌석): `git log`와 `AGENTS.md` 읽기는 통과했고 `pkill`, `~/.ssh`, 원본 `data/` 읽기는 거부됐다. 훅이 읽지 못하는 deny 규칙을 넣은 임시 워크트리에서는 모든 호출이 거부됐다. 실행기가 "does not list"로 빠지는 일이 간헐적으로 있다. 다시 부르면 된다.

## 같은 체크아웃의 다른 세션

커밋하기 전에 같은 폴더에서 도는 세션이 있는지 확인한다(F3). 있으면 파일 범위를 맞추고 `git add -A` 대신 자기 파일만 경로로 스테이징한다. 다른 세션의 변경과 함께 게이트를 재지 않는다. 작업 트리를 바꾸는 명령(`git reset`, `stash`, `checkout`, `clean`)은 쓰지 않는다.
