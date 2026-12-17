# CI: 필수 검사, check:data 상태, 작업 이슈 잠금

공개 저장소 전환([ADR 0003](../adr/0003-publish-from-a-rewritten-repository.md), #78)에서 병합 판정을 PR의 CI로 옮기기 위한 파일들이다(#80). **저장소가 비공개인 동안 모든 job은 건너뛰어지고**(`github.event.repository.private == false`), 병합 판정은 아직 로컬 게이트(`ops/merge-lock.sh`)다([프로세스](process.md#구현-세션의-병합)). 로컬 게이트를 없애는 것은 #85다. 공개 저장소에서 실제로 통과하는 것을 보는 것은 #84이고, 이 문서의 워크플로는 아직 한 번도 실행하지 않았다.

## 파일

| 파일 | 하는 일 |
| --- | --- |
| `.github/workflows/ci.yml` | `pull_request`, `develop` push, 수동 실행에서 검사를 돌린다(`secrets`, `linux`, `macos`). |
| `.github/workflows/data-gate.yml` | `pull_request_target`(과 PR 번호를 받는 `workflow_dispatch`)에서 돌며, PR 머리 커밋에 `data-gate` **커밋 상태**를 올린다. 이 상태가 필수 검사다. |
| `.github/workflows/lock-owner-issues.yml` | 소유자가 연 이슈를 잠근다. |
| `ops/post-check-data-status.sh` | 이 Mac에서 `check:data`가 통과한 트리에 `check-data` 커밋 상태를 올리고, `data-gate`에 다시 판정하라고 요청한다. |
| `ops/ci-workflow.test.mjs` | 위 파일들의 구조, 고정 버전, `data-gate`와 상태 스크립트의 셸을 로컬에서 시험한다(`npm run test:tools`). |

옛 CI(`git log --diff-filter=D -- .github/workflows/ci.yml`로 지운 커밋을 찾고, 그 부모의 `.github/workflows/ci.yml`)에서 도구 버전 고정, 해시 확인, 캐시, `Swatinem/rust-cache`와 `taiki-e/install-action` 사용을 가져왔다. 지운 이유는 [F19](friction-log.md)(Actions 분)와 [F57](friction-log.md)(e2e 3건이 Linux에서만 실패)이다. 공개 저장소는 분을 무료로 쓰므로 F19는 사라지고, F57 때문에 화면 시험(e2e)은 설치처와 같은 macOS에서 돌린다.

## 필수 검사 이름

GitHub의 `develop` 규칙 세트에서 필수로 지정할 이름이다. `secrets`, `linux`, `macos`는 job 이름이 곧 검사 이름이고, `data-gate`는 job이 아니라 `data-gate.yml`이 올리는 커밋 상태의 이름이다(그 job의 이름은 `data-gate-run`으로 일부러 다르게 둔다).

| 검사 | 러너 | 들어 있는 것 |
| --- | --- | --- |
| `secrets` | Linux | gitleaks 8.30.1, 병합 결과의 전체 이력 |
| `linux` | Linux | 타입 검사, vitest, pytest, 도구 테스트(shellcheck 0.11.0), cargo-deny, 공개 빌드(`dist/data`가 없는지까지) |
| `macos` | macOS | `test:rust`(fmt, clippy, test), e2e(Playwright, 합성 픽스처) |
| `data-gate` (커밋 상태) | `data-gate.yml`, PR만 | 데이터·엔진 경로를 바꾼 PR이면 `check-data` 상태를 요구한다. 시작할 때 `pending`, 끝에 `success`/`failure`, 판정 중 오류면 `error`를 올린다 |

로컬 게이트의 모든 검사(`npm run check`의 다섯 단계, e2e, cargo-deny, 공개 빌드, gitleaks)가 위에 있고, `ops/ci-workflow.test.mjs`가 `npm run check`나 `merge-lock.sh`가 검사를 바꾸면 실패해 둘의 차이를 막는다. 건너뛰어진 job은 필수 검사로 통과 처리되지만, `data-gate`는 상태라서 job이 건너뛰어지면(비공개) 올라오지 않아 필수로 걸어 두면 대기 상태에 머문다. 그래서 규칙 세트의 필수 검사는 저장소를 공개한 뒤에 건다.

CI에 없는 것: `check:data`(실제 데이터가 필요하다, 아래), `perf:e2e`(공유 러너의 시간은 증거가 못 된다), 주문 기능 빌드(어떤 단계도 `--features`를 넘기지 않는다), pre-push 훅의 저장소 밖 단어 목록 검사(#79, `.githooks/push-leak-check.sh`: 목록이 소유자 기기에만 있다. CI는 gitleaks만 돌린다).

## check:data 상태

`check:data`는 이 Mac의 원본 체크아웃에서만 돈다. CI는 그 결과를 커밋 상태 `check-data`로 받는다.

1. 원본 체크아웃에서 PR의 머리 커밋을 받아 `npm run check:data`를 돌린다. 통과하면 `ops/gate-stamp.sh`가 그 **트리**에 통과 표시를 남긴다(깨끗한 체크아웃에서 시작과 끝의 트리가 같을 때만).
2. 브랜치를 push한 뒤 `ops/post-check-data-status.sh [<커밋>]`을 원본 체크아웃에서 돌린다. 그 커밋의 트리에 정확히 맞는 표시가 있을 때만 `check-data`(success, 설명 `check:data passed on tree <트리 sha 전체>`)를 올린다. **다른 트리의 표시는 쓰지 않는다.** 문서만 바꾼 뒤 커밋도 새 트리이므로, progress·history 갱신은 `check:data` 전에 커밋한다. 스크립트는 올린 뒤 그 커밋의 열린 PR마다 `data-gate`에 다시 판정하라고 요청한다(4번).
3. `data-gate.yml`은 PR이 `ops/paths.sh`의 `data_path`에 드는 파일(이름이 바뀐 파일은 옛 이름도)을 바꿨을 때만 `check-data` 상태를 요구한다. 경로 목록은 이 한 곳이고, **PR이 아니라 기준 브랜치의 `ops/paths.sh`**를 읽는다. 요구할 때는 머리 커밋의 `check-data`가 success이고, 올린 사람이 저장소 소유자이고, 설명의 트리가 머리 커밋의 트리와 같아야 `data-gate`가 success다. 아니면 failure다. 머리 커밋은 이벤트가 아니라 API에서 읽는다. PR의 기준 브랜치를 바꾸는 편집(`edited`)에서도 다시 판정한다.
4. 상태는 커밋마다 따로다. 머리 커밋이 바뀌면(push, rebase) 이전 상태는 따라오지 않으므로 `check:data`를 다시 돌려 올린다. 변경이 3000개 파일 이상이면 데이터 경로를 바꾼 것으로 본다. `ops/post-check-data-status.sh`는 올린 뒤 그 커밋의 열린 PR마다 `data-gate.yml`을 `workflow_dispatch`(PR 번호 입력)로 다시 돌린다. 머리 커밋을 SHA로 찾는 재실행은 `pull_request_target` 실행이 기준 커밋에 붙어 못 찾을 수 있어 쓰지 않는다.

`develop` push에서는 `data-gate`를 돌리지 않는다. 병합 커밋의 트리는 PR 머리의 트리와 다를 수 있어 상태가 없다. 병합 판정은 PR에서 끝난다.

외부인의 PR이 데이터·엔진 경로를 바꾸면 소유자가 코드를 읽은 뒤에 이 Mac에서 그 커밋으로 같은 순서를 밟는다. 상태 게시는 소유자 계정으로 하는 일이고 `check:data`는 원본 체크아웃에서만 돌므로, 에이전트의 워크트리 세션은 올리지 못한다(스크립트가 워크트리를 거부한다).

## 신뢰 경계

`data-gate`가 막으려는 것은 **실수와 포크 PR**이다. 쓰기 권한이 있는 사람이나 브랜치는 막지 못한다.

- 포크 PR의 코드는 `data-gate.yml`에 닿지 않는다. 그 워크플로는 기준 브랜치의 커밋만 체크아웃하고 PR의 코드를 받지도 돌리지도 않으며, PR에서 온 값(번호, 파일 이름)은 셸에 끼우지 않고 `env`로 넘긴다. `statuses: write`는 이 job만 가진다. 시험이 이를 고정한다.
- 이 저장소에 쓰기 권한이 있는 브랜치는 워크플로를 고치거나 `data-gate` 상태를 직접 올릴 수 있다. 쓰기 권한은 소유자와 에이전트의 것이고, 에이전트의 PR은 독립 검토가 본다.
- `ci.yml`의 다른 필수 검사(`secrets`, `linux`, `macos`)와 `.gitleaks.toml`, `deny.toml`은 PR이 고칠 수 있다. 그래서 `.github/`를 바꾼 외부 PR은 실행을 승인하기 전과 병합하기 전에 사람이 본다.

## 작업 이슈 잠금

`lock-owner-issues`는 저장소 소유자가 이슈를 열면 그 이슈를 잠근다(`issues: write`만 가진다. 코드를 체크아웃하지 않는다). 소유자의 이슈는 권한 확인 없이 도는 에이전트의 작업 지시이므로, 외부인의 댓글이 그 안에 들어가면 안 된다. 잠긴 이슈에는 소유자와 쓰기 권한이 있는 협업자만 댓글을 단다. 외부인의 이슈는 잠기지 않는다. 소유자가 읽고 확인한 뒤 새 작업 이슈로 옮겨 적는다. 이 워크플로는 `opened`만 보므로 이미 열린 이슈는 잠그지 않는다(전환 때 다시 만드는 이슈는 저장소가 비공개일 때 만들어 이 워크플로가 건너뛰므로, 복사 도구가 잠근다).

## 저장소 설정 (공개 전환 때 소유자가 한다)

워크플로 파일로는 정할 수 없는 설정이다. 설정 변경은 소유자의 승인 항목이다(AGENTS.md).

- **Settings → Actions → General**
  - Fork pull request workflows from outside collaborators: **Require approval for all outside collaborators**. 외부인 PR의 CI는 매번 승인한다. 승인 전에 PR이 바꾼 워크플로와 `ops/`를 읽는다. PR의 워크플로 파일이 그 PR에서는 PR의 것으로 돈다.
  - 같은 곳의 "Send write tokens to workflows from fork pull requests"와 "Send secrets and variables to workflows from fork pull requests"는 **끈다**(기본값). `ci.yml`은 `pull_request`만 쓰고 비밀값을 읽지 않는다. `pull_request_target`은 `data-gate.yml` 하나만 쓴다([신뢰 경계](#신뢰-경계)). 이 트리거는 외부인 PR의 실행 승인과 상관없이 돌지만 기준 커밋의 코드로 API만 읽고 상태를 올린다.
  - Workflow permissions: **Read repository contents and packages permissions**. "Allow GitHub Actions to create and approve pull requests"는 끈다. 워크플로가 쓰기 권한을 쓰는 곳은 `lock-owner-issues`의 `issues: write`와 `data-gate.yml`의 `statuses: write` 둘이다.
  - Actions permissions: **Require actions to be pinned to a full-length commit SHA**를 켠다. 워크플로의 모든 액션은 이미 SHA로 고정돼 있다(`# vX.Y.Z` 주석). 올릴 때는 SHA와 주석을 함께 바꾸고 `ops/ci-workflow.test.mjs`를 돌린다.
- **Settings → General → Pull Requests**: **Allow auto-merge**를 켠다. 자동 병합은 소유자의 PR(에이전트가 올린 것 포함)에만 건다. 외부인의 PR은 소유자가 diff를 읽고 직접 병합한다.
- **Settings → Rules → Rulesets**, 대상 `develop`
  - **Require a pull request before merging**.
  - **Require status checks to pass**: `secrets`, `linux`, `macos`, `data-gate`. 저장소가 공개된 뒤, 첫 실행이 통과해 이름이 목록에 나타나면 건다(비공개인 동안은 상태가 올라오지 않아 걸면 병합이 막힌다). `data-gate`는 커밋 상태이므로 검사 소스는 "any source"로 둔다(워크플로의 토큰이 올린 상태가 어느 앱으로 보이는지는 #84에서 보고, 앱을 고를 수 있으면 고른다). "Require branches to be up to date before merging"은 켠다(상태가 머리 커밋 기준이므로, 기준이 앞서면 새 머리에서 다시 통과해야 한다).
  - **Block force pushes**, **Restrict deletions**. `main`에는 같은 두 개를 걸고, 릴리스 태그의 fast-forward는 소유자의 푸시로만 한다([브랜치](process.md#브랜치)).

## 한계와 아직 모르는 것

- 워크플로를 실행한 적이 없다. 문법은 Ruby의 YAML 파서로, 구조와 고정은 `ops/ci-workflow.test.mjs`로, `data-gate`와 상태 스크립트의 셸은 가짜 `gh`로 확인했다. 실제 러너에서의 동작(`taiki-e/install-action`이 `wasm-bindgen-cli`를 macOS에서 받는지, Linux에서 `npm run test:tools`가 통과하는지, macOS 러너의 e2e)은 #84에서 처음 본다. Linux에서 도구 테스트를 돌린 마지막 기록은 2026-12-01이고, 그 뒤 추가된 테스트는 Linux에서 돌린 적이 없다.
- F57의 e2e 3건은 macOS에서는 통과했지만, GitHub의 macOS 러너(글꼴, 화면 크기)에서의 결과는 모른다.
- `taiki-e/install-action`이 `cargo-deny`와 `wasm-bindgen-cli`를 실행마다 받는다. 옛 CI의 도구 캐시는 gitleaks와 shellcheck 압축 파일에만 남겼으므로, GitHub 릴리스 내려받기 장애(F35)가 나면 CI가 멈춘다.
- `data-gate`는 상태를 올린 계정이 소유자의 로그인인지만 본다. 소유자 계정의 토큰이 있는 곳에서는 누구나 올릴 수 있다. 그 토큰은 이 Mac의 `gh`에만 둔다.
- 저장소를 조직으로 옮기면 `github.repository_owner`가 조직 이름이 되어 `data-gate`와 `lock-owner-issues`의 비교가 맞지 않는다. 그때 바꾼다.


## #84에서 실제로 볼 것

공개 저장소에서 처음 돌릴 때 아래를 확인하고 결과를 이 문서에 적는다.

- **가짜 동명 job:** `data-gate`라는 이름의 job(항상 성공)을 `ci.yml`에 더하고 데이터 경로를 바꾼 PR이, 진짜 `data-gate` 상태가 failure일 때 병합되지 않는다. [신뢰 경계](#신뢰-경계)의 전제가 실제로 맞는지 보는 항목이다. 진짜 상태가 아직 없을 때(`pending`이거나 올라오기 전)도 같은 PR이 병합되지 않는지 본다. 상태가 전혀 없고 가짜 검사만 초록이면 그 이름의 필수 조건이 가짜만으로 채워질 수 있어, `data-gate.yml`은 이벤트의 머리 커밋에 `pending`부터 올린다.
- `pull_request_target`의 `data-gate` 상태가 PR 머리 커밋에 붙고(상태를 올린 계정과 앱이 무엇으로 보이는지 포함), PR 화면의 필수 검사 목록에 이름 `data-gate`로 나타난다.
- `pull_request_target`에서 워크플로 파일과 `github.sha`가 PR의 기준 브랜치가 아니라 저장소의 기본 브랜치(`develop`)의 것인지(문서의 "기준 브랜치"가 `develop`을 목표로 하는 PR에서만 맞는다), 포크 PR의 커밋에서 `commits/<sha>/pulls`가 열린 PR을 돌려주는지(아니면 재판정은 `gh workflow run`을 손으로 한다).
- `ops/post-check-data-status.sh`가 올린 `check-data` 뒤의 `workflow_dispatch` 재판정이 PR 머리 커밋의 `data-gate`를 success로 바꾼다.
- 포크 PR(또는 읽기 전용 토큰의 PR)에서 `ci.yml`이 비밀값 없이 돌고 실행 승인을 기다린다.
- 첫 실행의 `taiki-e/install-action`(macOS의 `wasm-bindgen-cli`), Linux의 `npm run test:tools`, macOS의 e2e 결과.
- `lock-owner-issues`가 소유자가 연 이슈를 잠그고 외부인의 이슈는 잠그지 않는다.
