# Portfolio Backtest Lab

ETF·펀드 포트폴리오를 2000년부터 일간 총수익률로 백테스트하는 로컬 웹앱이다. Python 파이프라인이 데이터를 모으고 검증하며, 순수 TypeScript 엔진이 계산하고, React 앱이 보여 준다. 현재 상태는 [progress](docs/progress.md)에 있다.

## 설치

```bash
npm ci
```

```bash
/opt/homebrew/bin/python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

Rust는 [rustup](https://rustup.rs)으로 설치한다. 버전은 `rust-toolchain.toml`을 따른다.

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

## 문서

- [에이전트 지침](AGENTS.md)
- [현재 상태](docs/progress.md), [이력](docs/history.md), [실계좌 로드맵](docs/ROADMAP.md)
- [구현 계약](docs/CONTRACT.md)
- [개발 프로세스](docs/harness/process.md), [마찰 기록](docs/harness/friction-log.md)
