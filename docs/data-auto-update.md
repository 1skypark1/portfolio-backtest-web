# 데이터 자동 업데이트

매일 아침 8시(시스템 시간대, KST 기준)에 원본 체크아웃에서 `update_data.py --incremental`을 도는 launchd 사용자 작업이다. 시장 탭이 최신이려면 업데이트가 매일 돌아야 해서 만들었다([#1](https://github.com/1skypark1/portfolio-backtest-web/issues/1)). 소유자의 일반 사용자 계정에서만 설치한다. M6 게이트웨이(서비스 사용자 `pblsvc`의 LaunchAgent, [런북](m6/runbook.md))와는 라벨, 파일, 사용자가 모두 따로다.

## 무엇이 설치되나

| 항목 | 값 |
|---|---|
| 라벨 | `local.pbl.update` |
| 정의 | `~/Library/LaunchAgents/local.pbl.update.plist` (템플릿 [`ops/pbl-update.plist.tmpl`](../ops/pbl-update.plist.tmpl)) |
| 실행 | 원본 체크아웃의 `.venv/bin/python scripts/update_data.py --incremental`, [`ops/auto-update-run.sh`](../ops/auto-update-run.sh)를 거쳐 돈다 |
| 시각 | 매일 08:00(시스템 시계). 잠든 사이 놓친 실행은 깨어날 때 돈다. 꺼져 있던 때의 실행은 건너뛴다(다음 증분이 따라잡는다) |
| 왜 매일 08:00 | 미국 금요일 장은 한국 토요일 새벽에 끝나므로 토요일 실행이 금요일 종가를 받는다. 비트코인은 UTC 하루로 끊어 주말에도 값이 있다. 겨울(뉴욕 표준시)에는 금·은·달러인덱스 선물이 07:30 KST에야 끝난 장으로 잡혀 07:00 실행은 하루씩 늦었다. 새 값이 없는 날의 실행은 미국 휴일과 같은 정상 경로다 |
| 로그 | `~/Library/Logs/pbl/update.log` (append, 실행마다 `START`와 `OK`·`FAILED exit=N` 줄) |

실패하면 시장 탭 위에 한 줄로 나온다(#175). 실행이 끝날 때 결과와 시각을 원본 체크아웃의 `public/data/update-status.json`에 쓰고 화면이 그것을 읽는다([CONTRACT §9.5](CONTRACT.md)). 이유는 로그에만 있다. 작업을 다시 설치할 필요는 없다.

설치 때 업데이트를 바로 돌리지 않는다(`RunAtLoad` 없음). 실패해도 되풀이해서 다시 돌리지 않는다(`KeepAlive` 없음).

겹침 방지: `update_data.py`가 `data/.update.lock`을 잡는다([CONTRACT §1](CONTRACT.md)). 다른 업데이트(수동 실행 포함)가 살아 있으면 새 실행은 데이터를 건드리지 않고 `업데이트 시작하지 않음 … 다른 업데이트가 실행 중`을 남기고 exit 1로 끝난다. 이 줄과 `FAILED exit=1`이 로그에 남는다. launchd도 아직 도는 같은 작업을 다시 시작하지 않는다. 죽은 프로세스가 남긴 잠금은 다음 실행이 넘겨받는다.

설치 스크립트는 git 워크트리를 거부한다(워크트리에는 기준선이 없어 업데이트가 매번 실패한다). `.venv`, `scripts/update_data.py`, `ops/auto-update-run.sh`가 없어도 거부한다. 기준선(`data/normalized`)이 없으면 경고한다.

## 설치 점검표 (#11)

소유자가 터미널에서 직접 한다. 10분이면 끝난다. 각 단계의 자세한 설명은 아래 절에 있다.

1. 원본 체크아웃으로 간다. 워크트리에서는 설치 스크립트가 거부한다.
   ```bash
   cd ~/Projects/portfolio-backtest-web && git status -sb
   ```
   첫 줄이 `## develop...origin/develop`이면 된다. 설치된 게이트웨이는 `/usr/local/lib/pbl`의 설치본으로 돌기 때문에 이 체크아웃과 무관하다.
2. 계획만 본다(dry run, 아무것도 쓰지 않는다).
   ```bash
   ops/install-auto-update.sh
   ```
   확인할 것: 라벨 `local.pbl.update`, plist 경로가 `~/Library/LaunchAgents/`, 실행 경로가 이 체크아웃의 `.venv`, 시각이 매일 08:00, 시간대 경고가 없다.
3. 맞으면 설치한다.
   ```bash
   ops/install-auto-update.sh --apply
   ```
4. 등록됐는지 본다. `state`와 `last exit code` 줄이 보이면 된다.
   ```bash
   launchctl print gui/$(id -u)/local.pbl.update | head -20
   ```
5. (선택) 아침을 기다리지 않고 한 번 돌려 본다. 원본 체크아웃을 `check:data`가 쓰고 있지 않을 때(`ops/original-checkout.sh status`가 `free`) 한다. 1~3분 뒤 로그 끝에 `OK exit=0`이 있으면 된다.
   ```bash
   launchctl kickstart gui/$(id -u)/local.pbl.update
   ```
   ```bash
   tail -n 30 ~/Library/Logs/pbl/update.log
   ```
6. 다음 날 아침에 로그에 그날 08시의 `START`와 `OK exit=0`이 있는지, 시장 탭의 기준일이 갱신됐는지 본다.
7. 결과를 [#11](https://github.com/1skypark1/portfolio-backtest-web/issues/11)에 댓글로 남기고 닫는다. 로그 몇 줄을 붙여 주면 지휘 세션이 대신 정리할 수 있다.

`FAILED exit=N`이 나오면 그 바로 위 줄이 원인이다. 데이터는 그대로다. `--accept-restatement`가 필요하다는 내용이면 소유자가 판단한다. 그 밖의 실패는 로그를 지휘 세션에 보여 준다. 되돌리려면 `ops/uninstall-auto-update.sh --apply`를 실행한다.

## FRED API 키 (소유자 한 번)

FRED의 키 없는 `fredgraph.csv` 주소는 이 Mac의 Python이 연결하면 시간 초과가 나서([F28](harness/friction-log.md)) 업데이트는 FRED 공식 API(`api.stlouisfed.org/fred/series/observations`)를 쓴다. 키가 없으면 어댑터가 예전 `fredgraph.csv` 경로로 돌아간다(테스트는 키 없이 그 경로를 쓴다).

1. https://fredaccount.stlouisfed.org/apikeys 에서 무료 키를 만든다.
2. 터미널에서 Keychain에 넣는다. 값은 프롬프트로 받으므로 셸 기록에 남지 않는다.

```bash
security add-generic-password -s pbl-fred-api -a "$USER" -w
```

어댑터는 `$FRED_API_KEY`가 있으면 그것을, 없으면 macOS Keychain의 `pbl-fred-api` 항목을 어댑터 안에서만 읽는다. 키는 출력, 로그, `source_log`, 실행 보고서, 오류 메시지에 남지 않는다(기록되는 주소에서 `api_key`를 뺀다). 항목이 있는지는 값을 읽지 않고 이렇게 본다.

```bash
security find-generic-password -s pbl-fred-api
```

launchd 작업(`local.pbl.update`)은 소유자의 일반 사용자 계정으로 돌므로 그 사용자의 로그인 Keychain을 읽는다. 처음 읽을 때 Keychain이 접근 허용을 물으면(화면이 잠겨 있으면 물을 수 없어 키를 못 읽는다) "항상 허용"을 고른다. 키를 못 읽으면 조용히 키 없는 경로로 돌아가 시간 초과가 날 수 있으니, 업데이트 로그에 FRED 실패가 보이면 먼저 이 항목을 확인한다. 키를 바꿀 때는 같은 명령에 `-U`를 더한다.

## 설치

소유자 티켓([#11](https://github.com/1skypark1/portfolio-backtest-web/issues/11))에서 설치한다. 아래 `ops/` 명령은 모두 원본 체크아웃(`~/Projects/portfolio-backtest-web`) 폴더에서 돌린다. 기본이 dry run이라 먼저 계획만 보인다.

```bash
ops/install-auto-update.sh
```

계획이 맞으면 `--apply`로 설치한다. plist를 쓰고 로그 폴더를 만들고 `launchctl bootout`(있으면) 뒤 `bootstrap`한다. 다시 실행해도 같은 상태로 수렴한다.

```bash
ops/install-auto-update.sh --apply
```

시스템 시간대가 KST가 아니면 경고가 나온다(08:00이 시스템 시계를 따르기 때문이다).

## 확인

```bash
launchctl print gui/$(id -u)/local.pbl.update | head -20
```

```bash
tail -n 30 ~/Library/Logs/pbl/update.log
```

```bash
launchctl kickstart gui/$(id -u)/local.pbl.update
```

세 번째 줄은 시각을 기다리지 않고 지금 한 번 돌린다(선택). 정상이면 로그에 `START … --incremental`, 업데이트 출력, `OK exit=0`이 이어진다. 실패하면 원인 줄 바로 뒤에 `FAILED exit=N`이 있고, 기존 데이터는 그대로다([CONTRACT §1](CONTRACT.md)의 원자적 승격). 일지(`data/.promote_journal.json`)가 남은 채 실패하면 다음 실행이 먼저 복구한다.

로그는 하루 몇 줄씩 쌓이는 일반 텍스트다. 커지면 지워도 된다(`: > ~/Library/Logs/pbl/update.log`).

## 제거

```bash
ops/uninstall-auto-update.sh --apply
```

launchd에서 내리고 plist만 지운다. 로그와 `data/`는 건드리지 않는다. `--apply` 없이 돌리면 지울 것만 보인다.

## 한계

- 첫 실행은 소유자가 직접 확인한다. launchd가 실제로 등록되고 08:00에 도는지는 설치 다음 날에야 알 수 있고, 이 저장소의 테스트는 launchctl을 대역으로 쓴다.
- 증분 업데이트가 `--accept-restatement`가 필요한 변경(과거 수익률 변경, 분배 감소 등)을 만나면 실패하고 데이터는 그대로다. 에이전트도 이 스케줄도 승인하지 않는다. 로그의 원인을 보고 소유자가 판단한다.
- launchd가 작업을 아예 시작하지 못하면(실행 파일이 없거나 체크아웃을 옮긴 경우) 오류는 `update.log`가 아니라 시스템 로그에 남는다. 아침에 로그에 새 `START`가 없으면 `launchctl print gui/$(id -u)/local.pbl.update`의 `last exit code`를 본다.
- 사용자 로그인 세션이 없으면 사용자 LaunchAgent가 돌지 않는다. 로그아웃 상태의 Mac에서는 돌지 않는다.
