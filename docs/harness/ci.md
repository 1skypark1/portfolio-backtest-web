# CI: 검사, check:data 상태, 작업 이슈 잠금

에이전트의 브랜치는 PR 없이 [`ops/land.sh`](process.md#구현-세션의-병합)로 병합한다([ADR 0007](../adr/0007-land-with-a-local-gate.md)). CI는 두 곳에서 쓴다. `develop` push마다 아래 job을 모두 돌아 병합 뒤의 상태를 판정하고, PR(외부인의 것)에서는 병합 전에 돈다. macOS 러너는 쓰지 않는다([이 Mac에서만 도는 검사](#이-mac에서만-도는-검사)). 데이터·엔진 변경이 아니면 [GitHub에서 병합](#github에서-병합)할 수도 있다. 첫 실행에서 본 것은 [아래](#84에서-본-것-2026-12-17)에 있다.

## 파일

| 파일 | 하는 일 |
| --- | --- |
| `.github/workflows/ci.yml` | `pull_request`, `develop` push, 수동 실행에서 검사를 돌린다(`secrets`, `linux`). |
| `ops/ci-scope.sh`, `ops/paths.sh` | 바꾼 경로에 따라 돌 검사를 고른다. `ops/land.sh`도 같은 지도를 쓴다([아래](#바꾼-경로별-검사)). |
| `.github/workflows/data-gate.yml` | `pull_request_target`(과 PR 번호를 받는 `workflow_dispatch`)에서 돌며, PR 머리 커밋에 `data-gate` **커밋 상태**를 올린다. |
| `.github/workflows/land.yml`, `ops/land-ci.sh`, `ops/land-judge.mjs` | `land/<이름>` 브랜치를 검사하고 `develop`에 병합한다([아래](#github에서-병합)). 시험은 `ops/land-ci.test.mjs`. |
| `.github/workflows/lock-owner-issues.yml` | 소유자가 연 이슈를 잠근다. |
| `ops/original-checkout.sh` | 원본 체크아웃에서 받은 커밋의 `check:data`를 돌리고 상태를 올린다([프로세스](process.md#원본-체크아웃)). |
| `ops/post-check-data-status.sh` | 이 Mac에서 `check:data`가 통과한 트리에 `check-data` 커밋 상태를 올리고, `data-gate`에 다시 판정하라고 요청한다. |
| `ops/ci-workflow.test.mjs`, `ops/ci-scope.test.mjs`, `ops/docs-only-guard.test.mjs` | 워크플로의 구조, 고정 버전, `data-gate`와 상태 스크립트의 셸, 경로별 검사 지도를 로컬에서 시험한다(`npm run test:tools`). |

옛 CI(`git log --diff-filter=D -- .github/workflows/ci.yml`로 지운 커밋을 찾고, 그 부모의 `.github/workflows/ci.yml`)에서 도구 버전 고정, 해시 확인, 캐시, `Swatinem/rust-cache`와 `taiki-e/install-action` 사용을 가져왔다. 지운 이유는 [F19](friction-log.md)(Actions 분)와 [F57](friction-log.md)(e2e 3건이 Linux에서만 실패)이다. 공개 저장소는 분을 무료로 쓰므로 F19는 사라지고, F57 때문에 화면 시험(e2e)은 설치처와 같은 macOS, 곧 이 Mac에서만 돌린다.

## 검사 이름

`secrets`, `linux`는 job 이름이 곧 검사 이름이고, `data-gate`는 job이 아니라 `data-gate.yml`이 올리는 커밋 상태의 이름이다(그 job의 이름은 `data-gate-run`으로 일부러 다르게 둔다).

| 검사 | 러너 | 들어 있는 것 |
| --- | --- | --- |
| `secrets` | Linux | gitleaks 8.30.1, 병합 결과의 전체 이력 |
| `linux` | Linux | 타입 검사, vitest, pytest(합성 데이터의 전망 대조 포함: 네이티브 `pbl-engine` release 빌드와 wasm), 도구 테스트(shellcheck 0.11.0), cargo-deny, 공개 빌드(`dist/data`가 없는지까지) |
| `data-gate` (커밋 상태) | `data-gate.yml`, PR만 | 데이터·엔진 경로를 바꾼 PR이면 `check-data` 상태를 요구한다. 시작할 때 `pending`, 끝에 `success`/`failure`, 판정 중 오류면 `error`를 올린다 |

`npm run check`에서 `test:rust`를 뺀 네 단계, cargo-deny, 공개 빌드, gitleaks가 위에 있고, `ops/ci-workflow.test.mjs`가 `npm run check`와 CI가 어긋나면 실패한다. CI에 없는 것: `test:rust`와 e2e([아래](#이-mac에서만-도는-검사)), `check:data`와 실제 데이터 시험(실제 데이터가 필요하다, 아래), `perf:e2e`(공유 러너의 시간은 증거가 못 된다), 주문 기능 빌드(어떤 단계도 `--features`를 넘기지 않는다), pre-push 훅의 저장소 밖 단어 목록 검사(#79, `.githooks/push-leak-check.sh`: 목록이 소유자 기기에만 있다. CI는 gitleaks만 돌린다).

## 이 Mac에서만 도는 검사

2026-12-26 소유자 지시로 macOS 러너를 쓰지 않는다([GitHub에서 병합](#github에서-병합)하는 길은 두 검사를 Linux에서 돌린다). 그 job이 돌리던 `test:rust`(fmt, clippy, test)와 e2e는 이 Mac에서 돈다.

- `ops/land.sh`: 병합 전에 [바꾼 경로](#바꾼-경로별-검사)가 필요로 할 때.
- `ops/release-check.sh`: 릴리스 태그를 설치하기 전에 경로와 상관없이 모두.
- 외부인의 PR: [손으로 돌린다](#외부인의-pr).

**빠지는 것:** 경로 지도가 두 검사를 고르지 않은 병합이 그 검사를 깨면 `develop`에서는 드러나지 않고 다음에 그 검사가 도는 병합이나 릴리스 전 확인에서야 보인다. 그 병합의 변경 탓이 아닌 실패(날짜에 기대는 시험, F71)도 같다. 깨끗한 설치 위의 실행은 릴리스 전 확인에만 남고, 이 Mac보다 느린 기계에서만 드러나던 타이밍 결함(F57, F60, F66)은 GitHub에서 병합할 때만 드러날 수 있다. F66에서 쓴 macOS 러너의 반복 재현도 쓰지 않는다.

## GitHub에서 병합

`git push origin HEAD:refs/heads/land/<이름>`(이름에 `/`가 있으면 첫 job이 거부한다)으로 올리면 `land.yml`이 최신 `develop`을 합치고, 그 결과에서 바꾼 경로가 필요로 하는 검사를 돌리고, 모두 통과하면 `develop`에 올린다([ADR 0008](../adr/0008-land-from-github.md)). Mac을 쓰지 않으므로 클라우드 세션도 끝까지 병합한다. 검토와 기록은 `ops/land.sh`로 병합할 때와 같이 먼저 끝낸다.

- **스위치:** 저장소 변수 `LAND_PUSH`가 `on`일 때만 `develop`에 올린다. 아니면 검사만 하고 그렇게 알린다. 규칙 `develop: pull request`의 배포 키 예외와 환경 `land`의 비밀값 `LAND_DEPLOY_KEY`도 있어야 한다([저장소 설정](#저장소-설정-2026-12-17에-적용-develop-규칙은-2026-12-26과-27에-바꿈)). 2026-12-27 소유자 승인. 끄려면 변수를 지운다(`gh variable delete LAND_PUSH`). 꺼져 있는 동안은 `ops/land.sh`로 병합한다.
- **받지 않는 것:** 데이터·엔진 경로(`data_path`, `check:data`가 필요하다), `.github/workflows/`(이 길의 검사와 키를 이 길로 바꾸지 않는다), macOS 전용 코드가 든 Rust 파일(Linux에서는 컴파일되지 않는다). 첫 job이 거부하고, `ops/land.sh`로 병합한다.
- **검사:** 지도는 `develop`의 `ops/paths.sh`다. `secrets`는 늘 돈다. Rust 시험과 e2e(여덟 조각)까지 모두 Linux에서 돌고, Rust 시험은 `test:rust`의 `cargo test` 대신 cargo-nextest 0.9.150과 따로 도는 doc 시험으로 돌며(fmt, clippy는 같다), e2e는 한글 줄바꿈이 맞도록 Pretendard 글꼴을 깐다. macOS에서만 드러나는 실패는 보지 못한다. `ops/land-judge.mjs`는 골라진 검사가 성공이 아니면(실패, 취소, 러너를 받지 못함) 멈춘다.
- **순서:** 한 번에 하나이고 나머지는 차례를 기다린다(`queue: max`). 도는 사이 `ops/land.sh`가 `develop`을 옮기면 올리지 않는다. 그 실행의 job을 모두 다시 돌린다(`gh run rerun <id>`).
- **병합 뒤:** `land/` 브랜치를 지운다. 배포 키로 올린 push라 `develop`의 CI가 저절로 돈다. 원본 체크아웃은 다음 `ops/land.sh`나 `ops/original-checkout.sh pull`이 맞춘다.
- **충돌:** `develop`과 깨끗하게 합쳐지지 않으면 첫 job이 멈춘다. 브랜치에 `develop`을 합쳐 풀고 다시 올린다. `docs/history.md`는 누구나 맨 위에 더하므로 양쪽을 모두 남긴다(`.gitattributes`의 `merge=union`).
- **물리기:** 올린 뒤 브랜치를 바꾸거나 지워도 기다리던 실행은 처음 올린 커밋을 병합한다. 그만두려면 그 실행을 취소한다(`gh run cancel <id>`).
- **유출 검사:** gitleaks가 전체 이력과 새 커밋 메시지를 보고, 메시지의 세션 링크를 거부한다. 저장소 밖 단어 목록은 소유자 Mac의 훅에만 있어, 클라우드에서 올린 커밋에는 걸리지 않는다. 새로 만든 클론은 커밋하기 전에 원본 체크아웃의 `user.name`과 `user.email`(noreply 주소)을 옮겨 적는다. 빠뜨리면 이 Mac의 훅이 push를 막는데, `ops/land.sh`에서는 검사가 다 끝난 뒤에야 드러난다(2026-12-27).
- **신뢰:** 고르고 판정하고 올리는 스크립트는 `develop`의 것이 돈다. 워크플로 파일은 올린 브랜치의 것이라, 그것을 바꾼 브랜치는 첫 job이 거부한다. 실수를 막는 장치이고 경계가 아니다. `land/`에 올릴 수 있는 것은 저장소에 쓸 수 있는 사람뿐이고, 포크의 PR은 이 워크플로를 돌리지 못한다.

## 바꾼 경로별 검사

`ops/land.sh`와 PR 실행만 검사를 줄인다(2026-12-17 소유자 결정). `develop` push(병합 뒤)와 수동 실행은 고르는 step 자체를 돌리지 않아 경로와 상관없이 CI의 검사가 모두 돈다. 고르는 쪽이 잘못돼 검사가 빠져도 병합 뒤의 실행이 잡는다(`test:rust`와 e2e는 릴리스 전 확인이 잡는다). 경로별 지도는 `ops/paths.sh`의 `ci_checks` 한 곳이고, 요지는 이렇다.

| 바꾼 것 | 도는 검사(`secrets`는 늘. PR의 CI는 여기서 `test:rust`와 e2e를 뺀 것만 돈다) |
| --- | --- |
| 문서만(`docs/`, `*.md`, `.claude/`) | 없음. 시험이 읽는 문서(`docs/CONTRACT.md`, `docs/m6/toss-shape-extract.py`, `docs/harness/ci.md`, `README.md`)는 그 시험 |
| 데이터·엔진 경로(`data_path`), 의존성과 도구 버전, CI 설정(`.github/`, `ops/paths.sh`, `ops/ci-scope.sh`), 지도가 모르는 경로 | 전부 |
| `src/`(`data_path`에 드는 파일 제외) | 타입 검사, vitest, 공개 빌드, e2e, 도구 테스트 |
| `e2e/` | 타입 검사, e2e, 도구 테스트 |
| 엔진이 아닌 크레이트 | `test:rust`, 도구 테스트(`crates/pbl-gateway/api/`는 웹이 읽으므로 타입 검사, vitest, e2e도) |
| `ops/`, `.githooks/`, `.codex/`, `.agents/`, `.paradev/`, `.claude/hooks/`, `.claude/settings.json`, `orca.yaml` | 도구 테스트 |

- **job은 건너뛰지 않는다.** 건너뛴 job은 필수 검사로 **통과** 처리되고, `needs`가 실패·취소된 job도 건너뛰어진다. 워크플로의 경로 필터는 반대로 검사를 대기 상태에 묶는다. 그래서 `secrets`·`linux`에는 job `if`, `needs`, 경로 필터를 두지 않고, `linux`는 늘 돌면서 `ops/ci-scope.sh`가 고른 step만 돌린다. step은 출력이 정확히 `false`일 때만 빠진다. 고르는 step이 실패하면 job이 실패한다.
- `ci-scope.sh`는 GitHub 병합 커밋의 첫 부모(기준 브랜치)와의 차이를 보고, 지도는 **기준 브랜치의 `ops/paths.sh`**에서 읽는다. 병합 커밋이 아니거나, 기준에 지도가 없거나, 바뀐 경로가 없으면 전부 돌린다.
- `ops/docs-only-guard.test.mjs`는 어떤 검사가 돌리는 코드가 저장소 파일을 문자열로 가리키는데 그 파일의 지도에 그 검사가 없으면 실패한다. 정적 검사라 변수가 낀 경로나 디렉터리 나열은 보지 못한다. 그 틈은 병합 뒤 `develop`의 전체 실행이, `test:rust`와 e2e는 릴리스 전 확인이 잡는다.

## check:data 상태

`check:data`는 이 Mac의 원본 체크아웃에서만 돈다. CI는 그 결과를 커밋 상태 `check-data`로 받는다.

1. `ops/original-checkout.sh check-data <커밋> --wait 1800`이(에이전트의 브랜치에서는 `ops/land.sh`가 부른다) 원본 체크아웃을 그 커밋으로 옮겨 `npm run check:data`를 돌린다. `check:data`는 데이터 검증과 엔진 대조에 더해 vitest, pytest, 엔진의 실데이터 하니스를 실제 데이터 위에서 돌린다(CI와 워크트리에서는 건너뛰는 시험이 여기서 돈다). 통과하면 `ops/gate-stamp.sh`가 그 **트리**에 통과 표시를 남긴다(깨끗한 체크아웃에서 시작과 끝의 트리가 같을 때만).
2. 같은 명령이 `develop`으로 돌아온 뒤 `ops/post-check-data-status.sh <SHA>`로 `check-data`(success, 설명 `check:data passed on tree <트리 sha 전체>`)를 올린다. 그 커밋의 트리에 정확히 맞는 표시가 있을 때만 올린다. **다른 트리의 표시는 쓰지 않는다.** 문서만 바꾼 뒤 커밋도 새 트리이므로 progress·history는 `check:data` 전에 커밋한다. 게시만 실패하면 그 스크립트를 원본 체크아웃에서 다시 돌린다. 스크립트는 올린 뒤 그 커밋의 열린 PR마다 `data-gate`에 다시 판정하라고 요청한다(4번).
3. `data-gate.yml`은 PR이 `ops/paths.sh`의 `data_path`에 드는 파일(이름이 바뀐 파일은 옛 이름도)을 바꿨을 때만 `check-data` 상태를 요구한다. 경로 목록은 이 한 곳이고, **PR이 아니라 기준 브랜치의 `ops/paths.sh`**를 읽는다. 요구할 때는 머리 커밋의 `check-data`가 success이고, 올린 사람이 저장소 소유자이고, 설명의 트리가 머리 커밋의 트리와 같아야 `data-gate`가 success다. 아니면 failure다. 머리 커밋은 이벤트가 아니라 API에서 읽는다. PR의 기준 브랜치를 바꾸는 편집(`edited`)에서도 다시 판정한다.
4. 상태는 커밋마다 따로다. 머리 커밋이 바뀌면(push, rebase) 이전 상태는 따라오지 않으므로 `check:data`를 다시 돌려 올린다. 변경이 3000개 파일 이상이면 데이터 경로를 바꾼 것으로 본다. `ops/post-check-data-status.sh`는 올린 뒤 그 커밋의 열린 PR마다 `data-gate.yml`을 `workflow_dispatch`(PR 번호 입력)로 다시 돌린다. 머리 커밋을 SHA로 찾는 재실행은 `pull_request_target` 실행이 기준 커밋에 붙어 못 찾을 수 있어 쓰지 않는다.

`develop` push에서는 `data-gate`를 돌리지 않는다. 병합 커밋의 트리는 PR 머리의 트리와 다를 수 있어 상태가 없다. 그 트리의 `check:data`는 `ops/land.sh`가 push 전에 확인했다.

## 외부인의 PR

소유자가 diff를 읽고 직접 병합한다. 소유자는 GitHub 규칙의 예외라 검사가 실패한 PR도 병합되므로, 병합하기 전에 세 검사를 본다.

```bash
gh pr checks <N> --watch
gh pr checks <N> --json name,bucket --jq '[.[] | select(.name | IN("data-gate","linux","secrets"))] | (map(.name) | unique) == ["data-gate","linux","secrets"] and all(.[]; .bucket == "pass")'
gh pr merge <N> --merge --match-head-commit <PR 머리 SHA> --author-email "$(git config user.email)"
```

둘째가 `true`일 때만 셋째를 돌린다. 첫 명령은 기다리기만 하고, 0으로 끝난 것은 통과의 증거가 아니다(#101). `--match-head-commit`은 본 커밋만 병합하게 한다. `--author-email`은 GitHub noreply 주소여야 한다. GitHub에서 만드는 병합 커밋은 유출 검사를 거치지 않는다.

CI는 Rust 시험과 e2e를 돌리지 않는다. 문서만 바꾼 PR이 아니면 코드를 읽은 뒤, 병합하기 전에 이 Mac의 원본 체크아웃에서 병합 결과를 새 클론으로 전부 돌린다. PR의 코드가 이 Mac에서 소유자 계정으로 도는 일이므로, 둘째 명령은 받은 것이 **읽은 커밋**을 지금의 `develop`에 합친 것일 때만 돌린다. 아무 말 없이 끝나면 그렇지 않은 것이다: 새 커밋을 읽거나 PR을 최신 `develop`에 맞춘 뒤 처음부터 한다. 셋째는 둘째가 실패해도 돌린다(남은 ref는 다음 릴리스 전 확인의 이력 검사에 섞인다). 병합은 같은 SHA로 한다(`--match-head-commit`).

```bash
git fetch origin develop +pull/<N>/merge:refs/pull/<N>/merge
[ "$(git rev-parse 'refs/pull/<N>/merge^2')" = <읽은 SHA 전체> ] && [ "$(git rev-parse 'refs/pull/<N>/merge^1')" = "$(git rev-parse origin/develop)" ] && ops/release-check.sh refs/pull/<N>/merge
git update-ref -d refs/pull/<N>/merge
```

데이터·엔진 경로를 바꾼 PR이면 코드를 읽은 뒤 이 Mac에서 그 커밋을 받아(`git fetch origin pull/<N>/head`) [`check:data` 상태](#checkdata-상태)를 올려야 `data-gate`가 통과한다. 상태 게시는 소유자 계정으로 하는 일이고 `check:data`는 원본 체크아웃에서만 돈다. `data-gate`라는 이름의 job을 두면 상태 없이도 그 이름이 채워지므로(#84), `ops/ci-workflow.test.mjs`가 그런 job을 막는다.

### 러너를 받지 못한 실패

GitHub에 빈 러너가 없으면 job이 돌지 못한 채 15분 뒤 취소되고 로그가 없다(#101의 옛 `macos` job). 이때만 코드를 바꾸지 않고 다시 돌린다. 먼저 job의 주석을 읽는다. job id는 `develop` push면 `gh run view <run id> --json jobs`에, PR이면 검사 링크의 `/job/` 뒤에 있다.

```bash
gh run view <run id> --json jobs --jq '.jobs[] | {name, conclusion, databaseId}'   # develop push
gh pr checks <N> --json name,bucket,link                                              # PR
gh api "repos/{owner}/{repo}/check-runs/<job id>/annotations" --jq '.[].message'
```

`The job was not acquired by Runner of type hosted even after multiple attempts`가 있어야 한다. 이 주석이 없으면 실제로 돌고 실패했거나 다른 이유로 취소된 것이므로, 원인을 알기 전에는 다시 돌리지 않는다.

- `secrets`, `linux`: 실행이 끝난 뒤 주석을 읽은 그 job만 다시 돌린다: `gh run rerun --job <job id>`. `--failed`는 쓰지 않는다. 실제로 돌고 실패한 다른 job까지 다시 돌린다. 다시 돌면 job id가 바뀌므로 다음 확인 때는 링크에서 새로 읽는다.
- `data-gate`: 상태가 없거나 바뀌지 않는다. `data-gate-run` job의 주석을 같은 방법으로 보고(`gh run list --workflow data-gate.yml`, `gh run view <run id> --json jobs`로 job id를 찾는다) `gh workflow run data-gate.yml -f pr=<N>`으로 다시 판정하게 한다.
- 빈 커밋을 올려 다시 돌리지 않는다. 머리가 바뀌어 `check-data` 상태가 따라오지 않는다.
- 같은 머리에서 검사마다 두 번까지 다시 돌린다. 매번 주석을 다시 확인한다. 그래도 러너를 받지 못하면 보고한다(PR이면 병합하지 않는다).

다시 돌린 뒤에는 `develop` push면 `gh run watch`로, PR이면 [외부인의 PR](#외부인의-pr)의 첫 명령으로 돌아간다.

## 신뢰 경계

`data-gate`가 막으려는 것은 **실수와 포크 PR**이다. 쓰기 권한이 있는 사람이나 브랜치는 막지 못한다.

- 포크 PR의 코드는 `data-gate.yml`에 닿지 않는다. 그 워크플로는 기준 브랜치의 커밋만 체크아웃하고 PR의 코드를 받지도 돌리지도 않으며, PR에서 온 값(번호, 파일 이름)은 셸에 끼우지 않고 `env`로 넘긴다. `statuses: write`는 이 job만 가진다. 시험이 이를 고정한다.
- 이 저장소에 쓰기 권한이 있는 브랜치는 워크플로를 고치거나 `data-gate` 상태를 직접 올릴 수 있다. 쓰기 권한은 소유자와 에이전트의 것이고, 에이전트의 브랜치는 독립 검토가 본다.
- `ci.yml`, `ops/ci-scope.sh`, 시험, `.gitleaks.toml`, `deny.toml`은 PR의 것이 돈다. 그래서 `.github/`나 `ops/`를 바꾼 외부 PR은 실행을 승인하기 전과 병합하기 전에 사람이 읽는다.

## 작업 이슈 잠금

`lock-owner-issues`는 저장소 소유자가 이슈를 열면 그 이슈를 잠근다(`issues: write`만 가진다. 코드를 체크아웃하지 않는다). 소유자의 이슈는 권한 확인 없이 도는 에이전트의 작업 지시이므로, 외부인의 댓글이 그 안에 들어가면 안 된다. 잠긴 이슈에는 소유자와 쓰기 권한이 있는 협업자만 댓글을 단다. 외부인의 이슈는 잠기지 않는다. 소유자가 읽고 확인한 뒤 새 작업 이슈로 옮겨 적는다. 이 워크플로는 `opened`만 보므로 이미 열린 이슈는 잠그지 않는다(전환 때 다시 만드는 이슈는 저장소가 비공개일 때 만들어 이 워크플로가 건너뛰므로, 복사 도구가 잠근다).

## 저장소 설정 (2026-12-17에 적용, `develop` 규칙은 2026-12-26과 27에 바꿈)

워크플로 파일로는 정할 수 없는 설정이다. 설정 변경은 소유자의 승인 항목이다(AGENTS.md).

- **Settings → Actions → General**
  - Fork pull request workflows from outside collaborators: **Require approval for all outside collaborators**. 외부인 PR의 CI는 매번 승인한다. 승인 전에 PR이 바꾼 워크플로와 `ops/`를 읽는다. PR의 워크플로 파일이 그 PR에서는 PR의 것으로 돈다.
  - 같은 곳의 "Send write tokens to workflows from fork pull requests"와 "Send secrets and variables to workflows from fork pull requests"는 **끈다**(기본값). `ci.yml`은 `pull_request`만 쓰고 비밀값을 읽지 않는다. `pull_request_target`은 `data-gate.yml` 하나만 쓴다([신뢰 경계](#신뢰-경계)). 이 트리거는 외부인 PR의 실행 승인과 상관없이 돌지만 기준 커밋의 코드로 API만 읽고 상태를 올린다.
  - Workflow permissions: **Read repository contents and packages permissions**. "Allow GitHub Actions to create and approve pull requests"는 끈다. 워크플로가 쓰기 권한을 쓰는 곳은 `lock-owner-issues`의 `issues: write`, `data-gate.yml`의 `statuses: write`다. `land.yml`은 이 토큰으로 쓰지 않고 배포 키로 올린다.
  - Actions permissions: **Require actions to be pinned to a full-length commit SHA**를 켠다. 워크플로의 모든 액션은 이미 SHA로 고정돼 있다(`# vX.Y.Z` 주석). 올릴 때는 SHA와 주석을 함께 바꾸고 `ops/ci-workflow.test.mjs`를 돌린다.
- **Settings → Actions → Policies**: GitHub은 2026-12-02부터 공개 저장소의 `pull_request_target`을 기본으로 차단한다. 정책 **data-gate: allow pull_request_target**이 `.github/workflows/data-gate.yml` 한 파일에만 `pull_request_target`과 `workflow_dispatch`를 허용한다(2026-12-17 소유자 승인). 이 정책이 없거나 파일 이름을 바꾸면 PR의 `data-gate` 실행이 `startup_failure`로 끝나고 상태가 올라오지 않는다.
- **Settings → General → Pull Requests**: **Allow auto-merge**는 켜져 있지만 쓰지 않는다([외부인의 PR](#외부인의-pr)).
- **Settings → Deploy keys**: 쓰기 키 하나, `land.yml (develop)`. 규칙의 예외가 쓰기 배포 키 전부에 걸리므로 다른 쓰기 키를 더하지 않는다. 바꾸려면 새 키를 환경에 넣고 옛 키를 지운다.
- **Settings → Environments → `land`**: 배포 브랜치는 `land/*`만. 비밀값 `LAND_DEPLOY_KEY`는 위 키의 개인 키다. 개인 키의 사본은 다른 곳에 두지 않는다.
- **Settings → Rules → Rulesets**([ADR 0007](../adr/0007-land-with-a-local-gate.md))
  - `develop`, `main`: **Block force pushes**, **Restrict deletions**. 예외가 없어 소유자에게도 걸린다. `main`의 fast-forward 규칙은 `pre-push` 훅에 있다([브랜치](process.md#브랜치)).
  - `develop: pull request`: **Require a pull request before merging**과 **Require status checks to pass**(`secrets`, `linux`, `data-gate`, 최신 기준 요구. `macos`는 2026-12-26에 job과 함께 뺐다). 예외("Always")는 저장소 관리자(소유자와, 소유자 계정으로 도는 에이전트)와 배포 키다. 앞의 것으로 `ops/land.sh`의 push가, 뒤의 것으로 [GitHub에서 병합](#github에서-병합)의 push가 통과한다. 나중에 초대한 협업자는 `develop`에 직접 올리지 못하지만 `land/` 브랜치로는 병합할 수 있다. 초대하기 전에 [ADR 0008](../adr/0008-land-from-github.md)의 조건을 먼저 푼다. 관리자의 병합은 검사가 실패해도 막히지 않는다.

## 한계와 아직 모르는 것

- `data-gate` 상태가 올라오지 않는 경우(워크플로가 시작에 실패하거나 꺼져 있거나 Actions가 멈춘 경우)는 [외부인의 PR](#외부인의-pr)의 둘째 명령이 잡는다.
- 실제 데이터 시험은 데이터·엔진 경로를 바꾼 병합의 `check:data`와 릴리스 전 확인 밖에서는 돌지 않는다. 그래서 `src/`의 실데이터 시험과 그 시험이 가져오는 파일은 `data_path`에 있다([`ops/data-path.test.mjs`](../../ops/data-path.test.mjs)). 그 밖의 파일을 거쳐 실제 데이터에서만 드러나는 결함은 병합 전에 잡지 못한다. `data-gate`는 기준 브랜치의 `data_path`를 읽으므로 목록에 더한 경로는 그 PR이 병합된 뒤부터 걸린다.
- `check:data`가 무엇을 뜻하는지는 검사받는 커밋의 `package.json`과 `ops/gate-stamp.sh`가 정한다. 이 둘이나 검사 스크립트를 약하게 바꾼 변경은 통과 표시만으로는 드러나지 않고, 독립 검토가 잡는다. 승인 단계를 더하지 않는다.
- `check-data`와 `pull`은 파일을 바꾸는 동안 업데이트 잠금(`data/.update.lock`)을 잡는다. 그 도중에 SIGKILL이나 전원 차단으로 스크립트가 죽으면 죽은 pid의 잠금이 남아 다음 업데이트가 넘겨받으므로, 원본이 `develop`이 아니면 업데이트가 그 커밋의 코드로 돈다. 남은 병합 락(`status`)이 보이면 먼저 `develop`으로 되돌린다.
- 작업 이슈 잠금을 뺀 두 워크플로에는 비공개 저장소에서 건너뛰는 조건이 없다(건너뛰면 통과로 세기 때문이다). 저장소를 비공개로 되돌리면 Actions 분을 쓴다.
- `taiki-e/install-action`이 `cargo-deny`와 `wasm-bindgen-cli`를 실행마다 받는다. 옛 CI의 도구 캐시는 gitleaks와 shellcheck 압축 파일에만 남겼으므로, GitHub 릴리스 내려받기 장애(F35)가 나면 CI가 멈춘다.
- `data-gate`는 상태를 올린 계정이 소유자의 로그인인지만 본다. 소유자 계정의 토큰이 있는 곳에서는 누구나 올릴 수 있다. 그 토큰은 이 Mac의 `gh`에만 둔다.
- 저장소를 조직으로 옮기면 `github.repository_owner`가 조직 이름이 되어 `data-gate`와 `lock-owner-issues`의 비교가 맞지 않는다. 그때 바꾼다.


## #84에서 본 것 (2026-12-17)

그때는 `macos` job이 있었다.

| 항목 | 결과 |
| --- | --- |
| 첫 실행의 도구 설치, Linux `npm run test:tools` | 통과. macOS의 `taiki-e/install-action`이 `wasm-bindgen-cli`를 받았다 |
| macOS e2e | 첫 두 실행에서 392 통과·1 실패(F57, F60). 시험을 고친 뒤 통과했고, 병합 뒤 `develop` push의 실행도 통과했다 |
| `pull_request_target` | 기본 차단으로 `startup_failure`. 위 Actions 정책을 더한 뒤 통과(F61). 수동 실행은 정책 전에도 됐다 |
| `data-gate` 상태 | PR 머리 커밋에 붙는다. 올린 계정은 `github-actions[bot]`이고, 필수 검사의 소스는 "any source"다. 판정 전에 `pending`이 먼저 올라온다 |
| 가짜 동명 job, 진짜 상태가 failure | 병합 막힘(`BLOCKED`) |
| 가짜 동명 job, 진짜 상태 없음(워크플로를 잠깐 끄고) | **막히지 않음(`CLEAN`).** 위 [한계](#한계와-아직-모르는-것) |
| `check-data` 게시 뒤 재판정 | `data-gate`가 success로 바뀌고 병합 가능해졌다(PR #98, 병합하지 않고 닫음) |
| `lock-owner-issues` | 소유자가 연 이슈가 열리자 잠겼다(#99) |

**보지 못한 것:** 두 번째 계정이 필요한 둘(포크 PR의 실행 승인과 `commits/<sha>/pulls`, 외부인 이슈가 잠기지 않는 것), 그리고 `data-gate`가 `develop`이 아닌 기준의 PR에서 읽는 커밋.
