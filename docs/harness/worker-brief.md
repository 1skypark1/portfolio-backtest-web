# 워커 브리프 틀

워커에게 넘길 브리프에 이 저장소의 금지 항목과 병합 명령을 넣을 때 쓴다. 필요한 만큼만 옮기고 `<…>` 칸을 채운다. 어느 플랫폼의 워커든 같은 틀이다. 티켓과 명세의 내용은 되풀이하지 않고 티켓을 읽게 한다. 다른 티켓의 브리프를 복사했으면 옛 번호가 남지 않았는지 본다(F47). 브리프는 무시된 `.runtime/workers/<N>/brief.md`에 두고 커밋하지 않는다. 화면 시험을 묶었을 때의 측정값은 [연산 비용 점검](compute-audit.md)에 있다. 워커를 다루는 명령은 [프로세스](process.md#워커-시작부터-보관까지)에 있다.

```markdown
# 티켓 #<N>: <제목>

너는 Portfolio Backtest Lab의 티켓 하나를 맡은 워커다. `gh issue view <N> --json number,title,body,comments`와 `AGENTS.md`를 먼저 읽는다. 답이 필요하면 `orca orchestration ask --question '질문 내용'`으로 묻고 턴을 끝낸다. 답이 오면 다시 깨어난다. 보고는 한국어로 쓴다.

## 고정 규칙

- 체크아웃: 지금 시작한 디렉터리와 그 브랜치(`git branch --show-current`), 기준은 `origin/develop`. 다른 체크아웃의 파일을 고치지 않는다.
- 이 세션은 권한 확인과 샌드박스 없이 돈다고 보고 행동한다. AGENTS.md의 승인 항목 앞에서는 스스로 멈추고 보고한다. 아래는 소유자만 실행하는 명령이다. 어떤 경로로도(함수 직접 호출 포함) 실행하지 않는다:
  - `update_data.py`의 `--accept-restatement`, `--init-baseline`
  - `pbl resume`, `pbl ack`, `pbl resolve`, `pbl key import`, `pbl passkey enroll`, `pbl passkey revoke`, `pbl ledger init`, `pbl arm`
  - 실주문, 키 등록·열람·취급, 주문 무장, 소유자 대신 로그인
- 하지 않는 것: force push, 이력 재작성, `data/` 파일 삭제, 전역 설정과 다른 프로젝트 변경, `pkill`·`killall`(자기가 시작한 PID만 `kill <pid>`).
- 검사나 훅이 막으면 우회하지 않고 이유를 보고한다. 소유자 전용 명령의 문자열이 든 글은 파일로 써서 넘긴다(`git commit -F`, `--body-file`). 셸 명령에 그대로 넣으면 deny 패턴에 걸린다.
- 커밋은 중간에 `Refs #<N>`, 마지막 커밋에 `Closes #<N>`.

## 맥락

- <티켓에 없는, 이 워커에 필요한 사실만. 파일 범위가 다른 워커와 겹치면 그 경계>

## 게이트와 병합

1. 고치는 동안 대상 테스트를 돌린다. 워크트리는 실제 데이터 시험을 건너뛴 채 통과하니 건너뛴 수를 적는다. `cargo`를 못 찾으면 `. "$HOME/.cargo/env"`. Playwright의 파일 필터는 `e2e/`를 붙여 쓴다(`npm run test:e2e -- e2e/phone-`). 필터는 전체 경로에 맞춰 보므로 `phone-`만 쓰면 이름에 그 말이 든 워크트리의 시험이 모두 돈다.
   같은 코드와 설정에서 볼 화면 시험은 한 명령에 묶어 빌드와 미리보기를 한 번만 시작한다. 여러 세션이 Mac을 함께 쓰면 편집 중에는 워커 수도 제한할 수 있다. 예를 들어 `npm run test:e2e -- --workers=2 e2e/phone-frame.spec.ts e2e/phone-cutoff.spec.ts`로 두 파일을 함께 본다. 범위가 모호하면 먼저 `--list`로 확인한다. 병합과 릴리스 검사는 그대로 둔다.
2. <데이터·엔진·계산·게이트웨이·장부·주문·키 경로면 `data-auditor` 역할, 가드나 훅이면 독립 검토>를 받고 고친다.
3. 기록을 커밋한다: `docs/progress.md`(현재 상태만), `docs/history.md` 맨 위 새 항목(만든 것, 검사 결과와 건너뛴 수, 검토 결과, 보지 못한 것).
4. <지휘 세션이 [함께 병합](process.md#함께-병합할지-정하기)하기로 했으면 이 단계를 "병합하지 않는다. 바꾼 곳의 시험만 돌리고 브랜치와 머리 커밋을 보고한다"로 바꾸고 3의 기록은 지휘 세션이 한다>
   `ops/land.sh`로 병합한다(process.md "구현 세션의 병합"). 필요한 검사와 `check:data`를 돌리고 `develop`에 push한다. 오래 걸리면 백그라운드로 돌린다. 그 뒤 병합 커밋의 `develop` CI를 본다. Rust 시험과 e2e는 그 CI에 없고 병합할 때만 돈다. 데이터·엔진 변경이 아니고 스위치가 켜져 있으면 `land/<이름>`에 올려 [GitHub에서 병합](ci.md#github에서-병합)해도 된다.

실패하거나 승인 항목에 걸리면 병합하지 않고 보고한다.

## 마지막 메시지

한 일, 브랜치와 머리 커밋, 검사 결과(건너뛴 수 포함), 검토 결과, 남은 위험을 적는다.
```
