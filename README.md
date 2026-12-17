# Portfolio Backtest Lab

ETF·펀드 포트폴리오를 2000년부터 일간 총수익률로 백테스트하는 로컬 웹앱이다. Python 파이프라인이 데이터를 모으고 검증하며, Rust 엔진(`crates/pbl-engine`)이 WASM으로 브라우저 Worker에서 계산하고, React 앱이 보여 준다. 현재 상태는 [progress](docs/progress.md)에 있다.

## 설치

```bash
npm ci
```

```bash
/opt/homebrew/bin/python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

Rust는 [rustup](https://rustup.rs)으로 설치한다. 버전과 `wasm32-unknown-unknown` 타깃은 `rust-toolchain.toml`을 따른다(`rustup toolchain install`이 둘 다 설치한다. 이미 설치한 환경에는 `rustup target add wasm32-unknown-unknown`).

브라우저 엔진(`crates/pbl-wasm`)을 JS로 감싸는 `wasm-bindgen` CLI는 크레이트가 고정한 버전과 **정확히 같은 0.2.130**이어야 한다.

```bash
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

`npm run build:wasm`이 `cargo build --release --target wasm32-unknown-unknown`과 `wasm-bindgen --target web`을 돌려 `src/wasm/pkg/`(gitignore)를 만든다. `dev`, `build`, `typecheck`, `test`가 먼저 이것을 실행하므로(바뀐 것이 없으면 건너뛴다) 새 체크아웃에서는 위 두 가지만 설치하면 된다. `npx vitest run`이나 `npx tsc`를 직접 부를 때는 먼저 `npm run build:wasm`을 한 번 실행한다. 버전이 맞지 않거나 `wasm-bindgen`이 없으면 스크립트가 설치 명령과 함께 멈춘다. `wasm-opt`(binaryen)는 PATH에 있을 때만 쓰고 필수가 아니다.

## 자주 쓰는 명령

```bash
npm run check
```

```bash
.venv/bin/python scripts/update_data.py --incremental
```

```bash
npm run check:data
```

실제 데이터는 저장소에 없으므로, 새 체크아웃에서는 첫 빌드 전까지 `check`가 실제 데이터 테스트를 건너뛴다. 기준선이 없으면 업데이트가 실패하므로 첫 빌드는 소유자가 `update_data.py --full --init-baseline`으로 직접 실행한다.

```bash
npm run perf:e2e
```

`perf:e2e`는 Chromium에서 입력 지연을 잰다(합성 픽스처, `PBL_REAL_DATA_DIR=<public/data 경로>`를 주면 실제 데이터를 읽기 전용으로 쓴다). `npm run test:e2e`와 게이트에는 들어가지 않는다([e2e/perf.spec.ts](e2e/perf.spec.ts)).

## 문서

- [에이전트 지침](AGENTS.md)
- [데이터 자동 업데이트](docs/data-auto-update.md): 매일 08:00 launchd 작업의 설치, 제거, 로그 확인
- [현재 상태](docs/progress.md), [이력](docs/history.md), [실계좌 로드맵](docs/ROADMAP.md)
- [구현 계약](docs/CONTRACT.md)
- [개발 프로세스](docs/harness/process.md), [마찰 기록](docs/harness/friction-log.md)

## 라이선스

[MIT](LICENSE)
