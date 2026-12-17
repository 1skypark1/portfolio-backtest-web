# 실계좌 리밸런싱 로드맵

상태: 확정(2026-11-04), M0, D, M1, M2 완료(2026-11-05). M4a, M4b, M3도 병합했고 M5도 완료했다([결과](m5/results.md)).

## 시작 순서

1. **웹앱 세션 착지: 완료(`12f35a0`).** UI 코드를 커밋했고, 리뷰 지적 48건(치명 3, 주요 19, 경미 26)과 엔진 감사 지적을 [리뷰 기록](ui-review-2026-11.md)에 옮겼다. 레이아웃 지적은 M4, 엔진 감사 지적은 M1에서 다룬다.
2. **새 세션 시작.** 지휘 세션은 Opus high로 연다. 아래 문구로 시작한다.

```
docs/ROADMAP.md의 M0를 진행해줘. AGENTS.md, docs/progress.md, docs/ROADMAP.md를 먼저 읽고 "시작 순서"와 "M0 실행 메모"를 따라. 소유자는 rustup 설치와 AGENTS.md 권한 변경을 승인했어(2026-11-04).
```

## M0 실행 메모

2026-11-04에 확인한 내용이다. 파일 묶음별로 작성자 하나씩 나눈다.

| 조각 | 범위 | 위치와 담당 |
|---|---|---|
| 규칙·Rust·CI | `AGENTS.md` 권한, `CONTRACT.md` §1, `process.md`(F4, F5 반영), `rust-toolchain.toml`, 최상위 `Cargo.toml`, `crates/pbl-core` 뼈대, `.gitignore`의 `target/`, `package.json`의 `check`, `.github/workflows/ci.yml`(현재 Rust 단계 없음) | 지휘 세션 또는 Sonnet high |
| 기준선 | `pipeline/validation.py:1087-1095`의 조용한 재생성 두 곳 제거, 명시 플래그(제안 `--init-baseline`, 소유자 전용으로 `AGENTS.md`와 `.claude/settings.json` deny에 추가), `scripts/update_data.py`, 첫 빌드를 만드는 테스트(`tests/conftest.py`의 `run_update` 호출 경로), `CONTRACT.md` §7 | Sonnet high, 워크트리. 병합과 `check:data`는 원본 체크아웃, 검토는 `data-auditor` |
| D | 레퍼런스 보드, 화면 구조, 시안 2안. `docs/design/`에만 쓴다 | Opus high, 같은 체크아웃 |

- Rust는 설치되어 있지 않다(`cargo`, `rustc` 없음). 표준 설치는 셸 프로필에 PATH를 더한다.
- 디자인 레퍼런스는 공개 페이지만 쓴다. Refero와 Page Flows의 로그인 뒤 상세는 보지 않고, 소유자에게 로그인을 요청하지 않는다.

## 목표

1. 웹 UI에서 비중과 종목을 시뮬레이션해 고른다.
2. 고른 포트폴리오를 토스증권 계좌로 장기 보유한다.
3. 종목별 상하한 도달이나 정해진 주기에 리밸런싱한다. 추가 자금이 생기면 무엇을 얼마나 살지 자동으로 계산한다.
4. 소유자가 폰에서 승인하면 주문이 자동으로 나간다.
5. 외부에서 Tailscale로 앱 전체를 본다.
6. 폰, iPad, 모니터에서 세련되게 보인다.

앱은 계산 도구다. 어떤 비율이 좋은지 추천하지 않고, 과거 시뮬레이션 결과와 그 한계를 보여 준다.

## 소유자 결정

| 항목 | 결정 | 계획에 미치는 영향 |
|---|---|---|
| 승인 위치 | 처음부터 폰 | 상시 서비스, Tailscale, 패스키가 첫 주문 전에 필요하다 |
| 외부 보기 | Sites 없이 Tailscale만 | 계좌 정보와 일간 시계열이 소유자 기기 밖의 호스팅에 저장되지 않는다. 실험실까지 폰에서 쓸 수 있다 |
| 실행 장비 | 이 Mac | 키가 집 밖으로 나가지 않는다. IP가 바뀌면 주문이 멈추고 소유자가 다시 등록한다 |
| 재작성 범위 | 실계좌와 엔진만 Rust | Python 파이프라인과 React UI는 유지한다. 전면 재작성은 하지 않는다 |
| 백업과 레퍼런스 | 외장 디스크 백업 없음, 레퍼런스는 공개 페이지만 | 기준선과 장부는 이 Mac이 유일한 사본으로 남는다. 소유자가 이 위험을 알고 정했다 |
| 화면 시안 | A 계산기(2026-11-04) | 어두운 화면부 고정과 패널 전환으로 M4를 만든다. [M4로 넘길 항목](design/README.md#m4-브리프에-넘길-항목)을 따른다 |
| M0 승인 | rustup 설치와 `AGENTS.md` 권한 변경 승인 | 다른 승인 항목(Tailscale 계정, 키 등록 등)은 각 단계에서 소유자가 직접 처리한다 |

## 조사로 확정된 제약

| 대상 | 사실 | 계획에 미치는 영향 |
|---|---|---|
| 토스 인증 | 허용 IP 등록 필수, 고정 IP 필요 | Mac 회선을 등록한다. `403 ip-not-allowed`면 정지하고 알린다. 이 Mac은 Tailscale 출구 노드를 쓰지 않는다 |
| 토스 토큰 | 클라이언트당 1개, 재발급하면 이전 토큰 즉시 무효, 응답에 `expires_in`이 있다 | 상시 서비스 한 곳만 발급한다. 만료 전에 미리 다시 받는 것만 허용하고, 401에는 다시 받지 않는다(`CONTRACT.md` §8.2) |
| 토스 환경 | 모의 환경을 문서에서 찾지 못함, client id 예시가 `tsck_live_` | 가짜 서버, 섀도, 소유자 소액 파일럿 순으로 검증 |
| 토스 환전 | 환전 API 없음, 달러 부족 시 `422 insufficient-buying-power` | 필요한 달러를 먼저 알리고 소유자가 앱에서 환전 |
| 토스 주문 | `clientOrderId` 멱등은 10분이고 생성 응답에만 나온다(목록·상세에 없음), 정정·취소하면 새 `orderId` | 자동 재전송은 같은 ID로든 새 ID로든 어떤 경우에도 없다(`CONTRACT.md` §8.7 O5), 정정은 v1에서 제외 |
| 토스 주문 형식 | 금액·소수 주문은 시장가 전용이고 정규장 마감 1시간 전까지, LOC(`CLS`)는 지정가 | v1은 정수 주 LIMIT·LOC |
| 토스 기록 | 체결은 주문당 평균 1행, 배당은 `GET /transactions`의 `DIVIDEND`로만 나온다 | 세금 로트 대사 불가, 연간 추정만 |
| 토스 약관 | 본인 매매 목적 한정, 제3자 배포 금지 | 개인 사용에 한정하고 시세 원본을 내보내지 않는다 |
| Tailscale | Serve는 tailnet 전용, Funnel은 공개 | Serve만 쓰고 Funnel은 금지한다 |
| Tailscale HTTPS | 켜면 장비 이름과 tailnet 이름이 공개 인증서 로그에 남는다 | 이름에 개인정보나 계좌 정보를 넣지 않는다 |
| iOS 웹앱 | 푸시는 홈 화면 앱(16.4 이상)에서 동작, Safari와 쿠키·저장소가 분리 | 홈 화면 앱 기준으로 패스키와 세션을 실측한다 |
| 레퍼런스 | Screenlane은 Page Flows로 이동, Refero·Page Flows 상세는 로그인 필요 | 소유자 결정으로 공개 페이지만 참고해 레퍼런스 보드 작성 |

ChatGPT Sites는 소유자 결정으로 제외했다. 약관 §2.5(e)가 금융 거래를 시작·실행·지원하는 사이트를 금지하므로 승인을 둘 수 없었고, §2.3(b)의 콘텐츠 권리 보증은 CONTRACT §6의 데이터 권리 미확인과 맞지 않았다.

## Rust 배치

조사 결과, 빅테크의 공통점은 "전부 Rust"가 아니다.

| 사례 | Rust인 부분 | 그대로인 부분 | 재작성 이유 |
|---|---|---|---|
| OpenAI Codex | 에이전트 하네스 전체 | npm은 얇은 설치 래퍼, 확장은 프로토콜로 TS·Python 허용 | Node 의존 제거, 샌드박스, GC 없음 |
| Claude Code | 런타임 Bun이 Zig에서 Rust로 이식 | 앱 계층은 그 이식 대상이 아니다 | 메모리 버그. 기존 TS 테스트를 적합성 기준으로 사용 |
| Android | 새 코드만 Rust | Java·Kotlin, 기존 C/C++ | 메모리 안전성 |
| Figma | 멀티플레이어 핵심만 | 네트워킹은 Node, 에디터는 C++ WASM | 성능 |
| Polars, uv | 코어 | Python 표면 | 속도 |

전면 재작성 사례에도 구체적인 이유가 있었고, Bun은 기존 테스트를 기준으로 삼았다. 이 프로젝트의 결정:

| 계층 | 규모 | 결정 | 이유 |
|---|---|---|---|
| 실계좌 전체: `pbl-core`(백테스트와 공유), `pbl-account`, `pbl-ledger`, `pbl-toss`, `pbl-toss-fake`, `pbl-notify`, `pbl-gateway`, `pbl` | 신규 | Rust로 새로 작성 | 새 코드, 손실 민감, 단일 바이너리 |
| 백테스트 엔진: `pbl-engine`, `pbl-wasm` | TS 1,971줄 | Rust로 새로 작성(M2) | 백테스트와 실계좌가 같은 규칙 코드를 쓴다. M3에서 어차피 크게 고친다. 대조 케이스(M2 뒤 288건)가 기준이다 |
| 데이터 파이프라인 | Python 3,521줄, 테스트 4,094줄 | 유지 | 하루 한 번 도는 배치라 병목이 아니다. 여러 차례 감사를 다시 받아야 하고, 이력 기준선 백업도 아직 없다 |
| UI | TS 9,795줄, CSS 2,596줄 | React 유지, 화면 구조는 새로 설계 | ECharts와 React 생태계를 버릴 이유가 없다. 근거 사례에도 없다 |

**반대 의견:** 독립 planner는 엔진 이식에 반대했다. 같은 계약을 읽은 세 번째 구현은 같은 오류를 물려받기 쉽고 성능 병목도 실측되지 않았다는 이유다. 그래서 M1에서 독립 검증을 먼저 강화하고, 이식 동안 TS 엔진을 기준으로 대조한다. 규칙 코드를 하나로 합치는 이득이 더 크다고 보고 소유자가 이 안을 골랐다.

## 내가 찾은 추가 포인트

1. **상하한을 엔진이 아직 표현하지 못한다.** 밴드는 전 종목 공통 값 하나다(`docs/CONTRACT.md` §4). 종목별 상하한은 시뮬레이션할 수 없다. → M3
2. **추가 자금 매수를 검증할 수 없다.** 납입은 목표 비중대로만 산다(`crates/pbl-engine/src/simulate.rs`의 납입 처리. M2 전에는 TS `simulate.ts`). 부족한 종목부터 사서 매도와 세금을 줄이는 방식이 앱의 핵심인데 백테스트에 없다. → M3
3. **"최적 비율"은 과최적화되기 쉽다.** 한 번뿐인 역사에 맞춘 결과이고, QLD 합성 구간은 실제보다 낙관적이라고 측정되었다. 탐색은 최고안 하나를 내지 않고 표본 외 결과, `actualOnly` 결과, 합성 QLD를 뺐을 때의 순위 변화를 함께 보여 준다. → M4
4. **세금이 리밸런싱 비교를 바꿀 수 있다.** 엔진은 매도 즉시 과세, 공제 없음, 손익 상계 없음, 분배금 비과세로 단순화했다. 해외주식은 연 250만원 공제 뒤 22%이고 연간 통산하며, 미국 분배금은 원천징수가 있다. 한국 세제 옵션과 연간 추정치를 넣는다. 세무사 확인 전에는 FIFO와 이동평균을 나란히 "추정"으로 표시한다. → M3, M6
5. **달러가 병목이다.** API로 환전할 수 없어 흐름이 "필요 달러 안내 → 소유자 환전 → 재검증 → 승인"이 된다. → M6
6. **실제 체결은 백테스트와 다르다.** 엔진은 종가 체결을 가정한다. LOC가 가장 가깝지만, 매도와 매수를 모두 LOC로 내면 매도 대금으로 매수하는 순서를 보장할 수 없다. 달러가 충분한 계획만 같은 날 처리하고, 부족하면 매도 대금을 쓸 수 있을 때까지 나눠 실행한다. 실제 체결가와 가정의 차이를 기록해 비용 가정을 보정한다. → M6, M7
7. **키와 에이전트가 같은 Mac에 있게 된다.** 이 Mac에서 에이전트가 돈다. 키는 별도 macOS 사용자의 Keychain에 두어 개발 계정에서 읽거나 주문할 수 없게 한다. → M6
8. **QLD는 주문이 거부될 수 있다.** 레버리지 ETF는 사전 요건이 없으면 `prerequisite-required`로 거부된다. 매도만 체결되고 매수가 막히는 사고를 막기 위해, 앱에서 수동 매수가 한 번 성공한 종목만 자동 주문 허용 목록에 넣는다. → M7
9. **기록이 이 Mac에만 있다.** 외장 디스크 백업은 과하다는 소유자 결정으로 하지 않는다. 대신 기준선이 없으면 조용히 넘어가지 않고 실패하게 했다(M0 완료, `CONTRACT.md` §7).
10. **하락장의 충동 변경을 막는다.** 목표 비중 변경에 대기 시간(제안 72시간)을 둔다. 장기투자 규칙을 지키기 위한 장치이며 소유자가 끌 수 있다. → M6

## 구조

```
폰 · iPad · 모니터
   │  Tailscale Serve (HTTPS, tailnet 전용)
   ▼
Mac, 별도 macOS 사용자
   ├─ pbl-gateway: 앱과 읽기 API 제공, 승인 검증, 일일 점검, 주문 실행, 토큰 보유
   ├─ 장부(SQLite, 저장소 밖)와 Keychain 키
   └─ 토스 Open API (등록된 회선)

Python 파이프라인 → dataset.json → pbl-wasm(브라우저 Worker에서 백테스트)
```

## 마일스톤

| # | 범위 | 완료 조건 | 구현 / 검토 |
|---|---|---|---|
| M0 | 기준선 소실 시 실패 전환, AGENTS 권한, CONTRACT 선행 개정, Rust 도구와 CI | 기준선 없으면 명시 플래그 없이 실패, `check`에 cargo 포함 | Sonnet high / Fable high |
| D | 레퍼런스 보드, 화면 구조, 시안 2안 | 소유자가 한 안을 선택, M4 브리프에 반영 | Opus high / 소유자 |
| M1 (완료 2026-11-05) | 언어 독립 테스트 벡터: 손계산 골든, 불변식, 실패 이유 대조 | 일부러 넣은 돈 회계 버그를 새 테스트가 잡음, 기존 252건의 탐지 여부 기록, 두 게이트 통과 | Sonnet high / Fable high |
| M2 (완료 2026-11-05) | `pbl-engine`을 계약에서 새로 작성, `pbl-wasm`과 Worker로 UI 교체, TS 엔진 제거 | 대조 288건(252건 + 늘어난 케이스)과 M1 벡터 차이 0, `check:data` 통과, 입력 지연 실측([progress](progress.md)), 기존 완료 흐름 E2E 통과 | 구현 Sonnet high / Fable high |
| M3 | 종목별 상하한, 부족분 우선 납입, 한국 세제 옵션. Python 대조도 독립적으로 추가. **완료·병합(2026-11-05): [M3 설계](m3/README.md), [변이 결과](m3-mutation-results.md)** | 기존 옵션 결과 불변, 새 규칙 대조 차이 0, 세금 "추정" 표시 | 설계 Opus xhigh, 구현 Sonnet high / Fable high |
| M4 | 탐색, walk-forward, 내비게이션, 태블릿 레이아웃, 홈 화면 앱. **M4a(엔진과 무관한 절반: 내비게이션, 반응형, 홈 화면 앱, 레이아웃 지적)는 구현·병합했다. 탐색·walk-forward(M4b)는 구현·병합했다(2026-11-05)** | 지정 폭에서 가로 넘침 0, 신뢰도와 `actualOnly` 병기, 탐색 시간 실측 기록 | Sonnet high / Opus high |
| M5 | 소유자 실행: 토스 신청·허용 IP·읽기 호출, Tailscale Serve, iPhone 패스키·푸시 실측 | 잔고 조회 성공, 폰에서 패스키 등록·인증과 푸시 수신 확인, 미확인 항목의 답 기록 | Sonnet medium / Opus high |
| M6 | `pbl-core`, `pbl-toss`와 가짜 서버, `pbl-gateway`(읽기 전용), 장부, 알림, 섀도, 홈·리밸런스·기록 화면 | 섀도 2주 오류 0, 폰에서 앱 전체 확인, 앱에서 계획대로 수동 실행 2건 대사 일치 | Sonnet high / Opus high + Fable high |
| M7 | 폰 승인과 자동 주문 | 장애 주입 전부 통과, 패스키 없는 승인 거부, 소유자 실행 소액 파일럿 대사 차이 0, `/security-review` 통과 | 설계 Opus xhigh, 구현 Sonnet high / Opus high + Fable high |

**병렬:** M0와 D, M1과 M5, M4(`src/`)와 M6(`crates/`의 계좌 쪽). M2·M3과 M6은 엔진 크레이트와 계좌 크레이트로 나누고, 공유 규칙은 한 세션만 고친다. `package.json`과 최상위 `Cargo.toml`도 한 세션만 고친다. M1·M2는 웹앱 세션이 멈춘 뒤 원본 체크아웃에서 한다(F3).

## 주문 안전장치

주문 경로의 본체는 재시작을 넘어 살아남는 영속 상태 기계다.

```
계획 → 패스키 승인 → 사전 점검 → 의도 기록(fsync) → 전송 → 체결 또는 UNKNOWN → 대사 → 완료 또는 정지
```

| 위험 | 가드 | 테스트 |
|---|---|---|
| 중복 주문 | 전송 전 기록, 타임아웃은 UNKNOWN, 자동 재전송 없음 | 전송 전·후, 응답 유실 지점에서 kill한 뒤 주문 1건 |
| 수량 오류 | 승인을 잔고·시세·목표 해시에 묶고 만료(제안 15분), 종목 허용 목록, 주문·회전율 상한 | proptest(매도 ≤ 보유, 이탈 감소), 분할일 픽스처 |
| 매도만 체결 | 시작 전 달러와 사전 요건 점검, 실패 시 전체 정지 | 매수 422와 부분 체결에서 재시도 0 |
| 폰 분실·탈취 | 승인마다 패스키 생체 인증, Mac에서 패스키 폐기와 Tailscale 기기 제거. 정지는 폰에서 가능하고 재개는 Mac에서만 | 폐기한 패스키와 지난 승인의 재사용 거부 |
| 원격 노출 | 서비스는 127.0.0.1에만 열고 Tailscale Serve만 사용, Funnel 금지 | 공개 경로로 접속 실패, Serve 설정 점검 |
| 알림 내용 유출 | 푸시에는 금액 없이 "검토할 계획이 있습니다"만 | 푸시 내용 필드 화이트리스트 테스트 |
| 키 노출 | 별도 macOS 사용자, Keychain, 태그 빌드, 무장 파일 | 개발 계정에서 키 읽기와 주문 실패 |
| 토큰 충돌 | 전역 잠금, 401이면 정지 후 대사 | 동시 실행에서 발급 1회 |
| 장부 훼손 | 추가 전용 해시 체인, 브로커 우선, 불일치 시 차단 | 변조 탐지 |
| 오래된 데이터 | 시세 경과 시간, 장 캘린더, 미체결 주문 확인 | 휴장일과 지연 시세 픽스처 |

**에이전트 경계:** 에이전트는 실주문을 호출하지 않고 키를 다루지 않으며 소유자 대신 로그인하지 않는다. 실거래 파일럿과 키 등록은 소유자가 직접 실행한다. 게이트와 릴리스 전 확인에서는 주문 기능을 빌드하지 않는다.

v1에서 뺀 것: 주문 정정, 소수·금액 주문, 세금 로트별 대사.

## UI 방향

정보 구조: 홈 / 리밸런스 / 실험실 / 기록. M4는 실험실과 틀만 만들고, 나머지 탭은 M6에서 데이터가 생길 때 연다.

| 폭 | 내비게이션 | 본문 |
|---|---|---|
| 768 미만(폰) | 하단 탭 | 1단 |
| 768–1023(iPad 세로) | 아이콘 레일 | 1단, 차트는 폭이 되면 2열 |
| 1024–1439(iPad 가로, 작은 모니터) | 아이콘 레일 | 2단 |
| 1440 이상 | 사이드바 | 최대폭 제한 |

현재는 768–1180에서 1단으로 접히기만 한다. iPad Split View 때문에 컨테이너 쿼리를 쓰고, 터치 대상 44px, 호버 대신 탭 툴팁, safe-area를 지킨다. 레이아웃 단언 검증 폭은 390, 820, 1180, 1440과 Split View다.

공개 페이지에서 읽은 패턴:

- 첫 화면은 큰 숫자 하나와 차트(Wealthfront)
- 리밸런스 검토는 현재 → 변경 후 목록과 비용 분해(Composer), 변화 표시와 승인·거절(Copilot Money)
- 목표 비중을 중심에 둔 구성 표시(M1)
- 할 일이 없으면 "이번 달은 할 일 없음"으로 차분하게(Kubera)

피할 것: 첫 화면의 다단 표, 10개 넘는 메뉴, 경쟁하는 패널, 변화 표시로 충분한 곳의 원시 표.

등락 색은 한국 관례(상승 빨강, 하락 파랑)를 기본으로 하고 부호를 함께 쓴다. 숫자는 고정폭 숫자(tabular numerals)다.

## 선행 변경

- **AGENTS.md(M0 완료):** 실주문, 키, 무장, 대리 로그인을 에이전트가 하지 않는 일로 추가. 계좌·장부 데이터의 커밋과 외부 전송을 승인 항목에 추가. 소유자 tailnet 기기로의 전달은 외부 전송으로 보지 않는다고 명시. 게이트에 cargo 추가.
- **CONTRACT.md(코드보다 먼저):** §1 `crates/`, 엔진 위치, E2E 경로는 M0에서 고쳤다. §4 밴드·납입·세금은 M3이나 M6 중 먼저 시작하는 쪽의 코드보다 먼저 고친다(`pbl-core`를 공유한다). §8 계획·승인·주문 상태·대사는 M6 코드보다 먼저 M6 S0a에서 기록했다.
- **게이트:** 무비밀 유지. `rust-toolchain.toml`, cargo test·clippy·deny, 비밀 스캔은 M0에서, 합성 픽스처 Playwright와 wasm 빌드는 M2에서 CI에 넣었다. CI는 2026-12-01에 없앴다가(F19, F57) 2026-12-17 공개 전환과 함께 다시 병합 판정이 됐다([ci.md](harness/ci.md), #85). 릴리스 전 확인은 `ops/release-check.sh`가 한다.
- **주문 기능 빌드 금지:** 지금은 문서 규칙뿐이다(`CONTRACT.md`). 크레이트 하나가 기능을 켜면 feature unification으로 `--workspace` 빌드에 함께 들어가므로, 주문 코드가 처음 생길 때 워크스페이스 분리나 `cargo tree -e features` 검사로 강제한다.
- **WASM:** `wasm-bindgen` CLI를 직접 쓰고 단일 스레드 Worker로 시작한다. `wasm-pack`은 유지 상태가 불확실하고, `wasm-bindgen-rayon`은 nightly와 COOP/COEP가 필요하다.

## 소유자가 직접 할 일

- 토스증권 WTS에서 Open API 신청, 키 발급, 허용 IP 등록(M5)
- Tailscale 가입, Mac·iPhone·iPad 설치(M5)
- Mac에 별도 macOS 사용자 생성, 정전 후 자동 시작 켜기(M6)
- 키 등록과 실거래 파일럿(M6, M7)
- QLD를 쓴다면 토스 앱의 사전 절차(M7 전)

## 아직 모르는 것

M5에서 답한 항목은 [M5 결과](m5/results.md#아직-모르는-것의-답)에 있다. 아래는 M5 전에 적은 내용이다.

- 토스(M5에서 화면으로 확인): 개인 신청 자격과 승인 절차, 허용 IP 최대 개수와 반영 시간. 공개 문서에 없다. 상세와 근거는 [M5 조사](m5/research.md)
- 토스(M7 소액 파일럿으로만 확인): 매도 대금 재사용 시점, LOC 접수 마감, 정수 주 미국 확장 시간 주문, UNKNOWN 주문 복구. `clientOrderId`는 조회 경로에도 목록·상세 응답에도 없어(원문과 M5로 확인) `orders` 목록을 기간·종목으로 읽고 종목, 방향, 수량, 가격, 시각으로 맞춰 보는 방식을 검증한다(`CONTRACT.md` §8.7 U2). QLD 사전 요건은 `prerequisite-required` 422이고 Open API로 해소할 수 없으며, 절차의 범위는 앱 화면에서 M5에 본다
- Tailscale·iOS: Personal 요금제의 Serve·HTTPS는 문서에 제한 언급이 없고 공식 확정 문구도 없어 M5에서 관리 콘솔로 확인한다. 푸시는 Apple 자료로 홈 화면 앱(16.4 이상)에서 가능함을 확인했다. 홈 화면 앱의 패스키는 공식 확정 문구가 없고 포럼 보고가 있어 M5에서 실측하며, 안 되면 Safari 승인 화면으로 대체한다. 기기 이름(도메인)을 확정한 뒤에 패스키를 등록해야 한다
- 세금: 이동평균법 기본, 선입선출 참고 열, 거래일 환율, 매도일 증분 납부로 정했다([결정](decisions.md)). 근거는 대부분 2차 자료라 앱은 "추정"으로만 표시한다
- 가정용 회선 IP 안정성
- 에이전트가 장부 내용을 읽는 것은 외부 전송으로 보기로 했다(D1, [결정](decisions.md)). 장부 경로 deny는 M6 S0a에서 넣었다

## 출처

- 토스증권: [Open API 개요](https://openapi.tossinvest.com/openapi-docs/overview.md), [FAQ](https://openapi.tossinvest.com/openapi-docs/faq.md), [API 레퍼런스](https://openapi.tossinvest.com/openapi-docs/latest/api-reference/README.md), [OpenAPI 명세](https://openapi.tossinvest.com/openapi-docs/latest/openapi.json)
- ChatGPT Sites: [약관](https://openai.com/ko-KR/policies/chatgpt-sites-terms/), [문서](https://learn.chatgpt.com/docs/sites)
- Tailscale: [Serve](https://tailscale.com/docs/reference/tailscale-cli/serve), [Funnel](https://tailscale.com/docs/features/tailscale-funnel), [HTTPS 인증서](https://tailscale.com/docs/how-to/set-up-https-certificates)
- iOS 웹앱: [What's new in web apps, WWDC23](https://developer.apple.com/videos/play/wwdc2023/10120/), [Meet passkeys, WWDC22](https://developer.apple.com/videos/play/wwdc2022/10092/), [패스키 포럼](https://developer.apple.com/forums/tags/passkeys-in-icloud-keychain?page=2)
- Rust: [Codex 재작성 공지](https://github.com/openai/codex/discussions/1174), [Bun 인수](https://www.anthropic.com/news/anthropic-acquires-bun-as-claude-code-reaches-usd1b-milestone), [Simon Willison의 Bun 기록](https://simonwillison.net/tags/jarred-sumner/), [Android의 Rust](https://blog.google/security/rust-in-android-move-fast-fix-things/), [Figma의 Rust](https://www.figma.com/blog/rust-in-production-at-figma/), [Polars](https://github.com/pola-rs/polars), [uv](https://github.com/astral-sh/uv), [rustwasm 조직 종료](https://blog.rust-lang.org/inside-rust/2025/07/21/sunsetting-the-rustwasm-github-org/), [wasm-bindgen-rayon](https://github.com/RReverser/wasm-bindgen-rayon)
- 세금(2차 자료): [양도세 공제와 신고](https://wikidocs.net/blog/@TaxSave/26706/), [환율 기준](https://www.watax.kr/transfer-tax/overseas-stock-currency-acquisition-cost)
- 레버리지 ETF(언론): [해외 레버리지 예탁금](https://www.heraldk.com/article/2026051918101764619), [기본예탁금 상향](https://news.mtn.co.kr/news-detail/2026071616232262750)
- 디자인: [Page Flows 금융](https://pageflows.com/web/products/finance/), [Refero](https://refero.design), [Wealthfront](https://www.wealthfront.com/), [Composer](https://www.composer.trade/), [Copilot Money](https://copilot.money/), [M1](https://m1.com/), [Kubera](https://kubera.com/)
