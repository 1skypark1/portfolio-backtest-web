# 전망의 독립 대조

[CONTRACT §10](CONTRACT.md)을 읽고 쓴 계산기(`scripts/verify_forecast.py`)와 엔진의 전망을 같은 사례로 맞댄다(#130). 백테스트의 대조와 같은 방식이다.

| 무엇 | 어디 |
|---|---|
| 사례(계획, 옵션, 데이터셋 변형, 기대 종류) | `build_cases()` → `vectors/forecast-crosscheck/cases.json` |
| 네이티브 엔진 | `run_cases -- --forecast` |
| WASM 엔진 | `src/engine-client/scenarios/wasmForecastCases.test.ts` |
| 앱의 나눈 탐색(`searchSharded`, 조각 둘 이상) | 같은 시험이 탐색 사례의 기본 계획 탐색을 바꿔 넣어 따로 쓴다(`PBL_FORECAST_SHARDED_OUTPUT`) |
| 비교(§10.15, §10.18의 13) | `verify_forecast.py --compare` |
| 실제 데이터 | `npm run check:data` |
| 합성 데이터(실제 데이터 크기) | `tests/test_forecast_crosscheck.py`(`pytest`, cargo와 `npm ci`가 필요하다) |

`tracePaths`에 적은 경로는 뽑은 달, 걸음마다의 돈의 흐름과 잔액, 실패한 걸음까지 맞대고, 나머지 경로는 행의 백분위와 성공 확률로 맞댄다.

## 사례를 더하는 법 (#131~#136)

1. 계산기에 규칙을 더한다. 계약만 읽고 `forecast/`의 계산 소스(`input.rs`, `material.rs`, `simulate.rs`, `housing.rs`, `stats.rs`, `cashflow.rs`)는 보지 않는다. `CLOSED`에서 여는 키를 빼고, §10의 절 순서대로 `simulate_path`와 `simulate` 둘 다에 넣는다.
2. `build_cases()`에 `add(...)`를 더한다. 자산 id는 레지스트리의 것을 쓰고 금액은 지어낸다. 실제 시계열 값은 적지 않는다. 밴드나 상하한의 경계에 정확히 걸리는 입력은 쓰지 않는다(§10.15). 새 거절은 `refused(...)`로 더한다.
3. 여는 필드를 닫힌 필드로 쓰던 거절 사례(`closed_*`)는 아직 닫힌 필드로 바꾼다. 남은 닫힌 필드가 없으면 지운다.
4. `.venv/bin/python scripts/verify_forecast.py --write-cases`로 JSON을 다시 만든다(안 만들면 pytest가 실패한다).
5. 결과에 정수 필드가 늘면 §10.18의 13과 `EXACT_NUMBERS`에 더한다. 자산 id는 `data/registry/assets.json`의 `assets` 키다(`series`의 입력 시계열 id가 아니다). 비교는 키 집합까지 보므로 새 필드를 한쪽만 내면 실패한다.
6. `.venv/bin/python -m pytest -q tests/test_verify_forecast.py tests/test_forecast_crosscheck.py`로 확인한다. 어긋나면 계산기를 엔진에 맞추지 말고 계약을 읽어 어느 쪽이 틀렸는지 정한다.
