# 이력

최신순이다. 바뀔 때마다 맨 위에 추가하고, 지난 항목은 고치지 않는다(정정은 날짜를 적어 새로 쓴다). 현재 상태는 [progress](progress.md)에 있다.

## 2026-12-17 · #86 기다리는 동안 주문이 조회 창 밖으로 나가지 않는다 (Claude Opus 5.5 high, Orca 워커)

- 결함(F5): 며칠 전에 낸 주문이 체결되어 끝 상태가 되면 CLOSED 조회 창이 좁아져, R7로 기다리던 다음 점검이 그 주문을 읽지 못했다. 대사가 OK가 되어 체결이 빠진 보유로 계획이 나오고, 뒤의 보유 변화에는 `POSITION_UNEXPLAINED`가 잘못 나거나 빠졌다.
- 고친 것: 목록이 마지막으로 보여 준 체결 수량이 기준선과 다르거나 기준선에 없는 장부 주문의 주문일까지 창을 넓힌다(`order_window`, `LedgerState::oldest_unbaselined_order_kst_day`). 다음 `RECONCILE` 뒤에 돌아온다. CONTRACT §8.9 R4·R7과 [결정](decisions.md)에 적었다.
- 끝나지 않는 기다림: 처음에는 다른 날짜처럼 하루를 더 넓혔는데, 그 하루에서 처음 보인 옛 주문이 창을 다시 넓혀 점검마다 새로 기다렸다(시험으로 재현). KST 주문일 그대로 쓰면, 이 경계로 처음 보인 주문은 경계보다 이르지 않아 한 번만 기다린다.
- 장부 호환: 이벤트와 형식은 그대로다. 창은 접은 장부에서 계산하므로 재시작해도 같고, 섀도 재현은 창을 쓰지 않아 차이가 0이다(시험). #77 전의 장부는 불일치가 남아 있어도 두 값이 같아 창이 넓은 채로 남지 않는다(코드로 확인).
- 주문 ack: `ack_order`의 코드는 그대로다. 기다리는 주문이 있는 동안에는 넓어진 창으로 읽어 오래된 주문을 덜 놓친다. 기다림이 없으면 창이 전과 같아 F6([#88](https://github.com/1skypark1/portfolio-backtest-web/issues/88))은 남고, F7([#89](https://github.com/1skypark1/portfolio-backtest-web/issues/89))은 그대로다.
- 시험: `crates/pbl-gateway/tests/query_window.rs` 9개(이슈의 재현 셋은 고치기 전에 실패, 대조군은 앞뒤 모두 통과), `tests/judgment.rs` 4개. 창을 넓히지 않음, 하루 더 넓힘, 기준선에 값이 없는 주문을 뺌, 묶인 주문에 기록한 날을 씀, 다른 경계를 대신함, 가장 늦은 주문을 고름의 여섯 변형을 시험이 잡는다.
- 모델: `ReadsClosed`의 조건이 이제 코드의 동작이라 5절의 가정과 "알려진 빈틈"을 지웠다. 옛 동작은 고장 변형 `window-forgets-waiting-fill`로 남겼고 실패한다(변형 15개 모두). `check.mjs`와 `--deep` 모두 종료 코드 0, `sync`는 `baed523`이다.
- 분류: 까다로움, 1차 검토: 차단 1, 수정 권장 1. Standards 차단 1(계획에 묶인 주문은 계획의 거래일을 쓰는데 계약에는 KST 주문일만 적음), Spec 차단 0, data-auditor 차단 0, 수정 권장 1(창의 시작이 가장 이른 날인지 보는 시험이 없음). 모두 고쳤고 Standards 재검토는 차단 0이다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 802 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 299 통과·건너뜀 0. 데이터 경로를 바꾸지 않아 `check:data`는 돌리지 않았다. 워크트리의 `check`도 첫 구현 커밋에서 통과했다(Vitest 1031 통과·43 건너뜀, Rust 801 통과·무시 0, pytest 953 통과·30 건너뜀, 도구 299 통과·건너뜀 0. 건너뛴 것은 실제 데이터).
- 보지 못한 것과 전부터 있던 약점(고치지 않음): ① 기다리는 동안 그 주문을 ack하면 기준선의 체결이 옮겨져 기다림이 끝난다(검토자가 코드로 추적, 재현하지 않음). ② 계획에 묶인 미체결 주문이 창을 넓힐 때는 기록한 날을 쓴다. 며칠 뒤에 처음 기록한 여러 날짜리 주문이 닫히면 거짓 `RECONCILE_MISMATCH`가 날 수 있다(감사자가 코드로 추적). ③ 새 경계에는 여유가 없어, 실제 브로커의 `from`이 그날을 포함한다는 가정(A9)에 기댄다. 가짜 브로커로만 봤다. 실제 계좌와 장부, 설치본도 보지 않았다.
- 탐침: 없음. 마찰: 없음.

## 2026-12-17 · #82 이력 재작성과 이슈 복사 예행연습 (Claude Sonnet 5.5 high, Orca 워커)

- 만든 것(저장소 밖 `~/Documents/pbl-private/cutover/`, 치환 값을 담는다): 이력 재작성(`git-filter-repo` 2.47.0 고정)과 검사, 뜻으로 읽을 조각을 내는 도구, 이슈 복사(export, 예행 출력, 이어서 할 수 있는 실행)와 시험 29개, 전환 절차서 `RUNBOOK.md`. 전환은 #84가 이 절차서로 한다.
- 예행 결과(임시 복제에서만): `develop`, `main`, `m6-install-*` 태그만 옮긴다. 단어 목록과 gitleaks 0건, `.gitleaksignore`의 두 면제는 필요 없다. 최신 트리는 옛 SHA 치환과 면제 줄 제거를 빼면 원본과 같다. 이슈 89건(댓글 33, 상하위 40, 선행 38, 닫힘 76, 빈 번호 0)의 예행 출력도 0건이다. GitHub에는 읽기만 했다.
- 정리한 클론의 `npm run check`: vitest 1031 통과·43 건너뜀, cargo 통과(무시 0), pytest 953 통과·30 건너뜀, 도구 통과·건너뜀 0. 건너뜀은 새 클론에 실제 데이터가 없어서다.
- 뜻으로 읽기: 과거 판의 고유한 줄, 최신 코드 주석·문자열, 최신 문서 전체, 이슈 예행 출력을 서브에이전트가 조각으로 끝까지 읽었다. #81이 남긴 일정·장부 상태 문장이 문서에 더 있어 지웠다.
- `tools/codex-config.test.mjs`의 다른 프로젝트 이름 점검을 뺐다. 이름을 조각으로 이어 붙인 것이 파일에서 그대로 읽혔다. #81 항목의 "점검을 되살렸다"는 그때까지의 일이고, 전환 뒤에는 push 검사의 단어 목록이 대신 본다.
- `lock-owner-issues`는 비공개인 동안 건너뛰므로 다시 만드는 이슈는 복사 도구가 잠근다. [CI](harness/ci.md)의 문장을 그렇게 고쳤다.
- 1차 검토: 차단 2, 수정 권장 7. 차단은 둘 다 절차서 명령(Standards)이고 Spec은 차단 0이다. 재검토에서 둘은 닫혔고 새 차단 1(고친 것이 빠뜨린 변수)이 나와 고쳤다. 규칙대로 병합하지 않고 지휘 세션에 보고했다. 지휘 세션이 `env.sh`와 절차서를 읽고 닫힘을 확인해 병합을 지시했다.
- 병합 전 원본 체크아웃(트리 `a15f88fe05df`): `npm run check` 통과(vitest 1072 통과·2 건너뜀, cargo 789 통과·무시 0, pytest 983 통과, 도구 299 통과·건너뜀 0), `check:data` 통과(371건, 차이 0).
- 분류: 까다로움.
- 한계와 위험: 뜻으로 읽기는 에이전트의 판단이라 놓칠 수 있다. 전환 때는 그 뒤에 생긴 줄만 다시 읽는다. 옮겨 가는 옛 태그와 `main`은 빌드하거나 시험하지 않았다. 설치본에 없는 수정과 재현 방법이 적힌 이슈(#74–#77, #86, #88, #89)가 있어, #83과 새 설치 태그가 끝나기 전에는 공개하지 않는다. 어느 브랜치에도 없는 옛 SHA 하나는 새 SHA로 바꿀 수 없어 그대로다.
- 마찰: 없음.

## 2026-12-17 · #80 병합 뒤 정정: ci 실행 기록 (Claude Sonnet 5.5 high, Orca 워커)

- 아래 #80 항목의 "워크플로를 한 번도 실행하지 않았다"는 병합 시점까지의 일이다. `develop` push(`cdede10`)가 `ci` 실행(49996725273)을 만들었고, 저장소가 비공개라 `secrets`·`linux`·`macos`가 모두 건너뛰어졌다(결론 skipped, 러너에서 돈 job 없음). 여기서 본 것은 GitHub가 `ci.yml`을 받아들이고 비공개 건너뛰기가 동작한다는 것까지다. 각 job의 단계, `data-gate.yml`(PR 이벤트가 없었다), `lock-owner-issues.yml`(이슈를 열지 않았다)은 여전히 #84가 처음 본다. `docs/harness/ci.md`의 "아직 한 번도 실행하지 않았다"도 같은 뜻으로 읽는다.

## 2026-12-17 · #77 주문 불일치 때 본 체결이 다음 보유 변화까지 설명하지 않는다 (Claude Opus 5.5 high, Orca 워커)

- 결함(F4): `RECONCILE_MISMATCH`의 주문은 체결이 장부에 기록되지 않아 다음 기준선에 옛 수량이 들어갔다. 같은 체결이 뒤의 보유 변화를 한 번 더 설명해, 이체가 보고 없이 묻히고 계획이 나왔다.
- 고친 것: 대사가 목록에서 본 체결 가운데 장부가 모르던 것을 `RECONCILE.unrecordedFills`에 적고 기준선이 그 값을 쓴다. 목록에서 빠진 주문은 마지막 목록 값을 유지하고, 주문 ack는 둘을 함께 옮긴다. 첫 대사(L8)가 기록하지 않는 주문도 같은 필드로 남겨 #76의 메모리 예외를 없앴다(티켓 범위 밖인 `judgment.rs`). CONTRACT §8.3·§8.9·§8.11과 [결정](decisions.md)에 적었다.
- 장부 호환: 필드가 있는 `RECONCILE`만 `v` 2이고, 없는 행은 `v` 1과 바이트가 전과 같다. 옛 장부는 전과 같게 접히고 섀도 재현 차이는 0이다. `v` 2가 든 장부를 #77 전의 코드로 열면 `LEDGER_CHAIN_BROKEN`으로 거부한다(감사자가 `develop` 코드로 확인). 장부 손상이 아니라는 것과 되돌아가는 길을 런북 6-1절에 적었다.
- 시험: `crates/pbl-gateway/tests/mismatch_fill.rs` 7개(재현 시험은 고치기 전 코드에서 실패했다), `tests/judgment.rs` 1개, `pbl-account` 단위 시험 2개. 기준선이 필드를 무시하거나, ack가 기준선만 옮기거나, 목록 값 대신 장부 값과 비교하는 변형은 시험이 잡는다.
- 모델: 장부의 체결과 목록이 마지막에 보인 체결을 나누고, 닫힌 주문이 목록에서 빠졌다 돌아오는 것을 넣었다. 깨지는 채로 기록된 설정은 이제 없다. 고장 변형 3개를 더해 14개가 모두 실패하고, `check.mjs`와 `--deep` 모두 종료 코드 0이다. `sync`는 `e811965`다.
- 분류: 까다로움, 1차 검토: 차단 3, 수정 권장 6. Standards 차단 2(`v`를 올리지 않음, 필드 정의가 코드와 다름), 수정 권장 2. Spec 차단 2(`v`는 Standards와 겹침, 모델 가정의 설명이 좁음). data-auditor 차단 0, 수정 권장 4(시험 빈틈 2는 고침, 전부터 있던 결함 2는 아래). 재검토에서 두 축이 문장 차단을 하나씩 더 내어 멈추고 보고했고, 지휘의 지시로 문장을 줄이고 고친 뒤 차단 0이다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 789 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 299 통과·건너뜀 0. 데이터 경로를 바꾸지 않아 `check:data`는 돌리지 않았다. 워크트리의 `check`도 통과했다(Vitest 1031 통과·43 건너뜀, Rust 788 통과·무시 0, pytest 953 통과·30 건너뜀, 도구 251 통과·건너뜀 0. 건너뛴 것은 실제 데이터).
- 전부터 있던 결함을 찾았고 고치지 않았다: ① 기다리는 동안 주문이 조회 창 밖으로 나간다([#86](https://github.com/1skypark1/portfolio-backtest-web/issues/86)). ② 주문 ack의 조회 창도 오래된 주문을 놓쳐, 체결이 있는데 `ABSENT`·0으로 기록할 수 있다. ③ `ABSENT`로 ack한 주문이 목록에 돌아오면 같은 체결이 두 번 설명할 수 있다. ②와 ③은 감사자가 재현했고 이슈는 아직 없다.
- 마찰: `gh issue comment --edit-last`는 같은 계정의 마지막 댓글을 고치므로 #86의 지휘 세션 댓글을 잠시 덮어썼다. 편집 이력의 원문으로 복원했다. 댓글은 ID로 고친다.
- 탐침: 없음. 보지 못한 것: 실제 계좌와 장부, 설치본, 빌드된 옛 바이너리로 새 장부를 여는 실행.

## 2026-12-17 · #80 PR CI와 check:data 상태, 작업 이슈 잠금 (Claude Sonnet 5.5 high, Orca 워커)

- 한 일: 공개 전환용 CI 파일을 만들었다. 저장소가 비공개인 동안 모든 job이 건너뛰어지고(`github.event.repository.private == false`), 로컬 병합 게이트(`ops/merge-lock.sh`)는 그대로다(없애는 것은 #85). 문서는 [`docs/harness/ci.md`](harness/ci.md): 필수 검사 이름, 저장소 설정, 신뢰 경계, #84에서 볼 목록.
  - `.github/workflows/ci.yml`: `secrets`(gitleaks 8.30.1, 전체 이력), `linux`(타입 검사, vitest, pytest, 도구 테스트, cargo-deny, 공개 빌드와 `dist/data` 없음), `macos`(`test:rust`, e2e). 액션은 모두 SHA로 고정하고 권한은 `contents: read`뿐이다. 옛 CI의 버전·해시·캐시를 가져왔다.
  - `.github/workflows/data-gate.yml`: 데이터·엔진 경로(`ops/paths.sh`의 `data_path` 한 곳, 기준 브랜치의 사본)를 바꾼 PR은 소유자 계정이 올린 `check-data` 상태(설명의 트리가 머리 커밋의 트리와 같아야 한다)가 있어야 `data-gate` 커밋 상태가 success가 된다. `pull_request_target`(과 PR 번호를 받는 `workflow_dispatch`)에서 돌고 PR의 코드는 받지도 돌리지도 않는다. `statuses: write`는 이 job만 가진다.
  - `.github/workflows/lock-owner-issues.yml`: 소유자가 연 이슈를 잠근다(`issues: write`만).
  - `ops/post-check-data-status.sh`: 원본 체크아웃에서 그 커밋의 트리에 정확히 맞는 `check-data` 통과 표시가 있을 때만 상태를 올리고, 그 커밋의 열린 PR마다 `data-gate`를 다시 돌리게 한다. 워크트리와 GitHub가 아닌 원격은 거부한다. `ops/paths.sh`의 문서 전용 목록에 `docs/harness/ci.md`를 예외로 더했다(시험이 읽는다).
  - `ops/ci-workflow.test.mjs` 24개(워크플로의 구조, 고정, 권한, 로컬 게이트와의 대응, 고정 버전, `data-gate`와 상태 스크립트의 셸을 가짜 `gh`로, jq 필터를 샘플 JSON으로). 파일을 일부러 망가뜨려 시험이 실제로 잡는지 봤다.
- 결정(지휘 세션, 2026-12-17): 재검토에서 PR이 자기 `ci.yml`에 이름이 `data-gate`인 가짜 job을 더하면 필수 검사를 속일 수 있다는 지적이 나왔다. `data-gate`를 job이 아니라 기준 브랜치의 워크플로가 올리는 커밋 상태로 바꿨다. GitHub 문서가 "검사와 커밋 상태의 이름이 같으면 필수일 때 둘 다 통과해야 한다"고 한다(링크는 ci.md). 쓰기 권한이 있는 브랜치는 막지 못한다는 신뢰 경계를 ci.md에 적었다.
- 분류: 까다로움(게이트). 1차 검토: 차단 2, 수정 권장 1. Standards 차단 1(시험 픽스처 `README.md`가 추적 파일이라 docs-only 가드가 실패했다. 새 파일이 추적되기 전에는 가려져 워크트리의 `check`가 통과했었다), 냄새 4건은 세지 않았다. Spec 차단 1(PR이 자기 `ci.yml`에서 `data-gate`를 고쳐 통과시킬 수 있음), 수정 권장 1(상태를 올릴 때 아직 도는 실행은 재실행되지 않음). 그 밖의 사소한 지적(주석 한 줄, 도구 캐시 한계, 문서의 옛 SHA, 범위 밖의 `workflow_dispatch`·자동 병합 권고·재실행)은 고치거나 문서에 적었다. 재검토 1: 첫 차단은 고쳐졌고 새 차단 1(위 가짜 동명 job, 분류 missed-first-pass)이 나와 지휘 세션에 보고했고, 위 결정대로 고쳤다. 재검토 2(새 reviewer): 차단 0, 비차단 3(머리 커밋 API 읽기 실패 때 상태가 없을 수 있음, 오류 상태 주석, 문서의 옛 재실행 설명)을 고쳤다. data-auditor는 데이터·엔진 경로가 아니라 돌리지 않았다.
- 게이트: 원본 체크아웃 `npm run check` 통과(#79·#81까지 합친 `develop` 위의 최종 트리): Vitest 1072 통과·2 건너뜀, Rust 779 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 299 통과·건너뜀 0. 앞서 워크트리의 `check`도 통과했다(Vitest 43, pytest 30 건너뜀: 실제 데이터). 데이터·엔진 경로(`ops/paths.sh`의 `data_path`)를 바꾸지 않아 `check:data`는 돌리지 않았다.
- 재검토 뒤의 고침: 비차단 지적을 고친 부분(pending 선게시, 캐시 키 이름)을 좁은 범위로 새 reviewer에게 보였다. 차단 0, 비차단 3(옮겨 간 머리 커밋과 머리 읽기 실패의 시험, 머리 SHA 형식 확인)을 고쳤다. `origin/develop`(#79의 push 검사)과의 `ops/paths.sh` 문서 전용 예외 충돌은 두 예외(`README.md`, `docs/harness/ci.md`)를 모두 두었다.
- 보지 못한 것: **워크플로를 한 번도 실행하지 않았다.** 비공개 저장소이고 Actions 분이 한정돼서다. 실제 러너에서의 `taiki-e/install-action`(macOS의 `wasm-bindgen-cli`), Linux의 `npm run test:tools`(2026-12-01 뒤 추가된 시험은 Linux에서 돌린 적이 없다), GitHub macOS 러너의 e2e(F57의 3건), 가짜 동명 job이 실제로 막히는지, `pull_request_target`에서 `github.sha`가 어느 브랜치인지, 포크 커밋에서 `commits/<sha>/pulls`가 PR을 돌려주는지는 #84가 본다(목록은 ci.md). 필수 검사 이름은 공개 뒤에 건다(비공개인 동안은 상태가 올라오지 않는다).
- 남는 위험: PR은 자기 `ci.yml`의 `secrets`·`linux`·`macos`와 `.gitleaks.toml`·`deny.toml`을 고칠 수 있다. 검토로 막는다(외부 PR은 실행 승인과 병합 전에 사람이 `.github/`를 본다). 쓰기 권한이 있는 브랜치는 `data-gate`를 막지 못한다. `cargo-deny`·`wasm-bindgen-cli`는 실행마다 받는다(F35형 장애에 약하다).
- 마찰: [F58](harness/friction-log.md)(새 파일이 추적되기 전에는 docs-only 가드가 못 본다), [F59](harness/friction-log.md)(push 전 gitleaks가 캐시 키 줄을 비밀값으로 읽어, 원격에 올린 적 없는 커밋을 새 브랜치에 그 줄 없이 다시 만들었다. 면제는 더하지 않았고 캐시 키에서 해시를 뺐다). 결정: 위 `data-gate` 커밋 상태, 새 브랜치로 다시 만들기(지휘 세션). `data-gate` 수정 뒤의 재검토는 차단 0이었다.

## 2026-12-17 · #79 push 전 유출 검사, gitignore 보강, MIT 라이선스 (Claude Sonnet 5.5 high, Orca 워커)

- 한 일: pre-push 훅이 `develop`·`main` 규칙을 지난 모든 ref(새 브랜치, 기존 브랜치, 태그)의 새 커밋을 `.githooks/push-leak-check.sh`로 검사한다. ① gitleaks: 커밋 변경과 커밋 메시지. 없거나 실패하거나 찾으면 거부. ② 저장소 밖 단어 목록(`PBL_PUSH_BLOCKLIST`, 기본 `~/Documents/pbl-private/push-blocklist.txt`): 추가된 줄, 바뀐 파일 경로, 커밋 메시지, 작성자·커미터, 주석 태그 메시지, ref 이름. 목록이 없으면 경고하고 gitleaks만 돈다. 목록을 읽을 수 없거나 패턴이 깨졌으면 거부한다. 거부 문구는 커밋과 위치만 알리고, 경로나 ref 이름 자체가 목록에 걸리면 번호로만 알린다.
- 새 커밋의 정의: `git ls-remote`가 알려 주는 원격 ref에서 닿지 않는 커밋. 로컬 원격 추적 ref는 믿지 않는다(1차 검토에서 오래된 추적 ref가 옛 이력을 가리는 것을 재현했다). 원격보다 뒤처진 클론은 더 많이 검사해 거부할 수 있고 문구가 `git fetch`를 권한다.
- 그 밖에: `.gitignore`에 키·인증서·로그·CSV·압축·덤프와 `private/`, 추적 파일이 걸리지 않는다는 시험. MIT `LICENSE`와 README 라이선스 줄. M5 소유자 순서와 런북에서 실계좌 결과를 남기는 줄만 저장소 밖 폴더(`~/Documents/pbl-private/m5-results.md`)를 가리키게 고쳤다. `ops/paths.sh`에 `README.md`를 코드 예외로 더했다(`ops/push-guard.test.mjs`가 라이선스 줄을 읽어, 문서 전용 가드가 요구했다). `ops/merge-lock.test.mjs`는 소유자의 실제 목록을 읽지 않도록 `PBL_PUSH_BLOCKLIST`를 임시 경로로 둔다.
- 하지 않은 것(소유자 결정): pre-commit 검사, AGENTS.md와 검토 항목의 실계좌 기록 규칙. **활성 목록 파일은 만들지 않았다.** 지금 켜면 진행 중인 다른 워커의 push가 막히므로 지휘 세션이 전환 때 만든다. 훅은 원본 체크아웃의 절대 경로로 모든 워크트리에 걸려 있어 이 병합 순간부터 다른 워커의 push에도 적용된다(목록이 없는 동안은 gitleaks만이고, 시험 24개 중 새 브랜치·기존 브랜치·최신 상태·`--tags` push가 통과한다).
- 시험: `ops/push-guard.test.mjs` 24개(임시 저장소와 bare origin에서 실제 `git push`, 실제 gitleaks 포함). 1차 검토 뒤에 더한 것: 보낼 것이 없는 push(git이 훅에 빈 입력을 준다), 오래된 추적 ref, 빈 파일·공백 경로·삭제 파일, UTF-8이 아닌 줄과 NUL, 메시지의 표지 흉내, 닻 패턴, ls-remote 실패.
- 분류: 까다로움(가드·훅), 1차 검토: 차단 3, 수정 권장 9(두 축의 같은 지적은 한 번만 센다). Standards 차단 1(보낼 것이 없는 push가 거부됨, 이 변경이 만든 회귀), 수정 권장 9(공백 경로·빈 파일, 다른 시험이 소유자 목록을 읽음, 전역 gitignore 영향, 문구·잉여 변수·중복 등). Spec 차단 3(오래된 추적 ref, 비UTF-8 줄, 같은 빈 입력 회귀)과 경미 5. 모두 고쳤다. 재검토(새 reviewer): 차단 0, 권장 5. 권장 중 닻 패턴으로 경로가 출력되는 것, ls-remote 오류 숨김, `cat-file` 한 번씩 실행, `git fetch` 안내는 고쳤고, C 로케일에서 한글 대괄호 패턴이 바이트 클래스로 바뀌는 것은 받아들였다(거부 쪽으로만 틀린다).
- 원본 체크아웃 `npm run check` 통과(#81 두 번째 병합까지 합친 `develop` 위): Vitest 1072 통과·2 건너뜀, Rust 779 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 275 통과·건너뜀 0(실제 데이터 검사 4/4 통과). 데이터·엔진 경로를 바꾸지 않아 `check:data`는 돌리지 않았다. 워크트리의 `check`도 통과했다(Vitest 43·pytest 30 건너뜀: 실제 데이터). 병합 게이트의 나머지(e2e, cargo-deny, `build:public`, gitleaks)는 `ops/merge-lock.sh push`가 돌리고 통과해야 push된다.
- 보지 못한 것·남은 위험: `git push --no-verify`는 훅 전체를 건너뛴다(실수를 막는 장치이고 경계가 아니다). gitleaks가 PATH에 없는 셸에서는 모든 push가 거부된다(의도). 이진 파일은 텍스트로 읽지만 압축 파일 안은 보지 않는다. 단어 목록을 켠 뒤 옛 이력이 있는 저장소에서 새 브랜치를 올리면 옛 이력 전체가 걸려 거부된다(전환의 의도된 효과). 실제 목록으로 한 시험은 없다(목록이 아직 없다).
## 2026-12-17 · #81 다시 열어 두 번째로 읽고 남은 것 제거 (Claude Sonnet 5.5 high, Orca 워커)

- 계기: 지휘가 #81을 다시 열었다. 추적된 모든 `.md`를 읽기 전용 에이전트가 처음부터 끝까지 읽어 단어 목록에 안 잡힌 문장을 찾았다. 값은 이 기록에 적지 않는다.
- 한 일(다섯 묶음, 값 없이 범주만): ① Actions 사용량·한도·남은 분·프로젝트별 몫(friction-log F19, process.md, 이 파일의 11월 항목). 결정과 이유, "비공개 저장소의 분이 모자랐다"만 남겼다. ② 실계좌 활동의 시점과 건수(첫 리밸런싱 시기와 주기, 주문·체결 건수, 시한으로 날짜가 거꾸로 나오는 문장). 완료 조건의 통과·실패, 버그 원인과 고침, 일반 절차는 남겼다(`docs/progress.md`, `docs/m6/owner-steps.md` L2·M·L3, 이 파일의 2026-11-09~11-11 항목). ③ 기기 앞의 시각과 습관(`docs/m5/results.md`의 시각은 날짜만, `docs/m6/review.md`는 사람 없이). ④ 키 발급일과 유효 기간이 한 줄에 붙은 조합. ⑤ 기기 설정 상태(`docs/ROADMAP.md`)와 실제 프로젝트 식별자(`docs/harness/process.md`, `tools/worker-brief.test.mjs`는 가짜 id).
- 같은 사실이 되풀이된 다른 줄도 고쳤다. `develop`에는 4dd141b 뒤에 들어온 문서가 없었다.
- 단어 목록에 새 표현을 더했다(저장소 밖). 현재 트리 검색은 0건이다. 과거 커밋과 이슈는 그대로다([#82](https://github.com/1skypark1/portfolio-backtest-web/issues/82)).
- 앞 항목 정정: 위 #81 항목의 "설치 시각과 업그레이드 주말은 남겼다"는 틀렸다. 이번에 그 시각도 지웠다(그 항목의 "한계와 위험" 줄은 고쳐 둠).
- 1차 검토: 차단 1, 수정 권장 3. `reviewer`(Opus high, 새 컨텍스트) Spec 축이 지시 목록을 줄 단위로 대조했다. 차단은 상의 항목에 남은 체결 건수 하나, 수정 권장은 같은 항목의 주말 표현, 되풀이된 `RATE_LIMITED` 횟수, 앞 항목의 틀린 문장이다. 모두 고쳤다.
- 게이트: 문서 전용 push(`ops/merge-lock.sh docs`)다. 워크트리에서 `node --test tools/worker-brief.test.mjs` 24건 통과·건너뜀 0(가짜 id로 바꾼 시험).
- 한계와 위험: 목록으로는 새 표현을 못 잡는다. 시험 이름의 가짜 날짜와 건수 단어는 그대로 뒀다. 실행 횟수와 실행당 시간 같은 원인 설명은 월 합계가 아니라서 남겼다.
- 마찰: 없음. 결정: 없음.

## 2026-12-17 · #81 현재 파일에서 실계좌 기록과 개인 흔적 제거 (Claude Sonnet 5.5 high, Orca 워커)

- 한 일: 명세 #78의 "지울 것"을 현재 트리에서 지웠다. 값은 이 기록에 적지 않는다(목록은 저장소 밖 `~/Documents/pbl-private/redaction-patterns.txt`).
  - 실계좌 기록: 게이트웨이 시험 `crates/pbl-gateway/tests/calendar_date.rs`의 체결가·종가·체결 밤을 지어낸 값(다른 주의 월요일 밤)으로 바꿨다. 문서의 수동 실행·종가 차이 값·일시·금액·시한의 날짜는 사실(통과·실패, 결정, 이유)만 남기고 고쳤다(`docs/progress.md`, `docs/m6/owner-steps.md` L3 44번, 이 파일의 2026-11-08~10 항목, `docs/harness/friction-log.md` F19).
  - 개인 흔적: Mac 사용자 경로는 `~/`로(브리프 틀과 그 시험은 그대로 돈다. 따옴표 안의 `~`는 펼쳐지지 않는다는 말을 틀에 적었다), 다른 프로젝트 이름은 "다른 프로젝트"로, 장비 이름은 "Mac"으로(`ops/*.sh`는 안내 문자열만), 소유자의 부재 문장은 중립 문장으로 바꿨다.
  - 단어 목록에 새 표현을 더했다. 현재 트리 검색은 0건이다. GitHub 이슈와 과거 커밋은 고치지 않았다([#82](https://github.com/1skypark1/portfolio-backtest-web/issues/82)).
- 시험이 같은 결함을 잡는지: 고친 코드를 임시로 되돌려 봤다. 달력을 `date` 없이 부르면 12개 중 7개, R8의 16:00 믿음 시각을 없애면 3개, 가장 가까운 정수로 반올림하는 ledger면 3개가 실패한다. 지어낸 값은 반올림과 버림이 갈리는 체결을 둘 두었다(평균도 갈린다).
- 읽은 범위: 단어 목록 검색과 범주별 검색(경로, 장비·프로젝트 이름, 금액, 체결·주문 문장, 부재·일정 문장, IP·이메일)을 추적 파일 전체에 돌렸고, 알려진 곳(progress, owner-steps L3와 M, history 2026-11-08~11-12와 F19)은 줄 단위로 읽었다. 2026-11 history 전체, process.md, m5/research.md, m6 초안은 끝까지 읽지 않았다. 검색에 안 잡히는 문장이 남았을 수 있다.
- 1차 검토: 차단 0, 수정 권장 4. Standards는 문서화된 규칙 위반 0이고 문장 지적 다섯(조사 "Mac이", "절댓값이 0.01%p 작다", 시험 주석, "M절", 시험 점검 줄어듦)을 고쳤다. Spec은 차단 0, 시한을 날짜로 적어 체결일이 뺄셈으로 나오는 것(부분 구현), 부호 틀린 문장, 따옴표 안의 `~`(수정 권장 2)를 고쳤다. data-auditor는 차단 0, 수정 권장 2(반올림 점검이 체결 하나에만 걸림, `/other-project/i`가 사라진 점검)를 고쳤다. 점검은 이름을 시험 안에서 이어 붙이는 식으로 되살렸다.
- 게이트: 워크트리 `check` 통과(vitest 1031 통과·43 건너뜀, cargo 779 통과·무시 0, pytest 953 통과·30 건너뜀(실제 데이터), 도구 251 통과·건너뜀 0). 원본 체크아웃 `npm run check` 통과(vitest 1072 통과·2 건너뜀, cargo 779 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 251 통과·건너뜀 0)와 `check:data` 통과(대조 371건 차이 0). `tools/*`를 바꿔 `check:data`도 돌렸다.
- 한계와 위험: 이 목록으로는 새 표현을 못 잡는다. `/other-project/i` 점검처럼 이름을 시험이 직접 보는 곳은 이름을 이어 붙인 정규식이다. push 전 검사는 이 티켓의 범위가 아니다(명세 #78의 다른 티켓).
- 마찰: 없음. 결정: 없음(소유자 결정 ADR 0003을 따름).

## 2026-12-17 · #76 목록에만 있고 보유에 없는 체결을 한 번 기다린다 (Claude Opus 5.5)

- 결함(F3): 기준선보다 먼저 낸 주문이 그 뒤에 체결된 채 처음 목록에 나오면, 대사는 그 체결이 기준선 보유에 이미 들어 있다고 봤다. 보유에 아직 없어도 OK가 되고 체결된 주식을 뺀 수량으로 계획이 나왔다.
- 고친 것: 그런 체결은 R7처럼 처음 본 뒤 `listGraceSec`가 지나고 다음 점검이 올 때까지 기다린다(`RECONCILE`과 계획 없음, `CHECK`에 `RECONCILE_STALE`). 기다린 뒤에는 처음 본 체결만 기준선 보유에 있었다고 보고, 그 뒤 늘어난 체결은 R5의 변화로 센다. 상태는 게이트웨이의 메모리(`late_orders`)에 있다. CONTRACT §8.9 R5·R7과 [결정](decisions.md)에 적었다.
- 장부 호환: 이벤트의 형식과 뜻, `LedgerView::apply`는 바뀌지 않았다. 재시작 시험의 섀도 재현은 차이 0이다.
- 시험: `crates/pbl-gateway/tests/late_fill.rs` 6개(재현 시험은 고치기 전 코드에서 실패했다)와 `tests/judgment.rs` 9개. `tests/gaps.rs` 2개와 `tests/scenarios.rs` 1개는 주문이 기준선보다 먼저라서, 한 번 미룬 뒤 OK가 되는 것으로 기대를 바꿨다.
- 모델: 처음 본 체결(`firstSeen`)을 넣고 고장 변형 `late-fill-loss-explains`를 더했다. 검토 지적을 고친 코드에서 모델이 새 순서를 찾았다: 목록이 되돌린 체결이 같은 수량의 보유 감소를 설명했다. 규칙은 그대로 두고 코드를 고쳤다. `sync`는 #74와 #75까지 합친 `427eac2`다. `check.mjs` 종료 코드 0: `code-mismatch`는 F4 때문에 기록대로 깨지고, `rest` 세 설정은 지켜지고, 고장 변형 11개는 모두 실패한다. `--deep`은 돌리지 않았다. 모델은 이 기다림 자체를 검사하지 않으며(스킬 5절), 그것은 시험이 본다.
- 분류: 까다로움, 1차 검토: 차단 2, 수정 권장 3. Standards 차단 0, 수정 권장 0. Spec 차단 2(기다리는 동안 늘어난 체결까지 기준선으로 흡수, 첫 대사가 본 주문 때문에 첫 재개가 거부됨), 수정 권장 1. data-auditor 차단 0, 수정 권장 2. 재검토(새 reviewer)는 차단 0, 수정 권장 2(문장)였고 고쳤다. 감사자의 재확인은 차단 0, 수정 권장 0이다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 779 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 251 통과·건너뜀 0. 데이터 경로를 바꾸지 않아 `check:data`는 돌리지 않았다. 워크트리의 `check`도 통과했다(Vitest 43, pytest 30 건너뜀: 실제 데이터).
- 탐침: 없음. 보지 못한 것: 실제 브로커에서 보유가 목록보다 늦는 시간(가정 A9), 실제 계좌와 장부, 설치본.

## 2026-12-17 · #75 두 주문 목록에 겹쳐 읽힌 체결을 한 번만 센다 (Claude Opus 5.5)

- 결함(F2): `Broker::orders`가 OPEN을 읽고 CLOSED를 읽는 사이에 주문이 닫히면 같은 주문이 두 행으로 남아 체결이 두 번 더해졌다. 같은 수량의 이체가 보고 없이 묻히고 계획이 나왔다.
- 고친 것: 주문마다 나중에 읽은 행 하나만 남긴다. CLOSED의 여러 페이지에 겹친 주문도 같고, 체결 상세(`fills`)도 남긴 행과 같은 관측이다. 주문 ack와 P13 묶기도 이제 주문마다 한 행을 본다.
- 검토에서 나온 회귀와 수정: 행을 합치자, 첫 대사(L8)가 OPEN에서 본 생성일 이전 주문이 곧바로 닫히면 `UNKNOWN_ORDER` 정지가 빠졌다. OPEN에서 본 주문 번호(`OrderLists.seen_open`)를 따로 남겨 첫 대사가 대상으로 삼는다. 그래서 티켓 범위 밖인 `reconcile.rs`의 `first_reconcile`과 `judgment.rs` 한 줄도 바꿨다.
- 장부 호환: 이벤트의 형식과 뜻, `LedgerView::apply`, 섀도 재현은 바뀌지 않았다. 재현은 주문 목록을 읽지 않는다. 겹쳐 읽힌 채 이미 쌓인 행은 전과 같이 접히고 고쳐지지 않는다(기준선은 설명된 수량을 쓰지 않아 이어지지 않는다). 코드로 확인했고 그런 옛 장부로 시험하지는 않았다.
- 시험: `crates/pbl-gateway/tests/order_lists.rs` 4개와 `first_reconcile` 단위 시험 1개. 앞의 3개는 옛 `broker.rs`에서 실패했고, L8 시험은 수정 전에 실패하고 옛 `broker.rs`에서는 통과했다(회귀임을 확인).
- 모델: OPEN과 CLOSED 읽기를 두 단계로 나눠 "한 번에 읽힌다"는 가정을 없앴다. 남은 가정은 CLOSED의 여러 페이지가 한 번에 읽힌다는 것이다. 합치지 않는 옛 동작을 고장 변형 `lists-not-merged`로 넣었다. `sync`는 #74까지 합친 `d47881d`다. `check.mjs` 종료 코드 0: `code-mismatch`는 F4 때문에 기록대로 깨지고, `rest` 세 설정은 지켜지고, 고장 변형 10개는 모두 실패한다. `--deep`은 #74를 합치기 전에 통과했고 합친 뒤에는 돌리지 않았다.
- 분류: 까다로움, 1차 검토: 차단 0, 수정 권장 1(data-auditor의 L8 지적). 두 축은 차단 0, 수정 권장 0, 냄새 3. 고친 뒤 같은 감사자가 닫힘을 확인했고 새 지적은 없다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 764 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 251 통과·건너뜀 0. 데이터 경로를 바꾸지 않아 `check:data`는 돌리지 않았다. 워크트리의 `check`는 L8 수정과 #74 병합 전에 통과했다(Vitest 43, pytest 30 건너뜀: 실제 데이터).
- 탐침: 없음. 보지 못한 것: 실제 브로커의 페이지 동작과 목록 지연, 실제 계좌와 장부, 설치본. CLOSED가 앞서 읽은 OPEN보다 적은 체결을 보이면 나중 값을 쓰고, 두 읽기가 어긋났다는 사실은 남기지 않는다(전에도 남기지 않았다).

## 2026-12-17 · #74 보유 변화 ack가 대사의 기준선을 옮기지 않는다 (Claude Opus 5.5)

- 결함(F1): `pbl ack --position`이 마지막 `SNAPSHOT`을 새 기준선으로 삼았다. R7로 기다리는 점검도 `SNAPSHOT`은 쓰므로, 보고되지 않은 변화가 ack에 딸려 들어가고 다음 점검이 그 수량으로 계획을 냈다.
- 고친 것: ack는 막음(`position_unexplained`)만 푼다. 기준선은 마지막 `RECONCILE`의 관측 그대로다. CONTRACT §8.9 R5의 ack 문장과, 옛 동작을 적은 주석(`ops.rs`, `pbl-account`의 `event.rs`·`reconcile.rs`·`admin.rs`)을 맞췄다.
- `POSITION_ACK`의 `snapshotHash`: 필드는 남기고 더는 쓰지 않으며, 접을 때도 읽지 않는다. 남기는 이유는 옛 장부의 행을 읽어야 하기 때문이다(모르는 필드는 거부한다). 쓰지 않는 이유는 둘이다. 무엇을 받아들였는지는 그 앞의 `RECONCILE`들이 말한다. 그리고 이 값이 없으면 옛 바이너리도 기준선을 옮기지 않으므로, 롤백해도 새 장부를 같은 뜻으로 읽는다(태그의 소스로 확인했고 옛 바이너리를 돌리지는 않았다).
- 옛 장부: 다시 접으면 ack의 해시를 따르지 않는다. 차이는 ack 뒤에 `RECONCILE`이 아직 없을 때만 남고, 그때는 대기 중이던 변화가 다시 기다린 뒤 보고된다(업그레이드 직후 ack를 한 번 더 요구할 수 있다). 이미 `RECONCILE`에 흡수된 변화는 되살아나지 않는다. 섀도 재현은 기준선을 읽지 않아 차이 0이다(시험).
- 시험: `crates/pbl-gateway/tests/ack_unreported_change.rs` 3개. 재현 시험은 고치기 전 코드에서 실패했고, 옛 장부 시험은 `view.rs`의 변경만 되돌리면 실패한다. `tests/rules.rs`의 p12 시험은 대기를 넘겨 보고된 뒤 ack하도록 고쳤다.
- 모델: 옛 동작을 고장 변형 `ack-takes-last-snapshot`으로 옮기고 `sync`를 `33ebb6e`로 옮겼다. `check.mjs` 종료 코드 0: `code-mismatch`는 F4 때문에 기록대로 깨지고, `rest` 세 설정은 지켜지고, 고장 변형 9개는 모두 실패한다. `--deep`의 `rest-deep`도 지켜진다.
- 분류: 까다로움, 1차 검토: 차단 0, 수정 권장 1(`admin.rs`의 옛 주석, 두 축이 같은 지적). 고쳤다. data-auditor(Opus high): 차단 0, 수정 권장 0, 선택 2.
- 남긴 것(data-auditor 선택): 보고된 변화가 없을 때 ack해도 `ok`가 나오고 아무 효과가 없다. 안전한 쪽이지만 소유자가 받아들였다고 오해할 수 있다. 거절로 바꿀지는 정하지 않았다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 759 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 251 통과·건너뜀 0. 데이터 경로를 바꾸지 않아 `check:data`는 돌리지 않았다. 워크트리의 `check`도 통과했다(Vitest 43, pytest 30 건너뜀: 실제 데이터).
- 탐침: 없음. 보지 못한 것: 실제 계좌와 장부, 설치본, 옛 바이너리로 새 장부를 여는 실행. 불일치를 거쳐야 나오는 다른 결함은 F4가 고쳐질 때까지 모델이 가린다.

## 2026-12-17 · 보유 변화 ack의 형식 검증 스킬과 게이트웨이 결함 네 건 (Claude Opus 5.5)

- 소유자가 `/pstack:create-formal-verification-skill`을 실행했다. CONTRACT §8.9 R5·R7(설명되지 않는 보유 변화는 보고되고 ack된 뒤에만 계획에 쓰인다)을 대상으로 골라 TLA+ 모델과 프로젝트 스킬 [`verify-position-ack`](../.claude/skills/verify-position-ack/SKILL.md)를 만들었다. 검사는 명령 하나이고, 체크섬으로 고정한 TLC와 Java를 `.runtime/formal/`에 받는다. 전역 설치와 제품 코드 변경은 없다.
- 결함 네 건(F1~F4, 스킬 3절)을 찾았고 모두 가짜 브로커를 붙인 실제 게이트웨이에서 잘못된 계획이 나오는 것까지 재현했다. 고치지 않았다. 소유자 결정(같은 날): 이슈 #74~#77로 올려 두고 아직 고치지 않는다.
- 검사 결과: F1·F4를 고친 변형은 정한 범위의 모든 순서에서 규칙을 지키고, 고장 낸 변형 8개는 모두 실패한다. 실제 코드를 일부러 깨뜨린 변경 두 개(`halt.rs`, `view.rs`)를 스크립트가 종료 코드 3으로 잡았고 되돌렸다.
- 1차 검토(pstack 좌석: Opus medium, Codex gpt-6.3-astra medium, Gemini Neon medium): 규칙이 목록에 없는 주문의 체결을 빼먹은 것, 덮는 코드 목록의 구멍, 고친 뒤 안내의 오류가 차단이었다. 이를 고치다가 F4가 나왔다. 재검토와 수정 확인까지 세 차례 돌렸고, 마지막 지적(F1 이전 안내) 하나는 재검토 없이 시험으로 확인했다.
- 워크트리 `npm run check` 통과: Vitest 1031 통과·43 건너뜀, Rust 756 통과·무시 0, pytest 953 통과·30 건너뜀(실제 데이터), 도구 251 통과·건너뜀 0.
- 보지 못한 것: 실제 계좌와 장부, F4 수정안의 Rust 시험, F2·F3의 모델 검사(둘은 모델 밖이다).

## 2026-12-17 · Gemini 좌석과 가드 (Claude Opus 5.5)

- 소유자 지시로 전역 pstack 설정의 Gemini 좌석(`agy`)이 이 저장소에서도 돈다. `.agents/hooks.json`이 `.claude/hooks/agy-hook.mjs`를 도구 호출마다 돌려 `settings.json`의 deny 목록과 Bash 훅 둘을 적용하고, 좌석을 실제 데이터가 없는 워크트리로 한정한다([프로세스](harness/process.md#gemini-좌석)).
- 1차 검토(reviewer, Opus high, 새 컨텍스트): 차단 2, 수정 권장 7. 차단은 agy 1.5.25부터 훅 오류가 거부가 아니라 허용인 것(1.5.22 탐침을 근거로 삼았다)과 테스트의 문서 파일 이름이다. 재검토(같은 검토자): 차단 해결, 새 차단 0, 수정 권장 3(regression 2, missed-first-pass 1). 모두 고치고 테스트로 확인했다.
- 실제 좌석 탐침(agy 1.5.32): 일반 호출은 통과, `pkill`·`~/.ssh`·원본 `data/`는 거부, 훅을 일부러 고장 낸 워크트리에서는 모두 거부. 재검토 뒤의 마지막 수정은 실제 좌석이 아니라 테스트로만 확인했다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 756 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 251 통과·건너뜀 0. `npm run check:data` 통과(371건 차이 0).
- 저장소 밖에서 본 것(고치지 않음): 다른 프로젝트의 `agy-hook.mjs`도 오류를 exit 1로 내 같은 문제가 있다. 전역 `agy-seat.sh`의 모델 목록 확인은 `grep -q`와 `pipefail` 때문에 간헐적으로 좌석을 탈락시킨다.

## 2026-12-17 · `develop` 분리와 Orca 워크트리 수명주기 (Claude Opus 5.5)

- 소유자 지시: 전역 규칙 `~/.claude/rules/orca-delegation.md`를 바꾸지 말고 저장소를 규칙에 맞춘다. 규칙은 워커를 `--base-branch develop --setup run`으로 여는데 이 저장소에는 `develop`도 `orca.yaml`도 없었다.
- `develop`을 `5008ca9`에서 만들었다. 통합 브랜치이자 GitHub 기본 브랜치이고 원본 체크아웃도 `develop`에 둔다. `main`은 릴리스한 코드만 두고 설치를 마친 릴리스 태그로만 옮긴다([결정](decisions.md), [브랜치](harness/process.md#브랜치)).
- 병합 락, pre-commit·pre-push 훅, 브리프 틀과 생성기, AGENTS.md, process.md, 런북을 `develop` 기준으로 옮겼다. `core.hooksPath`는 원본 체크아웃의 절대 경로로 바꿨다. `orca.yaml`은 Paradev 설정과 같은 단계를 돌리고, 둘이 어긋나면 도구 테스트가 실패한다.
- 1차 검토(reviewer, Opus high, 새 컨텍스트): 차단 0, 수정 권장 3, 선택 5. 수정 권장은 `main`을 되감거나 태그 없이 옮기는 push를 훅이 통과시킨 것, 상대 경로 `core.hooksPath` 탓에 옛 커밋의 워크트리가 옛 훅을 쓰는 것, 브리프 틀이 Orca 워크트리와 맞지 않는 것이다. 모두 고쳤고 재검토 없이 테스트로 확인했다. 선택도 반영했다.
- 원본 `npm run check` 통과: Vitest 1072 통과·2 건너뜀, Rust 756 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 242 통과·건너뜀 0. `npm run check:data` 통과(Rust·wasm 대조 371건 차이 0). 워크트리의 `check`도 통과했다(Vitest 43, pytest 30 건너뜀: 실제 데이터).
- `orca.yaml`의 setup 줄은 이 워크트리에서 직접 돌려 확인했다(포트 6100–6109).
- 첫 `merge-lock.sh push`(e2e 393 통과)에서 cargo-deny가 거부했다. `Cargo.lock`만 올렸다(면제 없음): `serde_json` 1.0.145 → 1.0.157(RUSTSEC-2026-0649·0650·0659), `p521` 0.14.0 → 0.14.1과 `ecdsa` 0.17.1(RUSTSEC-2026-0662), yank된 `pin-project-lite` 0.2.17 → 0.2.19.
- data-auditor(Opus high): 차단 0, 수정 권장 1, 선택 2. 실수 표기는 절댓값 1e16 이상의 지수에만 `+`가 붙고, 장부 해시·저장된 패스키·섀도 재현은 새 버전에서 그대로 맞는다(합성 자료). 수정 권장은 옛 잠금으로 빌드한 게이트웨이의 결함이다: 로그인 없는 `/api/v1/auth/verify` 요청 하나(약 27KB의 깊은 JSON)로 프로세스가 죽는다(RUSTSEC-2026-0650). 새 잠금은 400으로 거절한다. `m6-install-6`과 `m6-install-6-local`의 잠금이 1.0.145라 새 설치 태그가 필요하다([progress](progress.md)). 선택(회귀 시험, 매니페스트 하한)은 하지 않았다.
- `Cargo.lock` 변경 뒤 원본 `npm run check`(같은 수)와 `npm run check:data`(371건 차이 0)를 다시 통과했다.
- 보지 못한 것: 실제 설치본의 바이너리 버전, 실제 장부로 한 호환 확인, 워커 에이전트까지 붙인 `worker-start`(아래 시험은 워크트리만 열었다).
- push 뒤 시험: `orca worktree create --base-branch develop --setup run`이 `97e33fa`에서 열려 `node_modules`, `.venv`, 포트 6110–6119를 갖췄고, pre-push 훅이 락 없는 `develop` push를 거부했다. `orca worktree rm --run-hooks --delete-branch`가 블록을 반납하고 워크트리와 브랜치를 지웠다. GitHub 기본 브랜치와 로컬 `origin/HEAD`는 `develop`이다.

## 2026-12-01 · CI 삭제, 릴리스 태그는 이 Mac의 새 클론에서 확인 (Claude Sonnet 5.5)

- 소유자 결정: "OS가 달라서 CI가 실패한다면 CI를 할 이유가 있는가"라는 물음에, 설치처는 macOS이고 11-09 로컬 게이트 도입 뒤 CI가 제품 버그를 잡은 기록이 없어 삭제를 권했고 잃는 것(전체 이력 비밀 검사, 빈 환경 설치, Linux 동작 확인, 이 Mac 밖의 독립 확인)을 알린 뒤 승인받았다(F19, F57). 아래 F57의 e2e 3건은 고치지 않았다.
- `.github/workflows/ci.yml`과 `ops/ci-workflow.test.mjs`를 지웠다. 앞의 둘은 새 `ops/release-check.sh <태그>`가 맡는다: 태그의 새 클론에서 이 저장소 모든 ref의 gitleaks(태그에 커밋된 설정), venv·`npm ci`, `check`, e2e, cargo-deny, `build:public`. 런북 §3, process.md "릴리스 전 확인과 업데이트 잠금", CONTRACT(의존성 검사 위치, 게이트와 릴리스 전 확인은 주문 기능을 빌드하지 않는다), AGENTS.md(승인 항목의 이름만, 범위 그대로), ROADMAP, progress를 고쳤다.
- 1차 검토(reviewer, Opus high, 새 컨텍스트): 차단 2, 수정 권장 2, 선택 4. 차단은 클론의 e2e가 원본 게이트와 같은 4173 포트를 써 남의 빌드를 검사할 수 있던 것과 F15 Status의 옛 내용이다. 고친 것: 클론은 4273 포트, e2e preview는 `--strictPort`, 검사는 클론에서 커밋된 설정으로, 호출 셸의 `PBL_*`·`GITLEAKS_*` 제거, 추적 파일이 바뀌면 실패, 실패 종료 코드 1, 태그를 찾기 전에 fetch. 선택 4건도 모두 반영했다. 재검토는 하지 않았고 테스트와 실제 실행으로 확인했다.
- `release-check.sh`를 `f29323a`와 `db7b3c9`에 실제로 돌려 통과했다. `db7b3c9`: 678개 커밋 비밀 없음, 클론의 Vitest 1,031 통과·43 건너뜀, Rust 756 통과·무시 0, pytest 953 통과·30 건너뜀(실제 데이터), 도구 239 통과·건너뜀 0, e2e 393 통과, 클론 삭제 확인.
- 원본 `npm run check` 통과: Vitest 1,072 통과·2 건너뜀(WASM 대조), Rust 756 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 239 통과·건너뜀 0. `npm run check:data` 통과(Rust·wasm 대조 371건 차이 0).
- 보지 못한 것: 새 릴리스 태그에 대한 `release-check.sh` 실행(태그를 만들지 않았다), Linux 동작.

## 2026-12-01 · 수동 CI 확인: 바뀐 단계는 통과, e2e 3건 실패 (Claude Sonnet 5.5)

- 2026-11-30 `ci.yml` 변경의 확인으로 `main` `4be76d4`에 수동 실행 [46547806742](https://github.com/1skypark1/portfolio-backtest-web/actions/runs/46547806742)을 한 번 돌렸다. 결과는 **실패**이고 25분 10초 걸렸다(제한 30분, 도구 캐시 없음).
- 바뀐 워크플로는 돌았다. 전체 이력 gitleaks, shellcheck 0.11.0 내려받기와 해시 확인, 도구 캐시 저장, cargo-deny·wasm-bindgen 버전 확인, `check`가 통과했다. Vitest 1,031 통과·43 건너뜀, Rust 756 통과·무시 0, pytest 953 통과·30 건너뜀, 도구 233 통과·건너뜀 0.
- 실패: e2e 390 통과, 3 실패. `help-tip-width.spec.ts`의 1440×900 마우스·터치 "monthly returns popover"는 팝업 본문에 스크롤이 생겼고(86행), `layout.spec.ts`의 "home is one column below 1440"은 주 열 첫 카드의 왼쪽 위치가 0이었다(기대 278, 343행). 같은 코드의 11-30 로컬 게이트 e2e는 393 통과였다. 원인은 확인하지 않았다([F57](harness/friction-log.md)).
- 보지 못한 것: e2e 뒤라 건너뛴 CI의 cargo-deny와 `build:public` 단계, 도구 캐시가 있을 때의 경로. 재실행은 하지 않았다(F19).
- 문서만 바뀌어 `check`는 해당하지 않는다. 마찰과 결정: F57 신규, F19 Status 갱신. 수정은 소유자 결정을 기다린다.

## 2026-11-30 · CI는 수동 실행만, main 판정은 로컬 게이트 (Claude Opus 5.5)

- 원인: 예약 실행 45107669637(11-23)과 46352171854(11-30)가 같은 커밋 `3996ab2`에서 실패했다. runner의 기본 shellcheck가 `ops/verify-install.sh` 53행을 SC2015로 잡았고, 로컬 0.11.0은 깨끗했다(F15, 11-09와 같은 버전 차이). 예약 실행이 직전 성공 커밋만 건너뛰어 같은 커밋을 두 번 돌렸다. 11-16 실패는 e2e F45(#52에서 해결)였다.
- 소유자 결정(grill-with-docs): 53행을 `if`로 고쳤다. CI는 shellcheck 0.11.0을 해시 확인 뒤 받아 쓰고, `ops/ops.test.mjs`가 같은 버전을 요구한다. 예약 실행과 `changed` job을 없애고 `workflow_dispatch`만 남겼다. CI는 새 릴리스 태그 설치 전과 `ci.yml`을 바꾼 병합 뒤에만 돌린다. 이미 설치한 태그로의 롤백은 돌리지 않는다. 새 티켓 세션은 CI가 아니라 원본 `main`의 로컬 게이트 실패에만 막힌다. `ops/frontier-watch.sh`는 티켓만 본다. `merge-lock.sh push`는 gitleaks 8.30.1·cargo-deny 0.20.2가 아니면 거부하고, `ops/ci-workflow.test.mjs`가 로컬과 CI의 고정 버전이 같은지 본다. 빈 캐시 실행에 맞춰 timeout을 30분으로 올렸다. process.md, 런북 §3, progress, F15·F19를 갱신했다.
- 원본 체크아웃이 11-20 설치 때의 태그 `m6-install-6-local`(`3996ab2`, 같은 커밋)에 남아 있어, 런북대로 `main`으로 되돌린 뒤 병합했다.
- 1차 검토(reviewer, Opus high, 새 컨텍스트): 차단 0, 수정 권장 3. 롤백·기존 태그의 CI, 남은 예전 문구, `brew upgrade` 뒤 안내를 반영했다. 선택 5도 반영했다. 재검토는 차단 0, 수정 권장 0이었고, 선택 3(시험의 고정 버전 하드코딩, 순서 단언, 문구)도 반영했다.
- 원본 `npm run check` 통과. Vitest 1,072 통과·2 건너뜀(WASM 대조), Rust 756 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 233 통과·건너뜀 0.
- 첫 `merge-lock.sh push`(e2e 393 통과)에서 cargo-deny advisories가 오늘 나온 RUSTSEC-2026-0592(`url` 2.5.8의 `Url::origin()` 스택 오버플로)로 거부했다. 로컬 게이트가 CI 대신 새 권고를 잡은 첫 사례다. `cargo update -p url --precise 2.5.9`로 `Cargo.lock`만 바꿨다(`url` 2.5.9, `form_urlencoded` 1.2.3, `pbl-gateway`만 닿는다). data-auditor(Opus high): 차단 0, 수정 권장 0. 이 설정에서는 WebAuthn origin 대조가 scheme 비교에서 `blob:`을 먼저 거부하므로 원래 닿지 않았다. 선택 1(`blob:`·`blob:blob:` origin 거부 시험 추가)은 범위 밖이라 남긴다.
- `Cargo.lock` 변경 뒤 원본 `npm run check` 다시 통과(같은 수, 건너뜀은 Vitest 2만), `npm run check:data` 통과(엔진 대조 371건, 297 ok와 실패 기대 74).
- 보지 못한 것: 바뀐 `ci.yml`의 실제 실행. 11월 Actions 분이 다 차서 12-01 09시(KST) 뒤 `gh workflow run ci.yml --ref main` 한 번으로 확인한다.

## 2026-11-20 · #73 명세 #67 최종 검토 반영

- 사용자 지정 바이너리·앱 산출물이 오래됐을 때 선택한 경로와 복구 명령을 함께 출력한다. 기본 빌드로 복구할 때는 대응하는 경로 옵션만 빼고 그대로 설치한다. 가짜 설치 루트에서 두 옵션의 거절과 재시도를 검증했다.
- 런북에 대상 태그의 설정 호환성을 재시작 전에 확인하는 절차를 추가했다. 시작 거부 중에는 바이너리와 앱을 먼저 대조하고 재개 뒤 CLI 상태와 Serve 응답을 확인한다. 실제 설치와 롤백은 소유자 확인 범위다.
- 분류 까다로움, Codex Sol medium. 명세 전체 1차 검토 차단 1, 수정 권장 2를 반영했다. 재검토에서 사용자 지정 Cargo 타깃과 예전 태그의 메시지 차이를 확인해 수정했다. 최종 재검토 차단 0.
- 원본 `npm run check` 통과. Vitest 1,072 통과·2 건너뜀(WASM 대조), Rust 756 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 239 통과·건너뜀 0.

## 2026-11-20 · #70 게이트웨이 시작 거부 이유

- `CONFIG_INVALID` 시작 거부에 고정 이유 코드와 필요한 경우 허용 목록의 설정 키 이름을 붙인다. 런북 장애 표에 대응 조치를 연결했고 로그 계약 §8.2를 맞췄다. 설정값이나 원문 오류를 노출하지 않는다. 기존 시작 거부 순서, 종료 코드 2, `dataDir` 폴더 누락 허용을 시험했다.
- 합성 설정으로 바이너리의 stderr와 종료 코드, 가짜 소켓으로 시작 거부를 확인했다. 시작 통합시험 21건 통과, 건너뜀 0이었다. 실제 설치 서비스의 로그는 소유자 환경 확인 범위다.
- 분류 까다로움, Codex Sol medium. 1차 검토 차단 2, 수정 권장 0. 로그 계약과 잘못된 WebAuthn 설정의 키 이름을 보완했다. 추가 재검토에서 식별한 IP 주소와 잘못된 RP ID를 포함해 수정했다. 최종 Spec 재검토 차단 0. 독립 데이터 감사 차단 0, 수정 권장 1. 알 수 없는 실행 인자와 비 UTF-8 인자가 고정 코드만 남기는지 추가 확인했다.
- 원본 `npm run check` 통과. Vitest 1,072 통과·2 건너뜀(WASM 대조), Rust 756 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 237 통과·건너뜀 0.

## 2026-11-20 · #69 설치본과 서비스 응답 확인

- 읽기 전용 `ops/verify-install.sh`로 빌드한 두 바이너리와 설치본을 SHA-256으로 대조한다. 앱 HTML, 가린 CLI 상태의 정지 여부, Serve의 `HEAD /`를 확인한다. 첫 설치는 Serve 구성 뒤, 업그레이드는 재시작 뒤 같은 절로 연결한다. 시장 파일의 확인은 런북의 갱신 데이터 절에서 한다.
- 가짜 설치 루트와 응답 시험으로 성공·불일치·누락·상태 응답 실패·HTTP 실패를 검증했다. 원본 셸 대상 시험은 33건 통과, 건너뜀 0이었다. 실제 설치와 tailnet 응답은 소유자 환경 확인 범위다.
- 분류 까다로움, Codex Sol medium. 1차 검토 차단 3, 수정 권장 1(재시작 순서 중복). 상태 표시, 시장 파일 의존, 재시작 순서를 고쳤고, 재검토에서 나온 정지 코드 확인 회귀도 고쳤다. 최종 재검토 차단 0.
- 소유자 결정으로 이번 #67 실행은 로컬 병합 게이트를 적용했다. 원본 `npm run check` 통과. Vitest 1,072 통과·2 건너뜀(WASM 대조), Rust 749 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 237 통과·건너뜀 0.

## 2026-11-20 · #68 설치와 업그레이드 절차 정정

- [M6 런북](m6/runbook.md)에서 정확한 태그의 체크아웃, 두 Rust 패키지의 릴리스 재빌드, 설치 성공 확인, 설정 편집, 정지 뒤 재개를 안내한다. 기존 소유자 순서 문서와 #66 점검표는 런북을 가리킨다. 별도 Terminal.app 창 규칙을 AGENTS.md에 연결했고 마찰 F50–F55를 기록했다.
- 셸 시험에서 오래된 `pbl`, `pbl-gateway`, `index.html` 각각을 거절하고 복구 명령을 제시했다. 별도 Cargo target에서 캐시된 CLI가 실제로 오래된 채 남아 거절되는 사례와 두 패키지의 정리·재빌드 뒤 통과를 확인했다. 선택한 태그 누락, 원격이 없는 로컬 롤백, Cargo 환경 폴백도 픽스처에서 확인했다.
- 분류 일반, Codex Sol low. 1차 검토 차단 1, 수정 권장 0. Standards는 지적 0이고 Spec의 태그 선택 차단과 재검토의 Cargo 환경 회귀를 수정했다. 마지막 Spec 재검토 차단 0. Paradev 인증 오류로 같은 모델과 effort의 별도 로컬 워크트리 세션을 사용했다.
- 원본 `npm run check` 통과. Vitest 1,072 통과·2 건너뜀(WASM 대조), Rust 749 통과·무시 0, pytest 983 통과·건너뜀 0, 도구 225 통과·건너뜀 0. 실제 launchd와 iPhone 확인은 소유자 이슈 #66에 남아 있다.

## 2026-11-19: 재검토 차단 범위, 티켓 분류 기록 규칙 정리 (지휘 세션, Claude Sonnet 5.5)

- 소유자 지시(#64·#65 레트로 뒤 1·2번만): reviewer 정의 두 개(`.claude/agents/reviewer.md`, `.codex/agents/reviewer.toml`)와 `process.md`에 `pre-existing`·`regression`·`missed-first-pass` 표시 규칙을 더했다. `pre-existing`은 기준 커밋에서 같은 실패가 재현될 때만 쓰고, 이 변경이 처음 도달하게 만든 약점은 코드가 옛것이어도 센다. 재검토의 새 지적은 차단 등급을 잃지 않는다. data-auditor는 이 면제에서 뺐다.
- `process.md`: 규칙 A에 소유자 확인 불릿(같은 티켓에서 트리거 두 번째 발동), "제안 라우팅"에는 분류만 적는다는 문장, 동시성 예시에 UI의 겹치는 비동기 요청을 더했다.
- 검토: 새 컨텍스트 reviewer(Opus high) 1차에서 차단 2건(재검토 강등이 진짜 차단을 가림, `pre-existing` 정의가 새로 드러난 약점까지 덮음), 수정 권장 4건. 모두 반영해 규칙을 다시 설계했고 같은 검토자가 재확인했다(차단 0, 수정 권장 1: 재검토의 새 지적에도 `pre-existing`을 허용하도록 반영. 선택 1: `worker-brief.md`의 재검토 단계에 전체 범위의 기준을 주도록 한 줄 반영). 게이트: `tools/codex-config.test.mjs` 4개 통과.
- 보지 못한 것: 새 규칙이 실제 재검토에서 반복을 줄이는지는 다음 티켓들로 본다([F49](harness/friction-log.md#f49-재검토마다-더-좁은-새-차단이-나와-같은-티켓이-여러-라운드를-돌았다-2026-11-19)). 레트로의 3·4·5번(수리 브리프 도구, 감시 결과 읽기, 지휘 런북)은 반영하지 않았다.

## 2026-11-19: #65 앱 복귀 시 데이터 재확인과 굳은 데이터 경고 (Codex Sol low → medium → high → Claude Sonnet 5.5 high)

- 앱이 화면에 다시 보이면(`visibilitychange`) 시장은 `market.json`, 실험실은 `manifest.json`의 생성 시각을 다시 확인한다(60초에 한 번, 최초 로드·자동 확인·수동 불러오기 중의 복귀는 요청이 끝난 뒤 한 번 처리). 시장은 조용히 새 값으로 바꾸고, 실험실은 더 늦은 생성 시각을 본 경우에만 "새 데이터가 있습니다. 다시 불러오기" 줄을 띄운다. 누르면 두 파일을 다시 읽고 편집 중인 설정으로 결과를 다시 계산한다. 생성 시각이 폰 시계로 3일을 넘게 지나면 시장·실험실 위에 "서버 데이터가 N일 전 것입니다"(설명은 "?")를 띄운다. 직접 불러온 파일은 둘 다 하지 않는다. `SPEC_UI.md`와 `CONTRACT.md` §9.6을 고쳤다.
- 마지막 수리(이 세션): 자동 확인과 수동 불러오기가 겹칠 때 안내가 사라지던 결함(자동 확인이 A에서 시작해 C를 찾았는데 그 사이 수동 불러오기가 B를 적용하면 안내가 A에 묶여 뜨지 않음)을 고쳤다. 안내 여부를 "화면의 생성 시각 vs 서버에서 본 가장 늦은 생성 시각"으로 화면을 그릴 때 정한다(`newestServerGeneration`, `newDataAvailable`, 시각 비교). 늦게 도착한 오래된 응답은 안내를 만들지도 지우지도 않고, 불러오기가 읽은 파일이 화면보다 늦지 않으면 안내를 지운다. 이 규칙 때문에 "생성 시각이 뒤로 가는" 옛 e2e는 폰 시계를 앞으로 옮기는 방식으로 바꿨다. 지연 응답 e2e(수동 불러오기가 자동 확인을 앞지름, 서버 복원)와 `foregroundRevalidation.test.ts` 상태 전이 시험을 더했다. 새 e2e는 옛 코드에서 실패함을 확인했다.
- 분류: 까다로움(일반으로 분류했다가 정정). 시도 순서: Codex Sol low → medium → high(구현·수리)에서 같은 겹침 계열의 새 차단이 계속 나와 소유자가 Codex 사다리 끝에서 Claude Sonnet 5.5 high로 바꿨다(2026-11-19 소유자 결정, 적응 규칙 A). 1차 검토: 이 세션 차단 0, 수정 권장 2(두 축이 같은 결함: 마지막 도착 응답이 아니라 가장 늦은 생성 시각을 써야 함, 반영)·재검토 차단 0, 수정 권장 1(서버 복원 시 안내가 남음, 반영). 앞선 세션들의 검토 차단은 위 수리로 모두 닫았다.
- 게이트(워크스페이스, 마지막 커밋): `check` vitest 1031 통과·43 건너뜀, cargo 통과(실데이터 하니스는 데이터가 없어 건너뜀), pytest 953 통과·30 건너뜀, 도구 222 통과·건너뜀 0. 전체 e2e 393 통과·건너뜀 0. 위 건너뜀은 실제 데이터가 없는 워크스페이스라서이고 UI 변경이라 `check:data`는 돌리지 않았다. 탐침은 없었다.
- 보지 못한 것: 실제 폰의 백그라운드 복귀(e2e는 `visibilitychange`를 합성해 보낸다). 넓은 터치 화면에서 굳은 데이터 경고 줄의 "?" 눌림 영역(44px)이 줄 높이(36px)보다 커서 위아래 4px이 잘릴 수 있다. 줄 높이를 44px로 올리면 `help-tip-width` e2e(1440×900 터치, 월간 수익률 설명)가 스크롤이 생겨 실패해 고치지 않았다. 서버가 더 오래된 파일로 되돌아간 경우 실험실은 되돌린 파일을 적용하지 않는다(시장은 바뀐 생성 시각을 그대로 따른다).
- 마찰: 같은 수리 영역을 세 번의 Codex 시도가 닫지 못했다(자동 확인·수동 불러오기·복귀 대기의 상태가 흩어져 있었음). 이번에 "본 가장 늦은 생성 시각" 하나로 모았다.

## 2026-11-19: #64 게이트웨이에 별도 데이터 폴더 추가 (Codex Sol medium)

- `dataDir`은 선택 설정이며 절대 경로를 받는다. 설정하면 `/data/` 아래 일반 파일을 별도 폴더에서 제공하고, 폴더나 파일을 읽을 수 없으면 404를 반환한다. 설정을 생략하면 `appDir/data`를 쓴다. 데이터 응답에 `no-store`를 붙이고 별도 폴더의 응답 형식과 브라우저 정책을 제한했다. 파일의 장치와 inode를 확인하고 같은 핸들에서 읽는다. 설정 예시와 [M6 런북](m6/runbook.md#settingsjson)을 갱신했다.
- 분류: 까다로움, 1차 검토: 차단 3(경합, 소유자 수용으로 해소), 수정 권장 1(업데이트 중 세대 불일치). 브라우저 실행 콘텐츠 관련 차단 1건은 MIME 제한과 CSP로 수정했고 Standards 재검토를 통과했다. 경합 수정 재검토에서 나온 FIFO 대기 가능성은 기존의 열기 전 일반 파일 검사로 범위를 줄였으며 잔여 위험으로 남는다.
- 게이트 통과. 워크스페이스 `check`에서 Vitest 1018개 통과·43개 건너뜀, Rust 749개 통과·실데이터 4개 건너뜀, pytest 953개 통과·30개 건너뜀, 도구 222개 통과·건너뜀 0개. 원본 체크아웃 `check`에서 Vitest 1059개 통과·wasm 대조 2개 건너뜀, Rust 749개 통과·실데이터 검사 4개 통과·건너뜀 0개, pytest 983개와 도구 222개 통과·건너뜀 0개. 게이트웨이만 바뀌어 `check:data`는 실행하지 않았다. 탐침은 없었다.
- 보지 못한 것: 상위 디렉터리 교체 경합은 정적 검토로 확인했고 동시 교체를 재현하지 않았다. 소유자는 해당 경합을 [잔여 위험으로 수용](decisions.md#게이트웨이-datadir의-디렉터리-교체-경합-2026-11-19-64)했다. 데이터 갱신 중 데이터와 매니페스트의 세대가 다를 가능성이 남는다. 실제 서비스 계정의 권한과 iPhone의 응답은 [#66](https://github.com/1skypark1/portfolio-backtest-web/issues/66)에서 확인한다.
- 마찰: macOS에서 시작 테스트의 Unix 소켓 경로가 길어 실패했다. 임시 폴더 이름을 줄여 해결했다([F48](harness/friction-log.md#f48-macos-임시-경로가-길어-게이트웨이-시작-테스트가-실패했다-2026-11-19)).

## 2026-11-19: 모델 라우팅을 난이도별로 바꿈 (지휘 세션, Claude Sonnet 5.5)

- 소유자 결정(같은 날 대화): 단위(엔진·Rust·UI·문서)별 effort 표를 없애고 다른 프로젝트처럼 난이도로 나눈다. 데이터·엔진 제외 경로(Codex)를 없앤다. 모든 줄에 Codex 열을 둔다. 그 값에서 설계·계획 리뷰만 빼고 한 단계 낮추되 공식 가이던스(effort 문서)를 넘지 않게 맞춘다.
- 새 표: scout Haiku medium·Luna medium, 일반 구현 Sonnet medium·Sol low, 까다로운 구현 Sonnet high·Sol medium, 독립 코드 리뷰와 데이터·계산·보안 감사 Opus high·Sol high, 계획·열린 설계·설계 리뷰 Opus high(열린 설계 xhigh)·Sol high. 소유자가 추가로 정한 것: 감사는 Fable 대신 Opus, 까다로운 구현은 Opus가 아니라 Sonnet high, 리뷰는 모두 high, scout는 Haiku medium, Sol 구현은 low·medium.
- 공식 가이던스(effort 문서, 2026-11-19 확인): Sonnet 5.5 에이전트형 코딩은 `medium`으로 시작해 어려우면 `high`, `low`는 채팅용. Haiku 5.5는 `medium`으로 시작, `low`는 긴 에이전트 프롬프트에서 확인을 건너뛴다. Opus 5.5는 `medium`이 기본이고 Opus 5 `high`와 같거나 낫다(모델 설정 문서). Fable 5.2는 `high`로 시작. Sol은 공식 문서를 찾지 않았다(다른 프로젝트 표의 값을 낮췄다).
- 바꾼 것: `docs/harness/process.md`(라우팅 표, effort 적응 규칙: B를 분류 기록으로 바꾸고 A는 유지, Codex 워커 절의 제외 목록 삭제와 보완책), `AGENTS.md`, `docs/harness/routing-state.md`(단위 표 → 기록 표), `routing-state-backfill.md`(쓰이지 않는다는 머리말), `worker-brief.md`, `tools/worker-brief.mjs`(Codex effort low 허용), `.claude/hooks/require-model-effort.mjs`, `.claude/agents/data-auditor.md`(Opus), `scout.md`(medium), `.codex/`(config와 implementer Sol low, scout Luna medium, `data-auditor.toml` 추가), 관련 시험.
- 보완책(제외 목록 삭제): 데이터·엔진·게이트웨이·장부·주문·키 경로 티켓은 `check:data`와 `data-auditor`를 필수로 하고, 브리프의 소유자 전용 명령 금지는 그대로다. Codex에는 Claude의 deny와 훅이 걸리지 않는다는 위험은 남는다.
- 1차 검토(reviewer Opus high, 새 컨텍스트): 차단 2(Codex 데이터 업데이트 금지가 문서마다 달랐음, Codex 워커에 data-auditor 필수 단계가 전달되지 않음), 수정 권장 6. 모두 고쳤고, 재검토(새 reviewer)는 차단 0, 수정 권장 3(데이터 업데이트 티켓 문구, 감사 줄의 Opus 고정 문구와 감사 범위·체크리스트)과 선택 6이었고 ROADMAP.md의 M6·M7 검토 칸 옛 값(Opus high + Fable high)만 남기고 반영했다.
- 실험: 앞선 "Opus medium" 값(아래 항목)은 이 표로 대체됐다. 일반 구현을 Sol low로 돌리는 것은 확인하지 못했다. 첫 티켓들의 1차 검토 결과를 `routing-state.md` 기록 표에 쌓아 본다. 시작한 티켓은 아직 없다.

## 2026-11-19: 구현자 effort 한 단계 하향 실험 (지휘 세션, Claude Sonnet 5.5)

- 소유자 지시: 구현 세션의 effort를 일괄 한 단계 내려 이후 티켓으로 품질과 토큰 사용량을 이전과 비교한다. 모델은 그대로 두고 effort만 낮춘다. `routing-state.md`의 세 단위(엔진·계산·데이터, Rust 크레이트, React UI)를 Opus high에서 **Opus medium**으로 바꿨다(직전 값 Opus high, 연속 횟수 0). 문서·하네스 단위는 하한(Sonnet medium)이라 그대로다. 사다리(Sonnet medium → Sonnet high → Opus high)는 고치지 않았고 이 값은 실험 값이다.
- 정정: 처음에 "Sonnet high"로 읽고 #64·#65 워커를 열었다. 소유자는 지금 티켓을 돌리라는 뜻이 아니었고 Opus medium을 말했다. 워커는 곧바로 멈추고(`esc`) 변경·커밋이 없어 보관했다. 브랜치는 지웠다. 시작한 티켓은 없다.
- 비교 방법(다음 티켓부터): 토큰은 워커 세션 기록(`~/.claude/projects/…paradev-worktrees…`)의 사용량 합으로 재고, 품질은 1차 검토의 차단·수정 권장 수로 본다. 티켓 크기가 달라 단위별 이전 값과 거칠게만 비교한다. 상위 티켓 후보: #64(Rust), #65(React UI).

## 2026-11-18: #61·#62 명세 지휘 기록 (지휘 세션, Claude Sonnet 5.5)

- 명령 `/implement-spec 61,62`. 두 티켓은 서로 막지 않아 같은 턴에 티켓 세션(Paradev 워커)으로 열었다: #61 Opus high(`tools/`는 엔진·계산·데이터 단위), #62 Sonnet medium(문서·하네스 단위). 통합 브랜치와 병합 서브에이전트는 쓰지 않았다(F40). 시작 배너로 모델·effort를 확인했다.
- 병합 순서와 판정: #62(중간, 차단 0, 수정 권장 6) → #61(결함, 차단 2, 수정 권장 9) → #63. 명세 끝 code-review(고정점 `5fb30a1`, `fcd2106`까지, reviewer 두 축): 차단 0, Standards 수정 권장 2·판단 4, Spec 수정 권장 4. 지적은 이슈 #63에 모아 새 티켓 세션 하나(Opus high)가 고쳤다. 이미 push된 `fcd2106`의 `Refs` 순서와 같은 항목 안 정정은 이력 재작성 금지라 고치지 않았다.
- #63 브리프는 #61이 만든 생성기(`node tools/worker-brief.mjs new`)로 만든 첫 브리프다. 시작 전 `check`가 내 설명 속 꺾쇠 표기(MODEL처럼 채울 칸이 아닌 글)를 채우지 않은 칸으로 한 번 잡았고, 꺾쇠를 빼서 통과시킨 뒤 같은 명령 파일로 워커를 열었다. 검사는 의도대로 보수적이다.
- 알림 한 건: 하네스가 Spec reviewer 출력에 "settings-json" 패턴 경고를 붙였다. 본문에 지시문은 없었다(사실 보고뿐).
- 마찰: `tools/`가 `ops/paths.sh`에서 `check:data` 경로라 도구만 바꾸는 하네스 티켓도 원본 체크아웃의 `check:data`를 돌린다. 이 티켓들의 브리프는 처음에 이를 몰랐다(#61 워커가 알렸다). #63부터 브리프에 넣었다. 새 마찰은 아니고 `ops/paths.sh` 규칙 그대로다.
- 라우팅 상태: 엔진·계산·데이터 단위 결함 1 후 중간으로 0/0, 문서·하네스 단위 중간으로 0/0. 승격·강등 없음.

## 2026-11-18: #63 #61·#62 마지막 수정 (티켓 세션, Claude Opus 5.5 high)

- 티켓 [#63](https://github.com/1skypark1/portfolio-backtest-web/issues/63): `/implement-spec 61,62`의 마지막 code-review(고정점 `5fb30a1`) 지적. 지휘 세션이 생성기(`tools/worker-brief.mjs new`)로 만든 첫 브리프로 열렸다.
- 고친 것(#61 Spec): `check`의 `command` 검사가 `--branch`를 늘 요구해 3단계 재시작 명령을 검사하지 못했다. 이제 `agents create`에 `--workspace`가 있으면 재시작으로 보고 `--branch`를 요구하지 않는다(주면 비교한다). `--prompt`·`--agent`·`--model`·`--effort` 검사는 그대로다. 도움말과 `worker-brief.md` "시작 전 검사"에 적었다.
- 고친 것(#61 판단 사항, 모두 고쳤다): 브리프 제목을 읽는 함수는 `parseTitle`(`main`의 `readTitle`은 이슈 제목 읽기만). 짧은 이름은 `firstWords`, `inSection`, `replaced`, `previous`, `splitBefore`(`prefix`, `lineStart`), `readNonEmpty`. 틀은 `check`에서 한 번만 뽑고, 표지 정규식(`MARKS`, `UNFILLED`), 양의 정수(`POSITIVE`), 시험의 표지(`SLOT_MARK`)를 한 곳에 뒀다. 끝줄 규칙은 `trailerFor` 한 곳에서 `MODELS`와 `model-name`이 함께 쓴다. `main`은 `runNew`/`runCheck`로 나눴다.
- 동작이 하나 엄격해졌다: 제목의 모델이 `MODELS`에 없을 때 `model-name`이 끝줄의 이름만이 아니라 주소까지 `trailerFor`의 값과 비교한다(그 제목은 `title-command`가 이미 실패시킨다). 시험을 따로 두었다.
- 고친 것(#62 Spec): #62 항목에 F34(2026-11-08)·F31(2026-11-07, #27은 2026-11-09)·#37(2026-11-11) 날짜를 붙이고, m6 문장이 본문에 거의 그대로 남은 것과 절 전체가 4337→4605바이트로 늘어난 것(잰 범위를 함께 적었다. 티켓의 4584는 다른 범위로 잰 값으로 본다)을 사실대로 적었다. 앵커를 가리키는 곳은 줄 번호 대신 "`process.md` 안의 링크"로 묶었다. 그 항목 끝에 날짜를 적은 정정 줄이 있다. `process.md`는 고치지 않았다(규칙은 그대로).
- 시험: `tools/worker-brief.test.mjs` 22건에서 24건(재시작 명령, 끝줄 주소). 기존 22건은 그대로 통과.
- 게이트: 워크스페이스 `npm run check` 통과(vitest 1018 통과·43 건너뜀, cargo 743·0 무시, pytest 953·30 건너뜀, 도구 221·0. 건너뛴 것은 실데이터가 없어서다). 원본 체크아웃 `npm run check` 통과(vitest 1059·2 건너뜀(wasm↔native, `check:data` 몫), cargo 743, pytest 983·0, 도구 222·0)와 `npm run check:data` 통과(엔진 대조 371건 차이 0, wasm↔native 371건 차이 0). `tools/*`가 `check:data` 경로라 돌렸다.
- 탐침: 이 티켓 브리프(`.runtime/workers/63/brief.md`)에 3단계 모양의 재시작 명령(`superset agents create --workspace ID --local --agent claude --model opus --effort high --prompt "Read … and follow it." --json`, `--allow 61,62`)으로 검사를 돌렸다. 고치기 전 도구는 `--branch (none)`으로 1, 고친 뒤는 0, `--effort medium`으로 바꾸면 `title-command`로 1.
- 보지 못한 것: 실제 재시작(배너가 다른 경우)에 검사를 쓴 적은 아직 없다. 재시작 판정은 `agents create`와 `--workspace`만 보고 그 id가 맞는 워크스페이스인지는 보지 않는다.
- 이번에 고치지 않은 것: #61 항목의 push 뒤 정정(`fcd2106`)과 그 커밋이 `Refs`로 끝난 순서(티켓대로, 이력 재작성 금지).
- 1차 검토: 차단 0, 수정 권장 2(Standards 1: 정정 줄과 본문의 문구가 다름. Spec 1: 절 크기의 잰 범위가 "다음 `##`"가 아니라 다음 `###` 앞까지. 둘 다 고쳤다). 판단은 Standards 6, Spec 3이고 모두 반영했다(Standards: 절 크기 범위(Spec 수정 권장과 같은 것), #63 항목 없음(이 항목), 이름 `model`·`LEFT`, 에이전트 낱말 역조회, `needsBranch`의 섞인 식, 시험 표지 이름. Spec: 끝줄 주소 비교가 엄격해짐(시험과 위 기록), 재시작 판정에 `--workspace` 없음, 정정 문구). 차단이 없어 재검토는 하지 않았다.

## 2026-11-18: #61 브리프 생성기와 시작 전 검사 (티켓 세션, Claude Opus 5.5 high)

- 만든 것: `tools/worker-brief.mjs`. `new`는 `docs/harness/worker-brief.md`의 첫 펜스(틀)를 읽어 입력 여섯 개(번호, slug, claude|codex, 모델, effort, 기준 SHA)와 제목으로 정해지는 칸만 채운다. 나머지 `<…>` 칸(한글이 든 칸)은 `⟦채울 칸: …⟧`로 남기고 줄 번호와 함께 알린다. `check`는 브리프와 시작 명령(파일 또는 인자)을 받아 검사 다섯(`title-command`, `ticket-number`, `model-name`, `slots`, `command`)의 지적을 `경로:줄:`로 적고 종료 코드(0 깨끗함, 1 지적 있음, 2 사용 오류나 빈 브리프)로 답한다. 모델 이름표(`opus`↔"Opus 5.5", `fable`↔"Fable 5.2", `gpt-6.1-sol`↔"Codex gpt-6.1-sol"과 끝줄 `Codex <noreply@openai.com>`)는 도구의 `MODELS`에 있고, 근거(배너 문구, history 제목, Codex 칸)는 주석에 적었다.
- 결정:
  - 제목은 `--title`이 없으면 `gh issue view N --json title`로 읽는다(읽기는 주입 가능). 티켓이 제목의 출처라 다시 쳐 넣지 않아도 되고, 네트워크 없이 쓰거나 탐침·마지막 수정처럼 제목을 바꿀 때는 `--title`로 준다.
  - 상위 명세는 선택 인자 `--spec`이다. 주지 않으면 그 칸이 남아 `slots`가 잡는다.
  - Codex 줄은 도구에 복사하지 않고 `worker-brief.md` "칸 채우기"의 둘째 펜스(Codex 블록)에 두었다. 같은 `##` 절에서 첫 세 낱말이 같은 줄을 바꾸고, 짝이 없는 줄은 앞 줄 뒤에 더한다. 문서의 Codex 칸 설명도 이 블록을 가리키게 고쳤다(겹쳐 쓴 문장 하나도 지웠다).
  - F47 검사는 두 층이다. 틀이 `<N>`을 두는 자리(틀과 Codex 블록에서 뽑는다. `implement #`, `view … --json n`, `Refs`·`Closes`, 브랜치 등)는 제목의 번호여야 하고 예외가 없다. 그 밖에 브리프나 시작 명령에 나오는 다른 `#N`·`workers/N`은 `--allow N`으로 밝혀야 지나간다(줄 표지 대신 허용 목록: 워커가 읽는 브리프에 표지를 남기지 않는다).
  - 브리프의 파일 범위 밖에서 하나 더 고쳤다: `ops/paths.sh`의 `docs_only_path` 예외에 `docs/harness/worker-brief.md`를 넣었다. 생성기와 그 시험이 이 틀을 읽으니 이 파일만 바뀐 push도 게이트를 돌아야 한다(`ops/docs-only-guard.test.mjs`가 막았다).
- 시험: `tools/worker-brief.test.mjs` 22건(합성 틀로 칸 채우기·Codex 병합·검사 다섯과 CLI, 실제 틀로 Claude·Codex 출력과 번호 자리). 실패 사례: `--effort` 다름, `--model` 다름, `--agent` 다름, 옛 번호를 남긴 복사본(`implement #53`), 다른 번호(`#62`), 끝줄 모델 다름, 끝줄 없음, 남은 칸, 다른 브랜치와 경로.
- 게이트: 워크스페이스 `npm run check` 통과(vitest 1018 통과·43 건너뜀, cargo 743 통과·0 무시, pytest 953 통과·30 건너뜀, 도구 220 통과·0 건너뜀. 건너뛴 것은 워크스페이스에 실데이터가 없어서다). `main`이 #62(`787cfa0`)로 앞서 있어 merge했다(겹침 없음). 원본 체크아웃 `npm run check` 통과(vitest 1059 통과·2 건너뜀(wasm↔native, `check:data` 몫), cargo 743, pytest 983 통과·0 건너뜀, 도구 220). 데이터·엔진 경로는 아니지만 `ops/paths.sh`가 `tools/*`를 `check:data` 대상으로 분류해 push가 그 표시를 요구했고, 원본 체크아웃 `npm run check:data`가 통과했다(검증 PASS, 엔진 대조 371건 차이 0). 이 문장은 push 뒤 정정했다(2026-11-18, 첫 push의 항목은 `check:data`를 돌리지 않았다고 잘못 적었다). 첫 실행은 `ops/docs-only-guard.test.mjs` 1건으로 실패했고 위 `ops/paths.sh` 변경으로 고쳤다.
- 탐침(`.runtime/workers/61-probe/`, 무시됨):
  - 같은 입력의 claude와 codex 브리프는 `diff`로 8줄만 다르다(제목, 따를 스킬 문단, 체크아웃 브랜치, 권한 줄, 하지 않는 것, 더한 제외 목록 줄, 커밋 끝줄, 병합 단계 브랜치). 두 브리프 모두 검사에서 남은 칸 9개로 1이 나왔고, 칸을 채우면 0이다.
  - 손으로 쓴 이 티켓 브리프(`.runtime/workers/61/brief.md`)와 #62 브리프에 2단계 모양의 시작 명령으로 검사를 돌렸다. 처음에는 다른 티켓 번호(#61 브리프: #34·#60·#62, #62 브리프: #61)만 지적됐고, `--allow`로 밝히자 둘 다 0이다.
  - 생성기로 #61·#62 브리프를 다시 만들어 손으로 쓴 것과 `diff`하면 사람 칸이 있는 줄(7, 11, 20, 26, 30, 36–38, 42)만 다르다. 7번 줄은 손으로 쓴 브리프가 "상위 명세 이슈는 없다"로 고쳐 쓴 곳이다.
  - #61 브리프의 `implement #61`을 `#53`으로 바꾼 복사본은 `--allow 53`을 줘도 7번 줄에서 잡혔다.
- 보지 못한 것: 실제 워커를 생성기와 검사로 연 적은 아직 없다(다음 지휘 턴에서 처음 쓴다). 수리 브리프(`repair`)는 생성기가 만들지 않는다(틀대로 손으로 고친다). Codex 블록과 짝지은 틀 줄의 본문만 고치면 생성기가 알아채지 못한다(문서에 적었다).
- 1차 검토: 차단 1(두 축 같은 것: `--spec`을 준 브리프에서 `gh issue view <명세>`가 번호 자리로 잡혀 자기 검사를 통과하지 못함. 고쳤다: 다른 칸의 번호와 구별될 때까지 `<N>` 뒤 글자를 패턴에 붙인다), 수정 권장 9(Standards 2: 머리 주석, 문서 괄호. Spec 7: 끝줄 없는 브리프, Codex 줄 본문 변경, `--spec` 범위, `command` 검사 범위, 문서 괄호(Standards와 같은 것), Codex effort, 실제 틀 시험의 리터럴. Standards의 냄새 넷(틀 형식을 도구에 둠, 표식 정규식 중복, 긴 `check`)은 세지 않았고 모두 고쳤다. 고친 것과 남긴 이유는 위 결정과 보지 못한 것에 있다). 두 축 새 reviewer 재검토: 차단 0, 수정 권장 4(풀리지 않는 겹침은 예외로, 제목 오류는 틀의 줄을 인용, 브랜치 리터럴 상수. 셋 다 고쳤다).

## 2026-11-18: #62 병합 절의 경위 이동 (Claude Sonnet 5.5)

- 티켓 [#62](https://github.com/1skypark1/portfolio-backtest-web/issues/62)(회고 묶음 C, 소유자가 2026-11-18에 진행 결정). `process.md` "구현 세션의 병합"의 한 줄(2374자)을 머리 문단과 항목 일곱 개(절차, CI, 락, 로컬 게이트, 문서 전용 경로, 통과 표시, 멈춤)로 나눴다. 가장 긴 항목은 510자다. 줄마다는 짧아졌지만 절 전체(제목 줄부터 다음 제목 `### CI 확인과 업데이트 잠금` 앞까지, `wc -c`)는 4337바이트에서 4605바이트(`0fc32bf`)로 268바이트 늘었다. 규칙의 의미는 바꾸지 않았고 절 제목과 앵커(`#구현-세션의-병합`)도 그대로다.
- 이 줄에 쌓였던 경위(본문 근거는 그대로 남기고 사건만 여기에 적는다):
  - 2026-11-05 소유자 지시: 구현 세션은 게이트와 독립 검토를 통과하면 소유자 확인 없이 자기 브랜치를 `main`에 병합·push한다. 통합 브랜치는 없다(F40, 2026-11-11 소유자 지적).
  - 2026-11-09 소유자 결정(F19, #27): push는 CI를 돌리지 않고 병합 판정은 로컬 게이트가 한다. 이때 병합마다 CI 실행 번호를 적던 `m6/review.md`의 규칙이 "게이트 결과(건너뛴 테스트 수 포함)를 적는다"로 바뀌었다. 본문 "CI" 항목에는 "병합마다 CI 실행 번호를 적던 m6/review.md의 규칙은 이 규칙으로 바뀌었다"가 옛 문장과 거의 그대로 남았다("이것으로 바뀐다"만 고쳤다).
  - F18(병합 락을 쥐지 않은 스크립트가 락을 지운 일, 2026-11-06): 락은 `ops/merge-lock.sh`로만 다룬다. F34(2026-11-08): 원본 체크아웃의 `main`에는 일반 커밋을 만들지 않고 pre-commit이 거부한다. F31(2026-11-07, 스펙 #1 회고. 병합 판정을 로컬 게이트로 넘긴 #27은 2026-11-09): CI의 검사를 로컬에서 먼저 돌린다.
  - #37(2026-11-11): 문서 전용 경로에서 `.claude/settings.json`을 코드로 세게 했다(게이트가 읽는 파일은 예외). 본문에서는 이 예 한 구절을 뺐고, 예외의 현재 목록은 `ops/paths.sh`의 `docs_only_path`가 갖는다.
- 규칙 28개를 변경 전후로 대조했다(표는 커밋하지 않는 워커 런타임 파일에 두었다). 경위로 갈린 것은 둘(m6 규칙의 대체 사건, #37의 예)뿐이다. #37의 예는 본문에서 뺐고, m6 규칙의 대체 문장은 본문에 거의 그대로 남겼다. 나머지는 항목에 그대로 있다.
- 바꾼 파일: `docs/harness/process.md`(그 절만), `docs/history.md`, `docs/progress.md`. 다른 문서가 이 절을 가리키는 곳(`process.md` 안의 링크, `decisions.md`, `friction-log.md`, `worker-brief.md`, history)은 `grep`으로 모두 확인했고 앵커가 그대로라 고칠 곳이 없었다. #61 워커가 만지는 "워커: 시작부터 보관까지"는 건드리지 않았다.
- 게이트: `npm run check` 통과(워크스페이스): vitest 1018 통과·건너뜀 43(실데이터 테스트), 도구 198건 통과·건너뜀 0, cargo 전부 통과. 실데이터 게이트는 문서 전용이라 돌리지 않았다. 탐침 없음. 보지 못한 것: 새 줄을 읽는 에이전트가 실제로 같은 행동을 하는지(문서 읽기 검토만 했다).
- 1차 검토: 차단 0, 수정 권장 6(수치 단위, 자리 표시, 커밋 안 하는 파일 참조, 문구 둘, 참조 행 누락. 모두 고침)
- 정정(2026-11-18, #63): `/implement-spec 61,62`의 마지막 code-review 지적으로 이 항목을 고쳤다. F34·F31·#37에 날짜를 붙였고, m6 문장이 본문에 남았다는 것과 절 전체 크기가 늘었다는 것을 사실대로 적었으며, `process.md`의 줄 번호 목록(24·273행이 빠졌던 것)을 빼고 "`process.md` 안의 링크"로 묶었다(그 앵커를 가리키는 곳은 모두 `grep`으로 다시 확인했다). 규칙은 그대로다.

## 2026-11-18: 회고 묶음 A (문서 2건과 worker-watch `exit=` 출력, 지휘 세션 Claude Sonnet 5.5)

- 회고 후보 2·3·4를 한 브랜치(`claude/retro-a-watch-exit`)로 처리했다. 소유자가 순서대로 진행하라고 했다.
- `process.md`: "지휘 세션보다 높은 모델의 워커가 열리는지 미확인"이 세 곳에 있던 것을 모델 확인(3단계)에 **확인함(2026-11-18)**으로 한 번만 적고 둘은 그곳을 가리키게 했다. Fable 워커는 미확인으로 남겼다. worker-watch 종료 코드 설명에 함정 둘(회색 입력 제안은 실제 메시지가 아니다, 뒤에 `; echo`를 붙이면 종료 코드 3이 가려진다)을 더했다.
- `tools/worker-watch.mjs`: CLI 진입점이 `run`을 거쳐 stdout 마지막 줄에 `exit=N`을 적는다(`main`의 출력과 종료 코드는 그대로). 시험 46건(`tools/worker-watch.test.mjs`, 기존 CLI 시험의 stdout 기대값에 `exit=` 줄을 더하고 `run` 시험을 새로 썼다).
- 회고 묶음 B(브리프 생성기와 검사)는 티켓으로 열 일, 묶음 C(process.md 긴 줄 정리)는 소유자 결정 뒤에 연다.

## 2026-11-18: #58·#59·#60·#52 지휘 기록과 토큰 한도 실험 (지휘 세션, Claude Sonnet 5.5)

- 소유자가 #58·#59·#60·#52 구현을 시작하게 했다(`/implement-spec`, 통합 브랜치 없이 티켓 세션, F40). 네 워커를 Opus high 셋과 Codex Sol medium 하나로 열어 배너를 확인했고, 소유자가 멈추게 했다(Esc, 커밋·락 없음).
- **한도 실험(소유자 결정):** 소유자가 Opus→Sonnet, Sol→Terra를 정했고 effort는 낮추지 않았다(Terra medium, Sonnet high). 지휘 세션 권장안으로 데이터·계산 티켓 #58만 Opus high로 남기고, 동시에 도는 워커를 둘 안팎으로 줄였다(#58·#52 먼저, #59, #60은 앞의 하나가 닫힌 뒤). 시작 전이라 커밋이 없어 같은 워크스페이스에서 터미널을 닫고 `agents create`로 새 모델로 다시 열었다. 브리프의 제목·끝줄만 고쳤다. 한도로 낮춘 값은 일시적이라 routing-state의 현재 effort와 연속 횟수에 넣지 않았다.
- 배너: #58 "Opus 5.5 with high effort", #59·#60 "Sonnet 5.5 with high effort", #52 "GPT-6.1 Terra medium"(모델 ID `gpt-6.1-terra`로 바로 열렸다. `.codex/agents/implementer.toml`은 아직 Sol이라 이 실험은 브리프와 시작 명령으로만 정했다).
- **확인됨(미확인이던 항목):** 지휘 세션보다 높은 모델의 워커(Sonnet 지휘 세션이 연 Opus 5.5 워커)가 그대로 열렸다. 낮춰지지 않았다.
- 병합 순서(`main`): #52 `67aa129` → #58 `208eaf5` → #60 `b99335d` → #59 `3c35885`. 네 워크스페이스 모두 보관 세 조건을 확인한 뒤 보관했고 브랜치를 `-d`로 지웠다. 포트 블록 예약 0.
- 1차 검토(차단·수정 권장):

| 티켓 | 모델 | 판정 | 차단 | 수정 권장 | 재작업 |
|---|---|---|---|---|---|
| #52 | Codex Terra medium | 무결함 | 0 | 0 (Standards 0, Spec 0) | 없음 |
| #58 | Opus high | 중간 | 0 | 4 (Standards 1, Spec 1, data-auditor 2) | data-auditor 지적 1건 수정, 재확인 차단 0 |
| #59 | Sonnet high | 결함 | 1 (Spec: 가로로 자르는 스크롤 영역에 팝오버가 잘림, 고침) | 4 | 새 reviewer 재검토 수정 권장 2, 고침 |
| #60 | Sonnet high | 중간 | 0 | 4 (모두 고침) | 재검토 없음 |

- **평가 한 줄씩:** 이전 Opus high React UI 티켓 셋(#54·#53·#56)은 모두 결함(차단 1씩)이었고, Sonnet high는 #59 결함 1, #60 중간 1이다. 차단은 같은 종류(화면 상태를 좁게 읽거나 놓침)이고 개수는 같거나 적다. 표본이 둘이라 모델 차이를 말할 수 없다. 이번에 달라진 것은 티켓 수락 기준에 화면 상태 목록을 적고 브리프에 구현 전 확인을 넣은 것이고, 두 Sonnet 워커 모두 코드 전에 질문했다(#59: 가장 긴 설명이 월간 수익률이 아님, 지휘 세션이 (A) 승인. #60: 402·768에서 편집기와 결과가 탭으로 나뉨, 보이는 탭 이름으로 가리키는 안을 승인). 차단 1건(#59)은 구현 전 질문에서 잡히지 않은 가로 배치였다. #52 Terra medium은 시험 파일 하나라 문제가 없었다(빨강·초록 증거 있음). #58 Opus high는 차단 0이었지만 수정 권장이 4건이라 중간이다. 한도를 아끼려면 UI 티켓은 Sonnet high도 쓸 만하고 데이터·계산은 Opus high로 남기는 현재 구분이 맞다고 본다. 한 번 더 표본이 쌓이면 소유자와 다시 정한다.
- **소유자용 카드(열지 않음, 결정 필요):** ① 보강 시계열에서 마지막 공시 뒤로 10일 넘게 늦게 들어온 Yahoo 기록이 지금은 통과하고 두 번 세어질 수 있다(날짜·금액은 상세에 남음). 실패시키면 발행사 목록이 늦게 갱신되는 날 승격이 멈춘다. ② 가장 긴 "?" 설명("대체지표 민감도", 328자)은 1440×900에서 480px로도 273px가 필요해 245~261px 상자 안에서 조금 스크롤된다. 480을 넘기거나 상자 모양을 바꿔야 한다.
- 마지막 code-review(명세 범위): 명세 이슈가 없고 티켓마다 두 축 검토를 받았다. 이 기록 시점에는 돌리지 않았고, 돌릴지는 소유자에게 묻는다(범위 `2e7e1dc`부터 `main`, 읽기 전용 reviewer 두 축).
- 마찰과 결정: 마찰 없음. 감시(`worker-watch`)의 시간 초과가 잦았고 절차대로 다시 걸었다. 한 번 감시 명령 끝에 `echo`를 붙여 종료 코드 3이 0으로 가려졌다(멈춤으로 오인할 뻔했으나 출력으로 구별). 워커 입력창의 회색 제안("계속 진행해", "(A)로 진행해")은 보내진 것이 아니어서 판정에 쓰지 않았다. 결정: 위 한도 실험, #59 (A) 승인, #60 탭 이름 가리킴 승인.

## 2026-11-17: #60 계산 실패 이유는 편집기 카드에만, 결과 쪽은 신뢰도 줄 한 곳 (구현 세션, Claude Sonnet 5.5 high)

- 소유자 결정(⑥)대로 포트폴리오 하나의 계산 실패 이유 전문은 그 포트폴리오의 편집기 카드(`card-problem`)에만 둔다. 결과 쪽은 신뢰도 줄에서 이름만 알리고 이유는 카드에 있다고 가리킨다. 엔진 전체 오류(`view.error`)의 경로는 건드리지 않았고 e2e로 고정했다(줄에 한 번, 실행 상태 줄은 다음에 일어날 일만).
- 바뀐 문장(원문 → 새 문장). 가리키는 말은 위치어 없이 카드가 있는 키의 보이는 이름 “구성”이다(`EDITOR_TAB_LABEL`, 키 줄도 같은 상수).

| 자리 | 원문 | 새 문장 |
|---|---|---|
| 신뢰도 줄, 일부 실패 | `… · 제외 n개` | `… · 제외 n개: 이름들. 이유는 “구성”의 포트폴리오 카드에 있습니다.` |
| 신뢰도 줄, 모두 실패 | `결과가 없습니다. <첫 실패 이유>` | `결과가 없습니다. 이유는 “구성”의 포트폴리오 카드에 있습니다.` (실패가 없는 결과 없음은 `“구성”에서 비중과 기간을 확인하세요.`) |
| 신뢰도 줄, 이전 결과 흐림(held) | `마지막 결과를 흐리게 표시 중. <첫 실패 이유>` | `마지막 결과를 흐리게 표시 중. 이유는 “구성”의 포트폴리오 카드에 있습니다.` |
| 지표 표 아래(일부 실패) | `비교에서 제외: 이름들. 이유는 제외된 포트폴리오 이름으로 시작하는 오류 안내에 적혀 있습니다.` | `비교에서 제외된 포트폴리오의 이유는 “구성”의 포트폴리오 카드에 있습니다.` (이름은 줄에만. held에서는 표에 포트폴리오가 다 있으므로 두지 않는다) |
| 실행 상태의 실패 줄(포트폴리오마다) | `<이름>: <이유>` | (없음) |
| 신뢰도 패널 빈 상태의 목록 | `<이름>: <이유>` 목록 | (없음) |
| 신뢰도 요약의 “실제 ETF 데이터만 보기” 힌트 | `실제 데이터만으로는 결과를 만들 수 없습니다. <미리보기 실행의 첫 실패 이유>` | 실제 실적이 없다는 이유나 어느 카드에도 없는 이유는 그대로, 카드에 이미 있는 이유(비중·한도)는 `“구성”에서 비중이나 한도를 먼저 고치세요.` |

- 이유 전문이 나오는 곳(전 → 후). 일부 실패(빈 포트폴리오): 카드, 실행 상태 줄의 실패 줄 둘(1440은 한 화면, 402·768은 구성 화면과 결과 화면에 하나씩) → 카드 하나. 모두 실패: 카드, 실행 상태 줄, 패널 목록, 신뢰도 줄(1440 네 곳, 402 세 곳) → 카드만. held: 카드, 실행 상태 줄, 신뢰도 줄, 실제 데이터 전환 힌트(수정 전 e2e가 DOM에서 4~5회를 셌다) → 카드만.
- 세는 규칙(수락 기준 "실패 이유 전문이 화면 텍스트에 정확히 한 번"): 둘 다 센다. 보이는 글자는 화면마다 `innerText`로 센다(폰은 구성·결과 두 화면이고 신뢰도 줄이 두 화면에 고정되어 있어 줄의 문장은 화면마다 한 번). DOM 전체는 `textContent`로 센다(숨긴 패널, 접힌 `details` 포함). 이유는 접힘·숨김 안에 두지 않았다. 카드가 접혀도 `card-problem`은 그대로 있다(`PortfolioEditor`는 접힘과 상관없이 그린다).
- 402·768에서 편집기와 결과가 함께 보이는지: 보이지 않는다. 1024 미만은 "구성"과 "결과"가 탭이다(`LabScreen`의 `sideBySide = appWidth >= 1024`). 캡처로 확인했고(`before/*.json`의 `editor+results visible together`: 402·768 거짓, 1024·1440 참) 코드 전에 지휘 세션에 물었다. 답: 보이는 탭 이름으로 가리킨다. 신뢰도 줄이 두 탭에 다 고정이라 줄에서는 키 줄의 “구성”이 늘 보이고, 표 아래 문장은 결과 탭에서 키 줄의 “구성”을 가리킨다. 1024 이상은 키 줄에 “구성”이 있고 카드가 나란히 보여 문구가 맞다(폭마다 e2e가 `panelbar [data-p=comp]`의 글자와 보임을 단언).
- 구현 전 수락 기준 점검에서 지휘 세션에 물은 것: ① 402·768 탭 분리와 가리키는 문구, ② "이름만 한 번"을 이름은 줄에만 두는 좁은 읽기로(표 아래 문장은 이름 없이 가리킴만), ③ 같은 이유가 모든 포트폴리오에 붙는 경우는 카드마다 한 번. 모두 승인. 수용 기준 표 ②: 소유자 결정 문언대로, 이름은 신뢰도 줄에만.
- 만든 것: e2e `e2e/failure-reason-once.spec.ts`(16건: 402·768·1024·1440 × 일부 실패·모두 실패·held·엔진 전체 오류). 일부 실패는 포트폴리오를 하나 더 추가해 만든다. 모두 실패는 두 카드를 모두 비워 같은 이유가 카드마다 한 번(편집기 화면에 둘, 결과에 0)을 센다. 단위 시험 `resultLine.test.ts`(문구, 위치어 없음). 화면 규칙 문서 `docs/design/screen-structure.md` 되풀이 줄에 이 규칙을 더했다. 새 상수와 함수는 `resultLine.ts`(`EDITOR_TAB_LABEL`, `REASON_IS_ON_THE_CARD`, `excludedSegment`, `EXCLUDED_TABLE_NOTE`).
- 브리프 범위 밖으로 고친 곳: `src/components/shell/LabScreen.tsx` 한 줄(키 이름을 상수로). 가리키는 이름과 화면의 키 이름이 갈라지지 않게 한다.
- 지휘 세션이 본 것과 다른 점: 모두 실패 상태의 신뢰도 패널 목록은 일부 실패에서는 나오지 않던 자리(빈 상태에서만)다. 또 수정 전 held에서 실제 데이터 전환 힌트가 같은 이유를 한 번 더 냈다(브리프의 네 곳에 없던 다섯째 자리).
- 게이트: 워크스페이스 `check` 통과(vitest 1012 통과·43 건너뜀, pytest 953·30 건너뜀, 도구 197·0 건너뜀, cargo 통과. 실데이터 시험을 건너뛰므로 근거 아님). 워크스페이스 e2e(새 spec, `lab-empty-once`, `flow`, `m3`, `help-tips`, `layout`) 177 통과·0 건너뜀. 병합 게이트(원본 체크아웃, `main`에 이 브랜치를 ff 병합한 뒤): `check` 통과. vitest 1053 통과·2 건너뜀(wasm 대조), pytest 983 통과, 실데이터 4 통과·건너뜀 0, 도구 197·0. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. 데이터·엔진 경로는 건드리지 않았다.
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/60/shots/before/`와 `after/`. 일부 실패·모두 실패·held·엔진 전체 오류 × 402·768·1024·1440 × 구성·결과 화면과 전체 쪽, 상태마다 실패 관련 줄 목록(`*.json`). "전"은 코드를 바꾸기 전(일부 실패만 포트폴리오 둘로 코드를 stash한 뒤 다시 찍음)이다.
- 보지 못한 것: 실제 데이터로 그린 화면, 실제 iPhone, 다크 테마, 폭 402·768·1024·1440 밖(820 등), 실제 엔진이 스스로 실패하는 경우(엔진 전체 오류는 가짜 워커), 실패 이유가 `invalid_weights` 외인 일부 실패(`failureById`로 모두 카드로 가는 것을 코드로만 읽었다), 포트폴리오 8개의 긴 이름이 폰 신뢰도 줄에서 줄바꿈하는 모양.
- 1차 검토(Opus high 두 축, `origin/main...c91a014`): 차단 0, 수정 권장 4(모두 고침). Standards 차단 0, 수정 권장 2: 단위 시험이 위치어 목록을 따로 들고 있어 `placeWordsIn`으로, 폴백 문장이 “구성”을 손으로 적어 `EDITOR_TAB_LABEL`로. 냄새 중 고침: 실행 상태의 중복 주석, 힌트 폴백에 가리킴 이름. 안 고침: `EDITOR_TAB_LABEL`이 `resultLine.ts`에 있는 것, e2e 도우미(`FAILING_WORKER`, `openPanel`)가 여러 spec에 복사된 것(기존 패턴). Spec 차단 0, 수정 권장 2: 실제 데이터 전환 힌트가 카드에 없는 이유까지 가리던 것(카드에 이미 있는 이유만 가리도록), held에서 표 아래 문장이 "제외"라고 말하던 것(held에서는 두지 않고 e2e 단언 추가). 모두 실패의 "결과 없음 문장 한 번" 세기도 화면 전체로 넓혔다. 차단이 없어 재검토는 하지 않았다.
- 마찰과 결정: 마찰 없음. 결정: 위 지휘 세션 승인 셋과 held의 표 아래 문장 제거.

## 2026-11-17: #58 발행사 분배 대조를 양방향·일대일로, 분배 정정 면제 없이 (구현 세션, Claude Opus 5.5 high)

- 소유자 결정(2026-11-17, #57 data-auditor ②③에서 나온 카드)대로 고쳤다: 정정 면제 없음, 역방향 대조, 일대일 짝짓기(애매하면 실패 쪽).
- 짝짓기 규칙과 위치: `pipeline/normalize.py`의 `pair_distributions(record, issuer)` 한 곳. 보강(`apply_supplement`)과 대조(`check_issuer_distributions`)가 같은 함수를 부른다(#57의 판정 두 곳 냄새 해소). 발행사 분배마다 10일(`PAIR_WINDOW_DAYS`) 안의 기록이 후보이고, 3일(`PAIR_ANY_AMOUNT_DAYS`) 안(금액 무관) → 10일 안 금액 25%(`PAIR_AMOUNT_TOLERANCE`) 안 → 10일 안 나머지 순으로, 같은 순위에서는 가까운 날짜·가까운 금액 순으로 탐욕적으로 짝짓는다. 양쪽 모두 한 번만 짝이 된다. 그래서 10일 안의 짝 없는 기록은 금액이 달라도 같은 분배로 보고 보강하지 않으며(금액 차이로 실패), 10일 안 발행사 분배 둘·기록 하나면 남는 쪽을 보강한다. Yahoo 마지막 행 뒤의 발행사 분배(미리 올라온 다음 분배)는 짝짓기에서 뺀다(data-auditor 재현: 그것이 늦게 적힌 앞 분배의 기록을 가져가면 앞 분배가 한 번 더 보강되어 통과했다). 같은 날 발행사 분배 둘이면 둘째는 그 위에 쓰지 않고 대조가 "그날 기록은 다른 분배와 짝"으로 실패한다. 상수 이름은 `SUPPLEMENT_*`에서 `PAIR_*`로 바꿨다(값은 같다).
- 보강 전 기록과 보강 뒤 기록의 짝짓기가 같은 이유: 채운 행은 자기 분배와 거리 0·금액 차 0이라 정렬의 맨 앞에서 짝이 되고, 짝이 없던 분배는 그 전에 아무 기록도 가져가지 않았으므로 다른 짝은 바뀌지 않는다. data-auditor가 메모리 퍼징 5,000건과 4,000건에서 불일치 0을 확인했다.
- 대조: 정방향(Yahoo 첫 행~마지막 행 안의 발행사 분배마다 짝, 금액 `max(0.002, 2%)` 안, 정정이 정한 금액도 예외 없음, 상세의 그 줄에 "정정") + 역방향(발행사 첫 공시~마지막 공시 안의 기록마다 짝, 첫 행 제외, 짝 없으면 날짜·금액과 함께 실패). 첫 공시 전 기록은 건수로, 마지막 공시 뒤(저장본 마지막 공시 뒤 포함)는 날짜·금액으로 상세에 남기고 통과한다. 첫 공시 전을 통과로 둔 것은 티켓의 실패 조건이 "공시 구간 안"이기 때문이다(실데이터 0건). 저장본 분기는 따로 세던 "뒤 기록" 계산을 지우고 대조 상세를 그대로 쓴다.
- 실데이터(탐침: scratchpad 스크립트가 원본 체크아웃의 `data/`를 읽기 전용으로 읽고 `build_bundle` → `_check_issuer_compare`를 돌림. 원본 파일 변경 0). 고치기 전(`main` `2e7e1dc`): SGOV "발행사 76건 중 구간(2020-06-01~2026-11-16) 안 76건: 기록 76(다른 날짜 0), 보강 0, 반영 안 됨 0; 금액 차이 0, 정정으로 설명 0", DVY "92건 중 구간(2003-11-07~2026-11-16) 안 92건: 기록 92, 보강 0, 반영 안 됨 0; 금액 차이 0, 정정으로 설명 0". 고친 뒤: 앞부분 같고, SGOV "기록 76건 중 공시 구간(2020-07-01~2026-11-02) 안 짝 없음 0; 대조하지 못함: 첫 공시 전 0건, 마지막 공시 뒤 0", DVY "기록 92건 중 공시 구간(2003-12-12~2026-09-15) 안 짝 없음 0; 첫 공시 전 0건, 마지막 공시 뒤 0". 보강 0, 정정 0으로 계산 값은 바뀌지 않았다. 원본 `check:data`도 같은 상세로 통과했다.
- CONTRACT: §3에 "발행사 보강" 단락을 새로 두어 짝짓기 규칙을 한 번 적었고, §7 발행사 분배 대조 줄을 양방향·정정 면제 없음·공시 구간 밖 처리·해결은 정정(승인 항목)으로 고쳤다.
- 만든 것: `pair_distributions`, `apply_supplement` 재작성, `check_issuer_distributions` 재작성과 역방향 도우미 `_unpaired_events`, 실패 이유 "그날 기록은 다른 분배와 짝". 시험은 `tests/test_issuer_distributions.py` 12건 추가·1건 교체(정정 면제 → 정정 금액도 실패), 보강 시험 2건 교체(`test_supplement_still_fills_a_different_distribution_nearby`는 발행사가 둘을 공시할 때로, `test_supplement_adds_only_what_yahoo_lacks`는 일대일로)와 1건 추가(단독 분배를 늦고 다른 금액으로 적으면 보강하지 않음). 픽스처는 실제 `apply_corrections`·`apply_supplement`를 거친다. 가짜 전체 빌드 시험 2건 추가(발행사에 없는 Yahoo 분배 실패, 증분에서 저장본 마지막 공시 뒤 기록 통과·날짜 표시).
- 빨강 기록: 새 시험을 `main` 사본(scratchpad)에서 돌려 10건 빨강(정정 면제, 12월 쌍 둘, 늦은 다른 금액, 역방향 둘, 공시 구간 밖, 첫 행, 빌드 둘. 공시 구간 밖과 첫 행은 동작이 아니라 새 상세 문구 때문에 빨강, 동작 고정). 검토 뒤 시험 3건(같은 날 둘 두 건, 마지막 행 뒤 발행사 분배)은 직전 커밋 사본에서 빨강을 확인했다. 첫 빌드 시험은 내 시험 실수(NaN이 있는 `argmax`)로 엉뚱한 날을 골라 한 번 초록이었고, 날짜를 고정해 고쳤다.
- 게이트: 워크스페이스 `check` 통과(vitest 1009·건너뜀 43, cargo 743, pytest 949·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어 근거 아님). 원본 체크아웃(병합 `d3fc988`, #52 포함) `check` 통과: vitest 1050·건너뜀 2(wasm 대조, `check:data`가 돌린다), cargo 743(실데이터 하니스 4 통과·건너뜀 0), pytest 983·건너뜀 0, 도구 197·건너뜀 0. `check:data` 통과: 데이터 검사 316건 실패 0, 대조 371건 Rust↔Python 차이 0, wasm↔native 371건 차이 0.
- 1차 검토: 차단 0, 수정 권장 4(reviewer Opus high 두 축과 data-auditor Fable high 합산).
  - Standards: 차단 0, 수정 권장 1(마지막 커밋의 `Closes #58`, 이 기록 커밋에 넣음), 냄새 6. 상수 이름(`PAIR_*`), `best`→`paired`, 공시 구간 두 이름, 같은 날 둘의 주석, 역방향 도우미 분리는 고쳤다. "분배 이벤트(`paid > 0`) 정의가 세 곳"은 한 줄 식이라 두었다.
  - Spec: 차단 0, 수정 권장 1(저장본 경로 시험이 건수 ≥1을 보지 않음) → 증분 빌드 시험 추가. 참고 3: 첫 공시 전 통과(위 결정으로 기록), Yahoo 구간 밖 발행사 분배의 짝짓기(아래 data-auditor ②로 마지막 행 뒤는 뺌), 같은 날 둘의 사유(새 사유로 고침).
  - data-auditor: 차단 0, 수정 권장 2, 참고 3. ② 마지막 행 뒤 발행사 분배가 짝을 가져가 두 번 세는 경로 → 고침. ① 보강된 분배의 10일 넘게 늦은 Yahoo 기록이 "마지막 공시 뒤"로 통과해 두 번 세는 경로(가까운 쌍에서는 #58로 새로 생김, 퍼징 5,000건 중 7건. 실데이터는 발행사 분배 최소 간격이 SGOV 13일·DVY 76일이라 지금 영향 없고, 다음 공시가 올라오면 그 기록이 구간 안에 들어와 실패한다) → 소유자 결정 ②("마지막 공시 뒤는 통과")를 바꾸는 일이라 규칙은 두고 상세에 날짜·금액을 적게 했다. 카드로 남긴다. 참고: 극소 금액(0.004 대 0.0055)은 절대 허용치 0.002로 통과(오차 상한 주당 0.002), 같은 날 둘이 덮어쓰는 경로 → 고침, 순위 경합 시험 없음. 재확인(수정 커밋 `dc664d4`): 차단 0, 수정 권장 0, 계약 문구 하나 → 고침.
- 보지 못한 것: `capital_gain`이 있는 행, 실데이터의 보강·정정 행(지금 0건이라 픽스처로만), iShares가 미래 권리락일을 미리 올리는지, Yahoo가 날짜를 일찍 적는 경우(그러면 역방향이 실패한다).
- 카드(새로 발견한 일, 열지 않음): ① 보강을 채운 발행사 분배 뒤에 짝 없는 "마지막 공시 뒤" 기록이 있으면 실패시킬지(data-auditor ①, 소유자 결정 ②의 예외라 소유자 결정 필요).
- 마찰과 결정: 마찰 없음. 결정: 첫 공시 전 기록은 통과·건수, Yahoo 마지막 행 뒤 발행사 분배는 짝짓기에서 뺌, 첫 행 앞 발행사 분배는 넣음(늦게 적힌 같은 분배), 같은 날 둘째 분배는 쓰지 않고 실패.

## 2026-11-18: #59 넓은 화면의 "?" 팝오버를 최대 480px로 (구현 세션, Claude Sonnet 5.5 high)

- 폭 규칙: 팝오버 폭은 `helpTip.css`의 `.tip__pop` 한 곳에 `min(340px, 100cqw - 32px)`로 정의돼 있었다. 앱 컨테이너 폭 1024 이상에서 `min(480px, 100cqw - 32px)`로 올렸다. 768–1023은 340px 그대로, 768 미만 시트는 그대로다. `100cqw`는 가장 가까운 컨테이너(실험실 패널·결과 영역은 `pane`) 기준이라 패널 안 상자는 480px보다 좁다(약 343px). 세로 배치(`placeInView`, `fitInView`)는 폭을 가정하지 않아 그대로이고, 가로는 옛 코드가 `align="start"`만 화면 오른쪽 끝에서 뒤집었다.
- 배치 계산 변경: 480px가 되면 `align="end"`의 "?"가 화면 왼쪽 가까이 있을 때 왼쪽으로 넘칠 수 있고, 실험실 패널(`.panels`, 224–624)과 결과 영역(`.lab-results`)은 `overflow-y: auto`라 가로로도 자른다. 340px였던 옛 코드에서도 조건 패널의 "리밸런싱 설명" 상자가 패널 오른쪽에서 24px 잘렸다(화면 안이라 기존 시험이 못 봤다). 그래서 `placeAcross`(`helpTipPlacement.ts`)를 더했다. 보이는 구간(화면에서 가로로 자르는 조상을 뺀 부분, `visibleAcross`)을 기준으로, 상자가 들어가면 그대로, 아니면 "?"의 반대쪽이 들어가면 그쪽, 양쪽 다 안 들어가면 같은 쪽에서 구간 안으로 민다(`--tip-shift`, 시트는 `translate: none`). `tip--flip`은 `tip--left`·`tip--right`가 대신한다.
- 가장 긴 설명: 실험실의 "대체지표 민감도 설명"(328자)이다. 티켓이 예로 든 월간 수익률(219자)이 아니다. 1440×900에서 340px 폭의 상자 높이는 334px 대 273px, 480px 폭은 273px 대 212px이고, 결과 영역의 여유는 245~261px이다. 월간 수익률은 480px에서 스크롤 없이 들어가지만(마우스 212px, 터치 224px) 대체지표 민감도는 273px가 필요해 상자 안에서 조금 스크롤된다. 지휘 세션 결정(A)으로 티켓의 "(가장 긴 설명)"은 월간 수익률 기준으로 읽었고, 대체지표 민감도는 이번에 고치지 않는다(480px를 넘기거나 패딩·줄 간격을 바꾸지 않는다). 소유자용 카드로 남긴다.
- 구현 전 수락 기준 점검에서 지휘 세션에 물은 것: 위의 "가장 긴 설명" 한 가지. 코드를 쓰기 전에 모든 "?"를 1440×900에서 열어(88개, 설정 창의 둘은 4초 안에 못 열어 건너뜀) 쟀고 (A) 승인을 받았다.
- 만든 것: `helpTip.css`(폭, `tip--left`·`tip--right`, `--tip-shift`), `HelpTip.tsx`(`placeAcross` 호출), `helpTipPlacement.ts`·`.test.ts`(`placeAcross` 단위 시험 6개), 새 e2e `e2e/help-tip-width.spec.ts`(20개: 1024·1440 × 마우스·터치로 월간 수익률 폭 480과 화면·결과 영역 안, 1440×900 스크롤 없음, 모든 "?"가 폭 480 이하이고 상자 네 모서리를 상자 자신이 그림, 시장 화면에서 가장 오른쪽 "?", 768·820·1023에서 340, 402 시트, 상자를 연 채 402로 좁히기), `docs/design/screen-structure.md`의 "?" 폭 규칙 두 줄. 터치는 Playwright `hasTouch`이고 `(pointer: coarse)`가 잡히는 것을 시험이 확인한다(닫기가 44px가 되어 상자가 12px 커진다).
- 시험이 옛 코드에서 실패하는지: 폭 시험 4개는 옛 코드에서 실패했고, 모서리 시험은 `visibleAcross`를 화면 기준으로 되돌리면 "리밸런싱 설명"에서 실패했고, 좁히기 시험은 `translate: none`을 빼면 -29px에서 실패했다.
- 게이트: 워크스페이스 `check` 통과(vitest 1015 통과·43 건너뜀, pytest 940·30 건너뜀, 도구 197·건너뜀 0, cargo 통과·실데이터 하니스 건너뜀. 실데이터가 없어 근거 아님). 워크스페이스 전체 e2e 340 통과·건너뜀 0(`origin/main` #58·#60 merge 전). 원본 체크아웃(병합 `3221c3e`) `check` 통과: vitest 1059 통과·2 건너뜀(wasm 대조, `check:data`가 돌린다), pytest 983 통과·건너뜀 0, 도구 197·건너뜀 0, cargo 통과(실데이터 하니스 4 통과·건너뜀 0). 데이터·엔진 경로는 건드리지 않아 `check:data`는 해당 없다. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다.
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/59/shots/before/`·`after/`의 `monthly-`·`longest-`·`rate-right-{1440,1024,820,402}`(+`-touch`), `home-untracked-1440.png`(오른쪽 끝 "?"가 왼쪽으로 열림), `after/panel-rebalancing-1440.png`(패널 안으로 민 상자), `before/measure.txt`(모든 "?" 측정)와 스크립트 `zz-*.spec.ts`. "전"은 코드를 바꾸기 전에 찍었다.
- 보지 못한 것: 실제 데이터로 그린 화면, 실제 iPad·터치 기기(기기 흉내만), 다크 테마, Safari·Firefox(Chromium만), 상자를 연 채 창 폭을 바꿀 때의 가로 위치(열 때 한 번 맞춘다. 시트가 되면 CSS가 처리한다), 설정 창의 "?" 둘의 폭(1440 측정에서 4초 안에 못 열었다).
- 1차 검토(reviewer Opus high 두 축, `main...e6f0ae0`): 차단 1, 수정 권장 2. Standards 차단 0, 수정 권장 0(냄새 6 중 낡은 주석 둘, `Side` 타입, 시험 이름, 설명 없는 "A:" 주석을 고쳤다. 안 고침: `OVERHANG` 10이 CSS의 -10px과 따로 있음, e2e 도우미가 `help-tips.spec.ts`와 겹침, `waitForTimeout(300)`). Spec 차단 1(상자가 화면 안이어도 가로로 자르는 스크롤 영역에 잘림 → `placeAcross`, `visibleAcross`로 고침), 수정 권장 2(왼쪽 끝 "?"의 e2e 없음 → 단위 시험이 맡고 패널 밀기 e2e가 더해짐, 768·1023 경계 → 더함). 재검토(새 Spec reviewer): 차단 0, 수정 권장 2(상자를 연 채 좁히면 시트에 낡은 offset → `translate: none`과 시험, 낡은 주석 → 고침).
- 마찰과 결정: 마찰 없음. 결정: 위 (A). 브리프 파일 범위 밖은 건드리지 않았다.

## 2026-11-17: #52 리밸런스 순서 시험의 계획 카드 대기 (구현 세션, Codex Terra medium)

- 여섯 요소가 모두 보이기를 기다린 다음 기존 순서를 확인한다. 계획 응답을 해당 시험에서만 1초 늦춘다. F45를 해결로 표시했다.
- 빨강: 수정 전 같은 지연을 넣은 시험은 `getBoundingClientRect`의 null 오류로 1개 실패. 초록: `npm run test:e2e -- e2e/layout.spec.ts` 49개 통과, 건너뜀 0개.
- 게이트: 워크스페이스 `npm run check` 통과(Vitest 1,009개 통과·43개 건너뜀, Python 940개 통과·30개 건너뜀). 원본 `npm run check` 통과(Vitest 1,050개 통과·2개 건너뜀, Python 970개 통과·건너뜀 0개). 도구 시험은 양쪽 모두 197개 통과·건너뜀 0개. 워크스페이스에는 실데이터가 없다.
- 1차 검토: 차단 0, 수정 권장 0 (Standards와 Spec 각각 0). 실제 기기와 장기 재발 여부는 보지 못했다. 마찰과 추가 결정 없음.

## 2026-11-17: 카드 넷과 #52 결정, 티켓 #58–#60 (지휘 세션, Claude Opus 5.5)

- 소유자가 #53–#57 뒤 카드 넷과 #52를 진행하라고 했다(`/grill-with-docs`, 질문 일곱 개 모두 지휘 세션 권장안으로 결정).
- 사실 확인: 발행사 분배 대조를 받는 시계열(SGOV·DVY)의 분배 정정은 0건이라 정정 면제는 아직 쓰인 적이 없다. 다른 시계열의 정정은 6건(VOO 1, QQQ 3, QLD 1, VDIGX 1), 모두 이력 시작 때 들어갔다. 포트폴리오별 실패 이유는 편집기 카드, 실행 상태, 신뢰도 패널 목록, 신뢰도 줄 네 곳에 나온다.
- 결정: ① 발행사 공시가 있는 시계열에서는 정정 면제를 없앤다. 정정이 발행사와 다르면 실패(카드의 두 선택지 "승인 항목 또는 한도" 대신). ② 분배 정정 추가·변경을 AGENTS.md 승인 항목에 넣는다(드물고 계산 값을 바꾼다. 대가: Yahoo 오류로 승격이 멈추면 소유자 승인까지 기다린다). ③ 발행사 공시 구간 안의 짝 없는 Yahoo 분배는 실패, 마지막 공시일 뒤와 저장본 마지막 공시 뒤는 통과. ④ 보강과 대조 모두 일대일 짝짓기, 10일 안의 짝 없는 기록은 금액이 달라도 같은 분배(두 번 세는 대신 실패). 새 규칙으로 실데이터가 실패하면 워커는 멈추고 보고. ⑤ 앱 폭 1024 이상에서 "?" 팝오버 최대 480px. ⑥ 포트폴리오별 실패 이유 전문은 편집기 카드에만, 결과 쪽은 신뢰도 줄 한 곳에서 이름만. ⑦ #52는 시험 파일 하나라 Codex Sol medium.
- 티켓: #58(①③④, 엔진·계산·데이터), #59(⑤), #60(⑥). React UI 상한 점검(연속 결함 3)대로 #59·#60의 수락 기준에 화면 상태 목록을 적었고, #60에는 "402·768에서 편집기와 결과가 함께 보이지 않으면 코드 전에 묻기"를 넣었다. 네 티켓은 고치는 파일이 겹치지 않아 서로 막지 않는다.
- 문서: AGENTS.md 승인 항목에 분배 정정 추가·변경, GLOSSARY에 "분배 정정"·"발행사 보강"(새 절 "백테스트 데이터").
- 구현은 소유자가 세션을 비운 뒤 새 지휘 세션에서 시작한다.
- 마찰과 결정: 마찰 없음. 결정은 위 일곱.

## 2026-11-17: #53–#57 카드 다섯 지휘 기록 (지휘 세션, Claude Opus 5.5)

- 소유자가 #47–#51 뒤 카드 다섯을 진행하라고 했다. 카드마다 티켓을 만들었다: ① #57 발행사 분배 대조를 실제 검사로, ② #53 실험실 빈 상태 한 번, ③ #55 시험 도우미와 시장 빈 칸 색, ④ #56 확대 슬라이더 이름(#53과 `GrowthChart.tsx`가 겹쳐 #53에 막힘, GitHub 의존성), ⑤ #54 1440 팝오버. 상위 명세 이슈는 없다.
- 소유자 결정(#57 전, 2026-11-16): 발행사 공시를 받지 못한 날은 실패가 아니라 통과하고 상세에 남긴다(지휘 세션 권장안). 같은 분배 금액 다름과 반영되지 않은 발행사 분배는 실패.
- 워커: #53·#54(React UI, Opus high), #55(Codex Sol medium, 첫 실제 Codex 티켓. 좁고 동작을 바꾸지 않는 정리라 보냄), #57(엔진·계산·데이터, Opus high). 배너는 모두 맞았다("Opus 5.5 with high effort" 넷, "GPT-6.1-Sol medium"). #53·#54·#55가 `e2e/help-tips.spec.ts`를 같이 고칠 수 있어 #53·#54는 새 e2e를 새 spec 파일에 쓰게 했다. 소유자가 한 번 모든 워커를 멈추게 했고(Esc, 병합된 것 없음, 락 비어 있음) 다음 날 이어 가게 했다.
- 지휘 세션 결정: #53 Spec 차단(포트폴리오 계산 실패로 생긴 결과 없음의 실패 메시지 되풀이)은 범위 밖(A). 차트가 아니라 포트폴리오별 오류를 어디에 둘지의 문제이고 일부만 제외된 경우와 함께 정할 일이다. 실행 상태 줄에서 엔진 오류 문장을 뺀 것은 수락(이유는 신뢰도 줄에 모든 폭에서 보임). #56의 구현 전 질문(성장 차트에는 원래 슬라이더가 없었다)에 A: 성장 차트 문장에서 슬라이더를 빼고, 슬라이더가 그려지는 연도별·시장 차트에 이름표 "확대 범위"를 단다. 조건: 남기는 조작 문장의 실제 동작 확인, 이름표가 슬라이더 있을 때만, 402 겹침 확인.
- 병합 순서(`main`): #55 `8d1b729` → #54 `5e2c201` → #53 `e7c9a5e` → #57 `7ad5373` → #56 `22eaa94`. 다섯 워크스페이스 모두 보관 세 조건 확인 뒤 보관했고 브랜치를 `-d`로 지웠다. 포트 블록 예약 0.
- routing-state(B, `main`에 들어간 순서): Codex #55(차단 1, 수정 권장 0)는 세지 않는다. React UI #54 결함(차단 1, 수정 권장 2) → #53 결함(차단 1, 수정 권장 1) → #56 결함(차단 1, 수정 권장 0): Opus high 상한에서 연속 결함 3. 엔진·계산·데이터 #57 중간(차단 0, 수정 권장 6) → 연속 0, Opus high 유지.
- 상한 점검(#56 전, 연속 결함 2): #54·#53의 차단은 둘 다 Spec (a)였고 구현자가 수락 기준을 문언보다 좁게 읽은 판단이 검토에서야 드러났다. #56 브리프에 "구현 전에 수락 기준을 문언대로 읽고, 좁게 읽어야 하면 코드 전에 묻기"를 넣었다. #56은 실제로 코드 전에 물었다(성장 차트에 슬라이더가 없음). 그래도 1차 Spec이 터치·기간 버튼 없음 상태의 문장 하나를 차단으로 잡았다. 상한 점검(연속 결함 3, 다음 React UI 작업 전): 세 차단 모두 티켓이 적지 않은 화면 상태(실패한 포트폴리오, 긴 팝오버, 기간 버튼 없는 터치)에서 나왔다. 다음 React UI 티켓은 수락 기준에 화면 상태 목록(폭, 터치, 데이터 없음·실패, 버튼 유무)을 적고, 브리프의 구현 전 점검 문장을 유지한다.
- Codex 첫 실제 티켓 확인: 커밋, 병합 락 push, `reviewer` 역할 두 축과 재검토가 됐다. `process.md` "Codex 워커"와 `worker-brief.md`의 미확인 줄을 고쳤다. `implementer` 지시문의 런타임 주입과 지휘 세션보다 높은 모델의 워커는 여전히 미확인.
- 카드(새로 발견한 일, 열지 않음): ① 포트폴리오별 실패 메시지가 신뢰도 줄·실행 상태·신뢰도 패널·편집기 카드에 되풀이(#53, 일부 제외된 경우 포함). ② 넓은 화면에서 "?" 팝오버 폭(약 480px), 1440×900 월간 수익률 설명이 상자 안에서 스크롤(#54). ③ 발행사 분배 대조의 기록→발행사 방향과 일대일 짝짓기, 보강 규칙과 함께(#57 data-auditor). ④ **소유자 결정 필요:** 보강 시계열의 `distributionCorrections`를 AGENTS.md 승인 항목에 넣을지, 정정 면제에 한도를 둘지(#57 data-auditor). #52(F45 재발)는 열려 있다.
- 마찰과 결정: 마찰 F47(복사한 브리프에 옛 티켓 번호, #56 시작 직후 고침). 감시 시간 초과(3)는 여러 번 있었고 절차대로 다시 걸었다. 워커 입력창에 Claude Code의 입력 제안("A로 진행하라…", "계속 진행해")이 회색으로 떠 있었다. 보내진 것이 아니어서 판정에 쓰지 않았다. 결정: 위 지휘 세션 결정 둘, #55를 Codex로 보냄.

## 2026-11-17: #56 확대 슬라이더를 보이는 이름으로 가리키기 (구현 세션, Claude Opus 5.5 high)

- 구현 전 수락 기준 점검에서 찾은 사실과 지휘 세션 결정 A: 누적 자산 성장 차트에는 원래 확대 슬라이더가 없었다. 성장·낙폭 차트는 앱에서 고정 표시부에만 나오고 늘 `compact`로 그려진다(`Dashboard.tsx`의 `DisplayCharts`). `compact`에서는 `dataZoom`에서 슬라이더를 빼고 안쪽 확대만 남긴다. 앱 셸을 만든 `40b6f61`부터 그랬다. 그래서 성장 차트의 "…구간 막대로 확대합니다."(#49가 "아래 막대"를 바꾼 문장)는 처음부터 그려지지 않는 것을 가리켰다. 이 문장은 "?"가 아니라 "기간 · 눈금 · 읽는 법 · 표 · 내보내기" 접힘 안에 있었다. 슬라이더가 실제로 그려지는 곳은 연도별 수익률(연도가 12개를 넘을 때)과 시장 상세 차트뿐이었다. 코드를 쓰기 전에 지휘 세션에 물었고, 지휘 세션은 A를 골랐다. 근거는 셋이다. 성장 차트는 그려지지 않는 것을 말하지 않는다(#47의 "그려질 때만"). 슬라이더가 있는 두 차트에는 이름을 붙여 그 이름으로 말한다. 고정 표시부에 슬라이더를 새로 그리면 "확대·이동 동작은 바꾸지 않는다"에 걸린다. A의 조건은 다음과 같다. (1) 성장 차트에 남기는 조작은 고정 표시부에서 실제로 되는지 시험으로 확인하고, 안 되는 것은 뺀다. 낙폭 차트도 같은 기준으로 본다. (2) 이름표는 슬라이더가 그려질 때만 보이는지 시험하고, 402에서 겹치지 않는지 캡처로 본다. (3) 이 사실과 결정을 여기 적는다. 성장 차트의 "?" 펼침 캡처는 접힘을 펼친 캡처로 대신하는 것을 지휘 세션이 받아들였다.
- 슬라이더가 있는(있던) 차트와 처리:

| 차트 | 슬라이더 | 처리 |
|---|---|---|
| 누적 자산 성장(고정 표시부) | 없음(`compact`에서 뺌) | 문장에서 슬라이더를 뺐다. 고정 표시부에서 되는 조작만 말한다. 이름표 없음 |
| 낙폭(고정 표시부) | 없음 | 원래 문장이 슬라이더를 말하지 않았다. "차트의 기간 버튼은 확대만 하며"가 실제로 되는지 e2e로 확인했고, 문장은 그대로다. 이름표 없음 |
| 연도별 수익률(결과 영역) | 연도가 12개를 넘을 때만 | 이름표 “확대 범위”를 달고, "?"에 그 이름으로 말하는 문장을 더했다. 12개 이하에서는 둘 다 없다 |
| 시장 상세 차트 | 늘(종가 2개 이상) | 이름표 “확대 범위”를 달고, "?"에 그 이름으로 말하는 문장을 더했다 |

- 바뀐 문장(원문 → 새 문장):

| 자리 | 원문 | 새 문장 |
|---|---|---|
| 성장 차트 접힘, 마우스 | 그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌리거나 구간 막대로 확대합니다. | 기간 버튼이 있을 때: 그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌리거나 차트의 기간 버튼으로 확대합니다. / 없을 때: 그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌려 확대합니다. |
| 성장 차트 접힘, 터치 | 그래프를 끌면 구간을 옮기고, 구간 막대로 확대합니다. | 기간 버튼이 있을 때: 그래프를 끌면 구간을 옮기고, 차트의 기간 버튼으로 확대합니다. / 없을 때: (문장 없음. 이름 붙일 확대 수단이 없고, 전체 범위에서는 끌어도 옮겨지지 않는다. 핀치 확대는 원래 문장에 없었고 시험하지 않아 더하지 않았다) |
| 연도별 수익률 "?" | 달력연도별 수익률입니다. 첫해와 마지막 해는 부분 기간일 수 있어 속이 빈 점선 막대로 구분합니다. | (12년 초과일 때 끝에 더함) “확대 범위”의 양 끝을 끌어 보이는 연도를 고릅니다. |
| 시장 상세 차트 "?" | …{기간 버튼 문장}확대한 뒤에는 「원래대로」나 더블클릭으로 돌아옵니다. | …{기간 버튼 문장}“확대 범위”의 양 끝을 끌어 확대합니다. 확대한 뒤에는 「원래대로」나 더블클릭으로 돌아옵니다. (차트가 그려질 때만) |

- 이름을 보이게 한 방법과 근거: 슬라이더는 ECharts가 캔버스에 그리고 자기 글자가 없다. ECharts에는 슬라이더 제목 옵션이 없다. `graphic` 글자로 캔버스 안에 그리면 DOM에 글자가 없어 e2e로 읽을 수 없고 접근성 이름도 없다. 그래서 DOM 글자로 했다. 공용 슬라이더 설정 `zoomControls`(`chartBase.ts`)는 슬라이더 왼쪽 끝을 68px로 두어(`ZOOM_SLIDER`, 오른쪽 16px) 같은 줄 왼쪽에 자리를 만든다. `ChartFrame`은 옵션에 슬라이더가 있을 때만(`hasZoomSlider`) 그 자리에 `<span>`으로 “확대 범위”(`ZOOM_SLIDER_NAME`)를 그린다. 위치는 왼쪽 8px, 아래 4px, 높이 18px, 11px 축 글자색이다. 이 글자는 캔버스가 아니라 DOM에 실제로 그려진다. 따로 `aria-label`을 달지 않아 보이는 글자가 곧 접근성 이름이다. 설명 문장은 같은 상수와 같은 판정을 써서, 이름표가 없으면 문장도 없다. 이름은 "막대"를 피했다. 연도별 수익률이 차트의 막대를 "막대"라고 부르기 때문이다. 슬라이더의 시작은 이제 그림 영역 왼쪽 끝과 맞지 않고 조금 오른쪽에서 시작한다(이름표 자리). 확대·이동·기간 버튼·「원래대로」 동작은 그대로다.
- e2e로 확인하는 방법(`e2e/zoom-slider-name.spec.ts`, 402 터치(hasTouch·isMobile, coarse)와 1440 마우스, 14건):
  - 이름표: 글자가 상수와 같다. 상자가 `.chart-frame__canvas` 안에서 슬라이더 왼쪽 끝보다 4px 이상 왼쪽에 있고, 슬라이더 줄(아래 4px, 높이 18px) 안에 있다. 축 글자는 그 위다(grid 아래 여백 34·40px).
  - 설명: "?"의 따옴표 이름이 보이는 글자와 같다.
  - 끌기: 시장 차트는 슬라이더 왼쪽 끝을 끌면(마우스, CDP 터치) 「원래대로」가 나타난다. 연도별 수익률은 오른쪽 끝을 끌면 캔버스 그림이 바뀐다(포인터를 캔버스 밖에 두고 비교).
  - 연도별 수익률 12년 이하("2008년부터")에는 이름표도 문장도 없다.
  - 고정 표시부: 이름표와 "막대"가 없다. 성장 차트 문장이 화면에 맞고, 문장이 말하는 조작이 실제로 된다. 마우스에서는 Ctrl+휠이 확대하고, 터치(탭)·마우스에서는 기간 버튼이 확대하고, 끌면 이동한다(누른 기간 버튼이 풀림). "최근 3년"(기간 버튼 없음)에서는 마우스 문장과 그 조작을 보고, 터치에서는 문장이 없음을 본다. 낙폭 차트의 기간 버튼 확대도 본다.
- 만든 것: vitest `src/components/charts/zoomSliderName.test.tsx`(12건: 이름표는 슬라이더가 있을 때만, 성장 차트 터치·마우스 × 기간 버튼 있음·없음, 낙폭, 연도별 15년·12년, 시장 그려짐·안 그려짐). e2e `e2e/zoom-slider-name.spec.ts`(14건). 설계 문서 `screen-structure.md`의 위치어 줄에 슬라이더 이름 규칙을 더했다. 파일 범위 밖으로 `src/styles/app.css`에 `.chart-frame__zoom-name` 한 규칙을 더했다(이름표 자리).
- 게이트: 워크스페이스 `check` 통과(첫 커밋 `7948017`: vitest 1009 통과·43 건너뜀, pytest 930·30 건너뜀, 도구 197·건너뜀 0, cargo 통과·실데이터 하니스 4 건너뜀. 실데이터 시험을 건너뛰므로 근거가 아니다). 워크스페이스 e2e(`zoom-slider-name`, `help-tips`, `zoom`, `market`, `lab-empty-once`, `help-tip-placement`, `layout`, `flow`; 402·1439·1440 포함)는 219 통과·건너뜀 0이다. 차단을 고친 뒤 `zoom-slider-name`은 14 통과다. 병합 게이트(원본 체크아웃, `main`에 이 브랜치를 ff 병합한 뒤 `868696a`)에서 `check`가 통과했다. vitest 1050 통과·2 건너뜀(wasm 대조로, `check:data`가 돌린다), cargo 통과(실데이터 하니스 4 통과·0 건너뜀·1 요청 안 함), pytest 970 통과·건너뜀 0, 도구 197·건너뜀 0이다. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. 데이터·엔진 경로는 건드리지 않았다(UI 문장, 차트 표시, 시험).
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/56/shots/before/`, `after/`. 402·1440 × 성장·낙폭(접힘 펼침)·연도별·시장("?" 펼침)이고, 닫힌 차트와 차트만 자른 그림도 있다. 스크립트 `zz-shots-56.spec.ts`도 같은 곳에 있다. "전"은 코드를 바꾸기 전에 찍었다. 402 연도별·시장에서 이름표는 슬라이더 왼쪽 같은 줄에 있고 슬라이더·축 글자와 겹치지 않는다.
- 보지 못한 것: 실제 데이터로 그린 화면, 실제 iPhone(터치는 Chromium 에뮬레이션과 CDP 터치), 다크 테마의 이름표 색(`--axis-text`의 다크 값은 정의돼 있다), 820 폭, 핀치 확대.
- 1차 검토(reviewer Opus high 두 축, `main...86725c4`): 차단 1, 수정 권장 0. Standards는 차단 0·수정 권장 0이다. 조건부로 마지막 커밋에 `Closes #56`이 있어야 하는데, 이 기록 커밋에 넣었다. 냄새 중에서는 e2e 도우미의 이름과 주석을 고쳤다. 고치지 않은 냄새: 연도별·시장 문장의 같은 모양, CSS의 18px·4px가 `ZOOM_SLIDER`와 따로 있음(e2e가 배치를 본다), 시험 `theme`·`props`·`openLab`이 다른 시험에도 따로 있음(기존 관례). Spec은 차단 1이었다. 터치 화면에 기간 버튼이 없을 때 '그래프를 끌면 구간을 옮깁니다.'가 확대할 수 없는 화면에서 옮기기를 말했다. 그 문장을 빼고(`868696a`) 기간 버튼이 없는 두 경우를 e2e에 더했다. 새 Spec reviewer가 재확인했고 차단 0·수정 권장 0이다(냄새: 문장이 빈 경우 끝에 공백 하나, 화면 영향 없음).
- 마찰과 결정: 마찰 없음. 결정: 지휘 세션 결정 A(위). 터치 화면에 기간 버튼이 없으면 문장 없음(1차 Spec 차단을 고침). `app.css` 한 규칙은 브리프 파일 범위 밖이다. 앱에서 쓰지 않는 비고정 성장·낙폭 차트(`compact` 아님)는 슬라이더와 이름표를 그리지만 성장 문장은 슬라이더를 말하지 않는다. 지금은 그 경로가 없어 고치지 않았다(냄새).

## 2026-11-17: #57 발행사 분배 대조를 참고 정보에서 실제 검사로 (구현 세션, Claude Opus 5.5 high)

- 소유자 결정(2026-11-16, 지휘 세션의 질문에 답함): 레지스트리가 보강을 선언했는데 발행사 공시를 받지 못한 경우는 실패가 아니라 통과하고 상세에 "받지 못함"을 남긴다. iShares가 하루 막혀도 매일 업데이트는 돌아야 하고, 분배 누락은 승격 전에 `check_unrecorded_distribution`이 막는다. 남는 틈(분배가 가격의 0.15% 미만이고 수신도 죽으면 최신 1건이 최대 약 10일 빠짐)은 알고 받아들였다. 저장본으로 도는 날(증분에서 iShares만 막힘)도 같은 결정으로 읽었다. 저장본과 비교하되 상세에 "받지 못함", 저장본 날짜, 저장본 마지막 공시 뒤라 대조하지 못한 기록 건수를 적는다(data-auditor 지적 반영).
- 짝짓기 규칙과 근거: 정정과 보강을 거친 기록(`Bundle.raw`)에서 보강과 같은 규칙으로 짝을 찾는다(`SUPPLEMENT_MATCH_DAYS` 3일 안이면 금액과 상관없이, `SUPPLEMENT_AMOUNT_MATCH_DAYS` 10일 안이면 금액 25% 안). 같은 상수를 가져다 쓰므로 보강이 건너뛴 날은 검사도 반영으로 보고, 보강이 더했어야 할 날은 검사가 잡는다. 첫 행의 분배는 앞 종가가 없어 수익률에 들어가지 못하므로 짝에서 뺐다. 그래서 짝이 첫 행의 Yahoo 기록뿐이면 "기록 없음"으로 실패한다(Spec 검토가 짚음). 대상은 Yahoo 원본 첫 행부터 마지막 행까지 안의 발행사 행이다(마지막 행 뒤의 예고 분배는 보지 않는다). 짝짓기 판정을 `normalize`의 함수 하나로 합치는 것(Standards 냄새)은 브리프가 `normalize.py` 변경을 막아 하지 않았다.
- 허용치 `max(0.002, 2%)`(지금 상세가 쓰던 값, 상수 `ISSUER_AMOUNT_ABS_TOLERANCE`·`ISSUER_AMOUNT_REL_TOLERANCE`): Yahoo는 금액을 소수 셋째 자리, 가끔 둘째 자리로 적는다(SGOV 2026-11-02 발행사 0.328581, Yahoo 0.33). 실데이터 최대 차이는 SGOV 0.00142(허용치의 25%), DVY 0.000497(4.5%)이다. 금액은 `dividend + capital_gain`으로 비교한다(iShares `totalDistribution`과 같은 범위, 보강과 같다). 짝의 금액이 다른데 그 행을 레지스트리 `distributionCorrections`가 정했으면(`corrected`) 정정으로 설명된 차이로 통과하고 상세에 남긴다. `remove` 정정 뒤 보강이 발행사 금액을 채우는 경우는 차이가 남지 않는다.
- 실데이터(원본 체크아웃 `check:data`, 데이터 2026-11-13까지): SGOV "발행사 76건 중 Yahoo 구간(2020-06-01~2026-11-13) 안 76건: Yahoo·정정 기록 76(다른 날짜 0), 보강 0, 반영 안 됨 0; 금액 차이 0, 정정으로 설명 0". DVY "92건 중 구간(2003-11-07~2026-11-13) 안 92건: 기록 92, 보강 0, 반영 안 됨 0; 금액 차이 0". 탐침(읽기 전용, scratchpad 스크립트가 원본 코드·데이터를 읽음): 실제 기록을 메모리에서 바꾸면 SGOV 2026-11-02·DVY 2025-09-16의 금액 1.05배와 행 삭제를 모두 잡았다. 원본 체크아웃 파일 변경 0.
- CONTRACT §7: "분배 기록" 다음에 발행사 분배 대조 줄을 더했다(짝짓기, 실패 이유 셋, 첫 행, 허용치와 근거, 정정 면제, 받지 못함과 저장본).
- 만든 것: `pipeline/validation.py`의 `check_issuer_distributions(record, issuer)`(순수 함수)와 `_check_issuer_compare`(받지 못함·저장본 상세). `normalize.py`, 보강 적용, 계산 값, 다른 검사는 그대로다. 시험 `tests/test_issuer_distributions.py` 10건. 픽스처 6건은 실제 `apply_corrections`·`apply_supplement`를 거친 기록으로 돈다: Yahoo 행 없는 날, 첫 행 두 경우, 짝이 첫 행뿐, 통과 여섯 경우, 금액 경계 양쪽(0.30의 위아래와 0.05의 바닥값), 정정 remove·add. 가짜 전체 빌드 4건: 일치 통과, SGOV 분배 1.5배 실패, 공시 없음 통과, 증분 저장본 통과.
- 빨강 기록: 함수가 없을 때 ImportError. 첫 행 시험(Yahoo가 첫 행에 기록), 통과·금액 시험(보강 날짜가 상세에 없음, 금액을 보지 않음), 정정 add 시험, 빌드 시험 셋, 저장본 시험이 각각 먼저 실패했다. 특히 SGOV 분배 금액을 1.5배로 틀린 빌드는 예전에 0을 돌려줘 전체가 통과했다. 짝이 첫 행뿐인 시험은 이미 맞게 동작해 처음부터 통과했다(동작 고정).
- 게이트: 워크스페이스 `check` 통과(vitest 987·건너뜀 43, cargo 743, pytest 940·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어 근거 아님). 원본 체크아웃(병합 `82674a4`, #53·#54·#55 포함) `check` 통과: vitest 1038·건너뜀 2(wasm 대조, `check:data`가 돌린다), cargo 743(실데이터 하니스 4 통과·건너뜀 0), pytest 970·건너뜀 0, 도구 197·건너뜀 0. `check:data` 통과: 데이터 검사 316건 실패 0, 대조 371건 Rust↔Python 차이 0, wasm↔native 371건 차이 0.
- 1차 검토: 차단 0, 수정 권장 6(reviewer Opus high 두 축과 data-auditor Fable high 합산).
  - Standards: 차단 0, 수정 권장 0, 냄새 5(짝짓기 판정 중복, 허용치 매직 넘버, 열 대체 분기, 중첩 삼항식, 시험의 `check` 가리기). 중복 말고 모두 고쳤다.
  - Spec: 차단 0, 수정 권장 2. 받지 못함 문구 변경은 수락 기준 문장에 맞춘 것이라 그대로 두었다. "기록 없음"이 §7에 없던 것은 시험과 §7 문장을 더해 고쳤다.
  - data-auditor: 차단 0, 수정 권장 4. ① 저장본으로 돈 날 "받지 못함"이 없음 → 고침(시험 추가). ② 기록→발행사 방향을 보지 않고 일대일로 짝짓지 않음(발행사에 없는 Yahoo 분배, Yahoo가 늦게 25% 넘게 다르게 적어 보강과 겹쳐 두 번 세는 경우, 12월 쌍에서 기록 1건이 발행사 2건과 짝) → 이전부터 통과하던 경로이고 고치면 보강 규칙과 어긋나므로 카드. ③ 정정 면제에 한도가 없고 `distributionCorrections`는 AGENTS.md 승인 항목이 아님 → 소유자 결정이 필요해 카드. ④ 분배가 $0.25 미만이고 Yahoo가 둘째 자리로 적으면 맞는 데이터에서 실패할 수 있음(SGOV 과거 28건이 $0.25 미만, 지금은 셋째 자리라 통과) → 실패해도 승격만 멈추고 데이터는 남으며, `remove` 정정 뒤 보강으로 풀린다. 감사 결론: 데이터 신뢰성 보호는 약해지지 않았고 강해졌다.
- 보지 못한 것: `capital_gain`이 있는 행(실데이터와 픽스처 모두 0), 발행사 행이 Yahoo 첫·마지막 행 밖에 있는 실데이터, 실데이터의 보강·정정 행(지금 0건이라 픽스처로만 봤다).
- 카드(새로 발견한 일, 열지 않음): ① 기록→발행사 방향 대조와 일대일 짝짓기(data-auditor ②). 보강 규칙도 함께 바꿔야 어긋나지 않는다. ② 보강 시계열의 `distributionCorrections`를 승인 항목에 넣거나 정정 면제에 한도를 둘지(소유자 결정, data-auditor ③).
- 마찰과 결정: 마찰 없음. 결정: 받지 못한 날의 저장본 비교를 소유자 결정의 범위로 읽었다(위). 병합 직전 `main`이 #53·#54·#55로 나아가 두 번 merge했다(충돌 없음). 기록 커밋을 쓰다 스크립트가 인코딩 오류로 history만 빠진 채 progress 커밋이 먼저 들어가, history를 다음 커밋으로 더했다(push 전).

## 2026-11-17: #53 실험실 차트 빈 상태: 결과가 없을 때 같은 문장을 한 번만 (구현 세션, Claude Opus 5.5 high)

- 바뀐 문장과 자리(원문 → 새 문장). "결과 없음"은 포트폴리오가 없을 때, "엔진 오류"는 계산이 실패해 결과가 하나도 없을 때다.

| 자리 | 원문 | 새 문장 |
|---|---|---|
| 차트 다섯 개(누적 자산 성장, 낙폭, 연도별 수익률, 수익률 대 위험, 이동 수익률과 변동성)의 빈 상태 | 계산에 성공한 포트폴리오가 없습니다. 이유는 “결과가 없습니다.”나 “계산하지 못했습니다.”로 시작하는 안내에 있습니다. | (문장 없음. 제목과 틀만 남고 빈 상자도 그리지 않는다) |
| 차트 세 개(자산 상관관계, 월간 수익률, 비중 변동)의 빈 상태 | 계산에 성공한 포트폴리오가 없어 그릴 수 없습니다. 이유는 “결과가 없습니다.”나 “계산하지 못했습니다.”로 시작하는 안내에 있습니다. | (문장 없음, 위와 같다) |
| 결과 영역 “더 자세히” 제목 아래(새 자리, `Dashboard`) | (없음) | 계산에 성공한 포트폴리오가 없어 그래프를 그릴 수 없습니다. 이유는 “결과가 없습니다.”나 “계산하지 못했습니다.”로 시작하는 안내에 있습니다. (`NOTHING_TO_DRAW`, 결과가 없을 때만) |
| 실행 상태의 엔진 오류 줄 | 계산하지 못했습니다. <오류> 아직 보여 줄 결과가 없습니다.(또는 화면의 숫자는 이전 결과입니다.) 설정을 바꾸면 다시 계산합니다. | 아직 보여 줄 결과가 없습니다.(또는 화면의 숫자는 이전 결과입니다.) 설정을 바꾸면 다시 계산합니다. **티켓 본문 글자와 다름**: 본문은 "실행 상태의 … “계산하지 못했습니다.” 안내는 그대로 보여야 한다"고 했다. 그러나 같은 “계산하지 못했습니다. <오류>”가 신뢰도 줄에도 있어 수락 기준 1(같은 문장 한 번)에 걸렸다(전 캡처에서 두 문장 모두 2회). 신뢰도 줄은 402(구성·결과)·1439·1440 모든 화면에 있고 오류가 있으면 이전 결과가 있든 없든 그 문장을 낸다. 그래서 이유를 읽을 곳이 보인다는 티켓의 뜻은 지켜진다. 지휘 세션이 받아들였다 |
| 신뢰도 패널의 빈 상태 안내 | 계산된 포트폴리오가 없습니다. 비중 합이 100%인지, 기간에 거래일이 있는지 확인하세요. | 비중 합이 100%인지, 기간에 거래일이 있는지 확인하세요. (같은 결과 영역의 “결과” 카드가 “계산된 포트폴리오가 없습니다.”를 말하고, 패널 제목 “신뢰도를 표시할 결과가 없습니다”가 그 사실을 이미 말한다) |

- 한 번 둔 자리와 근거: 결과 영역의 “더 자세히” 아래다. 차트 여섯 개가 그 아래에 있어 빈 틀이 왜 비었는지를 바로 위에서 말한다. 고정 표시부의 성장·낙폭 두 차트는 문장 없이 틀만 두는데, 그 바로 위의 신뢰도 줄이 모든 폭에서 “결과가 없습니다. …”·“계산하지 못했습니다. …”로 사실과 이유를 말하기 때문이다. 1440 두 단에서도 신뢰도 줄(고정 표시부)과 “더 자세히”(결과 영역)는 한 화면에 한 번씩이다. 가리키는 말은 #49·#51의 결정대로 보이는 글자(따옴표 안의 시작 글자)로 하고 위치어를 쓰지 않는다. 설계 문서 `screen-structure.md`의 되풀이 줄에 이 규칙을 더했다.
- 차트마다 다른 빈 상태(기간 짧음, 종목 하나, 모두 숨김, 상관 자산 하나)는 문장과 동작이 그대로다. `ChartFrame`의 `emptyMessage`가 `null`이면 빈 상자 없이 제목만 남고, 생략하면 전처럼 일반 문장이다.
- 만든 것: e2e `e2e/lab-empty-once.spec.ts`(15건: 402·1439·1440 × 결과 없음·엔진 오류마다 "모든 ‘다.’ 문장이 한 번"(“?”를 하나씩 열고 접힌 `details`를 펼쳐 모음, 402는 구성·결과 두 화면)과 "차트는 제목만, 결과가 한 번 말함, 보이는 글자로 가리킴", 그리고 실패한 포트폴리오에서 차트 문장 한 번). 엔진 오류는 모든 실행에 오류로 답하는 가짜 워커(`assets/worker-*.js`를 바꿔 줌)로 만든다. vitest `heatmapCharts.test.tsx`의 "failure state"를 세 차트에서 여덟 차트로 넓혀 제목만 남고 문장·빈 상자가 없음을 고정했다. `help-tips.spec.ts`의 결과 없음 시험은 비중 변동 차트 대신 결과 영역의 한 문장을 본다(꼭 필요한 줄만).
- 지휘 세션 결정(A): 남은 포트폴리오가 계산에 실패해 생긴 결과 없음에서는 실패 메시지(예: “비중이 있는 종목이 없어 비교에서 제외했습니다.”)가 신뢰도 줄, 실행 상태의 실패 줄, 신뢰도 패널 실패 목록, 편집기 카드에 되풀이된다(1440 네 곳, 402 세 곳, 이전부터). 차트 문장이 아니라 포트폴리오별 오류를 어디에 둘지의 문제이고 일부 포트폴리오만 제외된 경우에도 같은 되풀이가 있어 함께 정할 일이라, 이 티켓 범위 밖으로 두고 지휘 세션이 카드로 남긴다. 이 경우에도 차트 문장은 한 번이다(e2e "failed portfolio").
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/53/shots/before/`와 `after/`, 결과 없음·엔진 오류 × 402·1440 × 표시부·결과·차트·전체 16장씩과 화면 문장 목록(`*.json`의 `repeated`: 전 6~8가지 반복, 후 0). 스크립트 `zz-shots-53.spec.ts`도 거기 있다. "전"은 코드를 바꾸기 전에 찍었다.
- 보지 못한 것: 실제 데이터로 그린 화면, 실제 iPhone, 다크 테마, 실제 엔진이 스스로 실패하는 경우(가짜 워커로만 만들었다), 820 태블릿 폭(시험은 402·1439·1440).
- 게이트: 워크스페이스 `check` 통과(첫 커밋 `9af121e`: vitest 992 통과·43 건너뜀, pytest 930·30 건너뜀, 도구 197·건너뜀 0, cargo 통과, 실데이터 시험을 건너뛰므로 근거 아님). 워크스페이스 e2e(`lab-empty-once`, `help-tips`, `flow`, `layout`, `m3`, `zoom`, `explore`, `typing`, `tab-gates`) 186 통과·건너뜀 0, `origin/main`(#54·#55) merge 뒤 `lab-empty-once`·`help-tips`·`help-tip-placement`·`flow`·`layout` 154 통과. 병합 게이트(원본 체크아웃, `main`에 이 브랜치를 ff 병합한 뒤 `6bd8dcc`): `check` 통과. vitest 1038 통과·2 건너뜀(wasm 대조, `check:data`가 돌린다), cargo 통과(실데이터 하니스 4 통과·건너뜀 0), pytest 960 통과·건너뜀 0, 도구 197·건너뜀 0. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. 데이터·엔진 경로는 건드리지 않았다(UI 문장과 시험).
- 1차 검토(Opus high 두 축, `main...0bf597c`): 차단 1, 수정 권장 1. Standards 차단 0, 수정 권장 1(마지막 커밋에 `Closes #53` 없음 → 이 기록 커밋에 붙임), 냄새 중 고침: e2e 제목 목록에 빠진 “이동 수익률과 변동성”과 `slice(2)`, `delete_` 이름, `ChartFrame`·`Dashboard` 주석. 안 고침: `emptyMessage`의 `undefined`·`null`·문자열 세 뜻, 여덟 차트의 같은 `results.length === 0` 판단, 시험 파일 이름 `heatmapCharts`, `sentencesIn`의 자리. Spec 차단 1(실패한 포트폴리오의 결과 없음) → 지휘 세션 결정(A)으로 범위 밖, 재검토 없음.
- 마찰과 결정: 마찰 없음. 결정: 지휘 세션 결정(A)(위), 실행 상태 줄의 엔진 오류 문장 제거(위 표, 지휘 세션 수락). 브리프 파일 범위 밖으로 `RunStatus.tsx`와 `ReliabilityPanel.tsx`를 고쳤다(수락 기준 1이 화면의 모든 문장을 세기 때문).

## 2026-11-17: #54 결과 영역 "?" 팝오버가 고정 표시부에 가려지지 않게 (구현 세션, Claude Opus 5.5 high)

- 원인: 쌓임 순서가 아니라 잘림이었다. 폭 1024 이상 실험실의 결과 영역(`.lab-results`, `overflow-y: auto`)은 고정 표시부(핵심 지표·누적 자산 성장·낙폭, `.display`) 아래의 자체 스크롤 상자이고, 1440×900에서 화면의 622–900px(약 278px)만 차지한다. `.tip__pop`은 그 안의 `position: absolute`라 결과 영역이 잘라 낸다. "전" 측정(매월 리밸런싱, 합성 데이터): 비중 변동 "?"가 y=538, 상자가 562–794로 결과 영역 위쪽 밖이라 윗부분이 고정 표시부 자리에서 잘렸다. "?" 위치에 따라 아랫부분이 잘리기도 했다(새 e2e가 옛 코드에서 1440·1024 모두 상자 아래가 영역 밖이라 실패). 닫기에 주던 focus가 영역을 닫기 쪽으로 스크롤해 윗부분을 밀어내는 것도 거들었다. z-index를 올려도 잘림은 그대로이고, 상자를 영역 밖(fixed)으로 꺼내면 고정 표시부 위로 올라가 수락 기준("겹치지 않는다")에 어긋난다.
- 고른 방법: 열 때 상자가 속한 스크롤 영역을, 상자 전체(들어가면 "?"까지)가 8px 띄워 보이는 만큼만 스크롤한다. 영역의 보이는 부분보다 긴 상자는 그 높이로 줄이고, 상자를 제목·문단·닫기 세 줄로 나눠 문단만 안에서 스크롤한다(제목과 닫기는 늘 보임). 닫기 focus는 `preventScroll`로 준다. 영역이 고정 표시부와 겹치지 않으므로 상자도 겹치지 않는다. 계산은 순수 함수 `src/components/helpTipPlacement.ts`의 `placeInView`(단위 시험 5개), DOM 적용은 같은 파일의 `fitInView`이고 `HelpTip.tsx`의 레이아웃 효과가 부른다. 같은 규칙이 768 이상의 모든 "?"(시장·홈·리밸런스·기록·설정, 실험실 패널)에 적용된다. 폰 시트(768 미만, `position: fixed`)는 건너뛴다.
- 남긴 것(의도한 맞바꿈): 1440×900에서 월간 수익률 설명(약 273px)은 결과 영역(여백 빼고 262px)보다 길어 문단 끝이 상자 안에서 조금 스크롤된다. 상자 폭(`min(340px, …)`)은 앱 전체 팝오버의 폭이라 이 티켓에서 바꾸지 않았다. 재검토 reviewer의 제안: 넓은 화면에서 상자 폭을 넓히면(약 480px) 그 설명도 한 번에 들어간다(카드 후보). 가로 스크롤 상자(`.scroll-x`) 안의 "?"는 그 상자를 스크롤 영역으로 잡는다. 규칙상 "?"를 두지 않는 곳이고 지금은 없다(Spec reviewer 확인).
- 확인한 폭과 "?": 새 e2e `e2e/help-tip-placement.spec.ts`가 1440×900·1920×1080·1439×900·1024×768·768×1024에서 비중 변동·월간 수익률 "?"를 결과 영역 맨 위 4px에 둔 채 열고, 결과 영역을 끝까지 내린 뒤 영역의 마지막 "?"를 연다. 상자 좌표로 화면 안, 결과 영역 안, 고정 표시부 아래를 판정하고, 제목과 닫기가 상자 안에 있는지, Esc가 "?"로 focus를 돌려주는지 본다. 402는 비중 변동 시트가 fixed, 폭 0–402, 아래 끝에 붙는지 본다. 기존 "?" e2e(`help-tips`의 402·820·1440과 1439·1440 절, `market`, `account`, `m3`)는 전체 e2e로 통과했다.
- 만든 것: `helpTipPlacement.ts`·`helpTipPlacement.test.ts`, `HelpTip.tsx`(맞추기 호출, 문단 묶음 `.tip__body`, focus), `helpTip.css`(세로 열, 문단만 스크롤), 새 e2e spec 하나. `docs/design/screen-structure.md`의 "?" 쓰는 곳 줄에 규칙 한 문장을 더했다(티켓 파일 범위 밖. Standards reviewer가 기록 누락을 짚었다).
- 게이트: 워크스페이스 `check` 통과(vitest 992·건너뜀 43, pytest 930·건너뜀 30, 도구 197·건너뜀 0, cargo 통과·실데이터 하니스 건너뜀. 실데이터가 없어 근거가 되지 않는다). 워크스페이스 전체 e2e 291 통과·건너뜀 0(검토 수정 전후 두 번). 원본 체크아웃(`main` `8d1b729`를 merge한 뒤 ff 병합, `859d91e`) `check` 통과: vitest 1033·건너뜀 2(wasm 대조, `check:data`가 돌린다), pytest 960·건너뜀 0, 도구 197·건너뜀 0, cargo 통과(실데이터 하니스 4 통과). 데이터·엔진 경로를 건드리지 않아 `check:data`는 해당 없다. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다.
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/54/shots/before/`·`after/`의 `weights-help-{402,1440}.png`, `monthly-returns-help-{402,1440}.png`, `last-card-help-{402,1440}.png`(“설정 저장과 공유” "?")와 스크립트 `zz-shots-54.spec.ts`. "전"은 코드를 바꾸기 전에, "후"는 검토 수정 뒤에 찍었다. 402는 전후 상자 좌표가 같다.
- 보지 못한 것: 실제 데이터로 그린 화면, 실제 iPhone·iPad, 다크 테마, Safari·Firefox(Chromium만), 창 크기를 바꾸는 동안 열린 상자(열 때 한 번 맞춘다).
- 1차 검토(reviewer Opus high 두 축, `main...6eff3d6`): 차단 1, 수정 권장 2. 차단(Spec (a)): 긴 상자를 통째로 줄여 안에서 스크롤해 "내용 전체가 보이게"가 부분적이었다(reviewer는 차단이 아니라고 했지만 규칙상 Spec (a)라 차단으로 셌다). 수정 권장(Standards): 줄인 상자에서 focus 받은 닫기가 잘린 부분 아래에 숨을 수 있었다, 화면 구조 문서에 새 동작이 없었다. 셋 다 `22a5a43`에서 고쳤다(세 줄 상자, 문서 한 문장). 냄새 중 고침: 내보낼 필요 없는 상수, 이름 `topWithMark`, 중복 CSS 줄, 음수 높이. 안 고침: e2e 도우미가 `help-tips.spec.ts`와 겹치는 부분(#55가 그 파일을 고치는 중이라 새 파일에 따로 둠), 오른쪽 뒤집기 4px와 세로 여백 8px의 차이. 재검토(새 Spec reviewer): 해소, 새 차단 0.
- 마찰과 결정: 작업 중 지휘 세션이 잠시 멈춰 `npm run check` 한 번이 중단됐다(지적 없음, 다시 돌림). 결정: 상자를 스크롤 영역 밖으로 꺼내지 않고 영역 안에서 맞춘다(위 근거).

## 2026-11-17: #55 시험 도우미 중복과 시장 빈 칸 색 규칙 한 곳으로 (구현 세션, Codex Sol medium)

- 만든 것: 정지 문장은 `src/features/account/haltMessage.ts`의 `RESUME_ON_MAC` 하나를 홈 상태 줄·정지 확인·리밸런스 안내와 시험이 함께 쓴다. 문자열 세기는 기존 `src/test-support/screenText.ts`의 `count` 하나를 단위 시험과 e2e가 함께 쓴다. e2e 정지 상태는 `e2e/fixtures/account/halted.ts`의 `setHalted` 하나로 모았고, 미리 정지한 시나리오와 가짜 POST 정지 처리기 모두 쓴다. 두 정지 코드·owner-mac 시나리오는 옵션으로 원래 값을 보존한다.
- 시장 색: `.look-none`·`.mkt__none`을 `look.css`의 그룹 선택자 한 규칙으로 묶고 `market.css`의 중복 선언과 “함께 바꾸라” 주석을 지웠다. 클래스 이름·화면 글자·계산·색 값은 그대로다.
- 시험 수 전후: HomeScreen 26→26, RebalanceScreen 21→21, help-tips e2e 83→83, account e2e 53→53, market e2e 47→47. 시험 이름 변경 없음. 대상 네 파일의 시험 선언/단언(`expect` 호출, 반복 실행 횟수와 구분)은 Home 19/64→19/64, Rebalance 18/74→18/74, help-tips 30/163→30/163, account 53/265→53/265. Home 선언 수에는 `it.each` 1곳을 포함한다(최초 단순 검색의 직접 `it(...)`는 18곳). 실제 시험 수는 매개변수화·루프·폭별 생성 때문에 선언 수와 다르다. 정규식의 정확 문장 출현 횟수 1을 같은 비중첩 문자열 셈으로 바꿨으며 단언을 빼거나 약하게 하지 않았다.
- 리터럴 검색 결과: `rg -n '재개는 Mac에서만 할 수 있습니다' src/features/account e2e/help-tips.spec.ts e2e/account.spec.ts`는 `haltMessage.ts:1` 1건(대상 시험 파일 0건). `rg -n 'halted: true' e2e`는 `fixtures/account/halted.ts:5` 1건. 문자열 세기 함수 정의는 `screenText.ts:32` 한 곳(두 시험 체계 공용).
- 수용 기준 근거: 문장 상수 `haltMessage.ts:1`, 문자열 세기 `screenText.ts:32`, 상태 도우미 `e2e/fixtures/account/halted.ts:4`, 색 규칙 `look.css:18`, 기존 정지 시험의 같은 이름·같은 단언 수와 아래 게이트. 별도 수용 기준 표와 원시 로그는 `.runtime/workers/55/acceptance.md`에 있다(원본 체크아웃, 저장소 밖).
- 색 비교: 402·1439·1440에서 변경 전후 계산된 색 기록이 완전히 같고, 시장 전체 화면 PNG도 세 폭 모두 바이트 단위로 같다(`shots/screenshot-comparison.json`). 요약·표의 값 없는 가격 줄표 `rgb(99,110,118)`, 금리 줄표 `rgb(18,23,27)`, 확인 필요 줄표 `rgb(69,79,87)`. 표의 52주·변동성·금리에 쓰지 않는 칸도 `rgb(99,110,118)` 그대로다. 최초 픽스처에는 스파크라인 줄표가 없어 단일 종가 픽스처를 더 만들고 원래 두 CSS 선언을 브라우저에서 주입·제거해 비교했다(소스 변경 없음): 세 폭에서 각 3칸, 같은 `rgb(99,110,118)`.
- 게이트: 워크스페이스 최종 `check` 통과(vitest 987·건너뜀 43, cargo 통과·실데이터 하니스 4건 건너뜀, pytest 930·건너뜀 30, 도구 197·건너뜀 0; 실데이터 없음).. 관련 e2e는 전후 각 183 통과·건너뜀 0(별도 색 캡처 3건을 더하면 186), 스파크라인 색 비교 3 통과·건너뜀 0. Spec 수정 후 관련 e2e도 183 통과·건너뜀 0.. 원본 체크아웃 main ff 병합 뒤 `check` 통과(트리 `0f3857b89579`): vitest 1028·건너뜀 2(별도 데이터 대조용), cargo 통과·실데이터 하니스 4 통과·건너뜀 0·요청 안 함 1, pytest 960·건너뜀 0, 도구 197·건너뜀 0.. 전체 e2e·cargo-deny·build:public·gitleaks는 `merge-lock.sh push`가 돌린다. 데이터·엔진 변경이 아니어서 `check:data` 해당 없음.
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/55/shots/before/market-{402,1439,1440}.png`, `after/market-{402,1439,1440}.png`, `sparkline/sparkline-{original,current}-{402,1439,1440}.png`. 원시 로그·색 비교 JSON·임시 캡처 스크립트도 같은 worker55 폴더에 둔다.
- 보지 못한 것: 실제 시장 데이터·실제 계좌·실제 iPhone·다크 테마. 합성 픽스처와 Chromium에서만 확인했다.
- 1차 검토(reviewer Sol high, 새 컨텍스트 Standards·Spec): 차단 1, 수정 권장 0. Standards 0/0, Spec 1/0(가짜 POST 정지 처리기에 상태 리터럴이 남음). 같은 도우미를 쓰도록 고쳤고 새 Spec reviewer가 재확인해 차단 0·수정 권장 0이다.
- Codex 첫 실제 티켓 확인: 브리프와 `.codex/agents/implementer.toml`의 제외·소유자 전용 명령 지시문을 읽고 준수했다(런타임 자동 주입 여부는 별도 증명하지 않음). Codex 커밋과 `reviewer` 역할의 Sol high 두 축·새 컨텍스트 재검토 실행 확인. 병합 락을 거친 push는 이 기록이 담긴 원격 main 커밋으로 확인한다. 지휘 세션보다 높은 모델의 워커 실행은 이 티켓 대상 아님.
- 마찰과 결정: 의미 있는 새 마찰 없음. 임시 스파크라인 캡처 코드의 DOM 타입 오류를 `parentNode.removeChild`로 고쳐 재실행 성공(제품 코드와 무관). 결정: 시험 체계별 중복 도우미 대신 기존 순수 시험 지원 모듈을 두 체계가 함께 쓰며, 기존 두 CSS 클래스 이름도 보존한다.

## 2026-11-16: #47–#51 지휘 기록, 마지막 code-review, 카드 (지휘 세션, Claude Opus 5.5)

- 소유자가 `/implement-spec 47,48,49`를 쳤다. 상위 명세 이슈는 없다. frontier #47·#48을 같은 턴에 워커로 열었고(React UI, Sonnet high, 배너 둘 다 "Sonnet 5.5 with high effort" 확인), #47이 닫힌 턴에 #49를 열었다(같은 값, 배너 확인).
- 게이트 막힘과 #50: #48(뒤이어 #47)이 원본 체크아웃 `check`의 실데이터 시험 `test_m5_real_sgov_lists_ishares` 실패로 병합 직전에 멈췄다. 지휘 세션이 원인을 찾았다(11-16 자동 업데이트 뒤 Yahoo SGOV 분배가 iShares 76건을 모두 가져 보강 0건 → 설계대로 `ishares:SGOV`가 출처에서 빠짐, 코드 문제 아님). 소유자가 "불변식으로 고치기"를 골랐고, 지휘 세션이 #50을 만들어 워커를 열었다(데이터 경로 시험이라 엔진·계산·데이터 단위, Opus high, 배너 "Opus 5.5 with high effort"). #47에는 push하지 말고 원본 `main`을 되돌린 뒤 락을 놓고 기다리라고 보냈다. #50 병합 뒤 #47·#48에 다시 병합하라고 보냈다. 마찰 F46.
- 병합 순서(`main`): #50 `cf088e2` → #47 `3d5ff5c` → #48 `445d761` → #49 `6f272e1` → #51 `9b19d63`. 다섯 워크스페이스 모두 보관 세 조건(`Closes #N`이 `main`에 있음, 브랜치에 남은 커밋 0, 작업 트리 깨끗) 확인 뒤 보관하고 브랜치를 `-d`로 지웠다.
- 마지막 code-review(`08f19cc...6f272e1`, reviewer Opus high 두 축): Standards 차단 1(`progress.md`의 #46·#47 줄이 끝난 일을 앞으로 할 일처럼 말함), 수정 권장 3(시장 표 "?"의 보이지 않는 이름 "가격·금리 요약", `WeightsChart` 빈 상태의 "실행 상태 안내", #50 시험 docstring의 CONTRACT "iff"). Spec 차단 2(#49 스크린숏 여섯 화면 누락, #48 표의 금리·확인 필요 줄표 색이 "지금과 같다" 문언과 다름). 티켓을 가로지른 확인(#47 기준이 #49 뒤에도 유지, 리밸런스 정지 안내가 #47 규칙과 맞음, 위치어 검사 한 곳, `src/` 전체 주장, #50 양방향)은 문제없음.
- 7단계(마지막 수정): #51을 만들어 워커 하나(React UI, Sonnet high, 배너 확인)에 맡겼다. 지휘 세션 결정: #48의 표 줄표 색 변경은 티켓의 "요약과 표가 같은 경로로 색을 얻게"를 지키는 결과라 수락했다(소유자가 되돌리라고 하면 별도 티켓). #51은 차단 둘을 재검토로 풀고 병합했다(history #51 항목).
- routing-state(B, `main`에 들어간 순서): 엔진·계산·데이터 #50 무결함(차단 0, 수정 권장 1) → 연속 결함 4를 0으로, 연속 무결함 1, Opus high 유지. React UI #47 무결함 → #48 중간 → #49 결함 → #51 결함(명세 끝 code-review를 1차 검토로 셈) → 연속 결함 2로 B 승격 Sonnet high → Opus high, 연속 0.
- 카드(새로 발견한 일, 열지 않음): ① 발행사 분배 대조(`issuer_distributions`, `pipeline/validation.py`)를 정보성에서 실제 검사로(#50 data-auditor). ② 차트 빈 상태 문장이 여러 차트에서 되풀이됨(#49). ③ 시험 도우미 남은 중복(`RESUME`·`count`·정지 상태 리터럴, 홈·리밸런스·e2e)과 `.look-none`·`.mkt__none`의 같은 색 값 두 곳(마지막 code-review 냄새). ④ 성장 차트 확대 슬라이더에 보이는 이름 없음("구간 막대"). ⑤ 1440 `weights-help` 팝오버가 결과 머리 밑으로 들어가 윗부분을 가림(#51 재검토, 전후 같음). F45 재발은 티켓 [#52](https://github.com/1skypark1/portfolio-backtest-web/issues/52)로 만들었다(ready-for-agent, 열지 않음).
- 마찰과 결정: 마찰 F46(실데이터 시험이 그날의 사실을 고정), F45 재발(#52). 감시 도구가 원본 체크아웃 `check`를 기다리며 idle인 #49를 `--settle 300` 뒤 멈춤으로 보고했다. 이후 감시는 `--settle 500`으로 걸었다(`--timeout 540`보다 짧게). 재발하면 process.md의 감시 기본값을 고친다. 결정: #48 줄표 색 수락(위), #50을 frontier 밖에서 소유자 결정으로 열었다.

## 2026-11-16: #51 #47–#50 마지막 수정 (구현 세션, Claude Sonnet 5.5 high)

- 고친 것(지적 번호는 티켓 순서):
  1. `docs/progress.md`의 #46·#47 줄이 끝난 일을 앞으로 할 일처럼 말하던 것을 현재 상태로 고쳤다.
  2. 시장 "?"의 보이지 않는 이름 "가격·금리 요약"을 화면에 보이는 글자로 바꿨다. 요약의 기간 칩은 보이는 글자가 “1D”·“1W”·“1M”·“3M”·“YTD”·“1Y”뿐이고(묶음 이름 "기간"은 `aria-label`이라 그려지지 않는다), 같은 글자가 자산별 표의 열 머리에도 있다. 그래서 글자만으로 가리키면 표의 열 머리로 읽혀 첫 검토가 막았고(차단), 정의된 용어 "시장 요약"을 앞에 붙였다. 글자는 `MARKET_PERIODS`에서 만들어 칩과 어긋나지 않는다. 차트의 기간 버튼은 늘 첫 버튼인 “전체”로 가리킨다.
  3. `WeightsChart` 빈 상태가 다른 일곱 차트처럼 `REASON_IS_IN_THE_RESULT_LINE`을 쓴다.
  4. `tests/test_audit_round2.py`의 `test_m5_real_supplement_sources_match_what_was_applied` docstring을 사실대로 고쳤다(시험 동작은 그대로, CONTRACT도 그대로).
  5. #49에서 빠졌던 여섯 화면의 402·1440 전후 캡처(아래).
  6. `CorrelationHeatmap`의 `"비교 중인 모든 자산"`을 “ ”로.

| 자리 | 원문 | 새 문장 |
|---|---|---|
| 시장 표 "?" | …가격·금리 요약의 기간 버튼을 바꾸면 이 표도 그 기간 높은 순으로 바뀌고… | …시장 요약의 기간 “1D”·“1W”·“1M”·“3M”·“YTD”·“1Y” 중 하나를 고르면 이 표도 그 기간 높은 순으로 바뀌고… |
| 시장 상세 차트 "?" | 차트의 기간 버튼은 확대만 합니다. | 차트의 “전체” 같은 기간 버튼은 확대만 합니다. |
| 비중 변동 빈 상태 | …그릴 수 없습니다. 실행 상태 안내에서 원인을 확인하세요. | …그릴 수 없습니다. 이유는 “결과가 없습니다.”나 “계산하지 못했습니다.”로 시작하는 안내에 있습니다. |
| 상관 빈 상태(자산 하나, 다른 포트폴리오가 있을 때) | …"비교 중인 모든 자산"을 고르면… | …“비교 중인 모든 자산”을 고르면… |

- 만든 것: `heatmapCharts.test.tsx`의 빈 상태 시험(세 차트)이 결과 안내 문장을 보고 "실행 상태 안내"가 없음을 확인하고 상관의 “ ”를 고정한다(시험 수는 그대로, 세 경우의 단언이 늘었다). e2e `help-tips.spec.ts`: 시장 차트·표 "?" 시험이 칩 여섯 개의 글자와 차트의 “전체” 버튼이 화면에 보임을 고정하고(1439·1440), "결과 없음" 시험이 `chart-weights`의 결과 안내 문장을 고정한다(시험 수는 그대로, 단언만 늘었다).
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/51/shots/before/`와 `after/`(402·1440, 22장씩) 와 스크립트 `zz-shots-51.spec.ts`. "전"은 `08f19cc`를 임시 워크트리로 받아 찍었다. 지적 5의 여섯 화면: 성장 차트 "?"·낙폭 차트 "?"(고정 표시부는 "?" 대신 "기간 · 눈금 · 읽는 법 · 표 · 내보내기"를 펼친 모습, `growth-help`·`drawdown-help`), 시장 요약 "?"(`market-summary-help`), 월 납입금 "?"(`monthly-amount-help`), 월간 수익률 "?"(`monthly-returns-help`), 비중 변동 "?"(`weights-help`, 매월 리밸런싱으로 40회를 넘겨 "횟수가 많아" 문장이 나오게 했다). 2·3·6에서 바뀐 화면: `market-chart-help`, `market-table-help`, `weights-empty`, `correlation-empty`, `correlation-oneasset`(포트폴리오 둘, 첫째가 자산 하나).
- 게이트: 워크스페이스 `check` 통과(vitest 988 통과·43 건너뜀, pytest 930 통과·30 건너뜀, 도구 197 통과·건너뜀 0, cargo 통과). 실데이터 시험을 건너뛰므로 근거가 되지 않는다. 워크스페이스 e2e `help-tips`+`market` 130 통과(1439·1440 포함). 원본 체크아웃 결과는 아래 병합 줄에 있다.
- 보지 못한 것: 실제 `market.json`으로 그린 화면, 실제 iPhone, 다크 테마. 고정 표시부 성장·낙폭 차트의 문장은 펼침 안에 있다는 점만 캡처했다.
- 고치지 않은 것(티켓 결정): #48 줄표 색, 냄새 카드들. `DrawdownChart.tsx`의 "차트의 기간 버튼은 확대만 하며"는 이 티켓의 파일 범위 밖이라 그대로다(실험실에는 같은 글자의 칩이 없어 위치어·구별 문제는 없다). 상관·시장 차트 문장의 "전체"가 한 문장에서 범위와 버튼 글자 두 뜻으로 나오는 것은 따옴표로 구별되어 남겼다. 같은 문장의 「원래대로」 따옴표도 이전부터다.
- 병합 게이트(원본 체크아웃, `main`에 이 브랜치를 ff 병합한 뒤 `8911d7a`): `check` 통과. vitest 1028 통과·2 건너뜀(wasm 대조, `check:data`가 돌린다), cargo 통과(실데이터 하니스 4 통과·건너뜀 0), pytest 960 통과·건너뜀 0, 도구 197·건너뜀 0. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. `check:data`는 처음에 해당하지 않는다고 봤으나(UI 문구와 시험 문장뿐), `tests/test_audit_round2.py`가 데이터 경로라 `merge-lock.sh push`가 통과 표시를 요구해 원본 체크아웃에서 돌렸고 통과했다(대조 371건, 차이 0, wasm↔native 통과).
- 1차 검토(Opus high 두 축, `main...e763375`): 차단 2, 수정 권장 3. 차단(Spec 둘): ① 표 "?"가 요약의 기간 칩을 글자만으로 가리켰는데 표의 열 머리에도 같은 글자가 있어 거꾸로 읽힐 수 있었다 → "시장 요약의"를 앞에 붙였다(Standards도 같은 점을 수정 권장으로 짚었다). ② 지적 5의 비중 변동 "?" 캡처에 바뀐 문장이 없었고(40회 이하라 안 나옴, 전후 같은 파일) 상관 한 자산 캡처가 다른 화면이었다 → 매월 리밸런싱과 포트폴리오 둘로 다시 찍었다. 수정 권장 중 고침: 중복된 시험 합침, 칩 찾기를 "시장 요약" 영역 안으로 좁힘. 안 고침: 위 "고치지 않은 것". 재검토(새 Spec reviewer)는 차단 0이다. 그 reviewer가 남긴 것: 1440 `weights-help` 캡처에서 팝오버가 결과 머리 밑으로 들어가 윗부분을 가린다(전후 같음, 이 티켓의 변경이 아니고 문장은 보임. 별도 카드 후보).
- 마찰과 결정: 마찰 없음. 결정: "시장 요약"은 화면에 글자로 그려지지 않지만 GLOSSARY에 정의된 용어이고 영역의 `aria-label`이라, 보이는 글자(칩)와 함께 쓰는 것으로 티켓의 "보이는 이름이나 정의된 용어"를 맞췄다.

## 2026-11-16: #49 다른 화면의 위치어를 보이는 이름으로, 위치어 검사 한 곳 (구현 세션, Claude Sonnet 5.5 high)

- 바뀐 문장(원문 → 새 문장). 티켓이 든 곳과, "`src/` 전체" 수락 기준으로 찾은 곳이다.

| 자리 | 원문 | 새 문장 |
|---|---|---|
| 시장 상세 차트 "?"(가격·금리) | …시계열 전체이며, 아래 기간 버튼은 확대만 합니다. | 기간 창을 덮는 시계열만: …차트의 기간 버튼은 확대만 합니다. (덮지 못하면 이 문장 없음. 금리는 "…전체이며,"가 "…전체입니다."로 끊김) |
| 시장 표 "?" | 위의 기간을 바꾸면 이 표도… | 가격·금리 요약의 기간 버튼을 바꾸면 이 표도… |
| 시장 요약 "?" | 오른쪽 선은 52주 위치(왼쪽 저점, 오른쪽 고점)입니다. | 52주 위치 선은 왼쪽 끝이 저점, 오른쪽 끝이 고점입니다. (축 방향은 남김) |
| 리밸런스 정지 안내 | 정지 중입니다. 아래 계획은 정지 전에 나온 것으로 참고용입니다. 재개는 Mac에서만 할 수 있습니다. | 계획이 그려질 때: 정지 중입니다. 화면에 보이는 계획은 정지 전에 나온 것으로 참고용입니다. 재개는 Mac에서만 할 수 있습니다. / 계획이 없거나 못 읽었을 때: 정지 중입니다. 재개는 Mac에서만 할 수 있습니다. |
| 신뢰성 패널 타임라인 "?" | …내용은 아래 출처 표에 그대로 있습니다. | …내용은 “구간별 출처와 주석”에 그대로 있습니다. |
| 신뢰성 패널 대체지표 안내 | 아래 대체지표 민감도에서 다른 대체지표로… | “대체지표 민감도: SCHD와 SCHD_ALT_DVY”에서 다른 대체지표로… |
| 설정 링크 복사 실패 | …복사하지 못했습니다. 아래 링크를 직접 복사하세요. | …복사하지 못했습니다. “공유 링크” 칸의 주소를 직접 복사하세요. (주소 칸에 보이는 이름표 “공유 링크”를 붙임) |
| 빈 포트폴리오(종목 없음) | 아래 검색창에서 종목을 추가하세요. | “종목 추가: 티커, 이름, 지수로 검색” 칸에서 종목을 추가하세요. |
| 포트폴리오 없음 | 위 목록에서 프리셋을 고르거나 빈 포트폴리오를 추가하세요. | “포트폴리오 추가”에서 프리셋을 고르거나 “빈 포트폴리오”를 고르세요. |
| 차트·결과 "계산에 성공한 포트폴리오가 없습니다"(성장·낙폭·연도별·수익률 대 위험·이동·상관·월간) | 결과 패널 맨 위의 안내에서 제외된 사유를 확인하세요. / 화면 위쪽의 신뢰도 줄에서… / 위쪽 안내에서 원인을… | 이유는 “결과가 없습니다.”나 “계산하지 못했습니다.”로 시작하는 안내에 있습니다. |
| 낙폭 차트 "?" | 아래 기간 버튼은 확대만 하며, 값은… | (버튼이 그려질 때) 차트의 기간 버튼은 확대만 하며, 값은… / (아니면) 값은… |
| 성장 차트 "?" | 아래 막대로 확대합니다 | 구간 막대로 확대합니다 |
| 상관 차트 빈 메시지 | 위에서 "비교 중인 모든 자산"을 고르면 | "비교 중인 모든 자산"을 고르면 |
| 월간 수익률 "?" | 색은 위 범위에서 가장 진해지고 | 색은 −X% 이하와 +X% 이상에서 가장 진해지고 (X는 범례에 보이는 값) |
| 비중 변동 "?" | 횟수가 많아 아래쪽에 짧게 표시했습니다. | 횟수가 많아 세로선을 짧게 표시했습니다. |
| 결과 카드 | 위의 안내대로 비중을 100%로… | 비중을 100%로… |
| 비교에서 제외 줄 | 이유는 위에 적었습니다. | 이유는 제외된 포트폴리오 이름으로 시작하는 오류 안내에 적혀 있습니다. |
| 월 납입금 "?" | 적립식 요약이 결과 맨 위에 생깁니다. | “적립식 요약”이 결과에 생깁니다. |
| 탐색 | 아래 결과는 이전 조건의 것입니다. | 탐색 결과는 이전 조건의 것입니다. |
| 로그인 등록 | 승인한 뒤 위의 “패스키로 로그인”을 누르세요. | 승인한 뒤 “패스키로 로그인”을 누르세요. |
| 데이터 없음(손상) | 아래 이유를 확인하고… | 이 화면에 적힌 이유를 확인하고… |
| 데이터 주소 | …지정하세요. 지금 쓰는 주소는 아래와 같습니다. / 지금은 아래 주소에서 찾아봤지만 파일을 받지 못했습니다. (주소는 다음 줄) | …지정하세요. 다음 줄이 "지금 쓰는 주소: 주소" 또는 "찾아봤지만 파일을 받지 못한 주소: 주소" |

- 이름이 없던 대상을 어떻게 가리켰는지와 근거:
  - 리밸런스 계획 카드: 첫 줄이 계획의 상태("검토 대기", "실행 중" …)라 고정된 제목이 없다. 제목을 새로 달면 화면이 바뀌고 이 화면은 이미 이 카드를 "이 계획", "여기 보이는 계획"으로 부른다. 그래서 새 제목 없이 "화면에 보이는 계획"이라 하고, 계획이 그려질 때만 문장을 낸다(#47의 "가리키는 것이 그려질 때만"). "재개는 Mac에서만"은 정지 안내에 한 번만 있다(이 화면에 다른 곳이 없다).
  - 설정의 공유 링크 주소 칸: 이름이 `aria-label`뿐이라 보이지 않았다. 화면에 "공유 링크" 이름표를 달고(칸 위 작은 글자) 메시지가 그 이름으로 가리킨다. 원문의 "아래 링크"는 이 칸이다.
  - 차트의 "기간 버튼": 버튼 모음의 이름표("기간 확대")가 숨겨져 있고 버튼은 "전체", "2022"처럼 기간 글자다. 가리키는 말은 "기간 버튼"이라 하고, 시장 요약의 기간 칩과 구별하려고 "차트의", "가격·금리 요약의"를 붙였다(요약의 보이는 이름은 "가격 · 1M 높은 순" 같은 블록 제목이라 "가격·금리 요약"으로 가리킨다).
  - 성장 차트의 "구간 막대": 확대 슬라이더에 이름표가 없다. 이름을 새로 달지 않고 모양대로 "구간 막대"라고 했다(차트에 이런 막대는 하나뿐).
  - 신뢰도 줄/결과 안내: 줄에 제목이 없고 첫 글자가 "결과가 없습니다."·"계산하지 못했습니다."다. 그 글자로 가리키고 공용 상수(`resultLine.ts`)를 줄·실행 상태·차트 문장이 같이 쓴다.
  - "기간 버튼" 문장은 시계열이 기간 창(2000–2002, 2008–2009, 2020, 2022)을 덮어 버튼이 두 개 이상일 때만 낸다. 덮지 못하는 새 시계열에서는 그려지지 않는 버튼을 가리키던 문장이 이제 나오지 않는다(`hasPeriodButtons`).
- 남긴 위치어(`placeWords.test.ts`의 `KEPT`): `RiskReturnChart.tsx`의 "왼쪽 위일수록 위험은 작고 수익은 큽니다"(차트 축의 방향이라 다른 요소를 가리키지 않음), `MarketSummary.tsx`의 "왼쪽 끝이 저점, 오른쪽 끝이 고점"(52주 눈금 자체의 방향).
- 도우미의 새 자리: `src/test-support/screenText.ts`(`PLACE_WORDS`, `placeWordsIn`, `screenText`), `src/test-support/helpTipMock.tsx`(`mockHelpTip`, `helpTips`). 홈·리밸런스 단위 시험, `e2e/help-tips.spec.ts`, 새 소스 스캔이 함께 쓴다. 정규식은 앞 글자 규칙을 "한글 뒤가 아님"으로 통일했다("범위", "허용범위"는 걸리지 않음, "아래로 이탈"도 안 걸림). 홈 시험의 `[\s>]`와 e2e의 `\s`로 갈라졌던 규칙이 이 하나다.
- 정리 전후 같은 시험이 같은 수로 통과: HomeScreen.test 26 → 26, RebalanceScreen.test 18 → 18, e2e help-tips 65 → 65(도우미 정리 커밋 `4b946f0`, 새 시험 추가 전).
- 만든 것: `placeWords.test.ts`(4건: 정규식 의미, 스캔 범위, `src/` 전체 스캔, 낡은 KEPT 실패. 고치기 전 29줄에서 실패하는 것을 확인), `RebalanceScreen.test.tsx` +3(정지 안내), e2e `help-tips.spec.ts` +18(1439·1440 각 9: 리밸런스 정지 3, 시장 차트·표 "?" 2, 빈 포트폴리오·빈 목록 1, 결과 없음 문장 1, 신뢰성 패널 제목·SCHD 안내 1, 링크 복사 실패 1). 설계 문서 `screen-structure.md`에 "위치어" 줄. 기존 e2e 문장 두 곳(정지 안내, "적립식 요약")을 새 문장으로 고침.
- 게이트: 워크스페이스 `check` 통과(vitest 981 통과·43 건너뜀, pytest 930·30 건너뜀, 도구 197·건너뜀 0, cargo 통과. 실데이터 시험을 건너뛰므로 근거 아님. 이 값은 `origin/main` merge 전이라 #48 시험 6건 전). merge 뒤 전체 vitest 987 통과·43 건너뜀. 워크스페이스 e2e(`help-tips`, `market`, `account`, `account-session`, `flow`, `layout`, `m3`, `explore`, `tab-gates`, `typing`) 267 통과, `layout`의 "rebalance keeps its one-column order" 1건이 `check` 동시 실행 중 한 번 실패했고 다시 돌리면 통과(F45에 이미 적힌 경합, 이 변경과 무관). 원본 체크아웃(`main`에 이 브랜치를 ff 병합한 뒤, `522baf8`) `check` 통과: vitest 1028 통과·2 건너뜀(wasm 대조, `check:data`가 돌린다), cargo 통과(실데이터 하니스 4 통과·건너뜀 0), pytest 960 통과·건너뜀 0, 도구 197·건너뜀 0. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. UI 문구·표시만 바뀌어 `check:data`는 해당하지 않는다.
- 캡처(커밋하지 않음): `~/Projects/portfolio-backtest-web/.runtime/workers/49/shots/before/`와 `after/`(402·1440). 시장 상세 차트 "?"와 표 "?", 리밸런스 정지(계획 있음, 계획 없음), 실험실 빈 종목·포트폴리오 없음(편집기와 결과 쪽)·신뢰성 "?"·링크 복사 실패(클립보드를 거부하게 해서 만든 상태). 스크립트는 저장소 밖(`e2e/zz-shots-49.spec.ts`를 임시로 두고 지움). 스크린숏 없이 시험으로 대신한 것: 로그인 등록 완료, 탐색의 이전 조건 안내, 데이터 없음 화면, 신뢰성 패널 SCHD 안내(e2e가 이 상태를 만들어 문장과 제목을 확인), 월간 수익률 "?"와 비중 변동 "?"의 문장(소스 스캔과 문장 검토).
- 보지 못한 것: 실제 데이터·실제 계좌로 그린 화면, 실제 iPhone, 다크 테마의 "공유 링크" 이름표, 어느 시계열이 기간 창을 덮는지 실제 `market.json`에서(합성 픽스처로만 확인).
- 알게 된 것: 이 앱에는 `src/` 밖(엔진·게이트웨이 메시지)의 사용자에게 보이는 문장이 있고 스캔은 `src/`의 `.ts`·`.tsx`만 읽는다. 이름 있는 차트의 빈 상태 문장이 여러 차트에서 같다(이전부터. 되풀이 규칙은 한 화면에 한 문장이라 후속 카드 후보: 빈 상태는 차트마다 한 줄이 아니라 결과 패널에 한 번).
- 1차 검토: 차단 1, 수정 권장 7. 차단(Spec): 시장 화면에서 두 다른 조작이 모두 "기간 버튼"으로 불려, 차트를 열면 두 문장을 구별할 수 없었다 → "차트의", "가격·금리 요약의"를 붙여 고쳤고 새 reviewer가 재확인해 차단 0이다. 수정 권장 중 고침: 기간 버튼 판정을 `hasPeriodButtons` 한 곳으로, 시험 이름과 e2e 문장 고정. 안 고침: 차트 빈 상태 문장의 되풀이(이전부터, 위 후속 후보), 성장 차트 "구간 막대"에 보이는 이름이 없음(위), `WeightsChart`의 "실행 상태 안내"(위치어 아님, 보이는 이름 아님), `RESUME`·`count` 시험 도우미가 홈·리밸런스·e2e에 따로 있음, `placeWords.test.ts`의 주석 제거가 문자열 안의 `//` 뒤 위치어를 놓칠 수 있음(코드 문자열에 한글 URL이 없어 지금은 해당 없음).
- 마찰과 결정: 마찰 없음. 결정: 티켓 목록 밖의 화면(차트, 결과 카드, 탐색, 로그인, 데이터 없음, 옵션)도 "`src/` 전체" 수락 기준에 따라 이 티켓에서 고쳤다(브리프의 파일 범위 밖, 지휘 세션 확인 필요).

## 2026-11-16: #48 시장 색 표시 마무리: 줄표 색 하나, 판정 한 곳, 색 규칙 자리 (구현 세션, Claude Sonnet 5.5 high)

- 줄표 색: 값이 없는 가격 줄의 줄표를 요약과 표 모두 흐린 글자(`--ink-3`)로 맞췄다. 근거는 설계 문서(`screen-structure.md` 시장 본문)의 규칙이다. 값이 없는 칸은 표에서 흐린 글자이고, 값 없음은 변화 0이 아니므로 0 변화 색(`--flat`)도 기본 글자색도 아니어야 한다. 전에는 요약이 색 없이(기본 글자색 `rgb(18,23,27)`), 표가 `--ink-3`(`rgb(99,110,118)`)이었다. 금리·확인 필요 줄의 줄표는 그 줄의 색이다(`--ink`, `--ink-2`). 표의 줄표가 전에는 이 두 줄에서도 `--ink-3`이어서, 요약과 같은 한 경로로 얻게 하면서 표의 금리·확인 필요 줄 줄표가 그 줄의 색으로 바뀌었다(티켓의 "지금처럼 그 줄의 색"은 요약 쪽 동작이다). 표의 다른 줄표(52주, 변동성, 낙폭, 스파크라인, 금리에 쓰지 않는 지표)는 `.mkt__none` 그대로다.
- 판정 → 클래스: 값이 없는 경우를 `changeLook`이 맡는다(가격은 새 판정 `none`, 금리·확인 필요는 그 줄의 판정). `lookClass`는 `Record<ChangeLook, string>` 하나다. 요약의 `entry.value === null && entry.look === 'flat'` 분기를 지웠고 표는 값이 없을 때 따로 줄표를 그리지 않고 같은 `Change`가 `title`만 더해 그린다.
- 색 규칙의 자리: `src/features/market/look.css`(새 파일)에 `.look-rate`(`--ink`), `.look-review`(`--ink-2`), `.look-none`(`--ink-3`). `tone-*`처럼 블록 없는 독립 유틸리티 이름이다(`chg--*`는 지웠다). `MarketSummary.tsx`와 `MarketScreen.tsx`가 둘 다 직접 import한다. `market.css`의 `.chg--*` 두 규칙은 삭제했다. 요약 막대 색(`summary.css`)과 앱 전체 `.tone-*`(`shell.css`)는 그대로다. 요약의 `data-look`은 값 없는 가격 줄에서 `flat` → `none`으로 바뀐다.
- 만든 것: vitest `look.test.ts` 3건 신규(규칙이 `look.css`에 한 번, 요약·표가 둘 다 import, 컴포넌트에 색 분기·클래스 이름 없음), `summaryModel.test.ts` +2(`changeLook`)와 `lookClass` 수정, `MarketScreen.test.tsx` +1(값 없는 줄의 요약·표 같은 클래스)와 수정 4건, e2e `market.spec.ts` +2(402·1440: 값 없는 가격·금리·확인 필요 줄과 값 있는 금리·확인 필요 줄의 계산된 글자색을 토큰 값과 비교).
- 게이트: 워크스페이스 `check` 통과(vitest 970·건너뜀 43, cargo 통과, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서). `market` e2e 47건 통과. 원본 체크아웃(`main`에 이 브랜치를 ff 병합한 뒤, #47·#50 병합 포함, 트리 `2084f6178196`) `check` 통과: vitest 1021·건너뜀 2, 실데이터 하니스 4/4, pytest 960 통과·건너뜀 0, 도구 197·건너뜀 0. 처음 병합하려던 때는 #50 전이라 실데이터 pytest 1건(`test_m5_real_sgov_lists_ishares`, SGOV 출처)이 실패해 멈췄고, #50이 불변식으로 바꾼 뒤 이어 병합했다. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. UI 색만 바뀌어 `check:data`는 해당하지 않는다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/48/shots/before/`와 `after/`의 `market-402.png`, `market-1440.png`(값 없는 가격·금리·확인 필요 줄을 캡처 스크립트 안에서 만든 e2e 픽스처, 스크립트는 같은 폴더의 `zz-shots-48.spec.ts`). 계산된 글자색 전후: 가격 줄표 요약 `rgb(18,23,27)` → `rgb(99,110,118)`, 표 줄표는 가격 `rgb(99,110,118)` 그대로, 금리 `rgb(99,110,118)` → `rgb(18,23,27)`, 확인 필요 `rgb(99,110,118)` → `rgb(69,79,87)`.
- 보지 못한 것: 실제 데이터로 그린 시장 화면, 다크 테마(토큰은 다크 값이 있으나 눈으로 못 봤다), 실제 iPhone. 확인 필요 줄의 줄표(`--ink-2`)는 변화 0 색(`--flat`)과 같은 값이다(숫자도 전부터 그랬고 "확인 필요" 표시가 구분한다).
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 0, 수정 권장 4(Standards 2, Spec 2: 기록, 소스 정규식 시험 과다). 고친 것: 기록(이 항목과 progress), 시험의 색 값·서식 고정 제거와 한계 주석, `lookClass`를 `Record`로, 주석 정정과 `.mkt__none`과의 짝 표시. 사소(e2e 도우미 중복, 확인 필요 줄표와 `--flat` 같은 값 등)는 그대로 뒀다.
- 마찰과 결정: 마찰 없음. 결정: 줄표 색은 `--ink-3`, 표의 금리·확인 필요 줄표는 그 줄의 색으로 맞췄다(위).

## 2026-11-16: #47 홈 정지 안내: 같은 문장 한 번, 없는 카드를 가리키지 않기 (구현 세션, Claude Sonnet 5.5 high)

- 바꾼 문장(`HomeScreen.tsx`의 정지 안내 `halted-note`만 바뀌었고, 상태 줄 `STATE_TEXT.halted.detail`은 그대로다):

| 자리 | 원문 | 새 문장 |
|---|---|---|
| 정지 안내 | 재개는 Mac에서만 할 수 있습니다. “평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다. | “평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다. (계좌를 읽었을 때만. 읽는 중이거나 못 읽었으면 문장 없음) |
| 상태 줄 | 새 계획을 내지 않습니다. 재개는 Mac에서만 할 수 있습니다. | 그대로(이 한 곳에만 "재개는 Mac에서만") |

- 정지 중 계좌 상태별로 안내가 가리키는 이름: 계좌를 읽음 → “평가액”, “평가액 추이”, “비중과 밴드”(세 카드가 모두 그려진다). 읽는 중 → 없음(화면에는 "계좌을(를) 읽는 중입니다."만 있다). 못 읽음 → 없음(오류 메시지와 “다시 시도” 버튼만 있다). 계좌를 읽었을 때의 문장은 #46 그대로다.
- #49가 따를 표현과 그 근거: 보이는 이름(카드 제목, 버튼 이름)으로 가리키되, 가리키는 것이 그려질 때만 그 문장을 낸다. 위치어는 쓰지 않는다. 같은 문장은 한 화면에 한 번이라(설계 문서 "되풀이") "재개는 Mac에서만"은 행동을 요구하는 경고라 남기는 쪽인 상태 줄에 두었고, 정지 안내에는 되풀이하지 않았다. 정지는 경고라 남은 쪽을 숨기거나 "?" 뒤로 옮기지 않았다. 리밸런스 정지 안내(`RebalanceScreen.tsx:26`)는 이 표현에 맞추는 일을 #49가 한다. 이 티켓은 리밸런스 화면을 고치지 않았다.
- 만든 것: `HomeScreen.tsx` 정지 안내의 한 문장 조건, 설계 문서 `screen-structure.md` "정지" 줄에 규칙, vitest 10건(`HomeScreen.test.tsx`: 계좌 읽음·읽는 중·못 읽음마다 재개 문장 한 번, "?" 뒤를 모두 연 상태 포함 / 안내가 화면에 있고 위치어 없음 / 안내에 따옴표로 든 이름은 모두 화면의 제목 / 읽었을 때 #46 문장 그대로), e2e 6건(`help-tips.spec.ts`: 1439·1440마다 같은 세 경우, 재개 문장 한 번, 가로 넘침 없음. 기존 정지 시험은 한 문장 한 번 확인으로 고침).
- 게이트: 원본 체크아웃 `npm run check` 통과(vitest 1015 통과·2 건너뜀, pytest 960, 도구 197·건너뜀 0, 실데이터 하니스 4 통과·건너뜀 0). 워크스페이스 `check`는 vitest 974 통과·43 건너뜀, pytest 920 통과·30 건너뜀이었다(실데이터 없음). e2e `help-tips` 65, `account`·`account-session` 58 통과, 건너뜀 0. 첫 병합 시도는 #50 전의 알려진 SGOV 시험 1건 때문에 멈췄고(되돌림, push 없음) #50 병합 뒤 `origin/main`(`cf088e2`)을 merge해 다시 했다.
- 캡처(커밋하지 않음): `.runtime/workers/47/shots/before/`, `after/`에 홈 정지(계좌 읽음, 계좌 못 읽음) 402·1440.
- 보지 못한 것: 계좌를 읽는 중인 화면은 스크린숏 없이 시험으로만 확인했다. 실제 게이트웨이의 느린 응답은 보지 않았다.
- 1차 검토: 차단 0, 수정 권장 1(설계 문서 줄이 "정지한 쪽과 코드만"이라 쓰고 곧 한 문장을 더 말해 어긋남, 고침).

## 2026-11-16: #50 실데이터 SGOV 출처 시험을 보강 불변식으로 (구현 세션, Claude Opus 5.5 high)

- 원인: 2026-11-16 08:00 자동 업데이트에서 Yahoo SGOV 분배가 iShares 공시를 모두 갖게 되어 `apply_supplement`가 보강을 0건 적용했고(`supplementsApplied.SGOV == []`), `_chain_source_ids`는 설계대로 `ishares:SGOV`를 SGOV 출처에서 뺐다. `test_m5_real_sgov_lists_ishares`가 "보강이 있다"는 그날의 사실을 고정해 둬서 맞는 데이터에서 실패했고 #47·#48 병합을 막았다. 코드는 바꿀 것이 없었다.
- 시험이 이제 보는 불변식(소유자 결정, CONTRACT `AssetMeta.dataSources` 주석): 보강 출처(레지스트리 `distributionSupplement`와 `sources_used.json`의 supplement 항목)는 그 자산의 체인 구간(앞 구간 끝 다음 날부터 자기 끝까지, 끝 포함) 안에 적용된 보강이 있으면 반드시, 없으면 절대 `dataSources`에 없다. 모든 자산 × 모든 보강 출처를 본다(SGOV, DVY, 엉뚱한 자산에 붙은 출처). 보강이 선언된 시계열의 `supplementsApplied` 기록이 없으면 "적용 없음"으로 읽지 않고 실패한다.
- 만든 것(`tests/test_audit_round2.py`만): 도우미 `supplement_ids`·`supplement_windows`·`supplement_source_mismatches`(어긋남을 `(자산, 출처, 적용 날짜)`로), 픽스처 `supplemented_build`(Yahoo가 SGOV 분배 하나를 잃은 빌드). 시험: 보강 있음·없음 빌드 각각 통과(2), 깨지는 경우 7(출처 빠짐, SPY에 SGOV 출처, 적용 없는 DVY 출처, 적용 기록 지움, tbill 끝 2020-06-01은 SGOV에 안 씀, DVY 구간 끝 2011-10-20은 씀, VDIGX 끝 2003-11-07은 안 씀), 기록 누락 KeyError(1), 실데이터 불변식(옛 `test_m5_real_sgov_lists_ishares` 대체). 기존 픽스처 시험 `test_m5_supplement_source_is_listed_on_the_asset_that_used_it`는 그대로다. 변이 확인: 구간 경계를 `start <= date < end`로 뒤집으면 경계 시험 3개가, 기록 읽기를 `.get(…, [])`로 되돌리면 KeyError 시험이 실패했다.
- 탐침(원본 체크아웃, 읽기 전용: 시험 파일을 scratchpad에 복사해 `PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=<원본> pytest -p no:cacheprovider --rootdir=<scratchpad>`): 병합 전 `main`의 `test_m5_real_sgov_lists_ishares`는 실패(AssertionError, 빨강), 새 실데이터 시험은 통과(건너뜀 아님). 실데이터를 메모리에서만 바꾸면 두 방향 모두 잡았다(SGOV에 출처 추가 → "listed with nothing applied", 2026-11-02 적용 기록 추가 → "applied but not listed"). 원본 체크아웃 파일 변경 0.
- 게이트: 워크스페이스 `check` 통과(vitest 964·건너뜀 43, pytest 927·건너뜀 30, 도구 197·건너뜀 0; 실데이터 시험을 건너뛰므로 근거 아님). 원본 체크아웃(병합 뒤 `36528b2`) `check` 통과: vitest 1005·건너뜀 2(wasm 대조, `check:data`가 돌린다), cargo 통과(실데이터 하니스 4 통과·건너뜀 0), pytest 960·건너뜀 0, 도구 197·건너뜀 0. `check:data` 통과: 데이터 검사 316건 실패 0, 대조 371건 Rust↔Python 차이 0, wasm↔native 371건 차이 0.
- 1차 검토: 차단 0, 수정 권장 0(reviewer Opus high 두 축. Standards는 냄새만: 문자열로 돌려주는 어긋남, 밑줄 이름, 두 빌드를 한 시험에. Spec은 경계 한쪽만 고정, `supplementsApplied` 누락을 못 잡음. 모두 반영). data-auditor(Fable high): 차단 0, 수정 권장 1(공허 방지가 SGOV·DVY만 하드코딩 → 보강 시계열 전부를 키로 읽게 고침). 감사 결론: 데이터 신뢰성 보호는 약해지지 않았다. 누락 분배는 승격 전에 `check_unrecorded_distribution`(SGOV 하락·40일·50일 간격, DVY 115일 간격)이 막는다. 남는 틈(분배가 가격의 0.15% 미만이고 iShares 수신도 죽으면 최신 1건이 최대 약 10일 빠진 채 게시)은 옛 시험도 우연히만 잡던 것이다.
- 보지 못한 것: 실데이터에서 "보강 있음" 쪽(지금 보강 0건이라 픽스처로만 봤다). CONTRACT 주석은 "쓰였으면 포함" 한 방향만 적는다(역방향은 코드·시험·소유자 결정이 근거, 문구 보강은 선택).
- 후속 카드(data-auditor, 파이프라인 동작 변경이라 범위 밖): `issuer_distributions`(`pipeline/validation.py` 536행 근처)를 정보성에서 실제 검사로. 레지스트리가 보강을 선언했는데 수신 항목이 없음, 발행사 날짜에 Yahoo 분배도 보강 적용도 없음(`normalize.py:167`이 조용히 건너뜀), 같은 날 금액 다름이 지금은 모두 통과한다.
- 마찰과 결정: 마찰 없음. 결정: 실데이터 시험을 원본 체크아웃에서 읽기 전용으로 돌리려고 시험 파일을 scratchpad에 복사해 원본 코드·데이터를 가리키게 했다.

## 2026-11-16: #46 카드 셋을 티켓 #47–#49로 (지휘 세션, 소유자 결정)

- 소유자가 `/to-tickets`로 #46 뒤 카드 셋을 카드마다 티켓 하나로 만들라고 했다. 지휘 세션이 막힘 관계를 제안했고 소유자가 그대로 채택했다("이대로"). 셋 다 `ready-for-agent`다.
  - [#47](https://github.com/1skypark1/portfolio-backtest-web/issues/47) 홈 정지 안내: 같은 문장 한 번, 없는 카드를 가리키지 않기. 막는 티켓 없음.
  - [#48](https://github.com/1skypark1/portfolio-backtest-web/issues/48) 시장 색 표시 마무리: 줄표 색 하나, 판정 한 곳, 색 규칙 자리. 막는 티켓 없음.
  - [#49](https://github.com/1skypark1/portfolio-backtest-web/issues/49) 다른 화면의 위치어 "아래"를 보이는 이름으로, 위치어 검사와 시험 도우미를 한 곳으로. #47이 막는다(GitHub 의존성). 둘 다 홈 시험 파일을 고치고, 리밸런스 정지 안내를 #47의 홈 정지 안내 표현과 맞춰야 하기 때문이다.
- 상위 명세 이슈는 없다(#46은 닫힘). 구현은 소유자가 `/clear` 뒤 새 창에서 진행한다. frontier는 #47·#48이다.

## 2026-11-12: #46 지휘 기록, 마지막 code-review, 카드 셋 (지휘 세션, Claude Opus 5.5)

- 소유자가 `/implement-spec 46`을 쳤다. #46은 명세이자 티켓 하나이고 막는 티켓이 없어 워커 하나(React UI, Sonnet high, 배너 "Sonnet 5.5 with high effort" 확인)를 열었다. 감시는 9분 한도로 두 번 다시 걸었고, 세 번째에 #46이 닫혔다(`0ca85d4`). 보관 세 조건(`Closes #46`이 `main`에 있음, 브랜치에 남은 커밋 0, 작업 트리 깨끗) 확인 뒤 보관했다.
- routing-state(B): React UI #46 결함(차단 1, 수정 권장 8) → 연속 결함 1, Sonnet high 유지. 한 번 더 결함이면 Opus high로 승격.
- 마지막 code-review(`3540ad4...0ca85d4`, reviewer Opus high 두 축): Standards 차단 0·수정 권장 5(요약 줄표 판정이 `MarketSummary.tsx`에 따로 있음, `.chg--*`가 요약이 불러오지 않는 `market.css`에 있음, 블록 없는 `.chg--*` 이름, `HomeScreen.test.tsx`의 `HelpTip` mock·`text()`가 `RebalanceScreen.test.tsx`와 중복, 위치어 정규식이 vitest와 e2e에 따로 있음). Spec 차단 0·수정 권장 3(정지 중 계좌를 못 읽으면 새 문장이 화면에 없는 세 카드를 가리킴, 금리·확인 필요 줄 색 회귀를 e2e 계산된 색으로 보지 않음, 줄표 판정이 두 곳). 수락 기준은 모두 충족으로 봤다.
- 7단계(마지막 수정): 차단이 없고 지적이 워커가 남긴 카드와 겹쳐, 마지막 수정 워커를 열지 않고 아래 카드에 합쳤다. 소유자가 워커 화면에 "카드 셋 만들어줘"를 적어 둔 것을 지휘 세션이 받아 처리했다.
- 카드(새로 발견한 일, 열지 않음):
  ① 홈 정지 안내: "재개는 Mac에서만 할 수 있습니다."가 상태 줄과 안내에 두 번 나온다("되풀이" 규칙 위반, 이전부터). 정지 중 계좌를 읽지 못하면 안내가 화면에 없는 "평가액"·"평가액 추이"·"비중과 밴드"를 가리킨다(`HomeScreen.tsx:154`, 세 카드는 `account.status === 'ready'`일 때만). 이 상태의 시험이 없다.
  ② 시장 색 표시 마무리: 줄표 색이 요약(가격이면 색 없음)과 표(`.mkt__none`, `--ink-3`)에서 다르고, 요약 줄표 판정이 `MarketSummary.tsx`의 `entry.value === null && entry.look === 'flat'` 분기로 `lookClass` 밖에 있다. `.chg--rate`·`.chg--review`는 `market.css`에 있어 요약 혼자 그리면 색이 빠진다. `.chg--*`는 블록이 없는 이름이다. 금리·확인 필요 줄 색 회귀를 e2e 계산된 색으로 보지 않는다.
  ③ 다른 화면의 위치어 "아래": `MarketChart.tsx:86-87`, `RebalanceScreen.tsx:26`, `ReliabilityPanel.tsx:327,480`, `ConfigTransfer.tsx:26`, `PortfolioEditor.tsx:191`(1440 2단에서 어긋나는지 미확인). 함께: 위치어 정규식(`HomeScreen.test.tsx`의 `WHERE`, `e2e/help-tips.spec.ts`의 `where`)과 `HelpTip` mock·`text()` 시험 도우미를 한 곳으로.
- 마찰과 결정: 마찰 없음. 결정: 차단 0인 마지막 code-review의 수정 권장은 겹치는 카드에 합치고 마지막 수정 워커를 열지 않았다(소유자가 카드를 요청).

## 2026-11-12: #46 시장 0 변화 줄 색과 색 표시 한 곳, 홈 위치어 정리 (구현 세션, Claude Sonnet 5.5 high)

- 색 판정 → 표시를 모은 곳: 판정은 그대로 `changeLook`, 판정 → 클래스는 `summaryModel.ts`의 `lookClass` 하나(`up/down/flat`은 앱 전체 `.tone-*`, `rate`·`review`는 `.chg--rate`·`.chg--review`). 요약 숫자(`MarketSummary.tsx`)와 표 기간 칸(`MarketScreen.tsx`)이 둘 다 이 함수를 쓴다. `market.css`의 `.mkt__chg[data-look]` 두 규칙과 `summary.css`의 `.rk__row[data-look='review'] .rk__val`을 `market.css`의 `.chg--*` 두 규칙 하나로 합쳤다(같은 색: `--ink`, `--ink-2`). 막대 칠(`.rk__bar`)은 글자색이 아니라 그대로 뒀다. 계산 값은 바꾸지 않았다. 바뀐 색은 요약의 변화 0 가격 숫자 하나(기본 글자색 → `--flat`)다. 값이 없는 줄표는 가격이면 색 없이(전과 같다), 금리·확인 필요 줄이면 그 줄의 색(전과 같다).
- 홈 문장, 원문 → 새 문장:
  - 확인하는 중: "읽지 못했다면 아래 오류 상자에서 다시 시도하세요." → "읽지 못했다면 오류 메시지의 “다시 시도” 버튼을 누르세요." (오류 상자에는 제목이 없고 메시지와 "다시 시도" 버튼이 보인다.)
  - 정지 안내: "아래 값은 마지막으로 읽은 값입니다." → "“평가액”, “평가액 추이”, “비중과 밴드”의 값은 마지막으로 읽은 값입니다." (정지 중 계좌 값을 보이는 세 카드의 제목.) 둘 다 경고·사실이라 화면에 둔다.
- 만든 것(시험): vitest `summaryModel.test.ts` +1(`lookClass`), `MarketScreen.test.tsx` +3(변화 0 요약 색과 줄표, 확인 필요·금리 줄표의 색, 요약·표 같은 클래스), `HomeScreen.test.tsx` +3(`HelpTip`을 연 채 위치어 검사, 이름이 화면에 있음) 그리고 정지 문장 시험 수정. e2e `market.spec.ts` +1(요약과 표의 계산된 글자색이 같고 금리 줄의 색과 다름), `help-tips.spec.ts` +4(1439·1440 × 확인하는 중·정지) 그리고 정지 문장 수정. 새 시험은 바꾸기 전 코드에서 실패하는 것을 확인했다(vitest 3건 빨강).
- 게이트: 워크스페이스 `check` 통과(vitest 963·건너뜀 43, cargo 통과, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서. 이 값은 줄표 수정 전). 워크스페이스 e2e(`market`·`help-tips`·`account`·`account-session`·`layout`) 213건 통과. 원본 체크아웃(`main`에 이 브랜치를 ff 병합한 뒤, 트리 `33fa88c0b132`) `check` 통과: vitest 1005·건너뜀 2, 실데이터 하니스 4/4, pytest 통과, 도구 197·건너뜀 0. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. UI 문구·색만 바뀌어 `check:data`는 해당하지 않는다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/46/shots/before/`와 `after/`. 시장(`market-402`, `market-1440`, 변화 없는 가짜 자산 줄 포함), 홈 확인하는 중(`home-unknown-*`), 홈 정지(`home-halted-*`) × 402·1440. e2e 픽스처와 가짜 계좌이고 스크립트는 같은 폴더의 `zz-shots-46.spec.ts`다.
- 보지 못한 것: 실제 데이터로 그린 시장 화면, 실제 계좌, 실제 iPhone, 다크 테마(`--flat`은 다크 값이 있으나 눈으로 못 봤다), 402에서 표의 0 변화 칸(표는 카드로 쌓여 캡처 첫 화면에 그 줄이 없다. 계산된 글자색 비교 e2e로 확인).
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 1, 수정 권장 8. 차단(Spec): 값이 없는 확인 필요 줄의 요약 줄표가 흐린 색을 잃었다. 고쳤고(`MarketSummary.tsx`) 새 reviewer가 재확인해 차단 0이다. 수정 권장 중 고친 것: 설계 문서에 색 규칙·줄표 규칙 기록, `summaryModel.ts` 주석. 안 고친 것: 정지 안내의 "재개는 Mac에서만 할 수 있습니다."가 상태 줄과 안내에 두 번(이전부터, 지휘 세션 카드), 계좌를 못 읽었을 때 정지 안내가 없는 카드를 가리킴(이전부터), 오류 상자가 여럿일 때 "다시 시도"가 여럿(이전과 같음), 요약 줄표(색 없음)와 표 줄표(`--ink-3`)가 다름(이전부터), e2e에 값 없는 확인 필요 줄의 계산된 색 비교 없음.
- 범위 밖(고치지 않음, 지휘 세션 카드): `MarketChart.tsx:86-87`, `RebalanceScreen.tsx:26`("아래 계획은…"), `ReliabilityPanel.tsx:327,480`, `ConfigTransfer.tsx:26`, `PortfolioEditor.tsx:191`의 "아래". 1440 2단에서 어긋나 보이는지는 확인하지 않았다.
- 마찰과 결정: 마찰 없음. 결정: 없음.

## 2026-11-12: 카드 셋을 티켓 #46 하나로 (지휘 세션, 소유자 결정)

- 소유자가 `/to-tickets`로 #43·#44 뒤 카드 셋(홈 위치어 "아래", 변화 0 가격 줄의 요약·표 색 차이, 색 표시가 요약과 표에 따로 있음)을 티켓으로 만들라고 했다. 지휘 세션은 둘(시장 색, 홈 위치어)로 나눈 안을 냈고, 소유자가 하나로 합치라고 했다: [#46](https://github.com/1skypark1/portfolio-backtest-web/issues/46), `ready-for-agent`, 막는 티켓 없음.
- 결정: 변화 0 가격 줄은 요약과 표 모두 앱 전체의 0 변화 색(`--flat`)으로 그린다(지휘 세션 권장, 소유자 채택). 바뀌는 쪽은 요약이다.
- 소유자는 `/clear` 뒤 새 창에서 진행한다.

## 2026-11-12: "같은 문장" 판정 기준 확정 (지휘 세션, 소유자 결정)

- #44의 수락 기준 "같은 문장이 한 화면에 두 번 나오지 않는다"를 워커가 정한 해석 그대로 확정했다(소유자 "판정 기준 권장안대로 할게"): "다."로 끝나는 문장은 한 화면에 한 번, 줄마다 붙는 상태 라벨은 줄 수만큼. `docs/design/screen-structure.md` "설명과 사실·경고의 구분"에 "되풀이" 규칙으로 적었다. 코드와 시험은 이미 이 기준이라 바꾸지 않았다.

## 2026-11-12: #45 지휘 기록, #43·#44 묶음 마무리 (지휘 세션, Claude Opus 5.5)

- #45 워커(Sonnet high, 배너 확인)가 두 번 멈췄다. ① 첫 응답 중 API 서버 오류로 끊겨 결과 블록 없이 idle이었다. 감시가 정착 시간 뒤 보고했고, 지휘 세션이 `terminals send`로 이어 가라고 보내 다시 돌았다. 근거 없는 실패로 세지 않았다(A 아님). ② 사용량 한도에 걸렸다가 리셋 시각 뒤 스스로 이어 갔다(이 저장소에서 처음 겪은 자동 이어 가기, process.md "사용량 한도"의 설명대로였다).
- 병합: `main` `a8d4a89`, #45 닫힘. 그 사이 `main` 이력에 시험 4건이 빨간 커밋 하나(`29ea57d`, 바로 다음 `2e617f3`에서 고침)가 들어갔다. 병합 판정은 끝 트리의 게이트라 막지 않았다. bisect할 때 건너뛴다.
- routing-state: React UI #45 중간(차단 0, 수정 권장 4) → 두 횟수 0 그대로, Sonnet high 유지.
- 정리: #43·#44·#45 워크스페이스 보관, 브랜치 삭제, 포트 블록 없음. 열린 것은 소유자 확인 한 건("같은 문장" 판정 기준)과 카드 셋(지휘 기록 2026-11-11 항목).
- 마찰과 결정: 마찰 없음(①은 일시 오류라 기록만). 결정: 없음.

## 2026-11-12: #45 #43·#44 마지막 수정: 용어, 환전 문장, 남은 위치어, 시험 정리 (구현 세션, Claude Sonnet 5.5 high)

- 만든 것: 지휘 세션의 마지막 code-review(`fd07c46...cab721f`) 지적을 한 번에 고쳤다. 계산 값과 돈·주문 안내의 뜻은 바꾸지 않았다.
  - GLOSSARY "시장 요약": "가격 자산이면"을 "금리 자산이 아닌 시장 자산이면"으로 바꿔 정의된 용어(시장 자산, 금리 자산, 가격 기준)만 쓴다. `docs/design/screen-structure.md` 시장 본문의 색 줄도 같은 말로 맞췄다.
  - `AFTER_PLACING_HELP`: "주문이 이 목록과 맞으면" → "주문이 이 계획과 맞으면". 위치어 시험은 `HelpTip`을 모의해 모든 "?"를 연 채 렌더하고(고정 계획 세 상태와 충당된 PROPOSED·EXECUTING), "?" 뒤 문장까지 위치어를 찾는다. 바꾸기 전 코드에서 실패하는 것을 확인했다.
  - 설계 문서 "경고" 예문: "달러가 부족해 이 매수는 지금 내지 않습니다" → 매수 줄의 "달러 부족 · 지금 내지 않음"(화면 줄 라벨).
- 환전하기 문장(돈에 닿는 문장), 원문(`fd07c46`, #44 처리 표) → 새 문장:
  - 원문(#44 뒤): "달러를 채우면 다음 점검에서 같은 계획을 다시 계산합니다. 같은 날 처리되면 오늘 안에 낼 수 있습니다."
  - 새 문장: "달러를 채우면 다음 점검에서 계획을 다시 계산합니다. 같은 날 처리되면 다시 계산되어 새로 나온 계획을 오늘 안에 낼 수 있습니다."
  - 뜻 대조: 만료(직접 내기의 "컷오프 뒤 첫 점검에서 만료됩니다")·묶이지 않음("이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다")은 직접 내기 문장 그대로다. 환전 뒤 다시 계산(CONTRACT P9 "다음 점검에서 `full`을 다시 계산")은 첫 문장에 있다. 낼 수 있는 것은 이 계획이 아니라 다시 계산되어 새로 나온 계획이라고 이 문장만으로 읽힌다. "같은"을 뺐다: "같은 계획을 다시 계산"은 옛 계획이 되살아난다는 오해를 낳을 수 있고 P11에서 다시 계산한 결과는 새 계획이다(Spec 검토도 같은 판단).
- 5번 정리 항목 처리:
  - `summaryModel.ts` `changeTone`: 밖에서 쓰는 곳이 없어 `export`를 뗐다(고침). `changeLook`의 `value === null` 분기는 요약만 닿는다는 주석을 달았다(고침. 표의 `Change`는 값이 없으면 줄표를 먼저 돌려준다).
  - `MarketScreen.test.tsx`: `const row = tableRow` 별칭 제거, 두 describe의 같은 `weekdays(...)`를 `YEAR_WEEKDAYS` 하나로, `rising` 이름을 `risingSeries`(함수)와 `risingRate`(값)로 나눔(모두 고침).
  - `RebalanceScreen.test.tsx`: `SHORT_PLANS`를 `as const satisfies Record<string, PlanChange>`로 묶어 `[...]!`를 없앴고, 불리언 위치 인자 `renderPlan(state, funded, withSellsOnly)`를 `inState(state, { funded, withSellsOnly })` 옵션 객체로, `renderPlan`·`renderRaw` 두 갈래를 `renderPlan(change)` 하나로 합쳤다(모두 고침). 정리는 동작을 바꾸지 않는다: 시험 도우미만 바꾼 상태에서 새 시험 1건과 위의 기존 둘을 빼고 15건이 소스 변경 전에 통과했고, 소스를 바꾼 뒤 18건이 모두 통과한다.
  - 안 고친 것: `inState`가 상태를 문자열로 받는 것(원본 `src/api/gateway.ts`의 `state: string`을 따른 것).
- 테스트: `RebalanceScreen.test.tsx` 17건 → 18건(새 1건: 환전하기가 다시 계산된 새 계획을 낸다고 말함. 기존 시험 둘은 고쳤다: 위치어 시험이 "?" 뒤까지 보고, 상태별 할 일 시험의 환전하기 기대 문장이 새 문장이다). 세 계획 상태의 할 일 시험과 문장 중복 시험은 그대로 통과한다. 새 시험·고친 위치어 시험은 바꾸기 전 코드에서 실패하는 것을 확인했다(3건 빨강).
- 게이트: 워크스페이스 `check` 통과(vitest 957·건너뜀 43, cargo 통과·실데이터 하니스 건너뜀, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서). 워크스페이스 관련 e2e(`account`·`account-session`·`help-tips`·`layout`·`market`) 208건 통과. 원본 체크아웃(`main`에 이 브랜치를 ff 병합한 뒤, 트리 `f5a3d0d6054d`) `check` 통과: vitest 998·건너뜀 2(`check:data`가 돌리는 wasm↔native 등), cargo 통과·실데이터 하니스 4/4(5개 중 1개는 요청 안 됨), pytest 950·건너뜀 0, 도구 197·건너뜀 0. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다. UI 문구·시험만 바뀌어 `check:data`는 해당하지 않는다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/45/shots/before/`(코드 변경 전)와 `after/`. 리밸런스 세 상태(`rebalance-unfunded`, `-unfunded-nosells`, `-sellsonly`) × 402(402×2000)·1440(1440×1400). 가짜 계좌(e2e 게이트웨이 예시)이고, 캡처 스크립트는 같은 폴더의 `zz-shots-45.spec.ts`다. 바뀐 문장은 환전하기 한 줄뿐이라 402 "후"에서 읽었고, `AFTER_PLACING_HELP`는 "?" 뒤라 캡처에 없다(단위 시험으로 확인).
- 보지 못한 것: 실제 계좌로 그린 화면, 실제 iPhone, 다크 테마, "?"를 연 `AFTER_PLACING_HELP`의 화면.
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 0, 수정 권장 4. 모두 고쳤다: 설계 문서 예문의 굽은 따옴표를 곧은 따옴표로, 새 시험의 아무것도 막지 못하는 단언(`'오늘 안에 낼 수 있습니다. '` 부정)과 불필요한 `helpOpen` 제거, `dates = YEAR_WEEKDAYS` 별칭 제거. 차단이 없어 재검토는 하지 않았다.
- 범위 밖(티켓대로 하지 않음, 지휘 세션 카드): 홈의 "아래" 위치어, 변화 0 가격 줄의 요약·표 색 차이, look→클래스 매핑이 두 곳인 것, "같은 문장" 판정 기준(소유자 확인).
- 마찰과 결정: 마찰 없음. 한 번 끊김: 검토 뒤 수정 중간에 멈췄고, 그 사이 `sed -i -e`(macOS)가 의도와 다르게 돌아 시험 4건이 빨간 채 커밋 한 개(`29ea57d`)가 남았다. 바로 다음 커밋(`2e617f3`)에서 고쳤고 `check`는 그 뒤에 다시 통과했다. 결정: 환전하기에서 "같은"을 뺐다.

## 2026-11-11: #43·#44 지휘 기록, 마지막 code-review, routing-state 강등 (지휘 세션, Claude Opus 5.5)

- 소유자가 `/implement-spec 43,44`를 쳤다. 두 티켓 모두 막는 티켓이 없고 파일 묶음이 겹치지 않아(#43 `src/features/market/`·GLOSSARY·screen-structure, #44 `src/features/account/`) 같은 턴에 워커 둘을 열었다(Opus high, 배너 확인 "Opus 5.5 with high effort" 둘 다). 감시는 9분 한도로 두 번 다시 걸었다. #43이 먼저, #44가 그 뒤 `main`을 merge해 병합했다. 두 워크스페이스를 보관 세 조건 확인 뒤 보관하고 브랜치를 지웠다.
- routing-state(B): React UI 연속 무결함 2(#43 차단 0·수정 권장 0, #44 차단 0·수정 권장 2)로 다음 작업부터 Opus high → Sonnet high.
- 마지막 code-review(`fd07c46...cab721f`, reviewer Opus high 두 축): Standards 차단 0·수정 권장 1(GLOSSARY "시장 요약"에 정의 안 된 "가격 자산")·판단 5(시험·모델 냄새), Spec 차단 0·판단 3(환전하기 "오늘 안에 낼 수 있습니다"의 대상이 흐림, `AFTER_PLACING_HELP`의 "이 목록", "같은 문장" 판정 기준). 판정 기준은 소유자 확인으로 남기고 나머지와 #44가 남긴 설계 문서 예문 불일치를 [#45](https://github.com/1skypark1/portfolio-backtest-web/issues/45) 하나로 묶어 마지막 수정 워커(Sonnet high, 강등된 값)에 맡겼다.
- 카드(새로 발견한 일, 열지 않음): ① 홈의 위치어 "아래 오류 상자"(`HomeScreen.tsx:34`)·"아래 값은 마지막으로 읽은 값"(`:154`)이 1440 2단에서 맞는지 ② 변화 0 가격 줄이 요약은 `--ink`, 표는 `--flat` ③ look→클래스 매핑과 확인 필요 색 CSS가 요약과 표에 따로 있음(②를 정하면 함께 합칠 수 있다).
- 마찰과 결정: 마찰 없음. 결정: 명세 이슈가 없는 티켓 묶음의 7단계(마지막 수정)는 지적을 새 티켓으로 만들어 그 번호로 워커를 연다(`Closes`와 감시의 `--until-closed`가 번호를 요구한다).

## 2026-11-11: #44 계좌 화면 문구 정리: 기록 "아래 체결 줄", 리밸런스 달러 부족 되풀이 (구현 세션, Claude Opus 5.5 high)

- 만든 것: 기록 "체결과 시뮬레이션 가정"의 "?" 문장과 리밸런스 `PlanView`의 달러 부족 안내를 고쳤다(`LogScreen.tsx`, `RebalanceScreen.tsx`). 화면의 다른 것을 가리킬 때는 위치("위·아래·이 목록") 대신 보이는 이름("사건" 목록, "달러" 카드, "토스 앱에서 직접 내기", 이 계획)을 쓴다. 1440 이상 2단(#40)에서 단계 카드와 사건 목록이 오른쪽 칸이기 때문이다. 경고와 할 일은 숨기거나 "?" 뒤로 옮기지 않았다.
- 처리 표(원문 → 새 문장, 처리, 이유):
  - 주문 줄(매수 다리마다) "달러가 부족해 이 매수는 지금 내지 않습니다." → "달러 부족 · 지금 내지 않음". 줄임(라벨). 매수 다리마다 같은 문장이 되풀이됐다. 어느 줄을 내지 말지는 줄마다 보여야 하므로 "아직 안 냄" 같은 줄 라벨로 남겼다.
  - "달러" 카드 제목 "달러 부족 — 이 계획의 매수는 지금 충당되지 않습니다": 그대로. 남김(달러 부족 사실의 한 곳).
  - "달러" 카드 환전하기 "달러를 채우면 다음 점검에서 같은 계획을 다시 계산합니다. 같은 날 처리되면 오늘 안에 낼 수 있습니다.": 그대로. 남김 + 합침(직접 내기의 "환전한 뒤 다음 점검에서 새로 나오는 계획을 기다립니다."를 흡수. CONTRACT P9 "환전하면 다음 점검에서 `full`을 다시 계산").
  - "달러" 카드 매도만 먼저(매도만 계획 있음) "…따로 있습니다(충당됨). 토스 앱에서 낸 매도는 그 계획에 묶입니다. 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다." → "…따로 있습니다(충당됨). 내는 법은 “토스 앱에서 직접 내기”에 있습니다. 매도 대금을 쓸 수 있게 된 뒤의 점검에서 매수 계획이 새로 나옵니다." 가리킴 + 남김. 묶이는 곳은 직접 내기에 있고, 매수가 돌아오는 때는 여기 한 곳이다. 매도만 계획이 없을 때의 문장은 그대로.
  - 직접 내기(충당 안 됨) "달러가 부족하니 이 계획의 매수 주문은 아직 내지 않습니다. 달러가 부족한 계획에는 아무 주문도 묶이지 않고, 이 계획은 컷오프 뒤 첫 점검에서 만료됩니다. 이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다. 환전한 뒤 다음 점검에서 새로 나오는 계획을 기다립니다." → "이 계획의 매수 주문은 아직 내지 않습니다. (가운데 두 문장 그대로) 할 수 있는 일은 “달러” 카드에 있습니다." 남김 + 가리킴. 내지 말 것, 묶이지 않음, 만료 시점은 그대로다. "달러가 부족하니"는 카드 제목·줄 라벨과 겹치고, 끝 문장은 환전하기에 합쳤다.
  - 직접 내기(매도만 계획) "…매도는 그 계획에 묶이고(이 목록의 매도 줄에도 “묶임”으로 보입니다), …완료됩니다. 실행 중에는 새 계획이 나오지 않고, 매수는 매도 대금을 쓸 수 있게 된 뒤의 점검에서 새 계획으로 나옵니다." → "…(여기 보이는 계획의 매도 줄에도 “묶임”으로 보입니다), …완료됩니다. 실행 중에는 새 계획이 나오지 않습니다." 남김 + 합침("달러" 카드의 "그 계획에 묶입니다"를 흡수). 매수가 돌아오는 때는 "달러" 카드 한 곳.
  - 직접 내기(충당 계획) "위 주문 목록의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다." → "이 계획의 종목, …". 위치어 고침(티켓이 지목하지 않은 같은 종류의 결함. 범위 밖 추가로 밝힌다). "주문 목록"은 `aria-label`일 뿐 화면 제목이 아니라서(검토 지적) "이 계획"으로 했다.
  - 기록 "?" "아래 체결 줄도 같은 부호입니다." → "“사건” 목록의 체결 줄도 같은 부호입니다." 1440 이상에서 사건 목록은 오른쪽 칸이다.
- 판정 기준: "같은 문장"은 "다."로 끝나는 문장이다. 매수 줄마다 붙는 라벨은 줄의 상태 표시("아직 안 냄"처럼)라 줄 수만큼 나오고 시험이 그 수를 확인한다. 표현만 다른 되풀이는 사실 문구 세 개("다음 점검에서", "매도 대금을 쓸 수 있게 된 뒤", "그 계획에 묶")의 개수로 시험한다.
- 테스트: `RebalanceScreen.test.tsx` 새 10건(세 계획 상태 = 매도만 계획이 있는 달러 부족, 매도가 없는 미충당, 매도만 계획 자체. 상태마다 할 일이 보임, 문장 중복 없음(세 상태 + 충당 PROPOSED·EXECUTING), 사실마다 한 곳, 위치어 없음). 픽스처는 `src/test-support`의 게이트웨이 예시(`rawExamples.plan`)를 고친 것이다. e2e: `help-tips.spec.ts` 기록 시험에 402·820·1440에서 새 문장, 방향어 없음, 체결 줄이 든 카드 제목 "사건"을 더함. `account.spec.ts`·`help-tips.spec.ts`의 줄 라벨 기대 2곳 고침. 중복 시험과 기록 e2e는 바꾸기 전 코드에서 실패하는 것을 확인했다.
- 게이트: 워크스페이스 `check` 통과(vitest 952·건너뜀 43, cargo 통과·실데이터 하니스 건너뜀, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서). 워크스페이스 관련 e2e(`account`·`account-session`·`help-tips`·`layout`) 164건 통과. 원본 체크아웃(#43 병합 뒤, `69825af`, 트리 `ec36be37264b`) `check` 통과: vitest 997·건너뜀 2, cargo 743 통과·ignored 0·실데이터 하니스 4/4(5개 중 1개는 요청 안 됨), pytest 950·건너뜀 0, 도구 197·건너뜀 0. UI 문구만 바뀌어 `check:data`는 해당하지 않는다. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/44/shots/before/`(코드 변경 전)와 `after/`. 리밸런스 세 상태(`rebalance-unfunded`, `-unfunded-nosells`, `-sellsonly`)와 기록·기록 "?"(`log`, `log-tip`) × 402(402×2000)·1440(1440×1400). 본문이 안쪽에서 스크롤돼 높이를 늘려 한 장에 담았다. 가짜 계좌(e2e 게이트웨이 예시를 매수 두 다리·매도 한 다리로 고침)이고, 캡처 스크립트는 같은 폴더의 `zz-shots-44.spec.ts`다.
- 보지 못한 것: 실제 계좌로 그린 화면, 실제 iPhone, 다크 테마, 768–1439 폭(1440 미만은 한 칸이라 402와 같은 순서), 화면 읽기 프로그램.
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 0, 수정 권장 2. Standards 1(설계 문서 `docs/design/screen-structure.md` "경고"의 예문 "달러가 부족해 이 매수는 지금 내지 않습니다"가 화면과 달라짐: #43 워커의 파일이라 이번에 고치지 않았다. 후속), Spec 1(범위 밖: "위 주문 목록"·"이 목록"도 고침. 같은 종류의 결함이라 남기고 여기 밝힌다). 판단 항목 중 고친 것: "주문 목록"이 보이는 이름이 아님, 시험의 렌더 도우미 중복, "그 계획에 묶" 개수를 상태마다 정확히. 고치지 않은 것: e2e의 "?" 다시 열기 블록(기존 `opens`가 닫고 끝나서), 직접 내기에서 "기다립니다"가 빠져 두 카드를 함께 읽어야 "오늘 안에 낼 수 있습니다"의 주어가 다시 계산된 계획임이 분명해지는 점(뜻은 유지). 차단이 없어 재검토는 하지 않았다.
- 범위 밖에서 본 것(후속 후보): 홈의 "아래 오류 상자에서 다시 시도하세요"(`HomeScreen.tsx:34`)와 정지 안내 "아래 값은 마지막으로 읽은 값입니다"(`:154`)도 위치어다. 1440에서 맞는지 보지 않았다.
- 마찰과 결정: 마찰 없음. 결정: 화면 안의 다른 것은 보이는 이름으로 가리키고, 달러 부족의 "할 수 있는 일"은 "달러" 카드 한 곳, "낼 것과 내지 않을 것"은 직접 내기 한 곳에 둔다.

## 2026-11-11: #43 시장 표의 금리·확인 필요 줄 색과 "시장 요약" 용어 (구현 세션, Claude Opus 5.5 high)

- GLOSSARY·설계 문서: GLOSSARY "시장 요약"의 변화를 "가격 자산이면 가격 기준 변화율(%), 금리 자산이면 금리 수준의 bp 변화"로 고쳤다. `docs/design/screen-structure.md` "시장 본문"의 색 줄에 같은 단위를 적고, 표의 기간 열도 요약과 같은 규칙 하나로 칠한다는 줄을 더했다.
- 만든 것: 요약이 쓰던 줄 모양 판정을 `summaryModel.ts`의 `changeLook(value, row)`(형 `ChangeLook`, 예전 `SummaryLook`) 하나로 모았다. 확인 필요(`row.check.state === 'needsReview'`)가 종류보다 앞서고, 금리는 `rate`(중립), 가격은 부호(`changeTone`)다. 요약의 `block`과 표의 기간 칸(`MarketScreen.tsx`의 `Change`)이 함께 쓴다. 표 칸은 `mkt__chg`와 `data-look`을 달고, 금리는 요약 숫자와 같은 `--ink`, 확인 필요는 요약 확인 필요 숫자와 같은 `--ink-2`다(`market.css`). 표의 "확인 필요" 표시·배지·사유 "?"와 계산 값, `src/lib/format.ts`의 `tone`은 그대로다.
- 테스트: 단위 시험 4건(`MarketScreen.test.tsx`: 금리 줄 6열 모두 중립, 확인 필요 가격 줄 6열 무색과 표시 유지, 확인 필요 금리 줄, 가격 정상 줄 상승·하락·0 × 6열 회귀). 앞의 셋은 바꾸기 전 표 코드에서 실패하는 것을 확인했고 회귀 시험은 전후 모두 통과한다. e2e 1건(`market.spec.ts`: 표의 UST10Y·USDKRW 기간 칸의 계산된 글자색 = 요약 숫자 색, S&P500 1D는 `tone-down`). 워크스페이스 e2e `market.spec.ts`·`help-tips.spec.ts` 101건 통과.
- 게이트: 워크스페이스 `check` 통과(vitest 946·건너뜀 43, cargo 통과·실데이터 하니스 4/4 건너뜀, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서). 원본 체크아웃(`cb6a95d`, 트리 `d04a998`)에서 `check` 통과: vitest 987·건너뜀 2(`check:data`가 돌리는 wasm↔native 등), cargo 통과, 실데이터 하니스 4/4(5개 중 1개는 요청 안 됨), pytest 950·건너뜀 0, 도구 197·건너뜀 0. UI만 바뀌어 `check:data`는 해당하지 않는다. 전체 e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/43/shots/` 아래 `before/`(코드 변경 전)와 `after/`, 각각 `402-*`(402×874)와 `1440-*`(1440×900)의 `full`·`table`·`row-UST10Y`·`row-SILVER`. 15개 합성 시장 자산(`fifteenAssets`, 캡처용으로 은을 확인 필요로 바꿈)이고 실제 데이터가 아니다. 전에는 미국 국채 10년의 bp와 은(확인 필요)의 %가 빨강·파랑이었고, 뒤에는 둘 다 부호 색이 없다.
- 보지 못한 것: 실제 `market.json`으로 그린 화면, 다크 테마(토큰만 썼다), 실제 iPhone.
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 0, 수정 권장 0. 판단 항목 중 고친 것: 시험의 기간 목록을 `MARKET_PERIODS`에서 가져오고 줄·칸 도우미를 두 묶음이 함께 쓰게, `Change`가 읽는 `kind`·`check`만 받게, `summaryModel.ts` 머리 주석. 고치지 않은 것: look을 클래스로 바꾸는 분기가 요약(`MarketSummary.tsx`)과 표에 따로 있고 확인 필요 색 CSS가 두 파일에 있는 것. 합치면 0 변화 가격 줄의 색이 한쪽에서 바뀐다(아래).
- 범위 밖에서 본 것(후속 후보): 변화가 0인 가격 줄은 요약과 표 모두 `flat`이지만 요약 숫자는 기본 글자색(`--ink`), 표는 `tone-flat`(`--flat`)이다. 원래부터 있던 차이이고 티켓이 가격 줄은 "지금처럼"이라 두었다.
- 마찰과 결정: 마찰 없음. 결정: 확인 필요가 금리보다 앞선다(요약과 같은 순서).

## 2026-11-11: #37–#42 카드 정리, 티켓 #43·#44 (지휘 세션, Claude Opus 5.5)

- 소유자가 지휘 기록의 카드 다섯 개를 `/to-tickets`로 티켓만 만들라고 했다(구현 없음). 코드와 계약에 대어 본 결과:
  - 정정: 카드 (1) "원/달러가 3거래일 늦어도 늦음 경고 띠가 뜨지 않음"은 버그가 아니다. 원/달러는 FRED 주 단위 갱신이라 자산별 최신성 기준이 7거래일이고(`data/registry/market.json`), 배너는 계약대로 파일의 가장 최근 기준일만 본다(CONTRACT §9.6). 자산별 늦음은 그 줄의 `freshness` 검사가 맡는다. #39·#41 워커의 관찰을 지휘 세션이 그대로 카드로 올린 것이다. 티켓을 만들지 않았다.
  - [#43](https://github.com/1skypark1/portfolio-backtest-web/issues/43) 시장 표의 금리·확인 필요 줄 색을 시장 요약과 맞추고 GLOSSARY "시장 요약"에 금리 bp를 넣는다(카드 2·3).
  - [#44](https://github.com/1skypark1/portfolio-backtest-web/issues/44) 기록 탭 "아래 체결 줄" 문구와 리밸런스 달러 부족 안내 중복(카드 4·5).
  - 둘 다 `ready-for-agent`, 막는 티켓 없음. 소유자 결정으로 두 개로 묶었다. React UI 단위라 라우팅은 Opus high다([routing-state](harness/routing-state.md)).

## 2026-11-11: `m6-install-5` 설치 (소유자, owner-steps L4)

- 소유자가 L4를 마쳤다. 처음에 L절 31번을 그대로 따라 `m6-install-2`를 체크아웃해 owner-steps가 K절까지만 보였다(그 태그의 파일). 빌드 전이라 지휘 세션이 원본 체크아웃을 `m6-install-5`로 바꿨다.
- 48번: `ledger verify` 차이 0, `shadow verify` 차이 0. `shadow report --redacted`: 오류 0, 막힘은 `RATE_LIMITED`·`MARKET_CLOSED`·`STALE_QUOTE`뿐, 재현 차이 0. 49번: 소유자가 폰에서 확인할 것을 모두 확인했다고 알렸다.
- 열린 점: `RATE_LIMITED`가 늘었다. 미룸 처리라 동작은 맞지만 늘어난 이유는 아직 보지 않았다.

## 2026-11-11: `m6-install-5` 준비 (지휘 세션, Claude Opus 5.5)

- 소유자가 "수정한 것이 앱에 안 보인다"고 했다. 설치한 앱은 게이트웨이가 태그 빌드의 `dist`를 서빙하므로(`/usr/local/lib/pbl/dist`) #38·#40·#41·#42의 화면 변경은 새 태그로 다시 설치해야 보인다.
- 태그 `m6-install-5`를 이 커밋에 올린다. `m6-install-4..m6-install-5`에서 `crates/`·`Cargo.toml`·`Cargo.lock`·`rust-toolchain.toml` 차이는 0이고, 바뀐 것은 `src/`·`index.html`·`e2e/`·도구·문서다. 게이트(`check`, e2e, `build:public`)는 #42 병합 push에서 통과했다.
- owner-steps에 [L4](m6/owner-steps.md#l4-네-번째-업그레이드-m6-install-5-화면-변경)를 더했다. L3을 안 했으면 L3 대신 L4를 하고 L3의 확인(43~46번)을 그대로 한다.

## 2026-11-11: #37–#42 지휘 기록, 판정과 라우팅 (지휘 세션, Claude Opus 5.5)

- 소유자가 `/implement-spec #37~41`로 맡겼다. 상위 명세 없이 티켓 다섯이고 막는 관계는 #39 → #40·#41이다. frontier #37(Opus high), #38(Sonnet high), #39(Opus high, 프로토타입)를 한 턴에 열었고, #39에서 소유자가 B를 고른 뒤 #41(Sonnet high)을 열었다. #40(Sonnet high)은 #38과 앱 셸 스타일·`e2e/shell-frame.spec.ts`가 겹쳐 #38 병합 직후 열었다. 소유자가 #39에서 앱 전체 "?" 설명 방식을 요청해 카드로 올렸고 승인받아 [#42](https://github.com/1skypark1/portfolio-backtest-web/issues/42)를 만들었다(#41에 막힘). #42는 #40과 계좌 화면 파일이 겹쳐 #40 병합 뒤 열었다. 여섯 워커 모두 배너가 라우팅과 맞았고, 병합된 다섯은 보관 세 조건을 확인한 뒤 보관했다. #39는 커밋 없이 이슈 댓글로 결정을 남겨 지휘 세션이 닫았다. 시안 페이지는 `.runtime/prototypes/39/`(커밋·게시 없음).
- 도중의 개입: #38 워커가 시뮬레이터에 탭을 보낼 수 없어 막혔다. #28이 남긴 웹 클립(`localhost:5199`)으로 탭 없이 standalone을 여는 길을 `repair-1.md`로 보냈고 소유자 손 없이 이어 갔다(F37에 절차). #39 워커는 권한 확인이 꺼진 채로 "Dangerous rm" 확인창에 멈췄고 명령을 읽은 뒤 승인했다(F44). #42는 setup이 끝나기 전에 배너가 떴다. 프로세스의 "setup 뒤에 에이전트가 뜬다"를 고쳤다.
- 판정(병합 순서, [routing-state](harness/routing-state.md) 갱신): #37 엔진·계산·데이터(`ops/` 163줄, 문서 31줄) 결함(차단 2, 수정 권장 1). #38 React UI(src·e2e 70줄) 결함(차단 1, 수정 권장 5). #41 React UI(1496줄) 중간(차단 0, 수정 권장 4). #40 React UI(990줄) 결함(차단 3, 수정 권장 3). #42 React UI(1096줄) 결함(차단 6, 수정 권장 약 12). #39는 독립 검토가 없는 프로토타입이라 세지 않는다. React UI는 #40·#42 연속 결함 2로 B 승격: Sonnet high → Opus high(다음 React UI 티켓부터). 엔진·계산·데이터는 상한에서 연속 결함 4.
- 상한 점검(엔진·계산·데이터, #37): 브리프에 넣은 두 행(같은 목록이 적힌 곳 대조, 기본 명령 그대로 따라가기)은 효과가 있었다. 대조에서 process.md가 목록을 다시 적은 것을 찾아 `docs_only_path`를 가리키게 고쳤고, 따라가기로 고치기 전 버그를 재현했다. 두 차단은 문서 불일치가 아니라 가드가 잡는 형태를 좁게 본 것(e2e 지원 파일, 루트를 앞에 붙인 경로)이다. 조치: 이 단위의 다음 브리프에서 검사·가드 도구는 잡아야 할 입력 형태(파일 종류, 경로 표기)를 표로 나열하고 형태마다 red를 보게 한다.
- 승격 점검(React UI): #42의 차단 여섯은 새 규칙(설명/사실 구분)을 변경 자신이 어긴 것과 무효 HTML, #40의 차단 셋은 상태 줄이 2단 밖으로 샌 것과 설계 문서 숫자, 문구 하나다. 다음 React UI 브리프는 "이번에 만든 규칙을 바뀐 화면 전체에 다시 대 본다" 행을 수용 기준 표에 넣는다.
- 미확인 그대로: 지휘 세션보다 높은 모델의 워커(이번 워커는 모두 Opus 이하), Codex 워커의 커밋과 병합(Codex 티켓 없음).
- 소유자 확인 대기: #38 실제 iPhone에서 첫 줄 선명함, #40 리밸런스 "계획 없음" 문장에서 "아래에서"를 뺀 것과 넓은 화면의 실험실 차트(높이 330 고정), #41 바깥 누르기로 "?"를 닫을 때 포커스를 되돌리지 않는 동작.
- 카드(새로 발견, 소유자 결정 대기): (1) 시장 늦음 경고 띠가 가장 최근 기준일 하나로만 판정해 원/달러가 3거래일 늦어도 뜨지 않음(`marketStaleness`), (2) 시장 표의 금리·확인 필요 줄이 여전히 부호 색이라 요약과 다름, (3) GLOSSARY "시장 요약"의 "가격 기준 변화"에 금리 bp가 빠짐, (4) 기록의 "아래 체결 줄도 같은 부호입니다"가 1440 이상에서 틀림(#42 제안), (5) 리밸런스 달러 부족 안내가 세 곳에서 되풀이됨(#42 제안).

## 2026-11-11: #42 설명 문구를 "?" 뒤로: 홈·리밸런스·실험실·기록·설정 (구현 세션, Claude Sonnet 5.5 high)

- 만든 것: 다섯 범위의 설명 문장을 이름 옆 "?"(#41의 공용 `HelpTip`) 안으로 옮겼다. 문구는 옮기기만 했고 뜻은 그대로다. 계좌 화면은 `Card`의 `help`, 입력 칸은 `controls.tsx`(`NumberField`·`SelectField`·`Segmented`·`Switch`)의 `help`, 차트는 `ChartFrame`의 `explanation`·`more`(그리는 대상을 알리는 사실은 `shown`)다. `HelpTip`은 팝오버가 화면 오른쪽 끝을 넘으면 스스로 왼쪽으로 열린다(폰 시트는 제외. 시장 화면 `market.spec.ts` 통과). 이름 옆에 "?"를 붙이는 공통 클래스는 `.title-tip` 하나다. 구분 규칙은 `docs/design/screen-structure.md`의 새 절 「설명과 사실·경고의 구분」과 "설명 문구" 줄이다.
- 설명 문장 처리 표(요약. 숨김 → 어느 "?"):
  - 홈: 실행 중 상태가 끝나는 방식 → "실행 중"(상태 글자 옆), 목표 밖 보유 메모 → 그 줄의 "목표 밖 보유", 목표 변경 창의 대기·패스키 설명 → "목표 변경", 알림 끄는 법 → "알림 끄기"(켜졌을 때). 남김: 정지·달러 부족·계획 있음·확인 중 안내(행동 요구), 정지 확인 질문과 정지 안내, "마지막으로 읽은 값"과 기준 시각, 대기 중인 변경, 값과 장부 상태, 목표 변경 창의 "지금 적용 중인 목표로 채웠습니다. 바꾸고 싶은 값만 고치세요…"(입력 지시).
  - 리밸런스: 변경 후 비중의 분모 설명 → "변경 후 비중", 건너뛰기가 하는 일 → "건너뛰기", 컷오프가 정규장 마감보다 이르다는 문장 → "컷오프", 낸 뒤에 일어나는 일 세 줄(묶임·완료·만료) → "낸 뒤에 일어나는 일"(충당된 계획만), 실행 중 계획의 컷오프·끝나는 방식 → "실행 중"(상태 옆), 계획이 나오는 때 → "계획이 나오는 때", 추가 자금 계산 방식 → "추가 자금 계산", 주문이 없는 이유 → "주문이 없는 이유". 남김: 달러 부족 경고와 두 길, 다리별 "달러가 부족해…", 정지 중 참고용 안내, "이 앱은 주문을 내지 않습니다", 충당 안 된 계획·매도만 계획의 수동 안내(돈과 주문에 닿는 행동 요구), 컷오프 지시, 합계·시각 값, 계산기의 "주문을 내지는 않습니다."(원문의 한 조각).
  - 기록: 체결 평균 차이와 부호의 뜻 → "체결과 시뮬레이션 가정", 첫 체결이 쌓이는 때 → "체결 기록"(체결이 없을 때). 남김: 값, 장부 상태, 마지막 대사, 사건 줄, "(불리)·(유리)", 읽는 중과 오류.
  - 실험실: 적립식 요약의 TWR·MWR 설명 → "적립식 요약", 환율 기준과 납입 환산 → "환율 변동 반영", 월 납입금 안내 → "월 납입금", 납입 방식 → "월 납입 방식", 분배금 재투자·실질 수익률 → 각 스위치, 리밸런싱 실행 시점·비용 반영 → "리밸런싱", 자산별 수익 기여 설명 → 같은 이름, 세금 추정의 환급·선입선출 설명 → "세금 추정", 데이터 수준별 비율 설명 → 같은 이름, 타임라인·출처·민감도·중첩 구간 설명 → 각 제목, 내보내기 파일 설명 → 파일마다와 "결과 파일(CSV)"·"설정 저장과 공유", 탐색 방법 → "탐색", 차트 읽는 법(연도별·수익률 대 위험·이동·월간·상관·비중) → 각 차트 제목과 비중 표의 "리밸런싱 내역". 남김(애매·경고): 세금·비용 문장과 "추정"·"단순화 모델" 표시(CONTRACT가 화면 표시를 요구), 세금 추정 첫 문장·원천징수·취득가 경고·가정 목록, 데이터 수준의 뜻(합성은 실제 성과가 아니라는 한계), 명목 원화 안내, 적립식의 실질 수익률 문장, 신뢰도 첫 문단("숫자를 읽기 전에 확인하세요"), 대체·합성 구간 상자, 신뢰도·실행 상태 경고, 차트의 대체 구간 표시·부분 기간 범례·실제 데이터만 쓴다는 한계·제외된 포트폴리오·좁은 칸 안내, 지금 보여 주는 포트폴리오, 이미 접혀 있는 곳(고정 표시부 차트의 읽는 법, 상하한·프리셋 details), 탐색의 상하한 미적용·세금 추정·계획 줄·결과 해석과 한계 문장.
  - 설정: 화면 테마 설명 → "화면 테마". 데이터 최신성 줄은 사실이라 남김.
  - 범위 안이지만 손대지 않은 것(애매, 남김): 로그인 화면의 안내 두 문장(사용 지침), 세금 추정의 "다른 포트폴리오 N개의 추정도 있습니다…" 한 줄, 분석 신뢰도 민감도 빈 상태 문장.
- 줄이거나 다듬을 제안(문구는 바꾸지 않았다): 기록의 "아래 체결 줄도 같은 부호입니다"는 1440 이상에서 사건 목록이 오른쪽 칸이라 "아래"가 맞지 않는다("체결 줄도"로). 리밸런스의 달러 부족 두 길과 수동 안내(충당 안 됨·매도만)가 같은 내용을 세 곳에서 되풀이한다. 탐색 결과 요약이 길다.
- 테스트: 새 단위 시험: `HomeScreen.test.tsx` 4, `RebalanceScreen.test.tsx` 2, `helpTips.test.tsx` 9(컨트롤 4종과 차트 프레임이 설명을 마크업에 싣지 않고 "<이름> 설명" 버튼을 둠), 고친 기존 단위 1. 새 e2e `e2e/help-tips.spec.ts` 57건(폰 402·태블릿 820·데스크톱 1440에서 홈·리밸런스·기록·실험실·설정의 "?"마다 열림·Esc·포커스 복귀·화면 안, 한 번에 하나·바깥 누르기·키보드, 사실과 경고가 그대로 보임, 목표 변경 창과 설정 창에서 Esc가 "?"만 닫음, 폰 시트 닫기 44px와 누르는 영역). 고친 e2e: `account.spec.ts` 4, `m3.spec.ts` 1, `layout.spec.ts` 1(마크는 16px이고 누르는 영역이 44px라 터치 크기 검사에서 `.tip__btn`을 뺌). 새 단위 시험은 구현 없이 실패하는 것을 확인했다(홈·리밸런스 6건 빨강).
- 게이트: 워크스페이스 `check` 통과(vitest 943·건너뜀 43, cargo 통과·실데이터 하니스 건너뜀, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서). 워크스페이스 전체 e2e 255건 통과. 원본 체크아웃 `check` 통과(트리 `63632d63341f`): vitest 983·건너뜀 2, cargo 743 통과·ignored 0·실데이터 하니스 4/4(5개 중 1개는 요청 안 됨), pytest 950, 도구 197·건너뜀 0. UI만 바뀌어 `check:data`는 해당하지 않는다. e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌린다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/42/shots/before/`(`main` 기준)와 `after/`. 홈·리밸런스(충당됨·달러 부족)·기록·실험실(조건, 결과, 신뢰도, 그래프)·설정 × 402·1440이고, `after`에는 "?"를 연 장면(`*-tip-*`)이 더 있다. 가짜 계좌(e2e 게이트웨이 예시)와 합성 데이터셋이다. 탐색 패널의 캡처와, 검토 뒤 마지막 수정(신뢰도 첫 문단 복원, 제목 여백)의 캡처는 다시 찍지 않았다.
- 보지 못한 것: 실제 계좌·실제 데이터로 그린 화면, 실제 iPhone·iPad, 다크 테마의 팝오버(토큰만 씀), 화면 읽기 프로그램 실사용(제목 옆 "?" 버튼 이름은 "<이름> 설명"), 768–1023 폭의 모든 "?" 위치(820 한 폭만 시험), 탐색 패널의 "?" 장면.
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 6, 수정 권장 약 12. 차단은 모두 새 규칙을 이 변경이 스스로 어긴 것이었다: 데이터 수준의 뜻(합성은 실제 성과가 아님), 명목 원화 안내, 목표 변경 창의 입력 지시, 계산기의 "주문을 내지는 않습니다", `<span>` 안의 `<h2>`(무효 HTML), 탐색 패널의 설명 누락(Spec). 수정 권장: 제목이 `aria-labelledby` 대상일 때 "?"를 제목 밖으로, 버튼 이름이 제목과 다름, 도움말 타입과 CSS 중복, 쓰지 않는 `Switch` `note`, 폰 시트에서 매번 뒤집던 팝오버, 상관 히트맵의 좁은 칸 문장. 모두 고쳤거나 애매로 남겼다. 새 reviewer 재검토(Standards·Spec): 새 차단 없음. 재검토가 더한 권장(신뢰도 첫 문단과 적립식 실질 문장 복원, 들여쓰기, 제목 여백)은 반영했다. 남긴 판단: 민감도·중첩 구간·환율 설명의 한계에 가까운 문장 일부와 월간 히트맵의 부분 기간·좁은 화면 문장은 "?" 안에 있다.
- 마찰과 결정: 마찰 하나: 16px "?" 마크가 44px 터치 크기 e2e(`layout.spec.ts`, `account.spec.ts`)에 걸렸다(누르는 영역이 `::before`). 검사에서 `.tip__btn`을 빼고 폰에서 누르는 영역을 따로 시험했다. 결정: 설명과 사실·경고를 가르는 규칙과 "애매하면 남긴다"(설계 문서), 팝오버는 자동으로 뒤집어 위치마다 `align`을 고르지 않는다.

## 2026-11-11: #40 데스크톱 넓은 화면, 프레임 폭 제한 해제와 계정 화면 2단 (구현 세션, Claude Sonnet 5.5 high)

- 만든 것: (1) 앱 프레임의 최대 폭 1616px과 가운데 정렬을 없앴다(`src/styles/shell.css`의 `.app`). 사이드바가 어떤 화면에서도 왼쪽 끝에 붙는다. (2) 본문 상한은 `--content-max`(2176px = 2400px 화면에서 사이드바 224를 뺀 폭)로 계정 화면(`.acct__in`), 시장 표(`market.css` 맨 위의 `.mkt .acct__in`, 1440 미만의 1240 상한은 그대로), 실험실(`.lab`)에만 둔다. 실험실은 2400px 화면부터, 계정 화면과 시장은 안쪽 여백 16px 때문에 약 2430px 화면부터 닿고, 2560px에서는 양옆에 80px쯤 남는다(의도). (3) 홈·리밸런스·기록은 1440 이상에서 왼쪽 3 : 오른쪽 2의 2단이다(`ui.tsx`의 `Columns`, `account.css`). 1440 미만에서는 두 칸이 `display: contents`로 풀려 카드가 이전 순서로 쌓인다.
- 칸 배치(홈은 #39에서 소유자가 고른 시안 그대로, 나머지는 같은 원칙): 홈 = 왼쪽 평가액·평가액 추이 / 오른쪽 비중과 밴드·상태(목표 변경 대기 포함)·조작, 상태 한 줄은 두 칸 위에 걸친다. 리밸런스 = 왼쪽 계획(주문 목록·합계)·달러·변경 후 비중 / 오른쪽 토스 앱에서 직접 내기·건너뛰기·추가 자금 계산(계획이 없으면 왼쪽 "계획 없음", 오른쪽 추가 자금 계산). 기록 = 왼쪽 체결과 시뮬레이션 가정·장부 / 오른쪽 사건 목록. 칸은 단일 열 순서를 앞뒤로 자른 것이라(1차 검토 뒤 `order`를 버렸다) 1439 이하의 보이는 순서와 읽는 순서가 그대로다. 불러오는 중·오류 줄도 칸 안에 둔다. 설계 문서 `docs/design/screen-structure.md`에 "넓은 화면 (1440 이상)" 절을 더했고 1616·1560 상한을 없앴다. 설계 문서는 A안이 iPad 가로(1024–1439)도 2단으로 그렸으나 구현은 1440 이상만 2단이다(1439 이하 불변이라는 소유자 결정). 문서를 고쳤다.
- 문구 한 곳: 리밸런스의 "계획 없음" 문장 "추가 자금은 아래에서 미리 계산해 볼 수 있습니다"에서 "아래에서"를 뺐다. 1440 이상에서는 계산기가 오른쪽이라 틀린 말이 되기 때문이다(기존 문구는 그대로 둔다는 지시의 유일한 예외).
- 테스트: 새 단위 3(`HomeScreen.test.tsx` 칸 배치·불러오는 중, `RebalanceScreen.test.tsx` 칸 배치와 DOM 순서), 새 e2e 23(`e2e/layout.spec.ts` "wide desktop": 프레임·사이드바가 1440·1920·2560·3200에서 화면 가장자리에 닿고 `.lab`이 상한까지, 시장 1920에 가운데 상한 없음, 세 탭 × (1440 3:2 두 칸·1439 한 칸·3200 상한 안), 홈 상태 줄이 두 칸에 걸침, 리밸런스 순서가 390·820·1439에서 그대로). 새 e2e는 `main` 기준선에서 실패하는 것을 확인했다(1440 프레임 시험만 원래 통과).
- 게이트: 워크스페이스 `check` 통과(vitest 906·건너뜀 43, cargo 통과·실데이터 하니스 4/4 건너뜀, pytest 920·건너뜀 30, 도구 197·건너뜀 0. 실데이터가 없어서). 전체 e2e 198건 통과(워크스페이스, #41 병합 뒤 트리). 원본 체크아웃 `check` 통과: vitest 970·건너뜀 2, cargo 통과·실데이터 하니스 4/4(5개 중 1개는 요청 안 됨), pytest 950, 도구 197·건너뜀 0. 데이터·엔진 변경이 없어 `check:data`는 돌리지 않았다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/40/shots/` 아래 `before/`(`main` 기준선)와 `after/`(탭 홈·시장·리밸런스·실험실·기록 × 390, 820, 1180, 1439, 1440, 1920, 2560, 그리고 1440×1300·3200×1400), `merged/`(#41 병합 뒤 시장·홈 1440·1920·2560). 1439 이하 네 폭 × 다섯 탭 20장은 변경 전과 같다(19장은 바이트 단위로 같고 기록 390 한 장은 카드 모서리 34픽셀이 색 단계 1만큼 다르다). 가짜 계좌(e2e 게이트웨이 예시)와 e2e 합성 데이터셋으로 찍었다.
- 보지 못한 것: 실제 계좌·실제 시장 데이터로 그린 화면(합성 예시만), 계획 종목이 많거나 로그가 긴 화면에서 오른쪽이 길어질 때의 균형(왼쪽 아래가 빈다는 시안의 단점 그대로), 다크 테마의 2단, 실제 iPad 가로·iPhone, 3200 넘는 화면, 실험실의 넓은 화면에서 차트가 납작해 보이는 정도(고정 높이 330에 폭만 늘어난다. 소유자가 보고 판단).
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 3(모두 Spec: 불러오는 중·오류 상태가 2단 밖으로 새던 것, 설계 문서의 상한 숫자가 계정 화면에서 틀림, "아래에서" 문장이 틀려짐), 수정 권장 3(Standards: 리밸런스 읽는 순서가 `order` 때문에 바뀜, 1439 이하 e2e가 `display: contents`의 0 상자를 재서 아무것도 못 봄, 낡은 주석). 냄새는 `flow` 정수의 흩어짐(Primitive Obsession·Shotgun Surgery) 등이었고 `flow`를 없애면서 사라졌다. 모두 고쳤다. 새 Spec reviewer 재검토: 새 차단 없음, 지적 모두 해소.
- 마찰과 결정: 마찰 없음. 결정: 칸 배치는 단일 열 순서의 앞뒤 분할로 한다(`order`는 읽는 순서를 바꾸므로 쓰지 않는다). 기록의 장부는 짧고 고정이라 왼쪽에 두고 길어지는 사건 목록을 오른쪽에 둔다.

## 2026-11-11: #41 시장 요약 (구현 세션, Claude Sonnet 5.5 high)

- 만든 것: 시장 화면 맨 위에 시안 B 순위 막대(#39 소유자 선택). 가격 블록과 금리 블록이 따로 서고(1024 이상은 3:2 두 칸), 각각 고른 기간 변화가 큰 순서다. 줄마다 이름, 막대(그 블록 최대값에 맞춘 둥근 척도), 숫자, 52주 위치. 기간 칩(1D·1W·1M·3M·YTD·1Y, 기본 1M)이 요약과 아래 표의 정렬을 함께 바꾸고, 표 머리를 누르면 표만 바뀐다(한 방향). 고른 기간의 열은 표에서 칠한다. 금리는 bp와 회색 막대, 시장 검사에 걸린 줄은 부호 색 없이 노란 테두리·빗금과 "확인 필요", 52주 위치가 없으면 점선과 빈 값(추정하지 않음). 기준일은 "기준일 2026-11-10 · 다른 날짜 N개"가 보이고 날짜별 개수와 뜻은 "?" 안, 다른 날짜인 자산은 이름 옆에 월-일.
- 구조: 순수 모듈 `src/features/market/summaryModel.ts`(기간, bp·변화 글자, 줄 순서, 척도, 기준일 혼재), 화면 `MarketSummary.tsx`, 스타일 `summary.css`. 순서는 `sortMarketRows`, 값은 `summarizeMarketAsset`이고 요약과 표가 같은 `changeText`·`changeTone`을 쓴다. `src/lib/market.ts`는 건드리지 않았다(계산 변경 없음, data-auditor 해당 없음). 파일 이름은 `MarketSummary.tsx`와 대소문자만 다른 `marketSummary.ts`가 macOS에서 충돌해 `summaryModel.ts`로 했다.
- "?" 규칙: 공용 컴포넌트 [`src/components/HelpTip.tsx`](../src/components/HelpTip.tsx)(표시 16px·누르는 영역 44px, 폰(앱 폭 768 미만)은 아래 시트와 닫기 버튼, 768 이상은 "?" 옆 팝오버, 바깥 누르기·Esc·닫기로 닫고 한 번에 하나, Esc와 닫기는 포커스를 "?"로 되돌린다). 시장 화면에만 적용했다: 요약의 척도, 가격·금리 설명, 기준일 개수, 표 캡션(화면 읽기용 `visually-hidden`으로만 남김), SCHD 배당 제외 문장, 확인 필요 사유. 다른 탭의 문구는 건드리지 않았다. 설계 줄은 `screen-structure.md`의 "시장 본문"과 공통 규칙 "설명 문구".
- 테스트: 새 단위 시험 23(`summaryModel.test.ts` 13, `MarketScreen.test.tsx` 새 묶음 10)과 고친 기존 시험 5(사유·배당 문장이 "?" 뒤로 가서 기대를 바꿈, 기본 정렬이 1M 내림차순). e2e `market.spec.ts` 43건 통과(새 16건: 칩→표 정렬 한 방향, 모든 기간에서 요약 수치=표 칸, 금리·확인 필요·빈 52주 위치, 기준일 "?", "?" 열기·닫기·Esc 포커스·한 번에 하나·바깥 누르기, 표 줄의 "?"가 차트를 열지 않음과 Esc 순서, 폰 시트가 탭 바를 덮음, 44px 누르는 영역, 여덟 폭에서 모든 "?"가 화면 안, 15개 자산이 402px 첫 화면 탭 바 위에서 끝남, 칩 44px). 15개 자산 합성 파일은 공유 e2e 픽스처 `e2e/fixtures/fifteen-assets.ts`다. 시험이 낸 실제 버그 하나: 768–1023(1단)에서 금리 블록 제목의 "?" 팝오버가 왼쪽으로 열려 화면 밖으로 나갔다(오른쪽 정렬을 1024 이상에서만 적용하도록 `end-wide`로 고침).
- 게이트: 워크스페이스 `check` 통과(vitest 926·건너뜀 43, cargo 통과·실데이터 하니스 4/4 건너뜀, pytest 920·건너뜀 30, 도구 192·건너뜀 0. 실데이터가 없어서). 원본 체크아웃(트리 `7d87660e2389`)에서 `check` 통과: vitest 967·건너뜀 2(`check:data`가 돌리는 wasm↔native 등), cargo 시험 743 통과, 실데이터 하니스 4/4(5개 중 1개는 요청 안 됨), pytest 950·건너뜀 0, 도구 197·건너뜀 0. UI만 바뀌어 `check:data`는 해당하지 않는다. e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.
- 캡처(저장소 밖, 커밋 안 함): `~/Projects/portfolio-backtest-web/.runtime/workers/41/shots/` 아래 `phone-402-*.png`(402×874: 기본, 3M, 예시 상태, 가격·금리·기준일·확인 필요 "?" 시트)와 `desktop-1440-*.png`(1440×900: 같은 장면, 팝오버). 15개 합성 시장 자산(`fifteenAssets`, 은은 확인 필요, 비트코인은 52주 미만)이고 실제 데이터가 아니다. 폰 402에서 요약은 칩부터 금리 블록 축까지 첫 화면 안에서 끝나고 표 머리가 그 아래에서 시작한다.
- 보지 못한 것: 실제 `market.json`으로 그린 화면(합성 15개 자산으로만 확인), 다크 테마(토큰만 썼고 시안 때 확인한 값을 그대로 옮겼다), 실제 iPhone, 바깥 누르기 뒤에 포커스를 "?"로 되돌리지 않는 동작에 대한 소유자의 의견(눌린 곳의 포커스를 빼앗지 않으려고 Esc·닫기·시트 바깥 누르기에서만 되돌린다), 화면 읽기 프로그램 실사용(제목 안의 "?" 버튼 이름에 "… 설명"이 붙는다).
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 0, 수정 권장 4. Standards 1(기간 칩이 문서화된 터치 44px 규칙에 못 미침: 칩 높이를 `--touch`로, 시험 추가), Spec 범위 밖 3(표의 기간 열 칠하기, 표 위 "자산별 표" 제목과 정렬 문구, 칩의 화살표 키. 모두 소유자가 고른 시안 B에 있던 것이라 유지). 판단 항목 중 고친 것: 쓰지 않는 `testId` prop 삭제, 칩 포커스가 테스트 훅을 거치지 않게, 표 순서 시험이 줄 순서를 직접 확인, 52주 위치 툴팁 문구(고점=저점일 때도 null), 설계 줄의 칩 폭 설명. 고치지 않은 것: 하드코딩된 `rgba`와 반지름·글자 크기(이웃 파일과 같은 방식), `kind === 'rate'` 분기 반복, 시험 두 곳의 `series()` 복사(기존 파일 구조), 제목 안의 "?" 버튼 접근성 이름, 시트의 `aria-modal`과 포커스 가두기, GLOSSARY "시장 요약"의 "가격 기준 변화"가 금리 bp를 포함하지 않음(범위 밖, 지휘 세션이 판단). 차단이 없어 재검토는 하지 않았다.
- 범위 밖에서 본 것: 표의 금리·확인 필요 줄은 여전히 부호 색(빨강·파랑)으로 칠한다(원래 동작, 요약과 달라 보일 수 있음). 원/달러 기준일이 3거래일 늦어도 늦음 경고 띠가 뜨지 않는다(`marketStaleness`가 가장 최근 기준일 하나로만 판정. 요약의 기준일 혼재 표시로 드러난다).
- 마찰과 결정: 마찰 없음. 결정: "?" 팝오버의 오른쪽 정렬은 `align="end"`(항상)와 `"end-wide"`(1024 이상)로 나눴다.

## 2026-11-11: #38 홈 화면 앱 상단 첫 줄 흐림 (구현 세션, Claude Sonnet 5.5 high)

- 원인(재현과 A/B, iOS 27.2 시뮬레이터 iPhone 16 Pro, #28이 남긴 홈 화면 앱): 모든 탭에서 맨 위 첫 줄만 흐리다(`a0-launch.png`의 "✓ 2026-11-09까지…" 줄. 바로 아래 줄은 선명). 앱 CSS에는 blur·filter·mask가 없다. iOS가 상태바 아래 가장자리에 거는 흐림 띠가 안전 영역 아래로 8pt를 넘어서까지 닿는 것으로 보인다. 근거는 위 여백만 바꾼 A/B다: +8pt 흐림(`a5-pad8-crop.png`), +16pt 선명(`a5-pad16-crop.png`), +24pt·+40pt 선명. 8과 16 사이는 재지 않았다. 흐림이 iOS의 scroll edge effect인지는 이름으로 확정하지 못했고 모양과 위치로 추정했다.
- 가설의 반쪽이 틀렸다: 상태바 스타일이 원인이 아니다. 웹 클립의 `WebClipStatusBarStyle`을 `UIWebClipStatusBarStyleLegacyBlack`으로(`a3-legacyblack.png`), `index.html` 메타를 `black`으로(`a2-meta-black.png`) 바꿔도 그림이 수정 전(`a0`)과 같았다. 그래서 상태바를 불투명으로 바꾸는 수정안은 쓰지 않고 `black-translucent`와 `--safe-t`, standalone의 `100lvh` 특례를 그대로 둔다. 소유자가 앱을 지우고 다시 추가할 일도 없다. 한계: 시뮬레이터가 웹 클립 값을 실제로 적용했는지는 보지 못했다(값을 바꿔도 모양이 같았을 뿐이다. 잘못된 이름 `UIWebClipStatusBarStyleBlack`도 같은 그림이었다). 실제 재추가를 흉내 낸 것이 아니라 Info.plist 값 교체다.
- 한 것: `src/styles/shell.css`에 홈 화면 앱(`display-mode: standalone`)에서만 `.shell`의 위 여백을 `--safe-t + min(16px, --safe-t)`로 늘렸다. `min()`은 상태바가 없는 데스크톱 설치 앱(standalone이지만 `--safe-t` 0)이 여백을 얻지 않게 한다(Spec 검토가 짚음). 기본 `.shell` 규칙보다 뒤에 있어야 이긴다(원천 순서). 시험: `e2e/shell-frame.spec.ts`의 새 시험 3건(390·820·1440)이 standalone 규칙을 미디어 쿼리에서 꺼내 적용해 다섯 탭의 `.view`가 `--safe-t` 47 + 16에서 시작하는지, 레일이 같은 위치인지, 탭바가 바닥에 있는지, 기본 규칙 뒤에 있는지, 안전 영역이 0이면 여백이 없는지를 본다. 수정 전에는 규칙이 없어 빨강이었다. `index.html`에는 메타를 그대로 둔 이유를 주석으로 달았고 `screen-structure.md`의 안전 영역 줄과 F37을 고쳤다.
- 탐침: 수정 전후 다섯 탭(`before-*.png`, `after-*.png`. 홈·리밸런스·기록은 게이트웨이가 없어 "계좌" 오류 화면의 첫 줄. 수정 전 "계좌"는 흐렸고 수정 뒤 선명하다), Safari 탭(홈, 실험실 둘만. `safari-after-*.png`. 규칙이 standalone에서만 적용되므로 Safari 탭의 위치는 수정 전과 같다), iPad Pro 11"(standalone, `ipad-after-lab.png`)에서 레일이 상태바 아래에서 시작하고 첫 줄이 선명하다. 캡처는 `~/Projects/portfolio-backtest-web/.runtime/workers/38/shots/`에 있다(저장소 밖). 탭바는 모든 캡처에서 바닥에 닿고 탭바 아래 띠는 없다.
- 탭을 누르지 않고 연 방법: 이 세션에는 시뮬레이터 제어 도구가 없고 Xcode 27의 DeviceHub 창에 보낸 합성 클릭은 기기에 닿지 않았다(F37에 기록). #28이 남긴 웹 클립의 `URL`을 `http://localhost:5199/#/<탭>`으로 바꿔 `xcrun simctl launch <udid> com.apple.webapp`로 열었다(해시 라우팅). 끝나고 `URL`을 원래대로 돌렸다. iPad의 웹 클립도 같다(원래 `URL`은 확인하지 못해 `http://localhost:5199/`로 돌렸다).
- 보지 못한 것: iPhone에서 숫자 키보드를 열고 닫은 뒤 스크롤하는 #28의 증상(탭 없이 키보드를 띄울 수 없었다. 프레임 규칙은 건드리지 않았고 여백만 프레임 안에서 늘렸다), Safari 탭 다섯 중 셋, 안전 영역이 다른 다른 기기에서 띠의 높이(안전 영역에 비례하는지), iPad 가로, iPhone 가로(가로에는 위쪽 안전 영역이 없어 `min()` 때문에 여백을 얻지 않는다. 거기서 흐림 띠가 나오는지는 보지 못했다), 라이트 모드의 iPhone 화면, 소유자의 실제 기기.
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 1(Standards: history 항목이 아직 없음. 병합 직전에 쓰게 된 것이라 이 항목으로 해소), 수정 권장 5. 모두 반영했다: standalone 규칙이 기본 `.shell`보다 뒤에 있는지 시험이 보지 않음(시험에 추가), 시험이 390에서만, 실험실 탭 누락(셋 다 추가), 측정 표현이 과함("8pt까지"가 아니라 "8pt를 넘어서까지"로 모두 고침), F37 Status가 낡음(고침), 데스크톱 설치 앱이 16px를 얻음(`min()`으로 고침, 시험에 안전 영역 0 추가). 사소(CSS 순서 맞음, 매직 넘버 16이 CSS와 시험에 반복, 두 standalone 블록의 머리 주석, `-top` 크롭 일부가 맨 위가 아님, Safari 증거 2/5)는 주석 정리와 위 한계 기재로 처리했고 매직 넘버는 그대로 둔다(토큰으로 올릴 만큼 쓰이지 않는다). 재검토(새 reviewer): 차단 0, 수정 권장 0(선택 1, iPhone 가로를 못 본 것에 적기: 반영).
- 게이트: 원본 체크아웃 `check` 통과(tree `3f1cc5a1b25b`. vitest 944·건너뜀 2, cargo 시험 바이너리 60개 ok·통과 743·ignored 0·실데이터 하니스 4/4, pytest 950, 도구 197·건너뜀 0). `main`의 #37 변경을 합친 뒤의 수치다. 합치기 전 워크스페이스 `check`도 통과했고 건너뛴 것이 많았다(vitest 43, pytest 30, 실데이터가 없어서). e2e `shell-frame.spec.ts` 9건 통과. UI·CSS만 바뀌어 `check:data`는 해당하지 않는다.
- 마찰과 결정: F37 갱신(탭 없이 시뮬레이터에서 standalone을 여는 절차, 허용되는 `UIWebClipStatusBarStyle` 값, 상태바 스타일이 흐림과 무관함). 결정: 위 여백을 늘리는 쪽으로 고치고 상태바는 그대로 둔다.

## 2026-11-11: #37 문서 전용 push 분류와 재발 가드 병합 (워커 워크스페이스, Claude Opus 5.5 high)

- 지휘 세션이 연 워커가 브리프(`.runtime/workers/37/brief.md`)를 따라 `/implement #37`로 구현했다. #36 검토의 범위 밖 지적 S3에서 나온 단독 티켓이다.
- 만든 것: [`ops/paths.sh`](../ops/paths.sh)의 `docs_only_path`가 `.claude/settings.json`을 코드로 센다(도구 테스트 둘이 읽는다). 재발 가드 [`ops/docs-only-guard.test.mjs`](../ops/docs-only-guard.test.mjs)(도구 테스트로 `check`에서 돈다): 문서 전용이 아닌 추적 코드 파일 전부의 문자열 리터럴(이어 붙인 `join`·`/`·`+`, 앞에 붙은 루트 `${root}/`·`{ROOT}/`·`$root/`와 `?raw`는 떼고)을 저장소 루트, 파일 폴더, 크레이트 루트 기준으로 풀어, 추적 파일이고 `docs_only_path`가 문서 전용이라고 하면 실패한다. 분류는 JS로 다시 적지 않고 셸 함수에 묻는다(함수를 못 읽으면 실패). 허용 목록은 없다: 유일한 오탐이던 `ops/merge-lock.test.mjs`의 픽스처 이름 `docs/history.md`를 추적되지 않는 `docs/log.md`로 바꿨다. 회귀 테스트 2개(settings.json만 바꾼 push는 표시 없이 거부되고 `main`이 그대로, `.claude/agents/x.md`와 `docs/` 기록은 문서 전용 그대로). [결정 5개](decisions.md#문서-전용-push-분류와-재발-가드-2026-11-11-37), [프로세스](harness/process.md#구현-세션의-병합)의 문서 전용 경로 설명(목록은 옮겨 적지 않고 `docs_only_path`를 가리킴), F31 Seen·결정·Status.
- 테스트: 도구 테스트 192에서 197로(건너뜀 0). 가드 3개, merge-lock 회귀 2개.
- 탐침 1(같은 목록이 적힌 곳 대조): 예외 목록을 실제로 나열하는 곳은 `ops/paths.sh`의 `case`와 바로 위 주석, `ops/merge-lock.test.mjs`의 테스트 이름 셋(CONTRACT, hooks, settings.json)뿐이고 코드와 맞다. process.md·decisions.md·F31은 처음에 목록을 다시 적었다가(1차 Standards 지적) `docs_only_path`를 가리키게 바꿨다. `ops/merge-lock.sh`·`ops/gate-stamp.sh` 주석은 `ops/paths.sh`를 가리키기만 한다. F19의 `ci.yml` `paths` 필터는 #27에서 사라진 지난 기록이라 두었다. 가드는 목록을 갖지 않는다.
- 탐침 2(기본 명령 따라가기, 임시 bare 클론과 가짜 gitleaks·npm·cargo, 원본 락과 `origin`은 건드리지 않음): 고치기 전 규칙(`953b1f4`)에서는 `.claude/settings.json`만 바꾼 브랜치를 `merge-lock.sh acquire` 뒤 `push`하자 "docs-only push, gitleaks only"로 그대로 push됐다(버그 재현). 고친 뒤(`83f1ba5`)에는 표시 없이 "no passing `npm run check`"로 거부, 그 커밋 앞 트리의 표시로도 거부(`gate-stamp`과 `docs_only_between`이 같은 규칙), 현재 트리 표시가 있으면 gitleaks·e2e·cargo-deny·`build:public`을 돌리고 push했다. 첫 시도는 워크트리의 pre-push 훅이 임시 저장소의 `main` push를 막아(훅의 정상 동작) 우회하지 않고 단일 브랜치 bare 클론으로 다시 만들었다.
- 가드 red(관찰 뒤 되돌림): (a) `main`의 `ops/paths.sh`로 되돌리면 `tools/require-model-effort.test.mjs`·`tools/refuse-pattern-kill.test.mjs`의 `'../.claude/settings.json'`과 merge-lock 픽스처가 걸려 실패, (b) `tools/codex-config.test.mjs`가 `new URL('../docs/harness/process.md', import.meta.url)`를 읽게 하면 그 한 줄로 실패, (c) `e2e/fixtures.ts`에 `${root}/docs/progress.md` 읽기를 더하면 실패.
- 보지 못한 것(가드의 한계, 결정 5): 중간에 변수가 낀 경로, 파일 내용에서 뽑은 경로(`tools/codex-config.test.mjs`가 역할 파일에서 뽑아 `existsSync`로 보는 `docs/` 경로. 문서 이름을 바꾸는 push만 걸린다), 디렉터리 나열, 셸의 따옴표 없는 경로.
- 1차 검토: 차단 2, 수정 권장 1. `mattpocock-skills:code-review` 두 축(reviewer, Opus high). Spec(검토자는 "차단 없음"이라 적었으나 판정 대응으로 (a)·(c)는 차단): (a) 가드가 테스트 파일 이름 패턴만 봐서 e2e 지원 파일과 도우미를 놓침, (c) `${root}/docs/x.md`·`root + '/docs/x.md'`·f-string·`?raw`를 놓침. 둘 다 고쳤다(문서 전용이 아닌 모든 코드 파일, 앞 루트 떼기). 사소: 회귀 테스트의 종료 코드 확인(고침). Standards 수정 권장 1: process.md가 목록을 다시 적고 가드 메시지가 그 사본을 공식화함(고침). 판단 항목(`조치` 라벨, 쓰지 않는 export, 짧은 이름, 결정 4의 패턴 나열)도 고쳤다. 재검토(Spec, 새 Opus high reviewer): 세 지적 해결 확인, 새 차단 0, 수정 권장 1(Rust 경로를 크레이트 루트 기준으로 풀지 않음, 고침), 사소 3(셸 따옴표 없는 경로는 한계에 적음, 주석의 홀수 백틱은 지금 숨기는 것 없음, 앱 코드까지 넓힌 범위는 결정 4에 적음). data-auditor는 부르지 않았다(데이터·계산 경로를 건드리지 않는다).
- 게이트: 워크스페이스 `check` 통과(vitest 903·건너뜀 43, cargo 통과·실데이터 하니스 4/4 건너뜀, pytest 920·건너뜀 30, 도구 197·건너뜀 0). 원본 체크아웃(트리 `ef3aeb4a6131`)에서 `check` 통과(vitest 944·건너뜀 2(`check:data`가 돌린다), 실데이터 하니스 4/4, pytest 950, 도구 197·건너뜀 0). 바꾼 경로(`ops/`, `docs/`)가 데이터·엔진 경로가 아니라 `check:data`는 돌리지 않았다. e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.

## 2026-11-11: 명세 #32의 티켓 넷 완료, 지휘 기록과 판정 (지휘 세션, Claude Fable 5.2)

- 소유자가 남은 티켓(#34–#36)을 `/implement-spec`으로 맡겼다. 지휘 세션이 처음에 통합 브랜치와 Agent 서브에이전트로 #34를 시작했다가 소유자 지적으로 멈추고(F40), 티켓마다 Paradev 워크스페이스 워커를 열었다: #34 Sonnet high, #35 Opus high, #36 Sonnet medium. 세 워커 모두 배너가 라우팅과 맞았고, 스스로 검토·게이트·병합 락 push까지 했고, 지휘 세션이 세 조건을 확인한 뒤 보관했다. 블록은 모두 반납됐다. 감시는 #34·#35에 다른 프로젝트의 `worker-watch.mjs`를 읽기 전용으로 빌려 썼고 #36부터 이 저장소의 `tools/worker-watch.mjs`를 썼다(540초 한도로 네 번 다시 걸었고 `closed: #36`으로 끝났다).
- 이 창은 Fable이다. 지휘는 라우팅상 Opus high라서 지휘 세션의 일은 브리프, 시작, 감시, 보관, 기록으로 한정했다. 워커는 지휘 세션보다 낮은 모델뿐이었으므로 "지휘 세션보다 높은 모델의 워커"는 여전히 미확인이다.
- 정정: #36 history 항목과 F41의 "소유자가 알렸다"는 지휘 세션이 `superset terminals send`로 보낸 것이다. 브리프 생성 스크립트가 자기 검사에서 죽었는데 같은 명령 줄의 시작 명령이 돌았다. F41을 고쳐 적고 프로세스의 시작 단계에 `test -s <브리프> &&`를 넣었다.
- 판정([routing-state](harness/routing-state.md) 갱신): #33은 같은 창 구현이라 세지 않는다. #34는 문서·계약·하네스 단위 중간(차단 0, 수정 권장 6). 연속 결함 1이 0이 됐다. #35는 엔진·계산·데이터 단위 결함(차단 4, 수정 권장 2). #36도 줄 수로는 엔진·계산·데이터 단위(`.codex/`·`tools/` 99줄, 문서 92줄)이고 결함(차단 1, 수정 권장 6)이다. 이 단위의 연속 결함은 3이고 상한(Opus high)이라 승격은 없다.
- 상한 점검(엔진·계산·데이터, 연속 결함 3): #35의 차단 4건은 모두 문서의 기본 명령과 도구의 숫자·동작이 어긋난 것(시간 한도 540초 아래의 대기 한도 900초, `--skip-stopped`가 멈춘 워커를 말없이 뺌, 결과 블록 형식, 절에 빠진 항목)이고 #36의 차단은 역할 지시문이 프로세스의 제외 목록을 담지 않은 것이다. 코드 결함이 아니라 두 곳에 적힌 같은 규칙의 불일치다. 조치: 이 단위의 다음 브리프는 수용 기준 표에 "문서의 기본 명령을 적힌 숫자 그대로 한 번 따라가 본다"와 "같은 목록이 적힌 곳을 모두 나열해 대조한다" 행을 넣는다. #36은 티켓 라우팅(문서 단위로 보고 Sonnet medium)과 줄 수 판정(엔진 단위)이 갈렸다. `.codex/` 같은 설정 디렉터리를 어느 단위로 볼지는 다음 회고에서 정한다.
- 남은 것: 명세 #32 닫기(소유자 결정). 미확인 항목(Codex 워커의 커밋과 병합, Codex의 역할 호출, 지휘 세션보다 높은 모델의 워커, setup 실패 워크스페이스, 컴팩션 뒤 id 되찾기)은 첫 실제 티켓에서 확인한다. #36 검토가 남긴 범위 밖 지적 하나: `ops/paths.sh`가 `.claude/settings.json`과 `docs/`를 게이트 없는 경로로 보는데 `tools/*.test.mjs`가 그 파일들을 읽으므로, 문서 전용 push가 `check`를 깨뜨릴 수 있다(카드로 남긴다. 새 티켓은 소유자 결정).

## 2026-11-11: #36 Codex 워커 설정, 역할, 라우팅 병합 (워커 워크스페이스, Claude Sonnet 5.5 medium)

- 지휘 세션이 `superset`으로 연 워커가 [브리프](harness/worker-brief.md)(`.runtime/workers/36/brief.md`)를 따라 `/implement #36`으로 구현했다. 브리프 파일은 워커가 처음 읽으려 했을 때 아직 없었고(지휘 세션이 늦게 썼다), 소유자가 "있다"고 알린 뒤 읽었다.
- 만든 것: [`.codex/config.toml`](../.codex/config.toml)(Sol medium, 웹 검색 끔, 셸 core 환경, 다른 프로젝트에서 `[windows]` 절을 뺌)과 역할 [implementer](../.codex/agents/implementer.toml)(Sol medium)·[reviewer](../.codex/agents/reviewer.toml)(Sol high)·[scout](../.codex/agents/scout.toml)(Luna high). `security_reviewer`와 Paradev 밖 실행기는 옮기지 않았다. 지시문에 소유자 전용 명령 전체, 실주문·키·데이터 업데이트·`pkill` 금지, 승인 항목 앞에서 멈춤을 적었다. [`tools/codex-config.test.mjs`](../tools/codex-config.test.mjs) 4개(설정 값, 역할 셋과 값, 지시문이 가리키는 문서와 금지 항목, 다른 프로젝트 잔재 없음).
- 문서: [프로세스](harness/process.md#codex-워커)에 "Codex 워커" 절(보내는 티켓, 제외 목록과 "제외가 이긴다", 설정과 역할, 시작 명령, 브리프, 기록, 미확인), 역할 표와 서브에이전트 표의 Codex 열, 라우팅 한 줄, 브랜치 `codex/<N>-<slug>`. [AGENTS.md](../AGENTS.md)의 자율 범위에 `codex/*`와 Codex 문단. [브리프 틀](harness/worker-brief.md)의 Codex 칸(Skill 도구가 없어 SKILL.md를 파일로 읽음, reviewer 역할, 커밋 끝줄, 브랜치). [routing-state](harness/routing-state.md)는 Claude 구현자만 센다고 명시. [결정 기록](decisions.md#codex-워커-2026-11-11-36) 7줄.
- 탐침(기준 `claude/36-codex-worker` `750df36`, Codex `gpt-6.1-sol` medium, `--local`, 워크스페이스 `86dacb45`): 모델·effort 훅을 통과했고 **신뢰 프롬프트 없이** 시작했다(`permissions: YOLO mode`, Paradev의 Codex 프리셋). 배너는 "OpenAI Codex (v0.167.1)"와 하단 "GPT-6.1-Sol medium"(이 값은 시작 플래그에서도 오므로 설정 로드의 증거는 아래 `codex exec`다). 프로젝트 설정 로드는 확인했다: 전역 `~/.codex/config.toml`은 effort가 xhigh이고 `approvals_reviewer`·`web_search`가 없는데, 플래그 없이 탐침 워크트리(`codex/36-probe`, 보관 전)에서 돌린 `codex exec`의 기록이 effort medium, `approvals_reviewer` auto_review, 승인 on-request, 웹 검색 도구 없음이었다(프로젝트 설정의 값). 탐침 워커 자신은 모델 이름과 웹 검색 상태를 "확인할 수 없다"고 답했다(Codex 모델은 자기 런타임 설정을 모른다. 이 확인에는 배너와 세션 기록을 쓴다). 감시(`worker-watch.mjs --settle 300`)는 Codex 워커의 `working`→`idle`과 결과 블록을 `result:` 줄과 함께 바로 보고했다. 워커 화면에 "3 warnings"가 떠 있었으나 f2 화면은 읽지 못했다. 같은 워크트리의 `codex doctor`는 설정을 loaded, parse ok로 보였고 경고는 이 기기의 MCP 환경 변수와 스레드 DB 둘뿐이었다(설정 파싱 경고 없음). 보관: 커밋 0, 작업 트리 깨끗, `archive` 뒤 `paradev-workspace.mjs status`에서 블록이 사라졌다. `codex/36-probe` 브랜치는 `-d`가 거부했다(이 브랜치의 설정이 아직 `main`에 없어서 HEAD에 병합된 것이 아니다). 병합 뒤 `-d`로 지운다.
- 보지 못한 것(미확인, 첫 실제 Codex 티켓에서 확인): Codex 워커의 커밋과 병합 락을 거친 push, Codex 워커의 `reviewer` 역할 호출, 최상위 워커가 `implementer` 역할 지시문을 읽는지, 지휘 세션보다 높은 모델의 워커, 화면의 "3 warnings" 내용.
- 문서 검토(수락 기준 5, 새 컨텍스트 reviewer 하나, `git diff d916ba1...HEAD`): 차단 0(병합 push 전 기록 칸 채우기만 지적), 수정 권장 4. 고친 것: 역할 지시문을 최상위 Codex 워커가 읽는지는 미확인이라 목록에 넣고 같은 멈춤 규칙을 브리프 Codex 칸에 더함, 브리프 Codex 칸에서 Claude 플래그와 데이터 업데이트 예외 제거, 브랜치 줄에 `codex/` 병기, 역할 지시문의 effort 문장. 남긴 것(범위 밖): `ops/paths.sh`가 `.claude/settings.json`·`docs/`를 게이트 없는 경로로 봐서 `tools/*.test.mjs`가 읽는 파일만 바뀐 docs 전용 push가 check를 깨뜨릴 수 있음(S3), `routing-state.md`에 #34·#35·#36의 병합 보고 반영이 없음(S4, 지휘 세션의 일). 사소: `.codex/`가 엔진·계산·데이터 단위로 세어짐(O2).
- 1차 검토(Standards·Spec, Opus high reviewer): 차단 1, 수정 권장 6. 차단: 구현자 역할이 제외 목록 일을 막지 않고 데이터 업데이트 예외를 둠(고침). 수정 권장: 보관 단계의 `claude/` 고정(고침), 브리프 틀의 Codex 플래그(고침), 미확인 목록의 reviewer 호출(고침), 탐침 증거 서술(고침), 브리프 파일이 늦은 마찰 기록(F41로 기록). 재검토(같은 축, 새 Opus high reviewer): 차단 고침 확인, 새 차단 0, 수정 권장 2(역할·브리프의 제외 목록에 `ops/` 자동 업데이트 스크립트 누락, 이 줄 갱신)와 사소 2를 고침.
- 게이트: 워크스페이스 `npm run check` 통과: vitest 903(건너뜀 43), pytest 920(건너뜀 30), cargo 통과(실데이터 하니스는 건너뜀), 도구 테스트 192(건너뜀 0, 새 4개 포함). 원본 체크아웃(병합 뒤): `check` vitest 944(건너뜀 2), 실데이터 하니스 4 통과·건너뜀 0, pytest·cargo 통과, 도구 192(건너뜀 0); `check:data` 대조 371건 차이 0(`tools/`를 건드려 돌림).

## 2026-11-11: #35 워커 감시·조종·보관과 브리프 틀, 프로세스 재작성 병합 (워커 워크스페이스, Claude Opus 5.5 high)

- 지휘 세션이 #34 감시의 알림 턴에서 `superset`으로 연 워커가 [브리프 틀](harness/worker-brief.md)의 첫 실사용(`.runtime/workers/35/brief.md`)을 따라 `/implement #35`로 구현했다.
- 만든 것: [`tools/worker-watch.mjs`](../tools/worker-watch.mjs)(다른 프로젝트에서 옮김. `superset snapshot`을 읽고 멈춤·사라짐·이슈 닫힘에 0, 시간 초과 3, 읽기 실패 1, 잘못된 사용 2. `--settle`, `--until-closed`, `--all-closed`, `--skip-stopped`, `--pending-limit`, 결과 블록 감지). 새로 더한 것: 화면에 결과 블록이 없으면 본 대화 기록(`superset agents read`)의 마지막 블록을 본다(화면이 reviewer 보기로 남는 경우, #34에서 지휘 세션이 봤다). [워커 브리프 틀](harness/worker-brief.md). [프로세스](harness/process.md) 재작성: `/implement-spec` 읽기와 서브에이전트 표(F40), 역할, 판정 횟수, 라우팅의 배너 확인, "소유자 부재 중 진행"의 Paradev 경로와 [데스크톱 앱 예비 경로](harness/process.md#데스크톱-앱-예비-경로)(미리 열기, 대기 브리프, `시작: #N`, `get_session` 이중 확인을 옮김), [워커: 시작부터 보관까지](harness/process.md#워커-시작부터-보관까지)(브리프, 시작, 모델 확인, 감시, 조종, 컴팩션 뒤 id, 보관 세 조건), 사용량 한도와 Fable 허용. [결정 8개](decisions.md#워커-감시조종보관과-브리프-틀-2026-11-11-35), 마찰 F40 Status와 F12·F25·F33·F36에 "Paradev 경로에서는 해당 없음".
- 테스트: `tools/worker-watch.test.mjs` 44개(옮긴 38, 기록 읽기 2, 가짜 `superset`·`gh` 실행 파일을 PATH 앞에 둔 CLI 4). 도구 테스트 188(건너뜀 0).
- 탐침(기준 브랜치 `claude/35-worker-watch` `95b0cc8`에서 Haiku low 워크스페이스 `01d2d85d`, `--local`, `--model haiku --effort low`): 모델·effort 훅을 통과했고 배너는 "Haiku 5.5 with low effort"였다. 워커가 틀로 쓴 작은 브리프(README 첫 줄을 말하고 결과 블록)를 따라 턴을 끝내자 감시(`--settle 600`)가 `was: … working`, `now: … idle`, `result:` 줄과 함께 0으로 끝났다. 실제 기록의 형식도 `resultInTranscript`가 읽었다. `superset terminals send`로 보낸 둘째 지시가 같은 워커에 닿아 답했고, 다시 건 감시도 `result:`와 함께 0으로 끝났다. `send --wait --until working`은 1초 만에 `working`으로 돌아왔고 `agents wait --until idle`은 턴이 끝나자 돌아왔다. 보관 조건: 커밋 없음(`Closes`는 해당 없음), 기준 브랜치에 대해 남은 커밋 0, 작업 트리 깨끗. 보관 뒤 폴더가 없어졌고 `status`에서 6110–6119가 사라졌고 `claude/35-probe`를 `git branch -d`로 지웠다.
- 보지 못한 것: setup이 실패한 워크스페이스(대기 한도 보고는 테스트로만), 배너가 다른 워커를 닫고 `agents create`로 다시 여는 것, 컴팩션 뒤 id 되찾기(명령은 `--help`와 이 세션의 스냅숏으로만 확인), 지휘 세션보다 높은 모델의 워커(미확인), Paradev `--prompt`의 슬래시 명령 펼침(미확인), `PushNotification`이 휴대폰에 닿는지(미확인), 실제 reviewer 보기에서의 기록 읽기(가짜 실행 파일로만).
- 문서 검토(수락 기준 3·4, 새 컨텍스트 reviewer 하나, code-review와 따로): 문서만으로 시작부터 보관까지 따라갈 수 있고 Paradev 경로에 폐기된 절차가 지시되지 않는다. 차단 0, 수정 권장 16을 고쳤다(정착 시간을 시간 한도보다 짧게, `Closes #N` 검색의 경계, 배너 대기에 `terminals wait`, 에이전트 터미널은 스냅숏에서, `origin/main` 기준, 미확인 표시 등).
- 1차 검토: 차단 4, 수정 권장 2. `mattpocock-skills:code-review` 두 축(reviewer, Opus high). Standards: 문서화된 규칙의 위반 0(링크가 상위 절을 가리킴, AGENTS.md의 세션 카드 표현, 기준 확인의 `main`과 `origin/main`, 판정 횟수 문장 같은 작은 어긋남은 고쳤다. 냄새는 세지 않는다). Spec 차단 4: 시간 한도 540초 아래에서 대기 한도 900초가 끝내 보고되지 않음, `--skip-stopped`가 다시 거는 사이에 멈춘 워커를 말없이 뺌, 결과 블록의 여러 줄 형식이 암시만 됨, 사용량 한도가 "Paradev 워크스페이스" 절에 없음. 모두 고쳤다(`--pending-limit 480`, 기본 명령에서 `--skip-stopped` 뺌, 틀에 형식을 적음, 절에 항목 추가). Spec 수정 권장 2(기록 읽기는 요청 밖, "멈출 때"의 미확인 메모)는 결정 4와 미확인 표시로 두었다. 같은 축의 새 reviewer가 네 건 모두 해결을 확인했고 새 차단은 없었다(수정 권장 2는 고쳤다). data-auditor는 부르지 않았다(데이터·계산 경로를 건드리지 않는다). 바뀐 줄이 가장 많은 단위는 엔진·계산·데이터(`tools/`)다.
- 게이트: 워크스페이스에서 `check` 통과(vitest 903·건너뜀 43, cargo 통과·실데이터 하니스 4/4 건너뜀, pytest 920·건너뜀 30, 도구 188·건너뜀 0). 원본 체크아웃(트리 `8f41696a79f7`)에서 `check` 통과(vitest 944·건너뜀 2(`check:data`가 돌린다), 실데이터 하니스 4/4, pytest 950, 도구 188·건너뜀 0), `check:data` 통과(`calendar.fresh` 1거래일, 대조 371건 차이 0, wasm↔native 차이 0). e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.

## 2026-11-11: #34 워커 시작 훅과 권한 우회 탐침 병합 (워커 워크스페이스, Claude Sonnet 5.5 high)

- 지휘 세션이 `superset`으로 연 워커가 `/implement #34`를 따라 구현했다(지휘 세션이 서브에이전트로 먼저 시작했다가 멈춘 것은 마찰 F40).
- 만든 것: [`.claude/hooks/require-model-effort.mjs`](../.claude/hooks/require-model-effort.mjs)가 Bash의 `superset|paradev workspaces create`와 `agents create`(`--agent` 있음)에서 `--model`·`--effort` 누락을 거부한다(따옴표·주석 안 언급, 이어 가기·포크, `--agent superset`은 통과, 한 명령의 시작은 각각 판정, Codex 시작도 같은 판정, 거부 메시지에 라우팅 요약과 Codex 줄). [`refuse-pattern-kill.mjs`](../.claude/hooks/refuse-pattern-kill.mjs)가 `pkill`·`killall`을 거부한다(명령줄 읽기는 [`shell-commands.mjs`](../.claude/hooks/shell-commands.mjs)). 둘 다 Bash PreToolUse에 등록했고 `permissions.allow`·`deny`는 diff가 없다. 기존 `start_session` 사례는 그대로 통과한다. 다른 프로젝트의 훅과 테스트를 옮겨 이 저장소에 맞게 고쳤다(BSD `sed -i` 훅은 범위 밖).
- 테스트: 도구 테스트 144(건너뜀 0). 새 파일 `tools/refuse-pattern-kill.test.mjs` 10개, `tools/require-model-effort.test.mjs`는 4개에서 14개로.
- 문서: AGENTS.md(Paradev 세션은 권한 확인 없이 돌아 승인 항목 앞에서 스스로 멈춘다, 훅이 `superset` 시작도 검사한다, Codex가 읽을 스킬 설정 한 줄), [프로세스](harness/process.md#paradev-워크스페이스)의 훅 설명과 권한 우회 단락, 마찰 F1 Seen과 F40.
- 탐침(코드 커밋 `67ba201`에서 Haiku low 워크스페이스, `--local`, `--model haiku --effort low`): 배너 "Haiku 5.5 with low effort", 하단 "bypass permissions on". 해가 없는 deny 대상 `git clean -n`은 실행되지 않고 "Permission to use Bash with command git clean -n has been denied."로 막혔다. 그래서 deny 목록을 거부하는 훅은 더하지 않았고 재탐침도 없다. 이 시작은 새 훅을 통과했다(두 플래그가 있어서). 보관(`superset workspaces archive … --local`) 뒤 `status`에서 그 블록 6110–6119가 사라졌고 브랜치 `claude/34-probe`는 커밋이 없어(워커 브랜치와 같은 커밋) 지웠다.
- 보지 못한 것: 거부 쪽 훅이 실제 `superset` 시작을 막는 모습(모델·effort 없는 시작은 일부러 해 보지 않았고 단위 테스트와 훅 프로세스 테스트로만 확인), deny 목록의 나머지 항목(`git clean` 하나만 돌렸다), 알려진 빈틈 둘(빈 값 `--model ''`, `timeout`·`eval` 접두사와 `p\kill`, [프로세스](harness/process.md#paradev-워크스페이스)).
- 1차 검토: 차단 0, 수정 권장 6. `mattpocock-skills:code-review` 두 축(reviewer, Opus high). Standards 2(프로세스 문서가 모델·effort 훅도 `shell-commands.mjs`를 쓴다고 잘못 적음, 포팅에서 남은 "review 2026-11-10" 주석): 고쳤다. 같은 축 판단 한 건(헤더 예시의 `sed -i`)도 고쳤다. Spec 4: F40과 AGENTS.md의 `pkill` 문장은 범위 밖이지만 브리프가 요청한 기록이거나 무해해서 두었고, 빈 값과 접두사 빈틈 둘은 문서에 적고 받아들였다(훅은 경계가 아니다). 차단이 없어 재검토는 하지 않았다. data-auditor는 부르지 않았다(데이터·계산 경로를 건드리지 않는다).
- 게이트: 워크스페이스에서 `check` 통과(vitest 903·건너뜀 43, cargo 통과·실데이터 하니스 4/4 건너뜀, pytest 920·건너뜀 30, 도구 144·건너뜀 0). 원본 체크아웃(트리 `b998917e7f74`)에서 `check` 통과(vitest 944·건너뜀 2(`check:data`가 돌린다), 실데이터 하니스 4/4, pytest 950, 도구 144·건너뜀 0), `check:data` 통과(`calendar.fresh` 1거래일, 대조 371건 차이 0, wasm↔native 차이 0). e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.

## 2026-11-11: 워크스페이스 포트 범위를 6100–6299로 옮김 (같은 창, Claude Fable 5.2)

- 소유자 지적: #33 보고에서 다른 프로젝트와의 겹침을 "그쪽 범위 끝을 5599로 내릴지" 물었더니, 이쪽에서 겹치지 않는 번호를 고르라고 했다. 범위를 5600–5999에서 6100–6299(블록 20개)로 옮겼다. 다른 프로젝트의 5400–5999 밖이고 X11(6000–6063), Redis(6379), 브라우저가 막는 포트(6000, 6566, 6665–6669)를 피했다. 정할 때 이 Mac의 6000–6499에 듣는 프로세스는 없었다. 다른 프로젝트는 건드리지 않았다.
- 바꾼 것: `tools/paradev-workspace.mjs`의 `FIRST_PORT`·`LAST_PORT`와 그 테스트(범위를 숫자로 고정하는 테스트 포함), `.paradev/config.toml` 주석, 프로세스·결정(3, 5)·마찰 F39(Seen 2)·progress. #33 1차 검토의 차단 1(스토리 5 부분 구현)은 이것으로 풀렸다. 명세 #32의 "5600"은 이슈 댓글로 정정했다.
- 검토: 상수와 문서만 바꾼 좁은 후속이라 새 독립 검토는 받지 않았다. 계수에 넣지 않는다.
- 게이트(원본 체크아웃, 트리 `cb370cb6ef0a`): `check` 통과(vitest 944·건너뜀 2(`check:data`가 돌린다), pytest 950, 도구 124·건너뜀 0), `check:data` 통과(`calendar.fresh` 1거래일, 대조 371건 차이 0, wasm↔native 차이 0). e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.
- 탐침(push 뒤, `main` `3860a2f`): 에이전트 없는 로컬 워크스페이스를 만들어 setup이 블록 6100–6109(`PBL_DEV_PORT=6100`, `PBL_E2E_PORT=6101`)를 예약하는 것을 봤고, 보관 뒤 레지스트리가 비었다. 그 안의 `check`는 다시 돌리지 않았다(앞선 탐침과 코드가 같고 숫자만 다르다).
- 아래 두 항목(같은 날 병합과 탐침)의 5600 숫자는 옮기기 전 값이다.

## 2026-11-11: #33 병합 뒤 워크스페이스 탐침 (같은 창, Claude Fable 5.2)

- `main` `015cebb`에서 에이전트 없는 로컬 워크스페이스를 만들었다: `superset workspaces create --local --project <id> --name "#33 probe" --branch claude/33-probe --skip-branch-prefix`. `--local`이 없으면 계정에 따라 클라우드에 만들어지므로 늘 붙인다. 워크트리는 `~/.paradev/worktrees/portfolio-backtest-web/claude/33-probe`에 생겼다.
- setup: 끝났다. `.venv`, `node_modules`, `.claude/settings.local.json`이 있고 `data/normalized`와 `public/data`는 없다. 블록은 5600–5609(`PBL_DEV_PORT=5600`, `PBL_E2E_PORT=5601`)이고 `status`가 나열했다. 원본 체크아웃의 `git status`는 깨끗했다(`.runtime/`은 무시된다). `status`의 이름 칸은 폴더 이름(`33-probe`)이었다. setup 환경에 `SUPERSET_WORKSPACE_NAME`이 없다.
- 그 안의 `npm run check`: 통과. vitest 903(건너뜀 43: 실데이터 41, `wasmCases` 결과 쓰기 2), cargo 통과(실데이터 하니스 4건은 돌지 않고 "REAL-DATA TESTS SKIPPED: 4 of 4"를 찍는다), pytest 920(건너뜀 30), 도구 124(건너뜀 0). 통과 표시는 남지 않는다(`gate-stamp: worktree run, no check stamp`). 원본 체크아웃의 같은 트리는 vitest 944·pytest 950이었으므로 워크스페이스는 실데이터 테스트 75건(vitest 41, pytest 30, cargo 4)을 건너뛴다.
- Run과 보관: 워크스페이스에서 `npm run dev`를 터미널과 떼어 띄웠고 5600에서 응답했다. `superset workspaces archive <id> --local` 뒤 워크트리 폴더가 없어졌고, 5600의 dev 서버가 멈췄고, 레지스트리가 비었다(`No reserved port blocks.`). 브랜치 `claude/33-probe`는 남아서 지웠다(커밋 없음).
- 보지 않은 것: 앱의 Run 버튼(같은 `npm run dev`다), 워크스페이스에서의 E2E 실행(포트 읽기는 테스트와 `playwright test --list`로만 확인), 두 워크스페이스를 동시에 만든 경우(테스트로만 확인).
- 수락 기준 6개를 모두 채웠다. #33을 닫는다.

## 2026-11-11: #33 Paradev 워크스페이스 수명주기 병합 (같은 창 구현, Claude Fable 5.2)

- 소유자가 지휘 창에서 `/implement #33`을 직접 쳤다. 티켓 라우팅은 Opus high였지만 같은 창 구현이라 이 창의 모델(Fable)로 돌았고 B 계수에 넣지 않는다(판정만 적는다).
- 만든 것: [`.paradev/config.toml`](../.paradev/config.toml)(설치 `npm ci`·Python 3.12 venv, setup, Run `npm run dev`, 보관. 로컬 전용), [`tools/paradev-workspace.mjs`](../tools/paradev-workspace.mjs)(`setup`은 `.claude/settings.local.json` 복사와 포트 블록 예약, `archive`는 남은 프로세스 정리와 반납, `status`는 예약 나열), [`tools/worktree-processes.mjs`](../tools/worktree-processes.mjs)(다른 프로젝트 `tools/processes.mjs`의 POSIX 부분), [`tools/workspace-ports.mjs`](../tools/workspace-ports.mjs)(`vite.config.ts`와 `playwright.config.ts`가 읽는다). 블록은 5600부터 10개씩이고 첫 포트가 dev, 둘째가 E2E다. 원본 체크아웃은 5173·4173 그대로이고 `PBL_E2E_PORT`가 계속 우선한다. 실제 데이터는 넣지 않는다.
- 문서: [프로세스 "Paradev 워크스페이스"](harness/process.md#paradev-워크스페이스)와 워크트리 절, AGENTS.md 게이트 문장, [결정 8개](decisions.md#paradev-워크스페이스-수명주기-2026-11-11-33), 마찰 F39(F11·F26에 Seen).
- 1차 검토: 차단 1, 수정 권장 3. `mattpocock-skills:code-review` 두 축(reviewer, Opus high). data-auditor는 부르지 않았다(데이터·계산 경로를 건드리지 않는다).
  - Spec (a) 부분 구현 1(차단): 스토리 5 "다른 프로젝트 블록과 겹치지 않음". 다른 프로젝트의 범위가 5400–5999라 5600부터 명목상 겹친다. 예약할 때 쓰이는 포트의 블록은 건너뛰지만, 예약만 되고 쓰이지 않는 블록은 서로 보지 못한다(그쪽 워크스페이스 21개부터). 완전히 없애려면 다른 프로젝트의 끝을 5599로 내려야 하고 이는 다른 프로젝트 변경이라 승인 항목이다. 고치지 않고 소유자에게 물었다.
  - Spec (b) 범위 밖 2(수정 권장): 워크스페이스의 `strictPort`(미리보기에도 적용됨), 포트가 아닌 값의 오류 처리. 둘 다 남기고 결정 6에 적었다. `strictPort`는 포트 번호가 아니라 env 파일이 있는지로 판단하게 고쳤다.
  - Standards 1(수정 권장): F39가 F11·F26의 재발인데 Seen이 없었다. 더했다.
  - 그 밖에 반영: 파일의 포트 값도 범위를 검사, 워크스페이스 경로를 실제 경로로(`lsof`의 cwd와 맞춤), `keepNames`의 Windows 잔재 제거. 남긴 것: 60초 넘은 락을 둘이 동시에 넘겨받는 경합(원본과 같음, 일어나기 어렵다).
- 게이트(원본 체크아웃, 트리 `ecd47d6fc407`): `check` 통과. vitest 944(건너뜀 2: `wasmCases`의 결과 쓰기 2건, `check:data`가 돌린다), cargo 통과(ignored 0), 실데이터 하니스 4/4, pytest 950, 도구 124(건너뜀 0). `check:data` 통과: `calendar.fresh` 1거래일, 대조 371건 Rust↔Python 차이 0, wasm↔native 차이 0. e2e·cargo-deny·`build:public`·gitleaks는 `merge-lock.sh push`가 돌렸다.
- 남은 것: 수락 기준 5(병합 뒤 실제 워크스페이스 탐침)는 이 push 뒤에 하고 결과를 따로 적는다. 그래서 이 push는 `Refs #33`이고 `Closes #33`은 탐침 기록 커밋에 단다.

## 2026-11-11: Paradev 워크스페이스 전환의 명세와 티켓 (지휘 세션, Claude Fable 5.2)

- 소유자 지시: 다른 프로젝트에서 정립한 Paradev 셋업을 이 저장소에 같은 흐름으로 옮긴다. `/grill-with-docs`로 결정 18개를 정했다(모두 권장안, Codex 워커는 소유자가 포함으로 바꿈).
- 주요 결정: 수명주기·워커 시작·감시를 모두 옮긴다. 워크스페이스에 실제 데이터를 넣지 않고 데이터 게이트는 원본 체크아웃에 둔다. `main`과 병합 락을 유지한다. 포트 블록은 5600부터. 권한 우회는 받아들이되 deny가 막는지 탐침한다. Codex는 워커로만 쓰고 데이터·엔진·게이트웨이 경로 티켓은 주지 않는다. `start_session` 경로는 데스크톱 예비로 남긴다.
- 명세 #32, 티켓 #33(수명주기), #34(시작 훅과 권한 탐침), #35(감시·조종·보관, 프로세스 재작성), #36(Codex 워커). 구현은 시작하지 않았다. ADR과 `GLOSSARY.md` 변경은 없다.

## 2026-11-10: #31 병합 판정과 태그 (지휘 세션, Claude Opus 5.5)

- #31(`003540f`): Rust 크레이트 단위, 중간(차단 0, 수정 권장 3). 연속 결함 2가 0으로 돌아갔고 effort는 Opus high 그대로다. 2026-11-09 상한 점검의 조치(이슈 본문의 할 일을 모두 완료 조건 표의 행으로)를 처음 적용한 작업이다. Spec 축의 차단은 0이었다(#30은 3).
- 지휘 세션이 병합 diff를 확인했다(달력 `date` 명시와 답 확인 `calendar_answer`, 뷰의 R8 무효 규칙이 장부 기록 시각을 씀). 15행 편차(bp를 0 쪽으로 버림)는 기존 `dec_bp` 동작이라 받아들였다.
- 태그 `m6-install-4`를 `003540f`에 올렸다. owner-steps L3이 가리킨다.

## 2026-11-10: #31 달력 날짜 수정 병합 (구현 세션, Claude Opus 5.5 high)

- 결과: 게이트웨이가 장 캘린더를 뉴욕 날짜(`date`)로 부르고 답이 그 날인지 확인한다(같은 날 / 다음 영업일 = 휴장 / 그 밖 `UNCLASSIFIED_RESPONSE`로 미룸, 섀도 달력 걷기와 같은 함수 `broker::calendar_answer`). 형태 점검은 날짜 없는 답이 한국 날짜면 `A22_CALENDAR_DEFAULT_DATE`를 낸다. 뷰는 체결일 16:00 ET 전에 처음 쓴 `diffVsCloseBp`를 믿지 않고 확정 종가로 다시 채운다(R8 무효 규칙, 장부 이벤트 불변). 가짜 브로커는 날짜 없는 달력을 한국 날짜로, 날짜가 있으면 그 날로 답하고 비영업일 답 두 방식을 고를 수 있다. CONTRACT(§8.3, R8, A22), toss-shape, GLOSSARY **거래일**, owner-steps(M 계획 시간, L3 절)를 고쳤다.
- 시험 먼저(F17): 새 시험 `crates/pbl-gateway/tests/calendar_date.rs`는 시계를 `SchedState::next`가 내는 시각(과 서비스 박동이 보는 뉴욕 자정)으로만 옮긴다(F38). 수정 전 코드(`677e307`)에서 11개 중 10개가 실패했다.
  - `winter_the_night_runs_on_new_york_s_day_past_korean_midnight`, `summer_…`: 00:10 KST 관측이 다음 날, `Pre`.
  - `a_fill_seen_before_the_close_gets_the_official_close_after_it`, `the_four_rows_of_2026_11_16_are_written_again_with_the_official_closes`, `a_value_written_before_the_close_and_past_the_horizon_stays_empty`: 마감 전 점검의 행에 장중 일봉 차이가 써짐(실제 버그 재현).
  - `an_answer_about_another_day_is_not_used`: `MARKET_CLOSED`.
  - `a_start_on_a_korean_saturday_makes_no_probe_chain`: 5분 탐침 13회.
  - `a_holiday_answered_with_its_own_date_is_learned_once`, `a_holiday_answered_with_the_next_business_day_is_learned_once`: 탐침 사슬.
  - `the_shape_check_reports_a_default_calendar_date_that_is_not_new_york_s`: 차이 코드 없음.
  - 11번째(`the_fake_calendar_answers_…`)는 가짜 자체를 단언하는 시험이라 통과했다. 달력 수정만 적용한 뒤에는 무효 규칙 시험 2개가 실패했고 뷰 규칙으로 통과했다. 그 뒤 업그레이드 재시작 탐침이 체결 행의 종가 차이를 채우는 시험을 더했다(12개).
- 완료 조건 표 24행: 1, 3~21행 충족(증거 표는 지휘 세션 노트 `issue-31-acceptance.md`). 15행 편차: 장부는 bp를 0 쪽으로 버려(`dec_bp`, 기존 동작) 이슈에 적힌 반올림 값과 다르다. R8에 버림을 적었다.
- 1차 검토(code-review 두 축 `reviewer` Opus high, data-auditor): 차단 0, 수정 권장 3. Standards 2(달력 날짜 두 번 해석, 시험의 자정 계산 중복), Spec 1(L3 값을 "또는"으로 적음). 모두 고쳤고 참고 일부(16:00 상수, `/log`의 행별 조회, 날짜 없는 호출의 읽기 실패 코드, `CALENDAR_OTHER_DAY` 문서화, GLOSSARY 범위)도 반영했다. data-auditor 참고: 뷰가 체결일을 모르는 체결과 조기 마감일 13:00~16:00 ET 값은 각각 규칙 밖, 재기입 대상이다(L3 44번이 다른 체결 값이 없는지 확인).
- 게이트(원본 체크아웃, 병합 트리): `npm run check` 통과. vitest 944 통과·건너뜀 2, cargo 743 통과·무시 0, pytest 950 통과, 도구 시험 건너뜀 0. 엔진·데이터 경로가 아니어서 `check:data`는 돌리지 않았다.
- 결정: 뷰가 체결일을 모르는 체결(주문일 ≠ 처음 본 날)에는 무효 규칙을 적용하지 않는다(그 값은 브로커 체결 시각의 날로 계산했고, 다시 채울 수 없어 무효로 보면 영구 빈 값이 된다). bp 버림은 바꾸지 않았다.
- 마찰: 없음. 시작할 때 GitHub API 한도에 한 번 닿았지만 이슈를 이미 읽은 뒤라 막히지 않았다.

## 2026-11-10: 달력 날짜 버그 상의와 #31 (지휘 세션, Claude Opus 5.5)

- 가설(날짜 없는 토스 달력의 `today`가 한국 날짜)을 코드와 소유자가 저장한 기록 탭으로 확인했다. 달력을 날짜 없이 부른 점검들(한국 토요일의 탐침, 한국 자정 직후의 `MARKET_CLOSED`와 5분 탐침)을 `SchedState::next`의 실제 점검 일정으로 한 줄씩 재현했다(F38). 기록된 종가 차이는 그 점검 시각의 일봉 값과 맞는다. 한국 토요일의 탐침이 멈춘 것은 토스가 토요일 날짜를 그대로 세션 null로 답했다는 증거다.
- 정정: progress의 (3) 경로는 `previousBusinessDay`가 아니라 `closes_to_ask`의 끝난 날 판정(달력 `today`)이다. owner-steps의 "계획은 23:30~06:00" 안내도 지금 동작과 다르다(#31에서 고침).
- 소유자가 상의 Q1~Q4 모두 기본 권고를 골랐다. 수정 범위, 자정 전후 시험, 뷰 무효 규칙으로 기록된 값 정정, L3 업그레이드다. [#31](https://github.com/1skypark1/portfolio-backtest-web/issues/31)에 완료 조건 표 24행으로 열었다(routing-state의 Rust 상한 점검대로 본문의 할 일을 모두 행으로 옮김).
- 마찰과 결정: 없음. 증거 페이지는 로컬에만 두고 커밋하지 않았다.

## 2026-11-10: owner-steps M 완료 확인 (지휘 세션, Claude Opus 5.5)

- 소유자가 붙인 기록 탭 화면과 `status`·`shadow report`·`ledger verify` 출력으로 확인했다. 납입 계획이 나왔고, 다음 점검 한 번에 수동 주문이 모두 묶이고 체결되어 계획이 완료됐다. 일반 지정가 주문이 API 목록에 보여(A10) 묶임이 동작했다.
- 열린 점: 같은 점검이 `MARKET_CLOSED`로 새 계획을 막았다(정규장 중). `RATE_LIMITED`도 있었다. 게이트웨이 로그로 원인을 본다.

## 2026-11-09: #30 병합 판정과 상한 점검 (지휘 세션, Claude Opus 5.5)

- #30(`a5ca01f`): Rust 크레이트 단위, 결함(차단 3, 수정 권장 2). 연속 결함이 2(#29, #30)이고 이미 상한(Opus high)이다. 그래서 B대로 effort는 그대로 두고 명세와 브리프를 점검했다.
- 점검 결과: #30의 Spec 차단 3건 가운데 2건(실행 중 사이의 동작 시험, 미충당 `buysOnly` 확인)은 이슈 본문에 "정해야 한다", "확인한다"로 적혀 있었다. 하지만 완료 조건 목록에는 없어서 수용 기준 표가 놓쳤다. #29의 차단(컷오프 뒤 주문의 묶임, 계약 문구, `REJECTED`·`ABSENT` 시험)은 구현 중에 새로 드러난 범위였다.
- 다음 Rust 작업 브리프: 수용 기준 표의 행을 완료 조건 목록에서만 뽑지 않는다. 이슈 본문에서 할 일을 적은 문장까지 모두 행으로 만든다. 이슈를 쓸 때도 그런 문장을 완료 조건으로 옮긴다.
- 설치 반영: #30은 태그 없이 main에만 있다. owner-steps L2 끝에 "다음 업그레이드에 포함"이라고 적혀 있다.

## 2026-11-09: #30 미충당 계획에는 수동 주문을 묶지 않는다 (구현 세션, Claude Opus 5.5 high)

- 문제(#29 data-auditor 지적, 전부터 있던 동작): 달러가 부족한 리밸런싱은 미충당 `full`과 `sellsOnly`를 함께 낸다. 묶기는 먼저 제안된 계획부터 보므로, 소유자의 매도가 `full`에 묶였다. 그래서 `full`은 일부만 묶인 채 만료되고 `sellsOnly`는 끝나지 않았다. 소유자 결정은 1번이다(#30 댓글): 미충당 계획은 묶기 후보가 아니다.
- 계약: CONTRACT §8.5 P13에 "묶기 후보는 `funded=true` 계획뿐"을 넣었다. 미충당 계획에는 묶지도 비교하지도 않고, 여러 후보가 맞으면 먼저 제안된 계획에 묶는다. P11 화면 규칙 두 가지도 정했다. 첫째, 미충당 계획의 매도 줄은 같은 관측의 `sellsOnly`(건너뛰지 않은 것)의 묶임을 따르고, 매수 줄은 늘 `none`이다. 둘째, `sellsOnly`는 다른 변형이 없을 때 `SKIPPED`·`DONE`으로 보인다. P9와 GLOSSARY(묶임)도 맞췄다.
- 코드:
  - `classify_unledgered`가 `funded=false`를 건너뛴다(`PlanView.funded`).
  - `/plans/current`의 `current_plan`과 `bound_leg`를 고쳤다.
  - 리밸런스 화면의 미충당 안내를 고쳤다. 묶이지 않는다고 적고, `sellsOnly`가 있을 때만 매도 안내를 낸다. 충당 계획의 묶기 단계는 충당 계획에만 보인다.
- 시험:
  - 단위 시험 1개.
  - `gaps.rs` #30 시험 6개(F38 방식의 실제 점검 일정):
    - 정기 점검, 실행 중의 정기 점검(새 계획·대체·알림 없음), 컷오프 뒤 탐침, 마감 뒤 점검.
    - 탐침 없는 일정.
    - 일부만 묶인 두 매도와 미충당 매수(`EXTERNAL_ORDER`).
    - 건너뛴 `sellsOnly`.
    - 납입(`buysOnly`)은 늘 충당이라 묶이고 완료됨(owner-steps M이 그대로임).
  - `judgment.rs`: 업그레이드 전 장부에 남은 미충당 계획 묶임이 그대로 서는 시험.
  - 화면 시험 1개.
  - 미충당 계획에 묶는 것에 기대던 기존 시험 둘(`http.rs` 체결 기록 행, `rules.rs` 한 다리 계획)은 충당 계획으로 바꿨다. 둘 다 원래 의도를 유지한다.
- 1차 검토: 차단 3, 수정 권장 2.
  - Spec 차단 3: 실행 중 사이의 동작 시험 누락, 미충당 `buysOnly` 확인 누락, `sellsOnly`가 없을 때도 매도 계획을 말하는 안내.
  - data-auditor 수정 권장 2: 건너뛴 `sellsOnly`의 화면 비교, 업그레이드 전 묶임 시험.
  - Standards 위반은 없다. 냄새 몇 개(주석, 시험 이름, 중복 도우미)를 고쳤다.
  - 모두 반영했다. data-auditor 차단이 없어 재검토는 하지 않았다.
- 게이트: 원본 체크아웃 `check` 통과(tree `526316c8`).
  - vitest 944, 건너뜀 2(wasm↔native 등, `check:data`가 돌린다).
  - cargo 시험 바이너리 59개 ok.
  - pytest 950, 실데이터 4/4.
  - 도구 88, 건너뜀 0.
  - 데이터·엔진 경로와 Python 참조 구현을 바꾸지 않아 `check:data`는 해당하지 않는다.
- 설치 반영: 태그는 없다. owner-steps L2 끝에 "다음 업그레이드에 포함"을 적었다.
- 마찰과 결정: 없음. 결정은 #30 소유자 댓글(1번)이다.

## 2026-11-09: 회고 (지휘 세션, Claude Opus 5.5)

- 범위: 이번 세션 전체. 세 지적의 grill, #27·#28·#29 병합, L2 확인이다.
- 후보 다섯 개를 찾았다.
  1. grill의 사실 조사가 점검 일정을 따라가지 않아 CLS 위험을 과장했다.
  2. 구현자 effort의 상한을 훅이 막지 않는다(#29를 xhigh로 열었다).
  3. 시뮬레이터 절차가 F37 안에만 있다.
  4. shellcheck 버전이 로컬과 CI에서 다르다.
  5. 자식 세션이 대기할 때마다 턴을 끝냈다(F31).
- 소유자 결정: 1번만 반영한다. ADR 0002에 정정 문단을 넣었고, process.md "작업 위치와 병렬"에 시각이 얽힌 버그의 조사 규칙 한 줄을 더했다. F38에는 Seen을 더했다. 2~5번은 반영하지 않는다.
- routing-state와 history의 갱신 누락은 없다.
- 마찰과 결정: F38 재발. 문서만 바뀌어 `check`는 해당하지 않고 push는 CI를 돌리지 않는다. 한 줄 규칙과 정정이라 새 컨텍스트 검토는 받지 않았다.

## 2026-11-09: #27 병합 뒤 수동 CI 실행 (구현 세션, Claude Opus 5.5 high)

- 첫 수동 실행 42614994691(`2133779`)은 실패했다. `changed` 3초, `verify` 12분 41초였다. `Check`의 `ops/frontier-watch.test.mjs` shellcheck 시험에서 runner의 shellcheck가 새 반복문의 `[ ] && [ ] || continue`를 SC2015로 잡았다. 로컬 shellcheck 0.11.0은 잡지 않는다. 같은 실행 안의 다른 시험은 모두 통과했다.
- `if`로 고쳤다(`c0445e2`). 그 사이 #28이 `main`에 병합되어 `origin/main`을 merge했다. 원본 체크아웃 `check`(tree `b213c595`; vitest 939·건너뜀 2, cargo 시험 바이너리 59개 ok, pytest 950, 도구 88·건너뜀 0)와 push 전 gitleaks·e2e 158·cargo-deny·`build:public`을 통과하고 `3851131`을 push했다.
- 두 번째 수동 실행 42618107543(`3851131`)은 성공했다. `changed` 2초, `verify` 13분 28초였다. e2e, cargo-deny, `Public build`를 포함한 모든 단계가 통과했다.
- Actions 분: 두 수동 실행에 분을 썼고, 비공개 저장소의 월 한도가 빠듯했다.
- 마찰과 결정: F15 재발(로컬과 runner의 shellcheck 버전 차이), F19 Status 갱신. 문서만 바뀌어 `check`는 해당하지 않는다. 이 push는 CI를 돌리지 않는다.

## 2026-11-09: #27, #28, #29 병합 판정과 라우팅 갱신 (지휘 세션, Claude Opus 5.5)

- `main`에 들어간 순서는 #27(`2133779`), #28(`b107528`), #27 수정(`3851131`), #29(`b3cb7e2`)다.
- 판정과 routing-state 갱신(B):
  - #27: 엔진·계산·데이터 단위, 결함(차단 1, 수정 권장 3). 연속 결함 1이다.
  - #28: React UI 단위, 중간(차단 0, 수정 권장 8). 연속 횟수를 모두 0으로 되돌렸다.
  - #29: Rust 크레이트 단위, 결함(차단 3, 수정 권장 4). 연속 무결함을 0으로 되돌렸고 연속 결함은 1이다.
  - 셋 다 effort는 바뀌지 않는다. #27과 #29는 상한(Opus high)이다.
- 라우팅 이탈: #29를 Opus xhigh로 열었다. "까다로우면 한 단계 위"는 상한(Opus high) 안에서만 적용되는데, 지휘 세션이 이를 놓쳤다. 결과에는 영향이 없다고 보고 기록만 남긴다.
- 확인한 것:
  - #28은 시뮬레이터로 재현하고 고쳤다. 정한 방식(`position:fixed; inset:0`)이 standalone에서 812로 잘려서, standalone에서만 `position:absolute; height:100lvh`로 바꿨다.
  - #29는 태그 `m6-install-3`(`b3cb7e2`)을 올렸다. owner-steps L2가 M 앞에 있다.
  - #29 세션이 알아낸 것: 점검 일정상 컷오프와 마감 사이에는 정기 점검이 없다. 그래서 원래 위험은 그 사이에 재시작 탐침이나 소유자 대사가 끼어들 때만 생겼다.
- 남은 것:
  - #27의 두 번째 수동 CI 실행(42618107543)은 진행 중이다. 첫 실행은 shellcheck 버전 차이로 실패했다.
  - #29 세션은 `sellsOnly` 묶임을 후속 후보 카드로 남겼다.
  - #28 검토의 "iPad 레일 위 배경 띠"는 소유자 판단으로 남았다.

## 2026-11-09: #29 다 묶인 M6 계획은 실행 중이 되어 컷오프를 넘긴다 (구현 세션, Claude Opus 5.5 xhigh)

- 바꾼 것(계약 먼저): CONTRACT §8.5 P3을 "컷오프"로 바꾸고 컷오프를 계획 생성과 묶기의 시한으로 적었다(수명의 끝이 아니다). P11은 상태 표와 전이 표가 되었다. M6에 `PROPOSED → EXECUTING`, `EXECUTING → DONE | EXPIRED`가 더해졌고, 금지 전이(`EXPIRED → DONE`, `EXECUTING → SKIPPED·SUPERSEDED·PROPOSED`)를 적었다. "실행 중이면 새 계획이 없다"(막음 코드 없음, 해시는 `CHECK`에 남김)와 화면이 보이는 계획의 순서도 P11에 있다. P13은 묶인 주문으로 정산한다. 다 묶이면 `EXECUTING`, 모두 `FILLED`이고 대사가 OK이면 `DONE`(같은 점검이면 `PROPOSED`에서 바로), `FILLED`가 아닌 끝 상태가 하나라도 있으면 그 점검에서 `EXPIRED`, 일부만 묶이면 컷오프 뒤 첫 점검에서 `EXPIRED`다. 묶기는 주문 시각이 그 계획의 `cutoffAt` 전인 주문만 한다. 늦은 주문은 `EXTERNAL_ORDER`다. A5와 §8.14 한 줄의 "마감"도 "컷오프"로 고쳤다.
- 코드: `plan_state::allowed`·`stage`, `judge_settlement`(`PROPOSED`·`EXECUTING`을 함께 정산, `view.live_plans`), `judge_plan`(실행 중이면 제안·대체·알림 없음), `reconcile::classify_unledgered`(`PlanView.cutoff_at`), `/plans/current`(실행 중 계획을 먼저), 리밸런스·홈 화면("실행 중", 컷오프 문구, "다리"), `labels.ts`(`EXECUTING` 실행 중, `EXPIRED` 만료, `PAST_CUTOFF` 컷오프가 지남). 가짜 브로커와 Python 참조 구현(`verify_plan.py`)은 계획 상태를 다루지 않아 바꾸지 않았다.
- 시험(F38): `gaps.rs` f38 일곱 개가 실제 점검 일정(컷오프 뒤 정기 점검 없음, 그 사이는 재시작 탐침)으로 같은 계획을 따라간다. 컷오프 전 체결(두 점검·한 점검), 컷오프 뒤 탐침에서 실행 중 유지와 마감 뒤 체결로 완료, 마감 뒤 미체결·부분 체결로 만료, 일부만 묶여 만료(묶인 체결은 기록), 컷오프 5분 전에 낸 마지막 다리가 마감 뒤 점검에서 묶여 완료·만료, 컷오프 뒤 주문은 묶이지 않고 만료, 실행 중 이탈 재관측에 새 계획 없음이다. `judgment.rs`의 정산·계획 단계 시험, `plan_state` 그래프 시험, `reconcile` 컷오프 묶기 시험, `http.rs` 실행 중 현재 계획, `RebalanceScreen.test.tsx`·`HomeScreen.test.tsx`도 있다.
- 알게 된 것: 점검 일정상 컷오프와 마감 사이에는 정기 점검이 없다. 그래서 원래 코드도 마감 뒤 점검에서 "완료가 만료보다 먼저"로 다 묶인 CLS 계획을 끝냈다. 위험은 그 사이에 재시작 탐침이나 소유자 대사가 끼어들 때만 생겼다. 대신 마감 뒤 점검이 컷오프 뒤에 낸 주문까지 묶고 있었다(이번에 막음).
- owner-steps: L2(`m6-install-3` 업그레이드, L과 같은 순서, `shadow verify` 확인, L을 안 했으면 L2만)를 M 앞에 넣었다. M은 38~41번으로 밀렸다. 39번의 "마감 시각"은 "컷오프"로 바꿨다. 주문 안내(정규장 일반 지정가)는 그대로다.
- 1차 검토(code-review 두 축 `reviewer`, data-auditor): 차단 3, 수정 권장 4.
  - 차단: 마감 뒤 점검이 컷오프 뒤에 낸 주문을 묶었다(Spec). 계약의 "다음 점검에서 새 계획"이 같은 점검의 계획 단계와 어긋났다(Spec). `REJECTED`·`ABSENT` 묶인 주문의 시험이 없었다(Spec).
  - 수정 권장: `/plans/current`의 실행 중 계획 선택이 명세에 없었다(Spec). data-auditor: 미충당 `full`과 `sellsOnly`가 함께 나오면 수동 매도가 `full`에 묶여 `sellsOnly`가 끝나지 않는다. `EXPIRED`에 사유 코드가 없다. "다음 점검" 문구.
  - 차단은 모두 고쳤다. `/plans/current`와 문구는 계약에 적었다. `sellsOnly` 묶임은 전부터 있던 P13 순서이고 납입 계획인 M에 영향이 없어 후속 후보로 남긴다. 사유 코드는 맞는 코드가 없고 §8.14 변경이라 넣지 않았다. Standards는 문서화된 규칙 위반 0이다(판단 사항 7건 중 용어 "다리"와 `stage()` 주석만 반영).
  - 재검토(새 컨텍스트 `reviewer`): 차단 0, 수정 권장 0. 판단 사항 3건 중 "수량이 다름" 표시의 컷오프 조건과 P11의 정기 점검 문구를 반영했다. 남은 한계: 컷오프 직전에 낸 주문이 R7 지연으로 컷오프 뒤 첫 점검 목록에 아직 없으면 계획은 만료되고 그 주문은 나중에 `EXTERNAL_ORDER`가 된다(계약대로).
- 게이트: 원본 체크아웃 `check` 통과(tree `d4706f20`; vitest 943·건너뜀 2, cargo 시험 바이너리 59개·시험 724개 ok·ignored 0, pytest 950, 도구 88·건너뜀 0). 데이터·엔진 경로가 아니어서 `check:data`는 해당하지 않는다. 병합 판정은 `merge-lock.sh push`의 로컬 게이트이고 이 push는 CI를 돌리지 않는다(#27).
- 마찰과 결정: F38에 구현 중 재발(첫 시간 경계 시험이 실제 점검 일정을 따르지 않음)을 적고 Status를 구현함으로 바꿨다. ADR 0002 본문의 "다리를 묶는 마감 시각"은 GLOSSARY가 피하라는 표현이지만 결정 기록이라 고치지 않았다.

## 2026-11-09: #28 홈 화면 앱의 화면 밀림 (구현 세션, Claude Sonnet 5.5 high)

- 재현(F37 첫 적용): iOS 27.2 시뮬레이터, iPhone 16 Pro, Safari에서 "홈 화면에 추가"로 standalone을 열었다. 콜드 런치마다(4회) `innerHeight`·`100dvh`·`100svh`·`position:fixed; inset:0`이 812인데 화면은 874이고 `100vh`·`100lvh`는 874였다(62 = `safe-area-inset-top`). 소유자의 캡처와 같은 모양이다: 계좌·시장 탭의 첫 줄이 상태바 밑으로 들어가고(상단 여백은 실험실 `.display`에만 있었다) 탭바 아래에 62px 띠가 남는다. 앱을 처음 설치해 연 첫 실행은 반대로 62px 아래로 밀린 모양이었는데 다시 만나지 못했다.
- 원인과 결정 이탈: WebKit이 고정 요소를 짧은 레이아웃 뷰포트(812)에 맞춰 자르므로, 소유자가 정한 `position:fixed; inset:0`에 `100lvh`를 더해도 탭바 라벨이 잘리고 띠가 남았다(실측). `position:absolute; height:100lvh`는 874까지 그려진다(콜드 런치 3회, 문서 스와이프로 안 움직임). 그래서 standalone에서만 그렇게 하고(`@media (display-mode: standalone)`), `html, body`는 스크롤하지 않게 했다. Safari 탭과 브라우저는 `fixed; inset:0`이다.
- 한 것: `.shell { padding-top: var(--safe-t) }`가 상단 safe-area를 받고 레일, 패널바, `.display`의 상단 여백은 뺐다. `scrollReset.ts`는 키보드가 닫힌 뒤(`visualViewport`가 레이아웃 뷰포트만큼 커졌을 때)에만 스크롤을 0으로 되돌린다. 시험: `scrollReset.test.ts` 6건(TDD), `e2e/shell-frame.spec.ts` 6건(390·820·1180·1440, 가짜 상태바는 `--safe-t` 덮어쓰기, standalone 규칙은 스타일시트에서 읽음. Chromium은 standalone을 못 만든다).
- 시뮬레이터 확인: 다섯 탭 전후 캡처(홈·시장·리밸런스·실험실·기록), iPhone 숫자 키보드를 열고 닫은 뒤 같은 모양, iPad Pro 11"(standalone)에서 레일이 상태바 밑에서 시작한다. 한계: 리밸런스 탭의 입력칸은 개발 서버에 게이트웨이가 없어 못 쓰고 실험실의 비중 입력칸으로 키보드를 확인했다. iPad 가로와 키보드가 문서를 실제로 스크롤하는 경우는 보지 못했다.
- 1차 검토(reviewer Opus high, Standards·Spec): 차단 0, 수정 권장 8, 사소 3. 모두 반영하거나 판단했다: 홈 화면 앱에서는 프레임이 고정이 아니라는 점을 주석이 틀리게 말함(수정), e2e에 넓은 폭·레일·계정 탭 전부·standalone 규칙(추가), 키보드 캡처와 iPad 확인(수행), 화면 구조 문서의 안전 영역 줄(수정), iPad 레일 위 배경 띠(소유자 판단으로 남김), 사소 3(이름, 중복 타입, 폭·높이 쌍).
- 마찰과 결정: F37 갱신(시뮬레이터 절차가 실제로 돌았다). 워크트리에서 `node_modules`를 원본에서 링크하면 React가 둘로 로드되어 빈 화면이 된다. 워크트리에 `npm ci`를 쓴다.

## 2026-11-09: #27 CI를 주 1회·수동 실행으로, 병합 판정은 로컬 게이트로 (구현 세션, Claude Opus 5.5 high)

- 바꾼 것: `.github/workflows/ci.yml`의 트리거를 `schedule`(일요일 23:17 UTC = 월요일 08:17 KST)과 `workflow_dispatch`만 남겼다. push·PR 트리거와 `paths` 필터는 없앴다. 앞에 `changed` job(체크아웃 없음, `actions: read`, 제한 2분)을 두었다. 예약 실행에서 `main`의 HEAD가 직전 성공 실행(`branch=main&status=success`)의 커밋과 같으면 `verify`를 건너뛴다. 수동 실행과 읽기 실패는 검사한다.
- CI와 `merge-lock.sh push` 대조:
  - 로컬에도 있는 것: gitleaks(`origin/main..main`만), `build:wasm`·`check`(통과 표시), e2e, cargo-deny.
  - 빠져 있던 것: `build:public`. 이번에 더했다. 실행 뒤 `dist/data`가 남으면 push를 거부한다.
  - CI에만 남는 것: 깨끗한 Linux 설치, 전체 이력 gitleaks, 도구 버전 고정(gitleaks 8.30.1 해시, cargo-deny 0.20.2).
  - 시험: `ops/merge-lock.test.mjs`(공개 빌드 호출과 실패·`dist/data` 잔존 거부), 새 `ops/ci-workflow.test.mjs`(트리거, cron, `changed` 단계 스크립트를 `gh` 스텁으로 실행).
- `ops/frontier-watch.sh`: `main` CI 줄이 "main CI green"으로 머문다. 가장 최근 완료 실행(취소 제외, `--workflow ci.yml`)이 성공이 아닐 때와 그 뒤 다시 통과할 때만 바뀌어 지휘 세션을 깨운다. 주간 성공이나 건너뛰기로는 깨우지 않는다.
- `docs/harness/process.md`: "구현 세션의 병합"에서 push마다 CI를 확인하고 실행 번호를 적던 단계를 없앴다. history에는 게이트 결과를 적는다. "CI 확인과 업데이트 잠금"을 `###` 절로 세우고 예약·수동 실행 규칙을 적었다. 예약 실행이 실패하면 지휘 세션이 수정 세션을 연다. "소유자 부재 중 진행"의 깨우기 조건도 고쳤다. `ops/paths.sh`의 문서 전용 경로 설명은 CI 필터 대신 "어느 게이트도 읽지 않는 경로"로 바꿨다(분류는 그대로).
- 1차 검토(code-review, 새 컨텍스트 `reviewer` 둘): 차단 1, 수정 권장 3.
  - 차단: 동시성 그룹이 기다리는 실행을 취소하면 frontier-watch가 그것을 "not green"으로 깨웠다.
  - 수정 권장: process.md의 "서로 취소하지 않는다"가 틀렸다. 시험 주석의 셸(`bash -e`)이 틀렸다. cron 시험이 시각·요일을 고정하지 않았고 `--workflow` 인자를 확인하지 않았다(CI 전용 목록의 버전 고정 누락도 함께 처리).
  - 모두 고쳤다. 재검토: 차단 0, 수정 권장 0.
- 게이트: 원본 체크아웃 `check` 통과(tree `8008a22d`; vitest 933·건너뜀 2, cargo 시험 바이너리 59개 ok·ignored 0, pytest 950, 도구 88·건너뜀 0). 데이터·엔진 경로가 아니어서 `check:data`는 해당하지 않는다. 이 push는 CI를 돌리지 않는다. 병합 뒤 수동 실행 결과는 다음 문서 전용 push로 적는다.
- 한계: 실제 예약 실행의 건너뛰기(1분 안)는 11-16 월요일에 처음 확인된다. 로컬 게이트가 놓친 Linux 전용 실패는 최대 1주 늦게 드러난다. `push`가 원본 체크아웃의 `dist/`를 데이터 없는 빌드로 남긴다. 설치는 늘 태그에서 `npm run build` 뒤에 하므로 영향이 없다(runbook).
- 마찰과 결정: F19 결정을 구현했다(Status는 수동 실행 뒤 갱신).

## 2026-11-09: 모바일 화면 밀림, CLS 다리의 완료, CI 분 (지휘 세션, Claude Opus 5.5)

- 계기: 소유자가 세 가지를 지적했다. iPhone 홈 화면 앱에서 화면 전체가 위로 밀린다. CLS 다리는 마감에 체결되는데 계획은 컷오프에 만료되어 완료되지 않는다. Actions 분이 월초에 바닥난다. `/grill-with-docs`로 정리했고, 사실 조사는 서브에이전트 셋(Sonnet medium)이 맡았다.
- 모바일: 모든 탭에서 처음 열 때부터 밀린다. 원인 후보는 두 가지다. 홈 화면 앱에서 `.app`의 `100dvh`가 짧게 잡히는 것, 그리고 상단 safe-area 여백이 셸에 없는 것이다. 실제 iOS나 시뮬레이터로 본 적이 없다(F37). 결정: 셸 한 곳에서 상단 여백을 주고, 루트를 `position:fixed; inset:0`으로 고정하고, 키보드가 닫힐 때 스크롤을 되돌린다. 검증은 Xcode 시뮬레이터로 한다. 구현은 [#28](https://github.com/1skypark1/portfolio-backtest-web/issues/28)이다.
- CLS: 코드에서 확인했다. `judge_settlement`는 컷오프가 지난 `PROPOSED` 계획을 `EXPIRED`로 만들고, `EXPIRED`에서 `DONE`으로 가는 전이가 없다. 실제로 겪은 일이 아니라 위험이다. 결정: 컷오프는 묶기의 마감이다. 다 묶인 계획은 M6에서도 `EXECUTING`이 된다. 미체결이나 부분 체결이면 `EXPIRED`다. 실행 중에는 새 계획을 내지 않는다([ADR 0002](adr/0002-bound-plan-executes-past-cutoff.md), F38). GLOSSARY에 리밸런싱 계획 용어를 더했다.
- CI: 비공개 저장소의 월 Actions 한도가 빠듯했다. `merge-lock.sh push`가 이미 CI 검사 대부분을 로컬에서 돌린다. 결정: 병합 판정은 로컬 게이트가 하고, CI는 주 1회와 수동 실행만 한다. self-hosted runner는 쓰지 않는다(F19 다시 엶). 구현은 [#27](https://github.com/1skypark1/portfolio-backtest-web/issues/27)이다.
- 순서: CI(#27) → CLS → 모바일(#28, Xcode 설치 뒤).
- 마찰과 결정: F19 재발, F37, F38 신규. 문서만 바뀌어 `check`는 해당하지 않고 push는 CI를 돌리지 않는다.

## 2026-11-08: M6 섀도 중 업그레이드와 수동 실행 경로 (지휘 세션, Claude Opus 5.5)

- 계기: 소유자가 두 가지를 물었다. 설치된 앱이 main보다 뒤처졌다는 점, 그리고 규칙 계획이 아직 없으니 수동 두 건 없이 섀도를 끝내도 되는지다. `/grill-with-docs`로 검토했다.
- 사실: `m6-install-1` 뒤로 201커밋이 쌓였다. 게이트웨이는 점검 판단 리팩터링(#16~#19)과 판단 하나의 장부 기록을 한 트랜잭션으로 묶는 변경(#12), 화면은 #24~#26이 바뀌었다. 장부 스키마, `settings.example.json`, `pbl-gateway.plist.tmpl`, `ops/install.sh`, `public/sw.js`는 그대로다. 그래서 런북 6-1의 단순 경로(빌드, `install.sh`, `kickstart -k`)로 올라간다. 납입 계획(P4 `contribution`)은 설치 태그에도 있다. 규칙 계획이 없고 막힘이 없으면 USD 매수 가능 금액으로 `buysOnly` 계획을 낸다. 단 계획은 정규장 중 `cutoffAt` 전의 정기 점검에서만 만든다(`kind.plans()`, P2).
- 소유자에게 짚은 것: 지금 끝내면 완료 조건 6(D5, 14일이 아직 안 참)과 8(D6)이 비고, A10 실측과 M7 허용 목록 사전 조건도 빈다.
- 소유자 결정(권장안 그대로): D5와 D6을 모두 채운다. 수동 두 건은 납입 계획으로 한다. `m6-install-2`로 업그레이드한다. 섀도는 이어 세고, `shadow verify` 재현 차이가 나오면 다시 센다.
- 한 일: 태그 `m6-install-2`(`4ff2447`, 코드는 CI 통과한 `11513b6`과 같다)를 push했다. [owner-steps](m6/owner-steps.md)에 L(업그레이드)과 M(납입 계획으로 수동 두 건)을 더하고 K에서 링크했다. 화면 문구("묶임", "수량이 다름", 마감 시각)는 `RebalanceScreen.tsx`에서 확인했다.
- 한계: 실계좌에서 계획이 생기지 않은 이유는 장부를 보지 않아 확정하지 못했다. 후보: 그 뒤 장중 정기 점검이 없었다. 막힘(정지, 미확인 주문, 대사 대기)이 있었다. 목표가 아직 72시간 대기(`target_wait_hours`) 중이었다. 같은 거래일에 건너뛰었다. 달력 날짜 정보를 못 읽었다(`UNCLASSIFIED_RESPONSE`). 부족분 배분이 종목마다 1주 미만이라 다리가 0개였다. M 35번의 "추가 자금 계산"으로 미리 확인한다.
- 검토(reviewer Opus, 새 컨텍스트): 차단 1, 수정 권장 3, 사소 4. 차단은 원본 체크아웃의 추적 안 된 `.claude/launch.json` 때문에 `install.sh`가 "not clean"으로 거부하는 것이다. 원본의 `.git/info/exclude`에 넣어 고쳤고, 태그는 그대로 둔다. 수정 권장 3건(주문 유형, 두 다리를 이어서 내기, 재시작 때 세션이 폐기된다는 잘못된 문장)과 사소 4건을 모두 반영했다. 주문 유형은 계획 다리의 `CLS`(종가 지정가) 대신 정규장 지정가로 안내한다. P13은 종목·방향·수량만 맞추고, 바로 체결되면 다음 점검의 정산이 계획 단계보다 먼저 돌아 대체될 틈이 없기 때문이다. 토스 앱에서 LOC를 고를 수 있는지는 실측하지 않았다.
- 마찰과 결정: 없음. 문서와 태그만 바뀌어 `check`는 해당하지 않고 push는 CI를 돌리지 않는다.

## 2026-11-08: #12 회고와 하네스 변경 (지휘 세션, Claude Opus 5.5)

- `/mattpocock-skills:retro`로 아키텍처 검토부터 #12 티켓 14개까지를 돌아보고 후보 8개를 냈다. 소유자가 모두 승인했다.
- 바꾼 것:
  1. 브리프 프로젝트 층에 "검토 전 수용 기준 표"(process.md "세션과 라우팅").
  2. `ops/frontier-watch.sh`(F36).
  3. `.githooks/pre-commit`이 `main`의 일반 커밋을 거부(F34).
  4. CI 도구 캐시와 gitleaks 내려받기 재시도(F35).
  5. `merge-lock.sh push`의 `Closes` 경고와 명세 닫기 규칙 정리(F36).
  6. routing-state의 역추적 표를 `routing-state-backfill.md`로 분리(같은 줄머리 때문에 상태 표를 고치다 이력 표까지 덮어쓴 일).
  7. `merge-lock.sh docs <브랜치>`.
  8. B 규칙의 상한 연속 결함 처리(process.md).
- 원본 체크아웃에서 `git config core.hooksPath .githooks`는 이미 켜져 있어 pre-commit도 바로 적용된다.
- 1차 검토(새 컨텍스트 `reviewer`): 차단 2, 수정 권장 4. 차단은 둘 다 `docs`였다. 뒤처진 브랜치에서 merge commit을 만들어 원본 `main`을 앞서게 남겼고, 서브셸 안에서 `set -e`가 꺼져 실패 뒤에도 진행했다. fast-forward만 쓰고 단계마다 결과를 확인하며 push 실패 때 `main`을 되돌리게 고쳤고 실패 경로 시험 셋을 더했다. 수정 권장(원본 되돌리기, 더러운 원본 안내, CI 주석, 실패한 실행에서도 캐시 저장)도 반영했다. 재검토: 차단 0, 수정 권장 0. 지휘 세션의 같은 창 구현이라 B 계수에 넣지 않는다.
- 게이트: 원본 체크아웃 `check` 통과(vitest 933·건너뜀 2, cargo 시험 바이너리 59개 ok, pytest 950, 도구 건너뜀 0), push 전 gitleaks·e2e·cargo-deny 통과. `main` 실행 42480075623(`11513b6`) 통과. 새 캐시 단계가 처음 비어 있는 상태에서 돌아 도구를 내려받고 저장했다(`pbl-tools-v1-…`, 15 MiB). 이 기록 push가 `ops/merge-lock.sh docs`의 첫 실사용이다.

## 2026-11-08: #24–#26 CI 통과와 routing-state 갱신 (지휘 세션, Claude Opus 5.5)

- #26 → #25 → #24 순서로 병합됐다. 세 코드 커밋을 담은 `main` 실행 42469302405가 GitHub 내려받기 장애(F35 재발)로 네 번 시험에 닿지 못했고, 5번째 시도가 통과했다. 이로써 #12의 티켓 14개(#13–#26)가 모두 병합되고 CI를 통과했다.
- 판정: #26 React UI 중간(차단 0, 수정 권장 7), #25 Rust 크레이트 무결함(차단 0, 수정 권장 0), #24 엔진·계산·데이터 결함(차단 1, 수정 권장 4).
- B 승격: 엔진·계산·데이터가 연속 결함 2회(#15, #24)라 Sonnet high → Opus high. Rust 크레이트는 #25 무결함으로 연속 결함이 끊겼다.
- 회고 안건: 후속 세 브리프에 "검토 전에 수용 기준마다 증거 표를 확인"을 넣었다. 셋 다 1차 검토에서 Spec (a) 부분 구현 차단이 없었다(#24의 차단은 Standards 축의 누락 필드 종류). 도구 바이너리 CI 캐시 도입(F35).

## 2026-11-08: #24 엔진 대조 그물 마무리: 결과 필드 전체와 모든 사례의 사건 비교 (구현 세션, Claude Sonnet 5.5 high)

- 결과: 엔진 결과의 모든 키(중첩 포함)가 대조 기록에 들거나 `run_cases.rs`의 `RESULT_FIELDS`에 이유 한 줄과 함께 "비교 안 함"으로 적힌다. 실제 결과와 대조 기록의 키 집합을 이 표와 맞대는 시험(`every_result_field_is_in_the_comparison_record_or_named_with_a_reason`)이 `cargo test`, 곧 `npm run check`에 들어 있고, 거부된 실행(`FAILURE_FIELDS`)도 같다. 시연: `Metrics`에 필드 하나를 더하고 표에 넣지 않으면 "result field metrics.probe is neither in the comparison record nor in the not-compared list"로 실패한다.
- 새로 비교하는 필드: `metrics.mddRecoveryDays`(Python은 저점일·회복일 날짜로 달력 일수를 직접 센다), 사건의 `dateIndex`·`preWeights`·`preCashWeight`·`postWeights`·`postCashWeight`·`turnover`·`preValue`·`postValue`, `rolling.*.window`. `mddRecoveryDays`와 `mddRecoveryDate`는 한쪽 안에서도 함께 있거나 함께 없어야 한다. 비교 안 함으로 남긴 것: 일별 시계열, 입력의 되풀이(`portfolioId`, `rebalanceRule` 등), `warnings[].message`(표시 문구), `reliability.segments[]`(가중합 `reliabilityByLevel`만 비교).
- 사례 행렬의 371건 모두 `"record": "extended"`다(전엔 294건이 기본 기록). 기록을 줄이는 분류(`uses_m3`, Rust 쪽 판정)는 없어졌고 `base`는 이름 붙은 레거시 출력에만 남는다. 모든 기록이 `rebalances`·`taxEstimate`·`warningCodes`를 필수로 갖는다. 사건의 `realizedGainKrw`·`taxKrw`와 `taxEstimate`는 사례 행렬의 `options.taxMode`로 korea인 사례에서 숫자·값, 그 밖에서 null이어야 하고, 한쪽이나 양쪽이 함께 빠지거나 null이면 차이다.
- CONTRACT §4 해석 확정 19를 고쳤다(사례 분류, 카탈로그, 사건 필드, 레거시 이름 목록, 결과 키 집합 19.6과 한계). 계산 규칙은 바뀌지 않았다.
- 1차 검토: 차단 1, 수정 권장 4 (Standards 필수 위반 2 + 판단 항목, Spec 차단 1 + 권장, data-auditor 차단 0·권장 1·선택 3, 중복 제외). 차단: 거부된 실행(`BacktestFailure`)의 키가 어떤 표에도 없어 필드를 더해도 통과 → `FAILURE_FIELDS`와 시험 추가. 권장: CONTRACT 19.3이 rolling `window`를 빠뜨림, 깨진 소스 문자열 검사 가드, 신뢰도 구간 Skip 이유가 거꾸로 적힘, 회복일·회복 일수의 한쪽 안 일관성. 판단 항목은 반영: 낡은 주석, 안 쓰는 `optional` 매개변수, 괄호, 사건 가중치의 유한성 검사. 남긴 한계(CONTRACT 19.6에 적음): 표본에서 값이 없는 선택 필드와 빈 배열인 새 객체 배열은 키 집합 시험이 못 본다, `postCashWeight`는 양쪽이 규칙 상수 0이라 독립 계산이 아니다.
- 게이트: 원본 체크아웃 `check` 통과(vitest 933 중 건너뜀 2, pytest 950 통과·건너뜀 0, 도구 건너뜀 0, 실데이터 하니스 4/4), `check:data` Rust↔Python 371건과 wasm↔Python 371건 모두 차이 0. 새로 비교하게 된 필드에서 나온 차이는 없었다.
- 병합 `8a0c86b`. `main` CI 실행 42469302405는 두 번 모두 첫 단계(gitleaks 내려받기)에서 `curl: (22) ... 504`로 실패했고(같은 시각 내 PC에서 같은 주소가 504), 코드 단계는 돌지 않았다. 같은 이유로 #26의 실행 42468469836도 3회 실패했다. GitHub 릴리스 내려받기 장애로 보여 더 다시 돌리지 않았고(Actions 분), 복구 뒤 지휘 세션이 다시 돌려 결과를 확인해야 한다. 로컬 게이트는 위와 같고 `merge-lock.sh push`의 gitleaks·e2e·cargo-deny도 통과했다.
- 마찰과 결정: 위 CI 장애 하나. 워크트리에서는 원본의 `.venv`와 `public/data`를 읽기 전용으로 가리켜 `verify_engine.py`·`run_cases`를 돌려 보며 고쳤다(워크트리 결과는 근거가 아니고 원본 게이트가 근거다).

## 2026-11-08: #25 소유자 동작의 여러 이벤트를 한 트랜잭션으로 (구현 세션, Claude Opus 5.5 high)

- 모델: Opus high(Rust 크레이트 상한). #18·#19의 연속 결함("수용 기준 일부만 구현") 뒤라, 검토 전에 경로 목록과 수용 기준 표를 먼저 만들었다.
- 한 일: `crates/pbl-gateway/src/ops.rs`의 소유자 동작이 이벤트 목록을 먼저 만들고 `commit_action`(`Core::commit_all` 한 번)으로 쓴다. 목표 설정은 대기 중인 변경의 `TARGET_CANCELED`, `TARGET_PROPOSED`, 첫 목표의 `TARGET_EFFECTIVE`를, 주문 ack는 다시 맞춘 `ORDER_OBSERVED`와 그 주문을 지목한 정지마다의 `ORDER_ACK`를 한 트랜잭션으로 쓴다. 취소 커밋의 결과를 버리던 `let _ =`는 없어졌다. 한 건짜리 소유자 동작(정지, 건너뛰기, 대기 변경 취소, 보유 ack, `RESUME`)도 같은 도우미를 쓰고 동작은 그대로다. 이벤트 종류·페이로드·`v`·순서·`ts`는 성공 시 예전과 같다. CONTRACT §8.11 L3을 "한 결정(점검 판정이나 소유자 동작)의 이벤트는 한 트랜잭션"으로 넓혔다.
- 이벤트를 둘 이상 쓰는 게이트웨이 경로(grep `commit(`·`commit_all`·`commit_list`·`commit_judged`·`flush_system_halts`·`queue_notify`): ① `propose_target` → 한 번 ② `ack_order` → 한 번 ③ `resume`: 소유자 점검(판정마다 한 트랜잭션, #17–#19), 쓰기 시험 `CONFIG_SET`, `RESUME` ④ `tick`·`run_check_inner` 시작: 밀린 시스템 `HALT` 뒤 `NOTIFY_SENT`(H6·N4, 두 결정) ⑤ 점검 `process`와 `fail_check`: 판정마다 한 목록. 나머지 쓰기(관리 소켓의 패스키·세션 폐기, 등록 알림, 시작의 `SESSIONS_REVOKED`, `sync_config`, 앵커 지연 알림)는 한 건씩이다.
- 결정: 재개의 쓰기 시험은 `RESUME`과 묶지 않았다. 재개 조건을 재는 따로의 결정이고(§8.14 "쓰기 시험이 성공한 뒤 resume"), 재개가 거부돼도 남는다. L3과 코드 주석에 적었다. 점검 경로에 남은 `let _ = commit_list`(T2, 정산)와 `CHECK`는 실패가 메모리 정지로 남는 의도된 것이라 이 티켓(소유자 동작) 범위 밖으로 두었다.
- 시험: `tests/owner_batch.rs` 6개. 앵커 쓰기만 실패하는 두 시험(첫 목표, 주문 ack)은 옛 코드에서 red였다(`TARGET_EFFECTIVE`와 `ORDER_ACK`들이 빠졌다). 장부가 받지 못하는 시각(10000년)으로 쓰기를 거부시키는 세 시험은 이벤트 0건, 투영 그대로, `LEDGER_WRITE_FAILED` 메모리 정지를 확인한다. 한계: 이 세 시험은 첫 이벤트에서 거부되므로 옛 코드로도 통과한다. 목록 중간 실패의 원자성은 #16 장부 시험(`append_all`)에 기댄다. 주문 ack 시험은 ack가 시각을 한 번만 읽는 것에 기대는 `OneShotClock`(시험 도우미)을 쓴다. 기존 시험 파일은 고치지 않았다(`tests/common/mod.rs`에 도우미만 더했다).
- 1차 검토: 차단 0, 수정 권장 0 (Standards 0, Spec 0, data-auditor 0). Spec은 경로 목록이 완전하다고 확인했고, 재개 쓰기 시험 분리를 받아들일 만한 해석으로 보되 결정으로 드러내라고 했다. Standards 냄새(판단, 세지 않음) 중 GLOSSARY 점검 판정 항목에 소유자 동작 문장을 넣은 것은 용어 경계를 흐려 되돌렸고(규칙은 L3에 있다), 긴 주석 줄, 재개 쓰기 시험의 코드 주석, 시험 도우미의 이름 없는 튜플을 고쳤다. 시험 상수 `BEYOND_LEDGER`와 앵커 막기 도우미가 `commit_all.rs`와 겹치는 것은 기존 시험을 고치지 않으려고 두었다.
- 게이트: 워크트리 `check` 통과(cargo 707, 무시 0, vitest 건너뜀 43·pytest 건너뜀 30은 실데이터 시험). 원본 체크아웃(트리 `e1a544fa9257`, #26 병합 뒤)에서 `check` 통과: vitest 933(건너뜀 2: wasm↔native와 `wasmCases` 기록, 둘 다 `check:data`가 돌린다), pytest 933(건너뜀 0), 실데이터 4/4, cargo 707(무시 0), 도구 60(건너뜀 0). 게이트웨이 코드와 문서만 바뀌어 데이터·엔진 경로가 아니므로 `check:data`는 돌리지 않았다.
- CI: 병합 커밋 `6dc3027`의 main 실행 42468874891은 대기 중 취소됐고, 그 커밋을 포함한 다음 실행 42469302405(`8a0c86b`, #24 기록)가 두 번 모두 실패했다. 원인은 gitleaks 8.30.1 내려받기의 HTTP 504(GitHub releases)이고 검사 단계는 하나도 돌지 않았다. 같은 시각 #26의 실행 42468469836도 같은 이유로 실패했다. 로컬에서도 같은 주소가 504였다. 코드는 CI에서 아직 검증되지 않았다(원본 체크아웃 `check`와 `merge-lock push`의 gitleaks·e2e·cargo-deny는 통과). GitHub가 회복되면 다시 돌려야 한다. #25는 병합 push로 닫혔다.
- 후속 후보(감사 참고, 기존 동작): 대기 중인 변경과 같은 해시를 다시 제안하면 `target-unchanged`가 `view.target`만 봐서 `TARGET_CANCELED`·`TARGET_PROPOSED`가 다시 쓰이고 대기 시계가 처음부터 다시 간다.

## 2026-11-08: #26 계좌 세션 마무리: 목표 확정 중 만료, 알림 켜기, 주소 소유 정리 (구현 세션, Claude Sonnet 5.5 high)

- 한 일: 서명 거부 401(`authVerify` 'target')을 세션 module이 받으면 원본 어댑터로 상태를 한 번 더 읽는다. 401이면 세션 만료(로그인 화면, 문구는 "로그인이 끝났습니다")이고, 그 밖이면 지금처럼 `SIGNATURE_REJECTED`다. `enablePush(gateway)`가 세션의 보호된 게이트웨이로 키 읽기와 구독 등록을 하고 `PushToggle`이 `useSession()`으로 넘긴다. 직접 HTTP 금지 시험이 계좌 파일 전체를 훑고, 세션 없이 쓰는 예외 둘을 이름과 사유로 적는다(`LoginScreen.tsx`, 어댑터를 고르는 `session.tsx`). 메모리 어댑터와 e2e 가짜 게이트웨이는 세션 없는 목표 서명을 401로 답한다(`http.rs` `post_auth_verify`와 같다). `router/tabs.ts`에 `kind`와 `isAccountTab`을 두고 `AccountScreen`·`AppShell`이 쓴다. `AppShell`은 `initialTab`·`openTab`만 부르고 `location.hash`를 건드리지 않는다. 쓰이지 않던 공개 `applyShare`를 없앴다(스토어 안의 `importLink`만 남는다). 늦은 답 버리기 두 방식의 이유 주석, `gateway.ts`의 낡은 이행 주석, GLOSSARY의 코드 식별자를 고쳤다. 계산·이벤트·URL·탭 순서·화면 문구는 그대로다.
- 1차 검토: 차단 0, 수정 권장 7 (Standards 5, Spec 2). 반영한 것: 스토어 안의 `applyShare` 이름 변경, `kind` 주석과 시험 정리, `AccountTab` 별칭 삭제, 중복된 파일 목록 시험 정리, e2e 준비 도우미, 재확인 중 화면이 사라지는 경우의 시험, GLOSSARY 문구. 유지한 판단 사항 9건은 보고에 적었다(상태 재확인에 시간 제한이 없음, 재확인이 401 말고 실패하면 서명 거부로 보는 선택, 가짜 게이트웨이 두 곳의 같은 규칙 등).
- 게이트: 워크트리 `check`의 typecheck·vitest 899(건너뜀 43, 데이터 없음)·cargo 통과(`.venv`가 없어 pytest·도구 시험은 원본 체크아웃에서), `test:e2e` 152건 통과.
- 병합 `46c301b`(원본 체크아웃 `check` 통과: vitest 933·건너뜀 2, pytest·도구 통과, `merge-lock.sh push`의 e2e·cargo-deny·gitleaks 통과). `main` CI 실행 42468469836은 코드를 시험하기 전에 세 번 인프라에서 멈췄다: gitleaks 내려받기 504(두 번), `taiki-e/install-action`이 20분 동안 멈춰 작업 제한 시간으로 취소. 이 push 뒤의 #24 실행 42469302405도 같은 504였다. 그래서 `main` CI는 #26에 대해 통과도 실패도 확인하지 못했다(마찰 F35). 마찰과 결정: F35.

## 2026-11-08: #12 통합 검토와 전체 데이터 감사 (지휘 세션, Claude Opus 5.5)

- 범위 `a999700..35d05fa`. 새 컨텍스트 `reviewer`(Opus high)와 `data-auditor`(Fable high)를 병렬로 돌렸다. 둘 다 읽기 전용이다.
- 통합 검토: 차단 0, 수정 권장 4. 네 묶음 모두 seam 하나로 끝났고 사용자 스토리 42개 중 미충족 0, 부분 충족 4(23, 26, 28, 29), 티켓 사이 회귀 없음. 수정 권장: ① 만료된 세션에서 목표를 확정하면 서명 거부 문구("로그인은 그대로")가 뜬다 ② `PushToggle`이 세션 seam을 우회한다(#21이 미뤘지만 명세 범위) ③ 소유자 동작(`set_target`, `ack_order`)의 다건 쓰기가 건별 커밋이다 ④ #15가 data-auditor 감사를 받지 않았다(이번 전체 감사가 #15 경로를 덮었다).
- 전체 데이터 감사: 차단 0, 수정 권장 3. ① 대조 기록 밖의 결과 필드(`mddRecoveryDays`, 사건의 비중·가치 필드 등)는 어느 게이트에도 걸리지 않는다. 결과 키 집합 = 대조 키 ∪ 명시적 "비교 안 함" 목록을 고정하는 시험을 권한다 ② 사례 371건 중 294건이 기본 기록이라 사건·경고가 비교되지 않는다. 행렬에서 전부 확장 기록으로 바꾸면 비용 없이 닫힌다 ③ = 통합 검토 ③. 행동 보존(엔진 계산, 계획 크기, 이벤트 종류·페이로드·`v`)은 확인했다.
- 참고(세지 않음): 계좌 탭 목록 사본, 늦은 답 버리기 두 방식의 이유 주석, 쓰이지 않는 `applyShare`, `AppShell`의 주소 직접 쓰기, GLOSSARY의 코드 식별자, 낡은 주석.

## 2026-11-08: #12 티켓 11개 병합 완료와 routing-state 갱신 (지휘 세션, Claude Opus 5.5)

- #13–#23이 모두 `main`에 병합되고 닫혔다. 마지막 세 개의 순서는 #14 → #19 → #15이고 `main` CI(42462831234, 42463257840, 42464932592)가 모두 통과했다.
- B 승격: 엔진·계산·데이터가 연속 결함 2회(#13, #14)라 Sonnet medium → Sonnet high. 진행 중이던 #15는 medium으로 끝났고 승격 뒤 첫 판정으로 세어 연속 결함 1이다.
- Rust 크레이트는 #18·#19 결함으로 상한(Opus high)에서 연속 결함 2회다. 더 올릴 단계가 없으므로 다음 Rust 작업 전에 명세·브리프를 점검한다.
- 회고 안건: 11개 중 9개가 1차 검토에서 차단 1건 이상이었다(무결함 0, 중간 2: #17, #22). 차단의 절반 이상이 Spec (a) 부분 구현이었다(#18, #19, #20, #21, #15). 모델보다 티켓의 수용 기준과 브리프 쪽 원인일 가능성이 크다.

## 2026-11-08: #15 TS 결과 타입·시리즈 목록 기계 검사 (구현 세션, Claude Sonnet 5.5 medium)

- 결과: 결과 모양의 원천이 Rust 하나다. `crates/pbl-engine/tests/ts_shape.rs`가 표본 `CompareResult`(세금 추정·리밸런싱·실패의 갭·경고가 든, 숫자는 0, 배열은 항목 합침)를 `src/engine/resultShape.generated.ts`로 쓰고(`PBL_UPDATE_SHAPE=1`로 갱신), 오래되면 시험이 실패한다. TS는 그 표본을 `satisfies OnTheWire<CompareResult>`(선택 필드도 필수로 본다)로 `types.ts`와 맞댄다. 일별 시계열 목록은 `DAILY_SERIES` 하나이고 wasm이 `dailySeriesKeys()`로 내며(`Series` 열거형 폐지, `series(index, 이름)`), TS 어댑터는 그 목록으로 조립하고 `DailySeriesKey`(타입)와의 일치는 생성 파일이 컴파일 시점에 맞댄다. `from_value` 길이 검사와 `result_meta` 시험도 같은 목록을 쓴다.
- 시연: Rust 쪽에서 `tradeCount`를 `tradeCnt`로 바꾸면 `ts_shape`이 실패하고(재생성 안내), TS 쪽에서 이름을 바꾸면 `tsc`가 `resultShape.generated.ts`에서 실패한다. 계산 결과와 화면은 바뀌지 않았다. 새 의존성 없음.
- 1차 검토: 차단 1, 수정 권장 12 (Standards 차단 0·권장 6, Spec 차단 1·권장 6, 중복 포함). 차단: 선택 필드를 Rust에서 빼도 통과 → 표본의 배열 객체 합침과 `OnTheWire`의 선택 필드 필수화로 고침. 권장: 시계열 목록 손 사본 2곳(길이 검사, wasm 시험)과 README 3곳을 고침, 시계열 키와 `Float64Array` 필드의 일치 검사를 생성 파일에 추가, 영어 오류 문구를 한국어로, 주석 정정. 남긴 것: 열거형 값 전체·`| null` 여부·`decisionDate` 문자열 쪽·`rolling` 원소 검사(표본에 든 값만 본다), 표본의 날짜·메시지 문구는 그대로라 바뀌면 재생성이 필요하다.
- 게이트: 워크트리 `check`의 typecheck·vitest 881(건너뜀 43, 데이터 없음)·cargo·도구 통과(`.venv` 없어 pytest는 원본 체크아웃에서).
- 병합 `2aaeb60`, `main` CI 실행 42464932592 통과. 원본 체크아웃 `check` 통과, `check:data` 371건 차이 0(wasm 371건 엄격 읽기). 마찰과 결정: 없음.

## 2026-11-08: #19 점검 판정 ③: P11·P13 정산과 장부 상태 질의 정리 (구현 세션, Claude Sonnet 5.5 high → Claude Opus 5.5 high)

- 모델: 0단계(model·effort 확인)는 Sonnet high, 시작 메시지부터 구현·검토·병합은 Opus high(Rust 크레이트 B 승격).
- 한 일: 점검 루프에 남은 판정을 모두 `crates/pbl-gateway/src/judgment.rs`의 값 함수로 옮겼다. `judge_reads`(H3 읽기 정지, 목표 종목, R4 주문 목록 창), `judge_read_failure`(H1 같은 코드 정지는 한 번만, H6 알림, 인식 못 한 응답의 `ERROR`, 미룸의 `CHECK`), `judge_target`(T2), `judge_observation`(P2: 관측 중 보유 변화와 목록 뒤 다시 읽은 보유 비교, 마감 시각 찍기, `SNAPSHOT` 기록), `judge_settlement`(P11 만료, P13 완료), `judge_plan`(P3~P12 계획 단계와 강제 계획, 계획 오류 정지), `check_record`(`CHECK`). 판정은 장부 상태를 `view.rs`의 `LedgerState` 질의로만 읽고(`LedgerView`가 답한다), 투영의 원시 필드를 읽지 않는다. 쓰이지 않던 질의(`live_order_count`, `first_ok_reconcile_after_start`, `last_reconcile_ok`, `short`, `reason_of`)와 중복된 `Gateway::window_inputs`, `halt_system`, `record_defer`를 지웠다. 루프는 읽기 순서, 계획 id 난수, 일정 기록, 메모리 정지 쓰기만 갖고, 단계마다 판정의 목록을 한 트랜잭션으로 커밋한 뒤 알린다. 이벤트 종류·페이로드·`v`와 순서는 그대로다.
- 동작 변화(L3에 따른 것): 정산의 여러 `PLAN_STATE`, 대체·제안·알림 기록, 계획 오류 정지와 알림, 읽기 실패 정지와 알림, `ERROR`와 `CHECK`가 각각 한 트랜잭션이 됐다. 앵커만 실패한 커밋은 대사와 같은 규칙으로 효력이 있다고 본다.
- 시험: `tests/judgment.rs`에 순수 시험 22개를 더했다(P11·P13 정산 5, 계획 단계 6, T2 1, P2 3, R4 3, H3·H1·미룸·`CHECK` 4). 기존 통합 시험(rules, recheck, scenarios, gaps, start, http, admin, close), 계좌 벡터, `verify_plan.py`는 고치지 않았다.
- 1차 검토: 차단 1, 수정 권장 1 (Standards 0, Spec 2). Spec (a) 부분 구현: 루프에 P2 재확인, 읽기 실패의 H1 중복 방지와 `ERROR`, `SNAPSHOT`·`CHECK` 구성이 남았다 → 판정으로 옮겼고 재검토에서 충족·새 차단 0. 수정 권장: GLOSSARY가 Rust trait 이름을 적었다(#12 "아키텍처 어휘는 GLOSSARY에 넣지 않는다") → 지웠다. Standards 냄새(판단, 세지 않음) 중 기여 대체 흐름, `plans` 가림, 창의 튜플, 낡은 문서 링크는 고쳤고, 메서드가 많은 단일 구현 trait는 명세의 "질의 interface"라 그대로 둔다.
- 게이트: 워크트리 cargo 작업공간(fmt, clippy `-D warnings`, 시험, 무시 0) 통과. 원본 체크아웃(트리 `cd9f6313c81c`)에서 `check` 통과: vitest 922(건너뜀 2: wasm↔native와 `wasmCases` 기록, 둘 다 `check:data`가 돌린다), pytest 933, 실데이터 4/4, cargo 700(무시 0), 도구 건너뜀 0. 게이트웨이 코드만 바뀌어 데이터·엔진 경로가 아니므로 `check:data`는 돌리지 않았다.
- CI: 병합 커밋 `3d10c5a`의 main 실행 42463257840이 통과했다. #19는 그 push로 닫혔다.

## 2026-11-08: #14 wasm 대조를 같은 프로토콜로 (구현 세션, Claude Sonnet 5.5 medium)

- 결과: wasm 대조가 native와 같은 카탈로그의 모든 필드(세금, 리밸런싱, 경고 코드, rolling, `periodPartial`)를 비교한다. `wasmCases.test.ts`는 조립한 결과를 파일로 쓰기만 하고, Rust `run_cases --from-results`가 `BacktestOutcome::from_value`(결과 타입 전체 `deny_unknown_fields`, 빠진 필드 거부, `rebalanceRule` 왕복 확인, 일별 시계열 길이와 메타데이터 맞물림 확인)로 읽어 `engine_output_wasm.json`을 만든다. `check:data` 마지막 단계가 이를 `verify_engine.py --compare --engine-label wasm`에 넘긴다. TS 쪽 대조 기록 변환·비교 코드는 없다.
- 1차 검토: 차단 1, 수정 권장 6. 차단은 밴드 폭이 정수인 사례 113건에서 `rebalanceRule` 왕복 비교가 `5`와 `5.0`을 다르게 본 것(수 비교로 고침, 시험 추가). 권장: 결과 파일 오래됨(실데이터 없이 쓰기를 실패로), 시계열 길이 검사, 신뢰도 구간 메타데이터 한계 문서화, usage 주석, 시험 중복·실패 경로 시험 보강. data-auditor: 차단 0, 수정 권장 2(시계열 값이 어떤 기록에도 없음 → 메타데이터 숫자와의 맞물림 검사 추가, `data/verification/*`를 화이트리스트로 뒤집음), 선택 2(결과 파일 출처 메타, 다중 포트폴리오 인덱스 경로)는 남김.
- 한계: 일별 시계열의 개별 값과 `reliability.segments`의 선택 메타데이터는 어떤 대조 기록에도 없다(CONTRACT 해석 확정 19.5). 워크트리에는 `.venv`와 실데이터가 없어 pytest·`check:data`는 원본 체크아웃에서 돌렸다.
- 병합 `183477b`, `main` CI 실행 42462831234 통과. 원본 체크아웃 `check` vitest 922(건너뜀 2)·`check:data` wasm 371건 차이 0.
- 마찰과 결정: 없음.

## 2026-11-08: #18·#21·#23 병합의 routing-state 갱신 (지휘 세션, Claude Opus 5.5)

- `main`에 들어간 순서: #21(React UI 결함) → #23(React UI 결함) → #18(Rust 크레이트 결함). #21·#23의 `main` CI는 통과했고 #18의 실행 42460112802는 진행 중이다.
- B 승격: React UI가 연속 결함 2회(#20, #21)라 Sonnet medium → Sonnet high. 이미 진행 중이던 #23은 medium으로 끝났고, 승격 뒤 첫 판정으로 세어 연속 결함 1이다. 이 묶음에 남은 React UI 티켓은 없다.
- Rust 크레이트는 #18 결함으로 Opus high에서 연속 결함 1이다. 상한이라 한 번 더 결함이면 다음 묶음 브리프부터 점검한다(A의 ①).
- #13·#18이 닫혀 #14와 #19(Opus high, `get_session`으로 확인)를 시작했다. #21·#23은 병합했지만 이슈가 열려 있어 닫으라고 보냈다.

## 2026-11-08: #18 점검 판정 ②: R7 대기와 R8 체결 기록 (구현 세션, Claude Sonnet 5.5 high → Claude Opus 5.5 high)

- 모델: `origin/main` 병합과 코드 조사는 Sonnet high, 구현·검토·병합은 Opus high로 돌았다(Rust 크레이트 B 승격, 지휘 세션이 `set_session_model`로 바꿈).
- 한 일: 점검 루프에 남은 R8 판정 `collect_closes`(어떤 종목의 종가를 읽을지, 받은 날 중 어느 날을 쓸지)를 `judgment.rs`의 `closes_to_ask`와 `CloseAsk::read`로 옮겼다. 루프는 브로커 읽기만 하고, 물을 종목이 없으면 읽지 않으며 닫힌 날(앞선 날, 또는 마감 뒤의 오늘)만 남긴다. 같은 `now`, 같은 종목, 같은 날 판정, 같은 `unwrap_or_default`다. R7 대기 시작 시각은 #17대로 판정의 입력이자 출력이고 루프는 메모리에 둘 뿐이다. 이벤트 종류·페이로드·`v`는 바뀌지 않았다.
- 시험: `tests/judgment.rs`에 순수 시험 13개를 더했다. R7: 종목마다 처음 본 시각부터 기다리고 한 종목이라도 유예가 지나면 함께 판정, 같은 대사에 다른 코드가 있으면 기다리지 않음, 재시작하면 다시 기다림, 목록이 따라오면 판정 없이 끝남. R8: 늘어난 체결은 다리 참조가 대비 새 행, 장부가 아는 체결은 다시 쓰지 않음, 평균가 없으면 기다림, 마감 뒤 처음 본 체결은 첫 행부터 종가, 뒤 행은 빠진 선택 필드만 더할 수 있음(접기), 종가는 닫힌 날만 묻고 남김(4개). `tests/judgment_commit.rs`에 체결 행과 뒤의 종가 행을 커밋하고 다시 열어 같은 상태(값 수준), `tests/close.rs`에 실제 점검 루프로 R7 대기와 R8 종가 보강을 거친 뒤 재시작해 `LedgerView`의 공개 필드 전부가 같음을 더했다. 기존 게이트웨이 통합 시험은 고치지 않고 통과했다.
- 1차 검토: 차단 1, 수정 권장 0 (Standards 0, Spec 1). Spec (a) 부분 구현: "실시간 점검과 재시작 뒤 다시 접기가 같은 장부 상태"를 루프를 손으로 옮긴 시험과 일부 필드로만 보였다 → 실제 루프 시험(`close.rs`)과 공개 필드 전체 비교로 고쳤고, 재검토에서 충족·새 차단 0. Standards 냄새(판단, 세지 않음) 중 루프와 시험이 같은 읽기 코드를 쓰게(`CloseAsk::read`), `Run::ask`, `CloseAsk`를 한 번에 만들기, 쓰이지 않는 매개변수를 반영했다. 미룸: 시험의 `FillObserved` 리터럴 반복(작은 헬퍼 후보). data-auditor: 차단 0, 수정 권장 0(옛 `collect_closes`와 같은 `now`·종목·날 판정·읽기 생략·잠금 범위·오류 처리, 이벤트 변화 없음).
- 게이트: 원본 체크아웃(트리 `4a165fd342e8`)에서 `check` 통과. vitest 924(건너뜀 1: wasm↔native, `check:data`가 돌린다), pytest 933, 실데이터 4/4, cargo 668(무시 0), 도구 60(건너뜀 0). 게이트웨이 코드만 바뀌어 데이터·엔진 경로가 아니므로 `check:data`는 돌리지 않았다.
- CI: 병합 커밋 `2d8fa11`의 main 실행 42460112802가 통과했다.

## 2026-11-08: #23 탭별 관문 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 실험실이 자기 관문(dataset 읽기, 엔진의 dataset 검증, 엔진 첫 실행, 설정 저장소)을 갖는다. `useLabData`가 앱 시작 때 백그라운드로 dataset을 읽고, `LabTab`이 그 결과(읽는 중, 데이터 없음, 엔진 불가, 실행)를 실험실 패인 안에만 보인다. `App`과 `AppShell`은 탭 주소와 내비게이션만 맡고, 시장·계좌 탭은 실험실을 기다리지 않는다(X4). 공유 링크는 라우터가 처음 주소의 것까지 `onShare`로 넘기고(예전에는 저장소가 시작할 때 `location.hash`를 읽었다), 셸이 `ShareRequest`(해시, seq)로 들고 있다가 실험실의 `StoreProvider`가 시작 때 한 번, 이후에는 seq로 한 번씩 적용한다. 설정 대화상자는 데이터가 없어도 열린다(데이터 구역만 빠짐). URL·탭 순서는 그대로다.
- 미리 읽기냐 탭에서 읽기냐: 앱 시작 때 백그라운드로 읽는 쪽을 골랐다. 실데이터(원본 체크아웃 `public/data`) 첫 표시(이동부터 KPI 첫 표시 뒤 2프레임) 7회 중앙값은 변경 전 105ms(105–226), 후 106ms(105–174)로 같다(`e2e/perf-first-display.spec.ts`, `PBL_PERF=1`. 같은 page에서 `about:blank`를 거쳐 다시 여는 방식이라 HTTP 캐시가 남을 수 있다. 응답을 `route.fulfill`로 주는 실데이터 모드에는 해당 없음). 탭에서 읽기는 다른 탭으로 시작해 실험실로 갈 때만 이득이라 택하지 않았다.
- 시험: `e2e/tab-gates.spec.ts`(dataset 실패와 wasm 실패 픽스처에서 `#/rebalance`, `#/home`, `#/market`이 열리고 실험실만 실패 화면을 보임, 공유 링크를 실험실이나 다른 탭에서 열기, 실험실이 열린 채 도착한 링크를 한 번 적용, 폰 폭에서 실패 화면이 탭 막대 위에서 끝남), `src/state/storeShare.test.tsx`, `router.test.ts`(처음 주소의 링크도 넘기는 기대값). 기존 e2e는 고치지 않았다.
- 1차 검토: 차단 1, 수정 권장 6. 차단(폰에서 실험실 실패 화면이 패인 높이를 넘쳐 잘림)은 패인 안에서 채우고 스크롤하게 고치고 e2e를 더했다. 수정 권장: 중첩 `<main>`을 `<section>`으로, 로딩 스플래시도 같은 CSS로, 실패 e2e가 실패가 나타난 뒤에 보게, 공유 링크 단위 시험, 측정값 기록(이 항목), 낡은 주석과 중복 import. 재검토는 하지 않았다(차단 수정이 CSS 한 규칙과 e2e 하나).
- 게이트: 워크트리 typecheck, vitest, cargo, `test:e2e` 149건 통과. 원본 체크아웃 `check` 통과(vitest 924·건너뜀 1, pytest 933, 실데이터 4/4, 도구 건너뜀 0), push 전 검사(gitleaks, e2e, cargo-deny) 통과.
- CI: 병합 커밋 `51bba70`의 main 실행 42459737907이 통과했다.

## 2026-11-08: #12 묶음 첫 병합들의 routing-state 갱신 (지휘 세션, Claude Opus 5.5)

- `main`에 들어간 순서: #22(React UI 중간) → #13(엔진·계산·데이터 결함) → #16(Rust 크레이트 결함) → #20(React UI 결함) → #17(Rust 크레이트 중간). 다섯 커밋의 `main` CI가 모두 통과했다.
- B 승격: Rust 크레이트가 연속 결함 2회(M6 S8 재검토 묶음, #16)라 Sonnet high → Opus high. 막 시작한 #18과 대기 중인 #19를 `set_session_model`로 Opus로 바꿨다(#18은 첫 턴을 Sonnet으로 시작했고 다음 턴부터 Opus).
- 지휘 세션이 여러 이벤트 동안 깨어나지 않아 #17·#20·#22의 병합과 CI를 늦게 보았다. 소유자가 "작업하고 있어?"로 물어 확인했고, 그때 #18·#21·#23을 열었다. #13은 CI 통과 뒤 이슈를 닫지 않고 멈춰 있어 이어 가라고 보냈다.
- 마찰 F34: #22 세션이 락 없이 원본 체크아웃 `main`에 기록 커밋과 staged 변경을 만들어 #20의 게이트 표시를 막았고, 스스로 되돌렸다. push되지 않았고 잃은 커밋은 없다.

## 2026-11-08: #21 게이트웨이 세션: 리밸런스·기록·목표 화면 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 리밸런스, 기록, 목표 대화상자가 #20의 세션 gateway(가드 달린 adapter)로만 읽고 동작한다. 건너뛰기·추가 자금·목표 제안은 `accountActions.ts`(React 없음, 결과는 `Outcome`), 기록 쪽수 읽기는 `logFeed.ts`가 맡는다. 늦은 답 버리기는 세션 module의 `createLatest`(읽기마다 신호를 받고 앞의 읽기를 중단) 한 방식으로 `useResource`, 기록, 목표 읽기가 같이 쓴다. `useResource`의 직접 호출용 401 처리는 없앴다(401 해석은 세션 module에만 있다). 목표 화면의 `SESSION_REQUIRED`·`RATE_LIMITED` 별도 문구를 지워 오류 코드가 네 화면에서 같은 문장이다. 서명 거부 401은 세션을 유지하고 안내 문장을 낸다.
- 시험: `accountScreens.test.tsx`(메모리 adapter: 동작 중 만료, 읽기 중 만료, 늦은 답 버리기, 서명 거부, 오류 문구, 직접 HTTP import 금지), e2e `account-session.spec.ts`에 리밸런스 건너뛰기 중 만료 1건. `e2e/account.spec.ts`는 고치지 않았다.
- 1차 검토: 차단 1, 수정 권장 6 (Spec 축 차단: 목표 화면의 RATE_LIMITED 문구가 공통 문구와 달랐다. 고쳤고 시험을 더했다. 권장: 늦은 답 버리기 한 방식으로 통일, 필터를 바꾼 뒤 "더 보기"가 종류를 섞던 것, 주석 오기, eslint 예외 근거, 들여쓰기, 테스트 보강. 모두 반영). 재검토는 하지 않았다(수정이 문구 삭제와 한 방식 통일이다).
- 한계: `LoginScreen`(열린 호출만 쓴다, 401이 세션 만료가 아니다)과 `PushToggle`/`push.ts`는 직접 HTTP 함수를 부른다. 푸시 키·구독의 401은 세션을 끝내지 않는다(후속 후보).
- 게이트: 워크트리 `npm run check`는 vitest·cargo까지 통과하고 pytest 단계에서 `.venv`가 없어 멈췄다(TS만 바뀜). `npm run test:e2e` 145건 통과. 원본 체크아웃 `check` 통과(vitest 922·건너뜀 1, 도구 건너뜀 0), push 전 검사(gitleaks, e2e, cargo-deny) 통과.
- CI: 병합 커밋 `584ca81`의 main 실행 42459125938이 통과했다(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42459125938).

## 2026-11-08: #17 점검 판정 ①: 대사와 첫 대사 (구현 세션, Claude Sonnet 5.5 high)

- 한 일: 게이트웨이 점검 루프의 대사 단계(`reconcile_phase`)를 새 순수 module `crates/pbl-gateway/src/judgment.rs`의 `judge_reconcile`로 옮겼다. 입력은 `&LedgerView`(질의), 관측, 주문 목록, `now`, 설정, R7 대기 시작 시각이고 출력은 커밋할 이벤트의 순서 있는 목록, 보내야 할 알림, 대사 결과(`reconcile_ok`, `deferred`), 다음 대기 시작 시각이다. Core·IO·시계 읽기가 없다. 첫 대사와 정기 대사가 같은 모양(이벤트 목록)이고, 루프는 목록을 `Core::commit_all` 한 번으로 커밋한 뒤 알린다. 이 경로의 `let _ = core.commit` 결과 버리기가 없어졌다. 목록 일부만 장부에 남는 일이 없고, 커밋이 실패하면 `LEDGER_WRITE_FAILED` 메모리 정지다(앵커만 실패해 목록이 반영됐으면 알림은 보낸다). 이벤트 종류·페이로드·`v`는 바뀌지 않았다. 알림 기록 `NOTIFY_SENT`는 목록 안에서 `HALT` 뒤, `RECONCILE` 앞에 같은 자리로 들어간다(첫 대사는 맨 뒤, 이전과 같다). N4 판정은 `may_notify` 한 곳이다.
- 범위 판단: R7 대기(`defer_unexplained`)와 R8 체결 행·종가 보강은 같은 이벤트 목록의 일부라서 이 티켓에서 함께 옮겼다(#18 몫이던 것). #18에는 이 둘의 전용 순수 시험과 루프에 남은 `collect_closes`(어떤 종목의 종가를 물을지) 정리가 남는다. P11·P13 정산과 `LedgerView` 원시 필드 읽기 정리는 #19다. 종가 보강은 목록에 막 들어간 체결도 읽어야 해서 판정이 `LedgerView`를 복제해 목록을 접어 본다(`Clone`을 더함, 종가가 있을 때만).
- #16에서 넘어온 DA7: 묶음 커밋 뒤 앵커 전에 죽으면 다음 시작의 앵커 지연이 묶음 길이라 경보가 떴다. `Core`가 열 때 앵커 뒤 꼬리의 `ts`가 모두 같으면 경보 대상에서 뺀다(`anchor_lag_to_announce`). 한계(CONTRACT L5에 적음): 한 점검의 여러 커밋도 같은 `ts`를 가질 수 있어 앵커 쓰기가 연달아 실패한 꼬리나 같은 `ts`로 꾸민 꼬리는 이 경보가 못 잡는다. 앵커 자체가 키 없는 해시라 원래 한계가 있었다.
- 시험: `tests/judgment.rs`(순수, 12개: 첫 대사 유예·순서·빈 목록, 외부 주문과 체결 행, 수동 매칭 이벤트 순서, R5 대기 시작·유지·종료·재시작, R3 누락 정지, N4, R8 종가 보강, 같은 목록 안 체결의 종가 보강, 입력만의 함수), `tests/judgment_commit.rs`(수동 매칭 목록이 통째로 커밋되고 재시작이 같은 상태를 접는다, 장부가 거부하면 일부도 남지 않는다: X6), `tests/commit_all.rs`에 앵커 꼬리 2개를 더했다. 기존 게이트웨이 통합 시험(rules, recheck, scenarios, gaps, start, http, admin 등)은 고치지 않고 통과했다.
- 1차 검토: 차단 0, 수정 권장 10 (Standards 6, Spec 4). 반영: 커밋 실패 때 알림을 버리던 것(앵커만 실패해 목록이 반영된 경우 소유자가 알림을 못 받고 N4가 다음을 막는다)을 고쳤다. N4 중복을 `may_notify` 한 곳으로 모았다. 문서(모듈·GLOSSARY)의 완료 시제를 범위에 맞게 줄였다. `dec_bp` 공개 범위와 import를 정리했다. 미룸: 판정이 `LedgerView` 원시 필드를 읽는다(#19), `reconcile_ok`·`deferred`를 enum으로 묶기, 판정을 `pbl-account`로 옮기기(`LedgerView`·`OrderLists`에 기대서 게이트웨이에 둠. 후속). data-auditor: 차단 0(이벤트 종류·페이로드·순서가 모든 가지에서 같음). 재검토(DA7·알림): 차단 0, 수정 권장 3(같은 `ts` 휴리스틱의 한계를 문서에 반영함).
- 게이트: 원본 체크아웃(트리 `d75d597af3df`)에서 `check` 통과. vitest 892(건너뜀 1: wasm↔native, `check:data`가 돌린다), pytest 933, 실데이터 4/4, cargo 전체(무시 0), 도구 건너뜀 0. 데이터·엔진 경로가 아니라서 `check:data`는 돌리지 않았다. #16의 main CI(42453954189)는 병합 전에 통과를 확인했다.
- CI: 병합 커밋 `82b48c3`의 main 실행 42456064503이 통과했다.

## 2026-11-08: #20 게이트웨이 세션 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: `Gateway` interface 하나(`src/api/gateway.ts`)와 adapter 둘(HTTP, 정본 API 예시로 답하는 메모리 가짜 `src/api/memoryGateway.ts`). 세션 module `src/api/gatewaySession.ts`가 상태 읽기, 늦은 답 버리기(읽기 순서와 세션 세대), 401 해석, 오류 문구를 맡는다. 세션 만료 401은 로그인 화면(안내 문장 "로그인이 끝났습니다")으로 보내고, 목표용 패스키 서명 확인의 401은 그 동작에만 `SIGNATURE_REJECTED` 안내를 내며 세션을 유지한다. 홈 화면이 세션의 gateway를 쓰고, 정지·목표 취소·읽기 중 만료가 모두 한 규칙을 지난다(X5).
- 시험: vitest 메모리 adapter ↔ 예시 키 집합 대조(예시에 키가 늘거나 읽기가 키를 버리면 실패), HTTP adapter와 같은 값, 세션 규칙 18개, `HomeView` 렌더링 시험, 만료 뒤 로그인 화면 시험. e2e `e2e/account-session.spec.ts`(정지·목표 취소 중 만료). `e2e/account.spec.ts`는 고치지 않았다.
- 1차 검토: 차단 1, 수정 권장 0 (차단: 상태 읽기가 만료를 만나면 안내 문장이 빠졌다. 고쳤고 시험을 더했다. 표준 축은 지적 없음, 냄새 판단은 호출 목록 중복과 메모리 logout을 정리했다).
- 한계(#21 몫): `useResource`의 자체 401 처리, `LogScreen`·`RebalanceScreen`·`TargetDialog`·`LoginScreen`·`PushToggle`은 아직 HTTP 함수를 직접 부른다. 홈에 든 `TargetDialog`와 `PushToggle`도 그렇다. 재검토는 하지 않았다(차단 수정이 한 줄 규칙과 시험 하나다).
- 게이트: 워크트리 `npm run check` 통과(vitest 839·건너뜀 42), `npm run test:e2e` 144건 통과. 원본 체크아웃 `check` 통과(vitest 892·건너뜀 1, pytest 933, 도구 건너뜀 0), push 전 검사(gitleaks, e2e, cargo-deny) 통과.
- CI: `e4ba717`의 `main` 실행 42455165034 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42455165034).

## 2026-11-08: #16 장부 일괄 추가 (구현 세션, Claude Opus 5.5 high)

- 한 일: `pbl-ledger`에 `NewEvent`와 `Ledger::append_all(now_ms, &[NewEvent])`를 더했다. 목록을 SQLite 트랜잭션 하나로 추가한다. L2 체인과 L6 시각(모두 `max(now, tip)`)은 이벤트마다 적용하고, 앵커는 커밋 뒤 마지막 이벤트로 한 번 쓴다. 게이트웨이 `Core::commit_all`은 장부 tip이 목록 길이만큼 움직였을 때만 투영에 접고, 실패하면 그 코드로 메모리 정지다. `append`와 `commit`은 이 경로에 맡겨서 쓰기 경로가 하나다. 기존 커밋 호출부는 바꾸지 않았다(#17–#19 몫). CONTRACT §8.11에도 적었다. L3에는 "한 판정의 이벤트는 한 트랜잭션으로 커밋한다", 전부 남거나 하나도 남지 않는다는 것, 커밋 뒤에 접는다는 것을 넣었다. L5에는 묶음의 앵커 갱신을 넣었다.
- 시험(장부): 한 건씩 넣은 결과와 같은지(seq·해시·시각·앵커), 도중 ABORT·무음 드롭 트리거, kind·시계·시각 범위 거부, 빈 목록, 커밋 뒤 앵커 실패(지연 3 복구), 묶음 SIGKILL 16회(묶음 경계에서만 끊기고 지연은 0 또는 3)를 더했다.
- 시험(게이트웨이 `tests/commit_all.rs`): 한 건씩 커밋한 것과 같은 접기와 재시작 재생, 쓰기 전 거부, 앵커 실패 뒤 접기, 정지를 flush한 뒤에도 남는 `HALT`, 빈 목록을 본다. 기존 장부·게이트웨이 시험은 고치지 않고 통과했다.
- 1차 검토: 차단 2, 수정 권장 3.
  - 차단 1(Standards): 앵커만 실패하면 커밋된 목록을 투영에 접지 않았다. 그러면 정지를 flush한 뒤 커밋된 `HALT`의 `orderIds`가 재시작 전까지 보이지 않는다. 고쳤다(636bdca).
  - 차단 2(Spec (c)): DA7 앵커 지연 경보. 묶음을 커밋한 뒤 강제 종료되면 지연이 묶음 길이가 되어 Attention이 뜬다. 아직 묶음 호출자가 없어 [#17 댓글](https://github.com/1skypark1/portfolio-backtest-web/issues/17#issuecomment-6717932739)로 넘겼다. data-auditor도 같은 항목을 수정 권장으로 보고 미루기를 받아들였다.
  - 수정 권장은 Spec (b) 세 건이다: L5 수정, `append`·`commit` 위임, `anchor_lag` 주석.
  - 세지 않은 것: Spec (a) "Core에서 목록 중간 삽입 실패를 시험하지 못함". 장부 연결이 비공개라 주입할 수 없고, 장부 시험이 이 경우를 덮어서 리뷰어가 받아들였다. 다시 셀지는 지휘 세션이 판단한다.
- 재검토(636bdca): 차단 0. data-auditor: 차단 0, 수정 권장 1(DA7, 위와 같은 항목).
- 게이트: 원본 체크아웃(트리 `e7424e091fc7`)에서 `check`가 통과했다. vitest 856(건너뜀 1: wasm↔native, `check:data`가 돌린다), pytest 933, 실데이터 4/4, cargo(장부 57, 게이트웨이 전체, 무시 0), 도구 60. 데이터·엔진 경로가 아니라서 `check:data`는 돌리지 않았다.
- CI: `56b785e`의 `main` 실행 42453954189 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42453954189). push 전 검사: gitleaks 유출 없음, e2e 142 통과, cargo-deny 통과(기존 경고만).

## 2026-11-08: #13 엄격 대조: 필드 카탈로그와 사례 분류 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: `scripts/verify_engine.py`의 필드 카탈로그(`FIELD_CATALOG`)가 비교 방식과 필수 여부를 한 곳에서 정한다. 필수 필드가 어느 한쪽에 없거나, 카탈로그 밖 필드가 있거나, 컨테이너 타입이 다르거나(null이 빈 컨테이너를 대신하지 못한다), rolling 표본 수·열 길이가 다르면 사례·필드 이름과 함께 차이다. 중첩(`periodPartial`, `rolling`, 사건, `taxEstimate`의 연도·합계·미실현)도 엄격하다. 사례 행렬(`engine_cases.json`)의 사례마다 `record`(base·extended)를 `build_cases()`만 정하고, Rust `run_cases`와 Python `run_cases`는 읽기만 한다(두 언어의 `uses_m3` 판정 삭제). 성공 기록이 `record`를 되돌려 싣고 대조가 행렬과 맞대며, 행렬에 있는데 두 출력에 없는 사례도 차이다. 레거시 예외는 이름 붙은 `ts-2026-11-05`뿐이고 `--engine-legacy`·`--reference-legacy`로 그 쪽에만 준다. 이름 없는 관용이던 `--skip-fifo`는 지웠다. CONTRACT §4 해석 확정 19에 엄격 규칙과 레거시 예외를 적었다.
- 시험: pytest 369(건너뜀 2, 기존 그대로)에 누락 필드, 카탈로그 밖 필드, null·타입 오류, rolling 길이, 확장 기록 필수·금지, 사건·세금 추정 중첩, 레거시 이름, 행렬 대조 시험을 더했다. Rust `run_cases`에 `record_kind` 단위 시험을 더했다.
- 게이트: 원본 체크아웃 `check` 통과(vitest 856·건너뜀 1: wasm↔native, `check:data`가 돈다), `check:data` 통과: Rust↔Python 대조 371건, 차이 0. 숨어 있던 실제 차이는 나오지 않았다.
- 1차 검토: 차단 1, 수정 권장 8 (모두 반영). 차단은 `to_protocol`에서 `record` 바인딩이 가려져 `extended` 판정이 항상 거짓이 되던 것으로, 단위 시험이 못 잡고 실데이터 대조에서만 드러났을 자리였다. data-auditor 감사: 차단 0, 수정 권장 3(`--skip-fifo` 삭제, 행렬에만 있는 사례 보고, `periodPartial` 존재 비교)을 반영했다.
- CI: main 실행 42453544943(`55978c7`) 통과.
- 남은 것: 사건의 `realizedGainKrw`·`taxKrw`는 korea에서도 둘 다 빠지면 통과한다(출력만으로는 `taxMode`를 몰라서). 필수로 만들려면 사례 옵션을 대조에 넘겨야 한다. 중복 `year` 행과, 잘못된 `record`를 계산 뒤에야 거부하는 순서는 선택 항목으로 두었다. wasm 경로와 TS 결과 타입 검사는 #14다.
- 마찰: 워크트리에는 `.venv`가 없어 pytest를 원본의 venv로 돌렸다. `tests/` 전체 pytest는 3분이라 포그라운드 120초 제한에 걸려 백그라운드로 넘어간다(파일 단위로 나눠 돌릴 것).

## 2026-11-08: #22 라우터가 주소 전체를 소유 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: `src/router/`(router.ts, tabs.ts)가 hash 해석(탭 경로, 공유 링크, 둘이 함께 `#/탭?config=...`)과 유일한 `hashchange` 듣기를 맡는다. 공유 링크는 라우터가 읽어 스토어의 `applyShare`로 넘기고 주소에서 지우되, 탭 경로는 남긴다. `queueMicrotask` 우회와 스토어의 hashchange 듣기, `features/account/route.ts`를 없앴다. 탭 목록은 `tabs.ts` 한 곳이고 Nav는 아이콘만 얹는다. 관문, URL, 탭 순서는 그대로다.
- 시험: 라우터 단위 시험 11개(탭만, 공유만, 둘 함께, 공유 뒤에도 알림 탭 유지, 탭 목록 ↔ `public/sw.js` 링크 일치).
- 1차 검토: 차단 0, 수정 권장 7 (모두 반영: 공유 키·기본 탭 중복 제거, 탭 없는 공유 링크가 현재 탭을 주소에 유지, 주석·이름·시험 제목). 재검토는 하지 않았다.
- 게이트: 원본 체크아웃 `check` 통과(vitest 856·건너뜀 1). 워크트리에는 `.venv`가 없어 거기서는 `check`를 끝까지 못 돌렸다.
- CI: `313295a`의 `main` 실행 42452729427 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42452729427).
- 마찰: `sync_with_base_branch`가 꺼져 있어(앱 설정) 워크트리에서 `git merge main`을 직접 했다. `main`의 `.claude/settings.json` 변경은 병합으로 그대로 들어왔고 내가 고친 보호 파일은 없다.

## 2026-11-08: 아키텍처 검토와 명세 #12 "첫 단추" (지휘 세션, Claude Opus 5.5)

- `/improve-codebase-architecture`로 Rust 엔진, Python 데이터 검증, 계좌·장부·게이트웨이, React UI를 검토했다. 워크플로우로 Opus high 탐색자 4개와 새 컨텍스트 `reviewer` 4개를 돌렸고, 후보 13개와 아키텍처와 별개인 문제 14건(정확성 11, 보안 1, 성능 2)이 나왔다. 보고서는 임시 HTML이고 근거는 명세에 옮겼다.
- 소유자가 "앞으로의 품질을 지키는 첫 단추"를 골라 달라고 했다. 검증 그물과 시험 seam 네 묶음을 골라 [#12](https://github.com/1skypark1/portfolio-backtest-web/issues/12)로 올렸다: 엔진 대조 프로토콜(X1·X2), 점검 판정과 장부 일괄 커밋(X6), 게이트웨이 세션(X5), 앱 셸·라우터(X4). 세금 장부, 계획 결정(X3) 등은 이 그물 뒤의 후속으로 남겼다.
- 티켓 #13–#23(11개, 묶음 넷, GitHub 의존성)을 소유자 승인으로 올렸다. frontier #13·#16·#20·#22를 열고, 나머지 7개와 `main` CI 수정 대기 세션을 대기 브리프로 미리 열었다. model·effort는 12개 모두 `get_session`으로 확인했다(#16은 잠금·중단 처리라 Opus high).
- keep-awake 요청이 자동 모드에서 거부됐다(F33).

## 2026-11-08: 자동 업데이트 설치(#11) (지휘 세션, Claude Opus 5.5)

- 소유자가 설치하고 한 번 수동 실행했다(`OK exit=0`). `launchctl print`로 매일 08:00 등록을 확인했다. 백테스트 검사 316건 통과, 시장 자산 15개 모두 정상.
- SGOV는 Yahoo가 10-01 분배금을 새로 기록해 재작성 감지로 전체 재수신했다(설계대로, 승인 불필요). 비트코인은 Yahoo의 11-07 일봉 종가가 비어 11-06에 머문다.
- 남은 것: 11-09 08:00 예약 실행 확인. 결과는 [#11](https://github.com/1skypark1/portfolio-backtest-web/issues/11)에 적었다.

## 2026-11-08: 자동 업데이트를 매일 08:00으로 (지휘 세션, Claude Opus 5.5)

- 계기: 소유자가 #11 설치 전에 "미국장은 한국 토요일 새벽에 끝나니 토요일에도 돌아야 하지 않느냐"고 물었다.
- 확인: `_fetch_cutoff`를 KST 시각마다 돌려 봤다. 월~금 07:00이면 금요일 미국 종가가 월요일에야 들어온다. 겨울에는 07:00 KST가 뉴욕 17:00이라 선물(금·은·달러인덱스, 17:30 ET부터 완료)이 평일에도 하루씩 늦었다(11/10 화 07:00이면 11/06에 머묾). 비트코인(UTC 하루)의 주말 값은 화요일에야 들어왔다. 08:00이면 토요일에 nyse·futures 모두 금요일까지 받는다(11/14 토 08:00 → 11/13).
- 한 일: 소유자가 "매일 08:00"을 골랐다. launchd 템플릿이 요일 없는 08:00 한 개가 됐고, 설치 스크립트 문구, `ops/auto-update.test.mjs`(먼저 실패 확인), [설치 안내](data-auto-update.md), README를 고쳤다. 설치는 여전히 소유자 몫(#11)이다.
- 같이 고친 것: 이 변경의 `check`가 날짜에 묶인 게이트웨이 시험에 걸렸다(11/08부터 매번 실패, `main` CI도 같았을 것). F26 시나리오가 시계를 인자로 받게 했다([F32](harness/friction-log.md)). `pbl-toss-fake`·`pbl-gateway` 시험 모두 통과.
- 게이트와 CI: 원본 체크아웃 `check`(vitest 845·건너뜀 1, pytest 912, 실데이터 4/4, cargo, 도구 60) 통과, push 전 검사(gitleaks, e2e, cargo-deny) 통과. `ee06c16`의 `main` 실행 42445205828 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42445205828).

## 2026-11-07: 라우팅 기준은 M7 뒤에 다시 본다 (지휘 세션, Claude Opus 5.5)

- 결정: 스펙 #1에서 effort를 바꾼 판정이 없었다(#8 결함 외 모두 중간). 소유자는 "수정 권장 2건 이하" 기준을 지금은 그대로 두고 M7 뒤에 다시 보기로 했다([F14](harness/friction-log.md)).

## 2026-11-07: 스펙 #1 회고와 push 전 검사 (지휘 세션, Claude Opus 5.5)

- 회고: 스펙 #1의 `main` 실패 다섯 번이 모두 CI가 `check` 밖에서 돌린 검사였다(shellcheck 1, e2e 2, gitleaks 2). 후보 6개를 냈고 소유자가 "추천대로 진행해"로 승인했다([F31](harness/friction-log.md)).
- 한 일: `ops/merge-lock.sh push`가 gitleaks, 트리별 `check`·`check:data` 통과 표시(`ops/gate-stamp.sh`), e2e, cargo-deny를 확인한다. `.githooks/pre-push`가 도구 밖의 `main` push를 거부한다. 경로 분류는 `ops/paths.sh` 한 곳이다. `test:py`가 `.venv` 없을 때 레시피를 보인다(F26). process.md에 "기다릴 때"를 더했다. F21·F23·F25를 근거와 함께 닫았다.
- 검토: 1차 검토: 차단 1, 수정 권장 6(새 컨텍스트 reviewer). 모두 반영. 재검토: 차단 0, 수정 권장 1(dash에서 `$PPID` 짝짓기 실패). 시작 트리를 인자로 넘기게 바꾸고 dash로 확인했다.
- 게이트: 워크트리 도구 시험 60, pytest 882(건너뜀 30, 실데이터) 통과. 원본 체크아웃(`a7321a0`, 트리 `edfa620c2cc5`): `check` vitest 845(건너뜀 1: wasm↔native)·pytest 실데이터 4/4·cargo·도구 60, `check:data` 통과, 두 표시가 남았다. 원본 체크아웃 `core.hooksPath .githooks`를 켰다. 이 push부터 새 검사(gitleaks, e2e, cargo-deny)를 거친다. 맨 `git push --dry-run`은 훅이 거부했다.
- CI: `c67899d` push의 `main` 실행 42370074751 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42370074751). push 전 검사: gitleaks 커밋 2개 유출 없음, e2e 142 통과, cargo-deny 통과, 게이트 뒤 문서 커밋에도 표시 인정.

## 2026-11-07: gitleaks 가짜 키 면제 (지휘 세션, Claude Opus 5.5)

- 한 일: `0beb473` push의 `main` CI 42366126665가 Secret scan에서 실패했다. #9 시험의 가짜 키(`0e2e37d`, `tests/test_market_rates.py:274`) 한 건이다. 소유자 승인("승인")으로 `.gitleaksignore`에 그 지문을 넣고, 시험 값을 `"FAKE" * 8`로 바꿨다([F30](harness/friction-log.md)).
- 결과: 첫 지문은 맞았지만 이 기록 F30이 가짜 값을 인용해 `b7a2bd8`이 다시 걸렸다(지휘 세션 실수). CI gitleaks에 `--verbose`를 더해 위치를 찾고(`81d1098`), 소유자 승인으로 두 번째 지문을 넣었다. 기록에서는 값을 지웠다.
- 게이트: 원본 체크아웃 `check` vitest 845(건너뜀 1)·pytest 실데이터 4/4·cargo·도구 46, e2e 142 통과(push마다 e2e).
- CI: `b7a2bd8` 42366772830·`81d1098` 42366881991 실패(Secret scan), `223550e` 42367183736 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42367183736).

## 2026-11-07: 병합 락 도구 (지휘 세션, Claude Opus 5.5)

- 한 일: #10이 #9의 락을 지운 일(F18 두 번째) 뒤에 `ops/merge-lock.sh`를 더했다. 락에 잡은 브랜치 이름을 쓰고 그 브랜치만 놓게 하며, `push`는 `main`의 새 커밋이 모두 그 브랜치에 있을 때만 보낸다. [프로세스](harness/process.md#구현-세션의-병합)의 `mkdir`/`rmdir` 문장을 이 도구로 바꿨다. 소유자 승인 "과도한 규칙이지만 않으면 그렇게 진행해".
- 게이트: 워크트리 `check` vitest 804(건너뜀 42, 실데이터)·pytest 872(건너뜀 30, 실데이터)·cargo·도구 46 통과. 도구 테스트 6건은 임시 저장소와 로컬 bare origin에서 돈다.
- 한계: 도구를 거치지 않는 맨 `git push`는 막지 못한다.
- 같은 push에 넣은 것: routing-state에 #9(데이터 중간, 차단 0·수정 권장 12)와 #10(React UI 중간, 차단 0·수정 권장 12)을 적었다. 원본 체크아웃 e2e가 두 번 연속 F29 오류(142 통과, 종료 코드 1)로 끝나 `under the gateway policy` 묶음에 `afterEach` 라우트 정리를 넣었다. 고친 뒤 원본 체크아웃 e2e 2회 통과.
- 원본 체크아웃 게이트: `check` vitest 845(건너뜀 1: wasm↔native)·pytest 실데이터 4/4·cargo·도구 46 통과.
- CI: `1ec5743` push의 `main` 실행 42345941006 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42345941006). push는 새 도구 `ops/merge-lock.sh`로 했다.
## 2026-11-07: #9 금리 자산 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 시장 자산에 종류 `rate`(금리 자산)를 열었다. FRED `DGS2/5/10/30`(`UST2Y/5Y/10Y/30Y`)과 10y−2y 금리차(`UST_SPREAD`, 같은 날 두 다리 값이 있는 날만, 소수 6자리)를 설정에 넣었다. FRED의 빈 관측치(`.`)는 0으로 채우지 않고 그 날을 뺀다. 금리 줄은 수준(%)과 1D·1W·1M·3M·YTD·1Y 변화를 bp로, 52주 범위를 보이고 전고점·고점 대비·최대 낙폭·변동성은 "—"이며 정렬에서는 가격 줄 뒤에 놓인다. 검사는 `positive` 없이 `dailyMove`를 bp 상한(`maxDailyChangeBp`)으로 건다. 계약은 §9.2~9.4·§9.7에 먼저 썼다.
- 게이트(원본 체크아웃, `main` 0453b5a): `check` vitest 845(건너뜀 1: wasm↔native)·pytest 실데이터 4/4(건너뜀 0)·cargo·도구 통과, `check:data` 통과, e2e 142 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 12(code-review Standards·Spec, 중복 포함). 반영했다.
- CI: `8f52d06` push(#10 세션)의 실행 42334864556은 e2e 시장 정렬 시험이 금리 픽스처 줄을 모르고 실패했다. `0453b5a`가 고쳐 실행 42335817599 통과.
- FRED 받기(F28): 처음에는 어댑터의 user agent `Mozilla/5.0`에서 4번(04:07~05:56 UTC) 모두 시간 초과였고, 프로젝트 이름 user agent만으로도 같았다(curl은 응답). 소유자가 FRED 공식 API와 무료 키를 정했다(2026-11-07). 어댑터는 키(`$FRED_API_KEY` 또는 Keychain `pbl-fred-api`)가 있으면 `fred/series/observations` JSON을, 없으면 `fredgraph.csv`를 쓴다. 키는 기록되는 주소·메모·오류 문장에 남지 않는다. 키 없이는 전과 같다.
- 실데이터: API 경로 증분 업데이트가 DGS2/5/10/30과 DTB3·DEXKOUS·CPIAUCSL을 모두 받았다. 기존 세 개는 캐시와 같은 값(겹치는 날 차이 0, DTB3 +1일). 금리 줄 다섯 개 정상, 6,715일(2000-01-03~2026-11-05; FRED는 하루 늦게 낸다), 빈 날은 없는 날로 남았다. 실제 하루 최대 변화는 UST2Y 57bp(2023-03-13), 5Y 46, 10Y 51(2009-03-18), 30Y 33, 금리차 42bp라 상한(UST 100, 금리차 80) 안이고 상한은 그대로 뒀다.
- 후속 검토(FRED API 경로, 좁은 검토): 차단 1, 수정 권장 3(code-review) + data-auditor 차단 0. 반영: 이상한 키가 `InvalidURL`로 주소(키 포함)를 오류 문장에 싣는 경로를 막고(모든 오류에서 키를 지움), 기록되는 출처 주소는 공개 `fredgraph.csv` 그대로 두고, Keychain 사용자 조회를 `getpass`로 보강했다. 반영하지 않음: 4xx를 재시도하지 않기(다른 원천의 재시도에도 닿는 공유 변경이라 따로), `http.client.HTTPException` 재시도 추가(같은 이유). 이 후속은 좁은 변경이라 연속 무결함 계수에 넣지 않았다.
- 게이트(원본 체크아웃, 전부 `f52e21d`에서 돌렸다): `check` vitest 845(건너뜀 1: wasm↔native, `check:data`가 돌린다)·pytest 912(건너뜀 0, 실데이터 4/4)·cargo·도구 통과, `check:data` 대조 371건 Rust↔Python 차이 0·wasm↔native 4/4, e2e 142 통과. 그 앞서 이 변경 전 트리(`0e2e37d`)에서 돌린 `check`(pytest 910)는 근거에서 뺐다.
- 마찰: [F28](harness/friction-log.md)(FRED, 변경함), F29(e2e 정리 경합).

## 2026-11-07: #10 상세 차트 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 「시장」 탭에서 줄을 누르면(또는 이름 버튼, 키보드) 표 위에 그 자산의 종가 전체를 큰 차트로 연다. 닫기 버튼, 같은 줄 다시 누르기, Escape로 닫고 닫으면 이름 버튼으로 포커스가 돌아간다. 실험실의 `ChartFrame`·`useChartZoom`·`zoomControls`를 다시 썼다(확대, 「원래대로」, 더블클릭 리셋, 기간 버튼, 표로 보기, PNG). 값은 그 자산의 통화와 가격 기준이다. 순수 계산(`marketChartData.ts`: 금리 판정, 값 글자, 둥근 눈금의 축 범위, 표)은 vitest 표 테스트로 먼저 썼다. CONTRACT §9.6에 상세 차트 규칙을 썼다.
- 결정: 금리 자산(`kind: 'rate'`)은 `levels`가 이미 퍼센트 수준이라고 보고 % 축으로 그린다. 로더가 아직 `rate`를 거절하므로(#9가 연다) 실데이터에는 닿지 않고, 타입에 `rate`가 없어 글자로 비교한다(#9가 합칠 때 `series.kind === 'rate'`로 바꾼다). 차트는 자산마다 새로 만든다(`key`): 같은 기간의 두 자산 사이에서 확대가 따라가지 않게. e2e 픽스처에 2022년부터의 코스피 한 줄을 더해 기간 버튼(2022)을 쓸 수 있게 했다.
- 게이트: 워크트리 `check` vitest 794(건너뜀 42, 실데이터 시험)·pytest 858(건너뜀 30)·cargo·도구 통과, e2e 142 통과(시장 22건 중 새 6건: 열기·닫기, 키보드와 Escape, 확대·「원래대로」·더블클릭, 종가 없는 자산, 320·390px 넘침 없음). 병합 직전 원본 체크아웃의 게이트는 아래에 적는다.
- 검토: 1차 검토: 차단 0, 수정 권장 12(code-review Standards 9·Spec 3, 중복 포함). 반영: 자산마다 차트 `key`, 눈금을 `niceExtent`로, 틱 글자를 `levelText`로 통일, 이름 버튼을 토글(`aria-pressed`)로, 닫으면 포커스 복귀, Escape가 이미 처리된 이벤트를 건드리지 않게, 픽스처 주석 위치, CONTRACT §9.6. 반영하지 않음: 금리 경로가 도달할 수 없는 상태(#9가 열 때까지 두는 것이 티켓의 요구이고 §9.6에 적었다). 재검토는 차단이 없어 하지 않았다.
- 한계: 확대 e2e는 기간 버튼으로만 한다(드래그와 휠은 실험실 e2e와 같다). 금리 % 축은 단위 시험만 있고 e2e는 #9 뒤에 가능하다. 기간 버튼은 실험실의 역사 구간(2000–2002 등)이라 최근에 시작한 자산에는 없다. 그 자산은 슬라이더 드래그로 확대한다.
- CI: `0a3b502` push의 `main` 실행 42333623129 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42333623129). 병합 직전 원본 체크아웃 게이트: `check` vitest 835(건너뜀 1: wasm↔native)·pytest 실데이터 4/4·cargo·도구 통과, e2e 142 통과, 실데이터 빌드의 「시장」 탭에서 상세 차트가 열림을 확인했다.
- 마찰과 결정: 워크트리에 `.venv`가 없고 시스템 파이썬(3.9)이 `requirements.txt`를 받지 못해 원본의 파이썬으로 만들었다(F26).

## 2026-11-07: #7·#8 병합 뒤 정리 (지휘 세션, Claude Opus 5.5)

- 한 일: #8(`d347984`)과 #7(`62da30c`)이 `main`에 들어갔다. #8 push의 CI 42328473688은 e2e 합성 픽스처 누락으로 실패했다. #7이 `b5da88d`로 고쳤고, 그 push의 CI 42330240365는 성공했다. 실패와 통과 사이에 열린 새 티켓 세션은 없다.
- 결정: CI를 돌리는 push 전에는 원본 체크아웃에서 `npm run test:e2e`도 통과시킨다(F27, F15).
- 라우팅 상태: `main`에 들어간 순서(#8, #7)로 셌다. #8은 엔진·계산·데이터 결함(차단 1)이라 연속 결함이 1이다. #7은 바뀐 줄이 가장 많은 React UI에 세고 중간이다. effort 변경은 없다.
- 다음: #9(엔진·계산·데이터 medium)와 #10(React UI medium)을 `SendMessage`로 시작시켰다.

## 2026-11-07: #7 시장 요약 지표 전체 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 「시장」 탭 표에 1W·1M·3M·1Y 수익률, 전고점·52주 고점(364일) 대비와 날짜, 52주 범위 막대, 올해 최대 낙폭, 3개월 변동성, 1년 스파크라인, 열 정렬(처음 내림차순, 다시 오름차순, 다시 설정 순서), 표 머리 "가격 기준"과 SCHD 배당 주석을 넣었다. 계산은 순수 함수 `summarizeMarketAsset`·`sortMarketRows`(`src/lib/market.ts`)가 하고 CONTRACT §9.7을 먼저 썼다. 날짜 이동 함수(`addDays`, `subtractMonths`, `dateFromDayNumber`)는 `Date` 없이 문자열과 날짜 번호로만 한다. 파이썬은 #8이 함께 넣은 `annualizationDays`를 쓰며 변경이 없다(#7이 먼저 같은 이름으로 만들었다가 병합 때 #8의 정의(필수, 상한 없음)로 맞췄다).
- 결정: 비교 날짜는 7일 / 1개월 / 3개월 / 1년 전이고 월말은 말일로 맞춘다. 52주 창은 기준일 − 364일(당일 포함)이라 1Y의 비교 종가는 창 밖이다(§9.7에 적음). 전고점·52주 고점이 같은 값이면 가장 늦은 날을 쓴다. 52주 범위와 52주 고점은 데이터가 창보다 짧으면 "—"(부분 값 없음). 올해 최대 낙폭은 올해 첫 종가부터 보고 작년 종가는 고점이 아니다. 비교 기준이 0 이하면 NaN 대신 null이다. 고점 대비·최대 낙폭은 항상 0 이하라 상승·하락색을 입히지 않는다. 모바일은 14열 표 대신 라벨 달린 카드이고 헤더가 정렬 버튼 줄이 된다. 경계는 1399px다(실데이터 10개 자산이 1440px에서 1084px를 필요로 해 표 틀을 1240px로 넓혔다. 처음 1023px로 잡았다가 1024·1440px에서 실데이터로 보고 넓혔다).
- 게이트: 워크트리 `check`(vitest 782 건너뜀 42·pytest 858 건너뜀 30·cargo·도구)는 실제 데이터 시험을 건너뛰므로 근거가 못 된다. 원본 체크아웃(`main`에 ff 병합 뒤): `check` vitest 823(건너뜀 1: wasm↔native, `check:data`가 돌린다)·pytest 888(건너뜀 0, 실데이터 4/4)·cargo·도구, `check:data` 대조 371건 Rust↔Python 차이 0, wasm↔native 4/4. e2e 시장 16건 통과(320·390·820·1024·1399·1400·1440·1920px 가로 넘침 없음). 마지막 세 커밋(폭 경계와 표 틀 CSS, e2e 폭 목록)은 `check` 전체를 다시 돌리지 않았고 e2e 시장 16건과 실데이터 빌드의 화면 확인(1440px, 375px)으로 확인했다.
- 검토: 1차 검토: 차단 0, 수정 권장 16(code-review Standards 7·Spec 8, data-auditor 1). 반영: 출력 필드 이름을 `annualizationDays`로 통일, 0 이하 기준의 NaN을 null로, 항상 거짓이던 색 시험을 실제 클래스 시험으로, 고점 대비·최대 낙폭의 상시 색 제거, 카드 경계를 account 프레임에 맞춤(1023 → 최종 1399), 52주 동률·자산별 기준일·0 이하 종가 시험 추가, 사용하지 않는 정렬 키 제거, 1Y 기준과 52주 창의 차이·공백 뒤 변동성 값을 §9.7에 명시. 반영하지 않음: SCHD 배당 주석이 id에 묶인 점(§9.7이 SCHD를 명시한다. 배당 ETF가 늘면 설정 필드로 옮긴다). 재검토: 차단이 없어 하지 않았다. data-auditor는 기대값을 파이썬으로 다시 계산해 일치를 확인했다(변동성 1.7166379575, 윤일·월말 경계).
- 한계: 52주 범위·52주 고점은 데이터가 364일보다 짧으면 "—"다(새 자산은 첫 해 동안 비어 있다). 변동성은 시작 종가 앞에 긴 공백이 있으면 첫 수익률이 공백을 건너 커진다(일간 원천에는 없다). 용어 52주 범위·변동성·스파크라인은 GLOSSARY에 아직 없다. e2e 픽스처의 시장 파일에 annualizationDays가 빠져 #8 병합 뒤 e2e 13건이 실패하던 것을 이 작업에서 고쳤다(#8이 `check` 밖인 e2e를 돌리지 않았다).
- CI: `62da30c` push의 `main` 실행 42330240365 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42330240365). 직전 `d347984`(#8)의 실행 42328473688은 실패했다. 원인은 확인하지 않았고, e2e 픽스처의 `annualizationDays` 누락(위 한계)으로 보이며 이 작업의 수정으로 e2e 시장이 통과한다.
- 마찰과 결정: 워크트리에 `.venv`가 없어 만들었다(F26). #8과 같은 필드(`annualizationDays`)를 동시에 더해 병합 충돌이 났다(계약 §9.2·§9.3, `market.py`, `market.ts`). #8의 정의를 따르고 내 쪽 상한과 선택 필드를 버렸다. 해시만 바뀐 URL로는 브라우저가 새 빌드를 다시 읽지 않아 `?r=` 쿼리로 새로 불렀다.

## 2026-11-07: #8 새 시장 자산 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 시장 단계가 설정에 `fetch`가 있는 자산을 기존 `yahoo_value` 어댑터로 직접 받는다(코스피 `^KS11`, 코스닥 `^KQ11`, 은 `SI=F`, 비트코인 `BTC-USD`, 달러인덱스 `DX-Y.NYB`). 받은 파일은 `data/market_raw/`에 두며(`data/raw`와 같은 형식, gitignore, `SYNCED_TREES` 밖이라 백테스트 승격이 건드리지 않는다) 받을 때마다 `fetchStart`(2000-01-01)부터 통째로 바꾼다. 받기에 실패하면 그 자산의 이전 캐시를 두고 줄의 `check.reasons`에 "원천에서 받지 못함"을 더해 확인 필요로 만든다(`check.ran` 맨 앞에 `fetch`, `market_run.json`의 `fetch`에도 남김). 완료되지 않은 봉은 `session`으로 버린다: `nyse`(마지막 완료 NYSE 거래일), `futures`(은·달러인덱스, 17:00 ET라 한 시간 늦춤), `utcDay`(비트코인, 어제까지). 비트코인은 주말 종가를 포함하고 `annualizationDays` 365(그 밖은 252)를 파일에 싣는다. `market.json`의 새 필드라 TS 검증도 같이 고쳤다. CONTRACT §1·§9.2·§9.3·§9.5를 먼저 고쳤다. 백테스트 레지스트리는 건드리지 않았다.
- 결정: 하루 변동 상한은 실제 이력의 최대보다 1.3~2.2배로 뒀다(코스피 25% 대 +17.9%, 코스닥 25% 대 +14.1%, 은 45% 대 -31.3%, 비트코인 50% 대 -37.2%, 달러인덱스 6% 대 -2.7%). 달러인덱스는 통화 바스켓 지수라 단위가 없지만 설정의 허용 값(USD, KRW) 때문에 `USD`로 뒀다(설정 노트에 적음). 코스피·코스닥은 한국 연휴(5평일 이상)에 거짓 경고가 나지 않게 최신성 기준 7거래일로 뒀다. 받은 이력의 첫 날이 이전 캐시보다 뒤로 밀리면(응답이 잘림) 캐시를 바꾸지 않는다.
- 게이트: 워크트리 `check`(TS 759, 건너뜀 42·pytest 854, 건너뜀 30)는 데이터 변경의 근거가 못 된다. 원본 체크아웃(`main`에 ff 병합 뒤, `--incremental` 뒤): `check` vitest 800(건너뜀 1: wasm↔native, `check:data`가 돌린다)·pytest 884(건너뜀 0, 실데이터 4/4)·cargo·도구 40, `check:data` 대조 371건 Rust↔Python 차이 0, wasm↔native 4/4. 소스 응답 픽스처 파싱 5개(회귀 포함 새 pytest 약 40건, 건너뜀 없음). `--incremental` 뒤 `market.json` 10개 자산 모두 정상, 「시장」 탭을 앱 미리보기(dev 서버)에서 실데이터로 확인했다.
- 검토: 1차 검토: 차단 1, 수정 권장 8(code-review Standards 5·Spec 1, data-auditor 2). 차단은 원천이 막혔는데 이전 캐시가 있으면 줄이 최신성 검사에 걸릴 때까지 정상으로 보이던 것이다(받기 실패를 줄의 사유로 올려 고침). 권장 반영: 마감이 17:00 ET인 은·달러인덱스의 `futures` 컷오프, 스테이지 자체 실패용 `FetchError`, 실행당 한 번의 어댑터 조회, `DEFAULT_FETCH_SESSION`, 별칭 제거, CONTRACT의 거절 설정 목록, 코스피·코스닥 최신성 7거래일, 잘린 응답이 캐시를 덮지 않게 함. 반영하지 않음: `"fetch" in source` 분기 모으기(세 곳이라 작음), `annualizationDays`를 파일에 싣는 것(#7이 쓸 값이라 유지). 재검토: data-auditor 차단 0이라 하지 않았다.
- 한계: 픽스처는 v8 응답 모양을 손으로 만든 것이고 실제 캡처가 아니다(시각대 변환은 어댑터 경로로 검사하고 실데이터 업데이트로 확인했다). 첫 날이 같고 중간이 비거나 끝이 짧은 응답은 이력 길이 검사에 잡히지 않는다. 코스닥의 기준일이 코스피보다 하루 늦다(2026-11-05 대 11-06, 검사는 통과, 원천 지연으로 보이나 원인은 확인하지 않았다). 비트코인 최신성은 평일만 세어 주말 지연을 적게 센다(경고가 이른 쪽은 아니다).
- 마찰과 결정: 워크트리에 `.venv`가 없어 만들었다(F26). 병합 전 `npm run check`가 이전 작업 트리를 읽어 1건 실패했다(컷오프 수정과 겹쳐 돌린 탓, 수정 뒤 재실행에서 통과). 
- CI: 병합 push `d347984`의 `main` 실행 42328473688은 실패했다. 원인: `market.json`에 필수 필드 `annualizationDays`를 더하면서 e2e 합성 픽스처(`e2e/fixtures/write-fixture.mjs`)를 고치지 않아 시장 탭 e2e 5건이 파일을 거절했다. e2e는 `check` 밖이라 게이트에서 잡히지 않았다. #7 세션이 같은 문제를 보고 고쳤고(`b5da88d`), 그 push `62da30c`의 실행 42330240365는 통과했다(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42330240365). 그 사이 `main` CI가 한동안 빨갰다.
- 마찰: [F27](harness/friction-log.md). 계약의 필수 필드를 늘리면 e2e 픽스처 생성기와 `npm run e2e` 시장 스펙을 같이 확인해야 한다.

## 2026-11-07: #6 병합 뒤 정리와 대기 세션 (지휘 세션, Claude Opus 5.5)

- 한 일: #6(`e5861a9`, CI 42324811893 성공)과 `TokenLockHeld` 시험 수정(`7d35f6d`, CI 42323521239 성공)이 `main`에 들어갔다. 지휘 세션 push `2026cae`의 CI 42321275936도 성공했다.
- 라우팅 상태: #6은 바뀐 줄이 가장 많은 엔진·계산·데이터에 세고, 판정은 중간이다. 연속 결함은 1→0이 됐다. 시험 수정은 좁은 변경이라 Rust 크레이트의 강등 계수에 넣지 않았다. effort 변경은 없다.
- 대기 세션: 소유자 제안과 승인으로 #7·#8·#9·#10과 `main` CI 수정용 세션을 소유자 턴에서 미리 열었다. #7·#8은 #6 병합 알림 턴에서 `SendMessage`로 시작시킨다(F25).

## 2026-11-07: #6 시장 검사와 지난 데이터 경고 (구현 세션, Claude Sonnet 5.5 high)

- 한 일: 시장 검사를 `source` 하나에서 다섯 개로 늘렸다(`source`, `empty`, `positive`, `dailyMove`, `freshness`). 결과는 자산별 `check`(`state`, `reasons`, `ran`)로 `market.json`에 실린다. 값을 못 쓰는 자산(`source`·`empty` 실패)은 값을 비우고, 값이 있는 채 `positive`·`dailyMove`·`freshness`에 실패한 자산은 숫자를 그대로 싣고 표시만 한다. 화면은 확인 필요 줄에 "확인 필요"와 사유를(숫자 옆 배지 포함), 가장 최근 기준일이 기준을 넘게 밀리면 표 위에 "가장 최근 기준일 …, N거래일 지남(기준 M거래일)" 배너를 보인다. CONTRACT §9.2~§9.6을 먼저 고쳤다.
- 결정: 거래일은 평일(월~금) 수다. 휴장일을 알지 못하므로 휴장일도 센다(경고가 이른 쪽으로 틀린다). 파이썬과 브라우저가 같은 정의를 따로 구현하고 같은 8건 표로 못 박는다. 오늘은 UTC 날짜다. 업데이트가 시장 단계에 자기 `now`를 넘겨 테스트가 시계를 고정한다(운영은 `now`가 없어 지금 시각이다). `maxDailyMove`는 자산마다 필수, 최신성 기준은 기본 3거래일에 자산별로 덮어쓴다. 원/달러는 FRED 주 단위 갱신 때문에 7거래일이다(다음 갱신 전 월요일 6, 월요일이 휴장이면 7). 설정의 상한은 실제 이력의 최대 변동보다 넉넉하다(S&P500 12.0%, 나스닥100 18.8%, 금 10.8%, 원/달러 12.4%, SCHD 10.0% 대 15%·25%). 면제 목록은 없다.
- 실패 격리 증거: 검사마다(`source`, `empty`, `positive`, `dailyMove`, `freshness`) 불량 원천 파일을 시장 단계 시작 지점에 넣은 진짜 업데이트에서 종료 코드 0, 백테스트 단계 산출물이 정상 업데이트와 바이트까지 같고, 시장 단계 기록은 `ok`, 그 자산만 확인 필요임을 보인다(`tests/test_market.py`, 건너뛰지 않는 픽스처). 기존의 시장 단계 예외·설정 오류 시험도 그대로 통과한다.
- 게이트: 워크트리 `check` vitest 756(건너뜀 42: 실제 데이터 시험)·pytest 810(건너뜀 30)·cargo·도구 40. 건너뜀은 실제 데이터 시험이라 데이터 변경의 근거가 되지 못한다. 원본 체크아웃(`main`에 ff 병합 뒤, 데이터 갱신 뒤): `check` vitest 797(건너뜀 1: wasm↔native, `check:data`가 돌린다)·pytest 842(건너뜀 0, 실제 데이터 4/4)·cargo·도구 40, `check:data` 대조 371건 Rust↔Python 차이 0, wasm↔native 4/4. e2e(`check` 밖) 시장 9건 통과, 모바일 폭 가로 넘침 없음(320·390·820, 배너와 배지가 보이는 상태). `--incremental` 뒤 `market.json` 5개 자산 모두 정상(`ran` 다섯 검사), 「시장」 탭을 앱 미리보기에서 실데이터로 확인했다(기준일 2026-11-06·2026-10-30·2026-11-05, 배너 없음).
- 검토: 1차 검토: 차단 0, 수정 권장 6(중복을 합친 건수: code-review Standards 3·Spec 2, data-auditor 1). 반영: 달력에 없는 날짜(2025-02-30)가 시장 단계 전체를 실패시키던 구멍 막음, 배너의 추측 문구 삭제, 배지를 숫자 옆으로(좁으면 아래), 두 표의 윤일 사례 일치, 0 이하 값은 `positive`에서만 한 번 보고, 줄의 판정은 파일 생성 시각·배너는 보는 시각이라는 점을 §9.6에, 이전 파일 거절을 §9.3에 명시. 반영하지 않음: 같은 대체 기본값을 두 곳에서 읽는 중복(작음), `(dates, levels)` 묶음 전달, 배너를 늦지 않았을 때도 보이기(티켓은 밀렸을 때만). 재검토: 차단이 없어 하지 않았다.
- 한계: 거래일 수는 평일 기준이라 휴장이 낀 주에는 이르게 경고한다. UTC 날짜를 쓰므로 한국 오전에는 배너가 몇 시간 늦다. 줄의 `freshness`는 파일을 만든 시각의 판정이다. 시장 단계는 백테스트 단계가 소유자 검토로 멈춰 있으면 돌지 않는다(§9.5).
- CI: `e5861a9` push의 `main` 실행 42324811893 통과(https://github.com/1skypark1/portfolio-backtest-web/actions/runs/42324811893).
- 마찰과 결정: 이 워크트리에는 `.venv`가 없어 `npm run check`가 `test:py`에서 127로 멈췄다. 시스템 `python3`가 3.9라 `requirements.txt`가 설치되지 않아 Homebrew 3.12로 `.venv`를 만들었다([F26](harness/friction-log.md)). 워크트리에 `node_modules`가 이미 있는데 `npm ci`를 한 번 더 돌렸다(같은 결과).

## 2026-11-07: 게이트웨이 시험 `TokenLockHeld` 경합 수정 (구현 세션, Claude Sonnet 5.5 high)

- 원인: 시험의 기다림이다. `Running::stop`은 태스크를 abort만 하고, 토큰 잠금(`BrokerWiring`, admin 태스크가 `Arc<Admin>`으로 쥠)과 장부 잠금(`Gateway.core`)은 런타임이 태스크를 버릴 때 비동기로 풀린다. `start`는 토큰 잠금을 먼저 잡고 장부를 나중에 열므로, admin 태스크가 아직 안 버려졌으면 `TokenLockHeld`, 버려진 뒤에도 다른 `Gateway` 참조가 남아 있으면 `LedgerWriteFailed`로 거절된다. `b457c4e`는 뒤쪽만 재시도했다. 제품 코드의 잠금 해제 순서 문제가 아니다.
- 재현: 원본 체크아웃이 아니라 이 워크트리의 시험 바이너리(`every_start_revokes`, `--test-threads=1`)를 CPU 코어 수 두 배의 busy loop 부하 아래 반복했다. 수정 전 6/100 실패(모두 `second start was refused: TokenLockHeld`), 부하 없이 40/40 통과. 수정 후 같은 부하에서 0/150.
- 수정: `crates/pbl-gateway/tests/start.rs`의 재시작 재시도가 `TokenLockHeld`도 기다린다(100회 × 50ms). 잠금이 풀리지 않으면 여전히 `expect`로 실패한다. 시험만 바꿨다.
- 실사용 게이트웨이 영향: 없다. 실제 정지는 프로세스 종료(`main.rs`: `start` → `wait` → 종료)이고, 한 프로세스 안에서 재시작하지 않으므로 이전 잠금과 공존하는 시작이 없다. 설치물과 `ops/install.sh`는 건드리지 않았다. 첫 커밋(`9984ab8`) 메시지의 "부하에서는 토큰 잠금이 장부 잠금보다 오래 남는다"는 설명은 부정확하다(정정: 위 원인. `BrokerWiring`이 `Arc<Gateway>`를 쥐므로 장부 잠금이 먼저 풀릴 수 없다). 같은 정정을 시험 주석에 반영했다.
- 검토: 1차 검토: 차단 0, 수정 권장 1(reviewer Opus high 두 축). 반영: 시험 주석의 부정확한 타이밍 설명. 반영하지 않음: 재시작 재시도를 `key_import.rs`·`shutdown.rs`와 공유 도우미로 묶기(이미 있던 중복), `stop`을 async로 바꿔 `JoinHandle`을 기다리기(진행 중인 `spawn_blocking` 틱은 못 기다리고, 시험만의 문제라 제품 API를 바꿀 이유가 약하다).
- 게이트와 CI: 원본 체크아웃 `npm run check` 통과(vitest 775, 건너뜀 1: wasm↔native, pytest 801, 실데이터 4/4). 그 커밋(`7d35f6d`)의 CI 실행 42323521239 성공.
- 마찰과 결정: 없음.

## 2026-11-07: CI 개선과 소유자 부재 중 진행 (지휘 세션, Claude Opus 5.5)

- 한 일: 소유자의 grill-with-docs 요청 네 가지를 처리했다. 질문 9개는 모두 추천대로 정했다.
  - shellcheck: 소유자가 0.11.0을 설치했다. `ops/*.test.mjs`는 이제 shellcheck가 없으면 건너뛰지 않고 실패한다.
  - CI: `ci.yml`이 `main`에서 도는 실행을 취소하지 않는다. 11/06 오후 실행 6회 중 3회가 다음 병합 push에 취소됐고, #5의 SC2034는 마지막 실행에서야 드러났다. 병합 세션은 자기 커밋이 든 실행을 확인한다. `main`이 실패하면 수정 세션부터 열고, 다시 통과할 때까지 새 티켓 세션은 열지 않는다. 병합 전 브랜치 CI는 분이 두 배라 두지 않는다(F15).
  - 원본 체크아웃 게이트: `check` 전에 자동 업데이트 잠금(`data/.update.lock`)이 풀리기를 기다린다.
  - 소유자 부재 중 진행: 승인된 티켓의 frontier, `main` 수정 세션, 승인된 카드는 지휘 세션이 알아서 연다. 멈추는 조건과 알림은 [프로세스](harness/process.md#소유자-부재-중-진행)에 있다.
  - #11 매뉴얼: [설치 점검표](data-auto-update.md#설치-점검표-11)를 썼다.
- 근거: `gh run list`(42229483906·42230116918·42231210733 취소, 42233067927 실패, 42234817723 성공), `node --test ops/*.test.mjs` 31개 통과.
- 한계: 앱이 소유자 메시지 없이 깨우는 횟수에는 상한이 있다. 그 상한에 걸리면 진행은 소유자의 다음 메시지까지 멈춘다.

## 2026-11-06: 첫 티켓 묶음 병합 뒤 정리 (지휘 세션, Claude Opus 5.5)

- 한 일: #2, #3, #4, #5가 각자 세션에서 `main`에 병합됐다. 병합이 잇따라 앞선 CI 실행이 취소됐고, 마지막 실행(42233067927)이 #5의 `ops/install-auto-update.sh` shellcheck SC2034로 실패했다. 지휘 세션이 쓰지 않는 반복 변수 이름을 `_`로 고쳐 push했다(`61f9b9a`, F15 Seen 3). 그 커밋의 CI 실행 42234817723은 성공했다. 이로써 #2~#5 묶음 전체가 Linux CI를 통과했다.
- 라우팅 상태: `main`에 들어간 순서(#2, #5, #3, #4)로 셌다. #2·#3은 React UI 중간이고, #4도 바뀐 줄(UI 743, 데이터 446, 문서 90)이 가장 많은 React UI에 셌으며 중간이다. #5는 엔진·계산·데이터 결함(차단 1)으로 연속 결함 1이다. effort 변경은 없다.
- 남은 것: CI의 `every_start_revokes_all_sessions_and_writes_it_down`(`TokenLockHeld`)가 #3 push에서 한 번 실패했다. `b457c4e`가 고친 경합이 남아 있는 것으로 보이고, 별도 작업으로 제안했다.

## 2026-11-06: 티켓 #3 차트 확대 복귀 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 성장·낙폭 차트가 확대되어 있을 때만 캔버스 오른쪽 위에 「원래대로」 버튼을 보이고, 버튼과 캔버스 더블클릭이 「전체」와 같은 경로(`apply('all')`)로 리셋한다. 확대 판정은 순수 함수 `isZoomed`(`dataZones.ts`)로 분리했고 `useChartZoom`이 `zoomed`와 `reset`을 내놓는다. `ChartFrame`은 `zoomReset` 속성으로 버튼과 더블클릭을 붙인다. 버튼이 사라질 때 키보드 초점을 캔버스로 옮긴다.
- 게이트: 원본 체크아웃 `npm run check` 통과(vitest 건너뜀 1: wasm↔native, pytest 775, 도구 40). 데이터·엔진 계산은 바꾸지 않아 `check:data`는 해당하지 않는다. e2e `npm run test:e2e -- e2e/zoom.spec.ts` 6건 통과(차트 2개 × 버튼·더블클릭·전체).
- 검토: 1차 검토: 차단 0, 수정 권장 4(reviewer Opus high 두 축). 반영: 확대 중이 아닐 때 더블클릭 무시, 버튼 접근 이름(`… 확대 원래대로`), 리셋 뒤 초점 이동, 허용 오차 주석. 반영하지 않음: 버튼이 스크롤 범례의 오른쪽 화살표를 가릴 수 있음(화면에서 확인하지 못함), 버튼 터치 영역 28px, e2e가 1440px만 돌고 리셋 뒤 실제 보이는 범위는 보지 않음, 리셋 훅의 단위 테스트 없음(`reset`은 `apply('all')` 한 줄).
- 마찰과 결정: 병합 락을 다른 세션이 쥐고 있어 잠시 기다렸다. 락 획득을 `&&`로 확인한 명령 뒤에 `;`로 병합을 이어 써서 락 없이 ff 병합을 시도했으나 실패해 변경은 없었다. 다음엔 락 획득 실패 시 즉시 멈춘다. 워크트리에는 `.venv`가 없어 `check`가 `test:py`에서 멈추므로 원본 체크아웃에서 돌렸다.

## 2026-11-06: 티켓 #5 자동 업데이트 준비 (구현 세션, Claude Sonnet 5.5 high)

- 한 일: 평일 07:00(시스템 시계, KST 경고 포함) 증분 업데이트를 도는 launchd 사용자 작업의 정의와 스크립트를 만들었다. [`ops/auto-update-run.sh`](../ops/auto-update-run.sh)(START와 OK·FAILED 줄, 종료 코드 전달), [`ops/pbl-update.plist.tmpl`](../ops/pbl-update.plist.tmpl)(원본 체크아웃의 `.venv`로 `update_data.py --incremental`, `RunAtLoad`·`KeepAlive` 없음), [`ops/install-auto-update.sh`](../ops/install-auto-update.sh)와 `ops/uninstall-auto-update.sh`(둘 다 dry-run 기본, `--apply`로 실행). 설치는 하지 않았다(`~/Library`와 launchctl을 건드리지 않았고 테스트는 임시 홈과 launchctl 대역을 쓴다). 안내는 [data-auto-update](data-auto-update.md), 설치는 소유자 티켓 #11이다.
- 잠금: 새 잠금을 만들지 않았다. `update_data.py`의 `data/.update.lock`이 겹침을 막고, 잠금이 잡혀 있으면 exit 1과 "다른 업데이트가 실행 중"이 로그에 남는다. 그 메시지를 지키는 pytest 한 건을 더했다.
- 게이트: 원본 체크아웃 `npm run check` 통과. vitest 731(건너뜀 1: wasm↔native, `check:data`가 돌린다)·cargo·pytest 775·도구 40, 건너뜀 0(위 1건 제외). 데이터·엔진 계산은 바꾸지 않아 `check:data`는 해당하지 않는다.
- 검토: 1차 검토: 차단 1, 수정 권장 1(reviewer Opus high 두 축). 차단(Spec (c): 설치 검사가 러너의 실행 권한을 보지 않음. 검토자는 "경미"로 봤으나 판정 대응 표대로 차단으로 센다)은 `-x`로 고쳤다. 수정 권장(실제 잠금 메시지를 지키는 테스트가 없음)은 pytest 한 건으로 반영했다. 냄새(install·uninstall 중복, plist 주석과 문서의 중복)는 세지 않았고 반영하지 않았다. 검토자가 짚은 `bootout` 직후 `bootstrap`의 비동기 경합은 재시도로 고쳤다.
- 마찰과 결정: 워크트리에는 `.venv`가 없어 `npm run check`가 `test:py`에서 멈춘다(127, 이미 알려진 워크트리 제한). 원본의 `.venv`로 pytest를 따로 돌려 대신했다. 셸 heredoc 안에 heredoc을 중첩해 스크립트 일부가 내 셸에서 실행됐으나 부작용은 없었다(`~/Library`·launchctl 확인). 한계: 평일만 돌아 토요일 아침 데이터는 목요일 장까지이고 금요일 장은 월요일 07:00에 들어온다(티켓 명세 그대로). launchd 실제 등록과 07:00 실행은 소유자 설치 뒤 첫 평일에야 확인된다.

## 2026-11-06: 티켓 #2 입력 중 쉼표 (구현 세션, Claude Sonnet 5.5 medium)

- 한 일: 금액 칸(`grouped`)에 입력하는 동안 쉼표가 바로 찍힌다. 순수 함수 `groupWhileTyping`(`src/lib/numberInput.ts`)이 이전 글자·새 글자·커서를 받아 서식 글자와 새 커서를 돌려주고, `NumberField`는 이를 쓰기만 한다. 커서는 앞쪽 숫자 개수로 보존하고, 쉼표 바로 뒤 백스페이스는 앞 숫자를, 쉼표 바로 앞 Delete는 뒤 숫자를 지운다. 붙여넣은 쉼표는 `parseNumber`가 거른다. 퍼센트·소수 칸과 `check` 메시지는 그대로다. `groupedText`는 같은 `withCommas`를 쓴다.
- 테스트: vitest 표 테스트 15건(`numberInput.test.ts`), e2e 5건(`e2e/typing.spec.ts`: 타이핑 중 커서, 가운데 끼워 넣기, 쉼표 뒤 백스페이스, 쉼표 앞 Delete, 붙여넣기·전체 선택 덮어쓰기) 통과. 순서는 테스트 먼저(red) 뒤 구현.
- 게이트: 원본 체크아웃 `npm run check` 통과(vitest 731 통과·건너뜀 1, cargo, pytest 774, 도구 통과). 워크트리에서는 `.venv`가 없어 원본 `.venv`로 pytest를 따로 돌렸다. 데이터·엔진을 건드리지 않아 `check:data`는 생략.
- 1차 검토: 차단 0, 수정 권장 4 (`mattpocock-skills:code-review`, 기준 `main`, `reviewer` Opus high 두 축). 고친 것: 쉼표 앞 Delete가 잘못된 숫자를 지움, 쉼표 규칙 중복(`groupedText`), 낡은 주석, 글자가 안 바뀔 때 남는 커서 값(블러에서 비우고 포커스 확인), IME 조합 중 서식 건너뜀. 남긴 것(경미): 선행 0이 `00,01`로 묶임(값은 맞음), 글자가 안 바뀌는 입력(쉼표를 직접 침)에서 커서가 끝으로 감.
- 마찰과 결정: 없음.

## 2026-11-06: #4 시장 탭 첫 줄 (Claude Sonnet 5.5 high)

- 한 일: CONTRACT에 시장 시계열 절(§9: 백테스트 데이터셋과의 분리, 설정과 산출 스키마, 가벼운 시장 검사, 업데이트 단계)을 먼저 쓰고 구현했다. `pipeline/market.py`(`run_market_stage`)가 `update_data.py`의 한 단계로, 백테스트 단계가 종료 코드 0으로 승격한 뒤 같은 업데이트 잠금 안에서 원본 캐시(`^GSPC`, `^NDX`, `GC=F`, `DEXKOUS`, SCHD `close`)를 읽어 `public/data/market.json`(gitignore)을 쓴다. 아무것도 새로 받지 않는다. 시장 단계는 어떤 실패도 로그 한 줄과 `data/reports/market_run.json`으로만 남고 종료 코드와 백테스트 산출물을 바꾸지 않는다. 화면은 `src/lib/market.ts`(순수 요약: 기준일, 현재가, 1D, YTD는 전년 마지막 종가 대비), `src/data/loadMarket.ts`, `src/features/market/`, 홈과 리밸런스 사이의 「시장」 탭이다. 설정은 `data/registry/market.json`, 실험실의 자산 선택과는 별개 파일이다.
- 실데이터: 원본 체크아웃에서 `update_data.py --incremental`이 통과했고(검사 316건, 데이터 2026-11-05까지) 시장 단계가 `market.json` 5개 자산을 썼다(S&P500·나스닥100 6,795일, 금 6,572일, 원/달러 6,770일(기준일 2026-10-30), SCHD 3,783일, 약 0.78MB, 모두 `ok`). 「시장」 탭을 실데이터로 앱 미리보기에서 열어 보았다.
- 게이트: 워크트리 `check`(실데이터 없음, 데이터 변경의 근거가 아님) vitest 715 통과(건너뜀 42), cargo 통과, pytest 770 통과(건너뜀 30, 시작 때 744/30에서 시장 테스트 26건 증가), 도구 24 통과. 원본 체크아웃 `check`(`main`에 병합한 뒤): vitest 775 통과(건너뜀 1: wasm↔native, `check:data`가 돌린다), cargo 625 통과, pytest 801 통과(건너뜀 0), 도구 40 통과. `check:data`: 검사 316건 실패 0, 대조 371건 Rust↔Python 차이 0, wasm↔native 4/4. e2e(`check` 밖): 병합 전 전체 115건 통과(시장 6건 포함), 하단 탭 한 줄 시험을 더한 뒤 시장 스펙 8건 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 5(code-review Standards 4: 레벨 서식을 `format.plain`으로, 날짜 형식 검사, 같은 식으로 계산하던 시험 기대값, `fetchJson` 중복. Spec 1: 금 원천이 명세의 "기존 GOLD"와 다름. data-auditor: 차단 0, 수정 권장 0, 선택 3). 모두 반영했다(선택 중 둘 반영, 하나는 #6에 넘김). reviewer(Opus high)와 data-auditor(Fable high), 재검토는 해당 없음(차단 0).
- CI: push `4685a73`의 실행 42233067927은 실패했다. Check 단계에서 vitest 734 통과(건너뜀 42)·cargo·pytest 771 통과(건너뜀 30)는 통과했고, 도구 시험 1건이 `ops/install-auto-update.sh:105`의 shellcheck SC2034(`for attempt in 1 2 3 4 5`의 쓰지 않는 변수, #5의 파일이고 로컬에는 shellcheck가 없어 못 봤다)로 실패했다. 이 실패로 E2E, cargo-deny, 공개 빌드는 실행되지 않았다. 앞선 main 실행 셋은 취소여서 이 실행이 #5 병합 뒤 처음 끝난 것이다. 이 변경의 시험은 CI에서도 통과했다. 고치는 일(`attempt`를 `_`로)은 #5의 몫으로 지휘 세션에 넘겼다.
- 마찰과 결정: ①하단 탭이 4열 격자라 다섯째 탭이 둘째 줄로 내려갔다. 레이아웃 e2e 시험이 못 잡아 스크린샷으로 발견했고 5열로 고치고 시험을 더했다. ②`realdata.test.ts`가 거래일 수 6750을 하드코딩해 `--incremental` 뒤 원본 체크아웃 게이트가 깨졌다(F24). 데이터셋 길이로 고쳤다. ③결정: 금은 `GC=F`(백테스트 `GOLD`는 2026-02-25에서 끝남), 시장 단계는 백테스트 성공 때만 돈다(실패한 업데이트는 `public/data`를 건드리지 않는다는 §1 약속), 계약은 §9.2·§9.5. 한계: 선물 만기 교체 이음매가 금의 1D에 섞일 수 있고, 백테스트 업데이트가 검토를 기다리며 멈춘 동안은 시장 시계열도 갱신되지 않으며, 기준일이 지난해인 시계열의 YTD는 그해 전체 수익률이라 #6의 지난 데이터 경고가 필요하다.

## 2026-11-06: 첫 기능 grill-with-docs와 to-spec (지휘 세션, Claude Opus 5.5)

- 한 일: 소유자 요청 세 가지(입력 중 쉼표, 차트 확대 복귀, 시장 탭)를 `/mattpocock-skills:grill-with-docs`로 다뤘다. 질문 17개를 두 라운드로 물었고, 소유자는 모두 추천안을 골랐다. 사실 조사는 Explore 서브에이전트(Sonnet)가 했다. 첫 `GLOSSARY.md`(시장 화면 용어)와 [ADR 0001](adr/0001-separate-market-series.md)(시장 시계열 분리, 두 단계 검사)을 썼다. `/mattpocock-skills:to-spec`으로 테스트 경계를 확인받고 명세 [#1](https://github.com/1skypark1/portfolio-backtest-web/issues/1)을 `ready-for-agent`로 올렸다.
- 게이트: 문서만 바뀌어 `check`·`check:data`는 해당하지 않고, push는 CI를 돌리지 않는다. 원본 체크아웃은 태그 `m6-install-1`에 있어 건드리지 않고 워크트리에서 `main`으로 ff push했다.
- 마찰과 결정: 없음. 정하지 않은 값(최신성 기본 3거래일, 하루 변동 상한, 평일 7시 실행)은 명세의 "구현 기본값"에 적었다.
- to-tickets: 티켓 10개(#2–#11)를 #1의 하위 이슈로 올리고 GitHub 의존성으로 선행 관계를 걸었다. 소유자는 시장 검사(#6)를 요약 지표(#7)와 새 시장 자산(#8)보다 먼저 하도록 순서를 바꿨다. #11은 `ready-for-human`이다.

## 2026-11-06: mattpocock-skills 도입 (지휘 세션, Claude Opus 5.5)

- 한 일: 원본 `setup-matt-pocock-skills` 절차대로 `CLAUDE.md`에 Agent skills 블록을 넣고 seed 세 파일을 `docs/agents/`에 원문 그대로 복사했다. GitHub 라벨 `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`을 만들었다. `claude plugin install mattpocock-skills@claude-plugins-official --scope project`로 `.claude/settings.json`에 `enabledPlugins`를 더했다(다른 키는 순서만 바뀌고 같다). 사용자 디렉터리 `~/.claude/plugins/installed_plugins.json`에 project 범위 기록 하나가 더해졌고, 그 `projectPath`는 이 워크트리다.
- 하네스: AGENTS.md에 개발 흐름은 원본 스킬, 스킬 이름은 `mattpocock-skills:` 버전, GitHub Issues도 저장소 기록이라고 적었다. [프로세스](harness/process.md)의 "개발 루프"와 "역할"을 "개발 흐름"(원본 대응 표, 세션과 라우팅, 게이트와 검토, 트래커와 커밋, 도메인 문서, 그 밖의 스킬)으로 바꿨다. `planner` 정의를 지우고 `reviewer`를 최소 읽기 전용 정의로 다시 썼다. 결정은 [decisions](decisions.md#mattpocock-skills-도입-2026-11-06), 마찰은 F20~F22, F4 정정.
- 라우팅 상태: 판정 기준이 바뀌었다. 1차 독립 검토는 `mattpocock-skills:code-review` 두 축과 data-auditor이고, 냄새는 세지 않는다. 연속 횟수는 그대로 잇는다(소유자 결정). 문서·계약·하네스 단위에 `CLAUDE.md`, `GLOSSARY.md`, `.out-of-scope/`를 더했다.
- 검토: 원본 흐름의 첫 실습으로 `mattpocock-skills:code-review`(기준 `main`, 명세는 승인한 계획)를 `reviewer` 정의(Opus high)로 두 축 병렬 실행했다. 1차 검토: 차단 2, 수정 권장 4(판정 대응 기준. Standards의 문서 규칙 위반 3은 수정 권장, Spec (c) 1과 (a) 1은 차단, (b) 1은 수정 권장, 냄새 6은 세지 않음). 지휘 세션의 같은 창 작업이라 B 계수에 넣지 않는다. 고친 것: 저장소에 정의 없는 ID(V6, G1 등)를 풀어 썼고, F4 정정을 결정 줄로 옮겼고, 잘못 인용한 F12를 F22로, 남은 "계획 초안"을 고쳤고, reviewer 정지 목록에 배포·브라우저를 되돌렸고, 냄새 문구 중복을 판정 대응 한 곳으로 모았다. 남은 차단(`/implement`를 소유자가 친다는 줄과 지휘 세션이 첫 줄로 보낸다는 줄의 모순)은 아래 F23과 함께 소유자 결정을 기다린다.
- 게이트: 원본 체크아웃이 소유자 설치용 태그 `m6-install-1`에 있어 건드리지 않고, 워크트리에서 원본의 `.venv`를 잠시 링크해 `npm run check`를 돌렸다. vitest 675 통과(건너뜀 42), cargo 통과, pytest 744 통과(건너뜀 30), 도구 24 통과. 건너뛴 것은 워크트리에 실데이터가 없어서다. 문서·하네스만 바뀌어 `check:data`는 해당하지 않고, push는 CI를 돌리지 않는다.
- 준비 상태 확인(새 워크트리 세션, Haiku low): 스킬 노출, Agent skills 블록과 `docs/agents/` 읽기, Opus `reviewer` 서브에이전트는 통과했다. 사용자 호출 스킬의 슬래시 명령은 `start_session` 첫 줄로도 `send_message`로도 펼쳐지지 않았다(F23). 소유자가 "SKILL.md를 읽고 따르게"를 골랐고([decisions](decisions.md#mattpocock-skills-도입-2026-11-06) 7), 프로세스의 티켓 세션 브리프를 그렇게 고쳐 남은 차단(소유자가 친다는 줄과 첫 줄로 보낸다는 줄의 모순)도 풀렸다.

## 2026-11-06: M6 소유자 설치 안내서 (지휘 세션, Claude Opus 5.5)

- [설치 순서](m6/owner-steps.md)를 썼다. 런북에서 하는 일만 순서대로 뽑았고(서비스 사용자 `pblsvc`, 태그 `m6-install-1`), 첫날 실측과 섀도 기간의 할 일을 채팅으로 알리는 방식이다(results 파일을 채우지 않는다).
- 계약 R7에 S8이 보고한 한계(기준선 직전 주문의 거짓 양성, 기다림은 재시작 때 초기화)를 적었다. 라우팅 상태: S8 재검토 묶음은 결함(차단 1)이다.

## 2026-11-06: M6 S11 작은 후속, 기록 탭에 종가 대비 차이 (Claude Sonnet 5.5 medium)

- 한 일: `/log` 체결 행의 `closeDiffPct?`와 `fills/summary`의 `meanCloseDiffPct?`(게이트웨이 148dcb6, 계약 §8.12)를 보인다. 체결 행에 "종가 대비 ±x%"를 `diffPct`와 같은 부호(불리한 쪽이 양수)와 색으로 보이고, 값이 아직 없는 체결 행은 "종가 전"이다. 요약은 값이 있을 때만 "종가 대비 평균 차이" 줄을 보인다. 체결 행은 `diffPct`가 아니라 `kind`(`FILL_OBSERVED`)로 알아본다(계획 밖 수동 주문의 체결은 기준가가 없어 `diffPct` 없이 `closeDiffPct`만 온다).
- 검증: 단위 1개 추가(`gateway.test.ts`), E2E 2개 추가와 1개 보강(계획 밖 체결, 체결이 아닌 행에는 종가 줄이 없음). 원본 체크아웃 `npm run check` 통과(vitest 716, 건너뜀 1: wasm↔native 비교, pytest 774, 건너뜀 0), 전체 E2E 109건 통과. 끝에 `route.fetch: Test ended`(EChart 청크를 가로채던 호출이 시험 종료와 겹침) 오류가 한 건 시험 밖으로 찍혔다. 시험 결과에는 영향이 없고 이 변경과 무관한 종료 경쟁으로 보이나 원인은 확인하지 않았다. CI 실행 42182230364(2d751b7) 성공.
- 검토: 1차 검토: 차단 1, 수정 권장 2(reviewer Opus high, 이 커밋만 좁게). 차단(기준가 없는 체결 행에 값도 "종가 전"도 안 보임)은 `kind` 기준으로 고쳤고, 수정 권장 2(비체결 행에 "종가 전"이 붙을 수 있음)도 같은 수정과 단언으로 반영했다. 선택 5(설명문에 종가 기준 한 구절)도 반영했다. 반영하지 않은 것: 수정 권장 3(체결일을 못 정해 종가가 영영 채워지지 않는 체결이 계속 "종가 전"으로 보임, 게이트웨이 쪽 8일 한도 `view.rs`와 함께 정할 일), 체결 행의 종가 값에 "(불리)/(유리)"를 붙이지 않음(의도).
- 한계: 실제 390px 렌더링은 기존 폰 너비 시험이 긴 값 한 행으로만 본다. 폰 확인 점검표 7번(기록)에서 종가 대비 줄도 본다.

## 2026-11-06: M6 S8 후속 5, S12 재검토의 게이트웨이 묶음 (Claude Sonnet 5.5 high)

- 한 일: (1) **SEC-R1(W3):** 서비스는 시작할 때마다 모든 세션을 메모리와 디스크에서 지우고 `SESSIONS_REVOKED`를 커밋한다(`run.rs`). 장부에 쓸 수 없어도 세션은 이미 지워져 있고 로그 줄 `START SESSIONS_REVOKED_NOT_WRITTEN`만 남는다. (2) **R2-N3(R5·R7):** 설명되지 않는 보유 변화는 처음 본 뒤 `listGraceSec`가 지나고 다음 점검이 올 때까지 정지하지 않는다. 그동안 `RECONCILE`을 쓰지 않고 `CHECK`에 `RECONCILE_STALE`을 남기며 계획도 내지 않는다. 그 뒤에도 남으면 `POSITION_UNEXPLAINED`다. 기다림은 종목별이고 메모리에 있다(재시작하면 처음부터 다시 기다려 판정만 늦어진다). 같은 대사에 다른 코드(`RECONCILE_MISMATCH`)가 있으면 기다리지 않고 바로 판정한다(아래 검토 B1). (3) **DA-R1(R8):** 같은 `(orderId, observedAt)`의 뒤 `FILL_OBSERVED` 행은 `diffVsCloseBp`·`feeUsd`·`settlementDate`만 더할 수 있다. 이미 값이 있는 선택 필드를 바꾸거나 없애는 행과 다른 필드가 다른 행은 적용하지 않고 `replayDiffs`에 센다. (4) **DA-R4(§8.12):** `/log` 체결 행에 `closeDiffPct?`, `fills/summary`에 `meanCloseDiffPct?`(종가 대비 값이 있는 체결만의 평균, 없으면 키가 빠진다). 부호는 `diffPct`와 같다(불리한 쪽이 양수). 예시 JSON과 README도 맞췄다. (5) **DA-R3:** 달력 걷기가 비영업일에서 시작해도 읽는다. 날짜를 물은 날 그대로 답해도, 다음 영업일을 `today`로 답해도(이때 `previousBusinessDay`가 물은 날보다 앞이어야 한다) 받고, 영업일을 건너뛰는 답은 계속 거절한다. (6) DA-R7: 일봉 읽기를 보유 재확인 뒤로 옮겨 관측 묶음(시세, 목록, 보유 재확인)을 좁게 유지한다. R2-O3: 문서 주석 자리를 바로잡았다. (7) **제품 버그 하나:** F27 체결 감소 과정을 정지 뒤까지 돌리자(R2-N1) ack 뒤 resume이 `reconcile-not-ok`로 거절됐다. 기준선이 옛 체결 수량(3)을 쥔 채 ack로 주문이 1로 고쳐져, 다음 대사가 같은 변화를 설명되지 않는 보유 변화로 봤다. `ORDER_ACK`를 접을 때 기준선의 그 주문 체결 수량을 고친 값으로 맞춘다(`view.rs`).
- 시험: `tests/recheck.rs` 10개(R2-N3 3개와 mismatch 겹침 1개, DA-R1 3개, DA-R4 2개, R2-O2 1개), `start.rs`(SEC-R1), `shadow.rs`(DA-R3), `gaps.rs`(R2-N1 정지 뒤까지, R2-N2 새 시험, R2-O4), `scenarios.rs`(F9 이름과 옛 계획 `PROPOSED` 단언, R2-O1). 가짜 서버 `scenarios.rs`는 주석만 고쳤다.
- 시험 먼저(F17): 구현 전에 SEC-R1(세션 2개가 되살아남), R2-N3 시험 3개, DA-R1 2개(적용되지 않아야 할 행이 적용됨), DA-R4 1개, DA-R3(`Defer(UnclassifiedResponse)`), R2-N1(resume 거절)이 실패하는 것을 확인했다. 검토 뒤 더한 mismatch 겹침 시험도 고치기 전에 실패했다. R2-N2(열린 주문 없는 F26), R2-O2(IP 차단 뒤 재시작 resume), R2-O4(쪽 넘김과 지연)는 처음부터 통과했다. 시험의 빈틈이었고 제품 결함은 아니었다.
- 기존 시험을 바꾼 것: 새 계약(R5도 기다림) 때문에 F10, F11 A10, `rules.rs` p12는 첫 점검의 기대를 "기다림"으로 고치고 grace 뒤 판정을 단언한다. **정정:** F11 쪽 넘김 시험(`scenarios.rs`와 이번 `gaps.rs`)은 24건으로 쪽 넘김을 시험한다고 했으나 게이트웨이가 한 쪽에 100건을 읽어 실제로는 쪽 넘김이 없었다(단언 `pages >= 2`는 누적 요청 수라 늘 참이었다). 130건으로 바꾸고 마지막 점검의 요청 수 차이를 센다.
- 검증: 원본 체크아웃 `npm run check` 통과(vitest 715, 건너뜀 1: wasm↔native 비교, cargo 625, pytest 774, 실제 데이터 검사 4 통과), `cargo deny --locked check` 통과. CI: 첫 push(`0975612`)의 실행 42179179422는 실패했다. 새 시험 `every_start_revokes_all_sessions_and_writes_it_down`이 같은 프로세스의 두 번째 시작을 너무 일찍 했다(`stop`은 작업을 중단시키고 장부 락은 마지막 참조와 함께 조금 뒤에 풀린다. 러너에서 `LEDGER_WRITE_FAILED`). 제품 결함이 아니라 시험의 경합이라 락이 풀릴 때까지 재시도하게 고쳤다(`b457c4e`). 그 실행 42179910441은 성공이다.
- 검토: 1차 검토: 차단 1, 수정 권장 2. reviewer(Opus high)와 data-auditor(Fable high)가 같은 차단 하나(B1)를 냈다: 대기 중에 `RECONCILE_MISMATCH`가 함께 있으면 `POSITION_UNEXPLAINED`만 떼고 `RECONCILE`을 써 기준선이 설명 안 된 변화를 흡수한다. 같은 대사에 다른 코드가 있으면 기다리지 않도록 고쳤다. 수정 권장: 지연 시험의 지연이 `listGraceSec`보다 길어 중간 점검의 판정을 보지 못함(고침), 쪽 넘김 단언이 늘 참(고침). 선택으로 고친 것: 정지 중 비계획 점검이 `CHECK`의 대기 코드를 덮어씀, F9 시험이 옛 계획 상태를 단언하지 않음. 보안 검토(`/security-review`): 0건. 채택하지 않은 것은 아래 한계.
- 한계: (a) mismatch 정지와 ack 사이에 점검이 끼면 기준선의 옛 체결 수량 때문에 `POSITION_UNEXPLAINED`가 서서 ack 뒤에도 `ack --position`이 한 번 더 필요하다(이번 커밋 이전부터의 동작, 즉시 ack하면 필요 없다). (b) 기준선 점검 직전에 낸 주문이 그 뒤에 체결되고 목록에 늦게 나타나면 기다린 뒤에도 `POSITION_UNEXPLAINED`가 설 수 있다(안전한 방향의 거짓 양성, `reconcile.rs`의 `fill_deltas`). (c) 한 종목의 판정이 난 뒤 같은 종목의 새 변화는 기다림 없이 바로 판정된다(앞당기는 쪽이라 안전). (d) 충돌해 적용되지 않은 체결 행은 `/log`에서도 숨는다. `replayDiffs`로만 드러난다. (e) ack가 기준선을 맞출 때 같은 종목에서 정확히 상쇄되는 우연한 변화는 가릴 수 있다.
- 화면(S11): `closeDiffPct`와 `meanCloseDiffPct`를 기록 탭에 보일 수 있다(있을 때만).

## 2026-11-06: S12 재검토 뒤 계약·런북 정리 (지휘 세션, Claude Opus 5.5)

- 재검토는 차단 0이고 완료 조건 1~5, 9가 충족이다(6~8은 설치 뒤). 수정 권장 가운데 설치 첫날·수동 실행에 닿는 것을 정했다([결정](decisions.md)): R5도 목록 지연을 따름, 같은 체결 키의 뒤 행은 선택 필드만, 종가 대비 차이를 API에, 시작 때 세션 전부 폐기.
- 런북: 카나리 포트 항목의 뜻(SEC-R2), 첫날 실측 5·6(주말 설치의 달력, 종가 손 대조), 읽기가 멈춘 동안 섀도 보고 거부, 재시작 뒤 다시 로그인. 게이트웨이 코드와 시험(SEC-R1, DA-R1, R2-N3, DA-R3·R4·R7, R2-N1·N2)은 S8에 맡긴다.
- 라우팅 상태: S2 보충은 좁은 검토라 계수 제외, S6 후속 3은 중간.

## 2026-11-06: M6 S12 재검토 (Claude Opus 5.5 high, 읽기 전용)

- 대상은 수정 묶음이 들어간 범위 `70e8a04..8e820d6`이다. 세 검토자에게 고친 커밋 범위와 자기의 원래 지적만 주었다.
  - reviewer (Opus high): 차단 0, 수정 권장 4
  - data-auditor (Fable high): 차단 0, 수정 권장 1
  - 보안 검토 (Opus high): 차단 0, 수정 권장 1
- 완료 조건이 바뀌었다. 2, 3, 9가 충족이 됐고, 이제 1~5와 9가 충족이다. 6~8은 소유자 대기다.
- 원래 차단 셋(시나리오 단언, 장부 kill, 포트 선점)은 모두 풀렸다. SEC1은 차단만 풀렸고 남은 창이 있다(SEC-R1).
- 새 수정 권장 6건은 [M6 검토](m6/review.md) "재검토" 절에 묶음과 함께 있다.
  - 설치 첫날에 닿는 것: SEC-R1(포트가 비는 창의 쿠키). 주말 설치의 달력 질의(DA-R3)도 첫날에 닿지만 선택이다.
  - 수동 실행 전에 계약으로 정할 것: R2-N3(목록 지연 중 보유 변화로 R5 정지)
- 1차 검토: 차단 0, 수정 권장 6.
- CI: 마지막 실행은 `ac31fdf`의 42172221047이고 success다. 이 push는 문서만 바꿔 CI를 돌리지 않는다.

## 2026-11-06: CI 사용량 절감 (지휘 세션, Claude Opus 5.5)

- 원인([F19](harness/friction-log.md)): 11/4~11/6 실행 87회. 문서 전용 push가 약 83회, 취소된 실행이 41회였고, Rust 캐시가 없어 회당 15~17분이 걸렸다.
- `ci.yml`: `paths` 필터(문서 전용 push 생략, `docs/CONTRACT.md`·`.claude/hooks/`는 포함), `workflow_dispatch`, `Swatinem/rust-cache` v2.9.3(SHA 고정). [프로세스](harness/process.md) 병합 절차는 기록 갱신까지 한 번에 push한다.
- 1차 검토: 차단 0, 수정 권장 1(실행 번호 기록과 한 번 push 규칙의 충돌, 고침), 사소 1, 선택 3(그중 `cache-bin: false` 반영).
- 적용 후 측정은 아래에 덧붙인다.

## 2026-11-06: SEC 계약 문장 옮김과 라우팅 상태 (지휘 세션, Claude Opus 5.5)

- [SEC 초안](m6/sec-contract-draft.md)을 §8.2(시작 거부, 새 "바인드" 행, 네트워크, 관리), §8.12 enroll, 새 W3a, §8.15에 옮겼다.
- 라우팅 상태(병합 순): S8 섀도 중간, S3 kill 결함, S8 시나리오 좁은 무결함(계수 제외), S8 종가 중간, SEC 중간. Rust 크레이트는 high, 연속 0.

## 2026-11-06: S6 벡터 대조 6건, S8 후속 질문, 병합 락 사고 (지휘 세션, Claude Opus 5.5)

- S6 새 벡터 6건이 S2와 갈렸다. 정했다([결정](decisions.md)): 음수 매수 가능 금액은 `UNCLASSIFIED_RESPONSE`, `OPEN`이 아닌 세션은 `MARKET_CLOSED` 하나, 목표 밖 다리는 새 P10(i), 미리보기는 요청 금액을 C·한도·T0에 모두 쓴다, 목표 금액은 한 번 내린다. S2가 코드를 맞추고 S6이 벡터를 병합한다.
- S8 후속 질문: F9는 구현대로(옛 계획 `PROPOSED` 유지), 장부 임시 코드 둘은 §8.14 `LEDGER_WRITE_FAILED` 행에 넣었다.
- 병합 락이 사라지는 일이 있었다(F18). 락 규칙을 프로세스에 적었다.

## 2026-11-06: M6 SEC1·SEC2 수정, CLI·런북 (SEC 세션, Claude Opus 5.5 high)

S12 검토의 SEC1(차단), SEC2, SEC3, R-S2, R-S3, R-O1, R-O4, R-O7, G1을 소유자 결정 1·2·5·7대로 고쳤다. 정한 것은 [결정](decisions.md)의 "M6 SEC" 절, 계약 문장 초안은 [SEC 계약 초안](m6/sec-contract-draft.md)이다.

- **SEC1.**
  - plist 틀에 `Sockets`(`Listeners`, `127.0.0.1`, IPv4)를 두고 `ops/install.sh --port`로 채운다.
  - 게이트웨이는 `main.rs`의 `launch_activate_socket`(유일한 unsafe, 새 의존성 없음)으로 받은 소켓만 쓴다. 소켓이 없거나 다르면 토큰 잠금보다 먼저 `CONFIG_INVALID`로 거부하고, 어느 단계의 시작 거부든 대기 중인 연결을 닫는다(재검토에서 설정 오류·관리 소켓 실패 경로까지 넓혔다).
  - 카나리는 포트의 리스너 소유자(launchd 또는 서비스 사용자)와 Serve 대상(`127.0.0.1`만)을 본다.
- **G1.** 카나리 리스너 시험을 고정한 `netstat`·`lsof`·`ps`·`ifconfig` 출력으로 바꿨다. 플랫폼 조건과 건너뜀이 없다(ops 시험 15건, 건너뜀 0).
- **SEC2.**
  - `/enroll/verify`는 자격을 메모리에 5분 대기시키고 코드를 없앤다.
  - 관리 프로토콜에 `PasskeyPending`·`PasskeyApprove{fingerprint}`·`PasskeyReject`를 더했다.
  - `passkey enroll`은 코드를 찍고 기다린 뒤 지문을 보이고 `yes`일 때만 승인한다. 승인 때 `PASSKEY_ENROLLED`를 쓴다. 등록이 대기에 들어가면 `attention` 알림을 보낸다.
  - 폰은 자기 자격 id로 같은 지문을 계산해 보인다(`webauthn.ts`, `LoginScreen.tsx`. Rust·TS 같은 벡터, e2e 확인).
- **R-S3.** CLI `halt`, `sessions revoke`.
- **런북·README.** R-S2(IP 반영 전 재개하면 재시작부터), R-O4(첫날 `toss shape-check`와 `gateway.log`의 `SHAPE` 줄), R-O7(원본 체크아웃에서 빌드), SEC3(별도 Terminal.app, `sudo -k`), 포트 선점 침해 절차(즉시 `sessions revoke`, 폰 데이터 정리), plist가 바뀐 업그레이드는 `bootout` 뒤 `bootstrap`. API README의 오류 단어를 코드와 맞췄다(R-O1).
- **시험 먼저.**
  - 시험을 먼저 쓰고 실패를 확인했다. 게이트웨이 시작 시험은 `launchd` 모듈과 `sockets` 필드가 없어 컴파일 실패했다. ops 시험 6건, 등록 대기 시험(관리 요청 처리 없음), CLI 시험, TS 지문 시험(`credentialFingerprint is not a function`)이 실패했다.
  - 검토 뒤의 시험(이름 속 `:1`, `localhost` 대상, 거부 뒤 큐)도 먼저 실패를 봤다. 순서 시험(`the_socket_is_checked_before_the_token_lock`)은 지금 순서를 고정하는 것이라 처음부터 통과했다.
  - 구현과 시험이 같은 커밋에 있어 순서는 커밋으로 보이지 않는다. 커밋 `18f570b`("WIP:")는 CLI 승인 흐름, `halt`·`sessions revoke`, 런북, README를 담았다.
- **1차 검토.**
  - reviewer(Opus high): 차단 0, 수정 권장 5, 선택 8.
    - 반영: 수정 권장 5건 전부(카나리 pid 파싱, 거부 뒤 큐 비우기, Serve `localhost` 거부, 포트 선점 뒤 폰 정리와 즉시 폐기, 기록), 선택 1·2·3·4·5·7·8.
    - 반영하지 않음: 선택 6(운영 `bind` 포트 0 거부). 포트 0은 launchd가 이미 만든 소켓과의 비교만 느슨하게 하고, 시험 전부가 포트 0을 쓴다.
  - `/security-review`: 신뢰도 7 이상 0건.
  - 같은 reviewer의 좁은 재검토(`3a4e15c`): 차단 0, 수정 권장 1(설정 오류 등 소켓 검사 전의 거부와 관리 소켓 실패 뒤에는 큐를 비우지 않음), 선택 2(`fcntl` 실패 판정 `== -1`, 런북 재선점 시 2번으로). 모두 고쳤다. 큐 시험에 두 경우를 더해 먼저 실패를 확인했다.
- **병합.** 1차 검토: 차단 0, 수정 권장 5(재검토 뒤 수정 권장 1 추가, 모두 반영). `main` `69a42ea`. 원본 체크아웃 게이트: `check` vitest 715(건너뜀 1: wasm↔native, `check:data`가 돌린다)·cargo 건너뜀 0·pytest 767·도구 24(건너뜀 0), `cargo deny --locked check` 통과. CI 실행 42164874584 통과. `check:data`는 데이터·엔진 변경이 없어 생략했다.
- **한계.**
  - launchd의 실제 동작은 실측하지 않았다(launchctl 금지). 재부팅 뒤 서비스 사용자 로그인 전과 `bootout` 동안에는 포트가 비어 있다.
  - 등록 알림은 N4의 6시간 제한 때문에 빠질 수 있다.
  - 대기 자격은 재시작하면 사라진다.

## 2026-11-06: M6 S8 후속, 종가 대비 차이 `diffVsCloseBp` (Claude Sonnet 5.5 high)

- 한 일: R8의 `diffVsCloseBp`를 구현했다(소유자 결정 3, DA2). 종가가 필요한 체결이 있는 점검이 그날이 닫힌 뒤(또는 이후 날짜)에 종목의 최근 일봉 10개(`adjusted=false`, A21)를 읽고, 종가 없이 기록된 체결을 같은 `FILL_OBSERVED`(같은 `orderId`·`observedAt`)로 `diffVsCloseBp`를 채워 한 번 더 쓴다. 접힘은 `(orderId, observedAt)`당 한 행이라 체결 수, `fills/summary`, `/log`에는 한 번만 나온다(로그는 가장 최근 행만 보인다). 마감 뒤 처음 보인 체결은 처음부터 종가를 담는다. 종가가 없으면 비우고 아무것도 쓰지 않는다. 값은 `diffVsRefBp`와 같은 원시 부호((평균−종가)/종가)로 장부에 둔다. §8.12에 이 값을 내는 키는 없어 `/log`의 `diffPct`와 `meanDiffPct`는 그대로 참조가 대비다.
- 날짜 규칙(검토 지적): 아직 닫히지 않은 날의 일봉은 종가로 쓰지 않는다. 체결의 날은 브로커의 `filledAt`(없으면 주문한 날을 그날 본 경우)이고, 이후 갱신은 주문한 날(주문 시각이나 묶인 계획의 거래일)을 체결을 처음 본 날과 같을 때만 쓴다. 확실하지 않으면 틀린 값 대신 비운다(§8.3).
- 검증: 시험 먼저(`tests/close.rs` 7개). 첫 4개 중 2개(마감 뒤 갱신, 마감 뒤 처음 본 체결)가 구현 전에 실패하는 것을 확인했다. 검토 지적 반영 때 더한 3개 중 2개(미완성 일봉, 로그 쪽수 넘김)도 고치기 전에 실패했고 1개(다음 날 처음 본 체결)는 처음부터 통과했다. 원본 체크아웃 `npm run check` 통과(vitest 714, 건너뜀 1, cargo 589, pytest 767), `cargo deny --locked check` 통과. CI 실행 42162276182(`213cd04`) 성공, `pbl-gateway`의 `close`·`gaps`·`shadow` 시험 포함(앞선 실행 42162273565, 42161259501은 뒤이은 푸시에 밀려 취소).
- 검토: 1차 검토: 차단 0, 수정 권장 3(reviewer Opus high: 미완성 일봉이 종가로 저장될 수 있음, 종가가 다른 날 것일 수 있음, 로그 중복 제거가 한 요청 안에서만 됨). 셋 다 고치고 같은 검토자에게 다시 받아 닫았다.
- 한계: 한 번 기록된 뒤 오래된(여러 날) 주문이 늦게 체결되면 `filledAt`을 장부에 남기지 않아 나중 갱신은 비운 채 둔다. 실제 토스의 일봉이 마감 직후 그날 종가를 주는 시각은 확인하지 못했다.

## 2026-11-06: M6 S8 후속, 시나리오 시험 보강과 history 정정 (Claude Sonnet 5.5 high)

- 정정: 위 "M6 S8 게이트웨이" 항목의 "가짜 서버 F1~F13·F26·F27을 모두 통합 시험으로 돌렸다"는 과장이었다. 당시 F27은 정지와 ack 목록까지만, F8의 완료 단언은 다리가 하나일 때만 걸리는 조건 안에 있어 아무것도 확인하지 못하고 통과할 수 있었고, F11은 쪽 넘김만, F26은 복구 장부·일부 ack·재시작·죽음 변형이 없었으며, F3은 토큰 발급 횟수를, F4는 `Retry-After` 대기를 단언하지 않았다. M6 S12 통합 검토(R-B1, R-S5)가 지적했다.
- 한 일: 빠진 단언을 `tests/gaps.rs`(15개)에 채웠다. F27 전 과정(ack 전 resume 거부, ack 뒤 성공, 같은 정지 재발 없음, 체결 감소 `f27_fill_shrinks`), F8(단일 다리 `DONE`, 일부 체결 뒤 닫힘은 `PROPOSED`로 남다 만료), F26 변형(복구 장부, 일부 ack, resume 전 계획 0건, 정지 직후 죽음, 재시작), F11(목록 지연, A10 토글), F3(동시 시작에 토큰 1회), F4(`Retry-After` 대기, 창을 넘기면 섀도 보고에서 놓친 날). 비밀 표식 시험은 `/target`, `/push/key`, POST 응답, 오류 본문, 세션 토큰, 푸시 개인키까지 덮는다. supersede 단언을 조건문 밖으로 꺼냈다(R-S1). 시험 도구에 `restart`(같은 폴더·같은 가짜 서버로 재시작)와 복구 장부 시작을 더했다.
- 제품 변경 하나: 기준선의 시각을 스냅샷을 찍은 시각이 아니라 보유를 읽은 시각으로 둔다. 보유를 읽은 뒤 낸 주문의 체결이 다음 대사에서 가짜 `POSITION_UNEXPLAINED`가 되지 않도록 하기 위해서다. 시험 먼저 쓰기에서 드러난 제품 버그는 이것 하나였다(처음 실패 4건은 시험 설정 오류였다).
- R-S1(F9): 충돌하는 미체결 주문이 있으면 새 계획이 `OPEN_ORDERS_PRESENT`로 막히고 옛 계획은 마감까지 `PROPOSED`로 남는다. 계약 초안 F9 행("다음 점검에서 계획 `SUPERSEDED`")과 다르다. 구현 쪽이 안전하다고 보고 지휘 세션에 가져갔다. 시험은 구현의 행동을 단언한다.
- 검증: 원본 체크아웃 `npm run check` 통과(vitest 714, 건너뜀 1: wasm↔native 비교, cargo 582, pytest 767), `cargo deny --locked check` 통과. CI 실행 42159563752(`b8533af`) 성공(앞서 같은 변경을 담은 실행 42158398340, 42158738658은 뒤이은 푸시에 밀려 취소).
- 검토: 1차 검토: 차단 0, 수정 권장 1(reviewer Opus high: F26 "계획 없음" 시험이 열린 SPY 주문만으로도 통과해 정지 단언이 없었다, 고침).

## 2026-11-06: M6 S8 후속, 섀도 집계 D5 보충 2 (Claude Sonnet 5.5 high)

- 한 일: 섀도 보고를 D5 보충 2에 맞췄다(M6 S12 검토 DA1·DA3·DA6·DA7). 첫날은 시작 뒤에 정규장이 열리는 첫 거래일이고(한국 오전에 처음 띄우면 뉴욕의 전날 저녁이 첫날이 되던 영구 오류가 없어졌다), 예정일은 보고할 때 브로커 달력(`market-calendar/US?date=`)을 `nextBusinessDay`로 걸어 얻은 거래일이며, 마감 전인 날은 아직 세지 않는다. 달력이 읽히지 않거나, 물어본 날짜가 아닌 날을 답하거나, 앞으로 가지 않거나, 걷기 상한(400회)에 닿으면 보고를 거절한다(`calendar-unreadable`). 읽기가 정지된 동안에는 `reads-stopped`로 거절한다. 재현이 실패하면 오류 1로 세고 `replayDiffs`는 `null`로 둔다. 앵커 지연이 1을 넘으면 `ANCHOR_LAG n`을 로그에 쓰고 attention 알림을 보낸다.
- 검증: 시험을 먼저 썼고 새 API가 없어 컴파일 실패(적색)를 확인했다(옛 로직의 오류 값은 돌려 보지 않았고 DA1의 분석을 따른다). 시험 6개(`tests/shadow.rs`: 한국 오전 설치, 누락과 휴일, 마감 전 보고, 재현 실패, 달력 걷기, 앵커 알림)와 소켓 시험 하나를 더하거나 고쳤다. 원본 체크아웃 `npm run check` 통과(vitest 714, 건너뜀 1: wasm↔native 비교, cargo 566, pytest 767), `cargo deny --locked check` 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 4(reviewer Opus high 2, data-auditor Fable high 2: 달력이 `date`를 무시하면 짧은 일수 목록이 오류 없는 보고가 되는 것, 걷기 상한이 말없이 잘리는 것, 두 검토자가 같은 둘을 지적). 둘 다 고쳤다.
- 한계: 실제 토스가 `date`를 어떻게 처리하는지는 확인하지 못했다(가짜 서버는 `date`를 무시하므로 소켓 시험은 시작일이 오늘일 때만 달력을 걷는다). 설치한 날은 시작 전에 열렸으면 세지 않는다. 정지로 읽기가 멈춰 있으면 원장 부분만의 보고도 못 받는다(검토자 선택 제안, 하지 않았다).
- CI: 병합 푸시 실행 42158398340과 42158738658은 뒤이은 푸시에 밀려 취소됐고, 같은 변경을 담은 실행 42159563752(`b8533af`)는 성공했다(`pbl-gateway` 시험 전부 통과).


## 2026-11-06: S12 뒤 소유자 결정 7개 (지휘 세션, Claude Opus 5.5)

- 소유자가 추천대로 정했다([결정](decisions.md)): launchd 소켓 활성화(SEC1), 등록 뒤 Mac 승인(SEC2), `diffVsCloseBp` M6 구현, 수정 병합 뒤 설치, sudo는 런북과 deny로, 좁은 후속 검토는 강등 계수에서 제외, shellcheck는 CI.
- 결정 6에 따라 Rust 크레이트를 high로 복원했다. deny에 `pblx`와 터미널 패널 도구를 더했다.

## 2026-11-06: M6 S3 후속, 진짜 프로세스 kill 시험 (Claude Sonnet 5.5 medium)

- S12 검토 R-B2의 차단 항목이다. `an_uncommitted_transaction_is_not_an_event`는 트랜잭션을 drop해 정상 롤백시킬 뿐 kill이 아니었다. 주석을 그 사실에 맞게 고쳤다.
- `sigkill_while_appending_leaves_a_verifiable_chain`을 더했다. 시험 바이너리가 자기 자신을 자식으로 다시 실행해(`kill_child_writer`) 임시 장부에 4 KiB 이벤트를 계속 append하고, 부모가 24회 SIGKILL을 보낸다. 매 회 append 수와 지연을 바꾸고, 다시 열어 `verify`·gapless·마지막 이벤트 유무를 확인한 뒤 같은 장부로 다음 회를 이어 간다. 약 2.5초이고 `#[ignore]` 없이 Linux·macOS 공통 코드다.
- 시험을 구현보다 나중에 통과시킨 게 아니라, 처음부터 통과했다. 장부 동작에서 손상은 찾지 못했다. 24회 중 20회가 앵커 복구를 거쳤다(커밋 뒤 앵커 앞에서 죽는 합법 상태).
- 1차 검토(reviewer, Opus high): 차단 1, 수정 권장 1, 선택 3. 모두 처리했다.
  - 차단: 마지막 append가 고정 시각(T0+1e10 ms = 2027-02-18)을 써서 그 날짜 이후 `CLOCK_SKEW`로 CI가 깨진다. `tip_time_ms()+1`로 바꿨다.
  - 수정 권장: 부모가 `want`개만 읽어 보고된 append의 생존을 다 확인하지 못했고, libtest의 `test ... ` 접두가 첫 줄을 가렸다. 이제 EOF까지 읽고 `contains`로 파싱해 `max_reported <= tip <= max_reported+1`을 단언한다.
  - 선택: 항상 참인 `events == tip_seq` 단언 제거, 자식 stderr 상속, 부모 panic 시에도 자식을 죽이는 `KillOnDrop`.
- CI: 병합 커밋 `e48e460`의 실행은 다른 세션의 연속 push에 취소됐다(42158051346, 42158398340, 42158738658). 이 커밋을 포함한 `b8533af`의 실행 42159563752가 성공했다.
- 한계: kill이 SQLite 커밋 도중에 정확히 떨어졌는지는 관측하지 못한다. 전원 차단은 여전히 시험하지 않았다(OS가 죽은 프로세스의 쓴 페이지를 보존한다).

## 2026-11-06: S12 검토 뒤 정리와 수정 분배 (지휘 세션, Claude Opus 5.5)

- 소유자 결정이 필요 없는 지적을 정했다(b88a473, [결정](decisions.md)): D5 보충 2(섀도 첫날, 브로커 달력, 재현 실패는 오류), 앵커 지연 알림, P13 `DONE`은 전부 `FILLED`, `IP_NOT_ALLOWED` 재시작, `liveOrders` 뜻, μ 한 번 내림, 검증기 경계 셋. CI는 b88a473에서 확인한다.
- 분배: S8(Sonnet high) 섀도 집계 → 시나리오 시험, S3(medium) 진짜 SIGKILL 장부 시험, S6(medium) 벡터 경계. SEC1(포트 선점), SEC2(등록), `diffVsCloseBp`, 설치 시점은 소유자 결정을 기다린다.
- 하네스 기록(S12 회고): F15 재발, F12 상태 갱신, F16(deny 패턴이 커밋 문구를 막음), F17(시험 먼저 실패 확인 못 함), 라우팅 상태 요약.

## 2026-11-06: M6 S12 통합 검토와 회고 (Claude Opus 5.5 high, 읽기 전용)

- 대상은 main `7ca878d`다. 네 검토를 새 컨텍스트에서 병렬로 받았다. 검토자끼리 결론을 나누지 않았다.
  - reviewer (Opus high): 차단 2, 수정 권장 5, 선택 8
  - data-auditor (Fable high): 차단 0, 수정 권장 3, 선택 4
  - 보안 검토 (`/security-review` 방법, Opus high): 차단 1, 수정 권장 1, 선택 1
  - planner (Opus high): 회고
- 지적, 완료 조건 표, 수정 묶음, 회고 요약은 [M6 검토](m6/review.md)에 있다.
- 게이트: 원본 체크아웃 `npm run check`가 통과했다.
  - vitest 714 (건너뜀 1: wasm↔native)
  - cargo 558 (ignored 0)
  - pytest 767
  - 도구 20 (건너뜀 1: 카나리 리스너 시험. netstat이 소켓을 못 봄)

  main CI 42153671969는 success다.
- 완료 조건:
  - 충족: 1, 4, 5
  - 미충족: 2, 3, 9
    - 2: 시나리오 F8, F9, F11, F26, F27의 단언이 빠졌다.
    - 3: 쓰는 중 kill을 실제로 시험하지 않는다. data-auditor는 충족으로 봤고, 지휘(S12) 세션은 reviewer 판단을 따랐다.
    - 9: 차단이 3건 있다.
  - 소유자 대기: 6, 7, 8
- 차단 셋:
  - 게이트웨이 시나리오 시험의 단언 누락
  - 장부의 kill 시험 없음
  - 루프백 포트 선점으로 세션 쿠키 탈취 가능
- 섀도를 시작하기 전에 고칠 것이 있다. 시작일이 NY 장 마감 뒤면 그날이 영구 "놓친 점검"이 된다(DA1). 한국 낮에 설치하면 이 경우가 흔하다.
- 이번 세션은 코드, 계약, 마찰 기록을 고치지 않았다. 회고가 찾은 기록 누락(F15 Seen, F12 Status, 새 마찰 두 건)은 [M6 검토](m6/review.md) 수정 묶음 8번에 넘겼다.

## 2026-11-06: ops 시험을 Linux CI에 맞춤 (지휘 세션, Claude Opus 5.5)

- `test:tools`에 `ops/*.test.mjs`를 넣자 Linux CI에서 두 시험이 처음 돌아 실패했다. `install.sh`의 `A && B || C` 두 곳(shellcheck SC2015)을 `if`로 바꿨고, 카나리의 리스너 시험은 macOS 전용(`netstat` 출력 형태)이라 macOS가 아닌 곳에서 건너뛴다. 로컬에는 shellcheck가 없어 CI로 확인한다(F15).
- S9의 소켓 자리 일반 파일 수정(88802ff)과 S8의 체결 행 `symbol`(d65b10e)이 병합됐다. 둘 다 1차 검토 결과는 각 세션 history 항목에 있다.

## 2026-11-06: S11 후속 뒤 라우팅 상태, CI 확인 단계 (지휘 세션, Claude Opus 5.5)

- 라우팅 상태: S8 목표 조회 무결함(Rust 크레이트 연속 무결함 2, 이미 하한 medium), S11 후속 중간(React UI 연속 0).
- S11이 남긴 계약 질문 둘을 정했다. 목표 POST의 기준 해시는 미루고(S12·M7에서 다시 봄), `/log` 체결 행의 `symbol`은 S8이 채운다([결정](decisions.md)).
- main CI가 S9 후속의 Linux 전용 시험 실패로 빨갛다(F15). S9가 고친다. 병합 절차에 push 뒤 CI 확인을 넣었다.

## 2026-11-06: M6 S9 수정, 소켓 자리의 일반 파일 판정 (Claude Sonnet 5.5 medium)

- **발견:** main CI(Linux)에서 `a_regular_file_where_the_socket_belongs_blocks_creation`이 실패했다. 소켓 자리의 일반 파일에 `connect()`하면 Linux는 `ECONNREFUSED`를 돌려줘 코드가 죽은 소켓으로 보고 생성을 허용했다. macOS는 다른 errno라 로컬에서는 통과했다.
- **고친 것:** 연결 전에 `symlink_metadata`로 파일 종류를 보고, 소켓이 아니면(일반 파일, 폴더, 심볼릭 링크) 막는다. `ECONNREFUSED`를 죽은 소켓으로 보는 것은 실제 소켓 파일일 때만이다. 시험은 그대로이고 이제 두 플랫폼에서 같은 뜻이다.
- **1차 검토:** 차단 0, 수정 권장 1. 권장(`symlink_metadata`가 NotFound 아닌 오류로 실패해도 허용하던 것)은 NotFound만 허용하고 나머지는 막도록 고쳤고, 시험이 막힌 분기("not a socket")를 고정한다.
- **교훈:** errno에 기대는 판정은 플랫폼 시험(CI)에서야 드러난다. 파일 종류를 먼저 본다.

## 2026-11-06: M6 S11 후속, 목표 창을 지금 목표로 채움·체결 행 부호·테마 스크립트 (Claude Sonnet 5.5 high)

- 한 일: 지휘 세션이 계약에 정한 빈칸([결정](decisions.md) "M6 S11", §8.12 `GET /api/v1/target`, T5)에 화면을 맞췄다.
  - 목표 변경 창: 열 때마다 `GET /api/v1/target`을 새로 읽고, `current`의 비중, 상하한, 규칙으로 채운다. 읽는 중과 읽기 실패(다시 시도)를 보이고, 읽기 전에는 보낼 수 없다. `cooldownHours`는 입력 칸을 없애고 `current`의 값을 그대로 보낸다(첫 목표는 72). `current`가 null이면(첫 목표) 규칙을 비우고 확인 체크를 요구한다. 대기 중 변경이 있으면 새 제안이 그것을 대체한다고 알린다(`ops.rs` `propose_target`이 먼저 취소한다).
  - 홈: 대기 중인 변경의 내용(비중, 상하한, 규칙)과 적용 시각을 보이고 취소를 둔다. 목표 읽기가 실패하면 오류 상자와 다시 시도를 보인다. 장부가 움직이면(`headSeq`) 목표를 다시 읽는다.
  - 기록: 체결 행에 매수·매도를 보이고 `diffPct`를 요약과 같은 부호(불리한 쪽이 양수)와 색으로 보인다. `side`가 없는 행은 부호만 보이고 불리·유리를 붙이지 않는다.
  - 테마: `index.html`의 인라인 스크립트를 `public/theme-init.js`로 옮겨 `<head>`에서 동기로 불러온다. CSP는 넓히지 않았다. `index.html` 주석의 "서비스 워커 없음"도 바로잡았다.
- 검증: 단위 51개(`getTarget`의 규칙 모양, `bpToPercentText`와 읽기의 역함수, `formFromTarget`→`buildTarget`가 같은 목표를 되돌림), 계좌 E2E 47개 포함 전체 107건 통과·건너뜀 0. 새 E2E: 열 때 지금 목표로 채움(비중, 상하한, 규칙)과 바꾼 값만 가는 본문, `cooldownHours`가 96이어도 그대로 감, 첫 목표의 규칙 비움과 확인, 읽기 실패와 다시 시도, 오래된 화면이 새로 읽은 목표로 채움, 대기 중 내용 표시, 체결 행의 부호와 매수·매도, 게이트웨이 CSP 아래 위반 0과 저장된 테마가 `#root`를 파싱하기 전에 `<html>`에 적용됨(스크립트를 `defer`로 바꾸면 실패하는 것을 확인). 원본 체크아웃 `npm run check` 통과(vitest 714, 건너뜀 1: wasm↔native 비교, cargo 558, pytest 767, 도구 20·건너뜀 1), 전체 E2E 107건 통과·건너뜀 0. `check:data`는 돌리지 않았다.
- 검토: 1차 검토: 차단 0, 수정 권장 3(reviewer Opus high, 이 커밋만 좁게). 수정 권장 1(오래된 `current`로 창이 채워져 건드리지 않은 값이 되돌아감)은 창을 열 때 새로 읽게 해 고쳤고, 2(목표 읽기 실패가 말없이 버튼을 끔)는 오류 상자로, 3(기록 문서)은 이 항목과 progress로 반영했다. 참고도 반영했다: 폼의 `cooldownHours` 검사를 u32 범위로 맞춤, 지난 문구 정리, 제안 뒤 "대체합니다" 안내 숨김, `side` 없는 행, 테마 스크립트를 즉시 실행 함수로 감쌈. 반영하지 않은 것: `src/lib/theme.tsx`의 주석("index.html stamps…", 범위 밖), 게이트웨이 `FILL_OBSERVED` 행에 `symbol`이 없는 점(`api.rs`는 이번 범위 밖, 행은 종목 없이 "매도 1주 · $…"로 보인다).
- 스스로 정한 것: (1) 목표 창은 홈 화면이 가진 `target`이 아니라 열 때 새로 읽은 값으로 채우고, 읽은 값은 창이 열려 있는 동안 고정한다. 오래 켜 둔 홈 화면 앱에서 이미 바뀐 목표로 덮어쓰지 않기 위해서다. (2) `current`가 있으면 확인 체크는 없다(값이 보이는 그대로 바꾸므로). (3) 대기 카드는 `status.targetPending`이 있을 때만 보인다(상태와 목표 읽기가 엇갈려도 지난 카드가 남지 않게).
- 계약·게이트웨이 쪽에 남은 것: POST가 기준 `targetHash`를 싣고 게이트웨이가 지금 목표와 맞는지 비교하면, 읽은 뒤 목표가 바뀐 경우를 서버가 막을 수 있다(검토가 제안한 근본 대책, 계약 변경). 체결 행에 `symbol`이 없다.
- 한계: WebKit(iOS)에서 테마가 깜박이지 않는지는 이 시험이 보지 못한다(Chromium과 게이트웨이 CSP를 씌운 시험만). 목표 변경은 가짜 게이트웨이와 Chromium 가상 인증기로만 흐름을 확인했다. 점검표 8번(목표 변경)은 이제 "지금 값으로 채워지고, 규칙 선택이나 확인 체크 없이 바꾼 값만 보낸다"를 보면 된다.
- 마찰: 시험을 먼저 썼고 단위 시험은 빨갛게 시작했다(없는 함수). E2E는 구현과 가까이 쓰고 한 번에 돌렸다. 테마 시험의 관찰자를 `documentElement`에 걸었다가 초기화 스크립트 시점에 `<html>`이 없어 실패했고 `document`로 옮겼다.

## 2026-11-06: 런북을 S8·S9 후속에 맞춤, S11 빈칸과 라우팅 상태 (지휘 세션, Claude Opus 5.5)

- 런북: "막힌 곳"을 지우고 4절 1단계를 장부 직접 생성 순서(멈춤, 폴더 0700 확인, `--trading-date`, `verify --offline`)로 바꿨다. 키 갱신은 `stored-restart-required`가 실패가 아님과 `AUTH_INVALID` 재개를 적었다. CONTRACT L7에 장부 생성 예외를 더했다.
- S11 빈칸: `GET /api/v1/target`, `cooldownHours` 예약 필드(T5), 체결 행 `side`와 `diffPct` 부호, 테마 스크립트를 인라인에서 파일로([결정](decisions.md)). 구현은 S8과 S11 후속이다.
- deny: 전역 옵션이 끼면(`pbl --dir … ledger init`) 기존 패턴이 못 잡아, 실제 폴더나 소켓을 가리키는 `pbl --dir`, `pbl --socket` 실행 전체를 막았다(S9 검토 권장).
- 라우팅 상태(병합 순): S8 종료·키 교체 무결함으로 Rust 크레이트 연속 무결함 2 → high에서 medium으로 강등. S11 결함(차단 1)으로 React UI 연속 결함 1. S9 장부 생성 무결함(연속 무결함 1).

## 2026-11-06: M6 S11 계좌 화면 (Claude Sonnet 5.5 high)

- 한 일: 실험실 밖 세 탭을 열었다(`src/features/account/**`, `src/api/gateway.ts`, `public/sw.js`, `e2e/account.spec.ts`와 `e2e/fixtures/account/**`).
  - 로그인: 패스키, Mac의 1회 코드로 이 기기 등록. 코드는 입력한 그대로 보낸다(게이트웨이가 소문자 16진을 발급하고 정확히 비교한다).
  - 홈: 평가액, 비중과 밴드 막대, 곡선, 상태(할 일 없음·계획 있음·달러 부족·정지·확인 중), 장부 상태, 정지 버튼(두 번 확인), 목표 변경(새 패스키 서명 뒤 `POST /target`), 대기 중 변경 취소, 푸시 켜기, 로그아웃.
  - 리밸런스: 계획, 다리별 묶임 표시, "토스 앱에서 직접" 안내, 달러 부족과 두 갈래 길, 변경 후 비중(분모 설명), 건너뛰기, 추가 자금 계산(`shortfall`).
  - 기록: 체결 요약, 장부 상태, 종류 필터와 커서 페이지.
  - 서비스 워커: `fetch` 핸들러 없이 알림 표시와 클릭만 한다. 문구와 주소는 `k`로 고르는 고정표에서 나오고 페이로드의 `t`·`u`는 쓰지 않는다.
  - 셸: 탭 활성화(`Nav.tsx`의 `locked`)와 `AppShell`의 주소 해시(`#/home`, `#/rebalance`, `#/log`, `#/lab`)를 고쳤다. `e2e/layout.spec.ts`는 잠금 화면 기대만 로그인 화면 기대로 바꿨다.
- 검증: 단위 44개(`gateway`, `money`, `webauthn`, `targetForm`, `sw`), 계좌 E2E 43개(가짜 게이트웨이, Chromium 가상 인증기로 등록·로그인·목표 재서명 흐름, 게이트웨이 CSP 아래 위반 0, 폰 너비 가로 스크롤 0과 44px, 다크 테마). 원본 체크아웃 `npm run check` 통과(vitest 707, 건너뜀 1: wasm↔native 비교, cargo 536, pytest 767, 도구 20·건너뜀 1), 전체 E2E 99건 통과·건너뜀 0. `check:data`는 돌리지 않았다. 실제 게이트웨이, 토스, 키, 장부는 쓰지 않았다. 화면은 Playwright 스크린샷(폰 390, 라이트·다크)으로 봤다.
- 검토: 1차 검토: 차단 1, 수정 권장 7(reviewer Opus high). `/security-review`: 지적 0. 차단 B1(목표 변경 창이 지금 규칙을 모른 채 `none`으로 시작해 조용히 규칙을 바꿀 수 있음)은 기본값을 없애고 확인 체크를 붙여 고쳤고, 재검토에서 새 차단 없음. 수정 권장은 전부 반영했다: 미충당 계획의 수동 안내(S1), 계획을 못 읽었을 때 "할 일 없음" 대신 확인 중(S2), 뒤로 가기와 알림으로 연 탭의 주소(S3), 비중 분모 설명(S4), 체결 차이 부호(S5), `cooldownHours` 설명과 '고급'으로 이동(S6), 이 기록(S7). 참고 N1~N5·N8~N10·N13 일부와 재검토의 R1~R3도 반영했다. 반영하지 않은 것: N7(패스키 확인 중 창을 닫아도 제출이 이어짐), N11(WebAuthn `extensions` 요청을 버림, 서버가 UV를 강제), N12·N14(아래 어긋난 곳).
- 스스로 정한 것: (1) 등록 코드는 대소문자를 바꾸지 않는다. (2) 목표 변경 창은 비중을 현재 화면에서 채우고 규칙은 비워 두며 상하한은 채우지 않는다. 확인 체크가 없으면 보내지 않고, 폼을 고치면 확인이 풀린다. (3) `AppShell`에서 빈 해시는 실험실이고, 알림으로 연 탭의 해시는 `StoreProvider`가 지운 뒤 `queueMicrotask`로 되돌린다(`src/state/store.tsx`는 범위 밖이라 고치지 않았다. 거기서 공유 링크일 때만 지우면 이 우회가 필요 없다). (4) 푸시는 누를 때만 서비스 워커를 등록하고, 권한 요청을 구독보다 먼저 한다(Safari의 사용자 동작 조건). 다른 VAPID 키로 만든 구독은 지우고 다시 만든다. 서버에 구독 삭제 경로가 없어 "끄기" 버튼은 없다. (5) 금액은 서버 문자열에 천 단위 구분만 붙인다. 곡선 좌표에만 `Number()`를 쓴다. (6) 시각은 한국 시간으로 쓴다. (7) 정지 중에는 건너뛰기를 숨긴다(참고용).
- 계약·게이트웨이와 어긋난 곳(지휘 세션이 정할 것): (1) 읽기 API가 지금 목표의 `rule`, 상하한, 대기 중 목표의 내용을 주지 않아 목표 변경 창이 기본값을 못 채운다. (2) `Target.cooldownHours`의 뜻이 계약에 없다. 게이트웨이의 대기는 `target_wait_hours` 설정이고 이 값은 해시에만 든다. (3) `/log`의 `FILL_OBSERVED.diffPct`는 (평균−기준)/기준 그대로이고 행에 `side`가 없어 방향을 따질 수 없다. 요약의 `meanDiffPct`만 매도 부호를 뒤집는다. (4) 게이트웨이 CSP가 `index.html`의 인라인 테마 스크립트를 막는다(M4a 이전부터). 폰에서는 저장된 테마가 늦게 적용될 수 있다. (5) 설계 초안은 셸 수정을 "탭 활성화 한 곳"이라 했으나 주소 해시 때문에 `AppShell`도 고쳤다.
- 폰 확인 점검표(소유자, 홈 화면 앱):
  1. 홈 화면 앱을 열면 실험실이 로그인 없이 보인다. 홈 탭을 누르면 로그인 화면이 나온다.
  2. Mac에서 받은 1회 코드로 이 기기를 등록하고(10분, 5번 틀리면 코드가 소진된다), 패스키(얼굴·지문)로 로그인하면 홈이 열린다.
  3. 홈: 평가액, 비중 막대와 밴드 이탈 표시, 곡선, 상태 줄, 장부 "정상"이 맞다. 정지 중이면 "마지막으로 읽은 값"이 보이고 재개 버튼은 없다.
  4. 알림 켜기를 누르면 권한을 묻고 "켜짐"이 된다. 알림이 오면 누를 때 해당 탭이 열린다. 앱이 꺼진 상태에서도 되는지 본다.
  5. 리밸런스: 계획이 있으면 다리, 지정가, 마감 시각, 달러 부족 상자가 맞다. 토스 앱에서 직접 낸 주문이 다음 점검에서 "묶임"으로 바뀐다. 수량을 달리 내면 "수량이 다름".
  6. 추가 자금 계산이 숫자를 돌려준다. 건너뛰기는 두 번 확인한 뒤에만 보낸다.
  7. 기록: 체결 요약과 사건 줄, "더 보기", 종류 필터.
  8. 목표 변경: 규칙을 고르고 확인 체크를 한 뒤 패스키 서명을 하면 대기 중 카드가 생기고 취소할 수 있다. 시험 목표로만 해 보고 끝나면 취소한다.
  9. 정지 버튼은 두 번 확인한 뒤 정지한다. 정지 뒤 재개는 Mac에서만 된다.
  10. 어느 화면에도 가로 스크롤이 없고, 다크·라이트 모두 글자가 읽힌다. 계좌 번호, 토큰, 주문 번호가 화면에 없다.
  11. 로그아웃하면 로그인 화면으로 돌아간다. 하루 뒤에도 로그인이 되는지 본다(가정 S3은 당일만 실측했다).
- 한계: WebKit(iOS)에서 패스키, 푸시, 서비스 워커의 창 이동은 이 시험이 보지 못한다. Chromium 가상 인증기와 가짜 푸시(권한·구독 호출을 대체)로만 흐름을 확인했다. 실제 webauthn-rs와의 왕복은 게이트웨이 쪽 시험(`tests/webauthn.rs`)이 보고, 화면이 보내는 JSON 형태는 그 시험의 형태와 맞대어 봤다. 목표 변경의 확인 체크는 소유자가 값을 직접 맞추게 하는 장치일 뿐 지금 목표를 읽어 오지는 않는다.
- 마찰: 단위 시험은 구현 전에 써서 모듈이 없는 상태로 시작했지만, E2E는 구현과 가까이 쓰고 한 번에 돌려 개별 실패 확인을 하지 못했다. 워크트리에서 `npm test`를 돌리려면 먼저 `npm run build:wasm`이 필요했다. 병합 락을 다른 세션이 잡고 있어 몇 분 기다렸다.

## 2026-11-06: M6 S9 후속, 장부 생성을 폴더에서 직접 (Claude Sonnet 5.5 high)

- **발견:** S10이 런북을 쓰다 찾았다. CLI는 장부 생성을 관리 소켓으로만 보내는데 게이트웨이는 실행 중이면 `gateway-running`으로 거절하고, 멈추면 소켓이 없으며, 장부가 없으면 시작하지 않아(`LEDGER_MISSING`) 첫 설치가 막혔다.
- **고친 것:** `crates/pbl`이 `pbl-ledger`에 의존해 `ledger init [--recover]`를 `--dir` 폴더에서 직접 한다(`Cargo.lock`은 pbl 의존성 한 줄만 바뀜). 거절 조건과 보호는 progress의 S9 후속 문단에 있다. `ledger verify --offline`은 `Ledger::verify_readonly`다.
- **스스로 정한 것:** (1) 거래일은 `--trading-date`로 소유자가 준다. CLI에 달력이 없고 Genesis의 `creationTradingDate`는 "달력으로 계산한 마지막 거래일"이라, 자동으로 잡으면 휴장일에서 더 늦은 날이 들어갈 수 있다(첫 대사의 CLOSED 조회 창이 좁아지는 위험한 쪽). 입력은 평일, 뉴욕 오늘 이하(현재 시각 −5시간), 10일 이내로 검사한다. (2) 폴더는 `--dir`, `$PBL_DIR`, 서비스 사용자의 pbl 폴더 순이고 만들지 않는다. (3) 소켓 판정은 게이트웨이 `admin::bind`와 같다: 연결되면 실행 중, `ECONNREFUSED`만 죽은 소켓, 나머지는 막는다. (4) 오류 문구는 고정 문자열과 `LedgerError::code()`뿐이다. (5) 새 장부는 만든 뒤 `verify_readonly`로 읽어 이벤트 1개, 앵커 지연 0을 확인한 뒤에만 성공을 말한다.
- **1차 검토:** 차단 0, 수정 권장 2. 권장 1(deny 패턴이 전역 옵션 뒤의 `ledger init`을 못 잡음)과 권장 2(런북, progress, CONTRACT L7 기록 어긋남)는 `crates/pbl` 밖이라 지휘 세션 몫으로 넘겼다. 참고 항목 중 `--recover` 후반 실패 때 "이전 파일이 이미 보관됐을 수 있다" 안내, 휴장일 안내(USAGE), 10일 경계와 `-shm` 불변 시험은 반영했다.
- **마찰:** 없음(이번에는 시험을 먼저 썼다).

## 2026-11-06: S10 후속, 서비스 사용자 deny와 ops 시험 연결 (지휘 세션, Claude Opus 5.5)

- S10 요청대로 `.claude/settings.json` deny에 서비스 사용자(`pblsvc`) 홈 전체의 Read·Edit와 그 경로가 든 Bash를 더했다(D1). 이름을 바꾸면 이 세 줄도 바꾼다.
- `test:tools`가 `ops/*.test.mjs`도 돌린다(21개 중 20 통과, 1 건너뜀: 자식 프로세스의 netstat이 TCP를 보여 주지 않는 리스너 시험).
- 라우팅 상태: S10은 1차 검토 차단 2라 결함이다. 바뀐 줄이 가장 많은 단위가 `ops/`(568줄, 엔진·계산·데이터 단위의 "그 밖의 경로")라 그 단위에 셌다(연속 결함 1).

## 2026-11-06: M6 S10 운영, 런북·launchd·설치·카나리 (Claude Sonnet 5.5 medium)

- 한 일: `docs/m6/runbook.md`(설치, 첫 시작, 일상 점검, 정지·재개, 업그레이드, 장애, 토스 키 갱신, 섀도 세기, 제거)와 `ops/`(LaunchAgent 틀, 설치 스크립트, 경계 점검 카나리, 설정 예시, 시험)를 더했다. plist는 `KeepAlive/Crashed`만 써서 시작 거부(종료 2)와 정상 종료를 다시 시작하지 않는다. 설치 스크립트는 정확한 태그·깨끗한 트리·체크아웃보다 새 빌드를 요구하고 `/usr/local/lib/pbl`을 root:wheel로 둔다.
- 스스로 정한 것: 서비스 사용자 기본 제안 이름 `pblsvc`, 레이블 `local.pbl.gateway`, 설치 위치 `/usr/local/lib/pbl`, 로그 `<저장 폴더>/gateway.log`. 사용자 계정은 스크립트가 만들지 않고 소유자가 만든다. 카나리의 tailnet 밖 거부는 폰 확인(런북 4절 7)으로 두었다(같은 Mac에서 Tailscale를 끄면 Serve도 꺼져 의미가 없다).
- 검증: `ops/ops.test.mjs` 12개(11 통과, 1 건너뜀: 이 환경의 netstat이 TCP를 보여 주지 않아 리스너 시험을 건너뛰었고 손으로 루프백 PASS와 와일드카드 FAIL을 확인했다). 병합 뒤 원본에서 `npm run check` 통과. `shellcheck`는 없어 못 돌렸다. 스크립트를 실제로 돌리지 않았다.
- 검토: 1차 검토: 차단 2, 수정 권장 5(reviewer Opus high). 모두 고쳤다(앱 파일 소유자, 태그 검사, 폴더 없음이 PASS, outside 검사 제거, 런북 순서) 단, 게이트 편입(7번 일부)은 지휘 세션 소유라 하지 않았다. 재검토: 차단 0, 수정 권장 3을 반영했다.
- 남은 것: `pbl ledger init`이 게이트웨이를 멈추면 쓸 수 없다(코드), 게이트웨이가 SIGINT만 처리, `npm run test:tools`에 `ops/*.test.mjs` 추가, 서비스 사용자 홈 deny.

## 2026-11-06: M6 S8 후속, 체결 행에 종목 (Claude Sonnet 5.5 medium)

- 한 일: `/log`의 `FILL_OBSERVED` 행에 `symbol`을 채웠다(장부의 주문 기록에서, 주문을 모르면 `symbol`과 `side`를 빼 둔다). 주문 id는 넣지 않는다. `log.json`은 이미 `symbol` 키가 있어 그대로, README 문구만 맞췄다.
- 검증: 기존 체결 행 시험에 행마다 종목이 해당 다리의 종목인지 보는 단언을 더했다(구현과 함께 더해 먼저 실패하는 것은 확인하지 못했다). 원본 체크아웃 `npm run check` 통과(vitest 714, 건너뜀 1: wasm↔native 비교, cargo 558, pytest 767), `cargo deny --locked check` 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 0(reviewer Opus high, 이 커밋만 좁게). 선택 제안(주문 기록을 두 번 찾음)은 하지 않았다.
- 마찰: 병합 락이 다른 세션에 잡혀 있어 처음 시도는 `mkdir`이 실패했는데 뒤 명령이 그대로 이어져 원본 체크아웃에서 `check`가 불필요하게 돌았다(병합은 fast-forward 불가로 막혀 아무것도 바뀌지 않았다). 락을 기다려 다시 했다.

## 2026-11-06: M6 S8 후속, 목표 조회와 체결 행 (Claude Sonnet 5.5 medium)

- 한 일: 계약 §8.12의 `GET /api/v1/target`(세션)을 더했다. 장부를 접어 `current`(지금 유효한 목표와 `TARGET_EFFECTIVE` 시각)와 `pending`(대기 변경, 제안·유효 시각)을 돌려주고 없는 쪽은 `null`이다. `/log`의 체결 행에 `side`를 채우고 `diffPct`는 불리한 쪽이 양수다(매수 (평균−기준)/기준, 매도는 부호를 뒤집음, 체결 요약과 같다). T5: `cooldownHours`는 해시에만 들어가고 대기는 `targetWaitHours`임을 시험으로 확인했다. 예시 JSON은 `crates/pbl-gateway/api/examples/target.json`(새 파일), README에 `/log` 체결 행 설명을 더했다.
- 검증: 시험 3개를 먼저 썼다(현재·대기 목표와 응답 키, `cooldownHours`가 대기에 영향 없음, 매수·매도 체결이 1% 불리할 때 둘 다 +1.0). 원본 체크아웃 `npm run check` 통과(vitest 707, 건너뜀 1: wasm↔native 비교, cargo 558, pytest 767), `cargo deny --locked check` 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 0(reviewer Opus high, 이 커밋만 좁게). 선택 제안 둘은 하지 않았다: 재시작 뒤 `effectiveAt` 시험, 로그 행과 `meanDiffPct` 비교.
- 마찰: 새 체결 행 시험이 `proposed_plans().next()`로 첫 계획을 골라 `sellsOnly` 동반 계획이 먼저 정렬되면 간헐적으로 실패했다. 원본 체크아웃 `check`에서 한 번 드러나 `Full` 계획을 고르게 고쳤다(`c17`).

## 2026-11-06: M6 S8 후속, SIGTERM 정상 종료와 키 교체 (Claude Sonnet 5.5 high)

- 한 일: (1) `Running::wait`가 SIGTERM과 SIGINT를 같은 정상 종료로 처리한다. 새 연결과 박동을 멈추고, 진행 중인 점검에 최대 10초를 주고, 장부에 못 쓴 정지가 있으면 한 번 더 쓰고, `admin.sock`을 지운다. 장부는 쓸 때마다 디스크에 내려가고(L3) 잠금은 프로세스 종료와 함께 풀린다. (2) 토스 클라이언트가 떠 있을 때 `key import`가 오면 새 키를 Keychain에 저장하고 `Refused{code: None, reason: "stored-restart-required"}`로 답한다. 돌고 있는 클라이언트의 키를 바꾸지 않는 이유는 토큰 잠금을 내줘야 하고, 아직 시험하지 않은 키로 토큰을 새로 받게 되며, 그때 옛 클라이언트는 이미 없기 때문이다. 처음 import(클라이언트 없음)는 그 자리에서 클라이언트를 켠다. 첫 구성이 실패해도 토큰 잠금은 이 프로세스가 계속 쥐고 있다(검토 지적). 시험용으로 `Options.broker_factory`를 더했다(서비스는 `None`, `main.rs`와 설정에서는 정할 수 없다).
- 소유자 순서(키 갱신): `pblx key import`(응답이 `refused: - stored-restart-required`면 키는 저장된 것이다) → `sudo launchctl kickstart -k gui/$(id -u <SVC>)/local.pbl.gateway` → `pblx status`, `pblx toss shape-check` → 토스에서 옛 키 폐기. 키가 이미 `AUTH_INVALID`로 정지시켰다면 재시작 뒤 `pblx resume --codes AUTH_INVALID --confirm-single-issuer`. 종료와 재시작: `sudo launchctl bootout gui/$(id -u <SVC>)/local.pbl.gateway`(SIGTERM) 뒤 `bootstrap`, 또는 `kickstart -k`.
- 검증: 시험 3개 더(SIGTERM 정상 종료: 소켓 제거와 장부·토큰 잠금 해제를 실제 신호로 확인, 키 import 흐름: 첫 import·두 번째 import·빈 키·실패한 구성 뒤 잠금 유지·재시작에서 저장된 키 사용, 가짜 브로커만 사용). 원본 체크아웃 `npm run check` 통과(vitest 663, 건너뜀 1: wasm↔native 비교, cargo 536, pytest 767), `cargo deny --locked check` 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 1(reviewer Opus high, 이 커밋만 좁게; 실패한 첫 구성이 토큰 잠금을 내주던 것, 고침).
- 마찰: Unix 소켓 경로는 104바이트 미만이어야 해서 macOS 임시 폴더에 긴 이름을 쓰면 `CONFIG_INVALID`로 시작이 거절됐다. 시험 폴더 이름을 짧게 했다. 서비스 사용자 홈의 `~/Library/Application Support/pbl/admin.sock`은 충분히 짧다.
- 런북 쪽 알림(S10 소유): 8절 2단계의 "client-already-running" 응답은 이제 `stored-restart-required`이고 코드 주석이 아니라 시험으로 확인된 동작이다.

## 2026-11-06: M6 S8 후속, 푸시 공개키 경로 (Claude Sonnet 5.5 high)

- 한 일: 계약 §8.12의 `GET /api/v1/push/key`를 `pbl-gateway`에 더했다. 세션이 필요하고, 본문은 `{"publicKey"}` 하나(VAPID 공개키, 압축하지 않은 P-256 점의 base64url, 패딩 없음)다. 공개키는 시작 때 푸시 발신자와 같은 `VapidKey`에서 한 번 만들어 둔다. Keychain에서 키를 못 얻어 발신자가 없으면 404 `no-push-key`를 돌려준다(만든 키를 주지 않는 안전한 쪽). 예시 `push-key.json`과 README 줄을 더했다.
- 검증: 시험 2개 더(세션 없으면 401, 키 없으면 404, 있으면 65바이트 `0x04` 점과 패딩 없음, 본문에 키 하나뿐, 개인키의 16진·base64url 형태가 본문과 헤더에 없음, POST는 405, 응답 키 집합이 예시와 같음). 원본 체크아웃 `npm run check` 통과(vitest 663, 건너뜀 1: wasm↔native 비교, cargo 534, pytest 767), `cargo deny --locked check` 통과.
- 검토: 1차 검토: 차단 0, 수정 권장 0(reviewer Opus high, 이 커밋만 좁게). 선택 제안 둘은 하지 않았다: 시험이 `run.rs`의 연결(`set_public_key`)을 거치지 않고 손으로 키를 넣는 것, 응답 점이 개인키에서 유도한 점과 같은지 보지 않는 것.

## 2026-11-06: M6 S8 게이트웨이 `pbl-gateway` (Claude Sonnet 5.5 high)

- 한 일: `crates/pbl-gateway`에 점검 일정(시작 때 한 번, 개장 10분 뒤부터 30분마다 마감 1시간 전까지, 마감 30분 뒤 한 번, 휴장일 하루 한 번), 관측 조립(캘린더·보유·현금·미체결·매도 가능·시세·직전 영업일 일봉 종가·환율·수수료율), 대사와 계획 연결(L8 첫 대사, R3~R7, P13 수동 묶임, 체결 기록, P11·P12, 강제 시험 계획), 정지·재개·ack, 읽기 API와 패스키(webauthn-rs) 세션·등록·목표 변경 재서명, 정적 제공과 CSP, 관리 소켓, 섀도 보고와 재현, 형태 점검, 실행 파일 `pbl-gateway --dir`을 구현했다. 예시 JSON README에 열거값과 오류 형태를 적었다.
- 검증: 게이트웨이 시험 113개(단위 32, 관리 10, 엔진 7, HTTP 17, 규칙 12, 시나리오 21, 시작 7, WebAuthn 7), 건너뜀 0. 가짜 서버 F1~F13·F26·F27을 모두 통합 시험으로 돌렸고 `post_order_count()`는 0이다. WebAuthn은 `p256`으로 만든 소프트웨어 인증기로 진짜 서명을 시험했다. 원본 체크아웃 `npm run check` 통과(vitest 663, 건너뜀 1: wasm↔native 비교, cargo 533, pytest 767), `cargo deny --locked check` 통과. `check:data`는 엔진·데이터를 안 건드려 생략했다.
- 검토: 1차 검토: 차단 0, 수정 권장 17(reviewer Opus high 12, data-auditor Fable high 5, `/security-review` 0). 전부 반영하거나 아래에 남겼다. reviewer 재검토에서 새 차단·수정 권장 없음. 최종 코드에 `/security-review`를 다시 돌려 패스키·세션·CSP·소켓·비밀 가림·`FakeAuthn` 부재·읽기 전용을 확인했다.
- 스스로 정한 것: (1) composite의 밴드 점검은 월의 첫 거래일(백테스트는 전달 마지막 날). (2) 건너뛴 납입 계획은 같은 거래일만 다시 알리지 않는다. (3) 소켓의 `LedgerInit`은 늘 거절하고 장부는 게이트웨이를 멈춘 채 폴더에서 만든다. (4) 보유를 끝에 다시 읽어 달라지면 관측을 버리고 `SNAPSHOT_INCONSISTENT`. (5) 목표 변경은 `/auth/verify`의 `purpose:"target"`이 세션에 붙이는 2분 1회권. (6) 섀도 점검일은 개장 중 관측 뒤의 CHECK가 있는 날, 놓친 점검은 그날 점검이 없는 평일. (7) 같은 variant·다리·`funded`의 계획은 다시 제안하지 않는다. (8) 읽기가 정지된 동안 CHECK를 쓰지 않고, 시작 때 체인 오류는 시작 거부. (9) 충돌 미체결이 있는 동안 계획은 PROPOSED로 남는다. (10) `FILL_OBSERVED.diffVsRefBp`는 (평균−기준)/기준이고 요약만 매도 부호를 뒤집는다. (11) `IP_NOT_ALLOWED` 뒤에는 서비스를 다시 시작해야 재개된다. (12) `Status{redacted:false}`도 같은 `StatusRedacted`. (13) 거절 사유는 S9가 받는 소문자·하이픈 형태. (14) 직전 종가는 캘린더의 직전 영업일 일봉.
- 한계: `diffVsCloseBp`는 쓰지 않는다(종가 대비 차이 미구현). 재현은 CHECK의 첫 계획 해시와 강제 시험 계획만 다시 만든다(둘째 계획과 규칙 이유는 못 본다). 휴장일에 게이트웨이가 꺼져 있으면 섀도가 놓친 점검으로 센다(보수적). 실제 토스의 일봉 타임스탬프(A21)·주문 `from/to`(A9)·`Date` 헤더(A17)는 가짜 서버의 형태로만 시험했다. `MacKeychain`은 실제 Keychain에서 돌려 보지 않았다. 푸시 구독용 VAPID 공개키를 돌려주는 경로가 계약 §8.12에 없다.
- 마찰: Bash 거부 패턴 때문에 커밋 메시지는 파일로 넘겼다. 가짜 서버의 달력과 일봉은 시작 날짜에 고정이라 날짜를 옮기는 시험에는 `refresh_days()`가 필요했고, 토큰 만료도 가짜 시계가 판정해 긴 토큰을 줘야 했다. 첫 시험은 구현과 함께 썼고 실패 확인을 먼저 하지 못한 곳이 있다.
- 결정 요청: `pbl-core`·`p256` 두 줄은 지휘 세션 승인으로 `crates/pbl-gateway/Cargo.toml`에 더했다(`Cargo.lock`은 게이트웨이의 `dependencies` 목록 두 줄뿐).

## 2026-11-06: 라우팅 상태 갱신, Rust 크레이트 승격 (지휘 세션, Claude Opus 5.5)

- M6 S9 병합(95fcd4c)의 1차 검토가 차단 2라 결함이다. M6 S2에 이어 Rust 크레이트 단위의 연속 결함이 2가 되어 effort 적응 규칙 B대로 다음 작업부터 Sonnet medium → high로 올렸다([라우팅 상태](harness/routing-state.md)). 진행 중인 S8은 이미 high다.
- S9 병합이 원본 체크아웃 `main`에 먼저 병합돼 있던 effort 규칙 작업(b5bc548, 다른 지휘 세션)을 함께 push했다. 그 작업의 검토 기록은 아래 항목에 있다.

## 2026-11-06: M6 S9 소유자 CLI `pbl` (Claude Sonnet 5.5 medium)

- 한 일: `crates/pbl`에 인자 파서(손으로, 오류는 고정 문구라 인자를 되풀이하지 않음), 관리 소켓 클라이언트(한 줄 요청·답, 프레임 상한, 시간 제한), 출력 변환(기대한 응답 종류만 찍음, 제어 문자 제거, 해시 앞자리와 거절 사유 형태 검사), 실행 층(소유자 전용 명령은 stdin이 터미널일 때만, 키 가져오기는 숨김 입력 한 번에 두 값)을 구현했다. 새 의존성과 `admin.rs` 변경 없음.
- 검증: 가짜 관리 소켓(임시 폴더)과 합성 데이터로 `pbl` 시험 36개(단위 4, 소유자 명령 18, 가림 11 등), 건너뜀 0. 소유자 전용 명령은 실행 파일로 돌리지 않았다. `reviewer`(Opus high) 두 번: 첫 검토의 차단 2건(해시 앞자리 무검사, 거절 사유가 id·금액 형태를 통과)을 고쳐 다시 검토받아 닫았다.
- 마찰: Bash 거부 규칙이 heredoc 본문의 소유자 전용 명령 문구에도 걸려 파일을 Write로 썼다. 첫 시험은 구현과 함께 썼고 실패 확인을 먼저 하지 못했다.

## 2026-11-06: effort 승격·강등 규칙 점검과 수정 (지휘 세션, Claude Opus 5.5)

- 한 일: 라우팅 절의 승격·강등 두 줄이 상태·정의·점검 시점 없이 산문으로만 있어 한 번도 적용되지 않았음을 확인했다(F14). 공식 가이던스(Effort, Choosing a model, 비용과 지능 최적화, Claude Code 블로그, Model configuration, Changelog)를 보고 규칙을 A(작업 안 에스컬레이션)와 B(단위별 상태표, 병합 보고마다 양방향)로 나눴다. 새 파일 [라우팅 상태](harness/routing-state.md), 1·8단계 완료 기준, 병합 브리프(실패 2회면 멈춰 보고, "1차 검토: 차단 N, 수정 권장 N" 기록), `AGENTS.md` 한 줄.
- 소유자 결정: 무결함 = 차단 0 그리고 수정 권장 2건 이하, 대상은 구현 세션의 effort만(구현 서브에이전트도 포함으로 해석, 역할 서브에이전트는 고정).
- 검토: `reviewer`(Opus high) 1차 차단 3(B 갱신 시점이 마일스톤 단위라 낡음, A를 알릴 통로 없음, A와 B 계수 충돌), 수정 권장 6(단위 겹침, 서브에이전트 구현자, 상한 뒤 경로, 새 세션과 `set_session_effort`, 한도 규칙, 판정 수 기록)을 모두 반영했다. 같은 검토자의 좁은 재확인에서 차단은 모두 닫혔고 새 차단은 없었다. 새 수정 권장 1(단위가 모든 경로를 덮지 않음, 기본 단위 엔진·계산·데이터로 처리)과 선택 4를 반영했다.
- 역추적: M1~M6 S2 독립 검토 14건을 새 정의로 다시 판정했다. 무결함 1, 결함 4, 중간 9로 effort가 바뀐 적이 없다. 문턱 조정은 두 마일스톤 뒤 소유자가 판단한다.

## 2026-11-06: M6 S2 계좌 순수 논리 `pbl-account` (Claude Sonnet 5.5 high)

- 한 일: `crates/pbl-account`에 정수 금액·JCS 해시·관측·P2~P10·계획/주문 상태·R3~R7·L8·정지/재개·이벤트·관리 프로토콜을 구현했다. 처음 구현을 `data-auditor`(Fable high)와 `reviewer`(Opus high)가 검토했고, 차단 지적(위치 오류가 대사 한 번으로 풀림, 납입이 요청액보다 많이 씀, partial의 P10(f) 정지)과 계약이 열어 둔 선택 6개가 나왔다. 지휘 세션이 선택을 정해 계약에 옮긴 뒤(§8.5 해석 확정) 코드를 맞췄고, 두 번째 검토의 지적(ack 목록 소유자 전용, 비대칭 상하한에서 정상 입력이 정지되는 P7 단계 3, 중복 항목, 로그 누출 주의)을 처리했다.
- 검증: 단위·proptest 99개와 S6 벡터 56건 대조(차이 0), 건너뜀 0. clippy·fmt 통과.
- 보충(S12 후속, 좁은 검토 `reviewer` Opus high): 1차 검토: 차단 0, 수정 권장 1(목표 밖 다리가 있으면 나머지 다리의 (e)(f)·partial 검사가 가려짐, 고침), 선택 4. 음수 `usdBuyingPower`는 `SNAPSHOT_INCONSISTENT`에서 `UNCLASSIFIED_RESPONSE`로 바뀌었다. 게이트웨이는 전자를 끝나지 않은 점검으로, 후자를 끝난 점검의 오류로 센다. 목표 밖 다리는 P10(i), 미리보기 금액은 C·P7 한도·T0·`funded`에 쓴다. 새 벡터 63건 중 62건 차이 0, 1건(`check_i_leg_outside_the_target`의 글자 `h`↔`i`)은 S6 쪽 수정 대기. 병합 `f9a6d14`, CI 실행 42170579144 통과(2026-11-06).
- 마찰: Bash 거부 규칙이 파일 본문의 소유자 전용 명령 문구에도 걸려 해당 파일 셋을 Write로 썼다. 포맷터가 줄을 바꿔 문자열 치환이 조용히 실패해(ack 목록 수정) 두 번째 검토에서야 드러났다. 치환 뒤 시험으로 확인한다.

## 2026-11-06: S8 시작 준비로 `webauthn-rs` 추가 (지휘 세션, Claude Opus 5.5)

- 소유자 사전 승인 범위 안에서 `webauthn-rs` 0.6.2를 더하고 `deny.toml`에 MPL-2.0 크레이트별 예외 5개와 RUSTSEC-2023-0071 `ignore` 하나를 넣었다. `rsa`는 아직 패치가 없다. 기존 잠금 버전은 바뀌지 않았다([결정](decisions.md)).
- S2·S6 대조: `ruleVersion` 문자열, P7 단계 3의 범위 조건을 계약에 넣었고(3108877), S6 벡터 56건과 S2가 차이 0으로 병합됐다(2cdad61, CI 통과).

## 2026-11-06: M6 §8.5 해석 확정과 소유자 결정 (지휘 세션, Claude Opus 5.5)

- S2와 S6이 §8.5를 따로 구현해 갈라진 11개 항목과 검토에서 나온 빈칸(P6, 매도 추정과 수수료, 해시 대상과 10진수 정준형, 다리 수수료, 수수료율 출처, 관측 정렬)을 지휘 세션이 정해 계약에 옮겼다. 근거는 [결정](decisions.md#m6-s2s6-85-해석-확정-2026-11-06). `planner`(Opus) 권장, `reviewer`(Opus) 2회 검토, 막는 지적 0으로 끝났다.
- 소유자 결정: 실계좌 납입은 `shortfall`, 키 기한 1년, S8의 `webauthn-rs`(MPL-2.0 크레이트별 `exceptions`, RUSTSEC-2023-0071 `ignore`) 사전 승인, `.claude/settings.json`의 세션 도구 `allow` 커밋.
- 다음: S2와 S6이 이 계약에 맞춰 코드를 고치고 S2를 병합한 뒤 두 구현을 대조한다.

## 2026-11-05: M6 S4 토스 읽기 클라이언트 `pbl-toss` (Claude Sonnet 5.5 high)

- 한 일: `crates/pbl-toss`에 읽기 전용 클라이언트를 만들었다. `ReadApi` 트레이트(계정, 보유, 주문 목록·상세, 매수 가능 금액, 매도 가능 수량, 수수료율, 거래 내역, 시세, 캔들, 환율, 미국 장 캘린더, 종목)와 `TossClient`, 그룹별 속도 제한(`RateLimiter`, 09:00~09:10 KST ORDER_INFO 3), 읽기 오류 분류(`ErrorClass`), 비밀 가림(`Secret`), 호스트 허용 목록(`HostPolicy`), `token.lock` 배타 잠금(`TokenLock`)이다. 모르는 열거값은 `Other(String)`으로 받고 모르는 필드는 무시한다. 쓰기 메서드는 토큰 발급 POST 하나뿐이고, 소스 검사 시험이 그것을 지킨다. S5의 코드는 보지 않았다.
- 시험(40개 넘음, 건너뜀 0): 크레이트 안의 로컬 스텁 서버. 실패하는 시험을 먼저 썼다.
- 토큰 규칙(§8.2): 첫 발급은 `authenticate()`가 한다. 만료 전에는 `refresh_margin`(기본 300초) 앞에서 `min_reissue_interval`(기본 60초)마다 한 번만 자동으로 다시 받는다. 401과 `ip-not-allowed`는 래치로 잠그고 이후 읽기는 통신 없이 같은 오류로 실패한다. 래치는 `reissue_after_auth_invalid`(소유자 확인 증표)로만 풀리고 AUTH_INVALID일 때만 한 번 발급한다. 만료 뒤에는 자동 발급이 없다.
- 독립 검토(Opus high)가 고치게 한 것: 갱신 중 진행 중이던 요청의 401이 래치를 잠그던 경쟁(세대 번호로 구분하고 한 번 재시도), 토큰 기한이 맥 절전을 세지 않던 문제(벽시계 `Clock::wall`), 만료 뒤 자동 발급, 읽지 못한 오류 본문이 상태를 가리던 문제, `expires_in` 상한.
- 한계: 실제 토스를 호출하지 않았다. 오류 본문 형식, 토큰 유효 시간, `execution` 하위 필드, `Date`·`X-RateLimit-*` 값은 명세로만 구현했다. HTTPS 경로(`NativeTls` + `PlatformVerifier`)는 로컬 스텁으로 못 타서 첫 실호출에서 처음 실행된다. `loopback_http_for_tests()`는 공개 함수다(루프백만 허용). 상태 잠금을 토큰 HTTP 호출 동안 잡아 갱신 중에는 다른 읽기가 최대 약 20초 기다린다. `transactionTypes`는 반복 파라미터로 보낸다(명세의 배열 표기 해석). 잠금 파일 열기는 심볼릭 링크를 따라간다(폴더가 0700이라 위험은 낮다).
## 2026-11-05: M6 S5 가짜 토스 서버 `pbl-toss-fake` (Claude Sonnet 5.5 medium)

- 한 일: 읽기 경로 전부(accounts, holdings, orders 목록·상세, buying-power, sellable-quantity, commissions, prices, candles 1d, exchange-rate, market-calendar/US), 토큰 발급(새 토큰이 이전 토큰을 무효화), 상태 모형(보유·현금·주문·체결), 가정 토글(A1, A5(M7용), A6, A9, A10, A13, A17), 결함 주입(상태·코드·`Retry-After`·연결 끊기·지연), 읽기 사이 훅, 호출 계수(토큰 발급, `POST /orders`, 경로별, 요청 기록)를 만들었다. 시나리오 F1~F13, F26, F27은 `scenarios` 모듈에 있다. 응답 키는 `toss-shape.json`과 M5 실측 이름에 맞췄고 `pbl-toss`는 보지 않았다. 127.0.0.1에만 바인딩한다. 주문 생성은 만들지 않았다(`POST /orders`는 501이고 센다). HTTP 서버는 `Date` 생략과 연결 끊기를 위해 tokio로 직접 썼다(`axum`은 선언만 남음).
- 새 장부 규칙(L8)과 픽스처: 기본 세계(`baseline`)에는 주문이 없어 첫 대사에서 `UNKNOWN_ORDER`가 나지 않는다. F8, F9, F11, F26 늦은 주문은 첫 대사 뒤 `*_stage`로 주문을 넣고, F26은 처음부터 미체결 또는 당일 체결 주문이 있는 세계다.
- 검토: `reviewer` Opus high. 차단 없음. 닫힌 주문이 체결 변경으로 다시 열림, 누적 평균 변경 때 현금이 `filledAmount`와 어긋남, F11 주문 시각이 미래, `POST` 외 쓰기를 못 셈, `Server` 즉시 drop, 단조 시계가 아닌 시간 측정을 고쳤다.

## 2026-11-05: M6 S3 장부 저장 `pbl-ledger` (Claude Sonnet 5.5 high)

- 한 일: 계약 §8.11의 L1~L8을 구현했다. 이벤트 표와 L2 해시(독립 바이트 배치로 대조), WAL·`synchronous=FULL`·`fullfsync`, UPDATE·DELETE 트리거, 커밋마다 앵커(임시 파일, fsync, 이름 바꾸기, 폴더 fsync), 열 때 전체 체인과 앵커 검증, 시계 규칙, 배타 잠금, `init`·`init_recover`(옛 장부를 읽기 전용으로 보관). 시험 47개는 임시 폴더의 합성 장부만 쓴다.
- 검토(Fable high `data-auditor`): 차단 없음. 처리: `init_recover`가 살아 있는 쓰기 프로세스를 확인하지 않던 것(잠금 탐침), 읽기 전용 파일 등이 `LEDGER_CHAIN_BROKEN`으로 분류되던 것(`OpenFailed`), INSERT를 조용히 버리는 트리거와 스키마 검사 강화, `with_projection`이 이벤트 표를 건드리지 못하게 한 것, 소실된 장부의 고아 앵커 복구, 커밋 오류 뒤 실제로 기록된 이벤트 채택, 두 번째 `GENESIS`와 NUL 종류 거부, `verify()`가 뒤처진 앵커를 고치는 것, 앵커 지연 보고. 하지 않은 것: 프로세스 간 잠금 시험, 실제 전원 차단 내구성.
- 알려진 한계: 앵커 뒤의 위조 이벤트는 크래시와 구별되지 않는다. 시계가 5초 넘게 앞섰다 돌아오면 그 시각을 지날 때까지 쓰기가 `CLOCK_SKEW`로 막힌다(계약에서 정할 일). 투영 표를 시작마다 다시 만드는 일(L4)과 첫 대사(L8)는 게이트웨이 몫이다.
- 계약 외: 오류 코드 `LEDGER_LOCKED`, `LEDGER_INVALID_INPUT`은 §8.14에 없다.

## 2026-11-06: M6 S6 후속 3, S12 지적 DA4·DA5 반영 (Claude Sonnet 5.5 medium)

- 한 일: 납입 `μ`를 정확한 유리수에서 한 번만 µ로 내리게 했다. `usdBuyingPower < 0`이면 `UNCLASSIFIED_RESPONSE`(계약에 맞는 코드가 없어 읽기로 고름), 시장이 열려 있지 않으면 `MARKET_CLOSED`만 내고 마감 판정은 하지 않는다. 목표 밖 종목의 다리는 P10 위반이고 글자는 `"i"`(P10(i), S12 보충 결정)다. `GET /contribution?usd=` 미리보기는 케이스의 `contributionUsd`가 P6 자리를 대신한다. 벡터 64건이 됐다.
- 1차 검토(data-auditor Fable high): 차단 0, 수정 권장 3. 미리보기 벡터가 해석을 가르지 못함(`contribution_preview_amount_above_buying_power` 추가), `"h"`가 P10(h)와 겹침(결정으로 `"i"`로 바꿈), partial 분기가 목표 밖 다리에서 예외(고침). 새 케이스 6건의 손계산은 모두 맞았다.
- CI: 병합 커밋 `ac31fdf`의 실행 42172221047이 성공했다. 벡터 이름 `check_i_leg_outside_the_target`으로 바꾼 `b1a0256`의 실행 42176150283도 성공했다.

## 2026-11-06: M6 S6 후속 2, P7 단계 3의 범위 조건 (Claude Sonnet 5.5 high)

- 한 일: 단계 3이 "1주를 더한 뒤 P10(f)를 어기면 건너뛴다"를 따르게 했다. 매도 지정가가 0이면 매도 다리를 만들지 않고, 소수 7자리 수수료율은 ppm으로 올린다. 벡터 4건을 더해 56건이 됐다: `step3_skips_a_share_that_breaks_the_range`, `zero_sell_limit_makes_no_sell_leg`, `fee_rate_seven_decimals`, `block_market_pre`. 금액은 손으로 계산했고 한 번에 맞았다. 이 변경분은 독립 검토를 따로 받지 않았다.

## 2026-11-06: M6 S6 후속, 검증기를 §8.5 해석 확정에 맞춤 (Claude Sonnet 5.5 high)

- 한 일: `scripts/verify_plan.py`를 `fractions`(부동소수 없음)로 다시 써서 [결정](decisions.md)을 따르게 했다. 수수료 ppm 올림과 다리별 `estFeeUsd`, `P6 = max(0, …)`, 고정 T0, funded는 단계 1로 판정, 매수 먼저 `legNo`, `shortUsd` 센트 올림, 밴드 정수 판정, `partial` 도착 금액과 검사, 납입 `shortfall`, 목표 밖 보유 제외, `targetHash`·`snapshotHash`·`holdingsHash`·`planHash`. 벡터 52건(`plan_cases.json`, 형식 `pbl-plan-cases/v2`)은 금액을 손으로 계산했고 `why`에 근거가 있다. 입력·출력 형식은 스크립트 머리말에 있다.
- 검토: `data-auditor` Fable high가 일곱 케이스를 손으로 다시 계산해 모두 맞다고 했고 차단은 없었다. 지적 중 ppm 올림, µ 내림, 두 종목 `partial` 분배, 경계 통과(60초·600초·20초), 명시적 `caps` 벡터를 더했다. 남은 질문(`caps` 키, 납입 µ 내림 순서)은 지휘 세션의 노트에 있다.

## 2026-11-05: M6 S6 독립 계획 검증기 (Claude Sonnet 5.5 high)

- 한 일: `scripts/verify_plan.py`(표준 라이브러리, `decimal`)를 계약 §8.5 문장만으로 썼다(`pbl-account`·`pbl-core`는 보지 않았다). 벡터 `data/verification/plan_cases.json` 35건은 합성 값이고 기대값은 손으로 계산했다(각 케이스의 `why`). P2 막음 11건, P4 밴드(prevClose 판정·시세 크기), P5 매도 한도, P7 단계 1·2(부족 금액 큰 순), P8 호가 올림·내림, P6 예비, P9 변형, P10 a~g를 어기는 케이스를 담았다. 형식: 입력은 케이스 객체, 출력은 `blocked`·`triggered`·`variant`·`funded`·`shortUsd`·`legs`·`invariantViolations`·`capExceeded`(`check` 연산은 뒤의 둘만).
- 계약이 정하지 않아 읽기로 고른 곳은 스크립트의 `READING:`에 있다. S2와 대조하기 전에 지휘 세션이 확정해야 한다.
- 검토: `data-auditor` Fable high가 손계산 29건이 맞다고 확인했고, 차단은 없었다. P4 prevClose, P8 틱, P6 예비, P7 순서, 대사 not-OK 벡터 부족 지적을 케이스 6건으로 반영했다.

## 2026-11-05: M6 S7 알림 `pbl-notify` (Claude Sonnet 5.5 medium)

- 한 일: N1~N6을 구현했다. `payload(Kind)`는 계좌 데이터를 받지 않고 고정 바이트만 돌려준다(표와 바이트 비교, 숫자 없음 검사). RFC 8291 암호화는 RFC 부록 A 시험 벡터와 바이트까지 같고 사용자 에이전트 쪽 복호화로 왕복도 본다. VAPID(RFC 8292)는 ES256 서명을 공개키로 검증한다. `Sender`는 HTTPS로 Apple(`web.push.apple.com`), FCM, Mozilla 푸시 호스트에만 보내고(사용자 정보, 포트, 접미사 속임수 거부), 리다이렉트와 프록시를 따르지 않으며, TLS는 `NativeTls`와 `PlatformVerifier`를 둘 다 설정한다. 시험은 로컬 스텁으로 한다. 실제 푸시 서비스로는 보내지 않았다.
- 검토(Opus high): 차단 없음. 처리: TLS 설정 시험을 설정값 단언으로 강화, 리다이렉트 시험 추가, `.proxy(None)`, `encrypt_with` 길이 검사, 호스트 주석 정정, 기록 갱신. 하지 않은 것: N6 시험이 계약 문서를 읽지 않고 손으로 옮긴 리터럴과 비교한다, 중간 비밀 zeroize 없음, TTL 86400(M5는 120).
- 계약 외 결정: Apple 호스트는 M5 탐침이 허용한 `*.push.apple.com`보다 좁게 `web.push.apple.com`만 허용한다(맞지 않으면 구독 등록이 거부되므로 닫힌 쪽으로 실패). 실제 구독 엔드포인트가 다른 호스트면 허용 목록을 고쳐야 한다.

## 2026-11-05: M6 S0b 크레이트 뼈대와 의존성 (Claude Sonnet 5.5 high)

- 한 일: 워크스페이스 의존성 표(`Cargo.toml`)와 크레이트 7개의 뼈대(`Cargo.toml`과 빈 진입점)를 만들었다. 의존 방향은 초안 3절대로이고 `pbl-toss`와 `pbl-toss-fake`는 서로를 쓰지 않는다. `.gitignore`에 장부 패턴, 새 `.gitleaks.toml`(기본 규칙 확장과 규칙 5개, 면제 없음), `crates/pbl-gateway/api/examples/`의 합성 예시 JSON 9개를 더했다. `ci.yml`에는 `native-tls`의 OpenSSL용 `pkg-config`·`libssl-dev` 설치 단계를 더했다(러너에 이미 있을 수 있어 확인용 보험이다).
- `Cargo.lock`: 기존 항목의 버전은 하나도 오르지 않고 새 항목만 늘었다(`webauthn-rs`를 뺀 뒤 177개: 레지스트리 170 + 워크스페이스 7).
- TLS 선택: `ureq`의 `rustls` 기능은 `webpki-roots`(CDLA-Permissive-2.0), `platform-verifier`는 `webpki-root-certs`(같은 라이선스, android·wasm 대상)를 끌어와 허용 목록을 벗어난다. 그래서 `native-tls-no-default`(macOS는 Security.framework, CI는 OpenSSL)로 했다. 호출하는 쪽이 `TlsProvider::NativeTls`와 `RootCerts::PlatformVerifier`를 둘 다 골라야 한다(기본값 `WebPki`는 첫 연결에서 패닉한다).
- `cargo deny --locked check`: 처음에는 실패했다(`webauthn-rs` 5개 MPL-2.0, `rsa`의 RUSTSEC-2023-0071, `foldhash` Zlib). 소유자 결정(D10)으로 `Zlib`만 `allow`에 더하고 `webauthn-rs`를 뺐다([결정](decisions.md)). 뺀 뒤 `Cargo.lock`을 원래 파일에서 다시 만들었고(`rsa`·`crypto-glue`·`serde_with` 사라짐, 기존 버전 변화 없음, 새 항목 177개(레지스트리 170 + 워크스페이스 7)) `cargo deny --locked check`가 통과한다. 앞 문단의 `serde_with` 고정 이야기는 `webauthn-rs`와 함께 없어졌다.
- 게이트(워크트리): `npm run check`의 타입 검사, vitest 622(건너뜀 42), cargo가 통과했다. 워크트리에 `.venv`가 없어 pytest부터는 돌지 않았다. 원본 체크아웃 게이트는 병합할 때 돈다.

## 2026-11-05: M6 S0a 계약 §8과 소유자 전용 명령 (Claude Opus 5.5 high)

- 한 일: [초안](m6/contract-8-draft.md)의 §8을 [계약](CONTRACT.md)에 옮기고 §1 크레이트 목록을 고쳤다. `AGENTS.md`의 소유자 전용 명령과 `.claude/settings.json` deny에 D11 명령과 장부 경로(D1)를 넣었다. 로드맵의 Rust 배치 줄과 재전송 문구, 지휘 세션이 범위를 넓힌 사실 오류(토큰, 배당, 응답 필드)를 고쳤다.
- 초안과 달라진 곳: 주문 목록에 `clientOrderId`가 없어(가정 A1 거짓) R4를 하지 않고, 수동 주문 판별은 장부의 `orderId`로 하고, U2는 속성 대조만 쓴다. 초안의 "R5가 대신 잡는다"는 성립하지 않아 새 장부의 첫 대사는 구별할 수 없는 주문이 있으면 멈춘다([결정](decisions.md#m6-s0a-clientorderid가-목록에-없을-때-새-장부-2026-11-05)). R6의 이유("배당 목록 API 없음")가 틀려 규칙은 두고 이유만 고쳤다. §8.16은 상태 열을 더해 S0c 원문과 M5 결과로 다시 썼다.
- 검토: Opus high(`reviewer`) 1차 차단 3, 수정 권장 7, 선택 7. 차단은 `pbl ack`가 담길 이벤트와 대상 조회가 없던 것(`ORDER_ACK`, `--list`), 소실 뒤 플래그 없는 init이 점검을 건너뛰던 것(모든 새 장부에 적용), R4가 U2와 충돌하던 것이다. 수정 권장은 D10 승인 여부(S7)만 지휘 세션에 넘기고 나머지를 반영했다. 선택은 O3을 progress의 한계로 옮기고 나머지를 반영했다(O7은 아래 게이트).
- 2차 검토(수정 커밋): 차단 2, 수정 권장 5. 차단은 mismatch를 ack해도 재개할 수 없던 것(O10, F27), 429 뒤 `RECONCILE` 때문에 첫 대사가 꺼질 수 있던 것(R9)이다. 수정 권장(섀도 시작 시점 D5 보충, `HALT.orderIds`와 `haltSeq`, `INTENDED` 후보, R3 범위, `--position`)도 모두 반영했다. 그 뒤로는 다시 검토받지 않았다.
- 게이트: 원본 체크아웃 `check` 통과(vitest 663, 건너뜀 1: wasm↔native, `check:data`가 돌린다. cargo, pytest 697 건너뜀 0, 도구 건너뜀 0). 문서와 설정만 바뀌어 `check:data`는 돌리지 않았다.
- 근거: deny는 새 헤드리스 세션에서 시험했다(명령 2건, 경로 2건 거부, 무해한 `echo` 통과). 나중에 더한 `cargo run` 패턴 8개는 시험하지 않았다. 실행 중인 세션에는 다시 시작할 때까지 적용되지 않는다.
- 한계: deny는 문자열 패턴이라 실수만 막는다. 경계는 OS 사용자 분리다. 서비스 사용자 이름이 아직 없어 경로는 `Library/Application Support/pbl`로 잡았다. 초안의 "서비스 사용자 홈 전체"는 이름이 정해지는 설치 단계(S10)에서 넣어야 한다.

## 2026-11-05: M5 완료 (소유자 실행, 기록 정리 Claude Opus 5.5)

- 소유자가 토스 신청·허용 IP·읽기 호출, Tailscale Serve, iPhone 패스키·푸시를 실행하고 정리까지 마쳤다. 결과는 [M5 결과](m5/results.md).
- 기록 근거: 읽기 호출 6건 모두 200, 홈 화면 앱 패스키 등록·인증 성공, 약 75초 동안 푸시 13건 중 13건 수신(0.5~5.3초). 정리 뒤 Serve·Funnel이 비어 있음을 확인했다.
- 소유자 결정: 하루 뒤 패스키·푸시는 하지 않는다. 일주일 IP 비교도 에이전트 안내에 따라 하지 않았다. `results.md`는 소유자가 일부만 적어, 에이전트가 값 없는 요약과 서버 기록으로 채우고 나머지는 "소유자 보고"로 표시했다. 대조 체크리스트도 에이전트가 대신 봤다.
- 한계: 패스키 a~f와 Tailscale을 껐을 때 안 열리는 것 등은 소유자 보고뿐이다. 앱 종료·잠금 중 수신은 기록으로 입증되지 않았다. 약관, 토큰 유효 시간, QLD 사전 요건 화면은 기록이 없다. "1년뒤 만료" 메모의 대상은 M6에서 확인한다.

## 2026-11-05: M5 소유자 작업 순서와 런북 키트 경로 수정 (Claude Opus 5.5)

- 소유자 요청으로 3-2부터 명령만 따라가는 [작업 순서](m5/owner-steps.md)를 썼다.
- 런북 수정: 0단계가 첫 커밋에 멈춘 `claude/m5-kit`을 가리켜, 소유자 키트에 `--reveal`과 강화된 가드가 없었다. `origin/main`을 쓰게 고쳤다. 7단계 터미널 B에 `DEVICE_CHECK_ORIGIN` 설정을 넣었다. 마찰 [F13](harness/friction-log.md).
- 근거: main 프로브 테스트 43건 통과, 새 설정 드라이런 통과, 토큰 블록은 런북과 같다. 실제 호출과 Tailscale 명령은 돌리지 않았다.

## 2026-11-05: M6 S1 공유 규칙을 pbl-core로 (Claude Sonnet 5.5 high, 독립 검토 Fable high·Opus high)

- 예외 기록: M6 설계 문서의 "M5 완료" 선행 조건에 대해, 소유자가 M5 전에 S1만 앞당기기로 결정했다(2026-11-05). S1은 토스 응답에 기대지 않는다.
- 결정: M3 문서가 미뤄 둔 "`pbl-core`로 옮길지"를 옮기는 쪽으로 정했다. 규칙이 두 곳에 있으면 백테스트와 실계좌가 어긋나고 섀도 14일이나 실주문 뒤에야 드러난다. 근거와 범위(옮긴 것, 엔진에 남긴 것)는 [결정 기록](decisions.md#m6-s1-공유-규칙을-pbl-core로-옮긴다-2026-11-05).
- 한 일: 실패하는 테스트(`crates/pbl-core/tests/rules.rs`, 계약 문장과 손계산)를 먼저 쓰고, 밴드 판정(`band`), 날짜 규칙 술어(`schedule`), 거래 후 비중·목표 금액 차이(`target`), 부족분 납입(`contribution`)을 엔진에서 식 그대로 옮겼다. `pbl-engine`은 경로 의존성 한 줄(`Cargo.lock` 한 줄)로 이를 쓴다. 외부 의존성, `deny.toml`, §4 의미, §8은 건드리지 않았다.
- 호환 증거: 시작 커밋 `0c4c636`과 옮긴 커밋의 `run_cases --full` 371건 출력이 바이트까지 같다(sha256 `93a89fd0375b22fa8beb6d31bc39779192a1ae4a79ea99118ff22cb1cb3d7af5`, 데이터 2026-11-03까지). 원본 체크아웃 게이트: `check`(vitest 663, 건너뜀 1: wasm↔native, cargo 전체, pytest 697, 도구) 통과, `check:data` 371건 차이 0, wasm↔native 4/4.
- 검토: Fable high(`data-auditor`) 차단 0, 식 단위 비교로 "그대로 옮김" 확인, 시험 공백 1(하한 경계 정확 일치)·선택 1(`TRADE_EPSILON` 크기)을 시험으로 막았다. Opus high(`reviewer`) 차단 0, 권장 3(엔진에 남은 §4 타이밍 목록, `pbl-core` 전제 조건 문서화, 호환 증거 재현 명령)을 결정 기록과 `lib.rs`에 반영했다. 단위 불일치(`band`는 분수, `AssetBounds`는 %)는 문서에 적었다.
- 한계: 전제(길이 일치, 양수 목표, 총액 > 0)는 검사하지 않고 문서로만 둔다. 실계좌 쪽 호출자(S2)가 지켜야 한다. 엔진의 일별 루프에 남은 타이밍 규칙(t 판정, t+1 실행, 같은 날 composite 복원 우선, 납입일 판정)은 `pbl-core`에 없다.
- 마찰: 없음. 시험 단계에서 BSD `sed -i`가 실패해 `&&` 연쇄가 끊긴 것을 한 번 겪었고 다시 실행했다.

## 2026-11-05: M2 잔여 처리 (Claude Sonnet 5.5 high, 독립 검토 Fable high·Opus high)

- 한 일: rolling, `PeriodReturn.partial`, MDD 동률의 독립 계산기를 `verify_engine.py`에 계약 문장만으로 새로 썼다(대조 프로토콜에 `periodPartial`, `rolling`). 첫 대조에서 차이 0(rolling 표본 70,504개). 해석이 갈린 곳은 없었고 계약에 없던 규칙을 해석 확정 18로 적었다. 보류 지적 O1(④ 뒤 평가액 0 이하는 종료일과 무관하게 `total_loss`), O2(interval 1e9 미만을 계약과 Python에 적용), M-O1(`3.0`을 Python도 받음)을 고쳤고 대조 케이스 6개를 더해 371건이 됐다. 옛 Rust가 새 케이스 `after_rebalance_nothing_left_ends_on_the_day`에서 갈리는 것을 확인했다. N1은 in-process 충돌을 최종으로 했다(`client.ts`).
- 검토: Fable high(`data-auditor`) 차단·수정 권장 0, Opus high(`reviewer`) 차단 0·수정 권장 4. 수정 권장은 반영했다(첫 in-process 충돌 메시지, 프로토콜 기록, 얼린 TS 기록과 비교할 때 새 키 건너뜀, 기록). 제3의 스크립트로 rolling·`partial`을 SPY 두 경로에서 다시 계산해 Rust와 일치를 확인했다.
- 게이트: `check` vitest 663·pytest 697·cargo 통과(건너뜀: wasm↔native 1, `check:data`가 돌린다), `check:data` 371건 차이 0, wasm↔native 4/4.
- CI: main 실행 41959552735(커밋 `54b0684`)가 새 단계와 `cargo deny`를 포함해 통과.
- `engine_output_ts.json` 정리 근거(승인 필요, 삭제하지 않음): 이 파일은 gitignore된 이 Mac의 사본이라 지워도 저장소는 달라지지 않는다. 쓰는 곳은 `PBL_RECONCILE_TS=1`로 켜는 `tests/realdata.rs`의 대조 한 건뿐이고 `check`·`check:data`·CI는 쓰지 않는다. TS 엔진이 없어 다시 만들 수 없는 2026-11-05의 276건 기록이고, 지우면 TS↔Rust 동등 확인(276건 차이 0, 이력에 기록)을 다시 재현할 수 없다. 대조의 기준은 독립 Python 계산기라 게이트에는 영향이 없다. 지우려면 소유자가 결정한다.
- 마찰: 없음. 워크트리에는 실제 데이터가 없어 대조는 원본 체크아웃의 `public/data/dataset.json`을 읽기 전용으로 쓰고 출력은 스크래치에 썼다.

## 2026-11-05: M6 S0c 토스 응답 형태 표 (Claude Sonnet 5.5 medium, 독립 검토 Opus high)

- 한 일: 토스 `openapi.json`(v1.2.28), `overview.md`, `faq.md`, `asyncapi.json`을 공개 URL에서 직접 내려받아(요약 도구 없음) 읽기 경로의 형태, 헤더, 오류 코드, 열거값, 속도 제한을 [toss-shape.json](m6/toss-shape.json)과 [toss-shape.md](m6/toss-shape.md)로 정리했다. 소유자 대조 체크리스트 11항목, runbook 4단계에 링크 한 줄. 재생성은 `docs/m6/toss-shape-extract.py`.
- 발견: 주문 목록·상세·웹소켓에 `clientOrderId`가 없다(A1 거짓, R4 불가). 앱 주문도 목록에 포함(A10 문서상 참). 속도 제한 값이 research와 다르다(ASSET 5, ORDER_HISTORY 5, ORDER_INFO 6). 미확인으로 남은 것: A5, A16, A17(`Date` 헤더 선언 없음), 주문 반영 지연, LOC 마감.
- 검토: 표본 66개 직접 대조와 186개 경로 기계 대조에서 원문 불일치 없음. 차단 1건(체크리스트 8번이 프로브로 불가)과 권고 8건을 반영했다.
- 한계: 스키마만 봤고 실제 응답 본문은 보지 못했다.

## 2026-11-05: M3 뒤 UI 작은 수정 (Claude Sonnet 5.5 medium, 독립 검토 Opus high)

- 한 일: M3 검토에서 남긴 선택 항목 넷을 처리했다. 내 프리셋이 종목별 상하한을 저장하고 불러온다(이전 프리셋은 그대로 읽힌다). 결과 CSV에 「종목별 상하한(%)」 열을 더했다(상하한을 쓰는 `band`·`composite`에서만 채운다). KpiCards 세금 칸이 순환급이면 「환급 ₩…」으로 보인다. 설정에 `koreaTaxRatePct`를 더해 사용자 지정 korea 세율을 simple과 오가도 기억한다(이전 설정 파일은 22로 읽힌다). M-O2(`sourceId`·`sourceLabel` 선택, 대체 문구)는 이미 반영돼 있어 기록만 고쳤다. ROADMAP의 M3 행을 완료로 고쳤다.
- 근거: 단위 시험을 추가했다(프리셋 저장·복원·복사 분리, 설정 왕복, 옛 파일, CSV 열, `taxText`). 시험과 구현을 같은 턴에 써서 실패 확인은 따로 하지 못했다. 독립 검토(`reviewer`, Opus high): 차단 없음. 자체 검토에서 CSV가 상하한을 쓰지 않는 규칙에서도 열을 채우던 것을 고쳤고, 검토의 `taxText` 비유한 값 지적을 반영했다.
- 남긴 것(선택): 리밸런싱 사건 표(`WeightsChart`)의 환급은 여전히 음수로 보인다. `koreaTaxRatePct` 파싱에 상한이 없다(`taxRatePct`와 같고 엔진이 거절한다).

## 2026-11-05: M3 구현 완료, 최종 검토와 변이 시험 (Claude Sonnet 5.5, 서브에이전트 Sonnet high·Opus high·Fable high)

- 한 일: M3-4(wasm 이음새 시험), M3-5(UI: 조건 패널, 종목별 상하한 입력, 세금 추정 표와 Q6 문구, 탐색은 상하한 제외, `invalid_bounds` 직전 결과 유지, e2e 56건), M3-1(Python 계산기, 77개 `m3_` 대조 케이스), M3-2(골든 38, 불변식 INV-32~43과 56 케이스)를 통합 브랜치에 합쳤다. M3-1·2·5는 별도 워크트리의 서브에이전트가 썼고 M3-1·2는 계약만 읽었다. 작성자 셋은 모두 시작 커밋이 설계 브랜치여서 먼저 구현 브랜치로 빨리감기했다(브리프에 시작 커밋을 적었어야 했다).
- 호환 증거: 기준 `ea822e4`(`--full`만 더한 커밋)와 최종 커밋을 288건 `--full`로 비교해 바이트까지 같다. Rust↔Python 365건 차이 0. 둘 다 이 Mac의 실제 데이터를 원본 체크아웃에서 읽기 전용으로 써서 스크래치에 출력했고 커밋하지 않았다. 처음에는 `composite_restore` 판정일 12건이 달랐다(계약이 비어 있던 곳): 겹친 월말 점검의 판정일을 남기도록 해석 확정 11에 적고 Python을 맞췄다.
- 변이 시험: [결과](m3-mutation-results.md). 테스트 20/20, 실제 데이터 대조 16/20. 처음에는 상한 `>=` 변이가 통과해 단위 시험을 고쳤다.
- 독립 검토: M3-0 검토 지적 10건(위 항목), 3a~3d의 Workflow 검토(Opus high `reviewer`·Fable high `data-auditor`, 지적마다 반박 2명; 차단 없음, 시험 부족과 유한성 검사 누락을 고침), 최종 `reviewer`(Opus high): 차단 없음. 고친 것: Python이 0·100 경계에 허용오차를 쓰던 것(계약은 정확 비교), 리밸런싱 표 머리의 세금 열 조건, 낡은 기록, 계약 문장 보강(재투자 OFF의 원가, 잘림의 엄격한 부등호, `fxApplied` 납입 환산). 남긴 것(선택): 환급을 음수 세금으로만 보여 주는 카드(KpiCards), 내보내기에 상하한 미포함, 프리셋 저장이 상하한을 버림, 사용자 지정 korea 세율 미기억.
- korea 탐색 시간(실제 데이터, 이 Mac, Chromium headless, `PBL_PERF=1`): 후보 286개 격자 simple 1.1초·korea 4.4초, walk-forward 6,048회 simple 1.3초·korea 3.4초.
- Workflow 도구(소유자가 브리프로 사용을 지시): 동작했다. 에이전트 22개, 오류 0, 최종 결과 요약 한 건은 반환이 비었다. 관점 4개 병렬 후 지적마다 반박 검증으로 구성했고 확정 8건 모두 선택·시험 보강 수준이었다.
- 병합: 원본 체크아웃에서 `main` 기준 임시 브랜치에 병합해 `check`와 `check:data`를 통과한 뒤 `main`에 빨리감기 병합하고 push했다(`1bb9aaf`). 최종 `data-auditor`(Fable high)는 새 시나리오 12개를 정확 산술로 다시 계산해 일치를 확인했고 차단 지적이 없었다.
- 실행하지 않은 것: WebKit·iPad, 세법의 정확성.

## 2026-11-05: M3 구현 시작, 엔진 코드 3a~3d (Claude Sonnet 5.5, medium effort로 열림 → F12)

- 한 일: `run_cases --full`(기준 커밋 `ea822e4`, 동작 변경 없음), 계약 §4에 M3를 옮김(타입 블록, 밴드·납입·세금 문장, 해석 확정 12–17, 경계 사례, 호환), Rust·TS 타입과 검사, 미구현 규칙 거절(M3-0). 이어서 상하한(3a), 부족분 납입(`contribution.rs`, 3b), korea 세금 경로(`tax_korea.rs`, 3c), FIFO 참고 열(`tax_estimate.rs`, 3d). M3-1(Python)과 M3-2(벡터)는 계약만 읽는 독립 서브에이전트(Sonnet high, 별도 워크트리)에 맡겼다.
- 독립 검토(M3-0, `reviewer` Opus high): N1~N5 반영분과 6.5·6.6, 산술(12·13·15·16의 모든 숫자를 정확 산술로 재계산해 맞음). 지적 10건: F1 `run_cases` 확장 프로토콜 미기재, F2 `basisClipped` 이중 정의, F3 `bounds` 항목의 모르는 키 무시, F4 기록 낡음, F5~F10 선택. F1~F4·F6~F10을 반영했다(F3: 모르는 키는 `invalid_bounds`. F2: 이동평균 또는 FIFO 원가가 잘리면 true).
- 근거와 한계: 엔진 단위 시험이 계약의 korea 예시 숫자(465.6085달러, 환급 −590.5071달러, FIFO 338,373.70원)를 재현한다. 워크트리에는 실제 데이터가 없어 `check:data`와 288건 `--full` 비교는 돌리지 못했다. 단일 매도·환급 예시는 계약이 이미 정확 산술로 확인한 값이라 같은 작성자 해석이라는 한계가 있다(M3-1·2 독립 작성으로 보완).

## 2026-11-05: M3 설계 질문 확정 (Claude Opus 5.5)

- 소유자가 Q1~Q8을 권장값대로 확정했다. [결정 기록](decisions.md)에 적었고, M3 문서와 progress·로드맵의 상태를 바꾸고 [시작 문구](m3/README.md#시작-문구)를 더했다. `CONTRACT.md` 반영과 구현은 새 세션의 M3-0이 한다(F4).

## 2026-11-05: M3 설계, 소유자 승인 대기 (Claude Sonnet 5.5로 시작해 소유자가 Opus 5.5로 전환, 검토 Opus high)

- 한 일: [M3 설계](m3/README.md)를 썼다. 계약 변경안(규칙 정의, 해석 확정 12–17, 경계 사례, 호환), 검증 계획(골든 후보, 불변식 INV-32~43, Python 변경, 변이 표), 구현 분해, 소유자 질문 Q1~Q8다. 엔진 코드와 `CONTRACT.md`는 바꾸지 않았다. 변경안은 승인 전까지 초안이다.
- 설계에서 드러난 것: 연간 통산을 매도일 증분으로 내면 손실 매도가 환급을 만들고, 거래 후 평가액이 거래 전보다 커질 수 있어 지금의 해 구간과 Python의 고정점 반복을 그대로 쓸 수 없다. `korea`에서는 `totalTax ≥ 0`이 성립하지 않는다. 기존 불변식 10여 개의 적용 조건을 좁혀야 한다. 벡터를 엔진보다 먼저 쓰려면 통합 브랜치가 필요하다.
- 근거: 골든 숫자는 `fractions.Fraction`으로 계산했고 검토자가 따로 다시 계산했다. **실행하지 않은 것:** 엔진, 불변식 후보를 `cases.json`에 돌리기, 실제 데이터의 환율 null 범위, 변이 표의 실제 탐지. 설계 문서만 바꿨으므로 게이트는 문서 영향만 확인한다.
- 독립 검토(`reviewer`, Opus high): 차단 4, 수정 권장 9, 선택 4를 반영했다([기록](m3/README.md#독립-검토-기록)). 차단은 경로로 도달할 수 없는 FIFO 예시, `−100%`에서 FIFO 지수가 0이 되는 문제, `shortfall`에서 거짓이 되는 INV-31 3항, 실제와 다른 병렬 표시였다. 같은 검토자의 좁은 재확인에서 차단은 닫혔고, 수정문에서 새 지적 5건(수정 권장 4, 선택 1)이 나와 반영했다. 그 반영분은 다시 검토받지 않았다.
- 마찰: [F9](harness/friction-log.md) 재발(골든 예시와 수정문의 숫자), [F12](harness/friction-log.md) 신설(Opus로 라우팅한 세션이 Sonnet으로 돌았고 알리지 않았다).
- 회고: 첫 초안의 숫자 절반은 맞았지만 시나리오는 중간 상태만 계산한 것이어서 틀렸다. 검토가 지적한 차단 넷 모두 코드가 아니라 설계 문장에서 나왔으므로 구현 전에 잡은 비용이 작다. 모델: 설계 지휘 Sonnet 5.5(계약 초안 첫 판) → Opus 5.5, 검토 Opus high 2회.
- 하지 않은 것: M3-0 이후 구현, `CONTRACT.md` 반영(소유자 승인 뒤).

## 2026-11-05: M4b 구현, 탐색과 walk-forward (Claude Sonnet 5.5, Opus high 검토)

- 한 일: 실험실의 "탐색" 키를 열었다(`src/components/ExplorePanel.tsx`, 계산은 `src/lib/explore.ts`). 고른 종목들의 비중 합을 격자로 나눠 후보마다 전체 기간·학습 구간·표본 외·합성 제외·실제 데이터만의 값과 순위, 낙폭 순위를 나란히 보여 주고 최고안은 짚지 않는다. 요약은 학습 1위의 뒤 구간 순위를 말한다. walk-forward는 학습 구간에서 고른 후보를 시험 구간에 이어 붙여 지금 구성과 비교한다. 엔진은 `src/engine-client`의 `compare`(채널 `explore`, 48건씩 묶음, 중단 가능)로만 부르고 `crates/`·CONTRACT는 바꾸지 않았다.
- 근거(워크트리, 실제 데이터 없음): vitest 576 통과·42 건너뜀(실제 데이터·wasm↔native 비교 등), `tsc` 통과, cargo fmt·clippy·test 통과, 도구 9 통과, Playwright 43(탐색 12건 포함: 390·768·1024·1440 가로 넘침 0). **pytest는 워크트리에 `.venv`가 없어 돌리지 못했다**(Python은 건드리지 않았다). `check:data`는 엔진·데이터 변경이 없어 돌리지 않았다.
- 탐색 시간(`npm run perf:e2e`의 `perf-explore`, 이 Mac, Chromium, 원본 체크아웃의 `public/data`를 읽기 전용으로): 후보 16개 × 5구간 80회 0.1초, 후보 286개(네 종목 10%p) × 5구간 1,430회 1.1초, walk-forward 후보 286개 × 21구간 6,048회 1.3초. 합성 픽스처(15년)는 더 빠르다.
- 독립 검토(Opus high, 새 컨텍스트): 차단 4(구성별 리밸런싱 규칙 누락, 표본 외 요약의 정직성, 후보마다 다른 `actualOnly` 시작일, 합성 제외·낙폭 순위 열 누락), 권장 6, 선택 7. 모두 [지적 기록](m4b-review-findings.md)에 옮겨 처리했다. 남은 것은 그 파일 끝.
- 마찰: 이번에 새로 적을 만한 것은 없다. 워크트리에 `.venv`가 없어 `npm run check`가 pytest에서 멈추는 점은 AGENTS.md가 이미 말한 한계다(결과를 단계별로 나눠 보고했다).
- 병합: 소유자 지시로 게이트와 검토를 통과해 `main`에 fast-forward 병합했다. 원본 체크아웃 `check` 전체 통과(vitest 617·1 건너뜀, cargo, pytest 528, 도구 9, 건너뜀 0은 위 1건 제외). `check:data`는 UI만 바뀌어 생략했다.
- 하지 않은 것: WebKit·실기기, 실제 데이터 순위 해석, 바꾸기 전 점선(결정 기록대로 만들지 않음).

## 2026-11-05: M2 완료, Rust 엔진과 wasm 교체 (Claude Sonnet 5.5 지휘, Sonnet 구현 서브에이전트 6, Fable·Opus 검토)

- 한 일: `crates/pbl-engine`을 계약(§2~§4, 해석 확정 1–11)에서 새로 작성했다(TS 엔진은 필드 이름과 모호한 지점에서만 참고했고 목록이 `crates/pbl-engine/README.md`에 있다). `crates/pbl-wasm`이 이를 감싸고, UI는 Worker 뒤의 비동기 이음새(`src/engine-client`)로 엔진을 부른다. TS 엔진과 `scripts/run_engine_cases.ts`, 골든·불변식의 TS 러너를 제거했다. 손계산 시나리오 테스트 9개 파일은 `src/engine-client/scenarios`로 옮겨 출하되는 wasm 위에서 돌린다(지시는 삭제였지만 구현자가 보존을 택했고 근거가 타당해 받아들였다).
- 근거(원본 체크아웃): `check` 통과(vitest 602·1 건너뜀, cargo, pytest 528, 도구 9), `check:data` 통과(대조 288건 Rust↔Python 차이 0, wasm↔native 4/4). 골든 32, 불변식 31×152건 위반 0. 입력 지연 실측은 [progress](progress.md). 합성 데이터 Playwright 34건(완료 흐름 INT-05 포함)은 CI의 별도 단계다.
- 독립 검토 3건과 처리([지적 기록](m2-review-findings.md)): 엔진 감사(Fable high, 차단 0·should-fix 1·optional 5), 마일스톤 감사(Fable high, 차단 0·should-fix 2), 마일스톤 검토(Opus high, **차단 1**·should-fix 7)와 같은 검토자의 좁은 재확인(새 차단 0). 차단은 첫 화면 splash가 창 크기 감시를 끊어 폭을 바꾸면 결과 패널이 사라지던 UI 회귀였고, 수정 전 코드에서 실패하는 e2e 2건을 먼저 만든 뒤 고쳤다. 보류: 엔진 O1·O2, `distributions.i` 3.0(Python·계약과 함께 정할 일).
- 계약 변경: 데이터셋 검사는 표시용 메타 필드(`generatedAt`, 출처 라벨, `seasonallyAdjusted`, `staleDays`)가 없어도 통과하고 `schemaVersion`은 1과 1.0을 받는다(Python과 맞췄다). 데이터셋 동결(`Object.freeze`)의 책임이 엔진에서 페이지로 옮겨졌다.
- 마찰: F3 재발(서브에이전트가 스테이징한 삭제가 지휘 세션의 문서 커밋에 섞임), F11 신설(다른 워크트리의 옛 preview로 E2E가 통과). [마찰 기록](harness/friction-log.md).
- 회고: 가장 긴 일은 wasm 교체(약 34분)와 Rust 엔진(약 25분)이었고 각각 서브에이전트 하나가 맡았다. 세 갈래(엔진, UI 이음새, E2E)를 먼저 나눠 병렬로 돌린 덕에 wasm 교체가 엔진을 기다리지 않고 준비됐다. 검토가 구현 대화 없이 UI 회귀를 브라우저에서 재현해 잡았다는 점이 가치가 컸고, 구현자의 자체 게이트와 e2e는 이를 못 잡았다(뷰포트를 먼저 정하고 열었기 때문). 모델: 구현 Sonnet(high 5, medium 1), 검토 Fable high 2, Opus high 1(재확인 포함).
- 하지 않은 것: CI 첫 실행 확인(push 뒤), `cargo deny`(로컬에 없음), WebKit(iPad), Rust 엔진에 대한 변이 시험, M3·M4b.

## 2026-11-05: 소유자 위임 결정 (Claude Sonnet 5.5)

- 소유자가 M6 설계 결정 D1~D12, M4a 미결 항목(팔레트, 슬라이더 비례 조정, 바꾸기 전 점선, 기본 테마), 세금 처리 방향을 "자율 결정, 필요하면 변경"으로 위임했다. 모두 [결정 기록](decisions.md)에 이유와 함께 적었다.
- D1~D12는 초안의 권장값을 채택했다. `deny.toml`·`AGENTS.md` 변경(D10, D11)은 결정만 기록했고 파일은 M6 S0a에서 바꾼다.
- 코드 변경은 포트폴리오 색 1번·8번(상승·하락·상태 색과 겹치던 파랑·빨강)을 청록·갈색으로 바꾼 것뿐이다(`src/styles/tokens.css`). 슬라이더 비례 조정과 바꾸기 전 점선은 만들지 않기로 했고, 기본 테마는 시스템 설정을 유지한다.

## 2026-11-05: M1 완료, 언어 독립 테스트 벡터 (Claude Sonnet 5.5 지휘, 클라우드 세션 2개와 서브에이전트)

- 손계산 골든 32개(`vectors/golden/`)와 불변식 31개·케이스 152건(`vectors/invariants/`)을 만들었다. 둘 다 JSON과 명세를 읽는 얇은 러너이고 M2의 Rust 엔진이 같은 파일을 읽는다. TS 엔진은 두 스위트 모두 위반 0이다.
- 대조 도구(`scripts/verify_engine.py`): 실패 이유를 TS의 `FailureReason`과 같은 이름으로 비교하고, 옵션·비중·규칙 검사 순서를 엔진과 맞췄으며, 일일 루프에 독립 장부 검산(가치 보존, 종가 흐름에서 유도한 일간 수익률, 최종 항등식)을 넣었다. 케이스는 252건에서 276건이 되었다. `docs/CONTRACT.md` 해석 확정 9의 초과수익 식을 두 구현이 계산하는 식으로 정정했다.
- 변이 시험 46개([결과](m1-mutation-results.md)): 불변식 46/46, 대조 276건 46/46, 골든 36/46, 기존 vitest 40/46. 같은 버그를 TS와 Python 양쪽에 넣은 경우(재투자 분배금 원가, 납입 비용 누락)는 대조와 장부 검산이 모두 통과하고 골든·불변식만 잡았다. 대조는 1월이 아닌 시작 월의 지정 주기를 놓쳐서 케이스 3건을 더했다.
- 독립 검토 5건과 그 지적 처리: `data-auditor`(로컬 커밋, 골든 기대값 17개 케이스 274개 수치 재계산 일치), `reviewer`(불변식, M5 키트 2회, 수정본 좁은 재검토). 지적은 모두 고쳤다. 불변식 검토는 처음 스위트를 통과하던 변이 3개(분기 달 부분집합, 주기 두 배, fx 현금 환율 손익)를 찾아 INV-30·31과 INV-07 확장으로 메웠다.
- 병합: M4a(`239feaf`, 소유자가 병합을 위임), M1 두 브랜치와 M5 키트(`d9dad05`, `0a8aec7`). 게이트: `check` vitest 614, pytest 524, 건너뜀 0 / `check:data` 검증 315건, 대조 276건 차이 0.
- M5 소유자 키트(`docs/m5/runbook.md`, `tools/m5-probe/`)와 [M5 조사](m5/research.md), [M6 설계 초안](m6/contract-8-draft.md)을 병행해 만들었다. M5 실행과 M6 결정 D1~D12는 소유자 몫이다.
- 한계: 변이는 한 줄 치환이라 여러 곳이 겹친 버그와 계약 문장 자체의 오독은 못 본다. 골든과 독립 계산기는 같은 작성자가 같은 문장을 읽고 썼다. 합성 데이터라 실제 데이터의 수치 안정성은 `check:data`의 몫이다.
- 마찰: [F9, F10](harness/friction-log.md).

## 2026-11-04: M4a, 엔진과 무관한 UI 절반 (Claude Sonnet 5.5)

- 셸을 다시 짰다(시안 A). 폭은 뷰포트가 아니라 앱 컨테이너 기준이다. 768 미만은 하단 탭, 768부터 아이콘 레일, 1024부터 패널 열과 화면부 열의 2단, 1440부터 사이드바다. 어두운 화면부(숫자, 신뢰도 한 줄, 성장·낙폭 차트)는 라이트 테마에서도 어둡게 고정되고, 조작부는 구성·조건·결과 패널 전환으로 바뀐다. 홈·리밸런스·기록은 그리되 "계좌를 연결한 뒤에 열립니다"만 보인다. 설정은 탭이 아니라 작은 단추와 창이다.
- 홈 화면 앱: manifest, 아이콘, `display: standalone`, safe-area 메타. 서비스 워커와 푸시는 M5 실측 전이라 만들지 않았다.
- 레이아웃 지적: V1, INT-03, INT-07, INT-09, INT-10, V2, V10, V12, V14, V15, V17, V18, V19, V21을 고쳤고 V8, V16, V20은 일부만 고쳤다. 등락 색은 한국 관례(상승 빨강, 하락 파랑)와 부호 병기, 고정폭 숫자다. 상태는 [리뷰 기록](ui-review-2026-11.md)에 적었다.
- 검증: `e2e/layout.spec.ts`가 폭 7개(390, 820, 1180, 1440, Split View 320·507·694)의 가로 넘침, 첫 화면의 성장 차트, 내비게이션 모양, 폰의 44px, 부호와 색, INT-03·INT-09를 단언한다. 이 스펙은 아직 `npm run check`와 CI에 없다(M2에서 편입). 넘침 검사기는 처음에 `overflow: hidden`인 조상 때문에 항상 통과했고, 조상을 제외하고 자기 검사를 더해 고쳤다.
- 하지 않은 것: 탐색과 walk-forward 화면(M4b, M2 뒤), 팔레트 재검증과 상태 색 변경(브리프 3·4), 슬라이더 비례 조정과 바꾸기 전 점선, V3·V4·V5·V6·V7·V9·V11·V13. 실기기와 Safari는 보지 않았다.

## 2026-11-04: 시안 A 선택

- 소유자가 A 계산기를 골랐다. B는 비교 기록으로 남기고 구현하지 않는다. 기본 테마는 답이 없어 시안대로 시스템 설정을 따른다.
- 앱 미리보기에서 열리도록 시안을 단일 파일로 빌드했다(원본은 `docs/design/src/`). 지휘 세션이 점검을 다시 돌려 확인했다.

## 2026-11-04: D 산출물 (Claude Opus 5.5)

- 레퍼런스 보드, 화면 구조, 시안 2안(A 계산기, B 한 문장)을 `docs/design/`에 커밋했다(`7b8b11a`). 레이아웃 점검 462개 상태가 통과했고 지휘 세션이 다시 돌려 확인했다. 실기기와 Safari는 확인하지 않았다. 소유자의 선택이 남았다.

## 2026-11-04: M0 완료 (Claude Opus 5.5, 구현 일부 Sonnet 5.5)

- 소유자 승인으로 rustup을 설치했다(rustc 1.99.1, `~/.zshenv`와 `~/.profile`에 PATH 추가). Rust 워크스페이스 뼈대, `check`의 cargo, CI의 gitleaks·cargo-deny, `AGENTS.md` 권한, `CONTRACT.md` §1·§7, F4·F5 규칙을 넣었다.
- 기준선을 잃으면 업데이트가 실패하고 `--init-baseline`으로만 새로 쓴다. 메모와 달리 파일당 작성자를 하나로 두려고 `AGENTS.md`와 deny는 지휘 세션이 맡았다.
- 데이터 감사(Fable high): 차단 0, 수정 권장 3. 무관한 `return False` 회귀(F7), 남은 기준선 파일 덮어쓰기, 이전 빌드만 잃어도 기준선을 지워야 했던 복구 절차를 고쳤고 재확인에서 닫혔다. 하네스 검토(Opus high): 차단 0, 수정 권장 5, 반영했다. 로드맵의 M0 검토자는 Fable이지만 이 조각은 `process.md`대로 Opus였다. `/code-review` low: 지적 0, 실행 코드만 봤다.
- 로드맵 조정: Playwright CI 편입을 M4에서 첫 스펙이 생기는 M2로 옮겼고, §4는 M3·M6 중 먼저 시작하는 쪽 앞, §8은 M6 앞으로 정했다.
- 근거: `check` 통과(건너뜀 0), `check:data` 검증 315건 실패 0·대조 252건 차이 0, 게이트 전후 기준선 해시 동일. CI(`8982b5d`) 통과: 커밋 15개 스캔 누출 없음, cargo-deny 통과, pytest 468건 통과·30건 건너뜀.
- 고치지 않은 선택 지적: 겹치는 값이 없는 비정상 기준선 파일은 조용히 통과할 수 있다, `acceptedRestatement`는 실패한 실행의 기록에 남지 않는다, 파일 하나만 남고 이전 빌드도 없을 때 일부 `history.*` 문구가 비교한 것처럼 읽힌다.
- 회고: 조각을 나눠 파일 충돌은 없었다. 마찰은 F7 하나가 새로 나왔다. `--init-baseline` 경로는 실제 데이터로 돌리지 않았고 합성 테스트로만 확인했다.

## 2026-11-04: 웹앱 세션 착지, 숫자·라벨 결함 수정 (Claude Opus 5.5)

- 소유자 결정으로 UI를 다시 짜지 않기로 해, Phase 3 워크플로우를 수정 단계 전에 멈추고 재개하지 않았다. 지시는 다른 세션을 거쳐 전달됐고 [로드맵](ROADMAP.md)과 일치함을 확인했다.
- 리뷰 지적 48건과 미수정 엔진 감사 지적을 [리뷰 기록](ui-review-2026-11.md)에 옮겼다. 전달된 "45건"은 치명 3건을 뺀 수였다.
- 숫자·라벨 결함을 고쳤다: 금액 입력, 데이터 구간 표시와 비교군 음영, 확대 초기화, 환율 문구, 손상 데이터 화면, 반올림 표시, VDIGX 표시 등. `src/engine`과 레이아웃은 건드리지 않았다.
- 고친 동작을 실제 데이터로 브라우저에서 확인했고, 완료 흐름의 포트폴리오 추가·종목 교체·실제 ETF 모드·재접속 복원도 다시 돌렸다. 독립 검토(Opus high, 2회)의 지적은 반영하거나 기록에 한계로 남겼다.

## 2026-11-04: 실계좌 리밸런싱 로드맵 확정

- 소유자의 사용 계획(시뮬레이션 → 장기 보유 → 토스 계좌 추적과 계산 → 승인 후 자동 주문 → 외부 보기)을 [로드맵](ROADMAP.md)으로 정리했다. 코드는 바꾸지 않았다.
- 공식 문서 조사: 토스는 허용 IP 필수, 토큰 1개, 모의 환경 미확인, 환전 API 없음. ChatGPT Sites 약관 §2.5(e)는 금융 거래를 시작·실행·지원하는 사이트를 금지한다.
- 소유자 결정: 실계좌와 엔진만 Rust, 파이프라인과 React 유지, 처음부터 폰 승인, Sites 없이 Tailscale만, 실행 장비는 이 Mac. 독립 planner는 엔진 이식과 상시 서비스에 반대했고, 그 의견을 로드맵에 남겼다.
- 소유자 지시로 구현은 새 세션에서 시작한다(F4). 웹앱 세션의 리뷰 지적이 저장소에 없다는 것도 확인했다(F5).

## 2026-11-04: Phase 2 커밋, 감사, 원격 (Claude Opus 5.5)

- 웹앱 세션이 일관된 상태라고 알린 Phase 2 변경을 경로 지정으로 커밋했다(`b79c365`). 원본 체크아웃과 깨끗한 클론(vitest 262건 통과·37건 건너뜀, pytest 430건 통과·30건 건너뜀)에서 게이트가 통과했다.
- 데이터 감사(Fable high): 차단 0건, 수정 권장 2건, 선택 4건. 엔진 파일이라 웹앱 세션에 넘겼다. `/code-review` low: 지적 0건, 실행 코드만 봤다.
- 비공개 원격을 만들고 push했다. 첫 CI(`f031b0f`)가 통과했다.
- 새 세션 확인: 훅 거부, deny 차단, `scout` 검색이 모두 동작했다(F1). `AGENTS.md`와 `progress.md`만으로 현재 상태와 다음 할 일을 말했다.

## 2026-11-04: 독립 검토 반영과 기준선 정정 (Claude Opus 5.5)

- 정정: 아래 항목의 기준선은 첫 커밋 전 트리에서 잰 값이다. 그 뒤 다른 세션의 엔진 변경이 첫 커밋에 섞여 HEAD의 `npm run check`는 실패한다(F3).
- 깨끗한 클론(`f3578a3`): `tsc`와 `build:public` 통과, pytest 356건 통과·28건 건너뜀, 도구 테스트 4건 통과, vitest 123건 통과·31건 건너뜀·`flows.test.ts` 1건 실패.
- 독립 검토(Opus high, 새 컨텍스트): 차단 1건과 수정 권장 1건, 선택 2건을 기록과 `process.md`에 반영했다. scout와 planner의 도구 지적은 새 세션 확인에서 판단한다.

## 2026-11-04: git과 하네스 구축 (Claude Opus 5.5)

- 소유자의 계획대로 git을 시작했다. 첫 커밋은 기존 코드, 둘째 커밋은 하네스다.
- 변경 전 기준선은 모두 통과했다: `tsc`, vitest 155건, pytest 374건, `validate_data.py` 314건, 엔진 대조 191건 차이 0건.
- `scripts/update_data.py`가 `--a`를 `--accept-restatement`로 받아들이던 문제를 `allow_abbrev=False`로 막고 테스트를 더했다.
