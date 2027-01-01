# pbl-wasm

`pbl-engine`을 브라우저 Worker에서 부르게 하는 `wasm-bindgen` 래퍼다(`cdylib` + `rlib`). 의존성은 `pbl-engine`, `serde`, `serde_json`, 그리고 정확히 고정한 `wasm-bindgen = "=0.2.130"`뿐이다. `serde-wasm-bindgen`과 `js-sys`는 쓰지 않는다: 큰 시계열은 어차피 JSON을 거치지 않고, 나머지는 JSON 한 덩어리면 충분해서 라이선스·의존성을 늘릴 이유가 없었다.

## 경계

| 쪽 | 내용 |
|---|---|
| `Engine::new()` | 빈 엔진 |
| `Engine::load(dataset_json)` | 데이터셋을 `PreparedDataset`으로 한 번 검사하고 쥔다. 틀리면 한국어 `invalid_dataset` 메시지의 `Error`를 던지고 이전 데이터셋도 버린다 |
| `Engine::compare(portfolios_json, options_json)` | `Comparison`을 돌려준다. 거절된 포트폴리오는 결과 안의 failure다. 옵션 모양이 틀리면 포트폴리오마다 `invalid_options` 실패, 포트폴리오 목록을 못 읽거나 데이터셋이 없을 때만 `Error` |
| `Engine::forecast(plan_json, options_json)` | 전망 한 번(CONTRACT §10)을 `ForecastOutcome` JSON으로 준다. 거절은 outcome 안의 failure다. 요청을 JSON으로 못 읽거나 데이터셋이 없을 때만 `Error`. 한 곳이 전체를 센 은퇴 나이 탐색은 엔진 캐시에 남는다 |
| `Engine::searchShard(plan_json, options_json, path_start, path_end)` | 은퇴 나이 탐색의 경로 한 조각(§10.12)을 JSON으로 준다. 탐색 캐시를 읽지도 채우지도 않는다 |
| `Engine::evaluateSummaries(jobs_json)` | 요약만 읽는 탐색 작업 여러 건을 `(ExploreSummary \| null)[]` JSON으로 준다 |
| `finishSearch(shards_json)` | 조각 결과 배열을 합산해 `{ main, lowered }` JSON을 준다. 데이터셋도 계획도 받지 않는다. 조각이 서로 맞지 않으면 `Error` |
| `Comparison::meta()` | JSON 문자열: `start`, `end`, `dates`(한 번), `results`(각 결과에서 날짜와 일별 시계열을 뺀 것), `failures`, `warnings`. 결과 쪽은 `pbl-engine`의 `BacktestResult::meta()` |
| `dailySeriesKeys()` | 일별 시계열 이름 목록(`pbl-engine`의 `DAILY_SERIES`). TS 어댑터는 이 목록으로 결과를 조립한다 |
| `Comparison::series(index, key)` | 목록의 이름 하나(`weights`는 일자 우선 평면)를 JS가 소유한 `Float64Array` 복사본으로 준다. wasm 메모리의 뷰가 아니다. 목록에 없는 이름은 `Error` |
| `Comparison::resultCount()`, `free()` | 개수, 해제(호출자가 읽은 뒤 바로 부른다) |
| `validateDataset(json)` | 보관 없이 검사만 한다. 문제 메시지 또는 `undefined`. 페이지가 `dataset.json`을 거절할 때 쓴다 |

실제로 일하는 코드는 `try_load`, `try_compare`, `meta_json`, `series_of` 같은 순수 Rust(`Result<_, String>`)이고, `#[wasm_bindgen]` 메서드는 문자열 오류를 `JsError`로 바꾸기만 한다. 그래서 `cargo test`가 wasm 없이 전부 검증한다(`JsError`는 wasm 밖에서 만들 수 없다).

`unsafe`는 쓰지 않는다. wasm-bindgen 매크로가 만드는 코드와 맞도록 `forbid`가 아니라 `deny(unsafe_code)`이다.

## 빌드

```bash
npm run build:wasm
```

`tools/build-wasm.mjs`가 `cargo build --release --locked --target wasm32-unknown-unknown -p pbl-wasm`을 돌리고, `wasm-bindgen --target web --out-dir src/wasm/pkg --out-name pbl_wasm`으로 JS 글루를 만든다(결과는 gitignore). CLI 버전이 0.2.130이 아니면 설치 명령과 함께 멈춘다. `wasm-opt`는 PATH에 있을 때만 쓴다. 입력 `.wasm`이 바뀌지 않았으면 wasm-bindgen 단계를 건너뛴다.

`rust-toolchain.toml`이 `wasm32-unknown-unknown` 타깃을 선언하므로 `rustup toolchain install`이 설치한다. wasm-bindgen CLI는 `cargo install wasm-bindgen-cli --version 0.2.130 --locked`.

크기(release, `wasm-opt` 없음): `.wasm` 약 480 KB, gzip 약 150 KB.

## 테스트

```bash
cargo test --locked -p pbl-wasm
```

JSON·시계열 분리, 나쁜 데이터셋과 옛 데이터셋 폐기, 읽을 수 없는 요청과 null 숫자, 한 데이터셋으로 여러 번 비교. 브라우저 쪽 계약(결과 모양, 버퍼 소유, 옮긴 뒤 재사용)은 `src/engine-client/wasmEngine.test.ts`가 vitest에서 실제 wasm으로 확인한다.
