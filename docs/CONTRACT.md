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
data/verification/*.json      발행사 공시 수익률·회계연도 분배금, 엔진 대조 케이스(git 추적). 검증 입력(§7). 단 engine_output_*.json은 생성물, gitignore
pipeline/                     Python 패키지(sources/, normalize, proxies, build_frontend, validation)
scripts/update_data.py        --full | --incremental (기본 incremental), --accept-restatement, --init-baseline(§7)
scripts/validate_data.py      검증. 실패 시 exit 1
scripts/verify_engine.py      Python 독립 계산기 ↔ Rust 엔진 대조(`pbl-engine`의 `run_cases`)(지표·금액·기간 수익률·상관계수·신뢰도). 대조 입력 `engine_cases.json`의 `mutations`는 데이터셋 사본을 양쪽이 같게 고쳐 잘못된 데이터 거절까지 대조한다
public/data/manifest.json, dataset.json  프런트엔드 데이터. 로컬 모드 전용(§6)
crates/pbl-engine/            Rust 엔진(계약 §2~§4). DOM·JS 의존 금지. `run_cases` 바이너리는 대조 케이스를 돌려 `data/verification/engine_output_rust.json`을 쓴다. M3 규칙을 쓰는 케이스(옵션에 `contributionPolicy`·`taxMode`·`taxDeductionKrw`·`dividendWithholdingPct` 키가 있거나 포트폴리오에 `bounds` 키가 있음, 값이 기본이어도 같다)의 성공 기록에는 기존 키에 더해 `rebalances`(사건마다 `date`, `trigger`, `decisionDate`, `trades`(보유 자산 순서의 배열), `cost`, `tax`, `realizedGainKrw`, `taxKrw`. korea가 아니면 마지막 둘은 null), `taxEstimate`(없으면 null), `warningCodes`(정렬한 집합)가 붙는다. 이전 케이스의 기록은 M3 키(`rebalances` 등)가 없는 채로 그대로다. 모든 성공 기록에는 M2 잔여에서 `periodPartial`(`annualReturns`·`monthlyReturns` 각각 기간 키별 참/거짓)과 `rolling`(`3y`·`5y` 각각 `dates`·`cagr`·`volatility`)이 더해졌다. 대조는 두 쪽이 모두 갖고 있을 때만 이 키를 비교한다(얼린 TS 기록에는 없다). `--full`은 결과 전체를 직렬화한 대로 `engine_output_rust_full.json`에 쓴다(호환 증거, 커밋하지 않음)
crates/pbl-wasm/              wasm-bindgen 래퍼. `npm run build:wasm`이 gitignore된 `src/wasm/pkg`를 만든다
src/engine/types.ts           엔진과 UI가 공유하는 결과 타입(엔진 코드는 없다)
src/engine-client/            UI와 엔진 사이의 이음새(Worker, `EngineApi`, wasm 어댑터)
src/                          React 앱
crates/                       Rust 워크스페이스(최상위 Cargo.toml). `pbl-core`(백테스트와 실계좌가 함께 쓰는 §4 규칙: 밴드 판정, 날짜 규칙, 거래 후 비중과 목표 금액 차이, 부족분 납입), `pbl-engine`, `pbl-wasm`이 있고, 크레이트 배치는 로드맵 "Rust 배치"를 따른다
tests/                        pytest
e2e/                          Playwright(playwright.config.ts의 testDir). 합성 픽스처로 완료 흐름과 레이아웃 스펙을 돌린다. 입력 지연 실측은 `npm run perf:e2e`
```

Python: `.venv` (`/opt/homebrew/bin/python3.12 -m venv .venv`). 의존성은 `requirements.txt`.
Rust: 버전은 `rust-toolchain.toml`에 고정한다. 의존성 정책은 `deny.toml`이고 CI에서 검사한다. CI에서는 주문 기능을 빌드하지 않는다.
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

분배 기록 정정: Yahoo 분배 기록이 발행사 공시와 다른 날은 레지스트리 시계열의 `distributionCorrections`에 `action`(`add`|`remove`), `date`, `amount`, `source`, `basis`로 적고 그 금액으로 계산한다. 원본 캐시는 Yahoo가 보낸 그대로 두고, 해당 세그먼트 `note`와 `assumptions.distributionCorrections`에 공개한다. 소스가 바뀌어 정정이 맞지 않으면(삭제 대상 금액 불일치, 근처에 다른 금액 기록) 검증이 실패한다. Yahoo가 같은 분배를 기록하면 `superseded`로 두 번 더하지 않는다.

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
11. **그 밖의 확정.** `Portfolio.rebalance`가 있으면 `options.rebalance`보다 우선한다. interval은 시작 월을 첫 해당 월로 센다. 밴드 이탈 판정의 비중 분모에 재투자 OFF 현금을 포함한다. partial의 이탈 자산 목록은 판정일 t에 정하고 금액은 실행일 비중으로 계산한다. composite는 같은 날 겹치면 전체 복원이 이기고, 그 사건은 `composite_restore`이며 겹친 월말 점검의 판정일(`decisionDate`)을 남긴다(점검이 없었으면 null). 거래일이 하나뿐인 구간은 수익률이 없어 `empty_range`로 실패한다.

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

저장소에는 일간 시계열과 원본(`data/raw`, `data/normalized`, `public/data`)을 올리지 않는다. 레지스트리·테스트·이 문서에 검토 근거로 적힌 소량의 수치(Yahoo 분배금 몇 건, 괴리 수치, 요약 통계)는 비공개 저장소에 둔다. 저장소를 공개로 바꾸기 전에 이 수치를 다시 점검한다.

## 7. 검증과 이력 보호

수익률을 틀리게 만들 수 있는 검사는 실패로 끝난다. 알려진 실제 예외는 레지스트리에 날짜별로 적어 검토 가능하게 둔다. `scripts/validate_data.py`와 업데이트가 같은 검사를 돌린다.

- 분배 기록: 연간 건수(`distributionCadence`, 예외는 `exceptions`), 정기 분배 시작(`regularDistributionsFrom`) 이후 모든 내부 간격과 마지막 분배 경과일(`maxDistributionGapDays`, `maxInteriorGapDays`, 예외는 `distributionGapExceptions`), 20일 내 같은 금액, 회계연도 분배금 합계와 공시(`data/verification/filed_distributions.json`).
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

증분과 전체의 수렴: 전체 표만 주는 소스(FRED, H.10, 금 미러, iShares, 월간 금값)는 매 실행 전 구간을 비교해 교체한다. Yahoo는 평소 꼬리 구간(`tailWindowCalendarDays`)만 받고, `fullCompareEveryDays`(7일)마다 전체 이력을 받아 저장본과 대조한다. 차이가 있으면 그 시계열을 전체 교체하고 이력 보호를 거친다. 마지막 대조일과 감지된 정정은 `assumptions.historyRefresh`에 있다.

재현성: 수익률이 close와 분배금에서 나오므로 같은 원본이면 `--full`을 반복해도 값이 같다. adjclose의 float32 잡음(최대 약 4e-6)은 수익률에 들어가지 않는다.
