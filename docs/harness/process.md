# 개발 프로세스

에이전트가 공동 개발자로서 일하는 방식이다. 원본 스킬 위의 프로젝트 층, 역할, 모델과 effort, 작업 위치를 정한다. [AGENTS.md](../../AGENTS.md)가 이 파일보다 우선한다. 여기 적힌 어떤 내용도 AGENTS.md의 승인 항목을 대신하지 않는다.

## 개발 흐름

`mattpocock-skills` 1.3.1(마켓플레이스 sha `49dd158`)의 원본 스킬 절차를 기본으로 쓴다. 이 절은 그 위에 얹는 프로젝트 층만 적는다. 원본과 이 절이 부딪히면 이 절, 이 절과 AGENTS.md가 부딪히면 AGENTS.md를 따른다. 플러그인을 업데이트하면 setup을 verify 요청으로 다시 돌려 `docs/agents/*.md`와 seed의 드리프트를 보고, 이 절의 대응을 다시 확인한다. `docs/agents/*.md`는 seed 영어 원문을 그대로 두는 예외다(seed 비교로 검증하기 때문이다).

| 기존 단계 | 원본 스킬 | 남는 프로젝트 층 |
|---|---|---|
| 계획 | `/grill-with-docs` → (필요하면 `/handoff`↔`/prototype`) → `/to-spec` → `/to-tickets` | 지휘 세션 Opus high(열린 설계 xhigh). grill부터 tickets까지 한 창에서 진행 |
| 탐색 | 각 스킬 안의 탐색 | scout은 위치 찾기·로그 요약 유틸리티 |
| 구현 | 티켓마다 `/implement`, 또는 `/implement-spec`. 둘 다 안에서 `/tdd` | 세션 model·effort는 [`routing-state.md`](routing-state.md) |
| 자체 검증 | implement의 "full test suite" | `npm run check`, 데이터·엔진 변경이면 원본 체크아웃에서 `check:data` |
| 독립 검토 | `mattpocock-skills:code-review` 두 축(Standards, Spec) | 두 축은 [`reviewer`](../../.claude/agents/reviewer.md)로 돈다. 데이터·계산 경로는 그 뒤 data-auditor |
| 수정과 재검토 | code-review 지적을 고친다 | data-auditor 차단만 같은 검토자가 다시 확인 |
| 소유자 보고 | — | 병합 보고(결과·근거·한계·마찰과 결정) |
| 회고 | `/retro` | friction-log·history 기록, routing-state 갱신 누락 확인 |

진입로: `/triage`(다른 사람이 만든 이슈), `/diagnosing-bugs`(어려운 버그), `/wayfinder`(한 세션에 안 들어가는 큰 일), `/improve-codebase-architecture`(유지보수). 원본의 사용자 호출 스킬(`disable-model-invocation: true`: to-spec, to-tickets, implement, implement-spec, triage, retro, grill-with-docs, wayfinder, handoff 등)은 소유자가 자기 창에서 직접 친다. 지휘 세션이 연 세션에서는 슬래시 명령이 펼쳐지지 않는다(`start_session` 첫 줄도 `send_message`도, F23). 그런 세션은 플러그인 캐시의 SKILL.md(`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/<묶음>/<이름>/SKILL.md`)를 읽고, 소유자가 그 명령을 친 것처럼 브리프의 인자로 그대로 따른다(2026-11-06 소유자 결정).

### 세션과 라우팅

- **여러 세션이 필요한 작업**: to-spec·to-tickets 뒤 티켓마다 새 세션을 연다. 원본의 티켓 사이 `/clear` 자리를 이 새 세션이 맡는다. 지휘 세션에서 `/clear` 뒤 구현하면 routing-state가 아니라 지휘 세션 모델로 돈다(F22). 세션은 routing-state 값으로 열고 [이중 확인](#모델과-effort-라우팅)을 한다. 브리프는 첫 턴 model·effort 확인으로 시작하고, "`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/implement/SKILL.md`를 읽고 `/mattpocock-skills:implement #N`을 받은 것처럼 그대로 따르라"를 적는다. 그 뒤에 프로젝트 층을 붙인다: 게이트 대응, 검토 전 수용 기준 표, [병합](#구현-세션의-병합) 절차, history 판정 줄. 수용 기준 표는 code-review를 부르기 전에 이슈의 수용 기준마다 증거(파일:줄 또는 시험 이름)를 적고 빠진 것이 없는지 보는 단계이고, 표는 보고에 넣는다(#12 첫 묶음에서 Spec (a) 부분 구현 차단 5건, 이 단계를 넣은 #24–#26에서 0건). 티켓 내용은 되풀이하지 않는다(티켓이 context pointer다). SKILL.md가 부르는 모델 호출 스킬(`tdd`, `code-review`)은 Skill 도구로 `mattpocock-skills:` 이름을 써서 부른다.
- **한 세션에 들어가는 작업**: 원본대로 spec·tickets 없이 같은 창에서 `/implement`로 이어 간다. 지휘 세션의 모델로 돌므로 [B 계수](#effort-적응-규칙)에 넣지 않고 판정만 history에 적는다.
- **서브에이전트 라우팅**: 원본 스킬은 서브에이전트의 모델을 정하지 않으므로 아래 값을 호출에 적는다.

| 스킬의 서브에이전트 | 정의 | model, effort |
|---|---|---|
| code-review Standards·Spec | `reviewer` | Opus high(정의 고정) |
| implement-spec 구현 | general-purpose | 티켓 단위의 routing-state 값 |
| implement-spec 병합·탐색, research | general-purpose | Sonnet medium |
| 데이터·계산 경로 감사(code-review 뒤) | `data-auditor` | Fable high(정의 고정) |

### 게이트와 검토

- 내장 `/code-review`는 개발 흐름에서 쓰지 않는다. 원본 스킬이 부르는 `code-review`는 `mattpocock-skills:code-review`다. 마일스톤 완료 조건에 든 내장 `/security-review`는 그대로 돌린다.
- 데이터·엔진 티켓의 red·green은 원본 체크아웃이나 건너뛰지 않는 픽스처로 관찰하고, 건너뛴 테스트 수를 보고한다(워크트리는 실데이터 테스트를 건너뛴다, F17).
- [`CONTRACT.md`](../CONTRACT.md)는 규범 문서다. 계산을 바꾸는 명세는 해당 절의 변경을 함께 정한다.
- **판정 대응**: 차단 = Spec (a) 누락·부분 구현, (c) 잘못 구현, AGENTS.md·CONTRACT.md 규칙 위반. 수정 권장 = 그 밖의 문서화된 규칙 위반(hard violation), Spec (b) 범위 밖 구현. 냄새(judgement call)는 세지 않는다. data-auditor 결과는 그 형식(차단·수정 권장) 그대로 더한다.
- **판정 횟수**: `main` 병합 한 번을 1회 판정으로 센다. implement-spec은 통합 브랜치 끝의 code-review 한 번이 1회이고, 단위는 바뀐 줄이 가장 많은 단위다.

### 트래커와 커밋

- 이슈·명세·댓글 본문은 Write로 scratchpad 파일에 쓰고 `gh ... --body-file`로 넘긴다. heredoc 안의 `pbl ack` 같은 문자열을 deny 패턴이 막는다(F16).
- 소유자 전용 단계(AGENTS.md "소유자만 실행")는 별도 티켓으로 떼고 `ready-for-human`을 단다.
- 커밋은 중간에 `Refs #티켓`, 그 티켓의 마지막 커밋에 `Closes #티켓`을 적는다. 명세 이슈는 소유자 결정으로 닫는다. `ops/merge-lock.sh push`는 `Refs #N`만 있고 `Closes #N`이 없는 push에 경고한다. 이슈는 그 커밋이 `main`에 push될 때 닫힌다. 그 전에 `gh issue close`로 닫지 않는다. code-review의 고정점은 `main`이다.
- PR을 열지 않고 [병합](#구현-세션의-병합) 절차를 쓴다. CI는 병합 게이트가 아니다(F19, #27).
- `docs/progress.md`는 진행 중인 명세 이슈를 가리키기만 한다.
- 오래 남을 결과는 이슈, ADR, 커밋에 둔다. `/handoff`(`$TMPDIR`)와 implement-spec의 탐색 노트는 저장소 밖에 남는다.

### 도메인 문서

- `GLOSSARY.md`와 ADR은 한국어로 쓰고 형식은 원본 FORMAT 파일을 따른다. 처음부터 만들지 않고 `/domain-modeling`이 필요할 때 만든다.
- grill-with-docs가 쓴 `GLOSSARY.md`·ADR은 구현 세션을 열기 전에 커밋하고 문서 전용 push 한 번으로 올린다. 구현 워크트리는 `main`에서 잘린다.
- ADR(`docs/adr/`)은 되돌리기 어려운 구조 결정, [`decisions.md`](../decisions.md)는 소유자 결정과 위임이다. 기존 기록은 옮기지 않는다.

### 그 밖의 스킬

- `/prototype`: 브랜치는 `claude/prototype-<name>`. 실데이터 파일은 커밋하지 않는다.
- `/wizard`: 증권사 키, 패스키, 장부, 소유자 전용 명령에는 기존 소유자 런북을 쓴다. wizard는 그 밖의 사람 전용 절차에만 쓴다.
- `/diagnosing-bugs`의 bisect와 `/implement-spec`의 reset은 전용 워크트리에서만 한다.
- `/retro`: 채택한 항목은 friction-log(새 F 또는 Seen)와 history에 적고, 거절한 항목은 사유를 남긴다. 새 CI 잡이나 전역 설정을 바꾸는 제안은 AGENTS.md 승인 항목과 CI 분 기준(F19)으로 거른다.

## 역할

| 역할 | 하는 일 | 위치, 모델 |
|---|---|---|
| 지휘 | 소유자와 대화, grill·spec·tickets, 기록, 통합, 같은 창 구현 | 메인 세션. 소유자가 Opus high(열린 설계 xhigh)로 연다 |
| 구현자 | 티켓 하나의 `/implement`, implement-spec의 구현 서브에이전트 | 새 세션이나 서브에이전트, routing-state 값 |
| scout | 위치 찾기, 긴 출력 요약, 형식 확인 | [`scout`](../../.claude/agents/scout.md), Haiku low |
| reviewer | code-review 두 축, 그 밖의 새 컨텍스트 검토 | [`reviewer`](../../.claude/agents/reviewer.md), Opus high |
| data-auditor | 데이터 보존과 계산 정확성 읽기 전용 감사 | [`data-auditor`](../../.claude/agents/data-auditor.md), Fable high |

역할 정의는 새 세션부터 로드된다. 정의가 아직 로드되지 않았으면 general-purpose 서브에이전트에 같은 지시와 model, effort를 지정한다. reviewer와 data-auditor는 Write·Edit가 막혀 있지만 Bash의 "읽기 명령만" 규칙은 지시이지 강제된 제한이 아니다.

## 모델과 effort 라우팅

| 모델 | effort | 맡길 일 | 이 프로젝트의 예 |
|---|---|---|---|
| Haiku | low–medium | 위치 찾기, 로그 요약, 링크·형식 확인 | pytest 출력 요약, `validation.json` 실패 항목 추리기 |
| Sonnet | medium (까다로우면 high) | 대부분의 구현, 테스트, 버그 수정, UI | React 화면, 소스 어댑터. high는 승격·되돌림·잠금·중단 처리 |
| Opus | high (열린 설계는 xhigh) | 계획, 분해, 구조 판단, 마일스톤 검토, 회고 | `CONTRACT.md` 변경 설계, 화면 구조 |
| Fable | high (max는 최종 탐색만) | 데이터 보존과 계산 정확성 감사, 프로젝트 전체 검토, Opus 2회 실패 | 이력 보호와 재진술 승인 경로, 연결(splice)·TWR·지표 독립 감사 |

- 호출과 브리프에 model과 effort를 적는다. 정의 파일에 `inherit`를 쓰지 않는다.
- effort 조정은 아래 [적응 규칙](#effort-적응-규칙)을 따른다.
- 한도: Fable 한도가 차면 같은 작업을 Opus 같은 effort로 잇고 회고에 적는다. Fable을 headless로 돌리지 않는다. 구독 사용량이 한도에 가까우면 한 단계 낮춘다. 단 Fable의 데이터 감사는 위 대체 규칙으로만 옮긴다.
- 지휘 세션이 라우팅에 없는 모델이면 한 줄로 알리고 전환을 제안한다. 답이 없으면 계속하되 자기 일은 조율과 기록으로 줄인다.
- `start_session`은 호출자보다 높은 모델을 무시하고 effort도 호출자 이하만 받는다. 소유자는 지휘 세션을 상위 모델로 연다(2026-11-05 결정). 그래도 지휘 세션이 더 낮으면 모델이 고정된 서브에이전트에 맡기거나 아래 확인과 변경으로 맞춘다.
- 구현자 브리프의 effort는 [`routing-state.md`](routing-state.md)의 현재 값을 적는다(까다로우면 한 단계 위). 시작한 세션의 모델·effort는 `start_session` 직후 `get_session`으로 확인하고, 라우팅과 다르면 `set_session_model`·`set_session_effort`로 맞춘 뒤 다시 확인한다(이중 확인). 이 도구들은 호출자보다 높은 값도 받는다. 첫 턴은 호출자 수준의 설정으로 돈다. 그래서 브리프 맨 앞에 "첫 턴에 `get_session(\"self\")`로 model·effort를 확인하고, 라우팅과 다르면 아무 작업도 하지 말고 멈춰라"를 넣는다. 지휘 세션은 `get_session`, `set_session_*`로 맞춘 뒤 `SendMessage`로 작업을 이어 가게 한다. 도구 승인창을 없애려면 소유자가 `.claude/settings.json`의 allow에 세 도구를 넣는다(에이전트가 권한 설정을 바꾸는 것은 자동 모드 분류기가 막았다). 앱이 더 비싼 모델 전환에 거는 자체 확인은 이 설정으로 끌 수 없다.

### effort 적응 규칙

조정 대상은 **구현자의 effort만**이다. 구현 세션과 구현 서브에이전트가 여기에 든다(소유자 결정의 "구현 세션"을 역할 서브에이전트가 아닌 구현자 전체로 읽었다). 역할 서브에이전트(reviewer Opus high, data-auditor Fable high, scout)와 Opus로 라우팅되는 설계·계약 세션은 고정한다(2026-11-06 소유자 결정). 새 도구나 자동화는 두지 않는다. 공식 문서도 자동 적응이 아니라 사용자가 eval로 조정하라고 한다.

사다리: Sonnet medium → Sonnet high → Opus high. 하한은 Sonnet medium, 상한은 Opus high다. 라우팅 표의 "까다로우면 high"(승격·되돌림·잠금·중단 처리)는 단위의 현재 값보다 한 단계 위로 읽는다(상한 안에서).

**A. 작업 안 에스컬레이션 (한 방향, 그 작업에만).** 구현자가 멈춰 알리고 지휘 세션이 올린다. 세션은 자기 effort를 바꾸지 못한다(F12).

- 트리거: 같은 구현자가 게이트나 자체 검증에 근거 없이 2회 실패한다. 또는 독립 검토의 차단을 고친 뒤 재검토에서 새 차단이 나온다. 구현자는 이때 작업을 멈추고 지휘 세션에 보고한다. 브리프에 이 지시를 넣는다([병합](#구현-세션의-병합) 참고).
- 순서: ① 브리프와 컨텍스트(프롬프트, 도구, 기록)를 먼저 점검하고 다시 쓴다. ② 그 단위가 상태표에서 내려간 상태(현재 값이 직전 값보다 낮음)면 직전 값으로 복원한다. ③ 아니면 사다리를 한 단계 올린다. ④ 상한(Opus high)에서도 막히면 라우팅 표의 "Opus 2회 실패" 행대로 Fable high로 옮기고 소유자에게 알린다. ②~④는 history에 한 줄 남긴다.
- 올릴 때는 이어 가던 세션의 effort를 바꾸지 않는다. 다시 쓴 브리프와 새 값으로 새 세션(또는 새 서브에이전트)을 시작하고, 위의 이중 확인(`get_session`, `set_session_*`)으로 맞춘다. effort를 바꾸면 캐시가 무효가 된다.
- A는 그 작업에만 적용한다. 상태표의 현재 effort는 바꾸지 않는다. A가 일어난 작업은 B에서 결함 1회로 센다.
- 작업 안에서는 내리지 않는다. 예외는 위의 한도 규칙이다. 한도 때문에 낮춘 것은 일시적이고 상태표와 연속 횟수에 영향이 없으며, A보다 한도 규칙이 먼저다. 한도 때문에 올릴 수 없으면 멈추고 소유자에게 보고한다.

**B. 범위 단위 적응 (양방향, 병합 때).** [`routing-state.md`](routing-state.md)로 운영한다.

- 갱신 시점: 지휘 세션이 구현자의 병합 보고(구현 세션의 보고, 서브에이전트의 결과)를 받을 때마다 상태표를 갱신한다. 병렬 작업은 `main`에 들어간 순서로 센다. 회고(`/retro`)에서는 빠진 갱신이 없는지 확인한다.
- 단위(겹치지 않는다): Rust 크레이트(`pbl-engine`, `pbl-core`, `pbl-wasm`을 뺀 `crates/pbl*`), React UI(`src/`, `e2e/`), 문서·계약·하네스(`docs/`, `.claude/`, `AGENTS.md`, `CLAUDE.md`, `GLOSSARY.md`, `.out-of-scope/`), 엔진·계산·데이터(그 밖의 모든 경로: `pbl-engine`, `pbl-core`, `pbl-wasm`, `scripts/`, `tools/`, `vectors/`, `public/`, `.github/`, 루트 설정). 여러 단위에 걸친 작업은 바뀐 줄 수(추가+삭제)가 가장 큰 단위 하나에 센다.
- 판정은 그 작업의 1차 독립 검토(`mattpocock-skills:code-review` 두 축과 data-auditor 합산)로 하고, 지적은 [판정 대응](#게이트와-검토)으로 센다(2026-11-06 소유자 결정. 연속 횟수는 그대로 잇는다). **무결함** = 차단 0 그리고 수정 권장 2건 이하. **결함** = 차단 1건 이상. 그 밖은 **중간**이다. 판정할 수 있도록 history에 "1차 검토: 차단 N, 수정 권장 N"을 적는다. 구현 세션은 직접 적고, 서브에이전트 결과는 지휘 세션이 적는다(공유 파일 충돌, F3·F10).
- 무결함은 연속 결함을, 결함은 연속 무결함을 0으로 되돌린다. 중간은 둘 다 0으로 되돌린다.
- 강등: 같은 단위에서 무결함이 연속 2회면 다음 작업부터 한 단계 내린다(하한 안에서).
- 승격: 같은 단위에서 결함이 연속 2회면 다음 작업부터 한 단계 올린다(상한 안에서). 상한(Opus high)에서 연속 결함 2회면 올릴 단계가 없으므로, 그 단위의 다음 작업 전에 명세·브리프를 점검하고 history에 한 줄 남긴다. 연속 횟수는 그대로 세고, 상한에서 결함이 이어지는 동안 작업마다 같은 점검을 한다.
- B로 effort를 바꾸면 직전 값을 적고 그 단위의 두 연속 횟수를 0으로 한다. history에 한 줄 남긴다.
- 리셋: 같은 모델 계열의 새 버전이 나오면(예: Sonnet 5.5 → Sonnet 6) 그 단위를 라우팅 표 기본(Sonnet medium)과 연속 0으로 되돌린다. 새 모델은 다시 재야 한다. 사다리에서 Sonnet → Opus로 옮기는 것은 리셋이 아니다.
- 세지 않는 것: 지휘 세션의 같은 창 구현([세션과 라우팅](#세션과-라우팅)), 자체 검증, 독립 검토가 없는 변경, 한 문장 변경. 한 커밋만 좁게 본 후속 검토는 강등 계수(무결함)에 넣지 않는다. 결함이면 그대로 센다(2026-11-06 소유자 결정).

참고(2026-11-06 확인): [Effort](https://platform.claude.com/docs/en/build-with-claude/effort), [Choosing a model](https://platform.claude.com/docs/en/about-claude/models/choosing-a-model), [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence), [Claude Code의 모델과 effort](https://claude.com/blog/claude-model-and-effort-level-in-claude-code), [Model configuration](https://code.claude.com/docs/en/model-config), [Changelog](https://code.claude.com/docs/en/changelog). 요지: 작업 중 실패에는 컨텍스트 점검 → effort ↑ → 모델 ↑, 작업 유형 단위로는 결과를 보며 시간이 지나며 내린다. 품질이 부족하면 내렸던 effort를 먼저 복원한다.

## 구현 세션의 병합

소유자 지시(2026-11-05): 구현 세션은 게이트와 독립 검토를 통과하면 소유자 확인 없이 자기 브랜치를 `main`에 병합·push한다. 지휘 세션은 세션을 시작할 때 브리프에 이 단계를 넣는다: 원본 체크아웃에서 `npm run check`(데이터·엔진 변경이면 `check:data`까지), 병합, progress·history 갱신(history에 "1차 검토: 차단 N, 수정 권장 N")을 같은 push에 담아 **한 번만** push. 병합 판정은 `ops/merge-lock.sh push`의 로컬 게이트가 하고, push는 CI를 돌리지 않는다(2026-11-09 소유자 결정, F19, #27). 그래서 push 뒤에 기다리거나 확인할 실행이 없고, history에는 CI 실행 번호 대신 게이트 결과(건너뛴 테스트 수 포함)를 적는다. 병합마다 CI 실행 번호를 적던 m6/review.md의 규칙은 이것으로 바뀐다. `.github/workflows/ci.yml`을 바꾼 병합만 그 뒤에 [수동 실행](#ci-확인과-업데이트-잠금) 한 번으로 확인하고, 결과는 문서 전용 push 한 번으로 history에 올린다. 병렬 세션의 병합 락은 `ops/merge-lock.sh`로만 다룬다(F18): `acquire <내 브랜치> [--wait 초]`로 잡고, 원본 체크아웃에서 `push <내 브랜치>`로 push하고, `release <내 브랜치>`로 놓는다. 문서만 바꾼 브랜치(지휘 세션의 기록, 수동 CI 결과 줄)는 자기 워크트리에서 커밋한 뒤 `ops/merge-lock.sh docs <내 브랜치>` 한 번으로 잡기·병합·push·놓기를 한다. 원본 체크아웃의 `main`에는 일반 커밋을 만들지 않는다. `.githooks/pre-commit`이 거부한다(F34). `push`는 `main`에 내 브랜치에 없는 커밋이 있으면 거부하고, CI의 검사를 먼저 로컬에서 돌린다(F31, #27): 모든 push에 gitleaks(`origin/main..main`), 코드 push(`ops/paths.sh`의 문서 전용 경로 밖을 바꾼 push)에는 이 트리의 `check` 통과 표시와 e2e·cargo-deny·`build:public`(뒤에 `dist/data`가 남으면 거부), 데이터·엔진 경로에는 `check:data` 통과 표시까지. CI에만 남는 것은 깨끗한 Linux 설치, 전체 이력 gitleaks, 도구 버전 고정(gitleaks 8.30.1 해시, cargo-deny 0.20.2)이다. 표시는 원본 체크아웃에서, 추적 파일이 HEAD와 같고 문서 밖의 추적되지 않은 파일이 없는 상태로, 시작과 끝의 트리가 같게 통과한 게이트만 남긴다(`ops/gate-stamp.sh`). 게이트 뒤의 문서 전용 커밋(history 줄)은 표시를 그대로 둔다. 코드가 바뀌면 게이트를 다시 돌린다. 맨 `git push`로 `main`에 보내면 pre-push 훅(`.githooks/pre-push`)이 거부한다. 훅은 원본 체크아웃에서 한 번 켜 둔다(`git config core.hooksPath .githooks`). 잡지 못했으면 놓지 않는다. 남이 잡은 락이나 소유자 이름이 없는 락은 지우지 말고 지휘 세션에 알린다. 원본 체크아웃의 ff 병합이 실패하면 거기서 멈춘다. 근거 없는 실패가 2회이거나 재검토에서 새 차단이 나오면 작업을 멈추고 보고한다([A](#effort-적응-규칙)). 지휘 세션은 병합 보고를 받으면 `routing-state.md`를 갱신한다. 실패하거나 AGENTS.md의 승인 항목에 걸리면 병합하지 않고 보고한다.

### CI 확인과 업데이트 잠금

2026-11-07 소유자 결정(F15), 2026-11-09 CI의 역할 변경(F19, #27):
- `main` CI(`.github/workflows/ci.yml`)는 주 1회 예약 실행(월요일 08:17 KST쯤)과 수동 실행(`gh workflow run ci.yml --ref main`)으로만 돈다. push와 PR은 CI를 돌리지 않는다. 예약 실행은 `main`이 직전 성공 실행의 커밋 그대로면 검사 job을 건너뛰고 몇 초 만에 끝난다. 도는 실행은 취소하지 않는다. 그 뒤에 기다리는 실행은 가장 최근 하나만 남고 나머지는 시작 전에 취소된다. 취소된 실행은 실패로 보지 않는다.
- 수동 실행은 `ci.yml`을 바꾼 병합 뒤, 예약 실행 실패를 고친 뒤, 소유자가 요청할 때만 한다. Actions 분은 한정 자원이다(F19): 같은 실행을 재실행하지 않고, 실패하면 원인을 고친 뒤 한 번 더 돌린다. 결과는 `gh run watch <실행 번호>`로 보고, 기다리는 동안 병합 락은 쥐지 않는다.
- `main` CI(예약이든 수동이든)가 실패하면 지휘 세션이 바로 수정 세션을 연다. 수정 세션은 병합한 뒤 수동 실행 한 번으로 통과를 확인한다. `main`이 다시 통과할 때까지 새 티켓 세션은 열지 않는다.
- shellcheck는 필수다. 없으면 `ops/*.test.mjs`가 실패한다(macOS `brew install shellcheck`).
- gitleaks(`brew install gitleaks`)와 cargo-deny(`cargo install cargo-deny --version 0.20.2 --locked`)도 필수다. `ops/merge-lock.sh push`가 e2e와 함께 돌린다(F27, F30, F31).
- 세션 브랜치에서 CI를 돌리지 않는다. 예약 실행에서 Linux 전용 실패(로컬 게이트가 못 잡은 것)가 두 번 더 나오면 다시 판단한다.
- 원본 체크아웃에서 `check`·`check:data`를 돌리기 전에 자동 업데이트([data-auto-update.md](../data-auto-update.md))가 끝나기를 기다린다: `while [ -f data/.update.lock ] && kill -0 "$(cat data/.update.lock)" 2>/dev/null; do sleep 30; done`. 업데이트 중의 데이터로 게이트를 재지 않는다.

## 소유자 부재 중 진행

소유자 지시(2026-11-07): 소유자가 지켜보지 않아도 계획된 세션은 지휘 세션이 알아서 연다.
- **여는 것**: 승인된 명세의 티켓 중 막는 티켓이 모두 닫힌 것(frontier), `main` CI 수정 세션, 소유자가 이미 승인한 카드. 함께 풀린 티켓은 파일 묶음이 겹치지 않으면 동시에 연다. 병합 순서는 병합 락이 맞춘다.
- **열지 않는 것**: 새로 발견한 일(카드로만 남긴다), `ready-for-human` 티켓, AGENTS.md 승인 항목에 걸리는 일.
- **방법**: 연 세션이 턴을 끝내면 앱이 지휘 세션을 다시 깨운다(side-sessions 이벤트). 그때 병합 보고를 확인하고 routing-state를 갱신한 뒤 다음 frontier를 연다. 이벤트가 이어지면 앱이 깨우기를 멈추므로, 세션을 열거나 시작 메시지를 보낸 턴의 끝에 `ops/frontier-watch.sh <명세>`를 백그라운드로 돌린다. 하위 이슈가 닫히거나, `main` CI 실행이 성공이 아닌 결론(취소 제외)으로 끝나거나, 그 뒤 다시 통과하면 종료해 지휘 세션을 깨운다. 성공 뒤의 성공(예약 실행의 건너뛰기 포함)으로는 깨우지 않는다. 그 알림 턴에서 세션은 열 수 없지만 대기 세션에 시작 메시지는 보낼 수 있다. 매번 `get_session`으로 model·effort를 확인한다. 지휘 세션은 keep-awake를 요청하고, 소유자는 앱을 켜 두고 전원을 연결해 둔다. 세션은 소유자 메시지로 시작된 턴이나 그 뒤에 이어진 side-sessions 이벤트 턴에서만 열린다. 백그라운드 명령 알림 턴과 예약 실행 턴에서는 열 수 없다(F25). 그래서 소유자 턴에서 세션을 열 일이 있으면, 게이트를 백그라운드로 돌리고 턴을 끝내지 않는다. 그 턴 안에서 먼저 세션을 열거나 게이트를 포그라운드로 돌린다.
- **미리 열기**(2026-11-07 소유자 제안): to-tickets 뒤 소유자 턴에서 남은 티켓 세션을 모두 연다. 차례가 오지 않은 세션은 대기 브리프(0단계 model·effort 확인만 하고 멈춤)로 연다. 차례가 오면 지휘 세션이 `SendMessage`로 `시작: #N`(필요하면 바뀐 effort)을 보낸다. 시작 메시지를 받은 세션은 `origin/main`을 merge하고, 막는 티켓이 닫혔는지 확인한 뒤 진행한다. effort를 바꿔야 하면 보내기 전에 `set_session_effort`로 맞춘다. `main` CI 수정용 대기 세션도 하나 같이 열어 둔다(시작 메시지에 실패한 실행 번호를 담는다). 세션 시작과 달리 메시지 보내기는 알림 턴에서도 된다고 보고 이렇게 한다. 처음 쓸 때 확인한다. 소유자 승인(2026-11-07): 앞으로 모든 티켓 묶음에 이렇게 한다. 카드가 필요한 것은 나중에 새로 생긴 작업뿐이다. 그래서 소유자 메시지 없이 이벤트가 여러 번 이어져 앱이 깨우기를 멈추면, 진행은 소유자의 다음 메시지까지 기다린다.
- **기다릴 때**: 브리프에 적는다. 소유자 행동(키 저장, 설치, 승인)을 기다리는 세션은 확인하러 돌지 않고 지휘 세션의 메시지를 기다린다. 명령을 기다릴 때는 감시를 하나만 둔다. 턴을 끝낼 때마다 지휘 세션이 깨어나기 때문이다(F31).
- **멈출 때**: [A](#effort-적응-규칙)에 걸림(근거 없는 실패 2회, 재검토의 새 차단), 승인 항목, 수정 세션 한 번 뒤에도 `main` CI 실패, `check:data` 실패. 이때 다음 세션을 열지 않고 휴대폰 알림을 한 번 보낸다. 소유자가 다시 보면 그동안의 병합, CI, 멈춘 이유를 요약한다.

## 작업 위치와 병렬

| 방법 | 쓰임 | 규칙 |
|---|---|---|
| 지휘 세션 직접 | 결정, 소유자 대화, 기록, 통합, 한두 파일 수정 | 긴 출력과 대량 읽기는 맡긴다 |
| 서브에이전트 | 독립 탐색, 새 컨텍스트 검토, 계획 중 조사 | model, effort, 파일 범위를 적고 요약만 받는다 |
| 세션 | 긴 독립 구현, 서로 다른 파일의 병렬 작업 | 파일 묶음마다 작성자는 하나다 |

작업을 시작할 때 지휘 세션이 스스로 독립 조각으로 나눈다(F2). 읽기 전용 조사와 검토는 곧바로 서브에이전트에 맡기고, 긴 독립 구현은 세션 카드로 제안한다. 소유자가 병렬을 요청할 필요가 없어야 한다.

시각이 얽힌 버그(컷오프, 마감, 체결 관측, 재시작)는 조사 브리프에서 사건 순서를 실제 점검 일정([CONTRACT](../CONTRACT.md) R2와 P11의 정기 점검, 장 마감 뒤 점검, 재시작 탐침)으로 한 줄씩 재현하게 하고, 판정 함수의 분기 순서까지 따라간 결과로 단정한다(F38).

## 세션 경계와 기록 시점

- 여러 세션이 필요한 작업은 to-spec·to-tickets로 기록을 남긴 뒤 티켓마다 새 세션에서 구현한다. 한 세션에 들어가는 작업은 같은 창에서 이어 간다(원본 Continue, F4).
- 리뷰 지적은 받는 즉시 저장소에 적고, 코드는 일관된 지점마다 커밋한다. 세션을 멈춰도 저장소만으로 이어받을 수 있어야 한다(F5).
- 다른 작성자의 커밋은 병합 전에 diff 전체를 읽고, 보고에 없는 변경이 있으면 작성자에게 묻거나 되돌린다(F7).

## 브랜치

- `main`과 작업용 `claude/*`만 쓴다. implement-spec의 통합 브랜치는 `claude/<명세-slug>`다. 하네스가 만드는 임시 브랜치(`worktree-agent-*`)는 로컬 전용이고 push·병합하지 않는다. 게이트와 검토를 통과하면 에이전트가 `main`에 병합·push한다.
- force push와 이력 재작성은 금지한다.
- 배포를 시작할 때 `develop` 분리를 다시 판단한다.

## 워크트리

- Paradev 워크스페이스에는 `.venv`와 `node_modules`가 있고 실제 데이터만 없다([아래](#paradev-워크스페이스)). 그 밖의 워크트리(데스크톱 앱 세션의 `.claude/worktrees/`, 손으로 만든 것)에는 셋 다 없다. 어느 쪽이든 실제 데이터 테스트를 조용히 건너뛰어 `check`가 통과하므로, 데이터·엔진 변경의 근거가 되지 못한다. 건너뛴 수를 보고한다.
- `update_data.py`와 `check:data`는 원본 체크아웃에서만 돌린다. 워크스페이스와 워크트리에는 기준선이 없어 업데이트가 실패한다.
- 데이터·엔진 변경은 원본 체크아웃에서 로컬 병합하고, `check`와 `check:data`를 통과한 뒤에 push한다.

## Paradev 워크스페이스

소유자는 Mac의 Paradev에서 개발한다(2026-11-11 지시, 명세 [#32](https://github.com/1skypark1/portfolio-backtest-web/issues/32)). 워크스페이스는 `~/.paradev/worktrees/` 아래의 워크트리 하나와 그 터미널들이다. 이 절은 수명주기와 포트(#33), 워커 시작 훅과 권한(#34)을 다룬다. 감시, 보관 조건은 #35–#36이 채운다.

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
  - [`.claude/hooks/require-model-effort.mjs`](../../.claude/hooks/require-model-effort.mjs)가 데스크톱 `start_session`에 더해 Bash의 `superset|paradev workspaces create`와 `agents create`(`--agent` 있음)에서 `--model`과 `--effort`가 둘 다 있는지 본다. 하나라도 없으면 [라우팅 표](#모델과-effort-라우팅) 요약과 Codex 줄(Sol medium, 잠금·승격·되돌림은 high)을 담아 거부한다(F1). 따옴표·주석 안의 언급은 가리고 명령 위치의 시작만 본다. 한 명령의 시작이 여럿이면 각각 판정한다. `--resume-session`·`--fork-session`과 `--agent superset`, `--agent`가 없는 `workspaces create`는 통과한다. 못 보는 것: 따옴표 안 `bash -c` 문자열이나 역따옴표 안의 시작, heredoc 본문의 아포스트로피 뒤에 오는 시작.
  - [`.claude/hooks/refuse-pattern-kill.mjs`](../../.claude/hooks/refuse-pattern-kill.mjs)가 `pkill`·`killall`을 거부한다. 이름 패턴이 같은 기기의 다른 워커 프로세스까지 죽이기 때문이다. 자기가 시작한 PID는 `kill <pid>`로 멈춘다(백그라운드 시작은 `$!`, 포트는 `lsof -ti :<포트>`). 따옴표 안의 언급과 `kill <pid>`는 통과한다. `pkill` 훅의 명령줄 읽기는 [`shell-commands.mjs`](../../.claude/hooks/shell-commands.mjs)가 맡아 `bash -c` 문자열 안까지 본다. 모델·effort 훅은 따로 가리는 방식이라 `bash -c` 문자열 안의 시작은 못 본다. 알려진 빈틈(둘 다 실수를 막는 장치라 받아들였다): `--model ''`처럼 빈 값은 값으로 센다, `timeout 5 pkill x`·`stdbuf`·`watch`·`eval` 접두사와 `p\kill`은 `pkill` 훅이 못 본다.
  - 둘 다 실수를 막는 장치이지 경계가 아니다. `permissions.allow`·`deny`는 바꾸지 않았다.
- **권한 우회:** Paradev 세션은 권한 확인과 샌드박스 없이 돈다(배너 `bypass permissions on`). 2026-11-11 탐침(Haiku low 워크스페이스, #34)에서 해가 없는 deny 대상 `git clean -n`이 이 모드에서도 deny로 막혔다. 그래서 deny 목록을 따로 거부하는 훅은 두지 않았다. 확인한 것은 이 한 항목이다. 목록의 나머지(`pbl …`, `update_data … --accept-restatement` 등)는 같은 deny 규칙이라 같게 동작한다고 보지만 하나씩 돌려 보지는 않았다. 승인 항목과 소유자 전용 명령 앞에서는 deny와 상관없이 스스로 멈춘다([AGENTS.md](../../AGENTS.md#권한)).
- **브랜치와 병합:** 워크스페이스는 `main`에서 자른다. CLI로 만들 때는 `--local`을 붙인다(없으면 계정에 따라 클라우드에 만들어진다): `superset workspaces create --local --project <id> --name … --branch claude/<slug> --skip-branch-prefix`. 보관은 `superset workspaces archive <id> --local`이고 폴더를 커밋하지 않은 변경과 함께 지운다. 브랜치는 남는다. 병합은 기존 [병합 락과 pre-push 훅](#구현-세션의-병합)을 그대로 쓴다.

## 같은 체크아웃의 다른 세션

커밋하기 전에 같은 폴더에서 도는 세션이 있는지 확인한다(F3). 있으면 파일 범위를 맞추고 `git add -A` 대신 자기 파일만 경로로 스테이징한다. 다른 세션의 변경과 함께 게이트를 재지 않는다. 작업 트리를 바꾸는 명령(`git reset`, `stash`, `checkout`, `clean`)은 쓰지 않는다.
