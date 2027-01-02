# 개발 프로세스

이 저장소에서 일할 때 코드만 보고는 알 수 없는 절차다. [AGENTS.md](../../AGENTS.md)가 이 파일보다 우선하고, 여기 적힌 어떤 내용도 AGENTS.md의 승인 항목을 대신하지 않는다. 방법은 에이전트가 정한다([ADR 0006](../adr/0006-agents-choose-the-method.md)).

## 개발 흐름

- 명세와 티켓은 GitHub Issues에 있다. 소유자 전용 단계(AGENTS.md "소유자만 실행")는 별도 티켓으로 떼고 `ready-for-human`을 단다.
- 커밋은 중간에 `Refs #티켓`, 그 티켓의 마지막 커밋에 `Closes #티켓`을 적는다. 이슈는 그 커밋이 `develop`에 병합될 때 닫히므로 `gh issue close`로 미리 닫지 않는다. 명세 이슈는 소유자 결정으로 닫는다.
- 티켓마다 자기 브랜치에서 일한다. 함께 병합할지 따로 병합할지는 지휘 세션이 [기준](#함께-병합할지-정하기)으로 정한다.
- 이슈와 댓글 본문은 파일로 쓰고 `--body-file`로 넘긴다. heredoc 안의 `pbl ack` 같은 문자열을 deny 패턴이 막는다(F16).
- `mattpocock-skills`의 일부 스킬(to-spec, implement 등)은 사용자 호출 전용이라 에이전트가 부르지 못한다. 필요하면 플러그인 캐시(`~/.claude/plugins/cache/claude-plugins-official/mattpocock-skills/`)의 SKILL.md를 읽고 따른다. `docs/agents/*.md`는 그 플러그인의 seed를 영어 원문 그대로 둔 것이다(#85).
- `GLOSSARY.md`와 [ADR](../adr/)은 한국어로 쓴다. ADR은 되돌리기 어려운 구조 결정, [`decisions.md`](../decisions.md)는 소유자 결정과 위임이다.
- 새 세션이 저장소와 이슈만으로 이어받을 수 있게 남긴다. 현재 상태는 [progress](../progress.md)에 덮어쓰고, 있었던 일은 [history](../history.md) 맨 위에, 의미 있는 마찰은 [마찰 기록](friction-log.md)에 적는다.

## 게이트와 검토

- 독립 검토가 필요한 경로: 데이터·엔진·계산·게이트웨이·장부·주문·키(`data-auditor` 역할), 가드와 훅. 구현하지 않은 새 컨텍스트가 읽기 전용으로 본다. 차단은 고친 뒤 다시 확인받는다. 그 밖의 검토는 스킬이나 에이전트가 정한다.
- 데이터·엔진 변경의 실패와 통과는 원본 체크아웃이나 건너뛰지 않는 픽스처로 본다(F17).
- [`CONTRACT.md`](../CONTRACT.md)는 규범 문서다. 계산을 바꾸면 해당 절도 같이 바꾼다.
- 시각이 얽힌 버그(컷오프, 마감, 체결 관측, 재시작)는 실제 점검 일정([CONTRACT](../CONTRACT.md) R2와 P11)의 순서로 재현해 원인을 정한다(F38).

### Mac이 바쁠 때 한 건만 재현하기

편집 중에 전체 검사를 다시 시작하기 전에는 `uptime`의 1분·5분 부하와 `sysctl -n hw.logicalcpu`의 코어 수를 함께 볼 수 있다. 부하 평균은 CPU 사용률이 아니다. 평소보다 높고 시험도 느려졌으면 이미 시작한 검사를 확인한다. 다른 세션이 돌고 있으면 이 세션의 무거운 빌드와 화면 시험은 하나씩 돌린다. 다른 세션의 프로세스는 멈추지 않는다.

실패한 시험을 수정할 때는 먼저 그 한 건으로 재현한다. 예를 들어 지킴이가 사라진 작업을 다시 올리는 경우는 아래처럼 확인한다.

```sh
node --test --test-reporter=tap --test-name-pattern='keeper: a job that is gone' ops/pbl-keeper.test.mjs
```

- 출력에서 개별 시험 이름 `keeper: a job that is gone`이 포함된 줄이 `ok`인지 확인한다. Node 22에서 이름이 하나도 맞지 않아도 파일 자체가 통과 1건으로 표시될 수 있다. 필터는 정규식이므로 괄호 등은 이스케이프한다.
- 시간 초과 원인을 살필 때는 처음 실패한 명령과 부하, 한 건으로 다시 본 결과를 구분해 남긴다. 한 건의 통과로 전체 실패를 해소했다고 판단하지 않는다. 병합과 릴리스 때는 기존 검사를 모두 그대로 돌린다.

## 구현 세션의 병합

구현 세션은 [필요한 독립 검토](#게이트와-검토)를 받아 고치고 나면 소유자 확인 없이 자기 브랜치를 `develop`에 병합한다. 지휘 세션이 [함께 병합하기로](#함께-병합할지-정하기) 했으면 병합하지 않고 브랜치와 머리 커밋을 보고한다. 길은 [`ops/land.sh`](../../ops/land.sh)이고 PR은 필요 없다(2026-12-26, [ADR 0007](../adr/0007-land-with-a-local-gate.md)). 데이터·엔진 변경이 아니면 [GitHub에서 병합](ci.md#github에서-병합)할 수도 있다(스위치가 켜져 있을 때, [ADR 0008](../adr/0008-land-from-github.md)).

1. progress·history를 같은 브랜치에 커밋한다. 이슈를 닫을 브랜치면 `Closes #N` 커밋이 있는지 본다. 커밋 메시지에 세션 링크를 넣지 않는다(유출 검사가 거부한다).
2. 워크트리에서 `ops/land.sh`를 돌린다(오래 걸리면 백그라운드로). 락을 잡고 `origin/develop`을 merge한 뒤 바꾼 경로에 필요한 검사([경로별 검사](ci.md#바꾼-경로별-검사))를 돌리고, 데이터·엔진 경로면 원본 체크아웃에서 `check:data`를 돌리고, `develop`에 push하고, 원본 체크아웃을 맞춘다. 문서만 바꿨으면 검사 없이 바로 올린다. 실패하면 `develop`은 그대로다. 원인을 고치고 다시 돌린다. 자기 변경 탓이 아니면(`origin/develop`에서도 실패한다. Rust 시험과 e2e는 여기서 처음 드러날 수 있다) 그 수정이 먼저이고, 지휘 세션에 알린다.
3. 병합 커밋의 `develop` CI를 본다: `gh run list --branch develop --commit <SHA>`, `gh run view <id>`. Rust 시험과 e2e는 CI에 없다([이 Mac에서만 도는 검사](ci.md#이-mac에서만-도는-검사)). [러너를 받지 못한 실패](ci.md#러너를-받지-못한-실패)는 다시 돌리고, 그 밖의 실패는 지휘 세션에 알린다([소유자 부재 중 진행](#소유자-부재-중-진행)).

- **남은 락:** 강제로 끝난 병합은 락(`.git/pbl-land.lock`)을 남긴다. 다음 실행이 주인 pid가 없다고 알리고 멈추면, 그 pid가 정말 없는지 보고 알려 준 명령으로 지운다. 도는 병합의 락은 지우지 않는다.
- **`check:data`가 `calendar.fresh`로 실패하면** 데이터가 5거래일 넘게 밀린 것이고 코드 탓이 아니다. 원본 체크아웃에서 `scripts/update_data.py --incremental`을 돌리고 다시 병합한다.
- **훅:** 원본 체크아웃에서 절대 경로로 한 번 켜 둔다(`git config core.hooksPath "$PWD/.githooks"`). 상대 경로로 켜면 옛 커밋에서 자른 워크트리가 옛 훅을 쓴다. `pre-commit`은 `develop`·`main`의 커밋을, `pre-push`는 `ops/land.sh`의 통과 표시가 없는 `develop` push를 거부한다.
- **push 전 유출 검사**([ADR 0003](../adr/0003-publish-from-a-rewritten-repository.md), #79): pre-push 훅이 `develop`·`main` 규칙을 지난 모든 ref(새 브랜치, 기존 브랜치, 태그)의 새 커밋을 `.githooks/push-leak-check.sh`로 검사한다. 새 커밋은 `git ls-remote`가 알려 주는 원격 ref에서 닿지 않는 커밋이다(오래된 로컬 원격 추적 ref는 믿지 않는다. 원격보다 뒤처진 클론은 더 많이 검사해 거부할 수 있으니 `git fetch` 뒤에 다시 올린다). 하나라도 걸리면 push를 거부한다. ① gitleaks(커밋 변경과 커밋 메시지): 없거나 실패하거나 찾으면 거부한다. ② 저장소 밖 단어 목록(`~/Documents/pbl-private/push-blocklist.txt`, `PBL_PUSH_BLOCKLIST`로 바꾼다. 한 줄에 확장 정규식 하나, `#` 주석, 대소문자 구분): 추가된 줄, 파일 경로, 커밋 메시지, 작성자·커미터, 주석 태그 메시지, ref 이름을 본다. 목록이 없으면 경고하고 gitleaks만 돌린다(외부 참여자의 클론). 목록을 읽을 수 없거나 패턴이 깨졌으면 거부한다. 거부 문구는 커밋과 위치(파일:줄, 메시지, 작성자 등)만 알리고 값은 출력하지 않는다. 경로나 ref 이름 자체가 목록에 걸리면 번호로만 알린다. `git push --no-verify`는 훅 전체를 건너뛰므로 이 검사는 실수를 막는 장치이고 경계가 아니다. 커밋 훅 검사는 두지 않는다. 시험: [`ops/push-guard.test.mjs`](../../ops/push-guard.test.mjs).
- **멈춤:** AGENTS.md의 승인 항목에 걸리면 병합하지 않고 보고한다.
- **외부인의 PR**은 에이전트가 병합하지 않는다([CI](ci.md#외부인의-pr)).

### 함께 병합할지 정하기

병합마다 검사가 한 벌 돈다. 지휘 세션은 첫 워커를 시작하기 전과 병합하기 직전에 묻는다. 어차피 돌 검사에 같이 넣을 때 잃는 것이 얻는 것보다 적은가? 그러면 함께 병합한다. 권장이고 강제가 아니다([결정](../decisions.md#함께-병합하기를-권한다-2027-01-03)).

- **얻는 것:** 줄어드는 검사(시간, CPU, 락을 기다리는 시간). `ops/land.sh`로 병합하고 Rust 시험, e2e, `check:data`가 걸리면 크다. [GitHub에서 병합](ci.md#github에서-병합)하면 Mac을 쓰지 않아 작고, 줄 서는 시간만 준다.
- **잃는 것:** 끝난 일이 기다리는 시간, 충돌, 실패했을 때 원인을 찾는 일.
- **대개 함께:** 한 명세의 티켓, 서로 막는 티켓, 같은 파일을 고치는 티켓, 곧 끝날 다른 티켓이 있을 때.
- **대개 따로:** 급한 수정, `develop`에서 남이 기다리는 일, 혼자 되돌릴 수 있어야 하는 위험한 변경, 한동안 같이 넣을 것이 없을 때.

함께 병합하는 순서:

1. 지휘 세션이 `develop`에서 통합 브랜치를 자르고, 브리프에 함께 병합한다고 적는다. 워커는 바꾼 곳의 시험만 돌리고 필요한 독립 검토를 받는다. 앞 티켓이 필요한 티켓은 통합 브랜치에서 자르고, 막는 티켓은 통합 브랜치에 들어가면 끝난 것으로 본다.
2. 지휘 세션이 브랜치마다 병합 커밋 하나(`git merge --no-ff`)로 통합 브랜치에 모으고, 거기서 `ops/land.sh`를 한 번 돌리거나 `land/<이름>`에 한 번 올린다. 검토와 검사 항목은 줄이지 않는다. progress·history는 지휘 세션이 통합 브랜치에 적는다.
3. 실패하면 실패한 시험만 통합 브랜치에서 혼자 다시 돌린다. 통과하면 부하를 의심해 적어 두고 검사를 한 번 더 돌린다. 또 실패하면 그 시험으로 병합을 이분 탐색하고(`git bisect --first-parent`) 그 티켓만 고치거나 뺀다.

함께인지 따로인지와 까닭은 브리프와 보고에 한 줄로 적는다.

### 원본 체크아웃

원본 체크아웃은 하나뿐이고 병렬 세션이 같이 쓴다. `check:data`와 병합 뒤의 `pull`처럼 그것을 옮기는 일은 [`ops/original-checkout.sh`](../../ops/original-checkout.sh)로만 한다(F18). 어느 워크트리에서 불러도 원본 체크아웃에서 돈다.

- `check-data <커밋> [--wait 초]`: 락을 잡고, 원본이 깨끗한 `develop`인지 보고, 그 커밋에서 `check:data`를 돌리고 상태를 올린다. 성공, 실패, Ctrl-C, SIGTERM 어느 쪽이든 `develop`으로 되돌리고 락을 놓는다.
- `run-at <커밋> [--wait 초] -- <명령>`: 같은 락과 업데이트 잠금 안에서 그 커밋을 꺼내 명령을 돌리고 `develop`으로 되돌린다. 소유자의 [`ops/upgrade.sh`](../m6/runbook.md#6-1-업그레이드)가 쓴다.
- `pull [--wait 초]`: 같은 락 안에서 `develop`을 `origin/develop`으로 fast-forward한다. ff가 안 되면 원본 `develop`에 다른 커밋이 있는 것이니 지휘 세션에 알린다.
- `check-data`, `run-at`, `pull`은 파일을 바꾸기 전에 자동 업데이트 잠금(`data/.update.lock`)을 만들어 `develop`으로 돌아올 때까지 잡는다. 이 잠금에는 처음부터 pid 1을 적는다. 스크립트가 강제로 끝나도 업데이트가 시험 커밋에서 돌지 않게 하려는 것이고, 실제 pid는 락의 주인 줄에 있다(`status`). 도는 업데이트가 있으면 기다린다. `--wait`은 락과 업데이트를 합쳐 기다리는 시간이고(기본 0, 기다리지 않음), 지나면 업데이트의 잠금은 그대로 두고 락을 놓고 실패한다(#102). 그 pid가 1이면 `status`로 락의 주인을 보고, 다른 값인데 업데이트가 아니면(`ps -p <pid>`) 지우지 말고 소유자에게 보고한다. 매일의 업데이트도 같은 잠금에 막힌다. 스크립트가 잠금을 잡은 사이 시작한 업데이트는 `다른 업데이트가 실행 중`으로 끝난다(다음 날 실행이 따라잡는다). 남의 잠금은 가져가지도 지우지도 않는다. 도는 프로세스가 없거나 비어 있는 잠금이 보이면 아무것도 하지 않고 거부한다.
- **무시 파일 보호:** 실제 데이터는 원본의 무시 파일이다. 무시 규칙에 걸리는 경로를 추적하는 커밋은 거부하고, git에도 무시 파일을 덮어쓰지 않게 한다(`--no-overwrite-ignore`).
- `status`는 락을 잡은 쪽을 보여 준다. SIGKILL이나 `develop`으로 되돌리기 실패 뒤에만 락이 남는다. 되돌리기에 실패하면 `COULD NOT SWITCH BACK TO DEVELOP`을 출력한다. 두 경우 모두 업데이트 잠금(pid 1)도 남아 업데이트를 막는다. 체크아웃을 깨끗한 `develop`으로 고친 뒤 `release '<status가 보여 준 이름>'`(업데이트 잠금도 같이 푼다. 주인 pid가 아직 돌면 거부한다). 옛 커밋의 `release`는 도는 작업과 복구 대기를 구분하지 못하므로 쓰지 않는다. 남이 돌리고 있을 수 있는 락은 지우지 말고 지휘 세션에 알린다.

### 릴리스 전 확인과 업데이트 잠금

2026-12-01 소유자 결정(F19, F57)으로 CI를 없앴다가(설치처는 macOS인데 Linux에서 검사했고, 비공개 저장소의 Actions 분이 모자랐다) 2026-12-17 공개 전환으로 다시 켰다. 병합 전 검사는 2026-12-26부터 이 Mac의 `ops/land.sh`가 하고, CI는 병합 뒤 `develop`에서 Rust 시험과 e2e를 뺀 검사를 돈다. macOS 러너는 2026-12-26 소유자 지시로 쓰지 않는다([CI](ci.md#이-mac에서만-도는-검사)).

- `develop`의 상태는 병합 뒤의 CI가 판정한다(Rust 시험과 e2e는 `ops/land.sh`와 릴리스 전 확인). 실패하면 지휘 세션이 바로 수정 세션을 열고, 고칠 때까지 새 티켓은 시작하지 않는다.
- **새 릴리스 태그 설치 전**: 소유자에게 [설치](../m6/runbook.md#3-빌드와-설치)를 안내하기 전에 원본 체크아웃에서 `ops/release-check.sh <태그>`를 통과시킨다. 태그를 `/tmp`의 새 클론에 받아 이 저장소의 모든 ref(로컬·원격 브랜치, 태그, stash)의 전체 이력을 그 태그에 커밋된 gitleaks 설정으로 검사한 뒤, 새 venv와 `npm ci`, `check`, e2e, cargo-deny, `build:public`을 바꾼 경로와 상관없이 모두 돌린다. 호출한 셸의 `PBL_*`·`GITLEAKS_*` 변수는 지우고 e2e는 원본 체크아웃과 다른 포트(4273)를 쓰며, 검사가 추적 파일을 바꾸면 실패한다. 추적하지 않는 파일이나 예전 산출물에 기대는 변경은 여기서 드러난다. 전역 도구와 내려받기 캐시는 같이 쓰고, 클론에는 실제 데이터가 없어 실제 데이터 테스트를 건너뛴다(건너뛴 수를 보고한다). 실패하면 설치를 안내하지 않고, 고친 `develop`에서 새 태그를 만든다. 설치 안내는 [`ops/upgrade.sh <태그>`](../m6/runbook.md#6-1-업그레이드) 한 줄로 한다. 그 밖에 소유자가 여러 명령을 돌려야 하면 이 스크립트처럼 명령 하나로 묶고, 끝에 성공인지 실패인지와 클립보드에 복사한 결과 블록을 낸다. 소유자가 설치와 확인을 마치면 `main`을 그 태그로 옮긴다([브랜치](#브랜치)). 다른 티켓 진행은 막지 않는다. 이미 설치한 적이 있는 태그로의 롤백에는 돌리지 않는다. CI가 못 잡은 실패가 나오면 그 차이를 CI에 더할지 판단해 friction-log에 남긴다.
- shellcheck 0.11.0은 필수다. 없거나 버전이 다르면 `ops/*.test.mjs`가 실패한다(macOS `brew install shellcheck`).
- 릴리스 전 확인은 gitleaks 8.30.1(`brew install gitleaks`)과 cargo-deny 0.20.2(`cargo install cargo-deny --version 0.20.2 --locked`)를 요구하고 버전이 다르면 시작하지 않는다(F27, F30, F31). gitleaks는 push 전 유출 검사도 쓴다.
- `brew upgrade` 등으로 도구 버전이 바뀌어 검사가 멈추면 고정 버전을 올린다. Homebrew에는 예전 버전이 없으므로 내리는 길은 쓰지 않는다. shellcheck는 `ops/ops.test.mjs`의 `shellcheckVersion`, gitleaks·cargo-deny는 `ops/tool-versions.sh`다. `ci.yml`과 `land.yml`의 내려받는 버전과 해시를 같이 고친다(`ops/ci-workflow.test.mjs`가 어긋남을 잡는다). 예방책으로 `brew pin shellcheck gitleaks`가 있지만 전역 설정이라 소유자 승인 항목이다.

## 소유자 부재 중 진행

소유자 지시(2026-11-07): 소유자가 지켜보지 않아도 계획된 일은 알아서 이어 간다.

- **이어 가는 것:** 승인된 명세에서 막는 티켓이 모두 닫힌 티켓, `develop` CI나 릴리스 전 확인이 실패했을 때의 수정, 소유자가 이미 승인한 일. 명세의 하위 이슈 상태는 `ops/frontier-watch.sh <명세>`가 본다.
- **시작하지 않는 것:** 새로 발견한 일(이슈나 제안으로 남긴다), `ready-for-human` 티켓, AGENTS.md 승인 항목.
- **멈출 때:** 승인 항목, 새 근거 없이 되풀이되는 실패, 수정 한 번 뒤에도 실패하는 `develop` CI, `check:data` 실패. 더 시작하지 않고 휴대폰 알림을 한 번 보낸다. 소유자가 돌아오면 병합, 게이트 결과, 멈춘 이유를 요약한다.
- **사용량 한도:** 풀릴 때까지 기다린다. 추가 사용량은 켜거나 사지 않는다.

## 브랜치

- 작업 브랜치는 `develop`에서 자른다. `claude/*`, `codex/*`, Orca가 이름 붙이는 `1skypark1/*`를 쓴다. 하네스가 만드는 `worktree-agent-*`는 로컬 전용이고 push하지 않는다.
- `develop`: 통합 브랜치이자 GitHub 기본 브랜치다. 원본 체크아웃은 `check:data`가 도는 동안을 빼면 `develop`에 있다. `Closes #N`은 기본 브랜치에 들어갈 때 이슈를 닫으므로 기본 브랜치를 바꾸지 않는다.
- `main`: 릴리스한 코드만 둔다. 소유자가 새 릴리스 태그를 설치하고 확인을 마치면 에이전트가 그 태그로 fast-forward한다(원본 체크아웃에서 `git push origin '<태그>^{commit}:refs/heads/main'`). 직접 커밋하지 않는다. `.githooks/pre-push`는 `main`을 `origin/develop`에 있고 태그가 붙은 커밋으로 앞으로만 옮기게 하고, 두 브랜치의 삭제를 거부한다.

## 워크트리

- setup을 돌린 Orca 워크트리([아래](#orca-세션))에는 `.venv`와 `node_modules`가 있고 실제 데이터만 없다. 그 밖의 워크트리(데스크톱 앱 세션의 `.claude/worktrees/`, 손으로 만든 것)에는 셋 다 없다. 어느 쪽이든 실제 데이터 테스트를 조용히 건너뛰어 `check`가 통과하므로, 데이터·엔진 변경의 근거가 되지 못한다. 건너뛴 수를 보고한다.
- `update_data.py`와 `check:data`는 원본 체크아웃에서만 돌린다. 워크트리에는 기준선이 없어 업데이트가 실패한다.
- 실제 데이터를 워크트리에 복사하지 않는다. 그 시점에 멈춘 사본의 통과가 데이터·엔진 변경의 근거로 쓰이기 때문이다. 근거는 병합 때 원본 체크아웃에서 도는 [`check:data`](#구현-세션의-병합)다.

## Orca 세션

소유자는 Mac의 Orca에서 개발한다. 구현 단위를 워커에 넘기는 규칙, 시작 명령, 정리는 소유자의 전역 규칙 `~/.claude/rules/orca-delegation.md`에 있고, 이 절은 이 저장소의 것만 적는다. 세션은 권한 확인과 샌드박스 없이 돈다. `tools/paradev-workspace.mjs`와 `.runtime/paradev*`는 이름만 옛것이고 setup과 archive가 쓰므로 지우지 않는다.

- **setup과 archive** ([`orca.yaml`](../../orca.yaml)): setup은 `--setup run`을 줄 때만, archive는 `orca worktree rm … --run-hooks`일 때만 돈다. 원본 체크아웃에서 돌리면 아무것도 하지 않는다.
  - setup: `npm ci`, Python 3.12 venv(`/opt/homebrew/bin/python3.12`), `requirements.txt`, `node tools/paradev-workspace.mjs setup`. 마지막 명령은 원본 체크아웃의 무시된 로컬 Claude 설정(`.claude/settings.local.json`)을 있으면 복사하고(이미 있으면 덮어쓰지 않는다), 포트 블록을 예약한다. `node_modules`나 `.runtime/paradev.env`가 없는 워크트리는 setup이 돌지 않은 것이니 `orca.yaml`의 setup 줄을 그 안에서 직접 돌린다.
  - archive: `node tools/paradev-workspace.mjs archive`. 워크트리에 남은 프로세스를 멈추고([`tools/worktree-processes.mjs`](../../tools/worktree-processes.mjs)) 블록을 반납한다. 명령줄이 워크트리 경로를 가리키는 프로세스와, 부모를 잃은 채 워크트리 안에서 도는 프로세스가 대상이다. 셸, 에이전트, 편집기와 자기 조상은 건드리지 않는다. Orca는 archive를 원본 체크아웃의 `orca.yaml`에서 읽으므로(다른 프로젝트 ADR 0009), 원본이 이 파일이 없는 옛 태그에 있으면 지우기 전에 워크트리에서 이 명령을 직접 돌린다.
- **포트:** 블록은 10개 단위이고 6100에서 시작한다(6100–6109, 6110–6119, … 6299까지, 20개). 블록의 첫 포트가 dev 서버, 둘째가 E2E 미리보기이고 나머지는 비워 둔다. setup이 워크트리의 `.runtime/paradev.env`에 `PBL_DEV_PORT`와 `PBL_E2E_PORT`를 쓰고, `vite.config.ts`와 `playwright.config.ts`가 [`tools/workspace-ports.mjs`](../../tools/workspace-ports.mjs)로 읽는다. 포트를 쓰는 일은 이 파일이 생긴 뒤에 한다. 순서는 환경 변수, 이 파일, 기본값(5173, 4173)이다. 원본 체크아웃에는 파일이 없어 5173과 4173 그대로이고, `PBL_E2E_PORT`는 계속 우선한다. 워크트리의 dev 서버는 자기 포트가 쓰이고 있으면 옆 포트로 옮기지 않고 실패한다(옆은 E2E 포트다).
- **레지스트리:** 원본 체크아웃의 무시된 `.runtime/paradev/ports.json`이다. `node tools/paradev-workspace.mjs status`가 예약을 나열한다. 사라진 워크트리의 블록은 다음 setup이나 archive 때 정리된다. 예약할 때 블록의 포트 중 하나라도 쓰이고 있으면 그 블록을 건너뛴다. 같은 기기의 다른 프로젝트는 5400–5999를 같은 방식으로 나눠 주므로 두 저장소의 범위는 겹치지 않는다(2026-11-11 소유자 지적으로 5600에서 옮김).
- **`pkill`·`killall`은 훅이 거부한다**(Codex에는 훅이 없으니 스스로 쓰지 않는다). 이름 패턴이 같은 기기의 다른 워커까지 죽인다. 자기가 시작한 PID만 `kill <pid>`로 멈춘다(백그라운드 시작은 `$!`, 포트는 `lsof -ti :<포트>`).

### 워커: 시작부터 보관까지

명령은 `orca orchestration …`이고 `<ctx>`는 시작 영수증의 Dispatch id다. 도움말만으로는 놓치기 쉬운 것만 적는다.

- **브리프:** 이 저장소의 금지 항목과 병합 명령은 [브리프 틀](worker-brief.md)에 있다. 브랜치 이름은 Orca가 붙인 것을 쓴다(`git branch --show-current`).
- **기다리기:** 턴을 끝내면 `worker_done`이나 워커의 질문이 깨운다. 멈춘 워커를 Orca가 늘 알려 주는지는 **미확인**이라, 깨어날 때마다 남은 워커를 `worker-list`와 `worker-show`로 한 번 본다.
- **조종:** 질문에는 `reply --id <msg_id> --body-file <파일>`, 지시에는 `send --to dispatch:<ctx> --type handoff --subject '<제목>' --body-file <파일>`을 쓴다. `--type`을 빼면 `status`라서 워커를 깨우지 않는다.
- 시작이 거부되거나 실패하면 소유자에게 보고한다.

**보관.** 워크트리를 지우면 되돌릴 수 없고, 새 워커의 브랜치는 첫 커밋 전에는 병합된 것처럼 보인다. 그래서 워커의 턴이 끝났고(`worker-show`) 세 조건이 모두 맞을 때만 보관한다(`<브랜치>`는 그 워크트리의 브랜치):
1. 그 티켓의 `Closes #<N>` 커밋이 `develop`에 있다(`git fetch origin develop` 뒤 `git log origin/develop --oneline -E --grep "Closes #<N>([^0-9]|$)"`가 한 줄 이상. 경계가 없으면 `#3`이 `#34`에도 걸린다).
2. 브랜치에 `develop`으로 가지 않은 커밋이 없다(`git rev-list --count origin/develop..<브랜치>`가 `0`).
3. 작업 트리가 깨끗하다(`git -C <워크트리> status --porcelain`이 빈 출력).

맞으면 `worker-release --dispatch <ctx>` → `orca worktree rm --worktree path:<워크트리> --run-hooks --delete-branch`(`--force`와 `--allow-failed-archive-hook`은 쓰지 않는다. archive 훅이 실패하면 원인을 고친다) → `node tools/paradev-workspace.mjs status`에서 그 블록이 사라졌는지 확인한다(남아 있으면 워크트리 폴더가 없는지 보고 알린다. 다음 setup이 사라진 워크트리의 블록을 정리한다). 하나라도 맞지 않는 워크트리는 소유자 승인 없이 지우지 않는다. 탐침처럼 커밋이 없는 워크트리는 1번이 해당 없음이고, 2번은 그 기준 브랜치에 대해 본다.

## 플랫폼별 장치

금지 항목은 어느 플랫폼에서나 같다(AGENTS.md "권한"). 막아 주는 장치만 다르고, 어느 것도 실수를 막을 뿐 경계가 아니다.

- **Claude:** [`.claude/settings.json`](../../.claude/settings.json)의 deny 목록과 훅 둘: `pkill`·`killall`, 그리고 검사가 실패해도 이어지는 `git commit`·`git push`(F69)를 거부한다.

### Codex 워커

- deny 목록과 훅이 걸리지 않는다. 그래서 [`.codex/`](../../.codex/config.toml)의 승인·샌드박스 설정과 역할 지시문, 브리프에 금지 항목을 직접 적는다. Orca가 승인과 샌드박스를 우회해 띄우는지는 **미확인**이라 우회한다고 보고 행동한다.
- Skill 도구가 없다. 스킬은 SKILL.md를 파일로 읽고 따른다.

### Gemini 좌석

- agy는 `.claude/settings.json`과 그 훅을 읽지 않는다. [`.claude/hooks/agy-hook.mjs`](../../.claude/hooks/agy-hook.mjs)가 도구 호출마다 같은 deny 목록과 훅 둘을 적용한다. 등록은 [`.agents/hooks.json`](../../.agents/hooks.json)이고, 이 파일이 없는 폴더에서는 실행기(`~/.claude/scripts/agy-seat.sh`)가 시작하지 않는다.
- agy는 1.5.25부터 훅이 오류로 끝나면 호출을 **허용**한다. 그래서 훅은 판단할 수 없는 호출을 종료 코드 0의 deny로 거부하고, `node`가 뜨지 않으면 등록된 명령이 직접 거부한다. 시간 초과(60초)는 막지 못한다.
- 셸 변수, 글롭, 심볼릭 링크, 명령 안의 `cd`로 만든 경로, `BypassSandbox` 인자는 보지 못한다.
- 한도가 0%면 실행기가 같은 폴더에서 Codex로 바꿔 돌린다. 그때는 이 훅이 걸리지 않고 `.codex/`의 설정과 지시문만 남는다.
- 좌석이 읽은 것은 Google로 간다. 실제 시계열을 읽는 것은 괜찮지만, 계좌·장부 데이터와 인생 계획은 읽히지 않는다(AGENTS.md "권한").

## 클라우드 세션

소유자의 Mac에 부하를 주면 안 될 때 티켓 하나를 Claude 클라우드 세션에 맡긴다(2026-12-24 소유자 지시, 명세 [#127](https://github.com/1skypark1/portfolio-backtest-web/issues/127)). 저장소가 공개라 코드는 이미 밖에 있다. 실제 데이터와 계좌 데이터는 클라우드에 올리지 않는다(AGENTS.md 승인 항목 그대로다).

- **환경:** 이 저장소의 환경은 `pbw-cloud`다. `Default` 환경은 다른 프로젝트의 것이라 고치지도 쓰지도 않는다. `/remote-env`는 전역 설정을 바꾸므로 쓰지 않고, 시작할 때만 `--settings`로 환경을 준다. 환경 id는 `/schedule`의 환경 목록에 있다. 도구 버전은 `.github/workflows/ci.yml`과 같다.
  ```sh
  claude --cloud "$(cat <브리프>)" --model <모델> --effort <effort> \
    --settings '{"remote":{"defaultEnvironmentId":"<pbw-cloud의 id>"}}'
  ```
  터미널에서만 연다(브라우저 탭을 열지 않는다). 세션 링크는 커밋에 적지 않는다.
- **나누는 일:** 클라우드는 구현, 자체 검사, 검토까지 한다. Mac의 지휘 세션은 결과를 읽고 화면을 확인하고 `ops/land.sh`로 병합한다. [GitHub 병합](ci.md#github에서-병합)이 켜져 있고 데이터·엔진 변경이 아니면, 브리프가 맡긴 워커가 `land/<이름>`에 올려 병합까지 한다. 데이터·엔진 티켓은 이어지는 둘을 한 번에 병합해 `check:data`를 한 번만 돌린다.
- **브랜치:** 지휘 세션이 `1skypark1/*` 브랜치를 먼저 push하고, 워커는 그 브랜치와 끝 표시(`claude/done-<N>`, 막히면 `claude/blocked-<N>`), 브리프가 병합을 맡겼으면 `land/<이름>`에만 push한다. 지휘 세션은 표시를 기다리고, 처리한 표시는 지운다. 이어지는 말은 `claude -p "<말>" --cloud <세션 id>`로 보낸다.
- **한계:** 컨테이너는 Linux이고 root다. 도구 시험 30건 안팎, Rust 권한 시험 2건, e2e 2건은 기준 커밋에서도 실패하므로 Mac의 `ops/land.sh`나 [GitHub 병합](ci.md#github에서-병합)의 러너가 판정한다(그 러너는 root가 아니고 글꼴을 깐다). 실제 데이터 시험은 건너뛰므로 그 통과는 데이터·엔진 변경의 근거가 아니다.

## 같은 체크아웃의 다른 세션

커밋하기 전에 같은 폴더에서 도는 세션이 있는지 확인한다(F3). 있으면 파일 범위를 맞추고 `git add -A` 대신 자기 파일만 경로로 스테이징한다. 다른 세션의 변경과 함께 게이트를 재지 않는다. 작업 트리를 바꾸는 명령(`git reset`, `stash`, `checkout`, `clean`)은 쓰지 않는다.
