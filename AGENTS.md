# Portfolio Backtest Lab

우선순위는 데이터 신뢰성, 계산 정확성, UI, 부가 기능 순이다. 문서와 보고는 한국어, 코드·주석·커밋은 영어로 쓴다.
이어받을 때는 [현재 상태](docs/progress.md), 계산·데이터·게이트웨이의 규칙은 [구현 계약](docs/CONTRACT.md),
검사·병합·워크트리는 [프로세스](docs/harness/process.md), 명령은 [README](README.md)를 본다.
명세와 이슈는 [GitHub Issues](docs/agents/issue-tracker.md)에 둔다.

되돌릴 수 있는 로컬 작업, 검사, 커밋, 작업 브랜치 push는 묻지 않는다. 관련 없는 작업과 검증된 결과를 보존한다.

## 검사와 병합

- `develop`에서 브랜치를 자르고 [`ops/land.sh`](docs/harness/process.md#구현-세션의-병합)로 병합한다. 데이터·엔진 변경이 아니면
  [GitHub에서](docs/harness/ci.md#github에서-병합) 병합해도 된다(스위치가 켜져 있을 때). 다른 길은 없다. 바꾼 경로에 필요한 검사를 돌리고,
  데이터·엔진 변경이면 원본 체크아웃의 `check:data`까지 통과해야 `develop`에 push한다.
- 티켓이 여럿이면 병합하기 전에 [함께 병합할지](docs/harness/process.md#함께-병합할지-정하기) 정한다. 잃는 것이 얻는 것보다 적으면 함께 병합한다(권장).
- 워크트리에는 실제 데이터가 없어 관련 시험을 조용히 건너뛰고도 통과한다. 데이터·엔진 변경의 근거로 쓰지 않고, 건너뛴 수를 보고한다.
- 데이터·엔진·계산·게이트웨이·장부·주문·키 경로와 가드·훅 변경은 독립 검토를 받는다. 앞의 일곱은 `data-auditor`가 본다.
- `scripts/update_data.py --incremental`·`--full`은 필요할 때 원본 체크아웃에서만 돌린다.
- `main`은 소유자가 설치를 마친 릴리스 태그로만 fast-forward한다. force push와 이력 재작성은 하지 않는다.

## 권한

Orca 세션은 권한 확인과 샌드박스 없이 돈다. 아래 항목 앞에서는 스스로 멈춘다. 거부를 우회하지 않고, 가드를 통과한 것을 허락으로 보지 않는다.

**승인 필요:**
- 레지스트리의 검토·면제 항목(`reviewed*`, `externalCheckWaiver`, `*Exceptions`) 추가, 분배 정정(`distributionCorrections`)의 추가·변경
- 의존성·비밀값 검사의 면제(`deny.toml`의 `ignore`·`exceptions`, `.gitleaksignore`, `#gitleaks:allow`) 추가
- `data/` 아래 파일 삭제
- 일간 시계열과 원본(`data/raw`, `data/normalized`, `public/data`), 계좌·장부 데이터(잔고, 주문, 체결, 장부 DB),
  인생 계획(전망 탭의 입력, `life-plan.json`, `pbl-life-plan*.json`)의 커밋이나 외부 전송
- 공개 배포, 저장소 공개 전환, 결제, 새 계정, 전역 설정과 다른 프로젝트 변경

소유자 tailnet 기기로의 전달(Tailscale Serve)은 외부 전송이 아니다. Funnel은 쓰지 않는다.

**소유자만 실행:** `--accept-restatement`, `--init-baseline`, `pbl resume`, `pbl ack`, `pbl resolve`, `pbl key import`,
`pbl passkey enroll`, `pbl passkey revoke`, `pbl ledger init`, (M7) `pbl arm`. 함수 직접 호출처럼 같은 효과를 내는 다른 경로도 금지다.
근거와 명령을 정리해 주고, 소유자 명령과 `sudo`는 [별도 Terminal.app 창](docs/m6/runbook.md#먼저-읽는다)에서 실행하고 `sudo -k`로 끝내게 한다.

**에이전트가 하지 않는 일:** 실주문, 주문 무장, 키 등록·열람·취급, 소유자 대신 로그인. 프로세스는 자기가 시작한 PID만 `kill <pid>`로 멈춘다(`pkill`·`killall` 금지).

이 경계는 스킬보다 우선한다.
