# 구현 계약 (Pipeline ↔ Engine ↔ UI)

세 계층이 공유하는 단일 기준 문서다. 필드를 바꾸려면 이 문서를 먼저 고친다.
우선순위: 데이터 신뢰성 → 계산 정확성 → UI 완성도 → 부가 기능.

## 1. 디렉터리

```
data/registry/assets.json     종목 레지스트리(데이터 기반, git 추적)
data/raw/<source>/<id>.parquet + .meta.json   원본 캐시(수집일·URL·행수·해시). gitignore
data/normalized/*.parquet     정규화·연결된 일간 수익률과 이력 기준선(history_baseline*, §7). gitignore
data/state/update_state.json  종목별 마지막 갱신 상태. 원본 캐시와 짝이라 gitignore
data/reports/*.json           검증·중첩구간 오차 리포트. 실행마다 바뀌는 생성물, gitignore
data/registry/market.json     시장 자산 목록(§9, git 추적). 백테스트 레지스트리와 별개
data/market_raw/               시장 단계가 직접 받는 원천 캐시(§9.5). `data/raw`와 같은 형식, 별개 폴더, gitignore. 백테스트 승격이 건드리지 않는다
data/verification/*.json      발행사 공시 수익률·회계연도 분배금, 엔진 대조 케이스(git 추적). 검증 입력(§7). 단 engine_output_*.json은 생성물, gitignore
pipeline/                     Python 패키지(sources/, normalize, proxies, build_frontend, validation, market)
scripts/update_data.py        --full | --incremental (기본 incremental), --accept-restatement, --init-baseline(§7)
scripts/validate_data.py      검증. 실패 시 exit 1
scripts/verify_engine.py      Python 독립 계산기 ↔ Rust 엔진 대조(`pbl-engine`의 `run_cases`)(지표·금액·기간 수익률·상관계수·신뢰도). 대조 입력 `engine_cases.json`의 `mutations`는 데이터셋 사본을 양쪽이 같게 고쳐 잘못된 데이터 거절까지 대조한다
scripts/verify_forecast.py    Python 전망 계산기 ↔ 네이티브·WASM 엔진 대조(§10.20). 사례는 `vectors/forecast-crosscheck/cases.json`, 출력 `forecast_output_*.json`은 생성물, gitignore
public/data/manifest.json, dataset.json  프런트엔드 데이터. 로컬 모드 전용(§6)
public/data/update-status.json 마지막 정기 업데이트의 결과와 끝난 시각(§9.5). gitignore
public/data/market.json       시장 시계열(§9). 백테스트 데이터셋과 별개 파일. 로컬 모드 전용(§6), gitignore
crates/pbl-engine/            Rust 엔진(계약 §2~§4). DOM·JS 의존 금지. `run_cases` 바이너리는 대조 케이스를 돌려 `data/verification/engine_output_rust.json`을 쓴다. 모든 사례의 성공 기록은 `record`(=`extended`)를 되돌려 싣고 모든 카탈로그 필드를 가진다: 기존 키, `mddRecoveryDays`, `rebalances`(사건마다 `date`, `dateIndex`, `trigger`, `decisionDate`, `preWeights`, `preCashWeight`, `postWeights`, `postCashWeight`, `trades`(보유 자산 순서의 배열), `turnover`, `cost`, `tax`, `preValue`, `postValue`, `realizedGainKrw`, `taxKrw`. korea가 아니면 마지막 둘은 null이고 키는 있어야 한다), `taxEstimate`(korea가 아니면 null), `warningCodes`(정렬한 집합), `periodPartial`(`annualReturns`·`monthlyReturns` 각각 기간 키별 참/거짓), `rolling`(`3y`·`5y` 각각 `window`·`dates`·`cagr`·`volatility`). 대조는 엄격하다(해석 확정 19): 필수 필드가 없거나 카탈로그 밖 필드가 있으면 차이다. 얼린 TS 기록만 `--engine-legacy ts-2026-11-05`로 이름 지어 면제한다. 결과의 모든 필드는 이 기록에 들거나 `run_cases.rs`의 `RESULT_FIELDS`에 이유와 함께 "비교 안 함"으로 적혀 있어야 하며, 시험이 그 키 집합을 고정한다. `--full`은 결과 전체를 직렬화한 대로 `engine_output_rust_full.json`에 쓴다(호환 증거, 커밋하지 않음)
crates/pbl-wasm/              wasm-bindgen 래퍼. `npm run build:wasm`이 gitignore된 `src/wasm/pkg`를 만든다
src/engine/types.ts           엔진과 UI가 공유하는 결과 타입(엔진 코드는 없다)
src/engine-client/            UI와 엔진 사이의 이음새(Worker, `EngineApi`, wasm 어댑터)
src/                          React 앱
crates/                       Rust 워크스페이스(최상위 Cargo.toml). `pbl-core`(백테스트와 실계좌가 함께 쓰는 §4 규칙: 밴드 판정, 날짜 규칙, 거래 후 비중과 목표 금액 차이, 부족분 납입), `pbl-engine`, `pbl-wasm`이 있다. 실계좌 쪽(§8)은 `pbl-account`(계좌 순수 논리), `pbl-ledger`(장부), `pbl-toss`(토스 읽기 클라이언트), `pbl-toss-fake`(시험용 가짜 서버), `pbl-notify`(알림), `pbl-gateway`(서비스), `pbl`(CLI)이고 M6 S0b에서 만든다. 크레이트 배치는 로드맵 "Rust 배치"를 따른다
tests/                        pytest
e2e/                          Playwright(playwright.config.ts의 testDir). 합성 픽스처로 완료 흐름과 레이아웃 스펙을 돌린다. 입력 지연 실측은 `npm run perf:e2e`
```

Python: `.venv` (`/opt/homebrew/bin/python3.12 -m venv .venv`). 의존성은 `requirements.txt`.
Rust: 버전은 `rust-toolchain.toml`에 고정한다. 의존성 정책은 `deny.toml`이고 PR·`develop`의 CI와 `ops/release-check.sh`가 검사한다. CI와 릴리스 전 확인은 주문 기능을 빌드하지 않는다(`--features`·`--all-features`를 넘기지 않는다).
쓰기는 원자적으로(임시 파일 → `os.replace`). 업데이트 실패 시 기존 `data/normalized`, `public/data` 유지.
업데이트는 `data/.update.lock`으로 한 번에 하나만 돈다(죽은 프로세스의 잠금은 넘겨받는다). 중단(Ctrl-C, SIGTERM 포함)되면 승격 중이던 파일을 모두 되돌리고, 필수 파일이 빠진 스테이지는 승격하지 않는다. SIGKILL처럼 프로세스가 스스로 되돌릴 수 없으면 `data/.promote_journal.json`이 남고, 다음 실행이 스테이지를 지우기 전에 이 일지로 모든 파일을 복구한다. 일지가 남아 있는 동안 `validate_data.py`는 실패한다(`artifacts.no_interrupted_promote`).

## 2. 수익률 규약

- 달력: `dates` = NYSE 거래일(SPY 거래일) 오름차순, `YYYY-MM-DD`. 첫 날 2000-01-03.
- `returns[i]` = `dates[i-1]` 종가 → `dates[i]` 종가 총수익률(소수, 0.01=1%). `returns[0]`은 항상 `null`.
- `null` = 데이터 없음. 0으로 절대 채우지 않는다. 엔진은 분석 구간에 null이 있으면 결과를 만들지 않고 경고한다.
- 실제 0% 수익률은 `0`으로 저장한다(null과 구분).
- 수수료가 이미 반영된 실제 ETF 수익률에서 보수를 다시 차감하지 않는다.

### 연결(splice) 규칙

- 수익률 기준으로 잇는다. 가격 레벨을 잇지 않는다.
- `actualFrom` = 실제 상품의 첫 종가일. 그 날의 수익률은 전일 종가가 없으므로 대체 수익률을 쓰고, `actualFrom` 다음 거래일부터 실제 수익률을 쓴다.
- 세그먼트는 `dates` 전 구간을 빈틈·겹침 없이 덮는다(`start`/`end` 포함). 마지막 대체 세그먼트의 `end` = `actualFrom`, 실제 세그먼트의 `start` = `actualFrom` 다음 거래일.
- 같은 시계열도 성격이 달라진 날에서 세그먼트를 나눠 공시할 수 있다(VDIGX 2002-12-06). 수익률은 그대로이고 신뢰도 표시의 세그먼트 목록에 따로 나온다.
- 자산은 레지스트리 `dataFrom`을 둘 때만 그 이전을 null로 둘 수 있다(이력 없는 신규 자산용). 그 외 null은 검증 실패다.
- 데이터 신뢰도: `ACTUAL_ETF | OFFICIAL_INDEX | BACKTESTED_INDEX | PROXY_ASSET | SYNTHETIC`.
- 뮤추얼펀드 VDIGX 자체 실적은 `ACTUAL_ETF`로 저장하되 라벨은 "실제 상품 실적"이며 `note`에 펀드임을 적는다.

### 종목별 연결

| id | 실제 | 대체 |
|---|---|---|
| SPY | 2000~ 실제 | - |
| VOO | 2010-09-09~ | SPY 수익률(PROXY_ASSET) |
| QQQ | 2000~ 실제 | - |
| QQQM | 2020-10-13~ | QQQ 수익률(PROXY_ASSET). 보수차 미보정, 중첩구간 괴리를 리포트 |
| QLD | 2006-06-21~ | SYNTHETIC, 아래 식 |
| SCHD | 2011-10-20~ | VDIGX(PROXY_ASSET). 공식 지수 공개 일간자료 미확보 시. 2002-12-06까지는 별도 세그먼트(아래 주의) |
| SCHD_ALT_DVY | SCHD와 동일 | 2003-11-07~ DVY, 이전 VDIGX. 대체지표 민감도 비교용. 2002-12-06까지는 별도 세그먼트 |
| VDIGX | 2000~ 실제(펀드). 2002-12-06까지 별도 세그먼트 | - |

**VDIGX 2002-12-06 이전 (계약 결정):** 이 펀드는 2002-12-06까지 Vanguard Utilities Income Fund(유틸리티 80% 의무)였다. 수익률은 실제 값이므로 null로 두지 않고 2000년부터의 비교를 유지하되, 세그먼트를 나누고 `note`·`AssetMeta.note`에 유틸리티 섹터 실적임을 적는다. 배당 전략의 대체지표로 해석하면 안 되는 구간이다.
| GLD | 2004-11-18~ | 금 현물 벤치마크 − 0.40%/252 |
| GLDM | 2018-06-26~ | GLD 체인(실제 GLD는 PROXY_ASSET, 그 이전은 GLD와 동일 현물 세그먼트) |
| SGOV | 2020-06-01~ | 3개월 T-bill 합성(SYNTHETIC), 비용 미차감 |

합성 QLD: `r = 2·(r_QQQ + 0.20%/252) − 1·rf_t − 0.95%/252`. 일간 복리, `rf_t`는 §3 T-bill 일간 수익률.
파라미터는 레지스트리에 두고 매니페스트에 그대로 노출한다. 중첩 구간(2006-06~)에서 추적오차·연도별 괴리를 측정해 리포트한다.
파라미터를 중첩 구간에 맞춰 적합(fit)하지 않는다(미래정보 방지). 오차는 측정만 한다. 값은 `pipeline/config.py`에 고정되어 레지스트리에서 바뀌면 로드가 실패한다.
측정된 방향은 매니페스트(`assets.QLD.note`, `assumptions.qldSynthetic.note`)에 중첩 리포트에서 계산해 적는다. 2026-11 현재 실제가 합성보다 21개 연도 모두 낮고 연 약 1.2%p 뒤지므로 2006년 이전 합성 구간은 낙관적일 가능성이 높다.

### T-bill 합성(rf 겸용)

FRED DTB3(할인율, %, act/360, 만기 91일 가정). `d`=전일까지 관측된 최신 값(당일 값 사용 금지), 
`P = 1 − d·91/360`, `r_t = (1/P)^(Δ달력일/91) − 1`. DTB3 결측은 직전 관측값 이월(최대 5영업일), 초과 시 null.
DTB3가 수집 실패하면 Yahoo ^IRX로 대체하고 매니페스트에 기록한다. ^IRX는 2020-03에 7거래일이 비어 있어 이 소스만 레지스트리 `maxCarrySessions`로 8거래일까지 이월한다. 0%는 실제 관측값으로 유지한다.
이 값은 할인율의 이자 수익이며 금리 변동에 따른 가격 손익을 뺀 것이다. 같은 할인율로 계산한 만기 고정 보유 수익률과 금리가 크게 움직인 해에 약 1%p까지 벌어진다(합성−보유: 2001 −1.1, 2008 −0.8, 2022 +1.0). 공식은 유지하고 공시한다. 할인율이 음수이면(2015, 2020) `r_t`와 분배 `y`도 음수이며 엔진은 음수 `y`를 받아들여야 한다.

### 금 현물

런던 금 벤치마크(소스는 §5 조사 결과)를 NYSE 달력에 정렬한다. 해당 NYSE 거래일에 고시가 없으면 직전 고시값을 쓰며 그 날 벤치마크 수익률은 0, 세그먼트 수익률은 일간 보수 차감분(−0.40%/252)이다.
이 경우 이월 일수를 세그먼트 `staleDays`에 기록하고(`returns[0]`은 null이므로 세지 않는다), 5영업일 초과 이월은 null. 런던 오후 고시 시점과 NYSE 종가의 시차를 문서화한다.

### 환율·CPI

- `fx.usdkrw[i]` = 원/달러. FRED DEXKOUS(뉴욕 정오), 실패 시 Fed H.10 hist(`releases/h10/hist/dat00_ko.txt`), 그 뒤로는 Yahoo KRW=X. 결측은 직전값 이월(최대 5영업일), 이후 null.
- KRW=X 시차: 일간 변화가 DEXKOUS보다 약 한 거래일 늦다(일간 변화 상관, 기준의 하루 전 대 당일: 2011~2019 0.55 대 0.10, 2024~2026 0.75 대 0.07. 2022~2023은 당일이 조금 높고 2010년 이전은 당일이 맞다). 그래서 체인에 쓸 때는 행을 하루 앞당긴다(레지스트리 `dateShiftRows`, 원본 캐시는 Yahoo 날짜 그대로). 정렬해도 같은 값은 아니므로(2011-06 이후 SPY 원화 변동성 DEXKOUS 17.68%, 정렬 17.17%, 미정렬 20.52%) 대체 소스가 쓰이는 동안 `assumptions.fx`가 경고하고, 전 구간을 이 소스로 다시 만들려면 `--accept-restatement`가 필요하다(§7).
- `cpi`: FRED CPIAUCSL 월간, 실패 시 BLS CUUR0000SA0(비계절조정이므로 매니페스트에 표시). 한 시계열 안에서 계절조정과 비계절조정 수준을 이어 붙이지 않는다. 저장본이 계절조정이고 FRED가 실패하면 CPI는 저장본 끝에서 멈추고(§4 최신월 규칙) BLS는 전 구간을 새로 만들 때만 쓴다. 전체 표를 주는 소스의 응답이 저장본보다 짧으면 저장본의 뒤쪽 행을 유지하고 `stale`로 표시한다. CPI 응답이 짧아져도 최신월이 앞당겨지지 않는다.
- 2025-10 CPI는 발표되지 않았다(셧다운). 채우지 않고 달력에서 빠진 채 둔다.

## 3. 데이터셋 스키마

```ts
type DataLevel = 'ACTUAL_ETF'|'OFFICIAL_INDEX'|'BACKTESTED_INDEX'|'PROXY_ASSET'|'SYNTHETIC';

interface Segment { start: string; end: string; level: DataLevel; sourceId: string;
  sourceLabel: string; note?: string; staleDays?: number; }

interface AssetSeries {
  returns: (number|null)[];            // dates와 같은 길이, 소수 8자리
  distributions: { i: number[]; y: number[] }; // 희소: dates 인덱스 i의 분배 수익률 y = (1+총수익)/(1+가격수익) − 1. 재투자 OFF용
  segments: Segment[];
  actualFrom: string | null;
}

interface Dataset {
  schemaVersion: 1; generatedAt: string; dates: string[];
  assets: Record<string, AssetSeries>;
  riskFree: { returns: (number|null)[]; sourceId: string; sourceLabel: string };
  fx: { usdkrw: (number|null)[]; sourceLabel: string };
  cpi: { months: string[]; values: number[]; sourceLabel: string; seasonallyAdjusted: boolean };
}

interface AssetMeta { id: string; ticker: string; nameKo: string; displayName: string; index: string;
  productType: string; expenseRatioPct: number; inceptionDate: string; provider: string;
  dataSources: string[]; note?: string; selectable: boolean; }

interface Manifest {
  schemaVersion: 1; generatedAt: string; dataThrough: string; firstDate: string;
  dataMode: 'local';
  assets: Record<string, AssetMeta>;
  assumptions: Record<string, { label: string; value: string; note?: string }>; // QLD 식, T-bill 환산 등
  overlapReports: OverlapReport[];
  sources: { id: string; label: string; url: string; retrievedAt: string; license: string; rows: number; stale: boolean }[]; // stale: 이번 실행에서 받지 못했거나 응답이 저장본보다 짧아 저장본 사용. AssetMeta.dataSources의 id는 모두 여기에 있고, 분배금 보완 소스도 그 자산 구간에 실제로 쓰였으면 포함한다
  validation: { passed: boolean; checkedAt: string; checks: { name: string; passed: boolean; detail: string }[] }; // 산출물 검사까지 포함한 전체 목록
}

interface OverlapReport { assetId: string; proxyLabel: string; start: string; end: string;
  days: number; annualizedTrackingErrorPct: number; annualizedReturnGapPct: number;
  correlation: number; byYear: { year: number; actualPct: number; proxyPct: number }[]; }
```
수익률 산출: 분할조정 close와 분배금 D로 `1+tr = (close_t + D_t)/close_{t−1}`, `1+pr = close_t/close_{t−1}`. 분배금은 분배락일 종가에 재투자한다(펀드 공시 수익률과 같은 형식). Yahoo adjclose의 `close_t/(close_{t−1}−D)` 형식은 쓰지 않고 교차검증(§7)에만 쓴다.
`distributions` 산출: `y = (1+tr)/(1+pr) − 1 = D_t/close_t`. 재투자 OFF의 현금은 평가액 `V_t`(①단계 후)에서 `V_t·y/(1+y)`이다. T-bill 구간은 수익 전부를 분배로 본다. QLD 합성·금 구간은 분배 없음.

분배 기록 정정: Yahoo 분배 기록이 발행사 공시와 다른 날은 레지스트리 시계열의 `distributionCorrections`에 `action`(`add`|`remove`), `date`, `amount`, `source`, `basis`로 적고 그 금액으로 계산한다. 원본 캐시는 Yahoo가 보낸 그대로 두고, 해당 세그먼트 `note`와 `assumptions.distributionCorrections`에 공개한다. 소스가 바뀌어 정정이 맞지 않으면(삭제 대상 금액 불일치, 근처에 다른 금액 기록, 이미 받은 기간에 그 거래일의 행이 없음) 검증이 실패한다. `add`의 날짜가 원본의 마지막 행보다 뒤고 달력 10일 안이면 `pending`으로 두고 더하지 않으며, 그 날을 받은 실행이 더한다. 더 멀면 날짜 오타로 보고 실패한다. Yahoo가 같은 분배를 기록하면 `superseded`로 두 번 더하지 않는다. 금액 차이가 `max(0.001, 정정 금액의 2%)` 안이면 같은 분배로 본다.

발행사 보강: 레지스트리 `distributionSupplement`가 있는 시계열(SGOV·DVY, iShares 공시)은 정정 뒤 기록과 발행사 분배를 일대일로 짝짓고(`pipeline/normalize.py`의 `pair_distributions`, 발행사 분배 대조도 같은 함수를 쓴다), 짝이 없는 발행사 분배를 그날 행에 발행사 금액으로 채운다. 원본 캐시는 그대로 둔다. 짝짓기: 발행사 분배와 10일 안의 기록이 후보다(Yahoo가 날짜를 늦게 적기도 한다). 3일 안의 기록(금액과 상관없이), 10일 안에 금액이 25% 안인 기록, 10일 안의 나머지 기록 순으로, 같은 순위에서는 가까운 날짜와 가까운 금액 순으로 먼저 짝짓고, 발행사 분배 하나와 기록 하나는 한 번만 짝이 된다. 그래서 10일 안에 아직 짝이 없는 기록은 금액이 달라도 같은 분배로 보아 보강하지 않고(두 번 세는 대신 대조가 금액 차이로 실패한다), 10일 안에 발행사 분배가 둘이고 기록이 하나뿐이면 남는 쪽을 채운다. 그날 Yahoo 행이 없거나, 첫 행이거나, 같은 날의 다른 발행사 분배가 그날 기록과 이미 짝이면 채우지 못하고(위에 더하지 않는다) 대조가 실패한다. Yahoo 마지막 행 뒤의 발행사 분배(미리 올라온 다음 분배)는 짝짓기에 넣지 않는다. Yahoo는 날짜를 늦게 적지 일찍 적지 않으므로, 그런 분배가 늦게 적힌 앞 분배의 기록을 가져가면 앞 분배가 그 위에 한 번 더 보강되기 때문이다. Yahoo 첫 행 앞의 발행사 분배는 넣는다(늦게 적힌 같은 분배를 짝짓는다).

주식 수 기준: 정정 `amount`와 공시 회계연도 합계는 절대 주당 금액이고 Yahoo 값은 항상 오늘의 주식 수 기준이다. 그래서 금액은 기준일(레지스트리 최상위 `sharesAsOf`, 항목별 `sharesAsOf`로 덮어씀. 공시 파일은 최상위 `sharesAsOf`)의 주식 수로 적고, 그 뒤 분할은 원본의 분할 이벤트로 환산한다. 새 분할이 생겨도 레지스트리와 공시 파일을 고칠 필요가 없다.

## 4. 엔진 API (`crates/pbl-engine`, 타입은 `src/engine/types.ts`)

```ts
type RebalanceRule =
  | { kind: 'none' }
  | { kind: 'calendar'; period: 'monthly'|'quarterly'|'semiannual'|'annual' }
  | { kind: 'interval'; months: number }                 // 사용자 지정 주기. 1 이상 1e9 미만의 정수(그 밖은 invalid_rule)
  | { kind: 'band'; bandPct: number; policy: 'full'|'partial' }        // 매 거래일 점검
  | { kind: 'composite'; bandPct: number; policy: 'full'|'partial' };  // 월말 점검 + 1·7월 복원

interface Portfolio { id: string; name: string; weights: Record<string, number>; rebalance?: RebalanceRule; bounds?: Record<string, Bounds> } // 합 100. bounds는 M3(아래 "M3 타입")
interface BacktestOptions {
  start: string; end: string; dataMode: 'extended'|'actualOnly';
  initialUsd: number; monthlyContributionUsd: number;
  rebalance: RebalanceRule; reinvestDistributions: boolean;
  feeBps: number; slippageBps: number; taxRatePct: number;
  fxMode: 'none'|'fxApplied';  real: boolean;
  contributionPolicy?: 'target'|'shortfall'; taxMode?: 'simple'|'korea';   // M3. 없으면 'target', 'simple'
  taxDeductionKrw?: number; dividendWithholdingPct?: number;                // M3 korea. 기본 2_500_000, 15
}
// Rust: run_backtest(&PreparedDataset, &Portfolio, &BacktestOptions) -> BacktestOutcome
//       compare_backtests(&PreparedDataset, &[Portfolio], &BacktestOptions) -> CompareResult
// 브라우저: wasm `Engine.load(dataset_json)`, `Engine.compare(portfolios_json, options_json)`(src/engine-client)
runBacktest(dataset, portfolio, options): BacktestResult | BacktestFailure
compareBacktests(dataset, portfolios, options): { start: string; end: string; results; failures; warnings }
```

### M3 타입 (종목별 상하한, 부족분 우선 납입, 한국 세제)

> **구현 상태:** 상하한(M3-3a), 부족분 납입(3b), korea 세금 경로(3c), 선입선출 참고 열(3d)은 구현됐다. 구현 순서와 근거는 [M3 README](m3/README.md#구현-분해).

```ts
interface Bounds { minPct?: number; maxPct?: number }       // 포트폴리오 안의 비중(%), 합 100 기준
interface Portfolio { /* ... */ bounds?: Record<string, Bounds> }

interface BacktestOptions { /* ... */
  contributionPolicy?: 'target' | 'shortfall';              // 없으면 'target'
  taxMode?: 'simple' | 'korea';                             // 없으면 'simple'
  taxDeductionKrw?: number;                                 // korea만 효력. 없으면 2_500_000
  dividendWithholdingPct?: number;                          // korea 추정만. 없으면 15
}
// 의미가 바뀌지 않는 기존 필드: taxRatePct는 simple에서 기존 세율, korea에서 양도세율(보통 22, 지방소득세 포함)

type FailureReason += 'invalid_bounds';
type WarningCode   += 'bounds_unused' | 'tax_is_estimate';

interface RebalanceEvent { /* ... */ realizedGainKrw?: number; taxKrw?: number }   // korea만. 명목 원화, 부호 있음
interface BacktestResult { /* ... */ taxEstimate?: TaxEstimate }                    // korea만

interface TaxEstimate {
  estimate: true;                       // 항상 true. 화면은 "추정"을 반드시 표시한다
  ratePct: number; deductionKrw: number; withholdingPct: number;
  byYear: {
    year: number;
    realizedGainKrw: number;            // 이동평균법 연간 통산 실현손익(손실 포함)
    taxableKrw: number;                 // max(0, realized − deduction)
    taxKrw: number;                     // = rate × taxable. 연도별 합계가 경로에 실제 낸 세금의 원화 합과 같다
    fifoRealizedGainKrw?: number;       // 같은 거래의 선입선출 참고값. 구현 전(M3-3d)에는 없다. 0으로 채우지 않는다
    fifoTaxKrw?: number;
    dividendKrw: number;                // 그 해 받은 분배금 총액(재투자 여부 무관, 원화 환산)
    withholdingKrw: number;             // dividendKrw × withholdingPct. 경로에는 반영하지 않음
  }[];
  total: { taxKrw: number; fifoTaxKrw?: number; withholdingKrw: number };
  unrealizedGainKrw: { movingAverage: number; fifo?: number };  // 종료일 평가액(원화) − 남은 원가
  basisClipped: boolean;                // 음수 분배로 원가가 0에서 잘린 적이 있으면 true(해석 확정 14.2)
}
```

- 문자열 필드의 알 수 없는 값, 음수나 비유한 `taxDeductionKrw`, `[0, 100)` 밖의 `dividendWithholdingPct`는 `invalid_options`다. 형식은 `taxMode`와 상관없이 항상 검사한다(결과는 `korea`에서만 쓰인다. 이래야 Rust와 Python의 거절 분류가 `taxMode`에 걸려 갈라지지 않는다).
- **없음과 `null`은 다르다.** 필드가 없으면 기본값이다. 값이 JSON `null`이면 없는 것으로 읽지 않고 거절한다. `JSON.stringify`가 `NaN`을 `null`로 쓰므로, 없는 것으로 읽으면 `NaN` 경계가 조용히 사라지고 `NaN` 공제가 250만원이 된다(기존 `lenient_f64`의 규칙과 같은 이유). 옵션의 `null`은 `invalid_options`, `bounds` 안의 `null`이나 틀린 모양(숫자가 아닌 `minPct`, 객체가 아닌 `bounds`와 항목)은 `invalid_bounds`다. 그래서 `bounds`는 `Portfolio` 파싱에서 실패하면 안 된다. 지금 파싱 실패는 `invalid_weights`로 분류되므로, 느슨하게 읽어 두고 상하한 검사에서 판정한다. Python도 같은 분류를 낸다.
- 결과 필드는 해당 모드가 아니면 JSON에 없다(`skip_serializing_if`). 기존 결과의 직렬화는 그대로다.
- `byYear`의 행은 결과의 시작 연도부터 종료 연도까지 빠짐없이 오름차순이다. 사건이나 분배가 없는 해, 첫 납입 전의 해도 0으로 채운 행이 있다.
- `unrealizedGainKrw`의 평가액은 **자산만**이다(재투자 OFF 현금은 원가가 없고 과세 대상도 아니므로 뺀다). 값은 `Σ_a (h_a·κ_종료일 − 남은 원가_a)`다.
- `taxEstimate`와 사건의 원화 필드도 `non_finite_result` 검사 대상이다.
- `tax_is_estimate` 경고는 `taxMode='korea'`인 모든 성공 결과에 붙는다. 고정 문구이고 비교·단일 실행 모두 같다. 화면의 "추정" 표시는 이 경고와 `taxEstimate.estimate`를 근거로 한다. 경고는 코드의 집합으로 비교한다(순서와 문구는 대조하지 않는다).
- 실패 판정 순서(단일 실행): 데이터셋 → 옵션(위 형식 포함) → 비중 → 자산 → 규칙 → **상하한(`invalid_bounds`)** → 구간 → null(korea는 환율도) → 초기금 0의 빈 구간 → CPI → 루프(전액 손실) → 유한성. Python 계산기도 같은 순서다.

### 계산 규칙

- 시작일 종가에 초기금을 목표 비중으로 매수한다(거래비용 적용, 거래 횟수에 미포함). 첫 수익률은 시작일 다음 거래일에 적용. 매수 비용은 일간수익률이 아니지만 TWR 지수에는 들어간다(아래 해석 확정 2).
- 시작·종료일이 휴장이면 시작은 다음 거래일, 종료는 직전 거래일로 맞춘다(`start_adjusted`, `end_adjusted`). 데이터 범위 밖이면 범위로 잘라 쓰고 그렇게 말한다(`start_before_data`, `end_after_data`. 휴장이라고 하지 않는다). 달력에 없는 날(2021-02-30)은 `invalid_options`다.
- 비교군 전체가 같은 시작·종료일을 쓴다. `actualOnly`면 비교군 모든 자산의 `actualFrom` 최댓값과 요청 시작일 중 늦은 날을 공통 시작일로 쓴다. 종료일까지 실제 수익률이 없는 자산(`actualFrom`이 null이거나, 그 다음 거래일이 종료일 뒤)을 든 포트폴리오는 그 포트폴리오만 `no_actual_data`로 거절하고 공통 시작일 계산에서도 뺀다. 나머지는 계산한다. 단일 실행도 같은 이유로 거절한다.
- 일별 순서: ① 자산별 평가액 × (1+r) ② 분배 처리 ③ 납입 ④ 리밸런싱 실행 ⑤ 평가액 기록.
- 달력 리밸런싱: 해당 기간의 마지막 거래일 종가에 실행. 휴장일 달력은 사전에 알려진 정보다. 데이터 마지막 날은 다음 거래일을 알 수 없으므로 실행하지 않는다.
  - quarterly=3·6·9·12월, semiannual=6·12월, annual=12월. interval=시작 월부터 N개월마다 그 달의 마지막 거래일.
- 밴드: 거래일 t 종가로 판정하고 t+1 종가에 실행(미래정보 금지). 자산 a의 비중 `w_a`(분모에 재투자 OFF 현금 포함, 해석 확정 11)는 아래이면 **이탈**이다. 실행일 비중으로 다시 계산하는 것과 `full`/`partial` 정책은 그대로다.
  - 위쪽: `bounds[a].maxPct`가 있으면 `w_a > maxPct/100`, 없으면 `w_a − target_a > bandPct/100`.
  - 아래쪽: `bounds[a].minPct`가 있으면 `w_a < minPct/100`, 없으면 `target_a − w_a > bandPct/100`.
  명시한 경계가 없는 쪽은 기존 식을 **글자 그대로** 쓴다(`|w−target| > bandPct`는 위의 두 부등식의 OR와 부동소수점까지 같다). 경계는 닿는 것만으로는 이탈이 아니다(`>`, `<`는 엄격. 기존 밴드와 같다).
  - `full`: 전체를 목표로 복원. `partial`: 이탈 자산만 목표로 맞추고 차액을 비이탈 자산에 그 평가액 비례로 배분.
- composite: 매월 마지막 거래일 종가 판정 → 다음 거래일 실행, 그리고 1·7월 첫 거래일 종가에 무조건 전체 복원(같은 날 겹치면 1건).
- 거래비용: 체결금액 × (feeBps+slippageBps)/10000을 실행일 종가에 차감. 사후 평가액 `V'`가 `V' = V − c·Σ|w_i V' − h_i| − 세금(V')`를 만족하도록 푼다. 세금도 같은 매도 대금에서 나가므로 방정식에 들어가고, 비용과 세금을 낸 뒤 비중이 정확히 목표에 놓인다. 무비용이면 합계 보존(허용오차 1e-9).
- 세금(단순화, `taxMode='simple'`): 매도 실현이익 × taxRate를 즉시 차감, 평균단가법, 공제 없음(자산 간 손익 상계 없음, 손실 매도는 세금 0). 분배금 자체에는 과세하지 않는다. 최종 청산세 없음. 화면에 단순화 모델임을 표시.
  - `taxMode = 'korea'`이면 매도 실현손익을 **원화로** 잰다. 취득가액(원가)은 자산별 원화 이동평균이고 취득·양도 각각 그 거래일 종가 환율(`fx.usdkrw`)로 환산한다. 실현손익은 한 해(양도일의 달력연도) 안에서 모든 자산을 통산하고, 세액은 `f(X) = taxRate × max(0, X − taxDeductionKrw)`다(`X` = 그 해 실현손익 누적, 손실은 다음 해로 넘기지 않는다). 매도 사건의 세금은 `f(사건 뒤 X) − f(사건 앞 X)`이고 같은 거래일에 매도 대금에서 낸다(손실 매도로 앞서 낸 세금이 줄면 같은 방식으로 돌려받는다). 이 식은 비용과 함께 거래 후 평가액 방정식 안에서 푼다.
- 재투자 OFF: 분배금은 수익률 0 현금으로 쌓고 리밸런싱 때 편입. 합계에는 포함.
- 납입: 매월 첫 거래일 종가에 목표 비중으로 매수(시작일 제외). `TWR`은 현금흐름을 제외한 일간수익률 연결, `MWR`은 XIRR(실제일수/365). 납입액 C의 순매수액은 `C/(1+c)`이고 그 비용은 외부 현금흐름이 아니라 그날 수익률에서 빠진다. 비용의 기준은 그 돈이 들어간 금액이다(해석 확정 9).
  - `contributionPolicy = 'shortfall'`이면 납입 순매수액 `N = C/(1+c)`(엔진 단위, `fxApplied`에서는 `C`가 해석 확정 1의 `C·fx_t/fx_시작일`)를 목표 비중이 아니라 **목표에 못 미친 자산부터** 사서 매도 없이 목표로 다가가는 데 쓴다. ①②단계 뒤 자산 평가액을 `h_a`, 목표를 `t_a`라 할 때 `Σ_a max(0, μ·t_a − h_a) = N`을 만족하는 `μ`를 구하고 자산 a의 매수액은 `buy_a = max(0, μ·t_a − h_a)`다. 비용은 `N`에 `c`를 곱해 지금처럼 그날 수익률에서 뺀다. 매도도 세금도 없고, 원가는 `buy_a`만큼 늘어난다.

### 해석 확정 (엔진 ↔ 독립 계산기 대조)

`scripts/verify_engine.py --compare`에서 두 구현이 갈라진 지점과 그때 정한 규칙이다. 양쪽이 이 문장을 따른다.

1. **표시 단위.** 돈 필드(`finalValue`, `invested`, `totalCost`, `totalTax`, `contributionUsd`, `contributionCash`, 이벤트 금액)는 지표와 같은 기준이다. `fxApplied`면 시작일 환율의 달러(여기에 시작일 환율을 곱하면 그날의 원화), `real`이면 시작일 물가 기준이고 각 금액은 발생일의 환율·CPI로 환산한다. 납입 C는 달러 고정액이므로 `fxApplied`에서 `C·fx_t/fx_시작일`이다. 지표는 원화 기준인데 금액은 달러이면 `twrEnd`와 `finalValue/초기금`이 어긋나고, 항등식 `finalValue = invested − totalCost − totalTax + Σ contributionUsd + contributionCash`는 이 단위에서 성립한다. `contributionCash`는 `fxApplied`나 `real`에서 재투자 OFF 현금의 손익이다.
2. **TWR 시작값.** 지수는 시작일 종가에 `1/(1+c)`이다. 매수 비용은 현금흐름이 아니라 투자자의 손실이므로(납입 비용과 같다), 이후 현금흐름이 없으면 `twrEnd = finalValue/초기금`이다. `CAGR`, `Calmar`도 이 값을 쓴다. 일간수익률이 아니므로 변동성·Sharpe에는 없고 MDD의 고점도 매수 후 지수에서 시작한다. 첫 기간 수익률의 기준도 매수 후 지수이므로(`첫 기간은 시작일 기준`) 기간 수익률의 곱은 `twrEnd·(1+c)`이다.
3. **재투자 ON의 평균단가.** 재투자된 분배금은 그 금액만큼의 매수이므로 원가에 더한다(`y`가 음수면 줄어든다). 가격이 그대로인데 분배금만 받은 자산은 재투자 여부와 무관하게 매도 차익이 0이다. 더하지 않으면 분배금이 차익으로 과세되고 재투자 OFF에서는 과세되지 않아 같은 투자가 다르게 과세된다.
4. **세금 기준 통화.** `fxApplied`의 원가와 차익은 원화 기준이다(달러 손익이 0이어도 환차익이 있으면 과세, 달러 차익이 있어도 원화 손실이면 비과세). 원화 투자자가 실현하는 차익이 그것이다. `real`은 표시만 디플레이트하므로 세금은 명목 차익에 붙는다.
5. **Sharpe·Sortino의 무위험 수익률.** 초과수익 `r−rf`의 양쪽은 같은 기준이다. `real`은 T-bill도 디플레이트해 초과수익이 `(r_명목−rf)·cpi_{t−1}/cpi_t`이다. 인플레이션이 T-bill에 대한 부족분으로 잡히면 안 된다. `fxApplied`의 rf는 환산하지 않은 비율 그대로 쓴다. 데이터셋에 원화 무위험 금리가 없어 T-bill 금리를 대용으로 쓰는 것이고, 환산하면 투자자가 실제로 지는 환위험이 Sharpe에서 사라진다.
6. **시작일만 든 기간.** 시작일이 그 달(해)의 마지막 거래일이면 그 기간에는 수익률이 없으므로 월간·연간 표에 넣지 않는다(0%로 만들지 않는다).
7. **초기금 0(납입만).** 허용한다. 첫 납입 전에는 돈이 없어 수익률도 없으므로 그 거래일은 0%로 치지 않고 모든 통계에서 뺀다. 첫 납입이 시작일 매수 역할을 하므로 첫 납입일 다음 거래일부터의 일간수익률로 변동성·Sharpe·Sortino·MDD·기간 수익률·Rolling을, 첫 납입일부터의 달력일로 `CAGR`을 계산한다. 그 결과는 첫 납입일을 시작일, 납입액을 초기금으로 한 실행과 같다. 상관계수와 신뢰도도 첫 납입일 다음 거래일부터 센다(돈이 없던 달과 등급은 들어가지 않는다). 결과의 `start`와 `interval` 기준 월은 요청 구간 그대로이고, 초기금이 0이면 항상 `zero_capital_days` 경고가 나온다. 그 일수는 시작일을 포함해 첫 납입일 전까지의 거래일 수다. 구간에 첫 납입일 다음 거래일이 없으면 `empty_range`로 실패한다. 초기금과 납입이 모두 0이면 `invalid_options`.
8. **거래 횟수(`tradeCount`).** 실제로 돈을 옮긴 리밸런싱 이벤트 수다. 시작일 매수·납입·자산별 체결 건수는 세지 않는다. 체결액 합계가 평가액의 1e-10 이하인 점검은 이벤트가 아니다(비용·세금 없음).
9. **일간수익률 계산.** 그날을 시장 움직임과 비용으로 나눠 잇는다. `V`를 ①②단계 뒤 납입 전 평가액, `F`를 납입액, `K`를 그날의 납입 비용·체결 비용·세금 합계라 하면 `1+R = (V/V_{t−1}) · (V+F−K)/(V+F)`다. 비용은 그 돈이 나간 금액, 곧 납입까지 포함한 금액에 대한 비율로 잰다. `K`를 `V_{t−1}`로 나누면 납입 비용이 그 포트폴리오보다 클 때 일간수익률이 −100% 아래로 내려가 지수가 음수가 되고, TWR이 초기금 크기에 따라 움직인다. 납입이 없는 날에는 `(V−K)/V_{t−1}`로 같다. `F`가 `V`보다 훨씬 크면 그날의 비용 비율은 `c/(1+c)`에 가까워져 시작일 매수(해석 확정 2)와 이어진다. 납입 비용의 크기는 여전히 `F/(V+F)`에 비례하므로 같은 납입에서 초기금이 작을수록 TWR이 조금 낮다. 이 값은 투자자가 낸 비용이 실제로 그만큼 크기 때문이다.
   계산 순서: `R = m − (1+m)·K/(V+F)`, `m = 시장손익/V_{t−1}`로 돈에서 바로 구한다. `V_t/V_{t−1} − 1`은 T-bill의 1e-6 수준 수익률에서 유효숫자가 8자리쯤 사라지기 때문이다. 초과수익은 포지션별로(`h_a`·`cash`는 그날 ①단계 전, 곧 전일 종가의 포지션) `Σ h_a·(r_a−rf)/V_{t−1} + cash·((fx_t/fx_{t−1}−1) − rf)/V_{t−1} − (1+m)·K/(V+F)`로 합한다(환율이 있으면 `r_a` 자리에 원화 수익률. 재투자 OFF 현금의 수익률은 환율 변화뿐이고 `fxMode`가 `none`이면 `fx_t/fx_{t−1}−1 = 0`이다). `r_a = rf`인 포지션은 정확히 0을 보탠다. 2020-06 이전 SGOV처럼 수익률이 rf와 같은 자산은 초과수익이 정확히 0이고 Sharpe·Sortino는 0/0이므로 `null`이다.
   초과수익이 반올림 수준에서 일정하면(표본표준편차 ≤ 1e-13 × 최대 |초과수익|) 나눌 위험이 없으므로 Sharpe·Sortino 모두 `null`이다. 재투자 OFF의 현금 부족분, `fxApplied`의 환율, 납입 비용이 만드는 초과수익은 실제 값이라 숫자로 남는다.
10. **전액 손실.** 첫 자금이 들어온 뒤 어느 날 ①②단계 뒤 평가액이 0 이하가 되면(재투자 OFF의 음수 현금 포함) 그 뒤의 수익률이 0/0이므로 `total_loss`로 실패한다. 마지막 거래일이어도, 같은 날 납입이 있어도 같다. 납입이 손실을 지우면 안 되고 결과가 종료일에 따라 갈리면 안 된다. ④단계(리밸런싱)의 비용과 세금이 평가액을 모두 가져가 그 뒤 평가액이 0 이하가 되는 경우도 같은 날의 `total_loss`다(재투자 OFF의 음수 현금에 −100%에 가까운 분배가 겹친 극단 입력에서 나온다. 종료일이 그날이어도 그 뒤여도 사유가 같다). 일부 자산의 −100%는 포트폴리오에 평가액이 남으므로 정상 계산한다. 첫 납입 전의 −100%는 돈이 없었으므로 영향이 없다.
11. **그 밖의 확정.** `Portfolio.rebalance`가 있으면 `options.rebalance`보다 우선한다. interval은 시작 월을 첫 해당 월로 센다. 밴드 이탈 판정의 비중 분모에 재투자 OFF 현금을 포함한다(실계좌는 예외로 현금을 뺀다, §8.5 P4). partial의 이탈 자산 목록은 판정일 t에 정하고 금액은 실행일 비중으로 계산한다. composite는 같은 날 겹치면 전체 복원이 이기고, 그 사건은 `composite_restore`이며 겹친 월말 점검의 판정일(`decisionDate`)을 남긴다(점검이 없었으면 null). 거래일이 하나뿐인 구간은 수익률이 없어 `empty_range`로 실패한다.

#### 해석 확정 12 (상하한)

1. **의미.** `bounds`는 이탈 판정의 임계값을 자산별로 바꿀 뿐이다. 이탈하면 목표 비중으로 복원한다(`full`은 전체, `partial`은 이탈 자산을 목표로, 나머지는 그 평가액 비례). 경계 값으로 복원하지 않는다(Q1).
2. **적용 규칙.** 판정을 하는 규칙은 `band`와 `composite`(월말 점검)뿐이다. `none`·`calendar`·`interval`에서 `bounds`가 있으면(자산 하나라도 `minPct`나 `maxPct`가 있으면) 효력이 없고 `bounds_unused` 경고를 낸다(실패가 아니다. 규칙만 바꿔 보는 사용이 흔하다). `composite`의 1·7월 복원은 경계와 무관하게 전체 복원이다. (Q2)
3. **검증(`invalid_bounds`).** 키는 비중이 0보다 큰 보유 자산이어야 한다(0 비중·없는 자산·알 수 없는 id는 실패). 값은 유한수이고 `0 ≤ minPct ≤ target% ≤ maxPct ≤ 100`(`target% = weights[a]/합 × 100`, 비교 허용오차는 비중 %p 단위 1e-9이고 `minPct ≤ target%`, `target% ≤ maxPct`에만 적용한다. `0 ≤ minPct`와 `maxPct ≤ 100`은 정확히 비교한다). 목표가 경계 밖이면 매일 이탈이 되므로 거절한다. `{}`(경계 없음)과 양쪽이 모두 없는 항목(`{"A": {}}`)은 통과하고 효력이 없다. 항목에 `minPct`, `maxPct` 외의 키가 있으면 오타가 조용히 사라지지 않도록 `invalid_bounds`다. 이 검사는 `weights`가 올바른 뒤에 하고, 규칙과 상관없이 한다(`none`·`calendar`·`interval`에서도 잘못된 경계는 실패다. 경고 `bounds_unused`는 올바른 경계에만 붙는다). `compare`에서는 그 포트폴리오만 실패하고 공통 시작일 계산에서도 뺀다(`invalid_weights`와 같다).
4. **partial의 한계.** 이탈하지 않은 자산의 평가액 비례 배분이 그 자산을 자기 경계 밖으로 밀 수 있다. 목표 [40, 30, 30], 보유 [50, 35, 15], `A.maxPct = 45`, `B.maxPct = 40`, `C.minPct = 10`이면 A만 이탈하고, 나머지 60을 35:15로 나눠 B가 42가 되어 곧바로 자기 상한을 넘는다. 다음 거래일에 다시 판정하고 사건이 이어질 수 있다. 기존 밴드도 같은 성질이므로 막지 않는다. 불변식은 "거래 후 모든 자산이 경계 안"을 요구하지 않는다.
5. **마지막 거래일.** 데이터 마지막 날 판정은 실행할 다음 거래일이 없어 사건이 없다(기존과 같다).
6. **실행일 납입과의 관계.** ③이 ④보다 앞이므로 판정 다음 날이 납입일이면 납입 뒤 보유로 실행한다. `shortfall`의 납입은 이탈을 없앨 수 있고(목표 50/50, `bandPct` 5, 보유 130/100, 다음 날 납입 100이면 35와 65를 사서 납입 뒤 정확히 165/165), 그때 체결액이 문턱 이하이면 사건이 없다(해석 확정 8). 기존 규칙의 결과이고 정상이다.

숫자 예시(골든 후보 `bounds_asymmetric_max_triggers_where_band_does_not`): 목표 A 60 / B 40, `band` full, `bandPct` 10(구간 50~70), `bounds.A.maxPct = 65`. A가 3거래일 연속 +10%, B 0%이면 A 비중이 66.00→0.62264, 72.6→0.64476, 79.86→0.66628이다. 3일째 종가에 65%를 넘으므로(0.66628 > 0.65) 4일째 종가에 사건이 난다. 4일째 A가 또 +10%이면 실행 직전 비중 0.68712이고 평가액 127.846이 A 76.7076, B 51.1384로 복원된다(무비용). `bounds`가 없으면 4일째 0.68712 < 0.70이라 사건이 없다.

#### 해석 확정 13 (부족분 우선)

1. **수준 채우기.** `μ`는 `h_a/t_a`(목표 대비 보유 배율)가 가장 낮은 자산부터 같은 배율까지 끌어올리는 수준이다. `Σ max(0, μ t_a − h_a)`는 `μ`에 대해 연속이고 0 이후 엄격 증가하므로 `N > 0`이면 해가 유일하다. 동률이나 순서에 따른 임의성은 없다.
2. **성질.** (a) `μ ≤ H + N`(`H = Σ h_a`, 현금 제외)이라 매수한 자산은 납입 뒤 비중이 `t_a`를 넘지 않는다. (b) 어느 자산도 `t_a(H+N)`를 넘지 않으면 `μ = H+N`이고 납입 뒤 보유가 정확히 목표 비중이다. (c) 초기금이 0인 첫 납입(`H = 0`)과 모든 자산이 목표 비중대로일 때는 `'target'`과 같다.
3. **현금.** 재투자 OFF의 현금은 `H`에 들지 않고 납입에서 쓰지 않는다(지금도 납입은 현금을 건드리지 않고, 현금은 리밸런싱 때 편입된다). 그래서 "목표 대비"는 자산만의 합 `H`가 기준이다.
4. **순서.** ③ 납입은 ④ 리밸런싱보다 앞이고, 같은 날 사건이 있으면 납입 뒤 보유로 판정·실행한다(기존 순서 그대로). 밴드 판정(`decide`)은 그날 종가의 납입 뒤 보유로 한다.
5. **비교 대안.** 부족분에 비례해 나누기(`buy_a ∝ deficit_a`)는 가장 낮은 자산을 덜 채운다. 보유 [60, 30, 10], 목표 [0.5, 0.3, 0.2], N = 14일 때 수준 채우기는 B 2.4, C 11.6(보유 [60, 32.4, 21.6])이고 비례는 B 3.46, C 10.54다. 수준 채우기는 `h/t`의 최솟값을 최대화하는 유일한 방법이다(Q4).

숫자 예시(골든 후보 `contribution_shortfall_water_fill`): 보유 [60, 30, 10], 목표 [0.5, 0.3, 0.2], 무비용. `N=6`이면 μ=80, C만 6을 사서 [60, 30, 16]. `N=14`이면 μ=108, B 2.4와 C 11.6으로 [60, 32.4, 21.6]. `N=30`이면 μ=130, A 5·B 9·C 16으로 [65, 39, 26](목표 비중 그대로). 같은 보유에서 `'target'`은 N=14에 [67, 34.2, 12.8]을 만든다(이탈이 줄지 않는다).

#### 해석 확정 14 (원가·환율·단위)

1. **원화 환산 계수.** 날짜 인덱스 `i`의 `κ_i`는 엔진 단위 1이 몇 원인지다. `fxMode='none'`이면 엔진 단위가 달러이므로 `κ_i = fx_i`, `fxApplied`이면 엔진 단위가 시작일 환율의 달러이므로 `κ_i = fx_시작일`(상수)이다. 어느 모드든 원화 금액은 `(엔진 금액) × κ_i`이고 `fxApplied`의 원화 원가·차익은 `simple`과 같은 값이다(해석 확정 4).
2. **원가 갱신(자산별 `B_a`, 원화).** 시작일 매수·납입 매수·리밸런싱 매수·재투자 ON의 분배 재투자는 매수 금액(엔진 단위) × `κ_i`를 더한다(재투자 OFF의 분배는 현금으로 나가고 `B_a`를 바꾸지 않는다. 음수 분배도 같다)(해석 확정 3의 재투자 규칙과 같다). 매도하면 `B_a`를 남는 비율만큼 줄인다. 비용은 원가에 넣지 않고 양도차익에서도 빼지 않는다(`simple`과 같다). 음수 분배(`y < 0`, 재투자 ON)가 원가를 줄일 때 `B_a`는 0 아래로 내려가지 않는다. 방정식의 해 유일성이 `B_a ≥ 0`을 전제로 하기 때문이다. T-bill 음수 금리는 여기에 닿지 않고, 데이터셋 검사가 허용하는 극단값(`y = −0.5` 등)을 위한 규칙이다. 잘림은 줄일 금액이 남은 원가보다 **엄격히** 클 때만이다(같으면 0이 되어도 잘린 것이 아니다). 잘리면 `taxEstimate.basisClipped`가 true다. 이동평균 원가가 잘린 경우뿐 아니라 선입선출 로트 원가(해석 확정 16.3)가 잘린 경우에도 true다(매도 뒤에는 로트 원가 합이 `B_a`보다 작을 수 있어 한쪽만 잘릴 수 있다). 선입선출 열은 M3-3d에서 생겼으므로 같은 입력의 이 값이 그 전후로 달라질 수 있다. `simple`의 원가에는 이 하한이 없으므로(호환) 잘린 실행은 해석 확정 15.5의 관계에서 제외한다.
3. **실현손익.** 자산 a를 엔진 단위 `S_a`만큼 팔면 `realized_a = S_a·κ_i − (S_a/h_a)·B_a`. 부호가 있다(손실 매도는 음수).
4. **환율이 없으면.** `korea`는 `fxMode`와 상관없이 구간의 `fx.usdkrw`가 모두 있어야 한다. null이 있으면 `null_gap`이다(`fxApplied`의 기존 검사와 같은 형식).
5. **`real`.** 세금은 명목 원화로 계산하고(해석 확정 4) 공제도 명목 금액 그대로다. 표시 금액만 그날 CPI로 환산한다. `KRW` 필드(`taxKrw`, `realizedGainKrw`, `taxEstimate`)는 환산하지 않는 명목 원화다.
6. **현금의 환차익.** 재투자 OFF 현금의 환율 손익은 매도가 아니므로 과세하지 않는다.

#### 해석 확정 15 (연간 통산과 방정식)

1. **연도.** 양도일(사건 날짜)의 달력연도로 `X`를 센다. 시작일이 해 중간이어도 그 해 `X`는 0에서 시작하고 공제는 한 해분 전액이다. 종료일에 미실현 이익이 있어도 청산세는 없다(`simple`과 같다).
2. **사건 세금.** 같은 거래일 사건 하나가 여러 자산을 팔면 `X`는 그 사건의 실현손익 합만큼 한 번에 바뀌고, 세금은 `f(X+Δ) − f(X)`다. 자산 간 상계는 사건 안에서도 일어난다. 사건이 없는 해의 세금은 0이다.
3. **환급.** 사건 세금은 음수일 수 있다(`X`가 줄어 `f`가 줄 때). 이 경우 거래 후 평가액이 `total − cost + 환급`이 된다. 연말 `Σ 사건 세금(원화) = f(X_연말)`가 정확히 성립한다(연도별 세액이 "한 해의 최종 세액"과 같다).
4. **방정식.** 거래 후 평가액 `V'`는 `V' = V − c·Σ|w_a V' − h_a| − tax(V')`, `tax(V') = [f(X + Δ(V')) − f(X)] / κ_i`, `Δ(V') = Σ_{팔린 a}(h_a − w_a V')·(κ_i − B_a/h_a)`의 해다. 우변 − 좌변 `R(V')`는 `c + taxRate < 1`이면 `V'`에서 엄격 감소한다(손실 매도의 기울기는 −1을 더 키우고, 이익 매도는 `taxRate·w_a·(이익률) ≤ taxRate·w_a`만 덜어낸다). 따라서 해가 유일하다. 해의 구간은 `[0, total + 환급 상한/κ_i]`이고 환급 상한은 그 해 지금까지 낸 세액 `f(X)`다(**`[0, total]`이 아니다**. 환급이 비용보다 크면 `V' > total`일 수 있다). 고정점 반복(`V' ← V − cost − tax`)은 손실이 큰 자산(`B_a/(h_a κ_i)`가 크면 기울기가 1을 넘는다)에서 수렴이 보장되지 않으므로 구간 이분법이나 그와 같은 보장이 있는 방법으로 푼다. 이는 Rust와 Python 모두에 적용된다.
5. **`simple`과의 관계.** 같은 거래·`fxApplied`·공제 0·실현 손실 없음·원가 잘림 없음이면 `korea`와 `simple`의 세금은 같다(해석 확정 4가 원화 원가를 이미 쓰므로). 차이는 공제, 연간 통산(손실 상계), 환급, `fxMode='none'`에서의 원화 기준뿐이다. 이 관계를 차등 불변식으로 쓴다(INV-39).
6. **금액 필드.** `RebalanceEvent.tax`는 표시 단위 달러(부호 있음), `taxKrw`는 명목 원화, `realizedGainKrw`는 그 사건의 통산 대상 실현손익이다. `totalTax`는 사건 `tax`의 부호 있는 합이다. 항등식 `finalValue = invested − totalCost − totalTax + Σ contributionUsd + contributionCash`는 그대로 성립한다. **`totalTax ≥ 0`과 `tax ≥ 0`은 `korea`에서 보장하지 않는다.** 연도별 원화 세액은 0 이상이지만, 환율이 다른 날 낸 세금과 돌려받은 세금을 달러로 합치면 음수가 될 수 있다(예: 환율 1500에서 1,650,000원 → 1,100달러, 환율 1000에서 환급 1,320,000원 → 1,320달러, 합 −220달러, 같은 해 원화 합은 +330,000원).

숫자 예시(골든 후보. 모두 `fx` 1000 고정, 세율 22%, 무비용, 목표 50/50, 납입 없음, 월간 달력 리밸런싱이고 정확 산술로 확인했다. 달의 마지막 거래일 실행은 다음 거래일이 데이터셋에 있어야 하므로, 골든 데이터셋에는 다음 달 행을 두고 필요하면 `options.end`로 구간을 자른다):
- `korea_tax_single_sale_deduction`: 초기금 24,000, 첫날 A +100%·B −50%로 A 24,000(원가 12,000)·B 6,000. 공제 2,500,000원. A만 판다. `V' = 30,000 − 0.22·(9,500 − 0.25V')`이므로 `V' = 27,910/0.945 = 29,534.3915`, 판 금액 9,232.8042, 실현 4,616.4021달러, 과세표준 2,116.4021달러, 세금 465.6085달러(465,608.47원). 같은 거래를 `simple` 22%로 풀면 `V' = 28,952.38`, 세금 1,047.62달러다.
- `korea_tax_refund_raises_post_value`: 공제 0, 초기금 100,000. 1월 말 A +100%이면 `V' = 147,089.9471`, 세금 2,910.0529달러, 실현 13,227,513.23원. 2월 말 A −60%·B −90%이면 평가액 36,772.4868에서 A를 손실 매도한다(이익률 −0.25). 실현 −2,684,123.12원, 세금 **−590.5071달러**, `V' = 37,362.9939 > 36,772.4868`. 연 합계 2,319,545.82원 = `0.22 × (13,227,513.23 − 2,684,123.12)`.
- `korea_tax_year_boundary`(달력 규칙은 1월 첫 거래일에 실행하지 않으므로 이 사례만 `band`): 12월 마지막 거래일과 다음 해 첫 거래일의 매도는 서로 다른 해라 공제를 각각 받는다.

#### 해석 확정 16 (선입선출 참고 열)

1. **경로 불변.** 선입선출(FIFO)은 같은 거래에서 세금을 다시 계산해 `taxEstimate`의 참고 열에만 쓴다. 매도 금액과 평가액 경로는 이동평균 기준이다(결정 기록: 두 값의 차이를 보여 주는 것이 안전하다).
2. **로트.** 자산별로 로트(현재 가치 `v_j`, 원화 취득가 `C_j`)를 쌓는다. 언제나 `Σ_j v_j = h_a`이고, 시장 움직임은 모든 로트에 같은 배수로 걸린다(①단계의 `1 + 움직임`, `fxApplied`는 환율 포함). 매수(시작일, 납입, 리밸런싱 매수)는 그날의 로트를 더한다(`v = 금액`, `C = 금액 × κ_i`). 구현은 주식 수와 가격 지수로 해도 되지만 이 값과 같아야 한다. 가격 지수가 0이 되는 날(`−100%`)이 있으므로 지수로 나눠 수량을 구하는 구현은 그날을 따로 처리해야 한다.
3. **분배.** `y > 0`이고 재투자 OFF이면 모든 `v_j`를 `1/(1+y)`배 한다(현금으로 나간 몫). `y > 0`이고 재투자 ON이면 같은 축소 뒤 그날의 로트를 더한다(`v = paid`, `C = paid × κ_i`). 합은 재투자 전 `h_a`와 같다. `y < 0`이고 재투자 ON이면 `v_j`는 그대로이고 줄어드는 원가 `|paid|·κ_i`를 각 로트의 `C_j`에 비례해 나눈다(이동평균의 `B_a`와 같은 금액, 합계 0에서 멈춘다). `y < 0`이고 재투자 OFF이면 `paid`가 음수이므로 `v_j`가 `1/(1+y)`배로 커지고 원가는 그대로다.
4. **매도.** 가장 오래된 로트부터 가치 `S_a`만큼 소진한다. 양도차익 = 매도 대금(원화) − 소진한 비율만큼의 `C_j`. 연도별 통산, 공제, 세율은 이동평균과 같다.
5. **가치가 0인 로트.** `−100%`로 `v_j = 0`이 된 로트는 큐에 남는다. 그 뒤 그 자산을 팔면 가장 먼저 소진되어 `C_j` 전액이 손실로 실현되고 매도 금액은 쓰지 않는다. 팔지 않으면 미실현 손실로 남는다.
6. **단일 로트 동치.** 한 자산의 로트가 하나뿐이면(시작일 매수뿐, 분배 재투자 없음, 이후 매수 없음) FIFO와 이동평균은 같은 값이다. 가격 상승기에 매수를 추가했다면 FIFO의 차익이 이동평균보다 크다.
7. **보존.** `누적 실현손익 + 미실현손익`의 합은 방법과 무관하다(모두 `매도 대금 + 종료일 평가액 − 총 취득가`이므로). 그래서 `unrealizedGainKrw`를 두 방법 모두 낸다. 예외: 음수 분배로 원가가 0에서 잘린 실행(`basisClipped`)은 두 방법의 잘림 금액이 다를 수 있어 보존을 요구하지 않는다.

숫자 예시(골든 후보 `korea_fifo_vs_moving_average`, 위와 같은 전제에 공제 1,000,000원): 1월 마지막 거래일에 시작, 초기금 20,000, 월 납입 20,000, 2월 첫 거래일에 A +100%와 납입으로 A 30,000(원가 20,000)·B 20,000, 2월 마지막 거래일에 복원하고 그날로 끝낸다(데이터셋에는 3월 첫 거래일 행이 있어야 복원이 실행되고, `options.end`를 2월 마지막 거래일로 두어 3월 납입이 들어오지 않게 한다). `V' = 49,847.7509`, A 매도 5,076.1246. 이동평균 실현 1,692,041.52원, 세금 152,249.13원. FIFO는 같은 매도가 첫 로트(가치 20,000, 취득가 10,000,000원)의 일부만 소진해 실현 2,538,062.28원, 참고 세금 338,373.70원이다. 평가액 경로는 이동평균 기준 그대로다.

#### 해석 확정 17 (분배금 원천징수 추정)

`dividendKrw`는 그 해 모든 자산이 낸 분배금을 `κ_i`로 환산해 더한 값이다. 분배금(엔진 단위)은 ②단계의 `paid = h·y/(1+y)`(재투자 ON·OFF 모두)이고, `y < 0`인 날은 받은 돈이 아니므로 넣지 않는다. `withholdingKrw = dividendKrw × withholdingPct/100`(기본 15%, 한미 조세조약 일반 세율). 이것은 **표시용 추정**이며 평가액 경로, 세금, 비용에 반영하지 않는다(결정 기록). T-bill 이자 구간(SGOV)은 미국 원천징수가 면제될 수 있지만 확인하지 못해 같은 비율로 일괄 추정하고, 화면 문구에 경로 미반영과 이 한계를 적는다(Q6).

#### 해석 확정 18 (기간 수익률의 `partial`, Rolling, MDD 동률)

M2 뒤에 독립 계산기가 이 세 곳을 계약 문장만으로 새로 쓰면서 정했다. Rust와 Python이 같은 규칙을 따른다(대조 `periodPartial`·`rolling`).

1. **`PeriodReturn.partial`.** 기간은 기준이 이전 기간의 마지막 거래일 종가이고 달력이 그 기간의 마지막 거래일을 확인해 줄 때 온전하다. 첫 기간은 시작일(초기금 0이면 첫 납입일)에 시작하므로, 시작일과 같은 달(해)에 있으면 `partial`이다. 시작일이 달의 첫 거래일이어도 그렇다(시작일의 수익률이 들어 있지 않다). 시작일이 달의 마지막 거래일이면 다음 달이 첫 기간이고 온전하다. 마지막 기간은 종료일 다음 행이 다른 기간에 있어야 온전하다. 종료일이 데이터의 마지막 행이면 다음 거래일을 알 수 없으므로 `partial`이다(달력 리밸런싱과 같은 원칙). 사이의 기간은 항상 온전하다. 한 기간이 첫째이자 마지막일 수 있다.
2. **Rolling.** 윈도 길이 `W`(756, 1260)는 일간수익률의 개수다. 표본은 월말 거래일(다음 행이 다른 달에 있는 행, 데이터의 마지막 행은 아니다)이고, 그 날까지 첫 자금 행부터 `W`개의 수익률이 있어야 한다. 윈도의 CAGR은 `(지수_끝/지수_기준)^(365.25/달력일수) − 1`이고 기준은 윈도 첫 수익률 직전 행의 TWR 지수, 달력일수는 두 행의 날짜 차이다(첫 윈도의 기준은 첫 자금 행의 매수 후 지수, 해석 확정 2). 변동성은 윈도 안 `W`개 일간수익률의 표본표준편차 × √252다. 실행 기간이 `W`보다 짧으면 표본이 없다. Rolling CAGR은 기간 수익률처럼 시작 매수 비용을 지니지 않는다(첫 윈도의 기준이 매수 후 지수라 `W`개 수익률로 끝난 첫 표본은 머리 숫자 `CAGR`과 비용만큼 다르다). 데이터의 마지막 행은 월말이어도 표본에서 빠지고 다음 업데이트에 들어온다(월간 수익률 표는 그 행을 `partial`로 싣는다).
3. **MDD 동률.** 고점은 지수가 직전 고점을 **엄격하게** 넘을 때만 바뀌므로, 같은 수준의 고점이 여럿이면 가장 이른 행이 고점일이다. 최대 낙폭은 더 깊어질 때만(엄격) 바뀌므로 같은 깊이가 여럿이면 가장 이른 저점이다. 회복일은 저점 다음 행부터 지수가 고점 수준 **이상**이 되는 첫 행이다(정확히 닿는 것도 회복).

#### 해석 확정 19 (대조 프로토콜: 엄격 규칙)

엔진 결과를 대조 기록으로 바꾸는 일은 Rust `run_cases`가, 비교는 `scripts/verify_engine.py`가 맡는다. 비교 규칙은 그 파일의 필드 카탈로그(`FIELD_CATALOG`) 한 곳에만 있다.

1. **사례 분류.** 사례 행렬(`engine_cases.json`)의 모든 사례가 `"record": "extended"`다. 행렬을 만드는 `build_cases()`만 쓰고, Rust와 Python의 실행기는 읽기만 한다. 값이 없거나 `extended`가 아니면 둘 다 실행을 거부한다. 옵션에 따라 기록을 줄이는 분류는 없다(예전에는 M3 옵션·`bounds`가 없는 사례를 `base`로 두어 두 언어가 함께 필드를 떨어뜨려도 통과했다). 성공 기록은 이 값을 `record` 필드로 되돌려 싣는다. 줄인 기록을 가진 사례는 없고, 필드를 갖지 않아도 되는 것은 이름 붙은 레거시 출력(아래 4)뿐이다.
2. **카탈로그.** 필드마다 비교 방식(정확 일치, 허용오차, 맵, 집합, 순서열 등)을 적는다. 카탈로그의 모든 필드는 양쪽 기록에 필수다(`mddRecoveryDays`·`rebalances`·`taxEstimate`·`warningCodes` 포함). `mddRecoveryDays`는 정확 일치로 비교하고 Python은 저점일과 회복일 사이의 달력 일수를 날짜로 직접 센다(회복이 없으면 둘 다 null). 사건의 숫자열(`trades`, `preWeights`, `postWeights`)은 길이를 먼저, 그다음 항목별로 허용오차 안에서 비교한다. `rolling`의 `window`는 정확 일치다.
3. **엄격.** 성공 기록에서 카탈로그의 필수 필드가 어느 한쪽에 없거나, 카탈로그에 없는 필드가 어느 한쪽에 있으면 사례·필드 이름과 함께 차이로 센다. 중첩도 같다: `periodPartial`은 `annualReturns`·`monthlyReturns`, `rolling`은 `3y`·`5y`(각각 `window`·`dates`·`cagr`·`volatility`), 리밸런싱 사건(모든 필드가 필수다. `realizedGainKrw`·`taxKrw`는 korea 사례에서 숫자, 그 밖의 사례에서 null이며 키는 항상 있어야 한다. 어느 쪽이든 빠지거나 둘이 함께 빠져도 차이다. 어떤 사례가 korea인지는 사례 행렬의 `options.taxMode`가 정한다. 대조 명령은 언제나 행렬을 읽는다. 행렬 없이 부르는 단위 시험만 이 구분을 적용하지 않는다), `taxEstimate`의 키(korea 사례에서 null이면 차이, 그 밖에서 값이 있으면 차이). Rolling의 표본 날짜와 각 열의 길이가 다르면 짧은 쪽에 맞춰 자르지 않고 차이다.
4. **레거시 예외.** 한쪽에만 있는 키를 건너뛰는 관용은 이름 붙은 레거시 출력에만 남는다. 지금은 `ts-2026-11-05`(고정된 TS 기록. `record`·`mddRecoveryDays`·`periodPartial`·`rolling`·`rebalances`·`taxEstimate`·`warningCodes`가 없다) 하나이고, 대조 명령에서 `--engine-legacy`·`--reference-legacy`로 그 쪽 출력에만 지정한다. 지정하지 않은 쪽과 이름이 면제하지 않는 필드는 엄격하다.
5. **wasm 엔진.** 브라우저가 쓰는 wasm 엔진도 같은 프로토콜로 대조한다. `src/engine-client/scenarios/wasmCases.test.ts`가 브라우저 쪽에서 조립한 결과(메타 JSON + typed array, 배열은 일반 목록으로)를 `PBL_WASM_RESULTS_OUTPUT` 파일로 쓰기만 하고, `run_cases --from-results <파일>`이 사례마다 `BacktestOutcome::from_value`로 엄격하게 읽어(필드가 없거나 모르는 필드가 있거나 `rebalanceRule`에 없는 부분이 있으면 사례 이름과 함께 실패) 같은 대조 기록(`engine_output_wasm.json`)으로 바꾼다. 그 뒤 `verify_engine.py --compare --engine-label wasm`이 Python 계산기와 맞댄다. 결과를 대조 기록으로 바꾸는 코드는 Rust 한 곳이고 TS에는 변환·비교 코드가 없다. 읽기는 일별 시계열의 길이(`dates`, `dates × assetIds`)와, 시계열이 메타데이터 숫자에 맞물리는지(`twr` 끝 = `twrEnd`, `value` 끝 = `finalValue`, `drawdown` 최저 = `mdd`, 날마다 `weights` 합 + `cashWeight` = 1)도 확인한다. 일별 시계열의 개별 값은 어떤 대조 기록에도 없다. 알려진 한계: 신뢰도 구간(`reliability.segments`)의 선택 메타데이터(`sourceId`, `sourceLabel`, `note`, `staleDays`)는 엔진이 없으면 생략하므로 읽기가 빠진 것을 구별하지 못하고, 어떤 대조 기록에도 없어 비교도 잡지 못한다.
6. **결과 키 집합.** 대조 기록은 결과의 모든 필드를 싣지 않는다(일별 시계열, 입력의 되풀이, 표시 문구 등). 그래서 결과의 모든 키(중첩 포함)는 "대조 기록에 든 키" 또는 "비교 안 함"(이유 한 줄) 중 하나로 `crates/pbl-engine/src/bin/run_cases.rs`의 `RESULT_FIELDS`에 적힌다. `cargo test`(그리고 `npm run check`)가 실제 결과의 키 집합과 대조 기록의 키 집합을 이 표와 맞대어, 결과 타입에 필드를 더하거나 빼거나 이름을 바꾸고 표를 고치지 않으면, 또는 기록이 표가 설명하지 못하는 키를 싣으면 실패한다. 이 시험은 표본 결과가 모든 선택 필드를 가질 때만 그 필드를 볼 수 있으므로 표본은 korea 모드(세금 추정, 선입선출 열, 사건의 손익)로 돈다. 거부된 실행(`BacktestFailure`)도 같은 방식의 표(`FAILURE_FIELDS`)로 고정한다. 알려진 한계: 표본에서 값이 없는 선택 필드(`None`이라 직렬화에서 빠지는 새 필드)와 표본에서 빈 배열인 새 객체 배열 필드(잎으로 보인다)는 이 시험이 볼 수 없다. 사건의 `postCashWeight`는 규칙 상수(리밸런싱이 현금을 모두 보유 자산으로 쓸어 담는다)라 양쪽이 0이고, 이 비교는 그 규칙의 확인이지 독립 계산이 아니다.
7. 계산 규칙은 바뀌지 않는다. 이 절은 무엇을 어떻게 맞대는지만 정한다.

#### 가정 목록

모든 실현손익은 이 포트폴리오뿐이다(다른 계좌·종목의 양도차익 무시). 매년 공제 250만원 전액 사용, 손실 이월공제 없음, 수수료·슬리피지를 양도차익에서 빼지 않음, 분배금은 종합과세·금융소득 종합과세 미반영, 거래일 종가 환율을 기준환율 대신 사용, 증권사 대행 신고와 납부 시점(다음 해 5월)은 모델링하지 않고 양도일에 낸 것으로 본다, 재투자 분배금의 취득가는 분배일 종가 환율, 세법 변경 미반영. 세무 자문이 아니다.

#### 경계 사례 (M3)

| 영역 | 사례 | 규칙 |
|---|---|---|
| 상하한 | `minPct = target%`, `maxPct = target%` | 통과. 목표에서 조금이라도 벗어나면 이탈(엄격 부등호) |
| 상하한 | 경계 위에 정확히 걸림 (`w == maxPct/100`) | 이탈 아님. 합성 수익률로는 잡기 어려우므로 골든이 아니라 단위 시험이 맡는다 |
| 상하한 | `bounds` 키가 비중 0 자산·없는 자산 | `invalid_bounds` |
| 상하한 | `none`/`calendar`/`interval`에 `bounds` | 효력 없음 + `bounds_unused` 경고 |
| 상하한 | `composite`의 1·7월 첫 거래일 | 경계와 무관한 전체 복원, 기존과 같다 |
| 상하한 | `partial`이 비이탈 자산을 경계 밖으로 밈 | 허용. 다음 날 다시 판정 |
| 상하한 | 일부 자산은 경계, 일부는 `bandPct` | 자산별로 쪽마다 따로 적용 |
| 상하한 | 판정 다음 날 납입이 이탈을 없앰 | 체결액이 문턱 이하이면 사건 없음(해석 확정 8, 12.6) |
| 상하한 | `minPct`가 `null`이거나 숫자가 아님 | 없는 것으로 읽지 않고 `invalid_bounds` |
| 납입 | 초기금 0의 첫 납입, `H = 0` | 목표 비중 매수 |
| 납입 | 한 자산 평가액이 0(−100% 뒤) | `h/t = 0`이라 가장 먼저 채워진다 |
| 납입 | 납입액이 포트폴리오보다 훨씬 큼 | `μ`가 `H+N`에 이르고 목표 비중이 된다 |
| 납입 | 재투자 OFF 현금이 있음 | 현금은 `H`에 안 든다. 납입 뒤 비중(현금 포함 분모)은 목표보다 작다 |
| 납입 | `contributionPolicy`가 `shortfall`이고 납입 0 | `target`과 완전히 같다 |
| 세금 | 연도 경계 (12월 마지막 거래일 vs 1월 첫 거래일) | 사건 날짜의 연도로 센다 |
| 세금 | 시작일이 해 중간 | 그 해 `X`는 0에서 시작, 공제 전액 |
| 세금 | 실현손익이 공제 이하 | 세금 0 |
| 세금 | 순손실 해 | `f = 0`, 다음 해로 이월하지 않음 |
| 세금 | `taxRatePct = 0` 또는 `taxDeductionKrw`가 매우 큼 | 세금 0, `taxEstimate`는 0으로 채워짐 |
| 세금 | `fx` null (`fxMode='none'`이어도) | `null_gap` |
| 세금 | 환급이 비용보다 큼 | `V' > total` 가능. 해 구간을 `[0, total + 환급 상한/κ]`로 잡는다 |
| 세금 | 사건 하나에서 이익 자산과 손실 자산을 함께 매도 | 사건 안에서 통산 |
| 세금 | 비용 + 세율 ≥ 100% | 기존 검사(`feeBps+slippageBps` + `taxRatePct`)가 그대로 `invalid_options` |
| 세금 | 데이터 마지막 날 | 실행 없음(기존). 미실현은 `unrealizedGainKrw`에만 |
| 세금 | `y < 0`, 재투자 ON | 이동평균 원가와 FIFO 로트 원가가 같은 금액만큼 줄어든다(0에서 멈춤). `dividendKrw`에는 넣지 않는다 |
| 세금 | `−100%` 뒤 다시 매수 | 이동평균은 옛 원가가 `B_a`에 남아 다음 매도의 손실 비율을 키운다. FIFO는 가치 0 로트가 먼저 소진되어 손실로 실현된다. 합계는 같다 |
| 세금 | 일부 해에 사건이 없음 | `byYear`에 0 행이 있다 |
| 세금 | `real`, `fxApplied` 조합 | 세금은 명목 원화, 표시 금액만 환산 |

#### 호환 (M3)

1. 새 필드가 없거나 기본값(`'target'`, `'simple'`, `bounds` 없음)이면 결과가 **부동소수점까지 오늘과 같다**. 구현 규칙: (a) 경계가 없는 쪽의 이탈 판정은 기존 식 그대로, (b) 납입 `'target'` 경로는 기존 코드 그대로, (c) `simple` 경로의 `solve_post_trade_value`와 `gain_ratio = max(0, …)`는 그대로 두고 `korea`는 별도 경로(또는 같은 함수의 일반화가 `simple`에서 기존과 비트까지 같다는 시험을 붙인다).
2. 증거: 골든 32개·불변식 31개(152건)·대조 288건이 코드 변경 없이 통과하고, 병합 전에 **기준 커밋과 최종 커밋의 전체 결과가 같음**을 한 번 확인한다. 지금의 `run_cases` 출력(`to_protocol`)에는 일별 시계열, 사건, 경고가 없으므로 그것만으로는 증거가 되지 못한다. M3-0의 첫 커밋이 동작 변경 없이 `run_cases --full`(결과 전체를 `serde_json::to_value`로 쓴다)을 더하고, 그 SHA를 기준 커밋으로 [M3 README](m3/README.md#구현-분해)에 적는다. M3-6은 그 SHA를 임시 워크트리에서 빌드해 288건의 `--full` 출력을 다시 만들어 최종 커밋의 출력과 비교한다. 출력 파일은 일간 시계열을 담을 수 있으므로 커밋하지 않고, 원본 체크아웃의 실제 데이터로 돌린 뒤 스크래치에만 둔다.
3. 직렬화: 새 결과 필드는 해당 모드에서만 나온다. `BacktestResult::meta()`와 wasm 경계의 모양은 `simple`에서 바뀌지 않는다.
4. 계약상 기존 불변식 중 `korea`나 새 정책에서 성립하지 않는 것은 적용 조건에 `simple`/`target`을 더한다(상세는 [M3 검증 계획](m3/verification-plan.md#기존-불변식의-적용-조건-변경)).
5. 성능: `simple`·`target`에서 추가 비용은 상하한 조회 한 번뿐이다. 거래 기록은 `korea`에서만 남긴다. `korea`는 사건마다 이분법, FIFO 로트 추적이 더해진다. 탐색(M4b)은 화면의 옵션을 그대로 넘기므로 `korea`를 고르면 탐색에도 이 비용이 든다(`src/lib/explore.ts`; `korea`에서는 환율이 null인 구간이 `null_gap`으로 거절될 수 있다, 지금 후보 286개의 21구간(구간마다 학습 후보 286회와 시험 2회, 모두 6,048회) 1.3초). M3 구현이 단일 실행과 탐색 시간을 `perf:e2e`로 재서 기록한다.
6. 탐색과 상하한: 탐색 후보는 비중을 바꾼 새 포트폴리오이므로 절대 비중인 `bounds`를 그대로 넘기면 `invalid_bounds`가 나온다. 후보는 지금처럼 `bounds` 없이 만들고(`portfolioOf`), walk-forward의 기준 포트폴리오에서도 `bounds`를 빼서 비교를 공정하게 한다. 화면에 "탐색은 종목별 상하한을 적용하지 않습니다"를 적는다(M3-5).

### 지표 (TWR 지수 기준)

- CAGR: `(TWR_end)^(365.25/달력일수) − 1`(`TWR_end`는 해석 확정 2, 초기금 0의 달력일수는 7). 변동성: 일간 표본표준편차 × √252.
- MDD: 일간 TWR 지수의 고점 대비. 저점일·고점일·회복일(미회복이면 null)과 회복 일수.
- Sharpe: `mean(r−rf)·252 / (std(r−rf)·√252)`, 표본표준편차(rf의 기준은 해석 확정 5). Sortino: 분모 `sqrt(Σ min(r−rf,0)² /(n−1))·√252`. Calmar: `CAGR/|MDD|`.
- 연간·월간 수익률: 해당 기간 마지막 거래일 지수 / 이전 기간 마지막 거래일 지수 − 1. 첫 기간은 시작일 기준(부분 기간 표시). 시작일만 든 기간은 없다(해석 확정 6).
- 연속 손실: 월간 수익률 음수 최장 개월 수. 자산별 기여도: 일별 `w_{t-1}·r_t`를 연결 근사하지 않고 달러 손익 합으로 계산.
- 상관계수: 선택 기간 월간 수익률(자산별 복리 집계) 피어슨.
- MWR(XIRR): `l = ln(1+r)`로 푼다. 짧은 구간의 손실은 연율로 `1 − 1e-12` 같은 값이 되는데 `l`로는 평범한 수다. `null`은 근이 없을 때(같은 날 납입과 평가액을 합치면 부호가 바뀌지 않는 경우 포함)와 값이 너무 커 표현할 수 없을 때뿐이다. `r`이 double로 −1과 구별되지 않으면 −1이다.
- Rolling: 3·5년(756/1260거래일) CAGR·변동성. 월말 표본.
- 비중: 일별 실제 비중(차트는 다운샘플), 리밸런싱 이벤트에 전후 비중·체결·비용.
- 신뢰도: 분석 구간에서 자산별 등급 일수 × 목표 비중 → 등급별 비율과 사용된 세그먼트 목록.

`fxMode='fxApplied'`면 일간수익률을 `(1+r)·fx_t/fx_{t−1} − 1`로 변환해 모든 지표를 원화 기준으로 계산한다(돈 필드의 단위는 해석 확정 1, 세금은 4). `real`이면 CPI로 디플레이트(해당 월 값, 최신월 이후는 마지막값 + 경고, 중간에 값이 없는 달은 직전 달 값 + 경고. 2025-10 거래일에 해당). 보간하지 않는다.
KRW 표시의 `fxMode='none'`은 시작일 환율로 고정한 환산이다(달러 수익률과 동일).

지표나 금액 필드(`taxEstimate`와 사건의 원화 필드 포함)에 NaN·무한대가 나오면(1일 +900%의 CAGR처럼) 부분 결과 대신 `non_finite_result`로 실패한다. 통계량의 `null`은 정의되지 않음을 뜻하므로 여기 들지 않는다.

### 데이터셋 검사

사용자가 `dataset.json`을 직접 불러올 수 있으므로(§6) 엔진이 계산 전에 전체를 검사하고, 어긋나면 `invalid_dataset`으로 실패한다. 이번 실행에 쓰지 않는 자산·시계열도 검사한다. `verify_engine.py`도 같은 규칙을 따로 구현한다.

- `schemaVersion === 1`. 필수 필드(`dates`, `assets`, `riskFree.returns`, `fx.usdkrw`, `cpi.months`, `cpi.values`, 자산의 `returns`, `distributions`, `segments`, `actualFrom`)가 있다.
- `dates`: 달력에 있는 날짜, 겹침 없는 오름차순(이진 탐색의 전제).
- 자산·무위험 수익률: 길이가 `dates`와 같고 값은 null 또는 −1 이상의 유한수. −1은 전액 손실로 있을 수 있고(해석 확정 10) 그 아래는 없다.
- `distributions`: `i`와 `y` 길이가 같고, `i`는 범위 안의 겹침 없는 오름차순 정수(`3.0`처럼 값이 정수인 수는 정수다. JSON에는 둘의 구분이 없고 JS가 `3.0`을 `3`으로 쓴다. 소수와 불리언은 거절), `y`는 −1보다 큰 유한수. null을 0으로 읽지 않는다.
- `actualFrom`: 달력에 있는 날짜 또는 null.
- `segments`: 등급이 §2의 다섯 값이고, 순서대로 모든 거래일을 빈틈·겹침 없이 덮는다(§2). 신뢰도 비율의 합이 1이라는 것은 이 조건에서 나온다.
- `fx.usdkrw`: 길이가 `dates`와 같고 값은 null 또는 양수.
- `cpi`: `months`와 `values` 길이가 같고, `months`는 겹침 없는 오름차순의 실제 달, `values`는 양의 유한수.

통과한 데이터셋은 불변이다. 엔진(Rust `PreparedDataset`)은 검사한 값의 사본을 쥔다. 그래서 페이지는 검사를 통과한 객체를 재귀적으로 동결해(`Object.freeze`, `src/data/datasetCheck.ts`) 제자리 수정이 조용히 무시되는 대신 `TypeError`를 던지게 한다. 값을 바꾸려면 `structuredClone`한 새 객체를 넘긴다. 검사에서 실패한 객체는 동결하지 않는다.

### 금지

엔진에서 null을 0으로 치환 금지. 하드코딩된 예시 숫자 금지. Date 객체 타임존 사용 금지(문자열/UTC 일수로 계산).

## 5. 소스 접근성 (2026-11-04 실측)

- Yahoo v8 chart API `query1.finance.yahoo.com/v8/finance/chart/{sym}?period1&period2&interval=1d&events=div,split`: 정상. 비공식, 재배포 불가.
- FRED `fredgraph.csv?id=`: Python urllib + 브라우저 UA 정상, curl은 차단/지연. 재시도·타임아웃 필수.
- 미 재무부 bill rates CSV: 정상(2002~). Fed H.10 hist txt: 정상(2011-06-10까지, 이후는 KRW=X). BLS v1 API: 키 없이 POST(JSON `seriesid`, `startyear`, `endyear`)로 요청당 10년. GET은 연도 인자를 무시하고 최근 3년만 준다(2026-11-04 실측).
- stooq: JS 검증 페이지(우회 금지). LBMA JSON: 403(우회 금지). `^DJUSDIV`, `^XNDX`: Yahoo에 이력 없음.

- 금 2000-01~2004-11 일간: `raw.githubusercontent.com/unbalancedparentheses/forex-centuries/HEAD/data/sources/lbma/lbma_gold_daily.csv`(LBMA PM fix 제3자 미러, `date,gold_pm_usd,...`). 다운로드 확인. 2000-01-03 행 없음(직전 1999-12-30). 미러의 DATA_CARD가 재배포 불가로 명시 → 로컬 빌드 시 수집만, 공개 배포 금지. `OFFICIAL_INDEX`로 분류하되 note에 "제3자 미러, 라이선스 미확보" 표시. 미러 실패 시 Yahoo GC=F(2000-08-30~, PROXY_ASSET)로 폴백하고 2000-08-29 이전은 null + 검증 실패 보고. GC=F·연간/월간 값과 교차검증한다.
- 기타 시도 실패: Bundesbank WT5511, Nasdaq Data Link(봇 차단). `rundef/daily-gold-prices`는 날짜가 하루 어긋나 사용 금지.

소스 어댑터는 공통 인터페이스로 만들고, 레지스트리에서 소스 우선순위를 지정한다. 봇 차단·CAPTCHA를 우회하지 않는다.

## 6. 공개 배포 모드

Yahoo·LBMA 유래 데이터는 재배포 권리를 확인하지 못했다. `public/data`는 gitignore. `npm run build`는 로컬용(데이터 포함),
`npm run build:public`은 `dist/data`를 제거하고, 앱은 데이터가 없으면 안내 화면과 함께 사용자가 자신이 생성한 `dataset.json`·`manifest.json`을 불러오거나 `VITE_DATA_BASE_URL`로 지정하게 한다.
서버에서 읽은 파일과 직접 불러온 파일 모두 `dataset.json`·`manifest.json`의 첫날·마지막 날·생성 시각이 다르거나 `validation.passed`가 `false`이면 계산 전에 거절하고 구체적인 이유를 안내하며, 과거의 정상 로컬 파일은 허용한다.

저장소에는 일간 시계열과 원본(`data/raw`, `data/normalized`, `public/data`)을 올리지 않는다. 레지스트리·테스트·이 문서에 검토 근거로 적힌 소량의 수치(Yahoo 분배금 몇 건, 괴리 수치, 요약 통계)는 비공개 저장소에 둔다. 저장소를 공개로 바꾸기 전에 이 수치를 다시 점검한다.

## 7. 검증과 이력 보호

수익률을 틀리게 만들 수 있는 검사는 실패로 끝난다. 알려진 실제 예외는 레지스트리에 날짜별로 적어 검토 가능하게 둔다. `scripts/validate_data.py`와 업데이트가 같은 검사를 돌린다.

- 분배 기록: 연간 건수(`distributionCadence`, 예외는 `exceptions`), 정기 분배 시작(`regularDistributionsFrom`) 이후 모든 내부 간격과 마지막 분배 경과일(`maxDistributionGapDays`, `maxInteriorGapDays`, 예외는 `distributionGapExceptions`), 20일 내 같은 금액, 회계연도 분배금 합계와 공시(`data/verification/filed_distributions.json`).
- 발행사 분배 대조(`series.<id>.issuer_distributions`, 레지스트리 `distributionSupplement`가 있는 시계열: SGOV·DVY의 iShares 공시): 정정과 보강을 거친 기록과 발행사 분배를 보강과 같은 일대일 짝짓기(§3 발행사 보강)로 맞추고 양방향으로 본다. 정방향: Yahoo 원본의 첫 행부터 마지막 행까지 안에 있는 발행사 분배마다 짝이 있어야 한다. 짝이 없으면 실패하고 상세에 그 날짜와 이유를 적는다(Yahoo 행 없음, 첫 행, 기록 없음). 첫 행의 분배는 앞 종가가 없어 수익률에 들어가지 못하므로 반영으로 보지 않는다. 그래서 짝이 첫 행의 Yahoo 기록뿐이면(보강은 그 기록 때문에 건너뛴다) "기록 없음"으로 실패한다. 짝의 금액이 `max(0.002, 2%)`를 넘게 다르면 실패한다. 허용치는 Yahoo가 금액을 소수 셋째 자리, 가끔 둘째 자리로 반올림하기 때문이다. 그 금액을 레지스트리 `distributionCorrections`가 정했어도 실패하고(발행사 금액이 이긴다, 2026-11-17 소유자 결정), 상세의 그 줄에 "정정"을 적는다. 역방향: 발행사 공시 구간(첫 공시일부터 마지막 공시일까지) 안에 있는 기록(첫 행 제외, 정정·보강 뒤)마다 발행사 분배와 짝이 있어야 한다. 짝이 없으면 실패하고 상세에 날짜와 금액을 적는다. 첫 공시일 전과 마지막 공시일 뒤의 기록은 발행사 목록이 늦게 갱신되거나 공시 이력이 짧은 것이라 실패로 보지 않고 상세에 남긴다(첫 공시 전은 건수, 마지막 공시 뒤는 날짜와 금액. 발행사 목록이 따라오면 그 기록이 구간 안에 들어와 짝을 찾아야 한다). 실패는 승격만 멈추고 데이터는 남는다. 해결은 분배 정정(`remove` 등)이고 그 추가·변경은 소유자 승인 항목이다(AGENTS.md). 발행사 공시를 받지 못했으면 통과하고 상세에 "받지 못함"을 남긴다. 저장본이 있으면 그 저장본과 위 규칙대로 비교하고, 상세에 "받지 못함"과 저장본 날짜를 적는다. 저장본 마지막 공시 뒤의 기록은 위 역방향 규칙대로 날짜와 금액으로 남는다(2026-11-16 소유자 결정: iShares가 막혀도 매일 업데이트는 돌아야 하고, 기록되지 않은 분배는 승격 전에 `unrecorded_distribution`이 막는다).
- 수익률: 달력연도 성장률과 발행사 공시(`data/verification/published_returns.json`)의 비가 연 0.3%(QLD 0.35%) 이내, 공시 구간 누적이 0.5%(QLD 1%, SPY 0.75%) 이내. SPY는 UIT라 분배금을 지급일까지 현금으로 들어 누적 괴리가 크다. 두 파일이 없으면 실패한다. 공시 수치에는 그 해 첫 거래일이 들어가므로 2000년은 `returns[0]`이 null이어도 원본의 2000-01-03 수익률을 넣어 비교한다. 레지스트리 `publishedOverrides.<id>.exceptions`의 설명된 연도(QQQ 2000~2003, DVY 2007)는 상세에 차이를 적고 연 허용치와 누적에서 뺀다. 어떤 연도를 대조했고 못 했는지는 `assumptions.verificationCoverage`에 시계열별로 나온다.
- 이상값: `maxAbsDailyReturn` 초과는 `reviewedLargeReturns`에 그 날짜가 있어야 통과하고, 되돌림도 양쪽 날이 검토되어야 통과한다. 같은 노출의 상품 쌍과 참조 시세(`peerChecks`: VOO/SPY, QQQM/QQQ, GLDM/GLD, GLD/GC=F, SCHD/DVY, DVY/SPY(~2011-10-20), VDIGX/0.85×SPY(2003~), QLD/2×QQQ)의 당일 잔차가 허용치를 넘고 `reviewed`에 없으면 실패한다. 발행사 수치가 없는 쌍은 `maxYearGrowthGap`으로 연간 성장률 차도 본다(`peer_year.*`). 새 봉에는 비교할 이력이 없으므로 이 검사와 지수 대조가 나쁜 틱을 잡는 관문이다.
- 외부 대조 의무: `selectable` 자산이 쓰는 ETF 시계열은 `peerChecks`나 `indexCrossCheck`에 들어 있거나 `externalCheckWaiver`에 사유를 적어야 레지스트리가 로드된다(SGOV가 사유 기재).
- 소스 정체: 같은 종가가 `maxFlatCloseStreak`(시계열 실측 최장 + 1, 예외는 `flatCloseExceptions`의 마지막 날)를 넘게 이어지면 실패한다. 실측 최장: SPY 1, VOO 1, QQQ 2, QQQM 1, QLD 1, SCHD 1, DVY 1, VDIGX 3, GLD 1, GLDM 2, SGOV 12.
- 펀드 NAV 지연(보고만): VDIGX 수익률이 0인데 SPY가 움직인 날과 다음 날 따라잡은 듯한 날을 `xcheck.VDIGX.stale_nav`에 보고한다. 2025-05-07, 2025-06-24는 Nasdaq과 대조해 Yahoo 값이 한 세션 늦은 것을 확인했지만 다른 불일치 날에는 Yahoo가 더 잘 맞아서(2003~2025 0.2%p 넘게 다른 35행, 0.85×SPY 잔차 합 Yahoo 8.4, Nasdaq 26.5) 수익률은 덮어쓰지 않는다. 연간 수치는 그대로이고 일간 변동성·상관계수에만 영향이 있다.
- 환율 시차: `xcheck.USDKRW.KRW=X.timing`은 최근 2년 일간 변화의 상관을 시차별로 잰다. 정렬한 뒤에도 다른 시차가 0.05 넘게 높으면 KRW=X가 실제 값을 공급할 때 실패하고, 쉬는 동안에는 측정값만 보고한다(쉬는 소스는 숫자를 틀리게 만들 수 없다).
- adjclose 교차검증: 분배일의 adjclose 비가 Yahoo 형식과 맞는지, 분배 없는 날 adjclose와 close가 벌어지지 않는지. 정정·보완한 날은 제외한다.
- 재계산: 모든 세그먼트(시계열·QLD 합성·금·T-bill)의 수익률과 분배 `y`, 금 세그먼트 `staleDays`를 입력에서 체인 코드와 별도로 다시 계산해 비교한다. `dataset.json`은 달력·세그먼트(`note`, `staleDays` 포함)·분배·무위험·환율·CPI·`actualFrom`·`generatedAt`까지 정규화 파일·레지스트리·매니페스트와 대조한다. `manifest.json`은 검증 기록을 뺀 전부(`assets`, `assumptions`, `sources`, `overlapReports`)를 정규화 파일과 `data/reports/overlap.json`, `index_tracking.json`에서 다시 만들어 비교하고, `dataSources`가 `sources`에 있는지 따로 본다.
- 지수 대조: SPY/^GSPC, QQQ/^NDX 비율이 21일 중앙값에서 1.5% 넘게 벗어난 날이 `indexCrossCheck.reviewedDeviations`에 없으면 실패한다(`xcheck.*.index_tracking`). 알려진 날은 날짜별로 적혀 있고(SPY 4일, QQQ 21일) `AssetMeta.note`에 검사 결과에서 만들어 공시한다. 어느 값이 맞는지 확인하지 못했으며 더 나은 소스가 없으므로 수익률은 고치지 않는다.
- 2000년대 초 종가 잡음: 지수 대비 일간 잔차는 되돌아오는 잡음이다(1차 자기상관 약 −0.5). 표준편차는 QQQ 2000년 131bp, 2001년 67bp, 2002년 56bp, 2003년 35bp, 2004년 26bp(2006년 8bp), SPY 2000년 53bp, 2001년 36bp, 2002년 30bp, 2003년 22bp, 2004년 18bp다. 그래서 SPY·VOO 대체 구간·QQQ의 2000~2004년 일간 변동성은 신뢰도가 낮고, 합성 QLD의 연간 수익률은 연말 종가 잡음이 2배로 커져 약 ±2%p 움직일 수 있다(같은 식을 ^NDX로 계산한 값과의 차이 2003년 +2.31%p, 2004년 −1.54%p, 2000-01-04~2006-06-21 누적은 −94.52% 대 −94.45%).

이력 보호: 승격 전에 새 값을 누적 기준선(`data/normalized/history_baseline*.parquet`)과 비교한다. 기준선은 직전 실행이 아니라 사람이 검토한 값이므로 허용치 아래 변화가 쌓이거나 실행을 나눠도 빠져나가지 못한다. 허용치를 넘는 변화는 일수와 상관없이 실패하고 기존 데이터를 유지한다. 분할만 있으면 수익률이 그대로라 여기 걸리지 않는다.

| 대상 | 검사 | 허용치 |
|---|---|---|
| 자산 수익률 | `history.returns_unchanged` | 절대 1e-4 |
| 무위험 일간 수익률 | `history.riskfree_unchanged` | 절대 1e-8 (DTB3 1bp ≈ 하루 2.8e-7) |
| 환율 | `history.fx_unchanged` | 상대 1e-4 |
| CPI | `history.cpi_unchanged` | 상대 1e-3 (계절조정 재추정은 통과, 기준 변경은 실패) |
| CPI 최신월 | `history.cpi_through` | 앞당겨지면 실패 |
| `dataThrough` | `history.data_through` | 앞당겨지면 실패 |
| 분배 건수 | `history.distributions_not_lost` | 줄면 실패 |
| 주 소스 | `history.primary_sources` | 대체 소스로 옮겨 가거나 1순위 소스가 짧아지면 실패(1순위로 돌아가는 것과 뒤에 대체 꼬리가 붙는 것은 통과) |

아직 확정되지 않은 값은 기준선에 넣지 않는다. 마지막 `historySettleSessions`(2) 거래일의 자산 수익률(펀드 NAV나 늦은 체결가가 올 수 있다), 1순위 소스 마지막 관측 뒤로 이월했거나 대체 소스에서 온 환율·무위험·CPI가 그렇다. 진짜 값이 오면 검토 없이 교체되고 그때 기준선에 들어간다.

검토 방법은 둘이다. 날짜별로 승인하려면 레지스트리 `reviewedRestatements.<열>.<날짜> = { value, reason }`에 적는다. 열은 자산 id, `riskFree`, `fx`, `cpi`(날짜 자리에 `YYYY-MM`)이고, 그 값일 때만 통과하므로 같은 날이 또 바뀌면 다시 멈춘다. 실패한 검사의 detail이 넣을 항목을 보여 주고, 게시된 값이 정확히 0이었으면 게시본이 틀렸을 수 있다고 알린다. 전체를 승인하려면 `--accept-restatement`를 쓰며 검사 detail과 `last_run.json`에 남는다. 어느 쪽이든 승인된 값이 새 기준선이 된다.

기준선 보존: 기준선은 사람이 검토한 이력이고 이 Mac에만 있으므로, 파일이 하나라도 없으면 조용히 새로 쓰지 않고 `history.baseline_present`가 실패해 업데이트가 멈추며 기존 데이터는 그대로 남는다. 첫 빌드도 여기에 해당한다. 없는 기준선은 소유자가 `--init-baseline`을 줄 때만 쓴다. 이전 빌드가 있으면 그 확정값과 평소처럼 비교한 뒤 그 값으로, 없으면 스테이지의 값으로 쓴다. 파일이 하나만 남았으면 남은 쪽의 값은 유지하고 없는 쪽만 만든다. 온전한 기준선(파일 둘)이 있으면 `--init-baseline`은 실패하므로 평소 업데이트에 붙일 수 없다. `returns.parquet` 등 이전 빌드만 잃었으면 플래그 없이 업데이트가 돈다. 다시 만들 수 있는 파일이기 때문이다. 이때 비교 기준은 기준선이고, `history.data_through`와 `history.cpi_through`는 기준선의 마지막 날·달과 비교하며, 이전 기록이 없는 `history.distributions_not_lost`와 `history.primary_sources`는 비교 없이 통과하고 그렇게 적는다. 플래그 사용은 검사 detail과 `last_run.json`의 `initBaseline`에 남고, 실패한 실행에도 남는다. `scripts/validate_data.py`는 기준선 파일이 없으면 `artifacts.history_baseline`으로 실패한다. 플래그의 기본값은 어디서나 False다.

증분과 전체의 수렴: 전체 표만 주는 소스(FRED, H.10, 금 미러, iShares, 월간 금값)는 매 실행 전 구간을 비교해 교체한다. Yahoo는 평소 꼬리 구간(`tailWindowCalendarDays`)만 받고, `fullCompareEveryDays`(7일)마다 전체 이력을 받아 저장본과 대조한다. 차이가 있으면 그 시계열을 전체 교체하고 이력 보호를 거친다. 저장본에 없던 날이 받은 구간에 나타난 것도 차이다(값이 움직이지 않은 날은 옆 날의 수익률로 드러나지 않는다). 마지막 대조일과 감지된 정정은 `assumptions.historyRefresh`에 있다.

재현성: 수익률이 close와 분배금에서 나오므로 같은 원본이면 `--full`을 반복해도 값이 같다. adjclose의 float32 잡음(최대 약 4e-6)은 수익률에 들어가지 않는다.

## 8. 계획·승인·주문 상태·대사

실계좌 쪽 크레이트(`pbl-account`, `pbl-ledger`, `pbl-toss`, `pbl-notify`, `pbl-gateway`, `pbl`)가 따르는 계약이다. 언제 리밸런싱하고 목표를 어디로 맞추는지는 §4가 정한다. 이 절은 그 결과를 실제 계좌의 정수 주 주문으로 바꾸고, 기록하고, 브로커와 맞춰 보는 규칙을 정한다. 필드나 규칙을 바꾸려면 이 절을 먼저 고친다.

토스 API에 관한 사실은 (가정 A#)로 표시하고, 각 가정이 지금 참인지 거짓인지 미확인인지는 §8.16에 모은다. 경로, 키, 열거값, 오류 코드의 기준은 [토스 응답 형태 표](m6/toss-shape.md)다. 가정이 틀린 것으로 드러나면 그 가정을 쓰는 규칙부터 고친다. `A#`은 §8.6의 승인 규칙 번호이기도 하므로, 가정을 가리킬 때는 "가정 A#"으로 적는다.

**단계:** M6은 읽기 전용이다. 다음은 M7에서 구현한다.
- 승인(§8.6)
- 주문 전송과 그 상태(§8.7의 `INTENDED`·`UNKNOWN`·`ABSENT`)
- 응답 분류(§8.8)

M7 전에는 어떤 빌드에도 주문 생성 호출이 없다. 장부 형식(§8.11)은 M7 이벤트까지 지금 정해 두어, 형식을 옮기지 않고 이어 간다.

### 8.1 원칙

1. **브로커가 기준이다.** 잔고, 주문, 체결은 브로커가 준 값이 기준이다. 장부는 관측과 우리 의도를 기록할 뿐 브로커 값을 덮어쓰지 않는다.
2. **모르면 보내지 않는다.** 결과를 모르는 주문은 `UNKNOWN`이고, 어떤 경우에도 자동으로 다시 보내지 않는다.
3. **기록이 먼저다.** 밖으로 나가는 쓰기(주문, 알림)는 그 의도를 장부에 내구적으로 쓴 뒤에만 한다. 예외는 지킴이가 시키는 알림(8.13 N4, N7)뿐이다.
4. **승인한 그대로 보낸다.** 승인은 계획 해시 하나에 묶인다. 계획이 바뀌면 승인은 무효이고, 승인 뒤에는 수량과 가격을 다시 계산하지 않는다.
5. **계좌 데이터는 서비스 사용자 밖으로 나가지 않는다.** 예외는 소유자 tailnet 기기로의 전달뿐이다. 알림에는 계좌 데이터를 넣지 않는다.

### 8.2 경계

| 항목 | 규칙 |
|---|---|
| 프로세스 | `pbl-gateway` 하나가 별도 macOS 사용자(이하 서비스 사용자)로 돈다. 토큰 보유, 장부 쓰기, 토스 호출은 이 프로세스만 한다. 형태 점검 같은 CLI 도구도 관리 소켓을 거쳐 게이트웨이에 맡긴다. 토큰을 따로 받지 않는다 |
| 토큰 잠금 | 게이트웨이는 시작할 때 서비스 사용자 폴더의 `token.lock`에 배타 잠금(flock)을 잡고, 끝날 때까지 놓지 않는다. 잠금을 못 잡으면 시작하지 않는다(`TOKEN_LOCK_HELD`). 토큰은 메모리에만 둔다. 만료 전에 미리 다시 받는 것만 허용하고, 401을 받으면 다시 받지 않는다(§8.10 H5) |
| 저장 위치 | 장부, 앵커, 기록하지 못한 정지(§8.11 L3), 설정, 패스키 공개키, 세션 해시, 푸시 구독은 서비스 사용자 홈의 `Library/Application Support/pbl/`(권한 0700)에 둔다. 토스 키와 VAPID 개인키는 서비스 사용자의 Keychain에 둔다(가정 S1). 저장소, `data/`, 개발 계정 홈에는 두지 않는다 |
| 시작 거부 | 다음 중 하나면 시작하지 않는다(`CONFIG_INVALID`). 저장 폴더가 git 작업 트리 안에 있다(상위에 `.git`). 그룹이나 기타 사용자에게 읽기·쓰기 권한이 있다. 바인드 주소가 루프백이 아니다. launchd가 넘긴 소켓이 없거나, 하나가 아니거나, `bind`와 주소·포트가 다르다(로그 `START LAUNCHD_SOCKET_MISSING <사유>`, `START LAUNCHD_SOCKET_MISMATCH`). 소켓 검사는 토큰 잠금보다 먼저 하고, 어느 시작 거부든 launchd가 넘긴 소켓의 대기 연결을 닫고 끝낸다 |
| 바인드 | HTTP 소켓은 launchd가 만든다. plist의 `Sockets`(`Listeners`: `127.0.0.1`, IPv4, stream, 포트는 설치 때 정함)로 launchd가 작업이 올라가 있는 동안 포트를 쥐고, 게이트웨이는 `launch_activate_socket`으로 그 소켓만 받는다. 게이트웨이는 스스로 포트를 열지 않고, 실행 파일에는 다른 소켓을 고르는 옵션이 없다. 다른 프로세스가 포트를 먼저 쥐면 게이트웨이는 뜨지 않으며, 소유자는 이를 침해로 보고 세션을 모두 폐기한다(런북 7절). 작업이 내려가 있는 동안(정지, 재부팅 뒤 서비스 사용자 로그인 전)에는 포트가 비어 있다 |
| 네트워크 | HTTP는 `127.0.0.1`에만 연다. 외부 접근은 Tailscale Serve뿐이고 Funnel은 쓰지 않는다. 나가는 연결은 코드의 허용 목록에 있는 곳만 간다. 토스 API 호스트와 저장된 Web Push 구독의 엔드포인트다. Serve의 대상은 `http://127.0.0.1:<port>`이다(`localhost`는 `::1`로 갈 수 있고, `::1`은 launchd가 쥐지 않는다) |
| 관리 | 다음 명령은 서비스 사용자가 소유한 Unix 소켓(권한 0600)으로만 받는다. HTTP 경로는 두지 않는다. 재개, 확인(ack), UNKNOWN 해소, 키 가져오기, 패스키 등록 코드 발급·대기 조회·승인·거절·폐기, Mac 정지(`pbl halt`), 세션 전부 폐기(`pbl sessions revoke`), 섀도 보고. 장부 초기화는 예외로 게이트웨이를 멈춘 채 CLI가 폴더에서 직접 한다(L7) |
| 커밋 금지 | 장부, 관측, 계획, 실제 브로커 응답은 커밋하지 않는다(`AGENTS.md` 권한). 저장소에는 합성 픽스처만 둔다. 픽스처의 가짜 비밀은 실제 형식(`tsck_live_` 등)과 다르게 만들어, 비밀 스캔 면제가 필요 없게 한다 |
| 인생 계획 | 전망 탭의 인생 계획(소득, 자산, 지출)은 계좌 데이터와 같은 등급이다(8.1의 5). 저장 폴더의 `life-plan.json` 하나(8.12 "인생 계획 저장")에만 두고, 장부, 앵커, 해시 체인, 로그, 알림, 진단 반출, 다른 응답에 넣지 않는다. 이 파일을 읽거나 쓰거나 지우는 데 실패해도 점검, 장부, 정지, 대사의 동작은 바뀌지 않고, 게이트웨이의 시작도 막지 않는다 |
| 로그 | 프로세스 로그에 허용하는 정보는 코드, 이벤트 번호, 해시 앞 8자와 `CONFIG_INVALID` 시작 거부의 고정 이유 코드 및 허용 목록의 설정 키 이름이다. 설정값, 알 수 없는 키 이름, 로그인 이름, 금액, 수량, 종목, 토큰, 계좌 번호는 제외한다. 비밀을 담는 타입은 `Debug` 출력에서 값을 가린다 |
| 진단 반출 | 서비스 사용자 밖으로 내보내는 진단은 `pbl status --redacted`와 `pbl shadow report --redacted`의 출력뿐이다. 코드, 개수, 시각, 해시 앞자리만 담는다 |
| 배포 | 게이트웨이와 그것이 제공하는 앱 파일은 소유자가 태그를 받아 깨끗한 빌드로 서비스 사용자 영역에 설치한다. 개발 계정은 설치 경로에 쓸 수 없다 |
| 지킴이 | 꺼진 서비스를 켜는 것은 지킴이다(예외는 이 칸 끝의 업그레이드). root 소유의 스크립트(설치 폴더의 `pbl-keeper.sh`)를 macOS의 `cron`이 `/etc/crontab`의 한 줄로 1분마다 부른다. launchd에 작업이 없으면 `bootstrap`(서비스 사용자가 되어, 그 사용자의 `LaunchAgents`에 있는 plist로 한다. 파일이 없거나 링크이면 올리지 않고, 있는 작업을 내리지도 않는다), 작업은 있는데 프로세스가 없으면 `kickstart`를 하고, 이어서 실패하면 간격을 1분에서 1시간까지 늘린다(두 번에 한 번은 작업을 내렸다가 다시 올린다). 다음에는 아무것도 켜거나 멈추지 않는다: 소유자가 `launchctl disable`한 서비스, 서비스 사용자의 로그인 세션이 없을 때, launchd의 답을 알 수 없을 때, 설치나 업그레이드가 파일을 바꾸는 동안(길어야 10분). launchd의 답을 알 수 없으면 서비스 사용자의 `pbl-gateway` 프로세스가 있는지만 본다. 기록을 저장할 수 없으면(디스크가 가득 참 등) 시계만 보고 매시 첫 1분에 한 번 켠다. root로는 root만 고칠 수 있는 파일과 폴더만 쓰고 서비스 사용자의 파일은 열지 않는다. 포트를 열지 않고, 키·설정·장부·계좌 데이터를 읽지 않는다. 알림(8.13 N7)은 root가 아닌 사용자의 프로세스가 보낸다. 기록(`/var/db/pbl-keeper/`)은 누구나 읽을 수 있고 시각, 상태, 마지막 종료 코드, 한 일, 실패한 `launchctl` 명령과 그 종료 코드, 횟수, 프로세스 번호, 시험 알림의 결과만 담는다. 터미널에서 직접 올린 작업은 그 앱을 종료할 때 함께 내려가므로(#177), 업그레이드는 지킴이가 켜지 못할 때만 직접 켜고 그 사실과 지킴이가 적은 실패를 알린다 |

### 8.3 공통 형식과 데이터 모델

**형식**
- 시각은 UTC RFC 3339 밀리초다. 거래일은 뉴욕 기준 `YYYY-MM-DD`다.
- 금액과 가격은 10진수 문자열이고, 수량은 정수 주다. 목표 비중은 정수 bp이고 합이 10000이다. 화면에 내는 백분율만 소수다.
- 해시 대상에는 부동소수점을 넣지 않는다. 정준 직렬화는 RFC 8785(JCS), 해시는 SHA-256이다. 객체마다 영역 문자열을 앞에 붙인다(`pbl/target/v1`, `pbl/snapshot/v1`, `pbl/plan/v1`, `pbl/approve/v1`, `pbl/ledger/v1`).
- 아래 표의 객체 해시는 `SHA-256(영역 ‖ 0x00 ‖ JCS 바이트)`다. 장부 해시(L2)와 승인 도전값(A2)은 자기 식을 따른다.
- `holdingsHash`는 `pbl/snapshot/v1` 영역에서 `[{symbol, qty}]`를 해시한다. 수량이 양수인 보유만 넣고(목표 밖 종목 포함), 종목 코드 오름차순이다.
- 금액을 반올림하는 규칙(P8의 수수료 추정, P4의 목표 금액과 납입 크기)은 마이크로달러(µ, 10⁻⁶달러) 단위로 센다.
- 금액·가격 10진수 문자열은 정준형으로 쓴다. 지수 표기와 `+`가 없고, 소수점 아래 끝 0이 없으며, 정수면 소수점이 없다. 0은 `"0"`이고 음수만 `-`를 붙인다. 해시 전에 이 형식으로 만든다.
- `snapshotHash` 전에 `quotes`, `prevClose`, `holdings`는 종목 코드 오름차순, `openOrders`는 `orderId` 오름차순으로 정렬한다.
- `estFeeUsd`는 그 다리의 수수료 추정(P8)이고 µ 단위 값이다. 매도 다리에도 기록하고 `planHash`가 덮는 다리 필드에 든다.
- `planHash`는 `pbl/plan/v1` 영역에서 A1이 덮는 필드만 해시한다. `ruleVersion`, `targetHash`, `snapshotHash`, `holdingsHash`, `reason`, `variant`, `legs`(다리 표의 필드 전부), `caps`, `cutoffAt`이다. `planId`와 `createdAt`은 넣지 않는다(P1). `funded`와 `shortUsd`는 해시에 넣는 입력에서 결정적으로 나오므로 넣지 않는다.
- `ruleVersion`은 10진수 정수를 담은 문자열이고 지금은 `"1"`이다. 계산에 쓰지 않는 식별자다.
- 관측 `session.state`는 `OPEN`·`CLOSED`·`PRE`·`POST` 중 하나다.
- 관측의 장 캘린더 읽기는 그 관측 시각의 뉴욕 날짜(거래일)를 `date`로 명시한다. `date`를 빼면 `today`가 한국 날짜로 오기 때문이다(가정 A22). 답의 `today.date`가 물은 날이면 그대로 쓰고, 정규장 세션이 null이면 휴장이다. `today.date`가 물은 날보다 뒤이고 `previousBusinessDay.date`가 물은 날보다 앞이면 물은 날을 휴장으로 받는다(섀도 달력 걷기와 같은 규칙). 그 밖의 답은 `UNCLASSIFIED_RESPONSE`로 미루고 그 관측을 쓰지 않는다. 관측의 `tradingDate`, `session`, R8의 끝난 날 판정은 모두 물은 날을 기준으로 한다.
- **시세의 통화.** 관측 `quotes[].priceUsd`는 토스가 준 현재가 그대로이고 통화는 종목의 것이다. 국내 종목이면 **원화 값**이다(이름은 장부와 해시에 들어 있어 바꾸지 않는다). 국내 종목은 심볼에 숫자가 있는 KRX 코드(`005930`, `0126Z0`, `Q530036`)이고 미국 티커에는 숫자가 없다. 관측은 통화를 따로 담지 않으므로, 시세를 읽을 때 응답의 `currency`가 이 규칙(국내 `KRW`, 그 밖 `USD`)과 다르면 그 시세를 관측에 넣지 않는다. 그 종목은 시세가 없는 것으로 다룬다.
- **체결의 통화.** 주문의 `avgFillPriceUsd`, 체결의 `avgPriceUsd`와 `feeUsd`, 관측 `openOrders[].limitPriceUsd`도 토스가 준 값 그대로이고 통화는 종목의 것이다. 국내 종목이면 이름과 달리 **원화 값**이다. 주문과 체결에는 환율이 없으므로 달러로 바꾸지 않는다. 읽는 쪽은 국내 종목의 이 값을 달러로 내지 않는다(§8.12 `log`). `diffVsRefBp`와 `diffVsCloseBp`는 같은 통화끼리의 비율이라 환율이 필요 없다. 다만 국내 체결에는 `diffVsCloseBp`를 쓰지 않는다(§8.9 R8, #194).
- **종목의 달러 평가액.** 화면과 추이의 평가액은 모두 `pbl-account`의 `Snapshot::value_usd` 하나로 낸다. 미국 종목은 `수량 × priceUsd`, 국내 종목은 `수량 × priceUsd / fxUsdKrw`(같은 관측의 환율)이고, 수량을 곱한 뒤 µ달러로 한 번만 반올림한다(half up). 시세가 없거나 0 이하이거나, 국내 종목인데 환율이 0 이하이거나, 값이 금액의 범위를 넘으면 모르는 값이다. 계획의 조정 뒤 비중(`after`)은 평가액이 아니라 계획의 기준가로 낸다. 국내 종목이 든 목표로는 계획을 내지 않으므로(§8.5 P2) 환율을 쓰지 않는다.
- 계획 `caps`는 `{maxLegs?, maxNotionalUsd?}`다. 정하지 않은 상한은 필드를 빼고, 상한이 하나도 없으면 `{}`로 해시한다.

| 객체 | 필드(요지) | 식별 |
|---|---|---|
| 목표 Target | `assets[{symbol, weightBp, lowerBp?, upperBp?}]`, `rule`(아래), `cooldownHours` | `targetHash` |
| 관측 Snapshot | `takenAt`, `tradingDate`, `session{state, closeAt, cutoffAt}`, `holdings[{symbol, qty, sellableQty, avgPriceUsd?}]`, `cash{usdBuyingPower, krwBuyingPower}`, `openOrders[]`, `quotes[{symbol, priceUsd, quoteAt?}]`, `prevClose[{symbol, closeUsd}]`, `fxUsdKrw`, `commissionRate?`, `parts{이름: 읽은 시각}` | `snapshotHash`. `holdingsHash`는 종목과 수량만 덮는다 |
| 계획 Plan | `ruleVersion`, `targetHash`, `snapshotHash`, `holdingsHash`, `reason`(`band`·`calendar`·`contribution`), `variant`(`full`·`sellsOnly`·`buysOnly`), `funded`, `shortUsd`, `legs[]`, `caps`, `cutoffAt`, `createdAt` | `planId`(ULID), `planHash` |
| 다리 Leg | `legNo`, `symbol`, `side`(`BUY`·`SELL`), `qty`, `orderType`(`LIMIT`), `timeInForce`(`CLS`·`DAY`), `limitPriceUsd`, `refPriceUsd`, `refPriceAt`, `estNotionalUsd`, `estFeeUsd` | `(planId, legNo)` |
| 승인 Approval (M7) | `planId`, `planHash`, `nonce`, `issuedAt`, `expiresAt`, `credentialId`, `uv`, 검증 결과 | `approvalId` |
| 주문 Order | `origin`(`ours`·`manual`·`external`), `planId?`, `legNo?`, `clientOrderId?`, `requestHash?`, `orderId?`, `state`, `filledQty`, `avgFillPriceUsd?` | `clientOrderId` 또는 `orderId` |
| 체결 Fill | `orderId`, `filledQty`, `avgPriceUsd`, `feeUsd?`, `settlementDate?`, `observedAt`, `diffVsRefBp?`, `diffVsCloseBp?` | `(orderId, observedAt)` |
| 대사 Reconcile | `snapshotHash`, `ok`, `codes[]`, `positions[{symbol, deltaQty, explainedQty, explainedBy[]}]`, `cashDeltaUsd`, `unrecordedFills{orderId: qty}?` | 이벤트 번호 |
| 정지 Halt | `codes[]`, `by`(`owner-phone`·`owner-mac`·`system`), `orderIds[]?`(건별 ack가 필요한 주문) | 이벤트 번호 |

`clientOrderId`는 `pbl1-`에 무작위 Crockford base32 26자를 붙인 31자다(가정 A3). 다리마다 하나이고 다시 쓰지 않는다. 계좌, 금액, 종목 정보를 담지 않는다. 이 값은 주문 생성 응답에만 돌아오고 주문 목록, 상세, 웹소켓에는 없다(가정 A1 거짓). 그래서 멱등 키와 장부 기록으로만 쓰고, 브로커 목록에서 우리 주문을 가려내는 데 쓰지 않는다. 우리 주문은 장부에 기록한 `orderId`로 안다.

**이벤트 v1.** 장부 페이로드(L1)는 위 표의 필드 그대로이고 모르는 필드는 거부한다. `?`가 붙은 필드는 값이 없으면 빠진다. 필드를 더하거나 뜻을 바꾸면 그 종류의 `v`를 올린다.
- 대사의 `positions`는 종목마다 보유 변화 `deltaQty`, 관측된 주문의 체결 변화 합 `explainedQty`, 그 주문들 `explainedBy[]`를 담는다. R5는 둘이 같은지 본다.
- 대사의 `unrecordedFills`는 목록이 보여 준 체결 수량 가운데, 장부가 마지막으로 알던 목록 값과 다르고 같은 결정의 주문 이벤트(`ORDER_OBSERVED`, `EXTERNAL_ORDER`)가 기록하지 않는 것이다(R5). 앞 대사가 이미 적은 값이 그대로면 다시 적지 않는다. 목록이 주문 이벤트의 값으로 돌아오면 그것을 본 점검이 `ORDER_OBSERVED`로 적는다(#104). 대사를 쓰지 않고 기다리는 점검(R7)도 본 값을 장부에 남기기 위해서다. 형식은 그대로이고, 이 값을 여기에 적은 옛 장부도 같은 뜻으로 읽는다. 예외가 둘 있다. 대상이 있는 첫 대사(L8)는 장부의 값과 비교하지 않으므로 이미 `EXTERNAL_ORDER`로 기록한 주문도 적고, R4의 후보는 장부에 주문이 없으므로 대사마다 적는다(M6에는 후보가 없다). 없으면 필드를 뺀다(빈 값으로 쓰지 않는다). **이 필드가 있는 `RECONCILE`은 `v` 2, 없는 것은 `v` 1이다**(#77). 다른 조합은 거부한다. `v` 1인 옛 행은 "다른 값 없음"으로 읽는다. #77 전의 바이너리는 `v` 2가 든 장부를 열지 않는다([런북 6-1절](m6/runbook.md#6-1-업그레이드)).
- 체결의 `diffVsRefBp`, `diffVsCloseBp`는 기준이 없으면(계획 밖 주문의 refPrice, 아직 없는 종가) 빠진다.

**목표의 `rule`.** §4 `RebalanceRule`을 정수로 옮긴 것이다. 해시 대상이고 모르는 `kind`와 필드는 거부한다.
- `{kind:'none'}`: 리밸런싱 계획이 없다. 납입 계획만 나온다.
- `{kind:'calendar', period:'monthly'|'quarterly'|'semiannual'|'annual'}`: 해당 기간의 마지막 거래일.
- `{kind:'interval', months, startMonth}`: `startMonth`(`YYYY-MM`)부터 `months`개월마다 그 달의 마지막 거래일. `months`는 1 이상의 정수다. §4는 백테스트 시작 월을 기준으로 삼지만 실계좌에는 시작 월이 없어 목표에 적는다.
- `{kind:'band', bandBp, policy:'full'|'partial'}`: 매 거래일 P4로 판정한다.
- `{kind:'composite', bandBp, policy:'full'|'partial'}`: 매월 첫 거래일에 P4로 판정하고(직전 거래일 종가가 월말 종가다), 1·7월 첫 거래일에는 판정 없이 전체 복원 계획(`reason=calendar`, 정책 `full`)을 낸다. 같은 날이면 전체 복원이 이긴다.
- 자산의 `lowerBp`, `upperBp`는 §4 `bounds`의 `minPct`, `maxPct`를 bp로 옮긴 것이다. 없는 쪽은 `bandBp`를 쓴다. `band`·`composite`에서만 효력이 있다(§4 해석 확정 12.2).

### 8.4 목표

- **T1.** 유효한 목표는 하나다. 비중 합은 10000bp이고, 상하한은 §4의 종목별 규칙을 따른다. 종목은 미국 종목만 넣는다. 국내 종목(§8.3 "시세의 통화"의 규칙)이 든 새 목표는 거절하고(`POST /api/v1/target`은 400 `invalid_target`) 장부에 아무것도 남기지 않는다. 계획이 미국 장 시간, 달러 매수 가능액, 미국 수수료율, LOC를 전제로 하기 때문이다.
  - 이 규칙이 없던 때 장부에 들어간 국내 종목 목표는 그대로 읽고, 대기 중이던 것은 T2대로 유효해진다. 그런 목표로는 계획을 만들지 않고(P2) 납입 미리보기도 내지 않는다(§8.12). 장부의 재생은 옛 기록을 만든 규칙으로 계산하므로 그때 기록한 계획 해시가 차이로 나오지 않는다.
- **T2.** 목표를 바꾸면 `TARGET_PROPOSED`로 기록하고, 제안 시각에 대기 시간(기본 72시간)을 더한 시각이 `effectiveAt`이다. 변경은 관측 시각이 그 시각 이후이고 브로커 읽기를 마친 첫 점검이 `TARGET_EFFECTIVE`를 기록할 때 유효해지고, 그 전에는 시각이 지났어도 취소할 수 있다. 대기는 Mac에서만 끌 수 있다. 첫 목표는 대기 없이 유효하다. 대기 중인 변경은 폰에서 취소할 수 있다(`TARGET_CANCELED`). 취소 요청은 화면이 보여 준 변경을 `targetHashPrefix`와 `effectiveAt`으로 가리키고, 게이트웨이는 지금 대기 중인 변경이 그것일 때만 취소한다. 해시는 내용의 해시라서 취소했다가 같은 내용으로 다시 제안한 변경과 구별되지 않으므로 시각을 함께 본다. 비교와 기록은 한 잠금 안에서 하므로 그 사이에 새 제안이 끼어들지 못한다. 다르면 409 `pending-changed`, 대기 중인 변경이 없으면 409 `nothing-pending`이고 장부에 아무것도 남기지 않는다. 화면은 이때 다시 읽고 확인을 닫은 뒤 바뀌었다고 알린다(#168).
- **T3.** 목표 변경 요청은 로그인 세션만으로 받지 않는다. 그 요청을 위한 새 패스키 서명(UV=1)이 있어야 한다.
- **T4.** 계획은 지금 유효한 목표만 쓴다. 대기 중인 목표로는 계획을 만들지 않는다.
- **T5.** `cooldownHours`는 M6·M7에서 쓰지 않는 예약 필드다. 0 이상의 정수이고 `targetHash`에 든다. 목표 변경 대기는 이 값이 아니라 T2의 설정(`targetWaitHours`)이다. 화면은 이 값을 바꾸지 않고 지금 목표의 값을 그대로 보낸다(첫 목표는 72). 필드를 없애는 것은 해시 v2 변경이라 그때 함께 정한다.

### 8.5 계획

- **P1. 결정적이다.** 계획은 목표, 관측, 설정, `ruleVersion`의 함수다. 입력이 같으면 `planHash`도 같다. `pbl shadow verify`와 독립 검증기가 이 성질을 이용한다.
- **P2. 만들 수 있는 조건.** 아래를 모두 지켜야 계획을 만든다. 하나라도 어기면 해당 막음 코드를 기록하고 만들지 않는다.
  - 정규장이 열린 거래일이고 지금이 `cutoffAt` 이전이다.
  - 시세가 `maxQuoteAgeSec`(기본 60) 안에 갱신됐다. 시세 시각이 null이면 갱신을 증명할 수 없으므로 막는다(`STALE_QUOTE`, 가정 A13).
  - 관측의 각 부분을 `maxSpreadSec`(기본 20) 안에 읽었고, 읽기 전후의 미체결 목록이 같다.
  - 계획에 든 종목에 미체결 주문이 없다.
  - 마지막 대사가 OK이고 `maxReconcileAgeSec`(기본 600) 안에 했다.
  - UNKNOWN 주문이 없고 정지 상태가 아니다.
  - 목표에 국내 종목이 없다(T1). 있으면 이 절의 다른 막음 코드는 판정하지 않고 `CONFIG_INVALID` 하나만 낸다. 다음 점검에서 풀리는 코드와 섞이면 기록 화면이 진짜 이유를 가린다. 정지 중이면 정지 코드만 낸다. 대사가 목록을 기다린다는 `RECONCILE_STALE`(§8.9 R7)은 계획 판정 전에 적으므로 함께 남을 수 있다.
- **P3. 컷오프.** 컷오프 `cutoffAt`은 정규장 마감에서 `leadMin`(기본 60분)을 뺀 시각이다. 마감은 브로커 장 캘린더 값을 쓰고, 조기 마감일도 그 값을 따른다(가정 A11·A19). 컷오프는 계획을 만들 수 있는 시한(P2)이고, 계획의 모든 다리가 묶여야 하는 시한(P13)이다. 계획의 수명이 끝나는 시각이 아니다. 컷오프에 만료되는 것은 `PROPOSED` 계획뿐이다(P11).
- **P4. 판정과 크기.** 언제 하고 목표를 어디로 맞추는지는 §4가 정한다. 아래는 실계좌에서 §4와 다르거나 §4가 정하지 않은 곳이다.
  - **대상 종목.** 계획은 목표의 종목만 다룬다. 목표 밖 보유는 판정 분모와 T0에서 빼고 화면에 따로 보여 준다. 계획을 막지 않고, 계획이 사거나 팔지 않는다.
  - **가격 기준.** 밴드 판정을 뺀 비중, 목표 대비 차이와 부족 금액, 이탈, "1주 금액"은 그 계획의 `refPrice`(계획을 만든 관측의 종목 시세, 다리의 `refPriceUsd`)로 잰다. 지정가(P8)는 P7 단계 1의 수량, 금액 추정(`estNotionalUsd`, `estFeeUsd`), P7 단계 1~3과 P10(c)의 충당 판정에만 쓴다.
  - **밴드 판정.** 직전 거래일 종가(`prevClose`, 일봉을 `adjusted=false`로 읽는다, 가정 A21)로 계산한 비중으로 한다. 수량은 지금 시세로 다시 계산하고, 그날 종가에 체결되게 낸다. §4의 "t 종가 판정, t+1 종가 실행"과 같은 구조다.
  - **판정 분모.** 목표 종목 보유의 `prevClose` 평가액 합 `V`다. 현금은 넣지 않는다. §4 해석 확정 11(재투자 OFF 현금을 분모에 넣는다)에 대한 명시적 예외이고, 가정 A6이 확인된 뒤 M7 승인 전에 다시 본다.
  - **판정식.** 종목 a의 `prevClose` 평가액 `v_a`에 대해 위쪽 이탈은 `upperBp`가 있으면 `10000·v_a > upperBp·V`, 없으면 `10000·v_a − weightBp·V > bandBp·V`다. 아래쪽은 `lowerBp`가 있으면 `10000·v_a < lowerBp·V`, 없으면 `weightBp·V − 10000·v_a > bandBp·V`다. 정수·10진수로 정확히 비교하고 부동소수점을 쓰지 않는다. 경계에 정확히 닿으면 이탈이 아니다(§4와 같다). 백테스트의 f64 판정과는 정확히 경계인 값에서만 갈릴 수 있다([결정](decisions.md) M6 S1의 예외).
  - **크기 총액 T0.** 목표 종목 보유의 `refPrice` 평가액 합 + P6이다. `full`의 목표 금액은 `T0 × weightBp / 10000`을 µ 단위로 내린 값이다. P10 (e)·(f)는 모든 계획에서 이 T0를 분모로 쓴다. 현금(P6)을 편입하므로 크기는 §4 해석 확정 11과 같은 방향이다.
  - **`partial`.** 목표 금액은 §4 `partial` 도착 금액이다. 이탈 종목은 `T0 × weightBp / 10000`, 나머지 종목은 `T0 − 이탈 종목 목표 금액 합`을 `refPrice` 평가액 비례로 나눈 금액이다. 비례 배분은 정확한 유리수로 계산한 뒤 µ 단위로 내린다. 이탈하지 않은 종목의 평가액 합이 0이면 `partial`은 `full`과 같다.
  - **달력 규칙**은 해당 기간의 마지막 거래일에 지금 시세로 계산한다(`rule`의 점검일은 §8.3).
  - **납입(`reason=contribution`).** 같은 점검에서 `band`·`calendar` 계획이 없고, 아래 크기로 계산한 P7 결과에 매수 다리가 하나 이상 있을 때 `buysOnly` 계획을 낸다. 크기는 §4 `shortfall`이다. `h_a`는 목표 종목의 `refPrice` 평가액, `C`는 P6, `N = floor(C / (1 + feeRatePpm/10⁶)) − 10µ × 목표 종목 수`(µ 단위 내림)다. `N ≤ 0`이면 납입 계획이 없다. 목표 금액은 수준 채우기의 `μ·t_a`(`t_a = weightBp/10000`)이고, `μ`와 `μ·t_a`는 정확한 유리수로 계산하고, 목표 금액 `μ·t_a`만 한 번 µ 단위로 내린다(`μ`를 먼저 내리지 않는다). 그 차이(`buy_a`)를 P7에 쓴다. P10의 비중 분모는 다른 계획처럼 T0다. `GET /api/v1/contribution?usd=`는 `C` 자리에 그 금액을 넣어 같은 식으로 계산한다.
  - **납입 정책(소유자 결정, 2026-11-06).** 실계좌 납입은 `shortfall`이다. 백테스트 화면의 기본값 `target`([결정](decisions.md) Q8)은 그대로 두고, 실계좌 비교 화면 반영은 S11에서 한다.
- **P5. 매도 수량.** `floor(|차이| / refPrice)`로 정하고, 보유 수량과 매도 가능 수량 중 작은 쪽을 넘지 않는다.
- **P6. 매수에 쓸 돈.** `P6 = max(0, cash.usdBuyingPower − feeReserveUsd)`다. `cash.usdBuyingPower`는 브로커 `cashBuyingPower`(USD, 가정 A15)다. 같은 계획의 매도 대금은 넣지 않는다. 같은 날 매도 대금을 다시 쓸 수 있다는 가정 A6이 확인되기 전까지 그렇다.
  - `feeReserveUsd`는 소유자가 계획에 쓰지 않고 남겨 둘 USD를 정하는 설정이고 기본값은 0이며 0 이상이다. 수수료가 아니다. 수수료는 P8의 추정으로 P7 단계 1, P10(c), 납입의 `N`에서 따로 세므로 여기서 다시 빼지 않는다.
- **P7. 매수 수량.**
  1. 종목마다 먼저 `floor(차이 / limitPrice)`주를 잡는다. 단계 1 필요액은 매수 다리 `estNotionalUsd`의 합 + 매수 다리 `estFeeUsd`의 합이다. 매도 대금은 넣지 않는다(P6). 매도 수수료는 브로커가 매도 대금에서 빼므로 P6에서 나가지 않고 여기에 넣지 않는다. `funded`는 이것으로 정한다(P9).
  2. `funded=true`일 때만 한다. 남은 돈(P6 − 같은 식의 지금까지 필요액)으로 한 번에 1주씩 더한다. 후보는 목표 대비 부족 금액이 가장 큰 종목이고, 동률이면 종목 코드 오름차순으로 고른다.
  3. 그 1주가 해당 종목의 목표 이탈(`refPrice` 기준)을 줄이고, 더한 뒤의 필요액이 P6 이하이며, 더한 뒤에도 P10(f)를 어기지 않을 때만 더한다. 1주를 더하면 그 다리의 `estNotionalUsd`를 새 수량 × 지정가로, `estFeeUsd`를 새 금액에 대한 `ceil`로 다시 계산한다. 1주분 수수료를 따로 더하지 않는다. 아니면 그 종목을 건너뛰고 다음으로 부족 금액이 큰 종목을 본다. 더할 수 있는 후보가 없으면 멈춘다.
- **P8. 지정가.** 매수는 `ceilTick(ref × (1 + slipBp/10000))`, 매도는 `floorTick(ref × (1 − slipBp/10000))`이다. `slipBp` 기본값은 100이고 범위는 0~1000이다. 호가 단위는 0.01달러다(가정 A12).
  - 매도 지정가가 0이 되는 종목은 매도 다리를 만들지 않는다.
  - 금액 추정 `estNotionalUsd`는 매수면 수량 × 매수 지정가(틱 위로 올림), 매도면 수량 × 매도 지정가(틱 아래로 내림)다.
  - 수수료 추정 `estFeeUsd`는 매수·매도 모든 다리에 붙어 계획에 기록되고, 다리마다 `ceil(estNotionalUsd × feeRatePpm / 10⁶)` µ다.
  - `feeRatePpm`은 설정이 아니라 브로커 값이다. 관측의 `commissionRate`(`GET /commissions`의 미국 `commissionRate`, 10진수 문자열, 가정 A15)에서 `feeRatePpm = ceil(commissionRate × 10⁶)`로 만든다. 소수 자릿수에 제한이 없다(예: `0.0001001` → 101). 올림이 보수적이다. 값이 없거나 0 이상의 숫자가 아니면 계획을 내지 않고 `UNCLASSIFIED_RESPONSE`(읽기: 미룸과 기록)로 막는다. 맞는 막음 코드가 따로 없기 때문이다.
  - 설정 값은 `slipBp`와 `feeReserveUsd`뿐이다. `slipBp`가 0~1000의 정수가 아니거나 `feeReserveUsd`가 0 이상의 10진수가 아니면 설정 오류(`CONFIG_INVALID`)로 거부한다.
- **P9. 계획 변형.**
  - `full`: 매수 한도를 풀고 계산한 계획이다. P7 단계 1 필요액이 P6 이하면 `funded=true`이고 `shortUsd`는 0이다.
  - 단계 1 필요액이 P6을 넘으면 `full`은 `funded=false`이고 단계 1 수량을 그대로 싣는다. `shortUsd`는 단계 1 필요액 − P6을 센트로 올린 값이다. 표시만 하고, 이때 승인할 수 있는 `sellsOnly` 계획(그 `full`의 매도 다리)을 따로 낸다. M6에서 수동 주문이 묶이는 것도 `sellsOnly`다(P13).
  - 매수는 매도 대금을 쓸 수 있게 된 뒤 새 계획으로 낸다. 소유자가 환전하면 다음 점검에서 `full`을 다시 계산한다. T0에 P6이 들고 매도 대금은 P6에 들지 않으므로(P4, P6), 가정 A6이 확인되기 전까지 매도가 있는 `full`은 거의 늘 `funded=false`다. 실제 흐름은 `sellsOnly` 실행 뒤 다음 점검의 새 계획이다.
  - 매도만 있는 계획(`sellsOnly` 포함)은 단계 1 필요액이 0이라 늘 `funded=true`다(P7).
  - 납입은 `buysOnly`다(P4).
  - **다리 번호.** `legNo`는 O7의 보내는 순서다. 매수 다리(종목 코드 오름차순), 그다음 매도 다리(종목 코드 오름차순)에 하나의 연번 1..n을 붙인다. `sellsOnly`는 새 계획이므로 1부터 다시 붙인다. `planHash`가 다리를 덮으므로 이 순서도 해시에 든다.
- **P10. 불변식.** 계획을 만든 직후 검사한다. 어기면 그 계획을 버리고 `PLAN_INVARIANT`로 정지한다. (c)는 `funded=true`인 계획에만 적용한다.
  - (a) 수량은 양의 정수다.
  - (b) 매도 수량은 보유 수량과 매도 가능 수량 중 작은 쪽 이하다.
  - (c) 매수 다리 `estNotionalUsd`의 합 + 매수 다리 `estFeeUsd`의 합이 P6 이하다(P7 단계 1 필요액과 같은 식, 매도 대금과 매도 수수료 제외).
  - (d) 한 계획에서 같은 종목을 사고팔지 않는다.
  - (e) 실행 뒤 Σ|비중 − 목표|가 실행 전보다 크지 않다.
  - (f) 범위 안에 있던 종목을 범위 밖으로 밀지 않는다.
  - (g) 다리 수와 금액이 `caps` 안이다. M6에서는 넘으면 표시만 하고, M7에서는 막는다.
  - (h) (M7) 허용 목록에 없는 종목이 없다.
  - (i) 목표 밖 종목의 다리가 없다(§8.5 해석 확정 11). 검증기와 구현은 이 위반을 `"i"`로 적는다.
  - **(e)·(f)의 기준.** 비중은 목표 종목의 `refPrice` 평가액(실행 뒤는 다리 수량을 반영한 값)을 그 계획의 고정 T0(P4)로 나눈 값이다. (f)의 범위는 P4의 판정식에서 `v_a`를 이 `refPrice` 평가액으로, `V`를 T0로 바꾼 것이다. 다만 실행 뒤 평가액의 하한은 도착 금액처럼 µ 단위로 내린 `floor(T0 × 하한bp / 10000)`이다(하한bp는 `lowerBp`, 없으면 `weightBp − bandBp`). 하한이 목표 비중과 같은 종목을 팔아 도착 금액에 정확히 닿은 계획이 내린 1µ 미만 때문에 멈추지 않게 한다(#199). 실행 전 평가액, 상한, P4의 이탈 판정은 내리지 않는다. P4 판정 분모 `V`(현금을 뺀 `prevClose` 평가액)와 다르다. 판정식이 없는 규칙(`none`·`calendar`·`interval`)에는 (f)를 적용하지 않는다.
  - **`partial`.** `partial` 계획은 (e)·(f) 대신 이것을 본다. 모든 다리가 그 종목의 §4 `partial` 도착 금액(P4) 쪽으로만 움직이고, 도착 금액을 지나치면 그 차이가 1주 금액(`refPrice`) 미만이다. §4 `partial`은 이탈하지 않은 종목을 범위 밖으로 밀 수 있기 때문이다(§4 해석 확정 12.4).
- **P11. 계획 상태.** 상태와 전이는 아래 두 표가 전부다([ADR 0002](adr/0002-bound-plan-executes-past-cutoff.md)).

  | 상태 | 뜻 | 끝 상태 | 단계 |
  |---|---|---|---|
  | `PROPOSED` | 소유자의 행동을 기다린다. M6에서는 아직 모든 다리가 묶이지 않았다 | 아님 | M6 |
  | `APPROVED` | 승인됐고 보내기를 기다린다 | 아님 | M7 |
  | `EXECUTING` | 실행 중. 체결을 기다린다. M6에서는 모든 다리가 묶였고(P13), M7에서는 게이트웨이가 주문을 보냈다. 컷오프에 만료되지 않는다 | 아님 | M6 |
  | `DONE` | 완료. 모든 다리가 체결되고 체결 뒤 대사가 맞았다 | 끝 | M6 |
  | `SKIPPED` | 소유자가 건너뛰었다(P12) | 끝 | M6 |
  | `EXPIRED` | 만료. 완료되지 못하고 끝났다 | 끝 | M6 |
  | `SUPERSEDED` | 같은 이유의 새 계획이 대신했다 | 끝 | M6 |
  | `HALTED` | 실행 중 정지했다 | 끝 | M7 |
  | `VOID` | 승인이 무효가 됐다(A5) | 끝 | M7 |

  | 시작 | 도착 | 언제 | 단계 |
  |---|---|---|---|
  | `PROPOSED` | `EXECUTING` | 점검의 대사 뒤 모든 다리가 묶였고, 같은 점검에서 아직 `DONE`이나 `EXPIRED`가 아니다(P13) | M6 |
  | `PROPOSED`, `EXECUTING` | `DONE` | 모든 다리가 묶였고, 묶인 주문이 모두 `FILLED`이고, 그 점검의 대사가 OK다(P13). 다 묶이는 점검에서 이미 그러면 `PROPOSED`에서 바로 간다 | M6 |
  | `PROPOSED`, `EXECUTING` | `EXPIRED` | 모든 다리가 묶였는데 묶인 주문 하나가 `FILLED`가 아닌 끝 상태(`CLOSED_PARTIAL`, `CLOSED_UNFILLED` 등)다. 그것을 본 점검에서 간다(P13) | M6 |
  | `PROPOSED` | `EXPIRED` | `cutoffAt`이 지났는데 모든 다리가 묶이지 않았다 | M6 |
  | `PROPOSED` | `SKIPPED` | 소유자가 건너뛴다(P12) | M6 |
  | `PROPOSED` | `SUPERSEDED` | 같은 이유의 새 계획이 나왔다 | M6 |
  | `PROPOSED` | `APPROVED` | 승인(§8.6) | M7 |
  | `APPROVED` | `EXECUTING`, `VOID` | 보냄, A5 | M7 |
  | `EXECUTING` | `DONE`, `HALTED` | 보낸 주문의 결과 | M7 |

  - M7은 M6의 전이를 모두 가진다. 끝 상태에서 나가는 전이는 없다. 표에 없는 전이(`EXPIRED`에서 `DONE`, `EXECUTING`에서 `SKIPPED`나 `SUPERSEDED`, `EXECUTING`에서 `PROPOSED` 등)는 금지다.
  - 한 점검은 대사(R2)로 다리를 묶은 뒤 계획 상태를 정하고, 그 상태 기록은 한 트랜잭션이다. 컷오프 뒤에는 정기 점검이 없으므로, 컷오프 직전에 낸 주문은 보통 마감 뒤 첫 점검(R2)에서 묶인다. 묶임은 주문을 낸 시각으로 가린다(P13). 컷오프 전에 낸 주문은 컷오프 뒤 점검에서 묶여도 센다. 컷오프 뒤에 낸 주문은 묶지 않는다. 컷오프 뒤 첫 점검에서 다 묶이지 않은 계획은 만료되어 더 묶이지 않는다.
  - **실행 중이면 새 계획이 없다.** `EXECUTING` 계획이 있는 동안에는 이유와 관계없이 새 계획을 내지 않고, 다른 계획을 `SUPERSEDED`로 만들지 않고, 계획 알림을 보내지 않는다. 점검은 계획을 계산해 해시를 `CHECK`에 남긴다(P1, §8.11 강제 계획). 막음 코드는 없다. 실행 중 계획이 끝나면 그 뒤의 계획 단계는 평소대로다. 정산이 계획 단계보다 먼저이므로, 끝난 점검의 계획 단계부터 여전히 이탈이면 새 계획이 나온다(P2가 허락할 때). 계획을 만드는 점검은 정기 점검뿐이어서, 마감 뒤 점검에서 끝난 계획 다음의 새 계획은 다음 거래일의 정기 점검에서 나온다.
  - `APPROVED`에서 `EXPIRED`로 가는 전이는 없다. 승인된 계획이 `cutoffAt`을 넘기면 A5(P2의 컷오프)에 걸려 `VOID`가 된다. 게이트웨이는 시작할 때와 매 점검마다 `APPROVED` 계획에 A5를 돌려 이를 정리한다(M7).
  - 화면이 보이는 계획(`GET /api/v1/plans/current`, §8.12)은 `EXECUTING` 계획이 있으면 날짜와 변형에 관계없이 가장 최근의 그 계획이다. 새 계획을 막는 것이 그 계획이기 때문이다. 없으면 오늘의 `PROPOSED` 계획(`sellsOnly`는 그 아래 대안으로), 그다음 오늘의 `SKIPPED`·`DONE` 계획이다(`sellsOnly`는 다른 변형이 없을 때만. 미충당 `full`이 만료되고 `sellsOnly`가 완료된 날이 그렇다).
  - 화면의 다리 `match`는 그 다리가 묶였는지(`matched`), 아니면 소유자가 그 다리를 다른 수량으로 냈는지(`different`)다. 둘 다 아니면 `none`이다. 미충당 계획에는 묶지 않으므로(P13), 그 매수 다리는 늘 `none`이고, 매도 다리는 같은 관측에서 나온 `sellsOnly`의 같은 다리(종목, 방향, 수량이 같은 다리)를 따른다. 그 `sellsOnly`를 건너뛰었으면 매도 다리도 `none`이다. 소유자가 보는 주문 목록은 미충당 `full`이지만 매도가 묶이는 곳은 `sellsOnly`이기 때문이다.
    - `different`를 만드는 주문은 다음을 모두 지킨다(#193). 종목과 방향이 같고 수량이 다르다. 어느 계획에도 묶이지 않았다. 그 계획의 거래일에, `createdAt`부터(같은 시각 포함) `cutoffAt` 전까지 냈다. 아직 살아 있거나 한 주라도 체결됐다. 체결 없이 끝난 주문(취소, 거절)은 산 것도 판 것도 없으므로 그 다리는 다시 낼 줄이다. 일부 체결 뒤 취소된 주문은 `different`다. `ABSENT`(O10)는 목록이 마지막으로 보여 준 체결로 본다.
    - 낸 때는 브로커의 주문 시각이다. 목록에 늦게 나온 주문도 그 시각으로 가린다. **주문 시각이 장부에 없는 주문은 비교하지 않는다.** 계획에 묶인 주문이 그렇고(R4), 그 밖에는 R4의 한계에 적은 옛 장부의 주문뿐이다.
    - `match`는 표시일 뿐이고 묶기(P13), 대사, 정지를 바꾸지 않는다. **한계:** 계획이 나오기 직전에 냈는데 그 점검의 목록에 없던 주문(가정 A9)은 계획의 수량에 들어 있지 않은데도 `none`이다. 화면을 보고 그 줄을 다시 내면 두 번 내는 것이 된다. 브로커 시계가 이 기기보다 느리면(A17의 허용 차 안) 계획이 나온 직후의 주문도 그렇다.
  - M6 수동 실행의 `EXECUTING` 이력이 장부에 남는다. M7에서 `EXECUTING`의 끝을 다르게 정하려면(`HALTED` 등) 그 이력과 구분할 수 있어야 한다.
- **P12. 건너뛰기.** 소유자가 건너뛰면 계획은 `SKIPPED`다. 이유와 이탈 종목 집합이 같은 계획은 다시 알리지 않고 화면에 "건너뜀"으로 보인다. 이탈 종목 집합이 바뀌거나 달력 리밸런싱일이 오면 다시 알린다.
- **P13. 수동 실행(M6).**
  - 브로커 주문 목록에 장부에 `orderId`가 없는 주문이 있고, `PROPOSED` 계획의 다리와 종목, 방향, 수량이 같고, 그 계획의 거래일에, 그 계획의 `cutoffAt` 전에 생겼으면(브로커의 주문 시각) `MANUAL_MATCHED`로 묶는다. 수량이 다르면 묶지 않고 `EXTERNAL_ORDER`로 기록한다. 화면에 `different`로 보일지는 P11이 정한다. 컷오프 뒤에 낸 주문은 묶지도 비교하지도 않고 `EXTERNAL_ORDER`로 기록한다. 그 체결도 대사(R5)가 설명한다.
  - **묶기 후보는 `funded=true` 계획뿐이다.** 미충당(`funded=false`) 계획의 다리에는 묶지도 비교하지도 않는다. 미충당 계획은 승인할 수 없는 계획이고(A1), 수동 실행의 묶기는 승인의 M6 판이기 때문이다. 한 주문이 여러 후보 계획의 다리에 맞으면 먼저 제안된 계획의 다리에 묶는다.
    - 그래서 달러가 부족한 리밸런싱(P9: 미충당 `full`과 `sellsOnly`)에서 소유자가 매도만 내면, 매도는 `sellsOnly`의 다리에 묶인다. 다 묶이면 `sellsOnly`가 실행 중을 거쳐 완료된다. 미충당 `full`은 묶이지 않은 채 컷오프 뒤 첫 점검에서 `EXPIRED`다.
    - 미충당 계획의 매수를 같은 날 내면(환전한 뒤 등) 어느 계획에도 묶이지 않고 `EXTERNAL_ORDER`다. 그 체결도 대사(R5)가 설명한다. 여전히 이탈이면 다음 점검의 새 계획이 다룬다. 실행 중 계획이 있는 동안은 새 계획이 나오지 않는다(P11).
  - 계획 상태는 묶인 주문으로 정한다(P11의 전이 표). 대사 뒤 같은 점검에서 정하고 한 트랜잭션으로 기록한다.
    - 모든 다리가 묶이면 계획은 `EXECUTING`(실행 중)이다. 컷오프가 지나도 만료되지 않는다. 종가 지정가(CLS)나 마감까지 체결되지 않은 지정가는 마감 뒤 첫 점검(R2)에서야 체결이 보이기 때문이다.
    - 실행 중 계획은 묶인 주문이 모두 `FILLED`이고 체결 뒤 대사가 OK이면 `DONE`이다. 대사가 OK가 아니면 실행 중으로 남고 다음 점검에서 다시 본다.
    - 묶인 주문 하나라도 체결되지 않거나 일부만 체결된 채 끝나면(`FILLED`가 아닌 끝 상태) 그것을 본 점검에서 `EXPIRED`다. 남은 수량은 다시 내지 않는다(O5). 여전히 이탈이면 다음 점검의 새 계획이 다룬다.
    - 일부 다리만 묶인 계획은 `PROPOSED`로 남는다. 묶인 주문이 이미 끝났어도 그렇다. 컷오프까지 다 묶이지 않으면 컷오프 뒤 첫 점검에서 `EXPIRED`다. 이미 묶인 주문은 그 뒤에도 관측하고, 그 체결은 `FILL_OBSERVED`로 기록되고 대사(R5)에 반영된다.
  - 이 규칙은 토스 앱에서 낸 주문이 API 목록에 보인다는 가정 A10에 기댄다.

### 8.6 승인 (M7에서 구현)

- **A1. 승인 대상.** 승인은 `planHash` 하나에 대한 것이다. `planHash`는 목표 해시, 관측 해시, 보유 해시, `reason`, `variant`, 모든 다리, 상한, `cutoffAt`, `ruleVersion`을 덮는다(§8.3). 승인의 뜻이 계획 종류에 달려 있기 때문이다. 다리 일부만 승인하지 않는다. "매도만" 승인은 별도 `sellsOnly` 계획을 승인하는 것이다. `funded=false` 계획은 승인할 수 없다.
- **A2. 도전값.** `SHA-256("pbl/approve/v1" ‖ planHash ‖ nonce ‖ expiresAt)`이다. nonce는 32바이트 무작위 값이고 서버가 만든다. 한 번만 쓸 수 있다.
- **A3. 유효 조건.** 아래를 모두 만족해야 한다. 동기화 패스키는 서명 횟수가 0일 수 있으므로 서명 횟수는 근거로 쓰지 않는다.
  - 등록돼 있고 폐기되지 않은 자격 증명이다.
  - UV=1이다.
  - origin과 RP ID가 설정값과 같다.
  - 지금이 `expiresAt` 이전이다. `expiresAt`은 발급 시각에 15분을 더한 값과 `cutoffAt` 중 이른 쪽이다.
  - 계획이 `PROPOSED`다.
- **A4. 세션만으로는 승인하지 않는다.** 승인마다 새 서명이 필요하다. 승인 화면이 보여 주는 내용은 서버가 `planId`로 다시 만든 것이다.
- **A5. 보내기 직전 점검.** 새로 관측해서 아래를 모두 확인한다. 하나라도 어기면 계획은 `VOID`가 되고(`SNAPSHOT_DRIFT` 등), 새 계획과 새 승인이 필요하다. 승인된 수량과 지정가는 다시 계산하지 않는다.
  - `holdingsHash`와 목표 해시가 계획과 같다.
  - 각 시세가 refPrice의 ±`driftBp`(기본 50) 안이다.
  - P2와 P6이 지금도 맞다.
  - 보내기 직전뿐 아니라 게이트웨이 시작 때와 매 점검마다 `APPROVED` 계획에 이 점검을 돌린다. 컷오프가 지난 계획은 여기서 `VOID`가 된다(P11). (M7) 매 점검의 A5 정리와 보내기는 같은 잠금으로 직렬화한다.
- **A6. 재사용 금지.** 쓴 nonce, 폐기된 자격 증명, 이미 `APPROVED`나 `EXECUTING`인 계획에 대한 승인은 거부한다.

### 8.7 주문 상태 기계

| 상태 | 뜻 | 끝 상태 |
|---|---|---|
| `INTENDED` | 보낼 의도를 내구 기록했다. 실제로 보냈는지는 모른다 | 아님 |
| `ACCEPTED` | 브로커가 `orderId`를 주었다 | 아님 |
| `PARTIAL` | 미체결로 남은 채 일부 체결됐다 | 아님 |
| `UNKNOWN` | 접수됐는지 모른다 | 아님 |
| `FILLED` | 전량 체결됐다 | 끝 |
| `CLOSED_PARTIAL` | 일부 체결된 뒤 닫혔다(만료·취소) | 끝 |
| `CLOSED_UNFILLED` | 체결 없이 닫혔다 | 끝 |
| `REJECTED` | 확정 거절됐다(§8.8). 주문이 만들어지지 않았다 | 끝 |
| `ABSENT` | `UNKNOWN`이었으나 만들어지지 않았다고 확정했다(U4). 또는 `orderId`가 있는데 브로커에 없음을 소유자가 받아들였다(O10) | 끝 |

| 시작 | 사건 | 도착 | 조건과 부수 효과 |
|---|---|---|---|
| (없음) | 의도 기록 | `INTENDED` | A5를 통과했고 `ORDER_INTENDED`를 내구 커밋했다(O2) |
| `INTENDED` | 접수 응답 | `ACCEPTED` | `orderId`를 기록한다(가정 A7) |
| `INTENDED` | 확정 거절 | `REJECTED` | §8.8의 처리를 따른다 |
| `INTENDED` | 그 밖의 모든 결과 | `UNKNOWN` | 시간 초과, 연결 끊김, 5xx, `request-in-progress`, 해석할 수 없는 응답, 시간 초과 뒤 늦게 온 응답 |
| `INTENDED` | 재시작 때 응답 기록 없음 | `UNKNOWN` | 장부를 다시 읽을 때 정한다 |
| `ACCEPTED` | 관측: 체결 수량 > 0이고 미체결 | `PARTIAL` | 가정 A8 |
| `ACCEPTED`, `PARTIAL` | 관측: 체결 수량 = 수량 | `FILLED` | `FILL_OBSERVED`를 기록한다 |
| `ACCEPTED`, `PARTIAL` | 관측: 닫힘, 0 < 체결 < 수량 | `CLOSED_PARTIAL` | 남은 수량은 다시 내지 않는다(O5) |
| `ACCEPTED` | 관측: 닫힘, 체결 0 | `CLOSED_UNFILLED` | |
| `UNKNOWN` | 대사에서 브로커 주문 하나와 맞음 | 관측한 상태 | U2와 U3 |
| `UNKNOWN` | U4의 세 조건을 모두 충족 | `ABSENT` | 소유자가 Mac에서 확인한다 |
| 끝이 아닌 상태 | 대사 모순 | (그대로) | `RECONCILE_MISMATCH`로 정지한다 |
| 모든 상태 | `RECONCILE_MISMATCH` 뒤 `ORDER_ACK` | 관측한 상태. 브로커에 없으면 `ABSENT` | O10 |

수동 주문과 외부 주문(`origin` ≠ `ours`)은 처음 관측될 때 `ACCEPTED` 이후의 관측 상태로 들어온다. `INTENDED`, `UNKNOWN`, `ABSENT`를 거치지 않는다.

- **O1.** 다리 하나에 주문은 하나다. 한 다리의 `ORDER_INTENDED`는 장부에 한 번만 있을 수 있다.
- **O2. 보내기 전에 기록한다.** `ORDER_INTENDED`(`clientOrderId`, 요청 본문 해시)를 내구 커밋(§8.11 L3)한 뒤에야 네트워크 호출을 시작한다.
- **O3. 응답을 기록한 뒤 다음으로 간다.** 결과를 `ORDER_RESPONSE`로 커밋한 뒤에야 다음 다리를 보낸다.
- **O4.** §8.8에서 "확정 거절"이 아닌 결과는 모두 `UNKNOWN`이다.
- **O5. 자동 재전송은 없다.** 같은 `clientOrderId`로든 새 ID로든, 10분 멱등 창 안이든 밖이든 다시 보내지 않는다. 부분 체결의 남은 수량도 다시 보내지 않는다. 다시 주문하려면 새 계획과 새 승인이 필요하다.
- **O6.** `UNKNOWN`이 하나라도 있으면 어떤 다리도 보내지 않는다(`ORDER_UNKNOWN`으로 정지).
- **O7. 보내는 순서.** `full` 계획은 매수 다리를 먼저 보낸다. P6에 따라 매수는 이미 있는 달러로 충당된다. 매수가 하나라도 확정 거절되면 매도는 보내지 않고 정지한다. 매수를 모두 보낸 뒤 매도를 보낸다.
- **O8.** 끝 상태에서 나가는 전이는 없다. 예외는 O10뿐이다.
- **O9.** 관측에 따른 전이는 한 방향으로만 간다. 체결 수량은 줄지 않고, 끝 상태는 되돌아가지 않는다. 어기면 `RECONCILE_MISMATCH`다.
- **O10. 소유자가 받아들인 어긋남.** `RECONCILE_MISMATCH`로 멈춘 주문에 `ORDER_ACK`가 있으면, 그 ack 때의 브로커 관측값이 그 주문의 새 기준이다. ack는 CLOSED 목록을 점검의 창(R4)에 더해 **그 주문의 주문일**부터 읽는다. 오래된 주문이 창 밖에 있을 뿐인데 브로커에 없다고 적지 않기 위해서다(#88). 주문일을 덮은 목록에도 없는 주문이 브로커에 없는 주문이다. 브로커에 없는 주문은 체결 0으로 `ABSENT`가 된다. 이것은 주문의 상태이고 R5의 기준선은 따로다(#89). 기준선에는 목록이 마지막으로 보여 준 체결 수량이 남는다. 이미 보유 변화를 설명하는 데 쓴 몫이기 때문이다. 보유 차이가 남으면 R5가 잡는다. 그 어긋남은 R3에서 다시 세지 않고, 이후 관측은 새 기준에서 O9를 따른다. ack가 처음 본 체결은 늘었든 되돌려졌든 보유를 기다린다(R7, #92, #96). ack는 R5의 기준선을 옮기지 않는다(#95, #96). 그 체결을 보유가 따라왔는지는 다음 점검이 비교한다.

**UNKNOWN 해소 (M7)**
- **U1.** `UNKNOWN`에 들어가면 그 계획은 `HALTED`가 되고, 정지 코드는 `ORDER_UNKNOWN`이며, 알림 `attention`을 보낸다.
- **U2.** 읽기만으로 찾는다. `listGraceSec`(기본 120초)가 지난 뒤, 5분 뒤, 그 뒤로는 점검 때마다 해당 종목과 거래일의 OPEN·CLOSED 목록을 읽는다(`from`·`to`는 KST 주문일이므로 뉴욕 거래일을 덮게 읽는다, 가정 A9). 목록에 `clientOrderId`가 없으므로(가정 A1 거짓) 종목, 방향, 수량, 지정가, 유형, 시각 창으로만 맞춘다. 장부에 이미 `orderId`가 있는 주문은 후보에서 뺀다.
- **U3.** 후보가 정확히 하나면 그 상태로 옮기고 `ORDER_RESOLVED{orderId, by}`를 기록한다. 둘 이상이면 `UNKNOWN`으로 두고 소유자가 Mac에서 정한다.
- **U4.** 후보가 없으면 아래 셋을 모두 충족할 때까지 `UNKNOWN`으로 둔다. 셋이 모두 맞아야 `ABSENT`가 된다.
  - (a) 그 주문이 살아 있을 수 있는 거래 세션이 끝났다.
  - (b) 그 종목의 보유 수량이 보내기 직전 관측과 같다.
  - (c) 소유자가 Mac에서 `pbl resolve <intent> --absent`를 실행했다.
- **U5.** 해소는 읽기만으로 한다. 해소 과정에서 아무것도 보내지 않는다.

### 8.8 응답 분류 (M7, 가정 A4·A5)

여기서 "확정 거절"은 아래 표에 확정 거절로 적힌 결과만이다. 표에 없는 결과는 `UNKNOWN`이다. 코드는 오류 본문의 `error.code`다.

| 결과 | 분류 | 주문 | 계획과 전역 |
|---|---|---|---|
| 2xx, `orderId` 있음 | 접수 | `ACCEPTED` | 다음 다리로 간다 |
| 422 `insufficient-buying-power` | 확정 거절 | `REJECTED` | `BUY_REJECTED`로 정지하고 남은 다리를 보내지 않는다 |
| 422 `prerequisite-required` | 확정 거절 | `REJECTED` | 위와 같다. 그 종목은 허용 목록에서 뺀다 |
| 422 `order-hours-closed` | 확정 거절 | `REJECTED` | 첫 다리면 `PAST_CUTOFF`로 막는다. 아니면 `PLAN_PARTIAL`로 정지한다 |
| 403 `ip-not-allowed` | 확정 거절(가정 A5) | `REJECTED` | `IP_NOT_ALLOWED`로 정지한다 |
| 401 | 확정 거절(가정 A5) | `REJECTED` | `AUTH_INVALID`로 정지한다 |
| 400, 요청 형식 오류 | 확정 거절 | `REJECTED` | 우리 버그이므로 `PLAN_INVARIANT`로 정지한다 |
| 422 `idempotency-key-conflict` | 모름 | `UNKNOWN` | `IDEMPOTENCY_CONFLICT`로 정지한다 |
| 409 `request-in-progress` | 모름 | `UNKNOWN` | U1을 따른다 |
| 429 | 모름(가정 A5가 확인될 때까지) | `UNKNOWN` | U1을 따른다 |
| 5xx, 시간 초과, 연결 끊김, 해석 불가, 늦게 온 응답 | 모름 | `UNKNOWN` | U1을 따른다 |
| 표에 없는 4xx와 코드 | 모름 | `UNKNOWN` | `UNCLASSIFIED_RESPONSE`로 정지한다 |

### 8.9 대사

- **R1.** 브로커 값이 기준이다. 화면의 잔고, 주문, 체결은 마지막으로 관측한 브로커 값이다.
- **R2. 시점.** 게이트웨이 시작 때, 정기 점검에서 계획을 만들기 전, (M7) 주문 응답마다, 장 마감 뒤 첫 점검(기본 마감 30분 뒤)에 한다. 정기 점검과 마감 뒤 점검은 브로커를 끝까지 읽고 `SNAPSHOT`과 대사의 이벤트가 장부에 커밋된 때만 한 것으로 센다(#232). 거부됐거나 오류로 답한 커밋(L3)이면 5분 뒤 다시 한다(정기 점검은 컷오프 전까지, 마감 뒤 점검은 그 뉴욕 날짜 안에). 앵커 쓰기만 실패한 것은 커밋된 것이므로 대사까지 가고 센다. R7로 대사를 미룬 점검도 센다. 한계: 시작 때의 점검, 뉴욕 날짜가 바뀔 때의 점검, 휴장일의 점검은 장부에 남기지 못해도 따로 다시 하지 않고, 성공했을 때와 같은 시각의 다음 점검을 기다린다(장이 열리기 전이면 첫 정기 점검, 정기 점검 시간 안이나 마감 뒤 점검 시각 뒤에 시작했으면 5분 뒤, 휴장일이면 다음 날의 점검).
- **R3. 장부의 주문.** 장부에 `orderId`가 있고 끝 상태가 아닌 주문은 `listGraceSec`가 지난 뒤 브로커 OPEN이나 CLOSED 목록에 있어야 하고, 상태가 O9를 지켜야 한다. 어기면 `RECONCILE_MISMATCH`다.
- **R4. 장부에 없는 주문.** 목록에 `clientOrderId`가 없어(가정 A1 거짓) 장부에 없는 우리 주문을 브로커 목록에서 가려낼 수 없다. 그래서 이 점검은 하지 않는다. R5도 이런 주문을 잡지 못한다. 그 체결이 보유 변화를 설명하기 때문이다. 이런 주문이 생기는 경로는 둘이고 각각 다른 규칙이 막는다. 응답을 잃어 `orderId`를 받지 못한 `UNKNOWN` 주문은 U2가, 장부를 잃기 전에 낸 주문은 L8이 맡는다.
  - 장부에 `INTENDED`나 `UNKNOWN` 주문이 있으면, 그 속성(U2)에 맞는 주문은 분류하지 않고 후보로 둔다. `INTENDED`는 응답으로, `UNKNOWN`은 U2로 정해진다.
  - 그 밖에 장부에 `orderId`가 없는 주문은 P13에 맞으면 `MANUAL_MATCHED`로, 아니면 `EXTERNAL_ORDER`로 기록한다. 수량만 다른 주문(코드의 `ManualDifferent`)도 기록은 `EXTERNAL_ORDER`이고, 화면 표시는 P11의 `match`가 따로 정한다.
  - 조회 창: OPEN은 전량을 읽는다. CLOSED는 직전 대사의 거래일과 끝 상태가 아닌 장부 주문의 가장 이른 주문일 가운데 이른 날부터 오늘까지 읽는다(`from`·`to`는 KST 주문일이므로 뉴욕 거래일을 덮게 넓힌다, 가정 A9). 직전 대사가 없으면(L8의 첫 대사) 생성 거래일의 7일 전부터 읽는다. 생성 거래일 전에 낸 주문이 첫 점검 직전에 체결되면 그 점검이 봐야 하기 때문이다(R7, #94). 긴 주말 전 마지막 마감 뒤에 낸 주문은 나흘 뒤에 체결되고, 7일이면 휴장이 하루이틀 더 붙어도 덮는다. 목록이 마지막으로 보여 준 체결 수량이 기준선의 값과 다르거나 기준선에 값이 없는 장부 주문이 있으면, 그 주문의 KST 주문일이 더 이를 때 그날부터 읽는다(#86). 기다리는 동안(R7) 끝 상태가 된 주문도 다시 읽기 위해서다. 다음 `RECONCILE`이 그 체결을 기준선에 넣으면 창은 돌아온다. 체결이 보유를 기다리는 주문(R7)도 그 기다림이 끝날 때까지 주문일부터 읽는다(#104). 체결이 이미 기준선에 들어가 장부만으로는 창이 좁아져도, 기다리는 동안 목록이 그 주문을 또 바꾸면 봐야 하기 때문이다. 첫 대사(L8)가 본 체결인데 장부에 주문일이 없는 주문이면 첫 대사가 읽은 날부터 읽는다. 이 기다림은 메모리에 있어, 재시작하면 장부로 정하는 날짜만 남는다. 이 두 날짜에는 다른 두 날짜와 달리 여유를 더하지 않는다. 더하면 그 여유로 처음 보인 옛 주문이 창을 다시 넓혀 기다림이 이어진다. `from`을 빼면 계좌 개설 이후 전체가 오므로 빼지 않는다.
  - 주문일은 이 창의 모든 경계와 O10이 같은 규칙으로 구한다(#93): 장부에 있는 주문 시각의 날짜다. 계획에 묶인 주문(P13)은 장부에 주문 시각이 없어 계획의 거래일을 쓴다(KST 주문일과 같거나 하루 이르다). 둘 다 없으면 기록한 날을 쓴다. **한계:** 둘 다 없는 주문은 지금 코드에서는 생기지 않는다(`ORDER_OBSERVED`와 `MANUAL_MATCHED`, `HALT`와 `EXTERNAL_ORDER`가 한 트랜잭션이다, L3). 이벤트를 하나씩 커밋하던 `m6-install-1`의 장부에만, 그 두 이벤트 사이에 죽었거나 쓰기가 실패했으면 남을 수 있다. 기록한 날은 주문일보다 늦을 수 있어, 그런 주문은 창이 주문일을 덮지 못한 채 O10의 `ABSENT`가 될 수 있다. ack를 거절하면 정지를 풀 길이 없어지므로 거절하지 않는다.
- **R5. 보유 변화 설명.** 직전 대사 관측과 이번 관측 사이의 종목별 보유 변화는, 그 사이 관측된 모든 주문(우리, 수동, 외부, R4의 후보)의 체결 수량 변화의 합과 같아야 한다. 차이가 남으면 `POSITION_UNEXPLAINED`다. 분할, 이체(가정 A16)와 주문 목록에 나오지 않는 주문(가정 A10)이 여기에 걸린다. 기준선(직전 대사의 관측)보다 먼저 냈는데 그때 목록에 없던 주문은, 처음 보였을 때의 체결 수량이 기준선 보유에 이미 들어 있었다고 보고 변화로 세지 않는다(체결된 채 처음 보이면 R7대로 먼저 기다린다). 그 뒤에 늘어난 체결은 변화로 센다. **다만 브로커가 준 그 주문의 마지막 체결 시각(`filledAt`)이 기준선의 보유를 읽은 때보다 앞서지 않거나 그 시각이 없으면, 처음 보인 체결도 모두 기준선 뒤의 변화로 센다(#123).** 처음 본 점검의 기록이 실패했거나 게이트웨이가 꺼져 있었으면 더 적은 체결이 먼저 있었는지 장부가 모르기 때문이다. 보유가 따라왔으면 설명되고, 모자라면 기다린 뒤(R7) `POSITION_UNEXPLAINED`다. `filledAt`은 초까지만 올 수 있어, 1초 안의 차이는 앞선 것으로 보지 않는다. `filledAt`은 브로커 시계이고 기준선의 시각은 이 기기의 시계라, 허용하는 시계 차이(가정 A17) 안에서는 기준선 바로 뒤의 체결이 앞선 것으로 보일 수 있다. 기준선의 시각은 보유의 응답을 받은 때라, 브로커가 보유를 읽고 응답이 올 때까지의 체결도 그렇다(한계). 처음 보였을 때의 값은 그 주문을 처음 적은 주문 이벤트(대개 `EXTERNAL_ORDER`)의 체결이다. 장부에서 읽으므로 재시작해도, 그 주문이 목록에서 빠져도(#104) 같다(#121). 체결 시각은 장부에 없으므로, 체결된 채 처음 적힌 주문은 재시작한 뒤 이번 목록의 `filledAt`으로 다시 정한다. 그 주문이 그사이 목록에서 빠졌으면 시각이 없는 것으로 본다. 그사이 기준선 뒤에 더 체결됐으면 `filledAt`은 그 나중 체결의 시각이므로 처음 체결도 기준선 뒤의 것으로 센다. 그 주문이 기준선에 들어가기 전에 목록이 되돌린 체결은 보유 변화를 설명하지 않는다(들어간 뒤에는 다른 주문과 같다). 기준선의 체결 수량은 그 대사의 목록이 보여 준 값이다(#77). 주문 이벤트가 기록하지 않는 값(`RECONCILE_MISMATCH`의 주문, L8이 기록하지 않는 주문, R4의 후보)은 `RECONCILE.unrecordedFills`에 적는다(§8.3). 그래서 불일치 때 본 체결은 변화를 한 번만 설명하고, 재시작해도 같다. 그 대사의 목록에 없던 주문은 장부가 아는 마지막 목록 값을 쓴다. **비교에도 같은 값을 쓴다(#104).** 이번 목록에 없는 장부의 주문은 목록이 마지막으로 보여 준 체결과 기준선의 값의 차이를 변화로 센다. 주문 ack나 기다리던 점검이 본 체결을 다음 대사가 보기 전에 그 주문이 목록에서 빠져도, 그 체결은 보유와 비교된 뒤에만 기준선에 들어간다. 장부에서 계산하므로 재시작해도 같다. 주문 시각이 장부에 없는 주문(P13)이 기준선에도 없으면 기준선 뒤에 낸 것으로 본다(안전한 쪽). **`ORDER_ACK`는 기준선을 옮기지 않는다.** 기준선의 보유와 체결은 언제나 같은 `RECONCILE`이 본 것이다. ack는 보유를 읽지 않으므로, 직전 대사 뒤에 늘어난 체결(#95)과 목록이 되돌린 체결(#96)을 보유가 따라왔는지는 다음 점검이 이 규칙으로 비교한다. 따라왔으면 설명되어 보유 변화 ack가 필요 없고, 따라오지 않았거나 다른 변화가 그 체결을 상쇄했으면 기다린 뒤(R7) `POSITION_UNEXPLAINED`다. 점검이 먼저 그 체결을 봤으면 그 점검의 `RECONCILE`이 이미 비교하고 기준선에 넣었다. ack가 옮기는 것은 목록이 마지막으로 보여 준 체결 수량이고, 다음 `RECONCILE`이 그것을 기준선에 넣을 때까지 그 주문은 조회 창(R4)에 남는다. 목록에 없는 주문의 ack(`ABSENT`)는 이 값도 옮기지 않는다(#89). 그래서 주문이 같은 체결로 돌아오면 변화는 0이고, 더 늘어 돌아오면 늘어난 몫만 변화다. 체결이 정말 취소되어 보유가 줄었으면 그 차이는 `POSITION_UNEXPLAINED`다. 목록에 없는 동안 취소된 체결의 손실이 먼저 보고되고 ack된 뒤 주문이 줄어든 체결로 돌아오면, 그 줄어든 몫은 같은 수량의 다른 손실을 한 번 설명할 수 있다(기준선이 마지막 목록 값이라 생기는 한계). 이벤트의 형식은 그대로이고, 옛 장부의 `ORDER_ACK`도 이 뜻으로 읽는다. 합만 비교하므로, 목록이 되돌린 몫을 보유가 따라오지 않았어도 같은 종목에서 같은 수량의 이체나 목록에 없는 매매가 있으면 설명된 것으로 보인다. 되돌린 몫이 나중에 빠지면 그때 `POSITION_UNEXPLAINED`다. 보유가 목록보다 먼저 보여 준 몫이 `RECONCILE`에 들어간 뒤 주문 ack가 그 체결을 처음 봐도 겹칠 수 있다(#95). 기준선의 보유에는 그 몫이 있고 기준선의 체결에는 없으므로, 다음 `RECONCILE` 전에 같은 종목에서 같은 방향, 같은 수량의 다른 변화(이체나 목록에 없는 매매)가 생기면 그 체결이 설명한 것으로 보이고 보고되지 않는다. 겹치는 변화가 없으면 그 체결이 한 번 `POSITION_UNEXPLAINED`다(R7의 한계). `unrecordedFills`가 없는 옛 장부가 불일치를 기록한 뒤 다음 `RECONCILE` 없이 끝났으면, ack했어도 불일치 때 이미 따라온 보유가 한 번 `POSITION_UNEXPLAINED`로 나올 수 있다(안전한 쪽의 거짓 양성). 그 장부의 불일치가 체결을 적지 않은 것인지 바뀐 체결이 없던 것인지 가를 수 없기 때문이다. 그 다음 `RECONCILE` 전에 같은 방향, 같은 수량의 이체가 겹치면 그 체결이 이체를 설명한 것으로 보인다(합만 비교하는 한계). 직전 대사가 없으면 이번 관측이 첫 기준이다. 소유자가 Mac에서 `pbl ack --position`으로 보고된 변화를 받아들일 때까지(`POSITION_ACK`) 계획을 만들지 않는다. M7에서는 정지한다. ack는 이 막음만 풀고 대사의 기준은 옮기지 않는다. 기준은 마지막 `RECONCILE`의 관측이므로, 아직 보고되지 않은 변화(R7로 기다리는 중)는 ack에 들어가지 않고 다음 점검이 다시 본다. 받아들일 보고가 없으면 ack를 거절하고 장부에 아무것도 쓰지 않는다(#87). 브로커를 끝까지 읽은 마지막 점검이 R7로 기다리는 중이면(그 뒤에 읽기에 실패한 점검이 있어도) 이유는 `RECONCILE_STALE still-waiting`이고, 그 밖에는 `nothing-reported`다.
- **R6. 현금은 맞추지 않는다.** 보유 응답에 현금이 없고(가정 A15), 현금을 보여 주는 `buying-power`는 합계 하나뿐이라 배당, 환전, 입금, 미결제 대금을 나누어 볼 수 없다(가정 A6). `GET /transactions`에 이 유형들이 있지만 M6 읽기 범위 밖이다. 변화는 `cashDeltaUsd`로 기록만 한다. 계획은 언제나 새 관측의 매수 가능 금액을 쓴다.
- **R7. 목록 반영 지연.** 주문이 생긴 뒤 `listGraceSec` 동안은 목록에 없어도 불일치로 보지 않는다(가정 A9). R5도 같다. 설명되지 않는 보유 변화를 처음 본 뒤 `listGraceSec`가 지나고 다음 점검이 올 때까지는 `POSITION_UNEXPLAINED`로 정지하지 않고, `RECONCILE`을 쓰지 않은 채 미룸 코드 `RECONCILE_STALE`을 `CHECK`에 남긴다(R9). 그때까지 설명되지 않으면 그 점검에서 `POSITION_UNEXPLAINED`다. 수동 주문의 체결이 목록보다 먼저 보유에 반영되는 경우다. 기다림은 종목마다 하나다. 기다림을 시작하게 한 변화가 정리됐고 남은 양이 새것이면 그 점검에서 기다림을 다시 시작한다(#91). 정리됐다는 것은 그 뒤 목록이 그만큼을 설명했거나, 목록이 먼저 보여 준 체결을 보유가 그만큼 따라잡았거나, 보고되어 소유자가 ack했다는 뜻이다. 다시 시작하는 것은 **한 번뿐**이고, 그 종목에 설명되지 않는 양이 없는 점검이 있어야 다시 쓸 수 있다. 수량의 합만으로는 어느 몫이 설명됐는지 가를 수 없어, 이체가 같은 종목의 주문과 섞이면(늦게 보이는 주문이 아니어도) 이 다시 시작 때문에 보고가 한 번의 기다림만큼 더 늦을 수 있다. 다시 시작이 늦추는 것은 그 한 번까지다. 같은 수량의 체결이 이체와 우연히 맞아떨어진 점검은 설명되지 않는 양이 0으로 보이므로 기다림을 새로 시작하게 한다(합만 비교하는 R5의 한계).
  - **목록이 보유보다 앞선 체결(#76).** 기준선의 체결 목록에 없고 기준선 관측보다 먼저 낸(같은 시각 포함) 주문이 체결 수량을 가진 채 처음 보이면, 그 체결이 기준선 보유에 들어 있었는지 보유가 아직 따라잡지 못했는지 관측 한 번으로 가를 수 없다. 그래서 같은 방식으로 처음 본 뒤 `listGraceSec`가 지나고 다음 점검이 올 때까지 기다린다(`RECONCILE`과 계획 없음, `CHECK`에 `RECONCILE_STALE`). 기다린 뒤에는 브로커가 그 체결이 기준선보다 앞섰다고 할 때만 기준선 보유에 들어 있었다고 본다(R5, #123). 그렇지 않은 체결은 기준선 뒤에 낸 주문의 체결과 같다. 보유가 따라잡으면 설명되어 바로 끝나고, 따라잡지 않으면 `POSITION_UNEXPLAINED`다. **체결을 처음 본 때는 그 점검이 주문 목록을 다 읽은 시각이다**(#104, 아래의 모든 체결의 기다림이 같다). 목록은 보유보다 뒤에 읽으므로, 관측 시각(`takenAt`)부터 세면 목록이 늦게 온 만큼 기다림이 짧아진다. 설명되지 않는 보유 변화의 기다림은 보유를 읽은 관측 시각부터 센다. 체결 없이 처음 보인 주문과, 기준선을 만든 점검이 이미 목록에서 본 주문은 이 규칙으로 기다리지 않는다(첫 대사가 본 체결은 아래). 기준선보다 앞선 체결을 기다리는 사이 보유가 변했으면 수량이 체결과 같아도 설명되지 않는 변화다. 같은 수량의 이체와 가를 수 없기 때문이다.
  - **첫 대사가 본 체결(#94).** 첫 대사(L8)에는 비교할 기준선이 없어, 목록의 체결이 보유에 들어왔는지 가를 수 없다. 그래서 첫 대사가 멈추게 한 주문(대상) 가운데 체결이 있는 것은 모두 첫 대사가 본 때부터 `listGraceSec`가 지나고 다음 점검이 올 때까지 기다린다. 보유에 이미 들어온 체결도 한 번 기다린다. 대상이 아닌 주문(생성 거래일 전에 냈고 CLOSED에만 있는 것)의 체결도, 브로커가 준 마지막 체결 시각의 뉴욕 날짜가 생성 거래일 이후이거나 그 시각이 없으면 같이 기다린다. 여러 날 걸린 주문은 방금 체결됐을 수 있다. 생성 거래일 전의 체결은 기다리지 않는다. 첫 대사는 장부를 만들고 `listGraceSec`가 지나야 하므로 보유가 따라올 시간이 이미 지났다. 대상이 있으면 `HALT`와 `RECONCILE{ok=false}`는 바로 쓰고 기다림이 재개와 계획을 막는다. 그 체결은 기준선에 들어 있으므로, 기다리는 동안 보유가 따라오면 설명되지 않는 변화로 자기 기다림과 보고를 거친다. 대상이 없으면 첫 `RECONCILE`과 계획을 미룬다(`CHECK`에 `RECONCILE_STALE`). 기준선이 아직 없으므로 그사이 들어온 몫은 보고 없이 첫 기준선에 들어간다. 기다릴 체결이 없는 첫 대사는 전과 같이 바로 끝난다.
  - **다른 코드와 겹칠 때.** `RECONCILE_MISMATCH`가 있거나 기다림이 끝난 보유 변화가 있으면 어느 기다림도 `RECONCILE`을 미루지 않는다. 그 `RECONCILE`이 다음 기준선이 되므로 본 것을 모두 담는다. 체결의 기다림은 그 뒤에도 이어져, 그동안의 점검은 OK인 대사를 쓰지 않고 계획과 재개(H4)도 없다. #76의 체결만이 아니라, 미루지 못하고 쓴 `RECONCILE`에서 **목록이 보유보다 앞선 모든 체결**이 그렇다(#90). 그 주문을 언제 냈는지와 상관없다. 기준선 뒤에 늘어난 체결이고 그 종목의 보유 변화가 체결의 합보다 모자라면 앞선 체결이다. 기다림은 그 체결을 처음 본 때부터 `listGraceSec`가 지나고 다음 점검이 올 때까지다. 한 주문의 체결이 기다리는 동안 늘어나면 늘어난 수량마다 따로 기다린다. 뒤의 몫을 보유가 따라잡아도 앞의 몫이 들어왔다는 뜻은 아니기 때문이다. 기준선 뒤의 체결이 아직 기준선에 없을 때 보유가 따라잡으면 R5가 설명하므로 바로 끝난다(기준선에 든 것으로 보는 #76의 체결은 끝나지 않는다). 이번 목록에 없는 주문의 체결도 앞당겨 끝나지 않고, 보유가 따라잡은 것으로 보여도 처음 본 때부터 `listGraceSec`를 다 기다린다(#104). 목록에서 빠진 것이 되돌림일 수 있어, 마지막으로 본 체결이 아직 유효한지 알 수 없기 때문이다. 다만 같은 종목에 앞당겨 끝나지 않는 기다림이 먼저 있었으면, 그 기다림이 끝난 것을 점검이 보기 전에 나온 새 체결은 보유가 따라잡은 것으로 보여도 처음 본 때부터 `listGraceSec`를 다 기다린다(#94). 들어온 몫이 앞의 체결의 것일 수 있기 때문이다. 이 체결이 기다리는 동안 나온 다음 체결도 같다. 기다림은 체결마다 한 번이라 마지막 체결을 처음 본 때부터 `listGraceSec`를 넘지 않는다(끝은 늘 그 뒤의 점검이다). 기준선에 들어간 뒤에 보유가 따라잡으면 그 변화는 같은 수량의 이체와 가를 수 없으므로 설명되지 않는 변화로 자기 기다림을 시작하고, 남은 기다림은 앞당겨 끝내지 않는다. 주문 ack(O10)가 장부가 몰랐던 체결(목록이 마지막으로 보여 준 값이나 기준선의 값보다 많은 몫)을 처음 봐도 그때부터 기다리고(#92), 이미 기다리던 체결은 남은 기다림을 그대로 잇는다. ack는 그 체결을 기준선에 넣지 않으므로(R5, #95) 점검이 처음 본 새 체결과 똑같이 끝난다. 보유가 따라잡으면 앞당겨 끝나고(그 주문이 목록에서 빠졌거나, 같은 종목에 앞당겨 끝나지 않는 기다림이 먼저 있었으면 위와 같이 다 기다린다), 끝내 따라오지 않으면 `POSITION_UNEXPLAINED`다. ack 자체는 거절하지 않는다.
  - **목록이 되돌린 체결(#96).** 목록이 마지막으로 보여 준 값보다 적어진 체결(O9 위반)도 보유가 따라 움직일 때까지 같은 방식으로 기다린다. 매수면 보유가 줄고 매도면 늘어야 한다. 기다림은 점검이든 주문 ack든 되돌림을 처음 본 때부터 `listGraceSec`가 지나고 다음 점검이 올 때까지이고, 점검이 이미 본 되돌림을 ack해도 다시 시작하지 않는다. 장부에 있는 주문이면 되돌림을 본 점검은 불일치이므로 `RECONCILE`을 미루지 않고 쓰며, 보유가 그대로면 그때 바로 `POSITION_UNEXPLAINED`도 낸다. 기다림은 그 뒤의 재개와 계획을 막는다. 이 기다림은 **앞당겨 끝나지 않는다.** 보유가 체결의 합과 정확히 같은 만큼 움직였어도 `listGraceSec`를 다 기다린다. 아직 목록에 없는 다른 매매나 이체가 같은 수량이면 되돌린 몫이 보유에 남아 있어도 합이 맞기 때문이다. 되돌림이 불일치가 아니어서(장부의 값으로 돌아간 경우) 아직 `RECONCILE`에 적히지 않았으면, 점검이나 ack가 그것을 다시 봐도 처음 본 때를 지킨다. 늘어난 체결을 기다리는 동안 목록이 되돌리면 되돌린 때부터 새로 기다린다. 되돌린 체결이 다시 나오면 그것을 처음 본 때부터 또 새로 기다리고, 이 기다림도 앞당겨 끝나지 않는다. 되돌림을 본 것이 점검이든 주문 ack든, 돌아온 것을 본 것이 어느 쪽이든 같고, 같은 돌아옴을 다시 봐도 다시 시작하지 않는다. 또 되돌려지면 그것도 새 기다림이다. 오가는 동안 보유가 어느 쪽을 따라왔는지 알 수 없기 때문이다. 새 기다림은 앞의 되돌림이나 돌아옴의 기다림을 대신하므로, 목록이 멈추면 마지막으로 바뀐 것을 본 때부터의 기다림 하나만 남는다. 되돌림의 기다림이 끝나고 `RECONCILE`이 그것을 기준선에 넣은 뒤에 늘어난 체결은 보통의 새 체결이다(보유보다 앞섰으면 기다린다). 되돌린 체결이 기준선에 들어간 뒤 보유가 따라오면, 앞선 체결과 같이 설명되지 않는 변화로 자기 기다림과 보고를 거친다. #76의 체결을 목록이 되돌리면 기다리기만 하고 보고는 하지 않는다(기준선 목록에 없던 체결이라 R5가 비교할 값이 없다).
  - **기다림은 메모리에 있다.** 재시작하면 처음부터 다시 센다. 장부에서 되살려 남은 시간을 잇는 것은 대상이 있던 첫 대사가 본 **체결**의 기다림뿐이고, 새 체결의 기다림으로 되살린다(#94). 첫 대사의 기록 시각과 그때의 체결 수량으로 계산하므로 이벤트 형식은 그대로다. 장부에는 목록을 읽은 시각이 없고, 기록 시각은 그보다 늘 늦으므로 재시작한 기다림은 남은 읽기가 걸린 만큼 길 수 있고 짧아지지는 않는다(#104). 장부에는 체결 시각이 없어, 이때는 생성 거래일 전의 체결도 남은 시간(최대 `listGraceSec`)을 기다린다. 그 뒤 ack나 대사가 목록이 되돌린 것을 기록한 체결은 되살리지 않는다(#96의 규칙이 장부의 값으로 본다). 목록이 되돌린 체결의 기다림은 첫 대사가 봤더라도 되살리지 않는다. R4의 조회 창이 오래된 주문 때문에 넓어져 처음 보이는 옛 주문도 한 번 기다린다. L8에서 기록하지 않은 주문은 `RECONCILE.unrecordedFills`로 기준선에 들어가므로, 재시작해도 처음 보이는 주문(#76)으로 다시 기다리지 않는다. 기다리는 동안 재개는 거부된다(H4).
  - **한계.** 목록에 늦게 나온 주문의 체결이 기준선 보유에 이미 있었는데 기준선 뒤의 것으로 세면(R5, #123) 기다린 뒤에도 `POSITION_UNEXPLAINED`가 날 수 있다(안전한 쪽의 거짓 양성, `pbl ack --position`으로 받는다). 체결 일부만 기준선에 있었고 나머지가 그 뒤 체결된 때, 브로커가 `filledAt`을 주지 않은 때, `filledAt`이 기준선 앞 1초 안인 때, 기다리는 동안 재시작했는데 그 주문이 목록에서 빠졌거나 더 체결된 때, 기준선 전의 체결을 목록이 나누어 늦게 보여 준 때다. 이 경우들에 기준선에 이미 있던 몫과 같은 방향, 같은 수량의 이체나 목록에 없는 매매가 겹치면 그 체결이 그 변화를 설명한 것으로 보이고 보고되지 않는다(합만 비교하는 한계). 보유가 목록보다 먼저 보여 준 몫이 `RECONCILE`(첫 대사 포함)에 들어간 뒤 목록이 그 체결을 보이면, 보유가 따라오지 않은 체결과 가를 수 없어 한 번 `POSITION_UNEXPLAINED`다. 점검이 먼저 보든 주문 ack가 먼저 보든 같다(#95). 반대로 기준선보다 앞선 체결(`filledAt` 기준)인데 기준선의 보유에 아직 없었고, 보유가 `listGraceSec`와 다음 점검보다 더 늦게 따라잡으면, 그 체결이 빠진 보유로 계획이 나오는 것을 막지 못한다(가정 A9). 늦게 따라잡은 변화는 `POSITION_UNEXPLAINED`로 드러난다. 장부를 만들기 7일보다 더 전에 낸 주문은 첫 점검의 조회 창(R4)에 없으므로, 첫 점검 직전에 체결되면 그 몫이 빠진 보유로 계획이 나올 수 있다(그 점검에서 미체결이면 대상이다). 기다리는 동안 그 체결이 기준선에 들어간 뒤(다른 코드로 쓴 `RECONCILE`) `listGraceSec` 안에 재시작하면 남은 기다림은 사라지고, 그 기다림 때문에 같은 종목의 새 체결이 끝까지 기다리던 것도 사라진다(대상이 있던 첫 대사가 본 새 체결의 기다림은 빼고, #94). 그러면 체결이 빠진 보유나, 목록이 되돌린 몫이 아직 남아 있는 보유로 재개하고 계획이 나올 수 있다(늦게 따라온 몫은 `POSITION_UNEXPLAINED`로 드러난다). ack만 본 체결은 늘었든 되돌려졌든 기준선에 들어가지 않으므로 재시작하면 처음부터 다시 기다린다. 되돌린 체결의 기다림이 끝날 때까지도 같은 수량의 다른 변화(이체나 목록에 없는 매매)와 합이 맞으면, 되돌린 몫이 남은 보유로 보고 없이 계획이 나올 수 있다(R5). 기다리는 동안 브로커가 끝 상태인 그 주문을 조회 창 안에서도 목록에서 빼면, 그것만으로는 막지 않는다(R3). 마지막으로 본 체결은 R5가 비교하지만(#104), 빠진 뒤에 목록이 했을 변경은 아무도 보지 못한다. 기다리던 체결이 이미 기준선에 있던 주문은 재시작하면 조회 창의 이유도 함께 사라진다(위의 사라지는 기다림과 같은 경우다).
- **R8. 체결 기록.** 주문당 평균 1행을 `FILL_OBSERVED`로 기록한다. 계획의 refPrice와 그날 종가(브로커 일봉, 가정 A21) 대비 차이를 bp로 남긴다. 기준이 없으면 그 필드는 빠진다(§8.3). 이 값이 기록 탭의 "체결과 시뮬레이션 가정"이다. 같은 `(orderId, observedAt)`의 뒤 행은 앞 행에 없던 선택 필드(`diffVsCloseBp`, `feeUsd`, `settlementDate`)만 더할 수 있다. 다른 필드가 다르면 뒤 행을 적용하지 않고 재현 차이로 센다. 차이는 정수 bp이고 0 쪽으로 버린다. **무효 규칙(#31):** `diffVsCloseBp`를 처음 채운 장부 행의 장부 기록 시각이 그 체결일 16:00 ET 전이면, 뷰는 그 값을 없는 값으로 본다. 그 체결은 다시 종가를 기다리고, 뒤 행이 확정 종가로 채울 수 있다(무효인 값만 바꿀 수 있는 예외다). 체결일은 뷰가 아는 날(주문일과 처음 본 날이 같은 날)이고, 뷰가 체결일을 모르는 체결에는 이 규칙을 적용하지 않는다(그런 값은 브로커 체결 시각의 날로 계산했고, 뷰가 다시 채울 수도 없다). 기준은 고정 16:00 ET다. 조기 마감일 13:00~16:00 ET에 쓴 값은 같은 종가로 다시 채워져 해가 없다. 행의 `observedAt`은 기준이 아니다. 장부 이벤트는 바꾸지 않는다. 지평(8일)이 지난 무효 값은 빈 값으로 남고 기록 탭과 평균에서 빠진다. **국내 종목(#194):** 국내 체결은 종가와 견주지 않는다. 체결일은 뉴욕 날짜이고 일봉의 날짜는 KST라 전날 종가를 고를 수 있다. 점검은 국내 종목의 종가를 묻지 않고, 옛 게이트웨이가 장부에 적은 값은 그대로 두되 `log`와 `fills/summary`에서 뺀다.
- **R9.** 결과는 `RECONCILE{ok, codes}`로 남긴다. 목록을 끝까지 읽지 못한 시도는 `RECONCILE`을 쓰지 않고 미룸 코드를 `CHECK`에 남긴다. 계획(P2)과 재개(H4)에는 OK이고 신선한 대사가 필요하다.

### 8.10 정지와 재개

- **H1.** 정지 여부는 장부에서 계산한다. 마지막 `RESUME` 뒤에 `HALT`가 있으면 정지 상태이고, 재시작해도 유지된다. 장부가 아직 받지 않은 정지도 유효하고, 장부 밖 파일로 재시작을 넘긴다(L3 "기록하지 못한 정지").
- **H2. 정지할 수 있는 쪽.**
  - 시스템: §8.14의 정지 코드.
  - 폰의 소유자: 로그인 세션이면 된다(`OWNER_HALT`).
  - Mac의 소유자.
  - `OWNER_HALT`가 이미 있으면 소유자의 정지는 이벤트를 더 쓰지 않고 성공으로 답한다. 진행 중인 재개는 그래도 막는다(H4).
- **H3. 정지 중 동작.**
  - 승인할 계획을 내지 않고 새 계획도 만들지 않는다(P2). M6에서는 정지 전에 나온 계획을 "정지 중, 참고용"으로만 보여 준다.
  - 아무것도 보내지 않는다.
  - 읽기와 대사는 계속한다. 단 `IP_NOT_ALLOWED`와 `AUTH_INVALID`일 때는 읽기도 멈춘다.
  - 브로커에 이미 있는 주문을 자동으로 취소하지 않는다.
- **H4. 재개.** Mac의 관리 소켓에서 `pbl resume --codes …`로만 한다. 폰과 HTTP에는 재개 경로가 없다.
  - 조건: 체인과 앵커 검증이 OK, 새 대사가 OK, `UNKNOWN` 없음, 코드별 조건(§8.14) 충족. `--codes`는 마지막 `RESUME` 뒤에 쌓인 정지 코드 전부여야 하고, 일부만 적으면 거부한다. 재개가 하는 점검의 `SNAPSHOT`이 앵커 쓰기에 실패했으면(L3) 그 대사는 OK로 치지 않고 `reconcile-not-ok`로 거부한다. 앵커가 그때까지 뒤져 있으면 체인과 앵커 검증이 먼저 거부한다(`chain-not-verified`).
  - 재개하면 `RESUME{codes}`를 기록한다. 기록하기 전에 풀려는 정지를 장부 밖 파일에 적지 못하면 `halts-file-write-failed`로 거부하고, `RESUME`의 커밋이 오류로 답하면 `ledger-write-failed`로 거부한다. 어느 쪽이든 정지는 재시작 뒤에도 유효하다(L3 "재개의 쓰기"). 예외는 커밋은 됐고 앵커 쓰기만 실패한 `RESUME`이다. 답은 같은 `ledger-write-failed`지만 풀려던 정지는 풀렸고, 실패한 앵커의 `LEDGER_WRITE_FAILED`가 새로 정지한다.
  - 재개 도중 소유자가 다시 정지하면 정지가 이긴다. `RESUME`을 커밋하기 전에 온 정지는 종류가 같아도 재개를 `halted-meanwhile`로 거부하고, 커밋과 겹친 정지는 그 뒤의 새 `HALT`가 된다. 성공으로 답한 정지가 그 재개에 풀리는 일은 없다. 재개 도중인지는 장부가 아니라 메모리로 본다. 재시작하면 재개도 끊기고 정지는 장부에 남는다(H1).
- **H5.** `AUTH_INVALID`에서 재개할 때는 토큰을 한 번 다시 받는다. 다른 발급자가 없다는 소유자 확인(`--confirm-single-issuer`)이 필요하다.
- **H6.** 정지할 때마다 알림 `attention`을 한 번 보낸다(N4의 빈도 제한 안에서). 종료는 밀린 정지를 쓰기만 하고 알림을 기다리지 않는다. 대신 시작할 때, 유효한 시스템 정지 가운데 그 뒤로 `attention`이 나간 적 없는 것이 있으면 한 번 알린다(그때 N4에 막히면 알리지 않는다). 파일에서 되살린 정지(L3)는 장부에 쓸 때 알린다. 장부가 그 알림의 `NOTIFY_SENT`(N4)를 거부하면 알림은 밀린 것이고, 장부가 받을 때까지 스케줄러의 박자마다 다시 시도한다(#232).

### 8.11 장부

- **L1. 형식.** SQLite 파일 하나다. 이벤트 표는 `events(seq INTEGER PRIMARY KEY, ts TEXT, kind TEXT, v INTEGER, payload BLOB, prev BLOB, hash BLOB)`이고, `payload`는 JCS 바이트다.
- **L2. 해시.** `hash = SHA-256("pbl/ledger/v1" ‖ 0x00 ‖ u64be(seq) ‖ ts ‖ 0x00 ‖ kind ‖ 0x00 ‖ u16be(v) ‖ payload ‖ prev)`다. 첫 이벤트 `GENESIS`의 `prev`는 0으로 채운 32바이트다. `seq`는 1부터 빈틈없이 붙는다.
- **L3. 내구 커밋.** WAL, `synchronous=FULL`, macOS의 `fullfsync`와 `checkpoint_fullfsync`를 켠다. 커밋이 돌아온 뒤에만 그 이벤트가 기록된 것으로 본다. 게이트웨이의 커밋은 넷 중 하나로 답한다. 기록됨(커밋과 앵커 쓰기가 모두 성공), 앵커 쓰기만 실패, 오류로 답했지만 파일에는 남음(다음 커밋이 성공하기 전까지 확실하지 않다, L5), 거부됨(장부에서 보이지 않는다)이다. **내구 커밋(O2)은 첫째 답뿐이다.** 쓰기에 실패하면 `LEDGER_WRITE_FAILED`로 정지한다. 장부가 읽기에 실패한 점검의 정지(`IP_NOT_ALLOWED`, `AUTH_INVALID`, `CLOCK_SKEW`)나 계획 단계의 정지(`PLAN_INVARIANT`)를 받지 않으면 그 정지도 장부의 실패 코드와 함께 메모리에서 유효하고(H3의 읽기 중단 포함), 장부가 다시 받을 때 함께 쓴다. 커밋은 됐고 앵커 쓰기(L5)만 실패한 이벤트는 장부에 있는 것이다. 그때도 `LEDGER_WRITE_FAILED`로 정지하지만, 같은 정지가 장부에서 이미 유효하면 다시 쓰지 않는다. 앵커가 계속 실패해도 같은 정지는 한 번 기록하고 한 번 알린다. 장부가 거부한 쓰기의 정지는 메모리에 남아 다시 시도한다. 다만 일정이 시킨 점검은 장부에 남기지 못하면(§8.9 R2), 끝날 때 장부에서 이미 유효한 정지를 메모리에 겹쳐 두지 않는다. 재개가 하는 점검은 여기에 들지 않고, 그 점검이 잃은 쓰기의 정지는 재개 뒤에도 남는다. 그래서 장부가 `HALT`는 받고 점검의 쓰기만 거부해도 다시 할 때마다 정지가 늘지 않는다(#232). 한 결정(점검 판정이나 소유자 동작)의 이벤트는 한 트랜잭션으로 커밋한다. 소유자 동작은 목표 설정(대기 중인 변경의 `TARGET_CANCELED`, `TARGET_PROPOSED`, 첫 목표의 `TARGET_EFFECTIVE`)과 주문 ack(O10의 `ORDER_OBSERVED`와 `ORDER_ACK`들)처럼 소유자가 일으켜 이벤트를 쓰는 동작이다. 재개(H4)의 쓰기 시험(`CONFIG_SET`)은 재개 조건을 재는 따로의 결정이라 `RESUME`보다 먼저 자기 트랜잭션으로 커밋하고, 재개가 거부돼도 남는다. 쓰기가 실패하거나 프로세스가 죽어도 그 결정의 이벤트는 전부 남거나 하나도 남지 않는다. L2와 L6은 각 이벤트에 그대로 적용하고, 게이트웨이는 트랜잭션이 커밋된 뒤에만 그 이벤트들을 투영에 접는다.
  - **기록하지 못한 정지(#116).** 메모리에만 있는 정지는 장부 옆의 `ledger.halts`(권한 0600)에도 남긴다. 형식 버전과 정지 코드만 적고 금액, 수량, 종목, 주문은 적지 않는다. 그런 정지가 생기거나 바뀔 때마다 앵커(L5)와 같은 방법으로 쓰고, 그 `HALT`의 쓰기가 성공한 뒤에만 지운다. 쓰기가 오류로 답한 `HALT`는 장부에 있어도, 점검이 직접 쓴 것까지 다음 쓰기가 성공할 때까지 파일에 둔다. 주문별 ack가 필요한 코드(`UNKNOWN_ORDER`, `RECONCILE_MISMATCH`)는 주문 없이는 풀 수 없으므로 적지 않는다. 그때는 함께 선 장부의 실패 코드가 남는다. 재개가 `RESUME`을 쓰는 동안(아래)을 빼면 정상 실행에서는 이 파일이 없고, 장부의 이벤트와 형식은 그대로다.
  - **재개의 쓰기(#118).** `RESUME`을 커밋하기 전에 풀려는 정지의 코드를 이 파일에 먼저 적고, 커밋이 성공한 뒤에만 지운다. 적지 못하면 `RESUME`을 쓰지 않고 재개를 거부한다(H4). 주문별 ack가 필요한 코드는 `LEDGER_WRITE_FAILED`로 적는다(그 주문은 이미 ack했으므로 재개로 풀린다). 커밋과 지우기 사이에 죽으면 정지가 한 번 더 걸린다(풀리지 않는 쪽).
    - 커밋이 오류로 답하면 그 `RESUME`이 장부에 남았든 아니든 풀려던 정지가 이 프로세스와 다음 시작에서 모두 유효하다. `RESUME`이 장부에 있으면 그 정지는 메모리에 서고, 장부가 받을 때 새 `HALT`로 쓴다. 그 전에 다른 쓰기가 성공해도 파일에 남는다.
    - 커밋은 됐고 앵커 쓰기만 실패한 `RESUME`은 장부에 있는 것이므로 정지를 푼다. 실패한 앵커가 `LEDGER_WRITE_FAILED`로 새로 정지한다.
    - 커밋이 오류로 답한 뒤 장부의 끝도 읽지 못했으면, 그 프로세스의 다음 쓰기가 `LEDGER_CHAIN_BROKEN`으로 거부될 수 있다. 재시작이 장부를 다시 검증하고, 정지는 파일에서 돌아온다.
  - **시작.** 파일이 있으면 그 코드로 정지한 채 열고(H3의 읽기 중단 포함) 장부가 받을 때 `HALT`로 쓴다. 같은 코드가 장부에서 이미 유효하면 다시 쓰지 않는다. `LEDGER_CHAIN_BROKEN`과 `LEDGER_ANCHOR_MISMATCH`는 시작할 때 체인과 앵커가 검증됐으므로(L5) `LEDGER_WRITE_FAILED`로 바꿔 정지한다. 그대로 두면 멀쩡한 장부를 `--recover`로 버려야만 풀린다.
  - **깨진 파일.** 읽을 수 없거나, 형식이나 버전이 다르거나, 모르는 코드, 정지가 아닌 코드, 주문별 ack가 필요한 코드(`UNKNOWN_ORDER`, `RECONCILE_MISMATCH`)가 있으면 파일을 그대로 두고 `LEDGER_WRITE_FAILED`로 정지한 채 연다. 덮어쓰지 않는다. 그 정지가 장부에 들어가거나, 그 전에 다른 코드의 정지가 생겨 새 파일로 바꿀 때 지우지 않고 `ledger.halts.broken-<n>`으로 이름을 바꾼다. 그래서 푸는 방법은 재개(H4) 하나다. 치워 둔 파일이 999개면 더 치우지 않고 시작할 때마다 정지한다. 그때 깨진 파일이 있으면, 파일에 `LEDGER_WRITE_FAILED`가 아닌 코드로 적어야 하는 정지가 든 재개도 거부된다.
  - **파일 쓰기나 지우기의 실패.** 메모리의 정지는 그대로 유효하다. 로그에 고정 코드(`HALTS_FILE_WRITE_FAILED`, `HALTS_FILE_REMOVE_FAILED`)를 남기고 박자마다 다시 한다. 지우기 전에 죽으면 정지가 한 번 더 걸릴 수 있다(풀리지 않는 쪽).
  - **한계.** 장부가 거부한 뒤 파일을 다 쓰기 전에(깨진 파일의 이름을 바꾸고 바로 새 파일을 넣는 두 이름 바꾸기 사이 포함) 죽거나, 장부와 파일이 모두 쓰기를 거부하는 채로(디스크가 찼을 때 등) 죽으면 그 정지는 남지 않는다. 읽기가 끝나기 전에 죽은 점검이 볼 정지도 없다. 원인이 남아 있으면 시작할 때의 첫 쓰기나 첫 점검이 다시 정지한다.
    - 장부가 대사의 정지(`RECONCILE_MISMATCH`, 첫 대사의 `UNKNOWN_ORDER`)를 거부하면 장부의 실패 코드만 남는다(주문은 파일에 적지 않는다). `RECONCILE`도 함께 거부됐으므로 다음 점검과 재개(H4)의 점검이 같은 장부로 다시 판정한다. 그 사이 브로커의 목록이 바뀌어 없어진 불일치는 정지로 남지 않는다.
    - 장부가 소유자의 정지(`OWNER_HALT`)를 거부하면 요청이 `ledger-write-failed`로 거부되고 장부의 실패 코드로 정지한다. `OWNER_HALT`라는 코드는 남지 않는다.
    - 쓰기가 오류로 답해 거부된 소유자 동작도 장부에 있을 수 있다. 앵커만 실패했거나 커밋이 오류로 답하고도 남았으면 바로 유효하고, 오류로 답한 프레임이 WAL에 남았으면 강제 종료 뒤 재시작한 장부에서 유효해진다. 예외는 둘이다. `RESUME`은 위의 방법으로 막고, 확실하지 않은 패스키 승인(`PASSKEY_ENROLLED`)은 장부에 있어도 자격을 활성화하지 않는다(W3a). `POSITION_ACK`이면 거부된 ack가 유효한 것이다. 그래서 ack가 거부됐거나 그 뒤 재시작했으면 `status`와 장부 기록을 먼저 본다([런북](m6/runbook.md#6-정지와-재개)).
- **L4. 추가 전용.** 이벤트 표의 UPDATE와 DELETE는 트리거로 막는다. 계획과 주문의 현재 상태를 담는 투영 표는 장부에서 다시 만들 수 있는 캐시이고, 해시 체인에 들지 않는다. 시작할 때마다 다시 만든다.
- **L5. 앵커.** 커밋할 때마다 `ledger.anchor`(seq, hash)를 임시 파일에 쓰고 이름을 바꾼 뒤 fullfsync로 갱신한다. 한 트랜잭션에 이벤트가 여럿이면 커밋한 뒤 마지막 이벤트로 한 번 갱신한다. 그래서 커밋과 앵커 쓰기 사이에 죽으면 다음 시작의 앵커 지연은 그 묶음의 길이다. 앵커 쓰기가 실패하면 성공할 때까지 박자마다(점검의 시작과 종료 때도) 앵커만 다시 쓴다. 이벤트는 더하지 않는다. 앵커가 뒤에 있는 동안에는 그 뒤의 이벤트가 장부에서 사라져도 다음 시작이 알 수 없기 때문이다. 커밋이 오류로 답한 이벤트는 파일에 남아 있어도 다음 커밋이 성공하기 전에는 이 재시도의 대상이 아니다(앵커가 장부보다 앞서면 시작이 거부된다). 여는 중이 아닌 검증(재개 전의 검증 등)도 뒤진 앵커를 고치지만, 장부의 끝이 그런 이벤트인 동안에는 고치지 않고 앵커가 뒤진 것을 오류로 보지 않는다(#196). 한계: 강제 종료 뒤의 시작은 그런 이벤트를 다른 이벤트와 가를 수 없어 앵커를 그 이벤트로 옮긴다. 다음 커밋이 성공하기 전에 전원까지 끊겨 이벤트가 사라지면 앵커가 앞선다. 앵커 뒤 꼬리의 이벤트가 모두 같은 `ts`이면(한 묶음의 모양) 정상 복구로 보고 `ANCHOR_LAG` 경보(DA7)를 내지 않고, `ts`가 다르면 지금처럼 경보한다. 한계: 한 점검의 여러 커밋은 같은 `now`를 쓰므로 같은 `ts`를 가질 수 있어, 앵커 쓰기가 연달아 실패한 꼬리나 같은 `ts`로 꾸민 꼬리는 이 경보가 잡지 못한다(앵커는 키 없는 해시다). 시작할 때 체인 전체를 검증하고, 앵커의 seq가 장부에 있으며 해시가 같은지 본다. 어긋나면 `LEDGER_CHAIN_BROKEN`이나 `LEDGER_ANCHOR_MISMATCH`로 정지한다.
- **L6. 시각.** 이벤트 시각은 지금과 직전 이벤트 시각 중 늦은 쪽이다. 시스템 시계가 직전 시각보다 5초 넘게 이르면 `CLOCK_SKEW`로 정지한다.
  - **점검의 두 시각(#107).** 점검은 관측 시각(`takenAt`)으로 판정하고, 남은 읽기(주문 목록, 보유, 종가)를 마치고 쓰는 시각으로 기록한다. 보유 변화의 기다림(R7), 신선도, 컷오프와 만료, 계획의 `createdAt`, 체결의 `observedAt`은 관측 시각이다. 체결의 기다림(R7)만 주문 목록을 다 읽은 시각에 시작한다(#104). 한 점검의 이벤트는 모두 같은 기록 시각을 갖는다. 그래서 읽는 동안 소유자가 정지시켜도 점검의 기록이 그 정지보다 이르지 않고, 점검은 그 정지를 보고 계획을 내지 않는다. 읽는 동안 시계가 뒤로 가면 관측 시각으로 기록하므로, 그 뒤의 이벤트에서 역행이 드러난다. 재현(섀도)은 관측 시각으로 다시 계산한다. 점검이 기록한 주문의 `listGraceSec`(R7 첫 문장)도 그 주문을 본 관측부터 센다. 이벤트에는 관측 시각이 없으므로, 뷰는 기록 시각이 같은 `SNAPSHOT`(같은 점검이 먼저 쓴 것)의 `takenAt`을 쓴다. 계좌 화면의 `stale`도 `takenAt`부터 세고, 섀도에서 점검한 날은 기록한 날이 아니라 관측의 거래일이다.
- **L7. 쓰는 프로세스는 게이트웨이 하나다.** SQLite 배타 잠금을 잡는다. CLI는 관리 소켓으로 요청하고, 게이트웨이가 멈춰 있을 때만 읽기 전용으로 검증한다. 예외는 게이트웨이가 멈춘 상태의 새 장부 생성(L8)이다. CLI가 `token.lock`을 쥔 채 폴더에서 직접 만든다.
- **L8. 없으면 만들지 않는다.** 장부가 없으면 게이트웨이는 시작하지 않는다(`LEDGER_MISSING`). 새 장부는 소유자의 `pbl ledger init`으로만 만든다. §7의 기준선 규칙과 같다.
  - 체인이 깨진 뒤에는 `pbl ledger init --recover`를 쓴다. 옛 장부는 지우지 않고 이름을 바꿔 읽기 전용으로 보관한다. 옛 장부가 받지 못한 정지의 파일(L3)도 `ledger.broken-<시각>.halts`로 함께 보관하므로 새 장부를 멈추지 않는다. 장부 없이 이 파일만 남아 있으면 `pbl ledger init`은 남은 앵커가 있을 때처럼 거부하고, `--recover`가 보관한다.
  - `--recover`로 만든 장부는 `GENESIS.recovered=true`를 단다. 이 값은 기록일 뿐이고 아래 점검은 이 값과 상관없이 돈다. 앵커와 장부가 같은 폴더에 있어 함께 사라질 수 있으므로, 첫 설치와 소실을 구별할 근거가 없기 때문이다.
  - **새 장부의 첫 대사.** 모든 새 장부에 적용한다. 첫 대사는 장부에 `RECONCILE`이 아직 없을 때의 대사다. 장부를 만들고 `listGraceSec`가 지난 뒤에 하고, 읽다가 미뤄지면(`RATE_LIMITED` 등) `RECONCILE`을 쓰지 않으므로(R9) 첫 대사로 치지 않는다.
  - 생성 거래일은 장부를 만든 시각 이하의 마지막 뉴욕 거래일이다. 미체결 주문(그 점검이 OPEN에서 본 뒤 CLOSED로 옮겨 간 주문 포함)이나 생성 거래일 이후에 낸 주문이 있으면, 우리 주문인지 구별할 수 없으므로(R4) 구별 없이 대상으로 삼는다. 생성 거래일 전에 냈고 CLOSED에만 있는 주문은 첫 대사의 조회 창(생성 거래일의 7일 전부터, R4)에 들어와도 대상이 아니다. 대상 판정은 장부에 그 `orderId`가 있는지와 상관없다.
  - 대상이 있으면 이 순서로 커밋한다. `HALT{codes:[UNKNOWN_ORDER], orderIds}`, 대상마다 `EXTERNAL_ORDER`(이미 있으면 다시 쓰지 않는다), `RECONCILE{ok=false}`. 이때 `EXTERNAL_ORDER`를 쓰지 않은 목록의 주문(대상이 아니거나 이미 기록한 주문)은 체결 수량을 `RECONCILE.unrecordedFills`에 적는다(R5). 중간에 죽으면 `RECONCILE`이 없으므로 첫 대사가 다시 돌고, 정지는 H1로 유지된다. 첫 대사가 본 체결은 보유가 따라올 때까지 기다린다(R7, #94). 대상이 없어 첫 대사가 그 기다림으로 미뤄진 동안에 낸 주문은 아직 대상이다. 첫 대사가 끝난 뒤 생긴 주문은 대상이 아니다.
  - 소유자는 관리 소켓에서 `pbl ack --list`로 대상을 보고 `pbl ack <orderId>`로 건별로 받아들인다(`ORDER_ACK{orderId, code, haltSeq}`, `haltSeq`는 그 `HALT`의 이벤트 번호). 주문의 `origin`은 `external`로 남는다. `--list`는 재개를 막는 모든 `HALT`의 `orderIds` 가운데 ack가 없는 것을 보여 준다. `orderId`가 나오므로 소유자 터미널 전용이고 반출 진단이 아니다.
  - 재개를 막는 `HALT`의 `orderIds` 전부에 그 `haltSeq`의 `ORDER_ACK`가 있어야 `pbl resume`이 통과한다(H4). `RECONCILE_MISMATCH`도 같다.
- **L9. 백업은 없다**(로드맵 소유자 결정). 장부를 잃으면 이력은 사라지고, 현재 상태는 브로커에서 다시 읽는다.
- **L10. 이벤트 종류.** 예약한 것까지 포함한 목록이다.

| 종류 | 단계 | 종류 | 단계 |
|---|---|---|---|
| `GENESIS`, `CONFIG_SET` | M6 | `HALT`, `RESUME`, `POSITION_ACK`, `ORDER_ACK` | M6 |
| `TARGET_PROPOSED`, `TARGET_EFFECTIVE`, `TARGET_CANCELED` | M6 | `PASSKEY_ENROLLED`, `PASSKEY_REVOKED`, `SESSIONS_REVOKED` | M6 |
| `SNAPSHOT`, `RECONCILE`, `CHECK` | M6 | `NOTIFY_SENT`, `ERROR` | M6 |
| `PLAN_PROPOSED`, `PLAN_STATE` | M6 | `APPROVAL_CHALLENGE`, `APPROVAL_ACCEPTED`, `APPROVAL_REJECTED` | M7 |
| `ORDER_OBSERVED`, `FILL_OBSERVED`, `MANUAL_MATCHED`, `EXTERNAL_ORDER` | M6 | `ORDER_INTENDED`, `ORDER_RESPONSE`, `ORDER_RESOLVED` | M7 |

`CHECK`는 정기 점검 하나의 결과다. 담는 것은 막음·미룸 코드, 계획 해시(있으면), 강제 시험 계획의 해시다. 강제 시험 계획은 이탈이 없어도 전체 복원을 계산한 것으로, 섀도가 계획 경로를 매일 거치게 하려고 둔다. 화면에는 보이지 않는다.

### 8.12 읽기 API와 세션

| 경로 | 인증 | 응답 키(이 목록 밖의 키는 없다) |
|---|---|---|
| `GET /api/v1/status` | 세션 | `mode`(`readOnly`·`armed`), `liveOrders`, `halted`, `haltCodes[]`, `haltedAt`, `haltedBy`, `lastSnapshotAt`, `quoteAgeSec`, `nextCheckAt`, `ledger{chainOk, headSeq, headHashPrefix, lastReconcileAt, reconcileOk}`, `targetPending{effectiveAt}` 또는 null |
| `GET /api/v1/account` | 세션 | `asOf`, `stale`, `totalUsd`, `totalKrw`, `fxUsdKrw`, `cashUsd`, `cashKrw`, `bandRule`, `positions[{symbol, qty, priceUsd, valueUsd, weightPct, targetPct, lowerPct, upperPct, band}]`, `curve[{date, totalUsd}]` |
| `GET /api/v1/plans/current` | 세션 | `plan`: null 또는 `{planId, planHashPrefix, state, variant, funded, reason, createdAt, cutoffAt, legs[{legNo, symbol, side, qty, orderType, timeInForce, limitPriceUsd, estNotionalUsd, match}], totals{sellUsd, buyUsd, feeUsd, slippageUsd}, dollars{haveUsd, needUsd, shortUsd}, after[{symbol, weightPct}], alternatives[{variant, planId, funded}]}`. `match`는 `matched`, `different`, `none`(P11). `alternatives`는 같은 관측에서 같은 이유로 나온 다른 계획 가운데 열린(`PROPOSED`) 것만이다 |
| `POST /api/v1/plans/{planId}/skip` | 세션 | 204 |
| `GET /api/v1/contribution?usd=` | 세션 | `usd`, `asOf`, `legs[{symbol, qty, costUsd, weightAfterPct}]`, `leftUsd`. 유효한 목표에 국내 종목이 있으면 409 `invalid_target`(T1). 정지 중이거나 관측이 없으면 목표와 관계없이 빈 `legs`다 |
| `GET /api/v1/log?kind=&before=` | 세션 | `items[{seq, at, kind, code, symbol?, side?, qty?, priceUsd?, diffPct?}]`, `next`. 체결 행은 `side`를 갖고, `diffPct`는 불리한 쪽이 양수다(매수 (평균−기준)/기준, 매도 (기준−평균)/기준). `meanDiffPct`와 같은 부호다 |
| `GET /api/v1/fills/summary` | 세션 | `count`, `since`, `meanDiffPct`, `meanCloseDiffPct?`, `assumedSlipPct`. `meanCloseDiffPct`는 종가 대비 차이가 있는 체결만의 평균이고 없으면 빠진다. 이 평균에는 국내 종목의 체결을 넣지 않는다(§8.9 R8). `/log` 체결 행도 `closeDiffPct?`를 갖는다. 부호는 `diffPct`와 같다(불리한 쪽이 양수) |
| `GET /api/v1/tax/estimate`(선택, §4 세금 옵션 뒤) | 세션 | `year`, `fifoKrw`, `movingAvgKrw`, `estimate: true` |
| `POST /api/v1/halt` | 세션 | 204 |
| `GET /api/v1/target` | 세션 | `current`: null 또는 `{assets[{symbol, weightBp, lowerBp?, upperBp?}], rule, cooldownHours, targetHashPrefix, effectiveAt}`, `pending`: null 또는 `{assets, rule, cooldownHours, targetHashPrefix, proposedAt, effectiveAt}` |
| `POST /api/v1/target` | 세션 + UV | `effectiveAt` |
| `DELETE /api/v1/target/pending?targetHashPrefix=&effectiveAt=` | 세션 | 204. 두 값은 화면이 보여 준 `pending`의 값이다(T2). 하나라도 없거나 형식이 아니면 400 `invalid_pending`, 대기 중인 변경과 다르면 409 `pending-changed`, 대기 중인 변경이 없으면 409 `nothing-pending` |
| `POST /api/v1/auth/options`, `/auth/verify`, `/auth/logout` | 없음 / 세션 | WebAuthn 표준 필드만 |
| `POST /api/v1/enroll/options`, `/enroll/verify` | Mac에서 발급한 1회 코드(10분). `verify`가 성공하면 자격은 대기 상태(5분, 메모리)이고 코드는 없어진다. 소유자가 Mac의 `pbl passkey enroll`에서 지문을 보고 승인해야 활성화되고, 그때 `PASSKEY_ENROLLED`를 커밋한다. 거절, 지문 불일치, 만료, 새 코드 발급, 재시작이면 버린다 | WebAuthn 등록 필드만 |
| `GET /api/v1/push/key` | 세션 | `publicKey`(VAPID 공개키, 압축하지 않은 P-256 점의 base64url, 패딩 없음) |
| `POST /api/v1/push/subscribe` | 세션 | 204. 구독을 파일에 쓰지 못하면 500 `push-write-failed`이고 구독은 전과 같다 |
| `GET /api/v1/life-plan` | 세션 | `version`, `plan`(저장된 것이 없으면 `version` 0, `plan` null) |
| `PUT /api/v1/life-plan?version=N` | 세션 | `version`(새 번호) |
| `DELETE /api/v1/life-plan?version=N` | 세션 | 204 |
| (M7) `POST /api/v1/plans/{planId}/challenge`, `/approve` | 세션 + UV | `challenge`, `expiresAt` / `approvalId` |

- **평가액(`account`).** `positions[].valueUsd`는 §8.3의 종목의 달러 평가액이고, `priceUsd`는 1주의 달러 평가액이다(국내 종목도 달러). `totalUsd`는 `valueUsd`의 합에 달러 매수 가능액 `cashUsd`를 더한 값이고 µ달러까지 맞는다. `totalKrw`는 `totalUsd × fxUsdKrw`다. 원화 현금 `cashKrw`는 둘 다에 들어 있지 않다. 평가액을 모르는 종목은 `priceUsd`와 `valueUsd`가 0이고, 하나라도 있으면 `totalUsd`와 `totalKrw`도 0이다. `curve`는 장부의 관측마다 그때의 시세와 환율로 같은 계산을 한 값이며 게이트웨이가 시작할 때 다시 만든다. 평가액을 모르는 관측은 점을 만들지 않는다.
- **범위가 있는가(`account.bandRule`).** 유효한 목표의 규칙에 밴드가 있으면(`band`, `composite`) 참이고, 밴드가 없는 규칙이거나 유효한 목표가 없으면 거짓이다. 관측이 없어도 규칙대로 답한다.
  - 거짓이면 게이트웨이는 어느 비중도 범위와 견주지 않는다. 그때 목표 종목의 `band`는 늘 `inside`이고 범위 안이라는 뜻이 아니다. `lowerPct`와 `upperPct`는 종목에 적힌 상하한이거나, 없으면 목표와 같은 값이다. 화면은 범위 대신 목표를 보인다.
  - 참이면 `band`가 판정이다. 상하한이 같은 것은 폭이 0인 범위다. 목표 종목의 평가액 합이 0이면 밴드가 있어도 이탈로 보지 않아 `band`가 `inside`다. 견준 것이 아니므로 화면은 범위만 보이고 「범위 안」과 초록을 쓰지 않는다(#241).
  - 필드가 없는 응답(이 필드보다 옛 게이트웨이)도 화면은 읽는다. 상한이 하한보다 크면 범위로 보고, 같으면 범위가 있는지 모르는 것이라 목표와 이탈 판정만 보이며 범위 안이라고 하지 않는다.
- **오래된 값(`account.stale`).** 마지막 관측 뒤에 예정된 첫 점검의 시각에 `checkIntervalMin`을 더한 때가 지나도 새 관측이 없으면 참이다. 정기 점검 사이에는 마지막 관측에서 점검 간격 두 번이다. 컷오프 전 마지막 정기 점검의 다음은 마감 뒤 점검이고, 그다음은 뉴욕 날짜가 바뀐 뒤의 점검(여기서는 00:30으로 센다), 그다음은 개장 뒤 첫 정기 점검이다. 그 사이에는 시간이 지난 것만으로 참이 되지 않는다. 예정보다 먼저 한 점검(게이트웨이 시작 때 등)이 실패하면, 마지막 관측 뒤 잇따른 실패의 첫 시각과 예정된 시각 가운데 이른 쪽에서 센다. 관측을 장부에 남기지 못한 점검도 실패다(#232). 관측이 없으면 참이다. 관측 날의 개장 시각을 모르면(장부에는 마감만 있다) 정기 점검이 이미 시작된 것으로 본다. 화면 표시에만 쓰고 계획의 신선도(§8.5 P2)와 무관하다.
- **기록의 가격(`log`).** 국내 종목의 행에는 종류와 관계없이 `priceUsd`가 없다. 장부의 가격이 원화이고 행에 환율이 없기 때문이다(§8.3). 수량, 방향, `diffPct`는 그대로 내고, `closeDiffPct`는 국내 종목의 행에 없다(§8.9 R8).
- **W1.** 응답은 표의 키만 갖는다. 브로커 응답을 그대로 넘기지 않고, 필드마다 새로 만든다.
- **W2.** 어떤 응답에도 다음이 없다. 계좌 번호와 계좌 순번, client id와 secret, 토큰, `orderId`와 `clientOrderId` 전체, 장부 원문, 파일 경로, VAPID 개인키.
- **W3. 세션.** 패스키 인증(UV=1) 뒤 `__Host-` 쿠키를 준다(Secure, HttpOnly, SameSite=Strict). 서버에는 토큰의 해시만 둔다. 유지 기간은 기본 7일이고, Mac에서 전부 폐기할 수 있다(`SESSIONS_REVOKED`). 게이트웨이는 시작할 때마다 모든 세션을 폐기한다(`SESSIONS_REVOKED`). 포트가 비는 창(재부팅 뒤 서비스 사용자 로그인 전, 정지 중)에 가로챈 쿠키를 재시작 뒤 쓰지 못하게 하려는 것이다. 소유자는 재시작 뒤 폰에서 패스키로 다시 로그인한다.
- **W3a. 등록 승인.** 지문은 자격 id(폰이 보낸 base64url 문자열)의 SHA-256 앞 8바이트를 4자리씩 끊은 소문자 16진수(`xxxx-xxxx-xxxx-xxxx`)다. 폰은 자기 등록이 성공한 뒤 자기 자격에서 직접 계산해 보이고, Mac은 대기 중인 자격의 지문을 보인다. 소유자는 둘이 같을 때만 `yes`로 승인한다. 승인 요청은 보여 준 지문을 실어 게이트웨이가 다시 맞춘다. 승인(`PASSKEY_ENROLLED`)이 장부에 커밋된 뒤에만 자격을 활성화한다. 앵커 쓰기만 실패한 커밋(L3)도 커밋된 것이므로 활성화하고 승인됐다고 답하며, 쓰기 실패는 정지로 알린다. 오류로 답했지만 파일에는 남은 커밋과 거부된 커밋이면 활성화하지 않고 거절한다. 대기에 들어가면 `attention` 알림을 보낸다(N4를 따른다).
- **W4.** 상태를 바꾸는 요청은 `Origin`이 설정한 Serve 주소와 같고 `X-PBL-Request: 1` 헤더가 있어야 받는다. `Host`가 설정값이 아니면 모든 요청을 거부한다.
- **W5.** Serve 식별 헤더의 로그인 이름이 설정한 소유자와 다르면 거부한다. 이 헤더는 로컬에서 위조할 수 있으므로 인증 근거로 쓰지 않는다(가정 S5).
- **W6.** 앱 정적 파일과 백테스트 데이터는 같은 origin에서 제공한다. 백테스트는 로그인이 없어도 된다. CSP는 `default-src 'self'`, `connect-src 'self'`이고 외부 스크립트는 없다.
- **W7. 시험.**
  - 경로마다 JSON 키 집합이 `crates/pbl-gateway/api/examples/`의 예시와 같은지 본다.
  - 가짜 서버가 심은 비밀 표식(가짜 토큰, 가짜 계좌 번호)이 어떤 응답 바이트에도 나오지 않는지 본다.
  - 인생 계획(W8)은 실제 요청으로 본다. 세션 없는 읽기·쓰기·삭제의 거부, W4의 검사, 버전 거절과 동시 쓰기, 크기와 객체 검사, 파일 권한, 깨진 파일과 쓸 수 없는 파일(파일 자리의 폴더, 만들 수 없는 임시 파일)에서의 시작과 점검, 삭제 뒤의 폴더, 심어 둔 표식이 장부, 프로세스 로그, `redacted` 진단 출력, 다른 응답, 저장 폴더의 다른 파일에 없는지다. 알림 본문은 종류 하나로만 만들어져(N1) 내용을 담을 수 없다.
- **W8. 인생 계획 저장**([ADR 0005](adr/0005-life-plan-outside-the-ledger.md)). `PUT`과 `DELETE`는 상태를 바꾸는 요청이므로 W4를 따른다. 읽기, 쓰기, 삭제는 모두 세션(W3)이 있어야 하고, 추가 서명(T3)은 받지 않는다.
  - **내용.** 게이트웨이는 내용을 해석하지 않는다. `PUT`의 본문이 곧 인생 계획이고, 크기(32 KiB 이하, 32768바이트)와 JSON 객체인지만 본다. 객체인지는 JSON 파서로 보므로, 중첩이 128단계 이상이거나 배정밀도 범위를 넘는 수(`1e999`)가 든 본문, 짝 없는 surrogate 이스케이프(`\ud800`)가 든 문자열은 객체가 아닌 것으로 거절한다. 받은 바이트를 그대로 저장하고 `GET`의 `plan`에 그대로 돌려준다. 뜻의 검사는 화면이 한다.
  - **버전.** 저장할 때마다 게이트웨이가 새 번호를 준다. 저장본이 없으면 0이다. 새 번호는 `max(지금 번호 + 1, 이 프로세스가 마지막으로 준 번호 + 1, 게이트웨이 시각의 밀리초)`라서 삭제 뒤에 다시 만들어도 같은 번호가 나오지 않는다. 재시작 사이에 시계가 뒤로 간 경우는 예외다. `PUT`과 `DELETE`의 `version`이 지금 번호와 다르면 거절하고 저장본을 그대로 둔다. 번호 비교와 쓰기는 한 잠금 안에서 하므로 동시에 온 두 쓰기 가운데 하나만 성공한다.
  - **파일.** 저장 폴더의 `life-plan.json`(권한 0600)이고 최신본만 둔다. 같은 폴더의 임시 파일(`life-plan.json.tmp`, 0600)에 쓰고 동기화한 뒤 이름을 바꿔 넣고 폴더를 동기화한다. 쓰는 도중에 죽어도 옛것이나 새것 가운데 하나가 온전히 남는다. 남은 임시 파일은 다음 쓰기나 삭제가 지운다. 삭제는 파일과 임시 파일을 모두 지운다. 이력과 백업은 없다.
  - **실패.** 파일이 없으면 저장본이 없는 것이다. 파일을 읽을 수 없거나 형식이 깨졌으면 `GET`, `PUT`, `DELETE`가 모두 500 `life-plan-unreadable`이고 파일을 건드리지 않는다. 빈 인생 계획으로 덮지 않는다. 소유자가 Mac에서 파일을 옮기거나 지우면 다시 비어 있는 상태가 된다. 쓰거나 지우지 못하면 500 `life-plan-write-failed`다(쓰기 실패는 저장본을 그대로 둔다. 폴더 동기화만 실패하면 쓰기는 새것이 남고 삭제는 이미 지워졌을 수 있으니 다시 읽는다). 이 파일의 실패는 정지를 만들지 않고 장부에 남기지 않는다. 로그에는 고정 코드(`LIFE_PLAN_UNREADABLE`, `LIFE_PLAN_WRITE_FAILED`)만 남긴다.
  - **거절.** `version`이 없거나 10진 정수가 아니면 400 `invalid_version`, JSON 객체가 아니면 400 `invalid_plan`, 크기를 넘으면 413 `plan-too-large`, 번호가 다르면 409 `version-conflict`다.
  - **캐시.** 응답은 다른 API와 같이 `Cache-Control: no-store`다. 서비스 워커는 응답을 가로채거나 저장하지 않는다(`public/sw.js`에는 `fetch` 처리기가 없다).
  - **내보내기.** 화면이 파일로 내보낼 때의 이름은 `pbl-life-plan-YYYY-MM-DD.json`이다. `.gitignore`가 `pbl-life-plan*.json`을 막는다. 내보내는 파일은 저장 요청의 본문과 같고, 가져올 때 32768바이트를 넘는 파일은 열지 않고 지금 입력을 그대로 둔다.

### 8.13 알림

- **N1.** 알림 본문은 종류 열거값 하나로만 만든다. 만드는 함수는 계좌 데이터를 인자로 받지 않는다.
- **N2.** 허용 키는 `k`, `t`, `u` 셋뿐이다.

| `k` | `t` | `u` |
|---|---|---|
| `plan_ready` | 검토할 계획이 있습니다 | `/#/rebalance` |
| `attention` | 확인할 일이 있습니다 | `/#/home` |
| `service_down` | 서비스가 제대로 돌지 않습니다 | `/#/home` |
| `service_back` | 서비스가 꺼졌다가 다시 켜졌습니다 | `/#/home` |

- **N3.** 금액, 수량, 종목, 코드, 시각, 개수를 넣지 않는다.
- **N4.** 보내기 전에 `NOTIFY_SENT{k}`를 커밋한다. 같은 `k`는 6시간에 한 번까지만 보낸다. 예외는 `service_down`과 `service_back`이다. 게이트웨이가 없을 수 있는 때의 알림이라 장부를 거치지 않고, 횟수는 지킴이가 정한다(N7).
- **N5.** 본문은 Web Push 표준 암호화(RFC 8291)와 VAPID(RFC 8292)를 쓴다. 보내는 곳은 구독이 준 엔드포인트뿐이다.
- **N6. 시험.** 모든 `k`의 직렬화가 위 표와 바이트 단위로 같은지 본다.
- **N7. 지킴이의 알림.** 지킴이(8.2)가 서비스를 켜는 일을 마친 뒤에 시킨다. 보내는 것이 실패하거나 멈춰도 켜는 일은 달라지지 않는다.
  - 폰: `pbl-gateway --notify service_down|service_back`을 서비스 사용자의 로그인 세션에서 그 사용자로 돌린다. 저장된 구독에 차례로 한 번씩 보내고 끝난다. 하나라도 받았으면 성공이다. `push.json`과 VAPID 키를 읽기만 한다(키가 없으면 만들지 않고 실패한다). 장부, 토큰 잠금, 증권사 키, launchd 소켓에 손대지 않고, 45초가 지나면 남은 구독이 있어도 그만둔다. 다른 종류는 거부한다.
  - Mac: 화면에 로그인한 사용자의 세션에 창을 띄운다. 닫거나 사흘이 지날 때까지 남고, 지킴이는 답을 기다리지 않는다. 문구는 서비스가 제대로 돌지 않았다는 것과 서비스 사용자가 로그인되어 있지 않았다는 것 둘이고 따로 센다. 서비스가 살아난 뒤에도 남아 있을 수 있어 본 때(날짜와 시각)와 함께 지난 일로 적는다. 이 시각 말고는 바뀌는 값이 없다. 새 창은 앞의 창을 닫고 뜨므로 창은 하나다(시험 창은 따로다). 화면 사용자가 없으면 생길 때까지 미룬다.
  - `service_down`은 다음 중 하나면 Mac과 폰에 보낸다. ① 켜기를 세 번 해도 뜨지 않는다(`failing`). ② 자꾸 죽는다: launchd가 되살린 서비스가 또 죽은 것을 보았고, 이 꺼짐에서 켠 횟수와 죽은 횟수의 합이 세 번 이상이다(10분 넘게 떠 있으면 0부터 다시 센다). 정상 종료, SIGKILL, SIGTERM으로 끝났거나 종료 코드를 모르는 것은 소유자의 재시작과 구분할 수 없어 죽은 것으로 세지 않는다. ③ launchd의 답을 알 수 없고 서비스 사용자의 `pbl-gateway` 프로세스도 없는 것이 10분 이어졌다.
  - 로그인 안내: 서비스 사용자의 로그인 세션이 3분 넘게 없으면 Mac에만 보낸다(그때는 Keychain을 읽지 못해 폰에 보낼 수 없다).
  - `service_back`: 30분 넘게 꺼졌다가 켜져 10분 넘게 떠 있으면 폰에 보낸다.
  - 한 꺼짐에 알림마다 한 번이다. 서비스가 10분 넘게 떠 있거나, 소유자가 `disable`하거나, 설치·업그레이드가 지킴이를 멈추면 그 꺼짐은 끝난다. 10분을 채우기 전에 다시 꺼지면 같은 꺼짐이고 꺼진 시간을 더한다. 멈추기 전의 시간은 셈에 넣지 않는다.
  - 다시 보내기: 실패했거나 시간 안에 답을 받지 못한 알림만 2분, 10분, 60분 뒤에 세 번까지 다시 보낸다(그때도 보낼 이유가 있을 때만). 답만 잃은 것이면 같은 알림이 되풀이될 수 있다(많아야 네 번). 시도한 횟수는 보내기 전에 저장하므로, 지킴이 자신이 중간에 끊긴 알림은 다시 보내지 않는다. 창은 10초 안에 실패하지 않으면 뜬 것으로 본다. 실패는 지킴이 기록에 한 줄씩 남긴다.
  - 상태를 저장할 수 없으면 지난 일을 모르므로 켤 때와 같이 매시 첫 1분에만, 그때 꺼져 있으면 한 번 보낸다.
  - 시험 알림: 소유자가 `ops/upgrade.sh --test-alerts`로 부탁할 때만 보낸다. 부탁은 root만 남길 수 있고, 보내는 것은 cron이 부른 지킴이다. 위와 같은 길로 Mac에 "시험 알림입니다", 폰에 `service_back`을 한 번씩 보내고 되풀이하지 않는다. 꺼짐의 셈에 넣지 않고, 정지해 둔 서비스에도 보낸다.
  - 한계: 지킴이가 돌지 않는 동안(Mac이 꺼져 있거나 잠듦)은 아무것도 가지 않고, 그 시간은 30분 셈에 들지 않을 수 있다(켜져 있던 서비스는 Mac이 다시 뜬 뒤 첫 확인부터 꺼진 것으로 센다). launchd의 답을 알 수 없는 동안 소유자가 멈춘 서비스는 꺼진 것으로 알릴 수 있다.

### 8.14 오류·정지 코드

종류는 넷이다.
- **정지:** 전역이고 재시작에도 유지된다. 재개는 Mac에서만 한다.
- **막음:** 이번 계획만 막는다. 다음 점검에서 다시 본다.
- **미룸:** 일시적인 문제다. 읽기만 자동으로 다시 시도하고, 주문 전송은 다시 시도하지 않는다.
- **거부:** 앱의 요청을 거절한다. 상태는 바뀌지 않는다.

| 코드 | 종류 | 원인 | 풀리는 조건 | 단계 |
|---|---|---|---|---|
| `OWNER_HALT` | 정지 | 소유자가 폰이나 Mac에서 정지 | `pbl resume` | M6 |
| `IP_NOT_ALLOWED` | 정지(읽기도 멈춤) | 403 `ip-not-allowed`(가정 A4) | 소유자가 IP를 다시 등록하고 서비스를 다시 시작한 뒤 `pbl resume`. 클라이언트의 래치 때문에 재시작 없이는 풀리지 않는다. IP 반영 전에 재개하면 다시 래치되므로 재시작부터 다시 한다. 재개 때 읽기가 한 번 성공해야 한다 | M6 |
| `AUTH_INVALID` | 정지(읽기도 멈춤) | 만료 전 401 | `pbl resume --confirm-single-issuer`(H5) | M6 |
| `CLOCK_SKEW` | 정지 | 브로커 `Date`와 30초 넘게 차이(가정 A17) 또는 L6 | 시계를 고친 뒤 resume | M6 |
| `LEDGER_CHAIN_BROKEN`, `LEDGER_ANCHOR_MISMATCH` | 정지 | L5 | 소유자 조사 뒤 `pbl ledger init --recover` | M6 |
| `LEDGER_WRITE_FAILED` | 정지 | L3. 장부 크레이트의 `LEDGER_LOCKED`(다른 프로세스가 장부를 쥠)와 `LEDGER_INVALID_INPUT`(쓰려는 이벤트가 형식 위반)도 게이트웨이에서는 이 코드로 정지한다. CLI는 장부 크레이트의 원래 코드를 찍는다. 깨진 `ledger.halts`도 이 코드로 정지한다(L3) | 쓰기 시험이 성공한 뒤 resume. `LEDGER_INVALID_INPUT`은 버그이므로 수정본을 배포한 뒤 resume | M6 |
| `RECONCILE_MISMATCH` | 정지 | R3, O9 | 소유자가 조사한 뒤 대상 전부 `pbl ack <orderId>`(O10)와 resume | M6·M7 |
| `UNKNOWN_ORDER` | 정지 | L8(새 장부의 첫 대사에서 구별할 수 없는 주문) | 대상 전부 `pbl ack <orderId>` 뒤 resume | M6 |
| `POSITION_UNEXPLAINED` | M6 막음, M7 정지 | R5 | `pbl ack --position` | M6 |
| `PLAN_INVARIANT` | 정지 | P10 위반, 400 응답 | 수정본을 배포한 뒤 resume | M6 |
| `UNCLASSIFIED_RESPONSE` | 읽기: 미룸과 기록, 주문: 정지 | 분류표에 없는 응답, 쓸 수 없는 `commissionRate`(P8), 음수 `usdBuyingPower` | 분류표를 갱신 | M6·M7 |
| `ORDER_UNKNOWN` | 정지 | O6, U1 | U2~U4로 해소한 뒤 resume | M7 |
| `BUY_REJECTED` | 정지 | §8.8의 422 | 소유자가 환전이나 사전 절차를 마친 뒤 resume | M7 |
| `PLAN_PARTIAL` | 정지 | 첫 다리 뒤 거절 | 대사 OK 뒤 resume | M7 |
| `IDEMPOTENCY_CONFLICT` | 정지 | §8.8 | 해소하고 버그를 고친 뒤 | M7 |
| `MARKET_CLOSED`, `PAST_CUTOFF`, `STALE_QUOTE`, `SNAPSHOT_INCONSISTENT`, `OPEN_ORDERS_PRESENT`, `RECONCILE_STALE` | 막음 | P2, P3. 세션이 `OPEN`이 아니면(`PRE`·`POST`·`CLOSED`) `MARKET_CLOSED` 하나만 내고 컷오프 판정은 하지 않는다 | 다음 점검 | M6 |
| `TARGET_PENDING` | 표시만 | T2 | `effectiveAt` | M6 |
| `CAP_EXCEEDED` | M6 표시, M7 막음 | P10(g) | | M6·M7 |
| `NOT_ALLOWLISTED`, `SNAPSHOT_DRIFT` | 막음 | P10(h), A5 | 새 계획 | M7 |
| `RATE_LIMITED`, `BROKER_UNAVAILABLE` | 미룸 | 읽기의 429, 5xx, 시간 초과 | 자동. 점검 창을 넘기면 놓친 점검으로 기록한다 | M6 |
| `SESSION_REQUIRED`, `UV_REQUIRED`, `ORIGIN_MISMATCH`, `CREDENTIAL_REVOKED`, `ENROLL_CODE_INVALID` | 거부 | W3~W5 | | M6 |
| `APPROVAL_EXPIRED`, `APPROVAL_REPLAYED`, `PLAN_NOT_APPROVABLE` | 거부 | A3, A6 | | M7 |
| `CONFIG_INVALID`, `LEDGER_MISSING`, `TOKEN_LOCK_HELD` | 시작 안 함. 유효한 목표에 국내 종목이 있어서 난 `CONFIG_INVALID`는 막음 | §8.2, L8, `slipBp`·`feeReserveUsd` 범위(P6, P8), 국내 종목이 든 목표(T1, P2) | 원인을 없앤다. 목표 때문이면 미국 종목만 든 목표로 바꾼다 | M6 |

### 8.15 위험 대응표 (로드맵 "주문 안전장치")

`F#`은 가짜 서버 시나리오 번호다([M6 설계](m6/contract-8-draft.md) 4절).

| 위험 | 막는 규칙 | 시험 | 단계 |
|---|---|---|---|
| 중복 주문 | O1~O6, U1~U5, L3, L8 | 가짜 서버 F18~F20, F22, F23, F26. 다리마다 브로커 주문이 1건 이하이고 POST가 1회다 | M7(L3과 L8은 M6) |
| 수량 오류 | P5~P10, A1·A3·A5, §8.3의 정수와 10진수 | P10 proptest, 손계산 골든, Python 독립 검증 차이 0, 분할일 픽스처(F10) | M6, M7 |
| 매도만 체결 | P6, P9, O7, `BUY_REJECTED`, O5, 허용 목록 | F14, F15, F21. 매도 POST 0회, 재시도 0회 | M7 |
| 폰 분실·탈취 | W3, A2~A4, A6, H2·H4(재개는 Mac에서만), `pbl passkey revoke`, `pbl sessions revoke`, Tailscale 기기 제거(소유자) | 폐기된 자격 증명, 쓴 도전값, 세션만으로 한 승인이 모두 거부된다 | M6(세션), M7 |
| 원격 노출 | §8.2 네트워크, §8.2 바인드(launchd 소켓), W4~W6 | 루프백이 아닌 바인드면 시작 거부, 잘못된 Host·Origin 거부. launchd 소켓이 없거나 다른 주소·포트·개수면 시작 거부, 거부 뒤 대기 연결 없음, 카나리가 포트의 리스너 소유자(launchd 또는 서비스 사용자)와 Serve 대상(`127.0.0.1`)을 확인(고정 `netstat`·`lsof`·`ps` 출력 시험). 소유자가 tailnet 밖 접속 실패와 `serve status`를 확인 | M6 |
| 알림 내용 유출 | N1~N6 | 직렬화 바이트 비교 | M6 |
| 키 노출 | §8.2 저장 위치·관리·로그, W2, (M7) 태그 빌드와 무장 | 비밀 표식 0회. 개발 계정에서 카나리 Keychain 항목과 관리 소켓에 접근하면 실패한다 | M6, M7 |
| 토큰 충돌 | §8.2 토큰 잠금과 게이트웨이 단독 호출, H5 | F2, F3. 토큰 발급 1회 | M6 |
| 장부 훼손 | L1~L8, R1 | 바이트 변조, 행 삭제, 끝 자르기, 옛 사본 복원, 쓰는 중 kill | M6 |
| 오래된 데이터 | P2, P3, R7 | F5~F7. 휴장, 조기 마감, 지연 시세 픽스처 | M6 |
| (추가) 같은 Mac의 에이전트 | §8.2(별도 사용자, 0700, 관리 소켓, 바인드), W3, W3a | 개발 계정에서 세션 없이 API를 부르면 401, 소켓 접근은 실패. 포트를 먼저 쥐어도 게이트웨이가 그 포트로 뜨지 않는다. 코드만으로 등록한 자격은 Mac 승인 전에 로그인할 수 없고, 다른 지문은 승인되지 않는다 | M6 |
| (추가) 배포 경로 | §8.2 배포, W6의 CSP | 설치 스크립트가 태그와 깨끗한 작업 트리만 받는다 | M6 |
| (추가) 장부 소실 | L8, L9 | 장부 없이는 시작을 거부한다. F26: 새 장부의 첫 대사에서 구별할 수 없는 주문이 있으면 정지한다 | M6 |

### 8.16 이 절이 기대는 가정

토스 쪽 기준은 [토스 응답 형태 표](m6/toss-shape.md)(명세 v1.2.28 원문, 2026-11-05)와 [M5 결과](m5/results.md)다. 실제 응답은 M5의 읽기 호출 6건만 봤고, 오류 응답은 본 적이 없다. "문서"는 공개 문서에 적혀 있다는 뜻이고 실측이 아니다. 명세 버전이 바뀌면 형태 표를 다시 뽑고 이 표를 대조한다.

| ID | 내용 | 상태 | 근거 | 쓰는 규칙 |
|---|---|---|---|---|
| A1 | `GET /orders` 목록 항목에 `clientOrderId`가 온다 | **거짓.** 목록, 상세, 웹소켓 어디에도 없고 생성 응답에만 있다 | 명세 `Order`, M5 실측(CLOSED 목록) | §8.3, P13, U2, R4, L8 |
| A2 | `clientOrderId`로 조회하는 경로는 없다 | 참(문서) | 명세 경로 전수 | U2 |
| A3 | `clientOrderId`는 36자 이하이고 영문, 숫자, `-`, `_`만 쓴다. 멱등 창은 10분이다 | 참(문서) | 명세 `OrderCreateRequest` | §8.3 |
| A4 | 거절 코드 문자열과 HTTP 상태, 오류 본문에서 코드 필드의 위치 | 참(문서). 위치는 `error.code`다. 토큰 발급의 400, 401, 403만 OAuth2 형식(`error`, `error_description`)이고 403은 `access_denied`다. 토큰 발급 오류의 분류는 토스 읽기 클라이언트 단계(M6 S4)에서 정한다 | 명세, overview. 실제 오류 응답은 못 봤다 | §8.8, §8.14 |
| A5 | 표에서 확정 거절로 둔 4xx는 주문을 만들지 않았다. 429는 처리 전에 거절한 것이다 | 미확인. 401, 403, 429가 주문을 만들지 않았다는 문구가 없다. 429는 `UNKNOWN`으로 두었고, 401과 403을 확정 거절로 둔 것은 M7 설계 때 다시 본다 | overview | §8.8 |
| A6 | 매도 대금을 같은 날 다시 쓸 수 있는지, `buying-power`가 미결제 대금을 어떻게 다루는지 | 미확인. M7 파일럿에서만 알 수 있다 | M5 결과 | P6, P9, R6 |
| A7 | 주문 생성 응답이 동기적으로 `orderId`를 준다 | 참(문서) | 명세 `createOrder` | §8.7 |
| A8 | 주문 상태 열거값과 부분 체결 표현. 체결은 주문당 평균 1행이다 | 참(문서). 상태 10종은 형태 표에 있다. 부분 체결은 `PARTIAL_FILLED`와 `execution.filledQuantity`다. `PARTIAL_FILLED`는 OPEN과 CLOSED 목록 모두에 올 수 있으므로, 닫혔는지는 상태 값이나 상세 조회가 아니라 어느 목록에 있는지로 판단한다. `execution` 아래 실제 필드는 M5에서 보지 못했다 | 명세 `OrderStatus`, faq | §8.7, R8 |
| A9 | 주문이 목록에 반영되기까지의 지연, 페이지 처리, `from`·`to` 범위 | 부분. OPEN은 전량을 주고 `limit`·`cursor`를 무시한다. CLOSED는 기본 20, 최대 100, `cursor`로 잇는다. `from`·`to`는 KST 주문일이고 없으면 계좌 개설 이후 전체다. 반영 지연은 미확인이다(M6 수동 주문으로 실측) | 명세, faq | R7, U2 |
| A10 | 토스 앱에서 낸 주문이 Open API 주문 목록에 보인다 | 참(문서). 단 Open API가 지원하지 않는 호가 유형(시간외 종가 등)은 목록에 없다. 실측은 M6 첫 수동 주문에서 한다 | faq | P13, R5 |
| A11 | 장 캘린더가 정규장 마감을 KST로 주고 조기 마감을 반영한다 | 부분. 세션 시각은 KST이고 휴장은 null이다. 조기 마감 반영은 미확인이다 | 명세 `market-calendar` | P3 |
| A12 | 호가 단위 0.01달러이고, 정수 주 `LIMIT`+`CLS`를 받는다 | 부분(문서). 미국 지정가 1달러 이상은 소수 둘째 자리까지이고 초과분은 절삭한다. `CLS`는 미국 `LIMIT`만이다. 실제 접수는 M7 파일럿에서 본다 | 명세 `price`, `timeInForce` | P8 |
| A13 | 시세 응답에 시세 시각이 있다 | 부분. `timestamp` 필드는 있고 M5에서도 봤지만 null일 수 있다(체결 미발생 등). null이면 P2에서 막는다 | 명세 `prices`, M5 실측 | P2 |
| A14 | 토큰 응답에 `expires_in`이 있다. 다시 받으면 이전 토큰은 즉시 무효다 | 참(문서). 초 단위이고 예시는 86400이다. 실제 유효 시간과 만료 때 동작은 M5에서 재지 못했다(M6 S4) | 명세, 로드맵 제약 | §8.2, H5 |
| A15 | 보유 응답의 수량, 평균 단가, 통화. USD 현금이 나오는 위치. 수수료율 형식 | 참. `holdings`에 현금이 없고 USD 현금은 `buying-power?currency=USD`의 `cashBuyingPower`뿐이다. 수수료율은 소수 비율이다(0.00015 = 0.015%) | 명세, M5 실측(수수료율은 명세만) | §8.3, P6, R6 |
| A16 | 분할 같은 기업 행위가 보유에 반영되는 시점. 기업 행위 API는 없다 | 미확인 | 명세 전수 검색 | R5 |
| A17 | 응답 헤더에 `Date`가 있다 | 미확인. 명세에 선언이 없고 M5 프로브는 헤더를 출력하지 않았다. M6 S4나 형태 점검에서 본다. 없으면 `CLOCK_SKEW`의 브로커 대조를 NTP 상태 점검으로 바꾼다 | 명세 헤더 선언 | `CLOCK_SKEW` |
| A18 | 그룹별 속도 제한 값(초당) | 참(문서). ACCOUNT 1, ASSET 5, ORDER_HISTORY 5, ORDER_INFO 6(09:00~09:10 KST 3), MARKET_DATA 15, MARKET_DATA_CHART 20, MARKET_INFO 3, TRANSACTION 5, ORDER 10. 전체는 형태 표에 있다. 실제 헤더 값은 M6 S4에서 본다 | overview, M5 대조 5번 | 클라이언트의 속도 제한 |
| A19 | LOC 접수 마감 시각 | 미확인. M7 파일럿에서만 알 수 있다 | M5 결과 | P3 |
| A20 | `X-Tossinvest-Account` 계좌 순번이 바뀌지 않는다 | 미확인. 값은 `GET /accounts`의 정수 `accountSeq`다 | 명세 | 설정 |
| A21 | 일봉(`candles` 1일)의 종가가 공식 종가다 | 참(문서, 미국). `adjusted` 기본값이 true이므로 `adjusted=false`를 명시한다. 미국 종목은 기준가가 직전 종가와 5% 넘게 차이 날 때만 조정하고, 제공 시작 이전 구간은 false여도 수정된 값뿐이다. 1일 `timestamp`는 현지 자정을 KST로 적은 값이다 | faq | P4, R8 |
| A22 | 장 캘린더를 `date` 없이 부르면 `today`는 한국 날짜다 | 참(관측). 2026-11-07~10 게이트웨이 기록이 이 가정의 점검 일정과 한 줄씩 맞는다(#31). 날짜 없이 부른 한국 토요일에는 그 토요일을 세션 null로 답했다(날짜를 명시해 비영업일을 물었을 때의 답은 아직 못 봤다. 게이트웨이는 두 모양을 다 받는다). 형태 점검이 `A22_CALENDAR_DEFAULT_DATE`로 직접 확인한다(한국 자정부터 뉴욕 자정 사이에 돌릴 때만 차이가 난다). 형태 점검은 날짜를 명시한 답이 물은 날에 대한 것이 아니면 `CALENDAR_OTHER_DAY`, 날짜 없는 호출이 실패하면 `CALENDAR_UNDATED_UNREADABLE`을 낸다 | 2026-11-10 소유자 기록, #31 | §8.3 달력 읽기, R8 |
| S1 | 서비스 사용자의 Keychain을 백그라운드 서비스가 읽을 수 있다. launchd 종류에 따라 다르다 | 미확인. M6 설치 첫날 실측한다(결정 D3) | | §8.2 |
| S2 | FileVault가 켜져 있으면 정전 뒤 재시동이 잠금 화면에서 멈춘다 | 미확인. 멈추는 것을 받아들인다(결정 D4) | | 섀도 정의 |
| S3 | 홈 화면 앱에서 패스키 등록과 인증이 된다 | 참(실측). iOS 18.7(UA 값) 1대, 당일만이다. 하루 뒤는 재지 않았다 | M5 결과 8-g | W3, 승인 규칙 A3 |
| S4 | 홈 화면 앱에서 Web Push를 받는다. 게이트웨이가 푸시 서비스 엔드포인트로 직접 보낸다 | 참(실측). 약 75초 동안 13건 중 13건을 받았다. 하루 뒤와 상황별 수치는 없다. 집중 모드에서는 소리 없이 오므로 알림은 소리에 기대지 않는다 | M5 결과 9 | N5 |
| S5 | Serve 식별 헤더는 Serve를 거친 요청에만 붙는다. 로컬 프로세스는 127.0.0.1로 직접 와서 이 헤더를 위조할 수 있다 | 미확인(추론). M6에서 위조 헤더 시험을 한다 | M5 조사 | W5 |
| S6 | Serve가 쓰는 인증서는 자동으로 갱신된다 | 미확인 | M5 조사 | 운영 |

## 9. 시장 시계열 (ADR 0001)

시장 화면(「시장」 탭)이 쓰는 일별 종가 수준이다. 용어는 [GLOSSARY](../GLOSSARY.md)를 따른다. 필드나 규칙을 바꾸려면 이 절을 먼저 고친다.

### 9.1 백테스트와의 분리

- 시장 시계열은 §3의 `Dataset`·`Manifest`에 넣지 않는다. 별도 파일 `public/data/market.json`이고, 총수익률이 아니라 종가 수준(금리 자산은 금리 수준)을 담는다.
- 시장 자산은 백테스트 레지스트리(`data/registry/assets.json`)의 `assets`(고를 수 있는 자산)와 `series`(백테스트 입력)에 더하지 않는다. 시장 단계는 `dataset.json`·`manifest.json`을 만들거나 바꾸지 않으므로 백테스트의 자산 선택(`manifest.assets`)에 시장 자산이 나오지 않고 엔진에 들어갈 길이 없다. 시장 자산의 id는 시장 화면 안에서만 뜻이 있다. 레지스트리에 같은 이름(`SCHD`, `GOLD`, `USDKRW`)이 있어도 같은 것으로 잇지 않는다.
- 시장 시계열은 §7의 검증과 이력 기준선(`history_baseline*`)에 들지 않는다. §7의 외부 대조, 분배금 검사, 이력 보호, `--accept-restatement`는 적용되지 않고, 시장 시계열의 값이 바뀌어도 백테스트 데이터 업데이트를 막지 않는다. 대신 §9.4의 시장 검사만 건다.
- 나중에 시장 자산을 백테스트에서도 고를 수 있게 하려면 백테스트 레지스트리에 따로 더하고 §7을 통과시킨다. 시장 시계열을 그대로 옮기지 않는다.
- 파일은 `public/data` 아래라 gitignore다. Yahoo 유래 값이 들어 있으므로 §5, §6이 그대로 적용된다: 커밋하지 않고, 공개 배포하지 않고, 외부로 보내지 않는다.

### 9.2 설정 `data/registry/market.json`

시장 자산 목록은 이 파일 하나에 있다(git 추적, 화면에서 편집하지 않는다). 배열 순서가 화면의 기본 순서다.

```ts
interface MarketConfig {
  schemaVersion: 1;
  staleAfterTradingDays?: number;    // 최신성 기준의 기본값(§9.4). 1 이상의 정수, 생략하면 3
  assets: {
    id: string;                      // 시장 자산 id. 파일 안에서 유일
    name: string;                    // 화면 이름 (S&P500, 원/달러)
    group: string;                   // 자산군 이름 (지수, 원자재, 환율, ETF)
    currency: 'USD' | 'KRW';         // 종가가 이 통화로 매겨진다. 원화 환산은 하지 않는다
    kind: 'price' | 'rate';          // 'rate'는 금리 자산(수준이 금리, %). 'price'는 가격 기준 종가 수준
    annualizationDays?: number;      // 변동성 연환산에 쓰는 연간 일수(1 이상 정수). 생략하면 252. 비트코인은 주말에도 종가가 있어 365
    maxDailyMove?: number;           // kind 'price': 하루 변동 상한(§9.4). 0 초과 1 미만의 비율(0.2 = 20%). 가격 자산마다 반드시 둔다
    maxDailyChangeBp?: number;       // kind 'rate': 하루 변화 상한(§9.4), bp. 0 초과. 금리 자산마다 반드시 둔다(가격 자산에는 두지 않는다)
    staleAfterTradingDays?: number;  // 이 자산의 최신성 기준. 1 이상의 정수, 생략하면 위 기본값
    source: {
      raw: string; symbol: string; column: 'close' | 'value'; note?: string;
      spread?: { minuend: string; subtrahend: string };  // 있으면 두 다리의 같은 날 차(§9.2 금리차). 금리 자산에만, `fetch`와 함께 두지 않는다
      fetch?: { adapter: string; session?: 'nyse' | 'futures' | 'utcDay' };  // 있으면 시장 단계가 직접 받는다(§9.5). 생략하면 백테스트 단계가 받은 `data/raw`를 읽는다
    };
  }[];
  fetchStart?: string;               // 직접 받는 원천의 시작일(YYYY-MM-DD). 생략하면 2000-01-01
}
```

- `source`는 원본 캐시 파일을 가리킨다. `fetch`가 없으면 백테스트 단계가 이미 받은 `data/raw/<raw>/<safe_id(symbol)>.parquet`이고, `fetch`가 있으면 시장 단계가 받아 쓰는 `data/market_raw/<raw>/<safe_id(symbol)>.parquet`이다(§9.5).
- **`fetch`(직접 받는 원천, 2026-11-07 이슈 #8):** 백테스트가 쓰지 않는 원천(코스피 `^KS11`, 코스닥 `^KQ11`, 은 `SI=F`, 비트코인 `BTC-USD`, 달러인덱스 `DX-Y.NYB`, §9.8의 개별 주식 8종목)은 시장 단계가 기존 소스 어댑터(`adapter`, 지금은 `yahoo_value`)로 받는다. 값은 종가(`close`)를 `value` 열로 옮긴 것이고 가격 기준이다. 어댑터의 거절(양수가 아닌 값 제외)은 그대로다. `session`은 완료되지 않은 봉을 버리는 기준이다: `nyse`(기본)는 마지막 완료 NYSE 거래일(`last_complete_session`)보다 뒤 날짜를 버리고, `futures`(은 `SI=F`, 달러인덱스)는 선물·ICE 봉이 17:00 ET까지 이어지므로 같은 규칙을 한 시간 늦춰 적용하고, `utcDay`는 오늘(UTC)보다 앞선 날짜까지만 쓴다(24시간 거래라 UTC 일 종가가 하루가 끝나야 확정된다).
- **금과 원/달러의 원천(2026-11-06 결정):** 백테스트의 `GOLD` 시계열은 LBMA 미러 한 줄로 2026-02-25에서 끝나므로 시장 화면의 금은 이미 교차 대조용으로 받는 `GC=F`(선물 근월물, `yahoo/GC_F`)를 쓴다. 선물 만기 교체의 이음매가 1D에 섞일 수 있다. 원/달러는 `USDKRW`의 1순위인 FRED `DEXKOUS`(뉴욕 정오 매입률)를 쓰고, FRED가 주 단위로 갱신하므로 기준일이 며칠 늦다. 대체 원천(`fed_h10`, `KRW=X`)으로는 넘어가지 않는다. 이 둘과 S&P500·나스닥100·SCHD는 `fetch` 없이 백테스트 단계가 받은 파일을 읽는다. `column`은 그 파일에서 종가 수준을 담은 열이다: ETF·지수 `close`(분할만 조정하고 분배금은 더하지 않은 종가), `yahoo_value`·FRED 계열 `value`.
- **금리 자산(2026-11-07 이슈 #9):** 미국 국채 2·5·10·30년(`UST2Y`·`UST5Y`·`UST10Y`·`UST30Y`)은 FRED `DGS2/DGS5/DGS10/DGS30`을 시장 단계가 `fred` 어댑터로 받는다(`fetch: {adapter: 'fred'}`). 값은 % 단위의 수준이고 가격 기준 종가가 아니다. 어댑터는 FRED의 빈 관측치(`.`)를 받을 때 빼므로 그 날은 `dates`에 없다(0으로 채우지도, 앞날로 이월하지도 않는다). 10y − 2y 금리차(`UST_SPREAD`)는 `source.spread`가 두 다리 심볼(`DGS10`, `DGS2`)을 가리키고, 두 다리의 시장 캐시(`data/market_raw/fred/`)에서 **같은 날 둘 다 값이 있는 날**에만 `DGS10 − DGS2`(%p, 소수 6자리로 반올림)를 만든다. 한쪽이 빈 날은 금리차도 없다. 두 다리가 받아지지 않았거나 겹치는 날이 없으면 금리차 줄은 값이 비고 "확인 필요"다. 다리 심볼은 같은 설정의 `fetch`가 있는 금리 자산이 받는 것이어야 한다. 한 다리의 이번 받기가 실패했으면(§9.5) 금리차 줄에도 같은 "원천에서 받지 못함" 사유(다리 심볼과 오류)를 더해 "확인 필요"로 만든다(`check.ran`에 `fetch`는 넣지 않는다. 금리차는 직접 받지 않는다). 금리차는 음수(역전)가 정상 값이다.
- `id`는 `^`와 `=` 없이 영문 대문자·숫자·밑줄만 쓴다. 중복이나 알 수 없는 `currency`·`kind`, 범위를 벗어난 `maxDailyMove`(가격 자산)·`maxDailyChangeBp`(금리 자산, 없거나 0 이하)·`staleAfterTradingDays`·`annualizationDays`, 두 다리를 못 찾거나 `fetch`와 함께 있는 `spread`, 달력에 없는 `fetchStart`, 어댑터 이름이 없거나 알 수 없는 `session`을 가진 `fetch`가 있으면 설정이 로드되지 않는다(시장 단계가 실패하고 §9.3의 규칙을 따른다).

### 9.3 산출 `public/data/market.json`

```ts
interface MarketFile {
  schemaVersion: 1; generatedAt: string;       // UTC ISO, 만든 시각
  staleAfterTradingDays: number;               // 설정의 기본 최신성 기준(없으면 3). 화면 배너(§9.6)가 쓴다
  assets: MarketSeries[];                      // 설정 순서
}
interface MarketSeries {
  id: string; name: string; group: string; currency: 'USD' | 'KRW'; kind: 'price' | 'rate';
  annualizationDays: number;                   // 설정의 연환산 일수(없으면 252). 변동성(#7)이 쓴다
  source: { id: string; label: string };       // 예: yahoo:^GSPC, "Yahoo Finance ^GSPC". `<raw>:<symbol>`과 소스 어댑터의 라벨에 심볼을 붙인 것
  dates: string[];                             // YYYY-MM-DD 오름차순, 중복 없음. 그 자산이 가진 실제 종가 날짜만(달력에 맞춰 채우지 않는다)
  levels: number[];                            // dates와 같은 길이. 가격 기준 종가 수준(금리 자산은 % 단위의 금리 수준), 소수 6자리로 반올림. 0·null로 채우지 않는다
  check: { state: 'ok' | 'needsReview'; reasons: string[]; ran: string[] };   // §9.4
}
```

- **원본 그대로:** 원본 캐시의 행을 날짜순으로 옮길 뿐이다. 보간, 이월, 달력 정렬, 수익률 재계산, 통화 환산을 하지 않는다. `dates`가 자산마다 다른 것은 정상이다(거래 시간과 휴장이 다르다). 원본이 `dataThrough`가 아니라 마지막 완료 세션에서 끝나므로 기준일(마지막 `dates`)이 자산마다 다를 수 있다.
- **기준일:** 그 자산의 마지막 `dates`다(GLOSSARY). 화면의 현재가는 그 날의 `levels`다.
- **값을 못 쓰는 자산:** `source` 검사(파일이 없거나 읽지 못함, 필요한 열이 없음, 날짜 형식이 틀리거나 중복)나 `empty` 검사(종가가 하나도 없거나 값이 숫자가 아님: NaN, 무한대)에 실패하면 `dates`·`levels`를 비우고 `check.state = 'needsReview'`, `reasons`에 사유를 한국어로 적는다. 일부 행만 쓰는 일은 없다. 이 자산이 있어도 파일의 다른 자산에는 영향이 없다. 값이 있는 채로 `positive`·`dailyMove`·`freshness` 검사에 실패한 자산은 `dates`·`levels`를 그대로 싣고 `needsReview`만 표시한다(화면은 숫자 옆에 "확인 필요"를 보인다).
- **쓰기:** 원자적이다(임시 파일 → `os.replace`). 파일이 없을 수 있고(첫 실행 전, 공개 빌드), 화면은 빈 상태를 안내한다. `schemaVersion`이 다르거나 위 모양을 어긴 파일은 화면이 거절한다. `staleAfterTradingDays`는 이슈 #6에서 더한 필드라, 그 전에 만든 파일은 다음 시장 단계가 파일을 다시 쓸 때까지 거절된다(버전은 올리지 않는다).

### 9.4 시장 검사

- 시장 검사는 §7의 검증과 다르다. 시장 시계열에 거는 가벼운 검사이고, 실패는 그 시장 자산의 `check`에만 드러난다(`needsReview`와 사유). 업데이트도, 백테스트 단계의 결과도, 다른 자산도 막지 않는다.
- `check.ran`은 이번 실행이 실제로 돌린 검사 이름이다. `state: 'ok'`는 `ran`에 적힌 검사를 통과했다는 뜻이고 그 밖의 것을 보증하지 않는다. 앞 검사가 값을 쓸 수 없다고 판정하면 뒤 검사는 돌지 않고 `ran`에도 없다.
- 금리 자산은 `source` → `empty` → `dailyMove`(bp) → `freshness`가 돌고 `check.ran`도 이 이름들이다(`positive` 없음). 금리 자산의 하루 변화 상한은 이력의 최대보다 넉넉히 둔다(면제 목록은 없다).
- 검사는 아래 순서로 돈다. 같은 자산이 여러 검사에 실패하면 `reasons`에 검사마다 한 줄씩 쌓는다.

| 이름 | 보는 것 | 실패하면 |
|---|---|---|
| `source` | 원천 파일이 있고 읽히며 `date`와 `column` 열이 있다. 날짜가 달력에 있는 `YYYY-MM-DD`이고 중복이 없다 | 값을 비우고 뒤 검사를 돌리지 않는다 |
| `empty` | 종가가 한 행 이상 있고 모두 유한한 숫자다(빈 값, NaN, 무한대가 없다) | 값을 비우고 뒤 검사를 돌리지 않는다 |
| `positive` | 저장되는 값(소수 6자리 반올림 뒤)이 모두 0보다 크다. **가격 자산만.** 금리 자산은 0이나 음수가 정상 값이라 돌리지 않는다 | 값은 그대로 싣고 표시한다 |
| `dailyMove` (가격 자산) | 이웃한 두 종가의 `\|오늘 / 어제 − 1\|`이 자산의 `maxDailyMove` 이하다. 앞이나 뒤 종가가 0 이하인 쌍은 비율이 뜻이 없어 건너뛴다(그 값은 `positive`가 잡아 한 번만 보고한다). 시계열 전체를 본다 | 값은 그대로 싣고 표시한다. 사유에 가장 큰 날 하나와 그 밖의 건수를 적는다 |
| `dailyMove` (금리 자산) | 이웃한 두 값의 차 `\|오늘 − 어제\|`를 bp(×100)로 본 것이 자산의 `maxDailyChangeBp` 이하다. 시계열 전체를 본다. 빈 날이 끼면 이웃은 그 앞뒤 값이다 | 값은 그대로 싣고 표시한다. 사유에 가장 큰 날 하나와 그 밖의 건수를 bp로 적는다 |
| `freshness` | 기준일 뒤로 지난 거래일 수가 자산의 `staleAfterTradingDays`(없으면 기본값 3) 이하다 | 값은 그대로 싣고 표시한다 |

- **거래일 수:** 기준일 다음 날부터 오늘까지 세는 평일(월~금)의 수다. 휴장일을 따로 알지 못하므로 휴장일도 센다(경고가 늦지 않고 이른 쪽으로 틀린다). 오늘은 업데이트를 돌리는 시각의 UTC 날짜다. 기준일이 오늘이거나 그 뒤면 0이다. 파이썬(`pipeline/market.py`)과 브라우저(`src/lib/market.ts`)가 같은 정의를 따로 구현하고, 두 테스트가 같은 값을 못 박는다.
- 기준 초과는 "지난 수 > 기준"이다(기본 3이면 4거래일째부터 실패). FRED 주 단위 자산처럼 느린 원천은 설정에서 자산별로 넉넉히 둔다.
- 하루 변동 상한은 그 자산의 실제 이력의 최대 변동보다 넉넉히 두어 정상적인 급변동(2020년 3월 등)을 오탐하지 않게 한다. 면제 목록은 없다: 상한을 넘으면 그 날을 확인하라는 표시이고 값을 고치거나 빼지 않는다.

### 9.5 업데이트 단계

- 시장 단계는 `update_data.py`의 한 단계다. **백테스트 단계가 성공해 승격을 마친 뒤(종료 코드 0)**, 같은 업데이트 잠금 안에서 돈다. 백테스트 단계가 실패하면 돌지 않는다. 실패한 업데이트는 `public/data`를 건드리지 않는다는 §1의 약속을 지키기 위해서다.
- 시장 단계의 시계(`generatedAt`, `freshness`의 오늘)는 업데이트에 `now`가 주어지면 그 값, 아니면 지금이다(테스트가 고정한다).
- 시장 단계는 승격된 `data/raw`를 읽고, 설정에 `fetch`가 있는 자산만 원천에서 받아 `data/market_raw/`에 쓴 뒤, `public/data/market.json`을 쓴다. 이 둘과 `data/reports/market_run.json` 말고는 쓰지 않는다. `data/normalized`, `data/raw`, `data/state`, `dataset.json`, `manifest.json`, `last_run.json`, 검증 결과는 읽기만 하거나 건드리지 않는다. 백테스트 승격은 `data/market_raw/`를 지우거나 바꾸지 않는다(`SYNCED_TREES`에 없다).
- **직접 받기:** 자산마다 따로, 매번 시작일(`fetchStart`)부터 전체를 다시 받아 파일을 통째로 바꾼다(증분과 재작성 감지는 하지 않는다. 이 값은 백테스트 입력이 아니고 시장 검사가 값을 본다). 받기에 실패하면(원천 차단, 응답 이상, 빈 응답) 그 자산의 이전 캐시 파일을 그대로 두고 로그 한 줄과 `market_run.json`의 `fetch`(자산 id → `ok` 또는 오류 한 줄)에 남기며, 그 줄의 `check.reasons`에도 "원천에서 받지 못함" 사유를 더해 "확인 필요"로 만든다(이전 값은 그대로 싣는다). `fetch`가 있는 자산의 `check.ran` 맨 앞에는 `fetch`가 들어간다. 캐시가 아직 없으면 `source` 검사가 "원천 파일이 없음"을 더하고, 캐시가 낡았으면 `freshness` 검사가 잡는다. 받은 이력의 첫 날이 이전 캐시의 첫 날보다 뒤로 밀렸으면(응답이 잘린 것) 받기 실패로 보고 이전 캐시를 둔다. 한계: 첫 날이 같고 중간이 비거나 끝이 짧아도 통째로 바꾼다. 휴장일을 모르므로 한국 연휴에는 `staleAfterTradingDays` 기본값 3이 거짓 경고를 낸다(코스피·코스닥은 7로 둔다). 다른 자산의 받기와 시장 단계 전체는 멈추지 않는다.
- **시장 단계의 어떤 실패도(설정 오류, 읽기 오류, 쓰기 오류, 예기치 않은 예외) 백테스트 단계의 결과와 종료 코드를 바꾸지 않는다.** 실패가 아닌 중단(Ctrl-C, SIGTERM)은 다른 곳과 같이 그대로 전파되어 종료 코드가 바뀐다. 이때 백테스트 단계는 이미 승격을 마쳤고 `market.json`은 원자적으로 쓰이므로 파일은 이전 것이거나 새 것이다. 실패는 로그 한 줄과 `data/reports/market_run.json`(`status`, `error`, 시각)에만 남고, 이전 `market.json`은 그대로 남는다. 종료 코드는 백테스트 단계가 정한다.
- **정기 업데이트의 결과(#175):** 매일 08:00의 실행(`ops/auto-update-run.sh`)은 끝날 때 `public/data/update-status.json`에 `{ok, finishedAt}`을 쓴다(UTC, 원자적). `ok`는 종료 코드가 0인지다. 로그인 없이 제공되는 폴더라 이유는 적지 않는다(로그에 있다). 손으로 돌린 업데이트는 쓰지 않는다. 강제로 끝난 실행과 돌지 못한 날(Mac이 꺼져 있음)은 남지 않고, 종료 코드를 바꾸지 않는 시장 단계만의 실패도 `ok`다.
- 이 단계의 한계: 시장 단계 자체가 만든 값이 틀려도 백테스트 데이터는 영향이 없지만, 반대로 백테스트 업데이트가 소유자 검토를 기다리며 멈춰 있는 동안에는 시장 시계열도 갱신되지 않는다.

### 9.6 화면의 경고

- **확인 필요 줄:** `check.state`가 `needsReview`인 줄은 이름 칸에 "확인 필요: 사유"를, 현재가 칸 숫자 옆에 "확인 필요" 표시를 보인다(칸이 좁으면 표시 전체가 숫자 아래로 내려간다. 값을 비운 줄은 숫자가 없으므로 이름 칸에만). 사유는 `check.reasons`를 그대로 이어 붙인다. 폰(앱 폭 768 미만)은 사유에서 파일 이름을 빼고 적는다. 읽지 못한 파일은 폰에서 「시장 시계열 파일을 읽지 못했습니다.」 한 문장만 보인다(경로, 필드 이름, 코드 없이).
- **지난 데이터 배너:** 가장 최근 기준일(값이 있는 자산 중 가장 늦은 마지막 `dates`)이 오늘보다 `staleAfterTradingDays`(파일의 기본값)를 넘게 지났으면 표 위에 "가장 최근 기준일 YYYY-MM-DD, N거래일 지남(기준 M거래일)"을 보인다. 늦지 않았을 때는 배너가 없다. 거래일 수는 §9.4의 정의(평일, 휴장일 포함)이고 오늘은 보는 시각의 UTC 날짜다. 값이 있는 자산이 없으면 배너는 없다(줄마다 이미 "확인 필요"다).
- 줄의 `check`는 파일을 만든 시각에 판정한 것이고 배너는 보는 시각에 센다. 파일이 오래 다시 쓰이지 않으면 줄은 정상으로 보이는데 배너만 지난 날짜를 알릴 수 있다(배너가 우선이다).
- **업데이트 실패 줄(#175):** `update-status.json`이 실패이고 그 시각이 `market.json`의 `generatedAt`보다 뒤면 표 위에 "데이터 업데이트가 실패했습니다(MM/DD HH:MM). 이전 데이터입니다."를 보인다(한국 시간). 파일이 없거나 쓸 수 없으면 아무것도 보이지 않고, 답을 받지 못하면 알던 것을 둔다. 폰 알림은 보내지 않는다.
- **굳은 데이터 경고:** 기기 시계로 서버 파일의 생성 시각(`generatedAt`)부터 달력일 3일을 넘겼으면 화면 위에 "서버 데이터가 N일 전 것입니다"를 한 번 보인다. 이 경고에는 기준일을 쓰지 않는다. 직접 불러온 파일은 경고에서 제외한다.
- 경고와 표시는 값을 그대로 보여 준다.

### 9.7 표의 계산 규칙

시장 요약(`src/lib/market.ts`의 `summarizeMarketAsset`)이 한 줄에 내는 값이다. 모두 그 자산 자신의 `dates`·`levels`(가격 기준 종가)로만 계산하고, 값을 못 만들면 `null`이다(화면은 "—"). 부분 값을 내지 않는다. 비교 기준(분모)이 0 이하인 종가는 비율이 뜻이 없어 그 값도 `null`이다(`positive` 검사에 걸려 값이 남은 줄에서 NaN이나 무한대가 나오지 않는다). 날짜는 문자열 `YYYY-MM-DD`로만 다룬다(§4: `Date` 객체 금지). 줄을 `needsReview`로 표시하는 것과 별개로 계산은 그대로 한다.

- **기준일, 현재가:** 그 자산의 마지막 `dates`와 그 날의 `levels`.
- **1D:** 기준일 종가 ÷ 바로 앞 종가 − 1.
- **YTD:** 기준일이 속한 해의 1월 1일 **전** 마지막 종가를 비교 기준으로 한다(없으면 `null`).
- **1W·1M·3M·1Y:** 비교 날짜는 기준일에서 7일 / 1개월 / 3개월 / 1년을 뺀 날이다. 달을 뺄 때 그 달에 없는 일자는 말일로 맞춘다(3월 31일 − 1개월 = 2월 28일, 윤일 2월 29일 − 1년 = 2월 28일). 비교 종가는 **비교 날짜 당일 또는 그 직전 마지막 종가**다(비교 날짜가 휴장일이어도 직전 거래일 종가를 쓴다). 그 자산의 첫 종가가 비교 날짜보다 늦으면(데이터가 기간보다 짧으면) `null`이다. 수익률은 기준일 종가 ÷ 비교 종가 − 1.
- **전고점:** 가진 `levels` 전체의 최댓값과 그 날짜. 같은 값이 여럿이면 가장 늦은 날짜를 쓴다(그래서 오늘이 전고점이면 날짜는 기준일이고 고점 대비는 0%). **전고점 대비**는 기준일 종가 ÷ 전고점 − 1(0 이하).
- **52주 최고:** 비교 날짜 `기준일 − 364일`(당일 포함) 이후의 종가 중 최댓값과 그 날짜(같은 값이면 가장 늦은 날). 그 자산의 첫 종가가 `기준일 − 364일`보다 늦으면 `null`이다. 1Y 수익률의 비교 종가(기준일 − 1년 당일 또는 직전)는 이 창보다 하루 이상 앞이라 창 밖이다. 그래서 1Y가 크게 음수인데 52주 최고 대비가 0%일 수 있고, 둘은 서로 다른 기준을 따른 값이다. **52주 최고 대비**는 기준일 종가 ÷ 52주 최고 − 1.
- **52주 범위:** 같은 창의 최저 종가와 최고 종가(각각 같은 값이면 가장 늦은 날짜), 현재 종가의 위치 `(현재 − 최저) ÷ (최고 − 최저)`(0~1). 최고와 최저가 같으면 위치는 `null`이다.
- **올해 최대 낙폭:** 기준일이 속한 해의 첫 거래일(그 해에서 첫 종가)부터 기준일까지의 종가만 본다. 앞선 고점은 그 구간 안에서만 잡고(작년 종가는 고점이 아니다), 값은 `min(종가 ÷ 그때까지의 구간 최고 종가 − 1)`(0 이하). 구간에 종가가 하나뿐이면(연초 첫 거래일) 0이다.
- **3개월 변동성:** 비교 날짜 `기준일 − 3개월`(3M과 같은 규칙) 당일 또는 직전 종가부터 기준일까지의 이웃한 종가 사이 일간 로그 수익률 `ln(오늘 ÷ 어제)`의 표본 표준편차(n−1)에 `√연간일수`를 곱한 값이다(비율, 0.2 = 20%). 연간 일수는 그 자산의 `annualizationDays`(기본 252)다. 데이터가 그만큼 길지 않거나 수익률이 둘보다 적거나 구간에 0 이하 종가가 있으면 `null`이다. 시작 종가 앞에 긴 공백이 있으면 첫 "일간" 수익률이 그 공백을 건너므로 값이 커진다(일간 원천에서는 생기지 않는다. 드문 원천을 더할 때 다시 본다).
- **스파크라인:** 비교 날짜 `기준일 − 1년` 당일 또는 직전 종가부터 기준일까지의 종가(1Y와 같은 구간). 두 점 미만이면 없다. 모양만 보이므로 데이터가 1년보다 짧아도 있는 만큼 그린다.
- **정렬:** 열 머리를 눌러 정렬한다. 처음 누르면 내림차순, 한 번 더 누르면 오름차순, 또 누르면 설정 순서로 돌아온다. `null`은 어느 방향이든 맨 아래다. 기본 순서는 설정 파일 순서다.
- **표시 규칙:** 신호와 권고를 붙이지 않는다. 표 머리에 "가격 기준"을 쓰고 SCHD 줄에는 분배금을 더하지 않아 총수익보다 낮게 보인다는 주석을 단다.
- **금리 자산(`kind: 'rate'`, 이슈 #9):** 현재가는 수준(%)이다. 기준 값을 고르는 규칙은 위와 같다(1D 직전 값, YTD 전년 마지막 값, 1W·1M·3M·1Y는 비교 날짜 당일 또는 직전 값, 데이터가 모자라면 `null`). 다만 변화는 비율이 아니라 **bp 차** `(기준일 수준 − 비교 수준) × 100`이다(소수 6자리로 반올림해 부동소수점 잡음을 없앤다. 비교 수준은 0이나 음수여도 된다). **52주 최고·최저·범위 위치**는 그대로 낸다(창과 규칙이 같고 52주 최고 날짜도 낸다). **전고점·전고점 대비·52주 최고 대비·올해 최대 낙폭·3개월 변동성**은 수준의 비율이라 뜻이 없으므로 **항상 `null`**이다(화면은 "—"). 스파크라인은 그대로다. 정렬에서는 비율(가격 자산)과 bp(금리 자산)가 단위가 달라 섞지 않는다: 정렬 열이 무엇이든 금리 자산 줄은 가격 자산 줄 뒤에 놓고, 두 무리 안에서는 위 규칙대로 놓는다(`null`은 각 무리의 맨 아래).
- **상세 차트:** 줄(또는 그 이름 버튼)을 누르면 표 위에 그 자산의 `dates`·`levels` 전체를 종가 선으로 그리고, 같은 줄이나 「닫기」, Escape로 닫는다. 확대, 「원래대로」, 더블클릭 리셋은 백테스트 차트와 같은 틀(`useChartZoom`)이다. 값은 그 자산의 통화와 가격 기준이다. 금리 자산은 `levels`를 이미 퍼센트 수준(4.25는 4.25%)으로 보고 % 축으로 그리며, 금리 자산 티켓(#9)부터 이 규칙이 닿는다. 폰(앱 폭 768 미만)의 상세 그래프에는 확대, 「원래대로」, 더블클릭 리셋, PNG 저장, 표가 없다(#183). 시트의 기간 단추(`MarketChart`의 `period`)가 정한 종가를 그리고, 누르기와 화살표 키로 날짜를 읽는다.
- **폰의 상세 시트:** 기간 단추는 1개월·3개월·올해·1년·전체다. 목록에서 고른 기간이 시트에도 있으면 그 기간으로, 없으면(1일·1주) 1개월로 연다. 가격 옆의 등락은 그 기간의 값이다. 1개월~1년과 올해는 표의 값 그대로이고, 비교 종가보다 데이터가 짧으면 "—"이며 "자료가 이 기간보다 짧아 있는 만큼 그립니다."를 적고 그래프는 있는 만큼 그린다. **전체**는 우리가 가진 첫 종가(상장일보다 늦을 수 있다)부터 기준일까지의 등락이다. 값은 원천 종가(주식 분할은 조정, 배당은 제외)를 쓴다. 가격 자산은 비율이고 첫 종가가 0 이하이거나 종가가 둘 미만이면 "—", 금리 자산은 bp 차(첫 값이 0 이하여도 낸다)다. 52주 최고·최저와 전고점의 날짜, 직전 종가의 날짜가 기준일과 다른 해면 연도를 붙인다. ETF와 개별 주식은 시트에 "배당 제외"를 적는다.

### 9.8 개별 주식 시세 (빅테크·버크셔)

- **대상:** `AAPL`, `MSFT`, `NVDA`, `GOOGL`, `AMZN`, `META`, `TSLA`, `BRK.B`의 8종목이다. 설정의 `group`은 `미국 주식`, `currency`는 `USD`, `kind`는 `price`, `name`은 화면 표기(`BRK.B`)다. `id`는 §9.2의 글자 규칙 때문에 `BRK.B`만 `BRKB`이고 원천 심볼은 `BRK-B`다. 모두 `raw: 'yahoo'`, `column: 'value'`, `fetch: {adapter: 'yahoo_value'}`(세션 `nyse`, §9.2)로 받는다. 종가는 Yahoo의 분할 조정 종가이고 배당은 더하지 않는다(가격 기준). 백테스트 레지스트리에는 더하지 않는다(§9.1).
- **하루 변동 상한:** 2000년 이후 전체 시계열에 걸므로(§9.4) 개별 주식의 상한은 지수보다 넉넉하다. 설정의 `note`에 근거를 적는다.
- **화면:** 「시장」 탭 맨 위 「빅테크 · 버크셔」 구역이 위 순서로 8종목을 **항상** 모두 보인다. 파일에 그 종목이 없거나(설정이 바뀌기 전에 만든 파일) 값이 비었으면 줄을 빼지 않고 "자료 없음"을 보인다(결측을 숨기지 않는다). 파일 자체가 없거나 읽지 못하면 §9.3의 안내만 보이고 이 구역은 없다.
- **한 종목이 보이는 것:** 기준일 종가(USD), 직전 종가 대비 등락액(USD)과 등락률, 기준일(요일 포함), 비교한 직전 종가의 날짜, 1년 스파크라인(폰에는 없다. 시트의 그래프가 대신한다). 직전 종가는 그 시계열의 바로 앞 값이다. 그 사이 빠진 날이 있으면 비교 날짜가 그만큼 앞서 보인다. 종가가 하나뿐이면 등락은 "—"다.
- **상태 표시:** 서로 겹칠 수 있고 값은 그대로 보인다.
  - "N거래일 지남": 보는 시각(UTC 날짜)에 센 거래일 수(§9.4)가 파일의 `staleAfterTradingDays`를 넘었다. 줄마다 센다(배너는 모든 자산 중 가장 최근 기준일만 보므로, 주말에도 종가가 있는 비트코인이 최신이면 주식이 낡아도 배너가 없다).
  - "이전 날짜": 기준일이 8종목 중 가장 최근 기준일보다 앞선다. 폰은 낱말 대신 이름 아래에 회색 날짜를 적는다.
  - "확인 필요": `check.state`가 `needsReview`다(§9.6). 사유는 "?"에 보인다. 이 줄은 낱말로 표시한다.
  - "자료 없음": 파일에 없거나 종가가 없다.
- **등락 색:** 상승 빨강, 하락 파랑에 부호를 같이 쓴다. 신호·권고는 §9.7과 같이 없다.
- **차트:** 종목을 누르면 §9.7의 상세 차트가 이 구역 아래에 열린다.
- **시장 요약과의 관계:** 시장 요약(순위 막대)은 `미국 주식` 그룹을 빼고 지수·금리·원자재·가상자산·환율·ETF만 다룬다. 자산별 표는 8종목도 포함한다.

## 10. 전망 (ADR 0004, ADR 0005)

인생 계획 하나로 앞으로의 재무 상태를 계산한다. 용어는 [GLOSSARY "전망"](../GLOSSARY.md#전망)을 따른다. 이 절만 읽고 엔진을 보지 않아도 같은 숫자를 낼 수 있어야 한다. 필드나 규칙을 바꾸려면 이 절을 먼저 고친다.

> **구현 상태:** §10의 계산이 모두 있다(`crates/pbl-engine/src/forecast`, wasm `Engine.forecast`, 전망 탭). #129(포트폴리오 하나, 월 저축, 은퇴 후 생활비) → #130(독립 계산기 대조) → #131(여러 항목) → #132(은퇴 가능 시점) → #133(세금) → #134(시나리오, 폭락) → #136(현금흐름) → #135(주택) 순서로 들어왔다. 지금은 `unsupported_field`로 거절하는 필드가 없다(§10.4).

### 10.1 범위와 단위

1. 재료는 §3의 `Dataset`뿐이다. 데이터셋 스키마, 백테스트 결과, §4의 규칙을 바꾸지 않는다. 데이터셋 검사는 §4 "데이터셋 검사" 그대로다. `riskFree`와 `cpi`는 쓰지 않는다(물가는 입력값이다).
2. 한 걸음은 한 달이다. 안에서는 모두 **명목 원화**로 계산한다. 이름이 `Krw`로 끝나는 결과는 명목 원화이고(예외는 이름이 `real`인 객체 안의 금액뿐이고, 걸음마다 물가로 나눈 오늘 구매력이다), 오늘 구매력은 그 값을 같은 행의 `priceLevel`로 나눈 값이다(§10.10).
3. 거래비용, 호가 차이, 최종 청산세는 없다. 분배금은 받은 자산에 곧바로 재투자한다.
4. 난수는 달을 뽑는 데만 쓴다(§10.5). 시계, 지역 설정, 시스템 난수를 읽지 않는다. 같은 데이터셋·인생 계획·옵션이면 결과가 같다.

### 10.2 입력

```ts
// Rust: run_forecast(&PreparedDataset, plan_json, options_json) -> ForecastOutcome (10.4의 판정 순서 때문에 둘 다 JSON 값)
// 브라우저: wasm `Engine.forecast(plan_json, options_json)`(src/engine-client). 백테스트와 다른 Worker에서 돈다
runForecast(dataset, plan: LifePlan, options: ForecastOptions): ForecastResult | ForecastFailure

type AgeBound = number | 'retirement';     // 만 나이(정수) 또는 은퇴하는 때

interface LifePlan {
  kind: 'life-plan'; schemaVersion: 1;     // 저장 문서의 버전(§10.16)
  asOf: string;                            // 'YYYY-MM'. 모든 금액은 이 달 말의 값
  currentAge: number; currentAgeMonths: number;   // 이 달 말의 만 나이와 그 뒤 지난 달 수(0~11)
  endAge: number; retirementAge: number;
  inflationPct: number; returnAdjustPct: number;
  successThresholdPct: number;             // 은퇴 가능 시점의 기준
  fiMultiple: number;                      // 경제적 자유의 배수
  cash: { amountKrw: number; annualRatePct: number };   // 금리는 세후
  assets: AssetItem[];                     // 순서가 인출 순서다
  surplusAssetId?: string;                 // 남는 돈을 넣을 투자자산. 없으면 첫 'investment' 항목
  monthlyInvestment?: { amountKrw: number; growthPct?: number };   // 월 투자액의 상한. 없으면 남는 돈 전부
  incomes: IncomeItem[]; expenses: ExpenseItem[];
  tax?: TaxSettings;                       // 없으면 세금을 계산하지 않는다
  housing?: Housing;
  scenarios?: Scenario[];
}

interface AssetItem {
  id: string; name: string; kind: 'investment' | 'pension';
  amountKrw: number; growth: Growth;
  costBasisKrw?: number;                   // investment만. 취득가 합
  accessAge?: number;                      // pension만, 필수. 꺼낼 수 있는 나이
  contribution?: { monthlyKrw: number; growthPct?: number; source: 'household' | 'employer' };  // pension만. 은퇴 전까지
}
type Growth =
  | { kind: 'portfolio'; weights: Record<string, number>; rebalance: RebalanceRule; bounds?: Record<string, Bounds> }  // §4와 같은 모양
  | { kind: 'proxy'; assetId: string }     // 대체 ETF 하나
  | { kind: 'fixed'; annualRatePct: number };   // 고정 수익률(세후)

interface IncomeItem { id: string; name: string; kind: 'work' | 'pension' | 'other';
  monthlyKrw: number; growthPct?: number; from?: AgeBound; to?: AgeBound }   // 세후 금액
interface ExpenseItem { id: string; name: string;
  monthlyKrw: number; growthPct?: number; from?: AgeBound; to?: AgeBound }
interface TaxSettings { capitalGainsPct: number; deductionKrw: number; withholdingPct: number; pensionPct: number }

interface Housing { stays: Stay[] }        // 사는 순서. 첫 항목은 지금 사는 곳이고 from이 없다. 나머지는 from이 필수다
type Stay =
  | { kind: 'jeonse' | 'monthlyRent'; from?: number; depositKrw: number; monthlyRentKrw: number; growthPct?: number }
  | { kind: 'own'; from?: number; priceKrw: number; priceGrowthPct?: number; acquisitionCostPct: number;
      holdingCostPct: number; loan?: { amountKrw: number; annualRatePct: number; months: number } };

interface Scenario { id: string; name: string; changes: Changes }
type Changes = Partial<Omit<LifePlan, 'kind'|'schemaVersion'|'asOf'|'currentAge'|'currentAgeMonths'|'endAge'|'scenarios'>>
  & { crash?: Crash };
type Crash =
  | { kind: 'historical'; at: AgeBound; episode: 'dotcom'|'gfc'|'covid'|'y2022'; fx: 'actual'|'flat' }
  | { kind: 'custom'; at: AgeBound; dropPct: number; months: number };

interface ForecastOptions {
  paths: number; seed: number;
  scenarioIds?: string[];                  // 함께 계산할 시나리오. 0~2개
  retirementSearch?: boolean;              // 없으면 false(§10.12)
  cashflow?: boolean;                      // 없으면 false(§10.14)
  tracePaths?: number[];                   // 달마다의 기록을 돌려받을 경로 번호(§10.10)
}
```

- 화면 기본값은 새 인생 계획을 만들 때 화면이 적어 넣는 값이다. 엔진은 필수 필드가 없을 때 기본값을 채우지 않고 거절한다.

  | 필드 | 화면 기본값 |
  |---|---|
  | `inflationPct` / `returnAdjustPct` | 2 / 0 |
  | `endAge` / `successThresholdPct` / `fiMultiple` | 95 / 90 / 25 |
  | `monthlyInvestment`, 모든 `growthPct`, `priceGrowthPct` | 적지 않음(남는 돈 전부 투자, 물가와 같이 오름) |
  | `tax` | 켜져 있다(화면에서 끌 수 있다). `capitalGainsPct` 22, `deductionKrw` 2,500,000, `withholdingPct` 15, `pensionPct` 5.5(근거는 §10.7의 7) |
  | `crash.at` / `crash.fx` | `'retirement'` / `'actual'` |
  | `paths` / `seed` | 5000 / 20261224 |

- 포트폴리오는 백테스트에서 고른 비중과 규칙의 복사본이다. 인생 계획은 백테스트 포트폴리오의 id를 갖지 않는다.
- `proxy`는 그 자산 100%, 리밸런싱 `none`인 `portfolio`와 같은 계산이고 `proxy_asset` 경고만 더한다.
- 배열과 `weights`의 순서는 입력에 적힌 순서다(JSON 키 순서 보존). 비중이 0인 자산은 없는 것으로 읽는다.

### 10.3 시간, 나이, 인상률

`M0 = 12·currentAge + currentAgeMonths`, `T = 12·endAge − M0`이다.

1. **점과 걸음.** 점 `t`(0 ≤ t ≤ T)는 `asOf`에서 `t`달 뒤의 월말이다. 걸음 `t`(1 ≤ t ≤ T)는 점 `t−1`에서 점 `t`까지이고, 돈은 모두 걸음의 끝(점 `t`)에 움직인다. 걸음 `t`의 달력 달은 `asOf + t`달이다.
2. **나이.** 점 `t`의 나이는 `M0 + t`달이다. 걸음의 나이는 **시작하는 점**의 나이(`M0 + t − 1`달)다. 걸음 중간에 나이가 바뀌는 일은 없다.
3. **나이가 시작하는 걸음.** 만 `a`세의 첫 걸음은 `step(a) = 12a − M0 + 1`이다. 1보다 작을 수 있다(이미 지난 나이). 은퇴하는 걸음은 `t_R = max(1, step(retirementAge))`이고 `step('retirement') = t_R`이다. 은퇴 나이가 끝 나이와 같으면 `t_R = T + 1`이라 은퇴하지 않는다.
4. **구간.** `from`과 `to`를 가진 항목은 `step(from) ≤ t < step(to)`인 걸음에 있다. `to`는 들어가지 않는다(`to: 65`는 65세가 되기 전 달까지). `from`이 없으면 처음부터, `to`가 없으면 끝까지다. `kind: 'work'`인 소득은 여기에 `t < t_R`을 더한다.
5. **끝.** `endAge`가 되는 점 `T`가 마지막이다. "끝 나이까지"는 그 생일까지다.
6. **물가.** 점 `t`의 물가 수준은 `P(t) = (1 + inflationPct/100)^(t/12)`이고 `P(0) = 1`이다. 해마다 한 번이 아니라 달마다 매끄럽게 오른다.
7. **인상률.** 입력 금액은 모두 오늘(점 0)의 금액이다. `growthPct`(집은 `priceGrowthPct`)가 없으면 물가와 같이 오르고, 있으면 **명목** 연 %다. 점 `t`의 배수는 `g(t) = (1 + growthPct/100)^(t/12)`(없으면 `P(t)`)이고, 걸음 `t`의 금액은 `입력 금액 × g(t)`다. `growthPct: 0`은 명목으로 고정된 금액이다.
8. **연 수익률.** 연 `r`%의 한 달 배수는 `(1 + r/100)^(1/12)`다. `r/12`를 쓰지 않는다. 대출 이자만 예외다(§10.9).

숫자 예시: `asOf` 2026-12, 만 40세 5개월, 은퇴 60, 끝 95이면 `M0 = 485`, `T = 655`, `t_R = 236`이다. 걸음 1은 2027-01이고, 걸음 236의 시작 점 나이가 정확히 60세(720달)다.

### 10.4 실패 이유와 판정 순서

```ts
interface ForecastFailure { status: 'failure'; reason: ForecastFailureReason; path: string | null;
  message: string; gaps: NullGap[] }       // null_gap에서만 비어 있지 않다
interface NullGap { series: 'asset' | 'fx'; id: string; start: string; end: string; days: number }
                                           // 재료 구간 안에서 이어진 null 한 덩어리. id는 자산 id 또는 'usdkrw', days는 행 수.
                                           // start와 end는 그 덩어리의 첫 행과 마지막 행의 날짜(YYYY-MM-DD)다
type ForecastFailureReason = 'invalid_dataset' | 'invalid_options' | 'unsupported_version' | 'invalid_plan'
  | 'unsupported_field' | 'invalid_weights' | 'unknown_asset' | 'invalid_rule' | 'invalid_bounds'
  | 'insufficient_history' | 'null_gap' | 'crash_unavailable' | 'non_finite_result';
```

부분 결과는 없다. 첫 위반 하나만 돌려준다. `path`는 그 값의 위치이고(`kind`처럼 값이 틀린 것이면 객체가 아니라 그 값이 있는 필드다: `assets[0].kind`, `assets[0].growth.kind`), `assets[1].growth.weights`처럼 점과 `[i]`로 쓴다. 옵션의 위반은 `options.paths`처럼 `options.`로 시작한다. 데이터 쪽 이유(`invalid_dataset`, `insufficient_history`, `null_gap`, `non_finite_result`)는 `null`이다.

판정 순서:

1. 데이터셋(`invalid_dataset`).
2. 옵션(`invalid_options`). `scenarioIds`가 `plan.scenarios`에 있는지는 4 뒤에 보고, 없으면 `invalid_options`에 `options.scenarioIds[i]`다.
3. 버전. 인생 계획이 객체가 아니거나 `kind`가 다르거나 `schemaVersion`이 없거나 정수가 아니면 `invalid_plan`, 1이 아닌 정수면 `unsupported_version`이다.
4. 기본 계획. **§10.2에 적힌 필드 순서로 깊이 우선**이다. 객체 하나에서는 선언된 필드를 차례로(없음, 형식, 범위, 관계 순), 그다음 선언에 없는 키를 입력 순서로 본다.
5. 재료(`insufficient_history`, §10.5), 기본 계획이 쓰는 자산과 환율의 null(`null_gap`).
6. 고른 시나리오를 `scenarioIds` 순서로: `changes`를 얹은 인생 계획을 4와 같이 검사하고(마지막에 `crash`), `null_gap`, `crash_unavailable`(역사 구간의 달이 재료에 없음. `path`는 `….crash.episode`)을 본다. `path`는 `scenarios[i].changes.`에 필드 경로를 붙인다. 위반한 필드가 `changes`에 없고 기본 계획에서 온 것이어도 같다.
7. 계산 뒤 유한성(`non_finite_result`). 결과의 숫자에 NaN이나 무한대가 있으면 실패다. **돌려주는 결과에 든 숫자만** 본다(`tracePaths`의 기록도 결과에 든다). 백분위에 가려져 결과에 나오지 않는 경로의 상태는 보지 않는다.

1~5의 실패는 전체의 실패다. 6과 7에서 시나리오 하나가 실패하면 그 시나리오의 자리에만 실패가 들어가고 나머지는 계산한다(§10.10). 기본 계획의 7은 전체의 실패다.

§10의 필드와 값은 모두 받는다. `unsupported_field`는 구현 중에 아직 열지 않은 키를 거절하던 이유다. 타입에는 남아 있지만 엔진과 계산기는 내지 않는다(여는 순서는 §10 머리의 "구현 상태"). 결과의 `fi`, `purchaseShortfallPaths`, `scenarios`는 늘 있다(시나리오를 고르지 않으면 `scenarios`는 `[]`).

값의 규칙(어긋나면 `invalid_plan`, 옵션이면 `invalid_options`):

| 값 | 규칙 |
|---|---|
| 없음과 `null` | 다르다(§4와 같은 이유). 선택 필드라도 `null`이면 거절한다 |
| 수 | 유한수. 문자열과 불리언은 수가 아니다. 정수 필드는 값이 정수면 된다(`3.0` 가능) |
| 금액(`…Krw`) | 0 이상 1e13 이하 |
| 연율(`inflationPct`, `growthPct`, `priceGrowthPct`, 자산과 현금의 `annualRatePct`) | −50 이상 50 이하 |
| `returnAdjustPct` | −20 이상 20 이하 |
| 나이 | 정수. `currentAge` 0~119, `endAge`는 `currentAge`보다 크고 120 이하, `retirementAge`는 `currentAge` 이상 `endAge` 이하, 그 밖의 나이는 0~120 |
| `asOf` | 실제 달력 달 `YYYY-MM`, 2000-01부터 2100-12까지. 데이터셋의 날짜와 비교하지 않는다 |
| `currentAgeMonths` | 0~11의 정수 |
| `from`·`to` | 둘 다 수일 때 `to > from`이어야 한다(위반은 `to`). 둘 다 `'retirement'`여도 `to`의 위반이다. 하나만 `'retirement'`이면 순서를 보지 않는다. 걸음이 뒤집히면 빈 구간이다 |
| `successThresholdPct` | 0보다 크고 100 이하 |
| `fiMultiple` | 0보다 크고 1000 이하 |
| 세율(`capitalGainsPct`, `withholdingPct`, `pensionPct`) | 0 이상 100 미만 |
| `acquisitionCostPct`, `holdingCostPct` | 0 이상 100 이하 |
| `id` | `[A-Za-z0-9_-]` 1~64자. `assets`, `incomes`, `expenses`, `scenarios` 각각의 안에서 유일(뒤에 나온 것이 위반). `name`은 문자열이면 된다 |
| 개수 | `assets` 20, `incomes`·`expenses` 각각 50, `scenarios` 10, `stays` 10 이하. 빈 배열은 된다(`stays`는 1 이상) |
| `kind`에 맞지 않는 필드 | `investment`의 `accessAge`·`contribution`, `pension`의 `costBasisKrw`는 거절한다. `pension`에 `accessAge`가 없으면 거절한다 |
| `surplusAssetId` | `assets`에 있는 `investment`의 id |
| `portfolio` | `weights`, 자산, `rebalance`, `bounds` 순으로 §4의 검사와 이유(`invalid_weights`, `unknown_asset`, `invalid_rule`, `invalid_bounds`)를 쓴다. 비중은 0 이상의 유한수, 하나 이상은 0보다 크고, `|합 − 100| ≤ 1e-9`다. `bandPct`는 0 이상의 유한수다(위쪽 한도는 없다). 둘 다 백테스트 엔진이 이미 쓰는 범위다. 다만 백테스트 엔진은 규칙 안의 모르는 키를 무시하고 여기서는 거절하므로, 화면은 아는 필드만 복사한다. `path`는 각각 `….growth.weights`, `….growth.weights.<자산>`, `….growth.rebalance`, `….growth.bounds`까지만 적는다. `proxy`의 없는 자산은 `….growth.assetId`에 `unknown_asset`이다 |
| `stays` | 첫 항목은 지금 사는 곳이라 `from`이 있으면 거절하고(`….stays[0].from`), 나머지는 `from`이 필수다. `from`은 `currentAge` 이상 `endAge` 미만이고 엄격히 커진다. `jeonse`의 `monthlyRentKrw`는 0이다. 첫 항목이 `own`이면 `acquisitionCostPct`는 0이다. `loan`은 `amountKrw ≤ priceKrw`, `annualRatePct` 0~50, `months` 1~600 정수 |
| `scenarios` | 고르지 않은 시나리오는 `id`, `name`과 `changes`가 객체인지만 본다. `changes`에 있을 수 없는 키는 고른 시나리오에서 거절한다 |
| `crash` | `at`이 수이면 `currentAge` 이상 `endAge` 미만. `dropPct`는 0보다 크고 100 미만, `months`는 1~120 정수 |
| 옵션 | `paths` 1~20000 정수, `seed` 0~2^53−1 정수, `scenarioIds` 2개 이하·중복 없음, `tracePaths` 100개 이하·중복 없음·각각 0 이상 `paths` 미만. 선언에 없는 키는 거절한다 |

### 10.5 재료와 과거 재추출

**재료가 되는 달.** 데이터셋의 첫 날짜가 든 달을 `A`, 마지막 날짜가 든 달을 `Z`라 하면 재료는 `A+1`달부터 `Z−1`달까지다. 전월 말의 종가가 있고, 다음 달 행이 있어 그 달의 마지막 거래일이 확인된 달이다(§4 달력 리밸런싱과 같은 원칙). 오름차순으로 번호 `0 … N−1`을 준다. `A`부터 `Z`까지 거래일이 하나도 없는 달이 있거나 `N < 1`이면 `insufficient_history`다. 2026-12-21까지의 데이터에서 `A` = 2000-01, `Z` = 2026-12이고 재료는 2000-02~2026-11, `N = 322`다.

**한 달의 묶음.** 재료 달 `m`의 행이 `p+1 … e`이고 `p`가 전월의 마지막 행일 때:

- 달러 총수익 배수 `G_a(m) = Π_{i=p+1}^{e} (1 + returns_a[i])`
- 분배 배수 `Y_a(m) = Π (1 + y_a[i]) − 1`(그 달 행에 든 `distributions`만. 없으면 0). 음수일 수 있다
- 환율 배수 `E(m) = usdkrw[e] / usdkrw[p]`

한 달을 뽑으면 모든 자산의 `G`, `Y`와 `E`를 함께 쓴다. 자산마다 다른 달을 뽑지 않는다.

**null.** 인생 계획이 쓰는 자산(`weights`가 0보다 큰 자산과 `proxy` 자산)의 `returns`는 재료 구간의 모든 행에서, `usdkrw`는 재료 구간의 월말 행(첫 달의 전월 말 포함)에서 null이 아니어야 한다. 어긋나면 `null_gap`이다. 앞쪽을 잘라 맞추지 않는다(자산에 따라 재료가 달라지면 시나리오끼리 같은 경로가 아니다). 인생 계획이 자산을 하나도 쓰지 않으면 환율도 보지 않는다. `gaps`는 자산(인생 계획에 처음 나온 순서), 환율 순이고, 환율은 비어 있는 월말 하나가 한 항목이다(`days: 1`).

**난수.** SplitMix64를 세는 방식으로 쓴다. 모든 연산은 부호 없는 64비트이고 넘치면 버린다. 경로 `k`(0부터)의 `b`번째 구간(0부터)은 `n = 1024·k + b`번째 값을 쓴다.

```
z = seed + (n + 1) · 0x9E3779B97F4A7C15
z = (z XOR (z >> 30)) · 0xBF58476D1CE4E5B9
z = (z XOR (z >> 27)) · 0x94D049BB133111EB
u = z XOR (z >> 31)
s = floor(u · N / 2^64)          // 128비트 곱의 위쪽 64비트. 나머지 연산이나 실수를 쓰지 않는다
```

`s`의 치우침은 `N/2^64` 이하라 무시한다. 다시 뽑지 않으므로 구간마다 값을 정확히 하나 쓴다. 앞 구간이나 다른 경로를 계산하지 않아도 바로 구할 수 있다.

**구간.** 걸음 `t`의 구간은 `b = floor((t−1)/12)`, 그 안의 위치는 `o = (t−1) mod 12`이고, 쓰는 재료는 `(s + o) mod N`번이다. 끝에 닿으면 처음으로 이어진다. `N < 12`여도 같은 식이다.

경로는 `seed`, `N`, 경로 번호, 걸음으로만 정해진다. 그래서 모든 시나리오, 은퇴 나이 후보, 낮춘 수익률이 같은 경로를 쓰고, `paths`나 `endAge`를 바꿔도 앞부분은 그대로다.

확인값: `seed = 0`의 `n = 0`은 `u = 0xE220A8397B1DCDAF`다. `seed = 20261224`에서:

| 경로 `k` | 구간 `b` | `u` | `s` (N = 322) | `s` (N = 3) | `s` (N = 5) |
|---|---|---|---|---|---|
| 0 | 0 | `0xC98C8BF3E5FE32B0` | 253 | 2 | 3 |
| 0 | 1 | `0xEF6AE4C49C8CC2EB` | 301 | 2 | 4 |
| 0 | 2 | `0xB596C624C2697C34` | 228 | 2 | 3 |
| 1 | 0 | `0x3107C42AD2678722` | 61 | 0 | 0 |
| 4999 | 0 | `0xE162D104A3C15BA7` | 283 | 2 | 4 |

### 10.6 한 달의 처리 순서

경로 하나에서 걸음 `t = 1 … T`를 차례로 돈다. 상태는 현금, 항목마다의 자산별 평가액 `h_a`, `investment`의 자산별 원가 `B_a`와 투자 원금 `C`, 그 해의 실현손익 누적 `X`다. 항목의 평가액은 `V = Σ h_a`다. `fixed` 항목은 자산이 하나인 항목으로 본다.

**시작(점 0).** 항목의 금액을 목표 비중대로 나눈다: `S = Σ weights[a]`(입력 순서로 앞에서부터 더한다), `q_a = weights[a] / S`(비율을 먼저 구한다)이고 `h_a = amountKrw × q_a`다. `B_a = costBasisKrw × q_a`(없으면 `amountKrw × q_a`. `amountKrw`가 0이면 0이다, §10.18의 26), `C = amountKrw`, `X = 0`이다. 올해 앞서 실현한 차익은 모른다고 본다.

1. **수익.** 걸음의 달력 달이 1월이면 먼저 `X = 0`으로 되돌린다.
   - 현금과 `fixed` 항목은 한 달 배수를 곱한다.
   - ETF 자산은 `h_a ← h_a · F`, `F = G_a · E · (1 + returnAdjustPct/100)^(1/12)`이다. 자산 id가 `SGOV`이면 마지막 배수를 곱하지 않는다. `fixed`와 현금에도 곱하지 않는다. 폭락이 있는 걸음은 §10.8이 `F`를 바꾼다.
   - 분배는 늘어난 뒤의 평가액에서 `d_a = h_a · Y_a/(1 + Y_a)`다. 이미 `h_a` 안에 있으므로 더하지 않는다. 조정과 폭락은 가격에 걸리고 `Y_a`는 바꾸지 않는다. 원천징수와 원가는 §10.7이다.
2. **소득 `I`.** 이 걸음에 있는 소득 항목의 합과 돌려받는 보증금, 집을 판 돈(§10.9)이다. `source: 'employer'`인 연금 납입은 `t < t_R`이면 `I`를 거치지 않고 그 항목에 목표 비중으로 넣는다.
3. **나갈 돈 `O`.** 이 걸음에 있는 지출 항목, 월세, 보유비용, 대출 상환, 새 보증금, 집을 사는 데 드는 자기 돈, 집을 팔고도 모자란 대출의 합이다.
4. **남는 돈** `S = I − O ≥ 0`이면 차례로 쓴다.
   - `source: 'household'`인 연금 납입: `t < t_R`이면 항목 순서로 `min(납입액 × g(t), 남은 돈)`을 그 항목에 넣는다. 모자라면 있는 만큼만 넣고, 다음 달에 채우지 않는다. 납입 때문에 자산을 팔거나 경로가 실패하지 않는다.
   - 투자: `min(monthlyInvestment.amountKrw × g(t), 남은 돈)`(없으면 남은 돈 전부)을 `surplusAssetId` 항목에 넣는다. 은퇴 뒤에도 같다. `investment` 항목이 없으면 넣지 않는다.
   - 나머지는 현금에 더한다.
   - 항목에 넣는 돈은 목표 비중으로 산다. `B_a`는 산 만큼, `C`는 넣은 만큼 늘어난다.
5. **모자란 돈** `S < 0`이면 `R = O − I`를 차례로 꺼낸다: 현금 → `investment` 항목(입력 순서) → `step(accessAge) ≤ t`인 `pension` 항목(입력 순서). 앞의 것을 다 쓴 뒤에 다음으로 간다. 항목 안에서는 모든 자산을 같은 비율로 판다. 세금이 있으면 **세금을 낸 뒤** 받는 돈이 모자란 돈에 맞도록 판다(§10.7). 판 비율이 `q`이면 `h_a`, `B_a`, `C`가 모두 `(1 − q)`배가 된다. 다 팔면 셋 다 정확히 0이다.
6. **실패.** 다 꺼내고도 못 채운 돈이 **0.01원을 넘으면** 그 경로는 걸음 `t`에서 실패한다. 0.01원 이하는 감당한 것이다(정확히 감당한 경로가 반올림 때문에 갈리지 않게 한다). 은퇴 전에도 같다. 실패한 걸음부터 끝까지 현금, 모든 항목(아직 꺼낼 수 없는 연금 포함), 원금, 순자산을 0으로 세고 더 계산하지 않는다. 뒤에 연금이나 소득이 시작되어도 되돌리지 않는다.
7. **리밸런싱.** 실패하지 않았으면 항목마다 입력 순서로 한다.
8. 점 `t`의 값을 기록한다.

**쓸 수 있는 자산**(점 `t`) = 현금 + 모든 `investment` + 나이가 `accessAge`에 닿은 `pension`(`M0 + t ≥ 12·accessAge`)이다. 다음 걸음에 꺼낼 수 있는 돈과 같다. 연금 인출세와, 투자자산의 미실현 차익에 붙을 양도세는 빼지 않은 금액이다. **순자산** = 현금 + 모든 항목 + 낸 보증금 + 집값 − 대출 잔액이다.

**리밸런싱 규칙.** 걸음의 끝, 돈이 드나든 뒤의 평가액으로 판정하고 같은 월말에 실행한다. `V ≤ 0`인 항목은 하지 않는다. 체결액 `Σ|w_a·V − h_a|`가 `1e-10·V` 이하이면 하지 않은 것으로 본다(§4 해석 확정 8). 여기서 `w_a`는 실행 뒤 비중이다.

| 백테스트 규칙 | 전망의 실행 | 경고 |
|---|---|---|
| `none` | 하지 않는다 | |
| `calendar` | 같다. 달력 달이 monthly 매월, quarterly 3·6·9·12월, semiannual 6·12월, annual 12월일 때 | |
| `interval` N | `t`가 N의 배수일 때(`asOf` 달이 첫 해당 월) | |
| `band` | 매 거래일 판정과 다음 날 실행을 월말 판정과 그 월말 실행으로 바꾼다. 판정식, `bounds`, `full`·`partial`은 §4 그대로 | `band_month_end` |
| `composite` | 달력 달이 6월이나 12월이면 전체 복원(1·7월 첫 거래일 복원을 바로 앞 월말로 옮긴 것), 다른 달은 `band`와 같다 | `composite_month_end` |

`partial`에서 이탈하지 않은 자산의 평가액 합이 0이면 목표 비중에 비례해 나눈다. 모든 자산이 이탈했으면 `full`과 같다. `band`·`composite`가 아닌 규칙에 실제 상하한 값(`minPct`나 `maxPct`)이 하나라도 있는 `bounds`가 있으면 `bounds_unused`다(§4 해석 확정 12.2와 같다). 달 안에서만 벗어났다가 돌아온 이탈은 보이지 않는다.

### 10.7 세금 (추정)

`tax`가 없으면 이 절의 금액은 모두 0이고 원가를 쓰지 않는다. 있으면 `tax_is_estimate` 경고가 붙는다.

1. **분배금 원천징수.** 1단계에서 ETF 자산마다 `w_a = max(0, d_a) · withholdingPct/100`을 `h_a`에서 뺀다. `B_a ← max(0, B_a + d_a − w_a)`다(재투자는 그만큼의 매수다, §4 해석 확정 3·14.2). `pension` 항목에서도 같은 비율로 뺀다. 표시만 하는 백테스트(§4 해석 확정 17)과 다르다.
2. **양도세.** `investment` 항목의 ETF 매도에만 있다. `fixed` 항목과 현금은 세후 금리를 입력받았으므로 없고, 연금 안의 매매에도 없다. `f(X) = τ·max(0, X − deductionKrw)`, `τ = capitalGainsPct/100`이고 매도 한 번의 세금은 `f(X + Δ) − f(X)`다. `X`는 모든 항목이 함께 쓰고 달력 해마다 0에서 시작한다. 손실은 같은 해의 차익과 통산하고, 앞서 낸 세금이 줄면 그 자리에서 돌려받는다(음수 세금). 공제액은 명목으로 고정이다. §4의 이동평균·연간 통산과 같은 식이고, 금액이 이미 원화이므로 `κ = 1`이다.
3. **인출.** 항목의 평가액이 `V`, 원가 합이 `B`이면 `g`원어치를 팔 때 실현손익은 `Δ = g·ρ`, `ρ = (V − B)/V`다(음수일 수 있다). 받는 돈은 `net(g) = g − [f(X + gρ) − f(X)]`이고 `g`에 대해 엄격히 증가한다(`τρ < 1`). `net(V) ≤ R`(§10.6의 모자란 돈)이면 다 팔고 `R`에서 `net(V)`를 뺀 채 다음 항목으로 간다. 아니면 `net(g) = R`인 유일한 `g`만큼 판다. `X`를 `Δ`만큼 옮긴다.
4. **리밸런싱.** 거래 뒤 평가액 `V'`는 `V' = V − [f(X + Δ(V')) − f(X)]`, `Δ(V') = Σ_{w_a V' < h_a} (h_a − w_a V')·(1 − B_a/h_a)`의 유일한 해다(§4 해석 확정 15.4에서 `c = 0`, `κ = 1`. 해의 구간은 `[0, V + f(X)]`). 세금은 그 항목 안에서 낸다. 실행 뒤 `X ← X + Δ(V')`이고 다음 항목은 옮겨진 `X`에서 시작한다. 판 자산의 `B_a`는 남는 비율만큼 줄고 산 자산은 산 만큼 는다. `C`는 바뀌지 않는다.
5. **연금 인출.** `pension`에서 `g`를 꺼내면 받는 돈은 `g·(1 − pensionPct/100)`이다. `fixed`인 연금도 같다. 세율의 화면 기본값과 출처는 7이다.
6. **취득가.** `tax`가 있고 ETF로 굴리는 `investment`에 `costBasisKrw`가 없으며 금액이 0보다 크면 `cost_basis_assumed` 경고를 낸다. 취득가가 평가액보다 커도 된다(평가손실).

7. **세율의 근거**(확인 2026-12-24, 국가법령정보센터 현행 조문, 시행 2026-07-01).
   - 연금계좌에서 연금으로 받을 때(공제받은 납입액과 운용수익)의 원천징수는 70세 미만 5%, 70세 이상 80세 미만 4%, 80세 이상 3%다(소득세법 제129조 제1항 제5호의2). 개인지방소득세는 그 10%다(지방세법 제103조의13 제1항). 합해 5.5%, 4.4%, 3.3%다. 인생 계획은 세율이 하나뿐이라 화면 기본값은 가장 높은 5.5다(결과를 좋게 보이게 하지 않는다).
   - 그 연금소득이 한 해 1,500만원 이하면 분리과세로 끝난다(소득세법 제14조 제3항 제9호 다목). 넘으면 종합과세나 15%(지방소득세를 더해 16.5%) 가운데 고른다(제64조의4). 퇴직금을 연금으로 받는 몫은 세율이 다르다(제129조 제1항 제5호의3).
   - 해외 주식·ETF 양도: 기본공제 한 해 250만원(소득세법 제103조 제1항 제2호), 개인지방소득세 2%(지방세법 제103조의3 제1항 제12호 나목). 합한 22%는 §4의 값이다.

숫자 예시: 한 해의 첫 매도, `V` 1억, `B` 6천만, 공제 250만, 22%에서 1,000만원이 필요하다. `ρ = 0.4`, `g = (10,000,000 − 550,000)/(1 − 0.088) = 10,361,842.1053`, 실현 4,144,736.8421, 세금 361,842.1053이다.

### 10.8 폭락

폭락은 시나리오의 `changes.crash`에만 있다. 시작 걸음은 `t_c = max(1, step(at))`이고, 끼워 넣는 걸음은 `t_c … t_c + K − 1`이다(`T`를 넘는 부분은 버린다). **덮어쓰기**다. 난수를 더 쓰거나 뒤로 밀지 않으므로 그 앞뒤 걸음은 기본 계획과 같은 달을 쓴다. `at: 'retirement'`는 은퇴 나이 후보를 따라 움직이고, 은퇴하지 않으면(`t_R = T + 1`) 폭락도 없다.

| `episode` | 고점 달 | 첫 달 | 마지막 달 | `K` |
|---|---|---|---|---|
| `dotcom` | 2000-08 | 2000-09 | 2002-09 | 25 |
| `gfc` | 2007-10 | 2007-11 | 2009-02 | 16 |
| `covid` | 2019-12 | 2020-01 | 2020-03 | 3 |
| `y2022` | 2021-12 | 2022-01 | 2022-09 | 9 |

1. **`historical`.** 그 걸음의 재료를 표의 달로 바꾼다. 모든 ETF 자산(`SGOV` 포함)이 그 달의 `G`, `Y`, `E`를 쓴다. `fx: 'flat'`이면 `E = 1`이다. `returnAdjustPct`의 배수를 곱하지 않는다(끼워 넣은 수익률이 실제 데이터와 같아야 한다).
2. **`custom`.** `SGOV`가 아닌 ETF 자산의 배수를 `F = (1 − dropPct/100)^(1/K)`, `K = months`로 바꾼다. **원화 총수익** 기준이고 환율과 `returnAdjustPct`를 더하지 않는다. `Y`는 뽑힌 달의 값이다. `SGOV`, `fixed`, 현금은 기본 계획과 똑같이 움직인다.
3. 결과의 `crash`는 역사 구간에서만 있다: `fxChange = Π E − 1`, 쓰는 자산마다 `usdReturn = Π G_a − 1`, `krwReturn = Π (G_a·E) − 1`이다. `fx` 선택과 상관없이 실제 환율로 낸다. 둘의 차이가 환율이 손실을 줄인 정도다.
4. **화면이 알릴 것(#134).** `custom`은 그 기간에 뽑힌 달을 덮어써 오르내림을 없앤다. 하락률이 작거나 기간이 길면 하위 백분위와 성공 확률이 기본 계획보다 **좋게** 나올 수 있다. 화면은 `custom` 시나리오에 이 설명을 붙이고, 성공 확률이나 마지막 행의 `spendableKrw.p5`가 기본 계획보다 크면 결과 옆에 알린다: `changes`에 `crash`만 있으면 "이 폭락은 뽑힌 달의 더 큰 하락을 덮어써 기본 계획보다 좋게 나왔습니다", 다른 변경이 섞였으면 까닭을 말하지 않고 "기본 계획보다 좋게 나왔습니다"다. 값을 고치거나 숨기지는 않는다.

### 10.9 주택

`stays[0]`은 언제나 지금 사는 곳이고 점 `s = 0`에 이미 살고 있다. 그 뒤 항목은 걸음 `s = max(1, step(from))`에 이사한다(두 항목의 `s`가 같을 수는 없다). 주거비가 없는 곳(부모 집처럼)은 보증금과 월세가 0인 `monthlyRent`로 적는다. `housing`이 있으면 월세, 대출 상환, 보유비용은 `stays`에만 적고 지출 항목에 넣지 않는다: 두 번 세거나, 지출의 `to`가 이사하는 걸음 앞에서 끝나 그 한 달이 빈다. 관리비가 있는 전세는 보증금과 관리비(월세 자리)를 가진 `monthlyRent`로 적는다. 화면(#135)은 첫 항목을 "지금 사는 곳"으로 받고 이 점을 알린다.

**매달 내는 돈의 시점.** 다음 항목이 시작하는 걸음을 `s'`라 하면(없으면 `s' = T`), 월세, 대출 상환, 보유비용은 `s < t ≤ s'`인 걸음에 낸다. 이사하는 걸음에는 **옛 집**의 것을 내고 새 집의 것은 다음 걸음부터다. 보증금, 집값, 집을 판 돈은 이사하는 걸음에 한꺼번에 움직인다. 그래서 걸음 1부터 `T`까지 매달 정확히 한 집의 돈을 내고, 빠지거나 겹치는 달이 없다. 경계도 같은 식이다: 지금 사는 곳은 걸음 1부터 내고, 걸음 1에 이사하면 걸음 1에 옛 집의 것을 내고, 연속한 두 걸음에 이사하면 가운데 집은 둘째 이사 걸음에 한 번 내고, 마지막 걸음 `T`에 이사하면 새 집의 것은 내지 않는다.

1. **전세와 월세.** 점 `t`의 배수를 `g(t)`라 하면 계약은 점 `s`에 시작하고 24걸음마다 갱신한다(`s + 24, s + 48, …`, `T`까지. 이사하는 걸음과 그 뒤에는 하지 않는다). 보증금과 월세는 계약이 시작한 점의 배수로 정해지고 다음 갱신까지 명목으로 고정이다.
   - `s ≥ 1`이면 걸음 `s`에 보증금 전액이 `O`에 든다. `s = 0`이면 이미 낸 것이다(현금에 넣지 않는다).
   - 갱신하는 걸음에는 새 보증금 − 옛 보증금이 양수면 `O`, 음수면 그 크기가 `I`에 든다.
   - 걸음 `t`의 월세는 점 `s + 24·floor((t − 1 − s)/24)`에 시작한 계약의 금액이다. 갱신하는 걸음까지 옛 금액이고 다음 걸음부터 새 금액이다.
   - 이사하는 걸음 `s'`에 그때의 보증금 전액이 `I`에 든다. 이사하지 않고 끝나면(점 `T`) 돌려받지 않고 순자산에 남는다.
2. **구매**(`s ≥ 1`). 집값은 `H(t) = priceKrw × g(t)`(`t ≥ s`)다. 대출액은 오늘 집값 기준으로 입력받아 집값과 같은 비율로 커진다: `L = loan.amountKrw × g(s)`. 걸음 `s`의 `O`에 `H(s)·(1 + acquisitionCostPct/100) − L`이 든다. 집을 사는 걸음에서 실패하면 "자금 부족"이고 `purchaseShortfallPaths`에 센다.
3. **지금 사는 자기 집**(`s = 0`). `priceKrw`는 지금 시세, `loan`은 지금 잔액과 남은 개월 수다. `L = loan.amountKrw`이고 들어가는 돈은 없다.
4. **대출.** 원리금균등이다. `i = annualRatePct/1200`, `n = months`이면 월 상환액 `A = L·i/(1 − (1+i)^(−n))`(`i = 0`이면 `L/n`)이고 걸음 `s + 1`부터 `n`번 낸다(먼저 이사하면 `s'`까지). `j`번 낸 뒤의 잔액은 `L(1+i)^j − A((1+i)^j − 1)/i`(`i = 0`이면 `L − jA`)이고 `j = n`이면 정확히 0으로 둔다. 원 단위로 반올림하지 않는다. 명목으로 고정이다.
5. **보유비용.** `s < t ≤ s'`인 걸음마다 `H(t)·holdingCostPct/1200`이 `O`에 든다.
6. **파는 것.** `own` 다음에 다른 항목이 시작하면 그 걸음 `s'`에 판다. 그 걸음의 상환과 보유비용을 낸 뒤 남은 대출을 갚는다: 낸 횟수가 `j = min(n, s' − s)`이고 그 뒤 잔액이 `b`이면 `H(s') − b`가 양수면 `I`, 음수면 그 크기가 `O`에 든다. 파는 비용과 세금은 없다(§10.19). 같은 걸음에 새 집을 사거나 보증금을 내면 판 돈을 바로 쓴다.
7. 집과 보증금은 쓸 수 있는 자산과 경제적 자유에 들지 않는다.

숫자 예시: 4억, 연 4%, 360개월이면 `A = 1,909,661.1819`, 12번 낸 뒤 잔액 392,955,854.2670이다. 보증금 3억, 인상률 2%의 첫 갱신(24걸음 뒤)은 312,120,000이다. 이 집을 점 0부터 갖고 걸음 12에 팔면 12번째 상환을 내고 392,955,854.2670을 갚는다.

### 10.10 결과

```ts
interface ForecastResult {
  status: 'ok'; paths: number; seed: number;
  material: { firstMonth: string; lastMonth: string; months: number };
  base: ScenarioRun;
  scenarios: (ScenarioRun | ForecastFailure)[];   // scenarioIds 순서
}
interface ScenarioRun {
  status: 'ok'; scenarioId: string | null;        // 기본 계획은 null
  main: Run;                                      // 입력한 returnAdjustPct
  lowered: Run;                                   // returnAdjustPct − 2. 늘 함께 낸다
  warnings: ForecastWarning[];                    // { code, message }
  crash?: { fxChange: number; assets: { assetId: string; usdReturn: number; krwReturn: number }[] };
  next12?: NextMonth[];                           // cashflow: true일 때(§10.14)
}
interface Run {
  success: Probability; purchaseShortfallPaths: number;
  rows: Row[]; fi: FinancialIndependence;
  tax?: { nominal: TaxPaid; real: TaxPaid };       // 인생 계획에 tax가 있을 때
  retirement?: RetirementSearch;                  // retirementSearch: true일 때
  years?: YearRow[];                              // cashflow: true일 때
  traces?: Trace[];                               // tracePaths가 있을 때, 그 순서
}
interface Probability { successes: number; paths: number; value: number; low95: number; high95: number }
interface Row { step: number; month: string; ageMonths: number; priceLevel: number; failedPaths: number;
  spendableKrw: Bands; investmentKrw: Bands; principalKrw: Bands; netWorthKrw: Bands }
interface TaxPaid { withholdingKrw: Bands; capitalGainsTaxKrw: Bands; pensionTaxKrw: Bands; totalKrw: Bands }
interface Bands { p5: number; p25: number; p50: number; p75: number; p95: number }
interface Trace { path: number; blockStarts: number[]; failedStep: number | null; steps: TraceStep[] }
interface TraceStep { step: number; material: string | null; inflowKrw: number; outflowKrw: number; taxKrw: number;
  cashKrw: number; assetsKrw: number[]; spendableKrw: number; netWorthKrw: number }
```

1. **행.** 점 0, 그 뒤 만 나이가 바뀌는 점(`M0 + t`가 12의 배수), 점 `T`(항상 생일이다)다. `month`는 `asOf + t`달이다. `investmentKrw`는 `investment` 항목의 평가액 합, `principalKrw`는 그 투자 원금 `C`의 합이다. 원금은 넣은 돈이고, 꺼내면 판 비율만큼 준다. 재투자한 분배와 세금은 원금을 바꾸지 않는다.
2. **오늘 구매력.** `priceLevel = P(t)`이다. 같은 점의 모든 경로가 같은 값으로 나뉘므로 백분위를 낸 뒤 나누어도 같다. 물가로 두 번 나누거나 증가율에서 빼지 않는다.
3. **실패한 경로**는 실패한 걸음부터 0으로 백분위에 들어간다. 빼고 세지 않는다. `failedPaths`는 그 점까지 실패한 경로 수다.
4. **기록.** `blockStarts`는 구간마다의 `s`(구간 수 `ceil(T/12)`)다. 실패해도 모두 싣는다. `steps`는 점 0부터 `T`까지, 실패하면 실패한 걸음까지다. 점 0은 `material: null`이고 흐름이 0이다. `material`은 그 걸음이 실제로 쓴 재료 달('YYYY-MM', 역사 구간이면 그 달)이다. `inflowKrw`와 `outflowKrw`는 `I`와 `O`이고(본인 연금 납입은 `O`가 아니다), `taxKrw`는 원천징수 + 양도세 + 연금 인출세다(환급은 음수). `assetsKrw`는 `assets` 순서다. 실패한 걸음은 `I`와 `O`만 계산한 값이고 `taxKrw`와 모든 잔액은 0이다.
5. **낸 세금.** `tax`는 걸음 1부터 `T`까지 낸 세금의 경로별 합이다: 원천징수, 양도세(리밸런싱 포함, 환급은 뺀다), 연금 인출세, 셋의 합. 경로마다 합한 뒤 백분위를 내므로 셋의 가운데 값을 더해도 `totalKrw`와 맞지 않을 수 있다. 실패한 경로는 실패하기 전까지 낸 것만 센다. `real`은 걸음마다 `P(t)`로 나눈 뒤 더한다.

경고 코드는 집합으로 비교한다: `short_history`(`N < 120`), `fixed_return`(`fixed` 항목이 있음), `proxy_asset`, `band_month_end`, `composite_month_end`, `bounds_unused`, `tax_is_estimate`, `cost_basis_assumed`. 시나리오의 경고는 `changes`를 얹은 인생 계획으로 낸다.

**시나리오.** `changes`의 키는 기본 계획의 같은 필드를 **통째로** 바꾼다(안쪽을 합치지 않는다). 없는 키는 기본 계획을 따른다. 그래서 기본 계획을 고치면 바꾸지 않은 부분에 모두 반영되고, `changes`가 `{}`이면 결과가 기본 계획과 비트까지 같다. 선택 필드를 지우는 방법은 없다.

### 10.11 백분위, 성공 확률, 오차

1. **백분위.** `n`개 값을 오름차순으로 `x_0 … x_{n−1}`에 놓는다. 정수 `p`에 대해 `h = (n−1)·p`를 정수로 구하고 `lo = floor(h/100)`, `r = (h mod 100)/100`이면 값은 `x_lo + r·(x_{lo+1} − x_lo)`다(`r = 0`이면 `x_lo`). 선형 보간이고 흔히 7형이라 부른다. 동률은 결과를 바꾸지 않는다.
2. **성공 확률.** `successes`는 점 `T`까지 실패하지 않은 경로 수, `value = successes/paths`다. 마지막 잔액이 0이어도 실패하지 않았으면 성공이다.
3. **오차.** 경로 수에서 오는 95% 구간을 Wilson 식으로 낸다. `z = 1.959963984540054`, `q = value`, `D = 1 + z²/n`이면 가운데 `(q + z²/(2n))/D`, 반너비 `(z/D)·√(q(1−q)/n + z²/(4n²))`이고 `[0, 1]`로 자른다. 확률이 0이나 1이어도 폭이 0이 되지 않는다. 재료의 짧음이나 가정에서 오는 오차는 들어 있지 않다.

숫자 예시: 4,500/5,000은 [0.8913750184, 0.9080108200], 5,000/5,000은 [0.9992322981, 1]이다.

### 10.12 은퇴 가능 시점

```ts
interface RetirementSearch { thresholdPct: number; earliestAge: number | null;
  byAge: { age: number; success: Probability }[] }
```

후보는 `currentAge`부터 `endAge − 1`까지의 모든 정수 나이다. 후보마다 `retirementAge`만 그 나이로 바꾼 인생 계획을 같은 경로로 끝까지 계산한다(`'retirement'`에 묶인 소득, 지출, 연금 납입, 폭락이 함께 움직인다). `successes·100 ≥ successThresholdPct·paths`인 후보 가운데 **가장 이른** 나이가 `earliestAge`다. 비율로 나누지 않고 비교하고, 95% 구간은 판정에 쓰지 않는다. 확률이 나이에 따라 늘기만 한다고 가정하지 않는다. 더 늦은 후보가 기준에 못 미쳐도 결과는 같다. 빠른 탐색을 쓰더라도 이 정의의 값과 같아야 하고 `byAge`는 모든 후보를 싣는다.

- 기준을 넘는 후보가 없으면 `null`이다.
- `earliestAge = currentAge`이면 지금 바로 가능하다는 뜻이다(`t_R = 1`).
- `lowered`는 낮춘 수익률로 따로 구한다.

### 10.13 경제적 자유

```ts
interface FinancialIndependence { multiple: number; reachedPaths: number;
  p25Step: number | null; p50Step: number | null; p75Step: number | null }
```

점 `t`(0 ≤ t ≤ T − 1)에서 `investment` 항목의 평가액 합이 `fiMultiple × 12 × U(t+1) × (1 − 1e-12)` 이상이면 닿은 것이다(마지막 인수는 정확히 같은 값이 `pow`의 마지막 자리로 갈리지 않게 한다). 현금, 연금, 집, 보증금은 넣지 않는다(소유자 결정 13의 "투자자산").

- `U(t+1)`은 **점 `t`에서 은퇴했다면** 걸음 `t+1`에 나갈 돈이다: `'retirement'`를 `t+1`로 놓고 고른 지출 항목, 그리고 원래 일정의 월세, 보유비용, 대출 상환이다. 보증금과 집을 사고파는 돈은 한 번뿐이라 뺀다. 소득은 빼지 않는다. `U = 0`이면 닿은 것으로 치지 않는다.
- 이사하는 걸음의 `U`는 옛 집의 것이므로(§10.9) 기준이 이사하는 한 달이 비어서 내려가는 일이 없다. 매달 내는 돈이 더 적은 집으로 옮기거나 대출이 끝나면 내려가고, 그것은 맞는 값이다. 예(물가와 인상률 0): 생활비 300만, 월세 100만으로 살다가 걸음 `s`에 집을 사서 상환 1,909,661.1819, 보유비용 20만을 내면 25배 기준은 점 `s − 1`까지 12억, 점 `s`부터 1,532,898,354.56이다. 9억(생활비만의 25배)인 점은 없다.
- 경로마다 처음 닿은 점만 본다. 뒤에 떨어져도 되돌리지 않고, 닿은 뒤 실패해도 닿은 것이다. 실패한 걸음부터는 닿을 수 없다.
- `pNNStep`은 `(그 점까지 닿은 경로 수)·100 ≥ NN·paths`가 되는 가장 이른 점이고, 없으면 `null`이다. 보간하지 않는다.

### 10.14 현금흐름

```ts
interface NextMonth { step: number; month: string; incomeKrw: number; spendingKrw: number; loanKrw: number;
  housingOneOffKrw: number; dividends: ({ grossKrw: number; netKrw: number } | null)[] }  // investment 항목 순서
interface YearRow { year: number; months: number; failedPaths: number; coverage: number | null; dividendPartial: boolean;
  nominal: YearFlows; real: YearFlows; marks: ('retirement' | 'pensionStart' | 'loanEnd')[] }
interface YearFlows { incomeKrw: number; spendingKrw: number; loanKrw: number; housingOneOffKrw: number;
  dividendKrw: number | null; withdrawalKrw: number; taxKrw: number }
```

계획된 금액은 두 표가 같다: `incomeKrw`는 소득 항목의 합(보증금과 집을 판 돈 제외), `spendingKrw`는 지출 항목 + 월세 + 보유비용, `loanKrw`는 대출 상환, `housingOneOffKrw`는 집을 사는 데 든 자기 돈(§10.9의 `H(s)·(1 + 취득비용) − L`) + 낸 보증금 − 돌려받은 보증금 − 집을 판 돈(대출을 갚고 남은 것. 모자라면 더한다)이다. 경로가 실패해도 계획대로의 금액이다.

1. **앞으로 12개월**(`min(12, T)`행). 배당은 뽑은 경로가 아니라 **최근 재료 12개월의 실제 분배**를 점 0의 보유액에 대입한다. 주식 수, 오늘 가격, 오늘 환율이 그대로라고 본다. `e*`를 재료 마지막 달의 마지막 행, `m`을 재료의 마지막 12개월 가운데 그 걸음과 달력 월(1~12)이 같은 달이라 하면, 점 0의 평가액 `h_a`의 배당은 `max(0, h_a × Σ_{i ∈ m} y_a[i] × Π_{j=i+1}^{e*} (1 + y_a[j])/(1 + returns_a[j]))`이다. 곱은 그날 종가가 지금 가격의 몇 배였는지다. 항목의 배당은 자산의 합이고 `netKrw`는 `tax.withholdingPct`를 뺀 값이다(`tax`가 없으면 `grossKrw`와 같다).
   - 분배가 없는 달과 분배가 없는 ETF는 0이다. `fixed` 항목, `N < 12`라 짝이 되는 달이 없는 경우, 곱의 분모가 0인 경우는 `null`이다(모름이지 0이 아니다). 합계는 화면이 내고 `null`이 섞였다고 알린다.
   - `next12`는 `returnAdjustPct`와 폭락에 영향을 받지 않는다.
2. **해마다.** 달력 해로 묶는다. 첫 해와 마지막 해는 12개월보다 짧을 수 있다(`months`). `dividendKrw`는 `investment` 항목의 `Σ (max(0, d_a) − w_a)`, `withdrawalKrw`는 `investment`와 `pension`에서 꺼낸 세전 금액(현금 제외, 리밸런싱 제외), `taxKrw`는 §10.10의 세금이다. 이 셋은 경로마다 그 해의 합을 낸 뒤 §10.11의 가운데 값(p50)이고, 실패한 걸음부터는 0이다. 가운데 값끼리는 더해도 맞지 않을 수 있다.
   - `real`은 걸음마다 `P(t)`로 나눈 뒤 더한다. 해의 합을 한 값으로 나누지 않는다.
   - `coverage = nominal.dividendKrw / nominal.spendingKrw`이고 지출이 0이거나 배당이 `null`이면 `null`이다. 대출 상환은 분모에 없다(경제적 자유의 연 지출에는 있다). 화면이 그렇게 적는다.
   - 배당을 모르는 자산은 0으로 세지 않는다. `investment` 항목이 있는데 모두 `fixed`이면 `dividendKrw`는 `null`이다. `fixed`와 ETF가 섞여 있으면 ETF의 배당만 담고 `dividendPartial: true`로 알린다(그 밖은 `false`). `investment` 항목이 없으면 0이다.
   - `failedPaths`는 그 해의 마지막 걸음까지 실패한 경로 수다. 소득·지출·대출은 계획대로의 금액이고 배당·인출·세금은 실패한 경로를 0으로 센 가운데 값이라, 실패가 많은 해에는 두 기준이 다르다. 화면이 이 수를 함께 보인다.
   - `marks`: `retirement`는 `t_R ≤ T`인 `t_R`이 든 해, `pensionStart`는 `kind: 'pension'`인 소득의 `step(from)`이나 연금자산의 `step(accessAge)`가 1~T에 있는 해, `loanEnd`는 대출이 끝나는 걸음(마지막 상환이나 집을 파는 걸음 가운데 이른 쪽)이 1~T에 있는 해다. 위 순서로 한 번씩만 적는다.

### 10.15 반올림, 합의 순서, 허용 오차

1. 계산 중에는 반올림하지 않는다. 원 단위 반올림은 화면만 한다.
2. 배정밀도(f64)로 계산한다. 합은 입력 순서로 앞에서부터 더한다(`assets`, `weights`, `incomes`, `expenses`). 경로끼리 합치는 연산은 세기와 정렬뿐이라 경로를 도는 순서나 나누는 방법이 결과를 바꾸지 않는다.
3. 거듭제곱은 매번 식대로 구한다(`P(t)`를 앞 달 값에 곱해 쌓지 않는다).
4. 같은 엔진은 같은 입력에 비트까지 같은 결과를 낸다. 네이티브와 WASM은 `pow`의 마지막 자리가 다를 수 있으므로 아래 허용 오차로 맞댄다.

| 값 | 비교 |
|---|---|
| 정수(걸음, 경로 수, `blockStarts`, 나이), 문자열, 불리언, `null`, 배열 길이, 실패 이유와 `path` | 정확히 |
| 금액(`…Krw`) | 차이 ≤ `max(0.01원, 1e-9 × |기대값|)` |
| 그 밖의 수(확률, 배수, 비율) | 차이 ≤ `1e-9 × max(1, |기대값|)` |

대조와 골든의 사례는 밴드나 상하한의 경계에 정확히 걸리는 입력을 쓰지 않는다. 판정이 엄격한 부등호라 마지막 자리에서 갈린다.

금액의 하한 0.01원은 실패 판정(§10.6 단계 6)의 문턱과 같다. 큰 금액을 다 쓰고 남은 0 근처의 값은 상대 오차로 비교할 수 없기 때문이다.

### 10.16 저장 문서와 버전

저장(게이트웨이, ADR 0005)과 파일 내보내기는 같은 문서를 쓰고, 그 문서는 `LifePlan` JSON 그 자체다. 계산 옵션과 결과는 넣지 않는다. `schemaVersion`은 문서 형식의 버전이다. 게이트웨이가 동시 수정을 막으려고 주는 번호와 다른 것이고, 게이트웨이는 이 필드를 읽지 않는다.

1. **올리는 때.** 이미 유효한 문서의 뜻이나 결과가 바뀌거나, 전에 거절하던 키나 값을 받게 되면 1 올린다. 선택 필드를 더하는 것도 여기에 든다: 읽는 쪽이 모르는 키를 거절하므로, 올리지 않으면 옛 앱이 새 문서를 "잘못된 입력"이라고 한다. 소유자가 쓰는 설치본이 문서를 저장하기 시작하기(#138) 전에는 버전 1을 그대로 고친다.
2. **옛 버전 읽기.** 화면이 읽을 때 `v → v+1` 변환을 차례로 적용해 지금 버전으로 만든 뒤 엔진에 넘긴다. 엔진은 지금 버전만 받는다(`unsupported_version`). 변환은 문서만 보는 순수 함수이고, 옛 버전에서 낸 결과를 바꾸지 않는 값을 채운다. 그럴 수 없으면 바뀌는 점을 화면에 알린다. 변환 함수와 옛 문서 표본은 지우지 않고 시험에 남긴다.
3. **읽기만으로 다시 저장하지 않는다.** 새 버전으로 바뀐 문서는 소유자가 저장할 때 쓴다.
4. **더 새로운 버전**은 열지 않는다. "더 새로운 앱에서 저장한 문서"라고 알리고, 그 문서를 덮어쓰는 저장을 막는다. 아는 필드만 골라 읽지 않는다.
5. **`kind`나 `schemaVersion`이 없거나 형식이 틀린 문서**는 인생 계획이 아니라고 알린다. 빈 인생 계획으로 바꾸지 않는다.
6. 세금을 끈 계획은 `tax` 없이 쓰므로 고친 세율과 공제는 남지 않고, `tax`가 없는 문서는 세금을 끈 채 연다. 시나리오의 폭락을 끈 채 저장해도 그 폭락 설정은 남지 않는다. 저장 전에 엔진의 검사(§10.4의 3·4)를 통과할 필요는 없다. 읽을 때 형식이 틀린 칸은 `path`로 알린다.
7. **화면이 담지 못하는 것.** 모르는 키가 있는 문서는 열지 않고 그 위치를 알리며, 덮어쓰지 않는다. 열어서 저장하면 그 내용이 말없이 사라지기 때문이다. 모르는 키의 이름은 알림에 넣지 않는다. 화면이 어느 필드를 새로 담게 되면 그 필드가 있는 문서도 여는 것으로 바뀐다. 포트폴리오의 이름은 문서에 없고, 읽은 것은 「저장한 비중」으로 보인다. 화면이 다루는 시나리오는 폭락(`changes.crash`), 거주 방식(`changes.housing`) 또는 둘 다를 바꾼 것 둘까지다. 그보다 많거나 다른 것을 바꾼 문서는 열지 않고 그 위치를 알린다(#134, #135). 화면에서 아무것도 바꾸지 않는 시나리오는 `changes: {}`로 쓰고 그대로 연다. 화면에 칸이 없는 값(지금 사는 곳의 `from`이나 0이 아닌 `acquisitionCostPct`, 전세의 0이 아닌 월세, 빈 `stays`)은 읽지 못한 칸으로 알린다. 읽지 못한 집, 목록, 대출은 빼지 않고 빈 칸으로 남겨 계산이 기다리게 한다: 빼면 다음 집이 이미 값을 치른 지금 집이 되거나 주거비가 없는 계획이 된다.

### 10.17 불변식

골든과 별개로 구현이 지켜야 하는 성질이다. 허용 오차는 §10.15다.

1. 재료의 모든 달이 같으면(수익률, 환율) 모든 경로가 같고 복리 공식과 같다.
2. `changes: {}`인 시나리오는 기본 계획과 비트까지 같다. `retirementAge < endAge`이면 `retirementSearch`의 그 나이 후보는 본 계산의 `success`와 같다.
3. 실패하지 않은 걸음마다 돈이 맞는다: 현금과 항목의 합의 변화 = 수익(원천징수 전) + `I` − `O` + 회사 납입 − `taxKrw`. 실패로 치지 않은 0.01원 이하의 부족만큼은 어긋날 수 있다.
4. `paths`를 늘려도 앞 경로의 기록은 그대로다. `endAge`를 늘려도 앞 걸음은 그대로다.
5. 세금이 없고 규칙이 `none`·`calendar`·`interval`이면, 시작 현금이나 `investment` 금액을 늘렸을 때 어느 경로도 어느 점에서도 쓸 수 있는 자산이 줄지 않고 실패가 빨라지지 않는다. 밴드 규칙과 세금에서는 판정 시점이 바뀔 수 있어 요구하지 않는다.
6. `inflationPct`가 0이고 모든 인상률이 0이면 명목과 오늘 구매력이 같다.
7. 세율과 `withholdingPct`가 모두 0인 `tax`는 `tax`가 없는 것과 금액이 같다.
8. 물가와 모든 인상률이 0이고, 걸음 `s'`에 시작하거나(`step(from) = s'`) 끝나는(`step(to) = s'`) 지출 항목이 없고 마지막 상환이 걸음 `s' − 1`인 대출이 없으면 `U(s') = U(s' − 1)`이다(`s' − 1 > s`). 이사가 경제적 자유의 기준을 한 달만 낮추지 않는다(`crates/pbl-engine/tests/forecast_housing.rs`가 모든 이사 나이에서 경로 절반이 처음 닿는 점(`p50Step`)을 장부의 기준과 맞댄다).

### 10.18 해석 확정

손계산 골든과 독립 계산기를 쓰면서 갈린 곳과 그때 정한 규칙이다. 양쪽이 이 문장을 따른다. 1~13은 첫 골든(#128)에서 정했다.

계산:

1. **평가액이 0인 항목.** `V = 0`이면 팔 것이 없으므로 인출에서 건너뛰고, 원가 `B_a`와 원금 `C`는 남는다(자산이 −100%가 된 경우. 다 팔아서 0이 된 항목은 둘 다 0이다). 뒤에 다시 사면 남은 원가 위에 더한다(§4 경계 사례 "−100% 뒤 다시 매수"와 같다).
2. **은퇴하지 않는 인생 계획의 폭락.** `at: 'retirement'`이고 `t_R = T + 1`이면 경로에 폭락이 없지만, 재료에 그 달이 있는지는 검사하고(`crash_unavailable`) 결과의 `crash`도 싣는다. `T`에서 잘리는 폭락도 검사와 `crash`는 `K`달 전부로 한다. `crash.assets`의 순서는 인생 계획에 처음 나온 순서다.
3. **재료가 12개월보다 짧은 `next12`.** 재료의 마지막 `min(12, N)`개월에서 달력 월이 같은 달을 찾는다. 있으면 계산하고, 없는 달만 `null`이다.
4. **`marks`의 `pensionStart`.** `from`이 없는 연금 소득은 시작하는 해가 없으므로 표시하지 않는다.

입력 검사:

5. **비중이 0인 자산**은 데이터셋에 없어도 된다. 비중 값 자체의 검사(0 이상의 유한수)는 받는다.
6. **`growth` 안의 없음과 틀린 형식**도 그 필드의 이유를 쓴다: `weights`가 없거나 객체가 아니면 `invalid_weights`, `rebalance`가 없거나 모르는 규칙이면 `invalid_rule`, `bounds`의 `null`은 `invalid_bounds`다. 셋 안의 모르는 키(`none` 규칙에 붙은 `months`처럼 다른 갈래의 필드 포함)도 그 필드의 이유와 경로다. `growth`나 `growth.kind`가 틀리거나 `proxy`의 `assetId`가 없거나 문자열이 아니면 `invalid_plan`이다.
7. **옵션의 순서.** 인생 계획과 같다: 선언된 필드를 차례로, 그다음 모르는 키.
8. **`path`의 끝.** 없는 필드는 그 필드의 경로, 배열 원소의 위반(형식, 범위, 중복)은 `[i]`(중복은 뒤의 것), 개수의 위반은 배열의 경로다. 배열은 개수를 먼저, 그다음 원소를 앞에서부터 하나씩 형식·범위·중복 순으로 본다. `id`가 겹치면 뒤 항목의 `…[i].id`다. 인생 계획이 객체가 아니면 빈 문자열, 옵션이 객체가 아니면 `options`다.
9. **시나리오의 번호.** `path`의 `scenarios[i]`에서 `i`는 `plan.scenarios`의 번호다. `scenarioIds`의 번호가 아니다.
10. **`changes`의 모르는 키**는 인생 계획의 모든 필드와 `crash` 다음에 본다.
11. **갈래가 있는 타입**(`AssetItem`, `Growth`, `Stay`, `Crash`)은 그 `kind`가 갖는 필드를 선언된 순서로 본다. 다른 갈래의 필드는 모르는 키로 보아 맨 뒤에 `invalid_plan`으로 거절한다. 예: `investment`의 `accessAge`.

결과의 모양:

12. **`tracePaths: []`** 이면 `traces`는 `[]`이고, 옵션이 없을 때만 `traces`가 없다.
13. **허용 오차는 필드로 고른다.** JSON에 `1`로 적혀 있어도 `value`나 `priceLevel`은 수의 허용 오차를 쓴다. 정확히 비교하는 정수 필드는 `step`, `path`(경로 번호), `paths`, `seed`, `months`, `ageMonths`, `failedPaths`, `failedStep`, `successes`, `purchaseShortfallPaths`, `reachedPaths`, `pNNStep`, `earliestAge`, `age`, `year`, `days`, `blockStarts`다.

14~17은 첫 엔진(#129)에서 정했다.

14. **빈 `bounds`.** `bounds_unused`는 §4 해석 확정 12.2처럼 `minPct`나 `maxPct`가 하나라도 있을 때만 낸다. `bounds: {}`와 `{"SPY": {}}`는 경고가 없다.
15. **유한성 검사의 범위.** 돌려주는 결과에 든 숫자(행의 `priceLevel`과 백분위, `steps`의 값)만 본다. 결과에 나오지 않는 경로 상태는 보지 않는다. 하나라도 유한하지 않으면 `non_finite_result`다.
16. (지난 규칙) **아직 열지 않은 `kind` 값**의 `unsupported_field`는 `….kind`의 경로다. 그 항목의 뒤 필드는 보지 않는다. #129에서 `pension`, `proxy`, `fixed`와 둘째 `assets` 항목(`assets[1]`)에 쓴 규칙이고, #131이 열면서 지금은 해당하는 값이 없다.
17. **기본 `surplusAssetId`.** 없고 `investment` 항목도 없으면 남는 돈은 모두 현금이다.

18~19는 여러 항목(#131)에서 정했다.

18. **회사 납입의 금액**도 본인 납입처럼 `monthlyKrw × g(t)`다(§10.3의 7). §10.6 단계 2가 식을 되풀이하지 않았을 뿐이다. 인상률이 없으면 물가와 같이 오른다.
19. **갈래의 다른 필드**(6과 11). 6의 "셋 안"은 `weights`, `rebalance`, `bounds` 안의 키다. `proxy`의 `weights`처럼 `growth`의 다른 갈래 필드와 `pension`의 `costBasisKrw`는 11을 따라 `invalid_plan`이고 `path`는 그 키다.

20~21은 은퇴 가능 시점과 경제적 자유(#132)에서 정했다.

20. **기준의 비교(§10.12).** `successes·100`과 `successThresholdPct·paths`를 §10.15의 2처럼 배정밀도로 구해 맞댄다. 십진수로 정확히 계산한 것과 마지막 자리에서 다를 수 있다(16.1%, 경로 1,000개, 성공 161개는 `16100.000000000002`라 기준에 못 미친다).
21. **경제적 자유의 잔액(§10.13).** "점 `t`에서 은퇴했다면"은 기준의 `U(t+1)`에만 적용한다. 평가액은 인생 계획의 `retirementAge`로 계산한 그 실행의 값이다. 점마다 은퇴를 옮겨 다시 계산하지 않는다.

22~25는 세금(#133)에서 정했다.

22. **세금이 닿는 항목.** `fixed`인 `investment`의 `costBasisKrw`는 받고 쓰지 않는다. `fixed` 항목과 현금에는 원천징수와 양도세가 없고 `X`를 바꾸지 않는다. `cost_basis_assumed`의 "ETF로 굴리는"은 `portfolio`와 `proxy`다.
23. **분배가 음수인 달.** `d_a < 0`이면 `w_a = 0`이고 `B_a ← max(0, B_a + d_a)`다(§10.7의 1의 식 그대로).
24. **낸 세금의 합(§10.10의 5).** `totalKrw`는 경로마다 세 갈래의 경로별 합을 더한 값의 백분위다.
25. **실패한 걸음의 세금(§10.10의 5).** "실패하기 전까지"는 걸음 단위다. 실패한 걸음에서 지출 전에 낸 원천징수까지 그 걸음의 세금은 하나도 세지 않는다. 추적의 그 걸음 `taxKrw`도 0이다.

26~29는 현금흐름(#136)에서 정했다.

26. **금액이 0인 투자자산의 취득가(§10.6 시작).** `amountKrw`가 0이면 `costBasisKrw`가 있어도 `B_a = 0`으로 시작한다. 가진 것이 없으면 취득가도 없다(남기면 나중에 산 돈의 매도에 없던 손실이 생겨 세금이 줄어든다).
27. **배당 곱의 분모가 0(§10.14의 1).** 분배가 있는 날(`y_a[i] ≠ 0`)의 곱에 `1 + returns_a[j] = 0`인 날 `j`가 있을 때만 그 항목의 배당이 `null`이다. 분배가 없는 날의 항은 곱을 구하지 않고 0이다. 점 0의 평가액이 0이어도 같다.
28. **금액이 0인 항목의 배당과 표시(§10.14의 2).** `dividendKrw`의 `null`과 `dividendPartial`은 `investment` 항목의 종류로만 정하고 금액은 보지 않는다(금액 0인 `fixed` 항목이 ETF 항목 옆에 있으면 `true`다).
29. **`pensionStart`의 항목(§10.14의 2).** `from`이 있는 연금 소득과 모든 연금자산의 시작 걸음이 1~T이면 표시한다. 금액이 0이거나 `to`가 `from`보다 앞이어도 같다.

30~34는 시나리오와 폭락(#134)에서 정했다.

30. **`changes`에 있을 수 없는 키.** `kind`, `schemaVersion`, `asOf`, `currentAge`, `currentAgeMonths`, `endAge`, `scenarios`는 모르는 키와 같다. 고른 시나리오에서 10의 순서(인생 계획의 모든 필드와 `crash` 다음, 입력 순서)로 `invalid_plan`이고 `path`는 `scenarios[i].changes.<키>`다. `changes.housing`은 #135가 열었고 인생 계획의 `housing`과 같이 검사한다.
31. **시나리오 객체의 모르는 키**(`id`, `name`, `changes` 밖)는 고르든 고르지 않든 §10.4의 4에서 `invalid_plan`이다(`path`는 `scenarios[i].<키>`). "`changes`가 객체인지만 본다"는 `changes`의 안을 보지 않는다는 뜻이다.
32. **`scenarioIds`의 검사.** 2개를 넘으면 `options.scenarioIds`, 문자열이 아니거나 겹치면(뒤의 것) `options.scenarioIds[i]`다. `plan.scenarios`에 없는 id는 §10.4의 4 뒤, 5 앞에서 처음 것 하나를 `options.scenarioIds[i]`로 거절한다. `id`의 글자 규칙은 여기서 따로 보지 않는다.
33. **자산을 쓰지 않는 역사 구간.** `null_gap`은 환율을 보지 않지만(§10.5) 결과의 `fxChange`에는 그 구간의 월말 환율이 든다. 비어 있으면 §10.4의 7에 따라 그 시나리오의 자리에 `non_finite_result`다.
34. **폭락 걸음의 분배와 기록.** 역사 구간의 걸음은 분배 `Y`, 기록의 `material`, 그해 배당(§10.14의 2)이 모두 그 구간의 달이다. 직접 입력의 걸음은 가격 배수만 바꾸고 `Y`, `material`, `SGOV`는 뽑힌 달이다. `next12`는 폭락과 무관하다(§10.14의 1).

35~40은 주택(#135)에서 정했다.

35. **현금흐름의 보증금(§10.14).** 갱신하며 더 낸 보증금과 돌려받은 차액도 "낸 보증금"과 "돌려받은 보증금"에 든다(`housingOneOffKrw`). `incomeKrw`에는 들지 않는다.
36. **`loanEnd`의 대출(§10.14의 2).** `loan`이 있는 `own`이면 `amountKrw`가 0이어도 표시한다(29와 같이 금액을 보지 않는다). 끝나는 걸음은 `s + months`와, 다음 항목이 있으면 `s'` 가운데 이른 쪽이다. `loan`이 없으면 없다.
37. **아주 작은 이자율(§10.9의 4).** 배정밀도에서 `1 + i == 1`이면 `i = 0`의 식을 쓴다(분모가 0이 된다).
38. **`purchaseShortfallPaths`(§10.9의 2).** 실패한 걸음이 구매하는 걸음(`s ≥ 1`인 `own`의 `s`)이면 센다. 집을 사지 않았어도 그 걸음에 실패했을지는 따지지 않는다. 자기 집을 팔고 새 집을 사는 걸음도 구매하는 걸음이다. 은퇴 탐색의 후보에는 내지 않는다. 주택이 없으면 0이다.
39. **점 `t`의 순자산(§10.6).** 보증금, 집값, 잔액은 점 `t`에 사는 곳(`s ≤ t`인 마지막 항목, `stays[0]`은 `s = 0`)의 것이다. 전세·월세는 점 `t`에서 유효한 계약(갱신하는 점에서는 새 계약)의 보증금, 자기 집은 `H(t)`에서 `j = min(n, t − s)`번 낸 뒤의 잔액을 뺀 것이다. 실패한 걸음부터는 0이다.
40. **`from`의 순서(§10.4).** "엄격히 커진다"는 앞 항목의 `from`과 견준다(`stays[1]`은 견줄 것이 없다). 위반은 뒤 항목의 `from`이다.
41. **첫 항목의 `from`.** 지금 사는 곳에 `from`이 있으면 모르는 키로 맨 뒤에 보지 않고, `kind` 다음 `from`의 차례에 그 경로의 `invalid_plan`으로 거절한다. 엔진과 계산기의 작성자가 따로 같은 쪽으로 읽었고, 이 순서를 고정하는 골든은 없다.

### 10.19 한계와 가정

화면이 알려야 하는 것이다.

- 재료는 미국 자산 중심의 약 27년이다. 이보다 나쁜 환경을 만들지 못하고, 30년 넘는 경로에는 같은 달이 여러 번 나온다. 끝과 처음을 잇는 자리(2026-11 → 2000-02)는 실제로 이어진 적이 없다. 2000년대 초의 대체·합성 구간(§2)도 재료에 들어 있다.
- 데이터가 갱신되면 `N`이 바뀌어 같은 시드라도 뽑는 달이 달라진다.
- 재료 기간의 평균 수익률과 원/달러의 평균 변화가 앞으로도 되풀이된다고 가정한다(SPY는 이 기간 달러로 연 약 8.1%). 원화가 약해진 기간이면 그만큼 원화 수익률이 높게 나온다.
- 12개월 구간으로 끊어 뽑으므로 1년 넘게 이어진 하락(2000-09~2002-09)은 통째로 되풀이되지 않는다.
- 2006년 이전 `QLD`는 합성이고 낙관적일 가능성이 높다(§2).
- 거래비용, 호가 차이, 환전 비용은 없다.
- `lowered`와 `returnAdjustPct`는 `SGOV`가 아닌 ETF의 재추출한 달에만 걸린다. 현금, `fixed`, `SGOV`, 폭락으로 바꾼 달은 낮추지 않으므로 이들의 비중이 크면 낮춘 결과가 덜 나빠 보인다. 낮출 자산이 하나도 없으면 `lowered`가 `main`과 같고, 화면은 "낮출 자산이 없습니다"라고 적는다.
- `returnAdjustPct`는 연 배수에 곱한다: 연 수익률 `g`가 `(1+g)(1+δ) − 1`이 된다. 8%에서 −2는 5.84%다(−2.16%p).
- 분배금을 재투자한 뒤 팔아 쓰는 것으로 계산하므로, 배당을 그대로 쓰는 사람보다 양도세가 조금 많게 나온다.
- 세금은 양도한 달에 낸다(실제는 다음 해 5월). 첫 해의 공제는 전액 남아 있다고 본다. 금융소득종합과세, 건강보험료, 연금 납입의 세액공제와 과세 제외분, 세법 변경은 계산하지 않는다.
- 연금 인출은 입력한 세율 하나만 뺀다. 실제로는 나이에 따라 낮아지고, 한 해 1,500만원을 넘으면 16.5%가 될 수 있으며, 퇴직금을 연금으로 받는 몫은 세율이 다르다(§10.7의 7). 이 셋은 계산하지 않는다.
- 연금 안의 분배에도 같은 원천징수율을 뺀다. 보수적인 가정이다.
- `fixed`와 현금은 오르내림이 없어 위험이 작게 보인다.
- 집값의 오르내림, 대출 규제, 집을 팔 때의 세금과 중개비, 전세대출, 보증금을 못 돌려받는 경우는 없다.
- 폭락 시나리오는 "그 시점에 반드시 온다면"이라는 조건이다. 재추출한 경로에도 폭락이 이미 들어 있다.
- 경제적 자유의 25배는 미국의 30년 은퇴를 기준으로 한 어림값이라 이른 은퇴에는 낙관적이다.

### 10.20 골든

`vectors/forecast/`에 있다. 형식과 비교 규칙은 [그 README](../vectors/forecast/README.md)다. 백테스트 골든(`vectors/golden/`)의 러너가 읽지 않도록 폴더를 나눴다. 뒤의 티켓은 자기 규칙의 골든을 같은 폴더에 더한다. 작성자는 이 계약만 읽고 엔진을 보지 않는다.

골든과 별개로 `check:data`는 실제 데이터에서 독립 계산기 `scripts/verify_forecast.py`를 네이티브·WASM 엔진과 경로 단위로 맞댄다. 사례를 더하는 방법은 [전망의 독립 대조](forecast-crosscheck.md)다.

### 10.21 계좌 평가액 가져오기

전망 탭의 「계좌에서 가져오기」는 `GET /api/v1/status`와 `GET /api/v1/account`(§8.12)를 **읽기만** 한다. 누를 때 한 번 읽고, 미리보기를 확인해야 화면의 입력이 바뀐다. 바뀐 값은 보통의 편집이라 저장하기 전에는 저장되지 않는다.

1. **금액.** 게이트웨이의 `totalKrw`(보유 평가액 + 달러 매수 가능액을 게이트웨이의 환율 `fxUsdKrw`로 바꾼 값, 원화 현금 `cashKrw`는 들어 있지 않다)를 그대로 쓰고 1원 미만만 반올림(half up)한다. 앱은 더하거나 환산하지 않는다. 미리보기는 금액, `asOf`(한국 시간), `totalUsd`, `fxUsdKrw`, 달러 매수 가능액(`cashUsd`)과 원화 현금을 보인다. `status.liveOrders`가 0보다 크면 금액에서 그 주문만큼이 빠져 있을 수 있다고 알린다(결제 전 대금이 매수 가능액에 들어오는지는 확인하지 않았다).
2. **모르는 값은 0이 아니다.** `asOf`가 null(아직 한 번도 읽지 않음)이거나, 수량이 있는 종목의 가격이 0이거나, 환율이 0이거나, 달러 쪽에 돈이 있는데 `totalKrw`가 0이면 금액을 내지 않는다. 1e13원(§10.4)을 넘어도 같다. 보유도 현금도 없는 계좌의 0은 0이다. 국내 종목이 있어도 금액을 낸다. 게이트웨이가 원화 시세를 달러로 바꿔 더하기 때문이다(§8.3, §8.12). 비중은 4의 규칙대로다.
3. **들어가는 곳.** `investment` 항목 하나의 `amountKrw`다. 여럿이면 고르고(기본 첫 항목), 없으면 새로 만든다. 연금, 현금, 취득가(`costBasisKrw`), 다른 투자자산은 바꾸지 않는다. 취득가는 계좌에서 받지 못한다고 알리고, 그 칸은 세금 계산을 켜고 고정 수익률이 아닐 때 나온다는 것과 매수 가능액의 원화 값도 취득가에 더해야 한다는 것(빠뜨리면 §10.7의 3에서 그만큼이 차익이다)을 적는다. 고정 수익률이거나 금액 0이라 쓰지 않던 취득가 합이 이 가져오기로 쓰이게 되면 그것도 적는다. 투자자산을 새로 만들면 남는 돈이 그 항목으로 간다고 적는다. 인생 계획의 금액 기준 달(`asOf`, 없으면 이번 달)이 계좌를 읽은 달과 다르면 알린다.
4. **비중(선택, 기본 꺼짐).** 수량이 있는 모든 종목의 심볼이 데이터셋 자산의 ticker일 때만 고를 수 있다(심볼 맞춤은 id와 ticker가 모두 같은 자산이 먼저다. 민감도 계열이 ticker를 함께 쓴다). 아니면 없는 종목을 알리고 금액만 가져온다. 비중은 같은 관측의 `valueUsd` 비율이고(달러 매수 가능액은 빠진다), µ달러 정수로 계산해 0.01% 단위의 최대 나머지 방식으로 나눈다(`|합 − 100| ≤ 1e-9`). 0.01%가 안 되는 종목은 빼고 이름을 알린다. 굴리는 방식은 `portfolio`가 되고, 그 항목에 복사해 둔 리밸런싱 규칙은 남기며(없으면 `none`) `bounds`는 버린다. 켜면 확인 전에 바뀌는 것을 모두 보인다: 지금의 방식(고정 수익률과 그 값, 대체 ETF와 그 이름, 고른 포트폴리오, 아직 안 고름)이 무엇이 되는지, 덮어쓰는 비중(다른 방식 밑에 남아 있던 것 포함), 지워지는 상하한, 남는 규칙.
5. **상태.** `account.stale`은 "오래된 값", `status.halted`는 "거래 정지", 정지한 쪽, 정지 코드로 보이고 값을 "마지막으로 읽은 값"이라고 한 번 적는다. 평가액을 모를 때도 정지는 보인다(아직 한 번도 읽지 않았으면 "오래된 값"이라고 하지 않는다). 둘 다 가져오기를 막지는 않는다.
6. **세션.** 로그인하지 않았으면 버튼이 로그인이 필요하다고 말한다. 미리보기(금액, 종목)는 세션이 끝나거나, 전망 탭을 벗어나거나, 입력이 바뀌어 채워지거나 지워지면 사라진다. 늦게 온 답은 버린다. **넣기**를 누른 값은 보통의 편집이라 §10.16의 규칙을 따른다: 저장하지 않았으면 세션이 끝나도 화면에 남는다(넣었다는 안내가 그렇게 적는다).
