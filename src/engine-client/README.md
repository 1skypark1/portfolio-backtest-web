# engine-client: 엔진 경계

UI는 백테스트 엔진을 이 폴더의 `EngineApi`로만 부른다. M2에서 TS 엔진(`src/engine/*`)을 Rust/WASM 엔진으로 바꿀 때 어댑터 하나만 바꾸도록 만든 이음새다. 결과 타입의 집은 계속 `src/engine/types.ts`이다(TS 엔진을 지워도 이 파일과 UI가 import하는 것은 남긴다).

## 구성

| 파일 | 역할 |
|---|---|
| `types.ts` | `EngineApi`, 메시지 프로토콜(`ToWorker`/`FromWorker`), `Transport` |
| `tsEngine.ts` | 지금의 어댑터. `compareBacktests`를 감싼다 |
| `host.ts` | 엔진 쪽 코드. 데이터셋을 들고 있다가 `run` 요청 하나를 `runComparison` 전체(환산, 예측 빗나감 재실행, 실패 이름 붙이기)로 답한다. `Worker`를 모른다 |
| `worker.ts` | Worker 진입점. `host`를 postMessage에 연결한다. 엔진을 고르는 줄은 여기 한 곳이다 |
| `workerTransport.ts` | `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })` |
| `inProcess.ts` | 같은 `host`를 호출 스레드에서 돌리는 전송. vitest(Worker 없음)와 워커를 못 띄우는 환경의 대체 |
| `client.ts` | 메인 스레드 쪽. 번호 붙은 요청, 오래된 응답 버리기, 오류 노출, 시간 초과 |
| `transfer.ts` | 결과의 `Float64Array` 버퍼를 복사 없이 넘길 목록을 만든다 |
| `index.ts` | 앱이 쓰는 공유 클라이언트(`getEngineClient`) |

UI 쪽은 `src/state/backtestSession.ts`(React 밖 상태), `backtestView.ts`(화면이 읽는 `BacktestView`), `useBacktest.ts`(얇은 훅), `useComparisonRun.ts`(신뢰도 패널의 "전환하면 어떻게 되나" 미리보기, 낮은 우선순위 채널)이다.

## 메시지 프로토콜

```
메인 -> 워커  { type: 'load', dataset }                       워커당 한 번(데이터셋 객체가 바뀔 때만 다시)
              { type: 'run', id, drafts, settings }          요청 번호 id
워커 -> 메인  { type: 'ready' }                                스크립트가 떴다는 신호
              { type: 'result', id, run: ComparisonRun }
              { type: 'error', id, message }                  그 run만 실패. 워커는 계속 쓴다
```

- 데이터셋은 메인 스레드에서 동결돼 있다. structured clone은 동결 객체를 받아 동결되지 않은 사본을 만들므로 그대로 postMessage한다.
- 워커는 요청을 도착 순서대로 하나씩 처리한다(`load`가 비동기여도 그 뒤의 `run`은 기다린다).
- 클라이언트는 한 번에 하나만 보내고 채널당 하나만 대기시킨다. 슬라이더를 끄는 동안 워커에 요청이 쌓이지 않고, 대기 중에 밀려난 요청은 `{ status: 'stale' }`로 끝난다. 이미 적용한 것보다 오래된 응답도 `stale`이다.
- 채널: `main`(화면의 계산)이 먼저, 나머지(`preview`)는 그 뒤.
- 워커가 죽거나(`onerror`, `onmessageerror`) `timeoutMs`(기본 30초) 안에 답이 없으면 그 요청은 거절되고 워커를 새로 띄운다(다음 요청에서 데이터셋을 다시 보낸다). 화면은 이전 결과를 흐리게 두고 신뢰도 줄과 실행 상태에 `view.error`를 보인다.
- 워커 스크립트가 한 번도 응답하기 전에 실패하거나 `new Worker`가 던지면(막힌 환경, 모듈 워커를 못 읽는 페이지) 클라이언트는 `inProcess` 전송으로 바꾸고 같은 요청을 다시 보낸다. `client.mode`와 `view.mode`가 어느 쪽인지 알려준다. 이미 돌던 워커의 충돌은 숨기지 않는다.

## 결과의 Float64Array

`EngineApi.transferResults`가 true인 엔진만 결과 배열의 ArrayBuffer를 transfer한다(`transfer.ts`는 한 배열이 버퍼 전체를 덮고 다른 배열과 공유하지 않는 버퍼만 고른다). 기본값은 복사다.

## WASM 어댑터를 붙이는 법

1. `pbl-wasm` 위에 `EngineApi`를 구현하는 `wasmEngine.ts`를 만든다. `load(dataset)`는 데이터셋을 WASM 쪽에 한 번 올리고(JSON이든 컬럼 배열이든), `compare(portfolios, options)`는 `CompareResult`(`src/engine/types.ts`의 `BacktestResult`, `BacktestFailure`, `BacktestWarning`)를 돌려준다. 비동기(WASM 초기화 `await`)여도 된다.
2. `worker.ts`의 `createTsEngine()`를 그 어댑터로 바꾼다. 메인 스레드와 UI는 그대로다.
3. 결과의 `Float64Array`는 WASM 메모리의 뷰가 아니라 JS가 소유한 복사본으로 돌려준다. 그러면 `transferResults: true`로 둘 수 있다. WASM 메모리의 버퍼를 transfer하면 그 메모리가 분리돼 다음 계산이 깨지므로, 소유 여부가 불확실하면 필드를 비워 복사하게 한다.
4. `inProcess.ts`의 기본 엔진(`createTsEngine`)은 TS 엔진 제거 때 같이 바꾼다. 워커를 못 띄우는 환경의 대체가 WASM을 메인 스레드에서 돌릴지, 오류로 보일지는 그때 정한다.
5. 테스트: `host.test.ts`, `client.test.ts`는 엔진에 묶이지 않는다. `runComparison.test.ts`는 어댑터를 바꿔 끼워 같은 기대값으로 돌린다.

## 이 이음새 밖에 남은 TS 엔진 호출

- `src/lib/reliability.ts`의 `computeSensitivity`가 `runBacktest`를 메인 스레드에서 동기로 부른다(SCHD 대체지표 민감도). WASM 교체 전에 `EngineApi.compare` 경유(비동기)로 옮겨야 한다.
- `src/engine/prepare.ts`의 `lowerBound`/`upperBound`/`dayNumberOf`/`datasetShapeError`를 `state/currency.ts`, `state/period.ts`, `data/loadData.ts`, `lib/reliability.ts`가 import한다. TS 엔진을 지우기 전에 날짜 도우미와 데이터셋 검사를 옮길 곳을 정해야 한다.
