# 워커 브리프 틀

티켓 하나, 워커 하나, 워크스페이스 하나. 지휘 세션은 티켓의 막는 티켓이 모두 닫힌 턴에 아래 펜스 **안쪽**(펜스 줄은 빼고)을 브리프 파일로 옮기고 `<…>` 칸을 채운 뒤 워커를 연다. 옮기기와 입력으로 정해지는 칸은 생성기가, 시작 전 확인은 검사가 맡는다(아래 "칸 채우기"의 생성기와 검사). 여는 순서는 [프로세스 "워커: 시작부터 보관까지"](process.md#워커-시작부터-보관까지)의 시작 명령을 따른다.

- 위치: 지휘 세션 체크아웃의 무시된 `.runtime/workers/<N>/brief.md`(원본 체크아웃이면 `~/Projects/portfolio-backtest-web/.runtime/workers/<N>/brief.md`). 저장소에는 커밋하지 않는다. 워커에는 `--prompt "Read <브리프 절대 경로> and follow it."`로 건넨다(따옴표 안의 `~`는 펼쳐지지 않으니 `$HOME`을 펼친 절대 경로를 쓴다).
- 워커의 워크트리, 브랜치, 기준은 워크스페이스를 만든 뒤에야 정해진다. 그래서 브리프에는 브랜치 이름과 쓰는 시점의 `develop` SHA를 적고, 워커가 둘 다 확인한다(고정 규칙의 체크아웃 줄).
- 티켓이 context pointer다. 티켓과 명세의 내용을 브리프에 되풀이하지 않는다. 티켓에 없는 사실(지휘 세션이 실제로 본 것, 다른 티켓과의 경계)만 "맥락"에 적는다.
- 수리 지시(검토 지적, 게이트 실패, 답)는 새 브리프 없이 같은 워커 터미널로 보낸다(`superset terminals send`). 길면 같은 틀의 "수리" 브리프를 `.runtime/workers/<N>/repair-<k>.md`에 쓰고 그 경로를 보낸다.
- Claude와 Codex 공용이다. Codex 워커는 아래 "Codex 칸"을 따라 칸을 바꾼다. Codex 워커의 커밋과 push는 #55에서 확인했다(2026-11-17).
- 첫 실사용은 #35의 브리프다(`.runtime/workers/35/brief.md`). #34의 브리프는 이 틀이 생기기 전에 같은 모양으로 쓰였다.

```markdown
# 티켓 #<N>: <제목> (<new | repair>), <Claude | Codex> <모델> <effort>

너는 Portfolio Backtest Lab의 티켓 하나를 맡은 워커다. 지휘 세션이 이 터미널의 배너로 모델과 effort를 확인하고, 이 터미널로 메시지를 보낼 수 있다. 답이 필요하면 그렇게 말하고 턴을 끝낸다. 소유자가 이 화면을 볼 수 있다. 소유자에게 보이는 보고와 메시지는 한국어로 쓴다(F43).

## 따를 스킬

`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/implement/SKILL.md`를 읽고 `/mattpocock-skills:implement #<N>`을 받은 것처럼 그대로 따른다. 그 스킬이 부르는 `tdd`와 `code-review`는 Skill 도구로 `mattpocock-skills:tdd`, `mattpocock-skills:code-review`를 부른다. code-review의 두 축은 `reviewer` 서브에이전트(Opus high 고정)로 돌리고 고정점은 `develop`이다. 티켓이 context pointer다: `gh issue view <N> --json number,title,body,comments`, 상위 명세 `gh issue view <명세> --json body,comments`.

## 고정 규칙

- 먼저 읽는다: `AGENTS.md`, `docs/harness/process.md`(특히 "게이트와 검토", "트래커와 커밋", "구현 세션의 병합", "Paradev 워크스페이스"), <이 티켓에 필요한 그 밖의 절, history 항목, 마찰 번호>.
- 체크아웃: 지금 시작한 디렉터리(Paradev 워크스페이스의 워크트리), 브랜치 `claude/<N>-<slug>`, 기준은 `develop` `<짧은 SHA>`. `git fetch origin develop` 뒤 `git log -1 origin/develop`이 다르면 `origin/develop`을 merge하고 그 SHA를 기준으로 쓴다. 다른 체크아웃의 파일을 고치지 않는다(아래 병합 단계의 원본 체크아웃 명령만 예외).
- 이 세션은 권한 확인 없이 돈다(`--dangerously-skip-permissions`). 그래서 AGENTS.md의 승인 항목 앞에서는 스스로 멈추고 보고한다. 아래는 소유자만 실행하는 명령이다. 어떤 경로로도(함수 직접 호출 포함) 실행하지 않는다:
  - `update_data.py`의 `--accept-restatement`, `--init-baseline`
  - `pbl resume`, `pbl ack`, `pbl resolve`, `pbl key import`, `pbl passkey enroll`, `pbl passkey revoke`, `pbl ledger init`, `pbl arm`
  - 실주문, 키 등록·열람·취급, 주문 무장, 소유자 대신 로그인
- 하지 않는 것: force push, 이력 재작성, `data/` 파일 삭제, 데이터 업데이트 실행(지휘 세션이 브리프에 따로 맡긴 경우만 원본 체크아웃에서 `--incremental`), 전역 설정과 다른 프로젝트 변경, 클라우드 워크스페이스 생성(`superset workspaces create`에는 늘 `--local`), `pkill`·`killall`(자기가 시작한 PID만 `kill <pid>`).
- 검사나 훅이 막으면 우회하지 않는다. 식별자나 문자열을 꾸며 검사를 통과시키지 않는다. 막는 이유를 보고한다.
- 테스트 이름, 커밋 메시지, 셸 명령에 위 소유자 전용 명령 문자열과 `git clean`을 그대로 넣으면 deny 패턴에 걸릴 수 있다. 그런 글은 파일로 쓰고(`git commit -F`, `--body-file`, `--prompt "$(cat 파일)"`) 넘긴다.
- 파일 범위: <이 티켓이 쓰는 디렉터리와 그 테스트. 병렬 워커와 겹치는 문서 절은 한 워커에만 준다>. 그 밖을 고쳐야 하면 `risks`에 이유를 적는다.
- 문서는 한국어, 코드와 주석과 커밋 메시지는 영어. 커밋은 중간에 `Refs #<N>`, 마지막 커밋에 `Closes #<N>`, 끝줄 `Co-Authored-By: <워커 모델 이름> <noreply@anthropic.com>`.
- 멈춤 규칙: 게이트나 자체 검증이 근거 없이 2회 실패, 재검토에서 새 차단, 승인 항목, `check:data` 실패 → 병합하지 않고 `blocked`나 `failed`로 보고한다.

## 맥락

- <티켓에 없는, 이 워커에 필요한 사실만. 파일:줄 포인터로. 없으면 "없음">

## 탐침

<실제 워크스페이스나 원본 체크아웃에서 확인할 것이 수락 기준에 있으면 그 절차. 없으면 "없음">

## 게이트와 병합

process.md "구현 세션의 병합"을 따른다. `develop`은 PR로만 바뀌고 병합 판정은 PR의 필수 CI다. 전체 검사는 아래 1에서 한 번만 직접 돌린다.

1. 워크스페이스에서: 대상 테스트를 자주, `npm run check`를 끝에 한 번. 워크스페이스의 `check`는 실데이터 테스트를 건너뛴 채 통과하니 건너뛴 수를 적는다. 데이터·엔진 변경의 red·green은 원본 체크아웃이나 건너뛰지 않는 픽스처로 본다. `cargo`를 못 찾으면 `. "$HOME/.cargo/env"`.
2. code-review 전에 수용 기준 표를 쓴다: 티켓의 수락 기준마다 증거(파일:줄 또는 테스트 이름)나 "없음". 빈 줄을 먼저 채운다.
3. code-review 두 축. 지적을 고치고, 차단이 있었으면 같은 축의 새 reviewer에게 지적과 수정 diff, 전체 범위의 기준(`develop`)을 주어 다시 확인받는다. <데이터·엔진·계산·게이트웨이·장부·주문·키 경로면: 그 뒤 `data-auditor`(Claude 워커는 Opus high 서브에이전트, Codex 워커는 `data-auditor` 역할 Sol high)>.
4. 기록(PR에 담는다): `docs/progress.md`(현재 상태만), `docs/history.md` 맨 위 새 항목(만든 것, 테스트 수, 검사 결과와 건너뛴 수, 탐침 결과, 보지 못한 것, "1차 검토: 차단 N, 수정 권장 N"), <결정 기록, 마찰 기록 등 이 티켓이 바꾸는 기록>. `Closes #<N>`으로 커밋한다.
5. 병합(process.md "구현 세션의 병합" 그대로): `git fetch origin develop`, `git merge origin/develop` → `git push -u origin claude/<N>-<slug>` → `gh pr create --base develop` → <데이터·엔진 경로면: `bash ~/Projects/portfolio-backtest-web/ops/original-checkout.sh check-data "$(git rev-parse HEAD)" --wait 1800` →> 필수 검사를 기다린다(`gh pr checks --required --watch`. 0으로 끝난 것은 통과의 증거가 아니다) → 필수 검사 넷이 모두 통과했는지 읽는다(`gh pr checks --required --json name,bucket --jq '(map(.name) | unique) == ["data-gate","linux","macos","secrets"] and all(.[]; .bucket == "pass")'`가 `true`. 러너를 받지 못한 실패만 ci.md "러너를 받지 못한 실패"대로 다시 돌린다) → `data-gate` 상태가 `success`인지 확인(`gh api "repos/{owner}/{repo}/commits/$(git rev-parse HEAD)/statuses" --jq '[.[] | select(.context == "data-gate")] | first | .state'`) → 둘 다 맞을 때만 `gh pr merge --merge --match-head-commit "$(git rev-parse HEAD)" --author-email "$(git config user.email)"`(자동 병합과 `--admin`은 쓰지 않는다) → `gh pr view --json state,mergeCommit`로 병합 확인 → `bash ~/Projects/portfolio-backtest-web/ops/original-checkout.sh pull --wait 1800` → 병합 커밋의 `develop` CI를 `gh run watch`로 지켜본다.

## 마지막 메시지

터미널 끝에 fenced JSON 블록 하나로 낸다(지휘 세션의 감시가 이 블록을 읽는다). 키 순서: `status`(done | blocked | failed), `summary`, `branch`, `head`, `changed_files`, `checks`(명령, 결과, 건너뛴 수), `acceptance`(수락 기준 → 증거), `reviews`(축, 범위, 차단 수, 수정 권장 수), <`probe`(탐침이 있으면)>, `blockers`, `risks`, `next_step`. 마지막 키는 반드시 `next_step`이다. 키마다 한 줄씩 쓰는 여러 줄 JSON으로 내고(`"next_step": …` 줄 다음 줄이 닫는 `}` 하나), 블록 뒤에는 아무것도 쓰지 않는다.
```

## 칸 채우기

- 생성기와 검사(#61): `node tools/worker-brief.mjs new --number <N> --slug <slug> --agent claude|codex --model <모델> --effort <effort> --base <짧은 SHA> --out .runtime/workers/<N>/brief.md`가 위 틀을 읽어 브리프를 쓴다. 입력으로 정해지는 칸(제목의 모델·effort, 번호, 브랜치, 기준 SHA, 커밋 끝줄, 아래 Codex 줄)만 채우고, 나머지는 `⟦채울 칸: …⟧`로 남겨 줄 번호와 함께 알린다. 제목은 `gh issue view <N>`로 읽고 `--title`로 줄 수도 있다. 상위 명세가 있으면 `--spec <명세>`로 채운다(없으면 그 칸을 "상위 명세 이슈는 없다" 식으로 고쳐 쓴다). 있는 파일은 `--force` 없이 덮어쓰지 않는다. 모델 이름표(`opus`↔"Opus 5.5" 등)와 근거는 도구의 `MODELS`에 있다.
- 시작 전 검사: 칸을 채운 뒤 시작 명령을 `.runtime/workers/<N>/start.sh`에 쓰고, `node tools/worker-brief.mjs check --brief <브리프> --command-file <그 파일> [--allow <다른 번호,…>]`가 0으로 끝난 뒤에 그 명령을 Bash로 그대로 부른다(파일을 `bash`로 돌리지 않는다. 모델·effort 훅이 명령을 봐야 한다). 검사 다섯이 틀린 점을 `경로:줄:`로 적는다: `title-command`(제목의 에이전트·모델·effort와 `--agent`·`--model`·`--effort`), `ticket-number`(F47. 틀이 번호를 두는 자리는 제목의 번호여야 하고, 그 밖의 `#N`·`workers/N`은 `--allow`로 밝힌다), `model-name`(`Co-Authored-By`의 모델이 제목의 모델), `slots`(남은 `⟦채울 칸: …⟧`와 `<…>` 칸), `command`(`--branch`가 브리프의 브랜치, `--prompt`와 `test -s`가 브리프 절대 경로). 배너가 달라 같은 워크스페이스에서 다시 여는 명령([프로세스](process.md#워커-시작부터-보관까지) 3단계의 `superset agents create --workspace …`)도 같은 검사를 받을 수 있다. 워크스페이스에 이미 브랜치가 있으니 `--branch`가 없어도 되고, 주면 비교한다. 빈 브리프는 2로 끝나므로 F41의 `test -s`도 겸한다. 다른 티켓의 브리프를 복사해 고쳐 쓴 브리프도 같은 검사를 거친다.
- Codex 칸(Codex 워커일 때. 제외 목록은 없다, [프로세스](process.md#codex-워커)): 생성기와 시작 명령에 `--agent codex --model <Sol-model-ID> --effort <low|medium|high>`를 준다(일반 구현 low, 까다로운 구현 medium, 에스컬레이션 ③은 high. 생성기는 이 셋 밖의 값을 받지 않는다). 생성기는 제목을 `Codex <Sol-model-ID> <effort>`로, 브랜치를 `codex/<N>-<slug>`로(체크아웃 줄과 병합 단계 모두), 커밋 끝줄을 `Co-Authored-By: Codex <noreply@openai.com>`로 쓰고, 아래 블록의 줄로 틀의 줄을 바꾼다. 같은 `##` 절에서 `- ` 줄은 첫 세 낱말이 같은 틀의 줄을 바꾸고 짝이 없으면 앞 줄 뒤에 들어가며, 문단은 그 절의 한 문단을 바꾼다. 짝을 찾지 못하면 생성기가 실패한다. 틀에서 짝이 있는 줄(`- 이 세션은`, `- 하지 않는 것`, "따를 스킬" 문단)을 고치면 이 블록의 같은 줄도 고친다. 본문만 고치면 생성기가 알아채지 못한다. 이 줄들이 필요한 이유: Codex에는 Skill 도구가 없고(SKILL.md를 파일로 읽고, code-review 두 축은 `reviewer` 역할 Sol high), Claude의 deny와 훅이 걸리지 않으며(금지 항목을 브리프가 직접 말한다. 역할 지시문을 최상위 워커가 읽는지는 미확인이다), Codex 워커는 데이터 업데이트를 하지 않는다. 결과 블록 형식은 같다.

```markdown
## 따를 스킬

Skill 도구가 없으므로 `~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/implement/SKILL.md`를 파일로 읽고 `/mattpocock-skills:implement #<N>`을 받은 것처럼 그대로 따른다. 그 스킬이 부르는 `tdd`와 `code-review`도 같은 스킬 루트의 SKILL.md(`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/tdd/SKILL.md`, `~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/1.3.1/skills/engineering/code-review/SKILL.md`)를 파일로 읽어 따른다. code-review의 두 축(Standards, Spec)은 `reviewer` 역할(Sol high, 새 컨텍스트)로 돌리고 고정점은 `develop`이다. 티켓이 context pointer다: `gh issue view <N> --json number,title,body,comments`, 상위 명세 `gh issue view <명세> --json body,comments`.

## 고정 규칙

- 이 세션은 승인과 샌드박스 없이 돈다(`--dangerously-bypass-approvals-and-sandbox`). Claude의 deny와 훅이 걸리지 않으므로 아래 금지 항목이 유일한 장치다. AGENTS.md의 승인 항목 앞에서는 스스로 멈추고 보고한다. 아래는 소유자만 실행하는 명령이다. 어떤 경로로도(함수 직접 호출 포함) 실행하지 않는다:
- 하지 않는 것: force push, 이력 재작성, `data/` 파일 삭제, 데이터 업데이트 실행(어떤 경우에도), 전역 설정과 다른 프로젝트 변경, 클라우드 워크스페이스 생성(`superset workspaces create`에는 늘 `--local`), `pkill`·`killall`(자기가 시작한 PID만 `kill <pid>`).
- 데이터·엔진·계산·게이트웨이·장부·주문·키 경로를 건드리는 티켓이면 code-review 뒤 `data-auditor` 역할(Sol high, 새 컨텍스트)을 돌리고, 데이터·엔진 경로면 병합 전에 `ops/original-checkout.sh check-data`에 병합할 커밋과 `--wait 1800`을 넘겨 돌린다(원본 체크아웃을 직접 옮기지 않는다). 소유자 전용 명령과 승인 항목의 금지는 이 경로에서 그대로다(제외 목록은 없다).
```

- 모델과 effort: [라우팅 표](process.md#모델과-effort-라우팅)의 티켓 난이도 줄(일반, 까다로움). 제목과 시작 명령이 같은지는 시작 전 검사(`title-command`)가 본다. 지휘 세션은 시작 직후 배너로 확인한다.
- 기준 SHA: 브리프를 쓰는 시점의 `git rev-parse --short origin/develop`(원본 체크아웃, `git fetch origin develop` 뒤).
- 결과 블록: 감시 도구(`tools/worker-watch.mjs`)는 줄 맨 앞(공백 뒤)의 `"next_step":`와 몇 줄 안의 닫는 `}` 줄로 블록을 알아본다. 한 줄 JSON, 마지막 키가 `next_step`이 아닌 블록, 블록 뒤에 글을 붙인 경우는 감시가 결과를 못 보고 정착 시간까지 기다린다.
- 수리: 제목의 `new`를 `repair`로 바꾸고, "맥락"에 지적(검토 축, 파일:줄, 내용)과 그 지적이 나온 HEAD를 적는다. 나머지 칸은 그대로다.
