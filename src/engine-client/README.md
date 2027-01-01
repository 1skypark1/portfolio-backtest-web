# engine-client: 엔진 경계

UI는 백테스트 엔진을 이 폴더의 `EngineApi`로만 부른다. 엔진은 Rust(`crates/pbl-engine`)를 `crates/pbl-wasm`이 감싼 WASM이고, 어댑터는 `wasmEngine.ts` 하나다. 결과 타입의 집은 `src/engine/types.ts`이다(TS 엔진은 M2에서 지웠고 이 파일만 남았다). `EngineApi`를 거치지 않는 wasm 호출은 둘뿐이다: 데이터셋만 받는 데이터셋 검사(`validateDataset`)와, 데이터셋도 계획도 받지 않는 나눠 센 탐색의 마무리(`finishSearch`). 아래 "wasm 경계"를 본다.

## 구성

| 파일 | 역할 |
|---|---|
| `types.ts` | `EngineApi`, 메시지 프로토콜(`ToWorker`/`FromWorker`), `Transport`, `CompareJob`, `RunOutcome`/`CompareOutcome` |
| `wasm.ts` | wasm 모듈 초기화(`loadWasm()`, 스레드당 한 번). 브라우저와 Worker는 Vite가 번들한 `.wasm`을 받고, vitest는 `src/test-support/wasmSetup.ts`가 바이트로 먼저 올려 둔다 |
| `wasmEngine.ts` | `EngineApi` 어댑터. 데이터셋을 JSON 문자열로 한 번 올리고, 비교 한 번을 메타데이터 JSON과 일별 시계열 `Float64Array`(목록은 Rust의 `DAILY_SERIES`)로 받아 `CompareResult`로 조립한다 |
| `host.ts` | 엔진 쪽 코드. 데이터셋을 들고 있다가 `run` 요청 하나를 `runComparison` 전체(환산, 예측 빗나감 재실행, 실패 이름 붙이기)로, `compare` 요청을 날 비교 여러 건으로 답한다. `Worker`를 모른다 |
| `worker.ts` | Worker 진입점. `host`를 postMessage에 연결한다. 엔진을 고르는 줄은 여기 한 곳이다 |
| `workerTransport.ts` | `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })` |
| `inProcess.ts` | 같은 `host`를 호출 스레드에서 돌리는 전송(wasm 엔진도 그 스레드에서 돈다). vitest(Worker 없음)와 워커를 못 띄우는 환경의 대체 |
| `client.ts` | 메인 스레드 쪽. 번호 붙은 요청, 오래된 응답 버리기, 오류 노출, 시간 초과 |
| `transfer.ts` | 결과의 `Float64Array` 버퍼를 복사 없이 넘길 목록을 만든다 |
| `ownClient.ts` | Worker가 있으면 전용 Worker, 없으면 인-프로세스 전송을 쓰는 `EngineClient`를 만든다 |
| `index.ts` | 앱이 쓰는 공유 클라이언트(`getEngineClient`, 전망의 `getForecastClient`)와 `search.ts`의 입구를 내보낸다 |
| `search.ts` | 은퇴 나이 탐색과 그 워커. 화면은 데이터셋·계획·옵션을 주고 답(`ok`·`stale`·`failure`)의 약속과 `cancel`을 받는다(`searchRetirementAges`). 워커 수, 나눠 세기, 채널, 중단, `forget`은 여기 안에 있다. 시나리오 비교에는 첫 탐색 워커를 `searchWorkerForecasts`로만 내준다 |
| `scenarios/` | 손으로 계산한 시나리오 테스트(밴드, 달력, 비용, 현금흐름, 선행 편향, 지표, 모드, 회귀, 실제 데이터). TS 엔진 때 쓰던 것을 엔진 호출만 wasm으로 바꿔 그대로 돌린다(`src/test-support/engine.ts`). 실제 배포물(wasm)과 JSON·시계열 경계까지 함께 검증한다 |

UI 쪽은 `src/state/backtestSession.ts`(React 밖 상태), `backtestView.ts`(화면이 읽는 `BacktestView`), `useBacktest.ts`(얇은 훅), 비중 탐색 패널(`components/ExplorePanel.tsx`, 채널 `explore`), 신뢰도 패널의 SCHD 민감도(`lib/reliability.ts`의 `computeSensitivity`, 채널 `sensitivity`), 전망의 `features/forecast/forecastSession.ts`(React 밖 세션: 첫 결과, 그 뒤의 은퇴 나이 탐색, 첫 결과 뒤의 비교 숫자와 탐색 뒤의 비교 나이, 답마다 상태 하나), `useForecastAnswers.ts`(세션에 화면의 입력을 넘기고 세 답을 읽는 얇은 훅)이다.

## wasm 경계

```
데이터셋     JSON 문자열 1회. Engine.load가 PreparedDataset으로 검사하고 쥔다. 실패하면 invalid_dataset 한국어 메시지로 던진다
              -> wasmEngine은 그 메시지를 기억하고, 이후 compare는 모든 포트폴리오를 invalid_dataset 실패로 답한다(TS 엔진과 같은 동작)
비교          portfolios JSON + options JSON -> Comparison(Rust 쪽에 남음)
              Comparison.meta()       JSON: start, end, dates(한 번만), results(시계열 뺀 메타), failures, warnings
              Comparison.series(i, k) value, twr, drawdown, dailyReturns, weights, cashWeight를 Float64Array로 복사해 줌
              Comparison.free()       wasmEngine이 읽고 나서 바로 해제
탐색 마무리  searchShard 결과 배열 JSON -> finishSearch -> { main, lowered } JSON (데이터셋·계획 없음)
```

- 시계열은 wasm 메모리의 뷰가 아니다. wasm-bindgen이 `Vec<f64>`를 JS가 소유한 새 `Float64Array`로 복사해 주므로 `transferResults: true`이고, 워커는 결과를 postMessage로 넘길 때 버퍼를 옮긴다(복사 없음). 결과를 옮긴 뒤에도 다음 계산은 멀쩡하다(`wasmEngine.test.ts`).
- `dates` 배열은 한 비교의 결과들이 같은 배열을 공유한다(structured clone도 공유를 지킨다).
- NaN·무한대는 JSON에서 `null`이 되고, 엔진은 그것을 `invalid_options`·`invalid_weights`로 거절한다. 옵션 모양이 틀리면(날짜 자리에 숫자 등) 예외가 아니라 `invalid_options` 실패다. 포트폴리오 목록을 읽지 못할 때만 예외다.
- 데이터셋 검사는 한 곳이다: Rust의 `PreparedDataset`. 페이지는 `src/data/datasetCheck.ts`의 `datasetShapeError`(비동기)로 같은 검사를 불러, 통과한 데이터셋을 깊은 동결한다. 워커는 값의 사본을 쥐고 있으므로, 동결하지 않으면 객체를 고쳐도 엔진이 조용히 옛 값으로 계산하기 때문이다. 이 검사는 메인 스레드에서도 wasm을 한 번 올리며(데이터가 도착한 뒤에만, 공개 빌드의 "데이터 없음" 화면에서는 올리지 않는다), 그 선형 메모리는 페이지가 닫힐 때까지 남는다.
- 은퇴 나이 탐색을 나눠 세면(`search.ts`의 `searchSharded`) 조각의 합산, 기준 비교, 95% 구간은 Rust의 `finishSearch`가 한다. 워커가 아니라 페이지 스레드에서 부른다(이미 올린 wasm을 쓰고, 횟수만 더해 바로 끝난다). 조각들이 같은 나이·경로 수·기준을 답하고 `0..paths`를 겹침과 빈틈 없이 덮지 않으면 예외를 던지고, 화면은 탐색 실패 문구를 보인다. 취소한 탐색의 늦은 답은 `search.ts`가 `stale`로 바꾼다.
- 날짜 도우미(`lowerBound`, `upperBound`, `dayNumberOf`)는 wasm이 아니라 `src/lib/dates.ts`의 작은 TS이다. 화면 쪽 기간·환산 논리가 동기로 쓰고, 값은 `dates.test.ts`가 고정한다. 엔진은 Rust `calendar.rs`의 자기 사본을 쓴다.

## 메시지 프로토콜

```
메인 -> 워커  { type: 'load', dataset }                       워커당 한 번(데이터셋 객체가 바뀔 때만 다시)
              { type: 'run', id, drafts, settings }          요청 번호 id
              { type: 'compare', id, jobs }                  날 비교 여러 건(통화 환산·기간 논리 없음)
              { type: 'summaries', id, jobs }                요약만 읽는 탐색 작업 여러 건(비중 탐색)
              { type: 'forecast', id, plan, options }        전망 한 번(CONTRACT §10). plan·options는 JSON 값 그대로
              { type: 'searchShard', id, plan, options, pathStart, pathEnd }  은퇴 나이 탐색의 경로 한 조각
워커 -> 메인  { type: 'ready' }                                스크립트가 떴다는 신호
              { type: 'result', id, run: ComparisonRun }
              { type: 'compared', id, results: CompareResult[] }   jobs와 같은 순서
              { type: 'summarized', id, summaries }           jobs와 같은 순서, 결과가 없으면 null
              { type: 'forecasted', id, outcome }             ForecastOutcome(ok 또는 failure)
              { type: 'searchSharded', id, outcome }          SearchShardOutcome(ok면 나이별 성공 횟수, 아니면 failure)
              { type: 'error', id, message }                  그 요청만 실패. 워커는 계속 쓴다
```

- 데이터셋은 메인 스레드에서 동결돼 있다. structured clone은 동결 객체를 받아 동결되지 않은 사본을 만들므로 그대로 postMessage한다. 워커는 그것을 JSON으로 바꿔 wasm에 올린다.
- 워커는 요청을 도착 순서대로 하나씩 처리한다(`load`가 비동기여도 그 뒤의 `run`은 기다린다. wasm 초기화는 `load`에서 한다).
- 클라이언트는 한 번에 하나만 보내고 채널당 하나만 대기시킨다. 슬라이더를 끄는 동안 워커에 요청이 쌓이지 않고, 대기 중에 밀려난 요청은 `{ status: 'stale' }`로 끝난다. 이미 적용한 것보다 오래된 응답도 `stale`이다.
- 채널: `main`(화면의 계산)이 먼저, 나머지(`explore`, `sensitivity`, `forecast`, `scenarios`)는 그 뒤.
- 전망은 `getForecastClient()`의 **자기 워커**가 받는다(제한 시간 120초). 5,000경로를 도는 동안에도 백테스트의 `getEngineClient()` 워커는 기다리지 않는다(`forecast.test.ts`, `e2e/forecast.spec.ts`).
- 은퇴 나이 탐색은 전망과 다른 워커가 받는다(제한 시간 600초, 탐색은 전망 여러 번이라 오래 걸린다). 바뀐 계획의 첫 결과가 탐색 뒤에서 기다리지 않는다. Worker가 있고 코어가 둘 이상이면 코어 수만큼(최대 4개) 워커를 두어 경로를 나눠 세고(`searchShard`), 아니면 한 곳이 전체를 센다(`forecast`).
- 시나리오 비교의 은퇴 가능 시점은 그 첫 탐색 워커가 센다. 탐색과 비교는 거기서 차례로 돈다. 전체를 한 워커가 센 탐색은 엔진의 캐시에 남아 비교가 기본 계획을 다시 세지 않지만, 나눠 센 탐색은 캐시를 채우지 않아, 앞선 비교가 남긴 것이 없으면 다시 센다.
- `cancel()`은 돌고 있거나 대기 중인 요청을 `stale`로 끝내고, 돌던 것이 있으면 워커를 버린다(계산은 달리 끊을 수 없다). 사라진 계획의 탐색이 다음 탐색을 막지 않게 하는 데 쓴다.
- `abortChannel(channel)`은 그 채널의 요청만 `stale`로 끝낸다. 곧 끝날 계산은 두어 워커를 데운 채로 남기고, `ABORT_GRACE_MS` 뒤에도 돌고 있으면 워커를 버린다.
- 탐색의 `cancel`은 쓴 워커마다 `abortChannel`을 부른다. 같은 채널에서 돌던 비교도 함께 끝난다. 시나리오 비교는 끝나지 않은 자기 요청만 취소한다.
- `forget()`은 `cancel()` 뒤에 놀고 있는 워커까지 버린다. 워커는 받은 계획을 쥐고 있을 수 있으므로(한 곳이 센 탐색의 캐시는 인생 계획 전체다), 계획이 화면에서 걷힐 때(로그아웃, `useSavedPlan`의 `wipes`) 전망의 클라이언트와 탐색 워커 모두에 부른다(`features/forecast/computed.ts`의 `forgetComputations`).
- `compare`는 SCHD 민감도처럼 화면이 직접 옵션(시작·종료일 포함)을 정하는 곳이 쓴다. 한 요청에 여러 건을 담아 왕복 한 번에 끝낸다. 한 건짜리 비교는 단일 실행과 같은 값이다(`crates/pbl-engine/tests/single_equals_run.rs`가 불변식 208건과 골든 68건으로 확인).
- 워커가 죽거나(`onerror`, `onmessageerror`) `timeoutMs`(기본 30초) 안에 답이 없으면 그 요청은 거절되고 워커를 새로 띄운다(다음 요청에서 데이터셋을 다시 보낸다). 화면은 이전 결과를 흐리게 두고 신뢰도 줄과 실행 상태에 `view.error`를 보인다.
- wasm이 트랩(`unreachable`, 메모리 부족)으로 죽으면 그 인스턴스는 다시 쓰지 않는다. 엔진이 `EngineCrashedError`를 던지고, 호스트가 `fatal` 오류 응답을 보내고, 클라이언트가 워커를 버린다. 다음 요청은 새 워커를 띄우고 데이터셋을 다시 보낸다. 엔진은 입력 때문에 패닉하지 않는다는 계약이라 이 길은 닿지 않아야 한다. 인-프로세스 전송에서는 wasm 모듈 인스턴스를 스레드 안에서 공유하고 글루가 모듈을 다시 만들지 않으므로(새 `Engine`을 만들어도 모듈은 그대로다) 그 충돌은 최종이다. 클라이언트는 이후 요청을 "페이지를 새로 고쳐 주세요"로 거절한다(`client.ts`).
- 데이터셋 `load`가 실패하면(wasm을 못 불러옴 등) 호스트는 다음 요청에 `datasetLost` 오류로 답하고, 클라이언트는 데이터셋을 보냈다고 표시하지 않는다. 다음 요청이 데이터셋을 다시 올리며 wasm 초기화도 다시 시도한다.
- 워커 스크립트가 한 번도 응답하기 전에 실패하거나 `new Worker`가 던지면(막힌 환경, 모듈 워커를 못 읽는 페이지) 클라이언트는 `inProcess` 전송으로 바꾸고 같은 요청을 다시 보낸다. 그 경우 wasm 엔진은 페이지 스레드에서 돌아 계산 중 화면이 끊길 수 있지만 동작한다. `client.mode`와 `view.mode`가 어느 쪽인지 알려주고, 백테스트 화면의 `data-engine-mode`와 e2e(`flow.spec.ts`)가 `worker`임을 확인한다. 이미 돌던 워커의 충돌은 숨기지 않는다.

## 빌드와 테스트

- `npm run build:wasm`(`tools/build-wasm.mjs`)이 `src/wasm/pkg/`(gitignore)를 만든다. `dev`, `build`, `typecheck`, `test`가 먼저 실행한다. wasm-bindgen CLI는 정확히 0.2.130이어야 한다(README, `crates/pbl-wasm/Cargo.toml`).
- vitest는 `src/test-support/wasmSetup.ts`(setup file)가 wasm을 바이트로 올린다. 테스트용 동기 엔진은 `src/test-support/engine.ts`(`runBacktest`, `compareBacktests`)이고, 한 건 실행은 한 건짜리 비교로 돌린다.
- `host.test.ts`, `client.test.ts`는 엔진에 묶이지 않는다. `runComparison.test.ts`는 어댑터를 바꿔 끼워 같은 기대값으로 돌린다. `wasmEngine.test.ts`는 어댑터의 결과 모양, 버퍼 소유, 옮긴 뒤의 재사용, 실패 처리를 본다.
- 입력 지연 실측은 `npm run perf:e2e`(`e2e/perf.spec.ts`)다.
