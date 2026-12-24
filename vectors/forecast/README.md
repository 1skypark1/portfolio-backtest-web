# 전망 손계산 골든

[CONTRACT §10 "전망"](../../docs/CONTRACT.md)의 손계산 골든이다. 언어에 독립적이다. 엔진 러너는 `crates/pbl-engine/tests/forecast_golden.rs`다(#129). 백테스트 골든([`vectors/golden/`](../golden/README.md))과 같은 원칙을 따르되 입력과 결과의 모양이 달라 폴더를 나눴다.

- 기대값은 엔진 출력을 복사한 것이 아니다. 계약만 읽은 작성자가 엔진, UI, `scripts/`를 보지 않고 정확 산술로 유도했다. 계산기는 저장소에 넣지 않았다.
- 데이터는 몇 달짜리 합성뿐이다. 실제 시계열 값은 없다.

## 파일 형식

파일 하나가 케이스 하나이고 이름은 `<id>.json`이다. 순수 JSON이다(NaN·Infinity 없음).

| 필드 | 뜻 |
|---|---|
| `id`, `description`, `tags`, `derivation` | 백테스트 골든과 같다. `derivation`은 사람이 따라 계산해 기대값에 이를 수 있는 단계다 |
| `dataset` | CONTRACT §3 `Dataset` 전체(합성) |
| `plan` | CONTRACT §10.2 `LifePlan` 전체. 실패 케이스는 일부러 틀린 값일 수 있다 |
| `options` | CONTRACT §10.2 `ForecastOptions` |
| `expected` | `ForecastResult` 또는 `ForecastFailure`의 부분집합 |

태그의 `ticket-<번호>`는 그 규칙을 구현하는 티켓이다. 러너는 구현한 티켓의 케이스를 모두 돌린다.

## 기대값 비교

백테스트 골든의 규칙(부분집합, 배열 길이, 문자열·`null`의 정확 일치, 경고는 `code`의 집합)에서 숫자만 다르다. 숫자의 허용 오차는 CONTRACT §10.15의 표를 따르고, 표의 어느 줄인지는 필드 이름으로 고른다(§10.18의 13). `…Krw` 아래의 `p5`~`p95`와 배열 원소는 금액이다. 실패는 `status`, `reason`, `path`를 정확히 비교하고 `message`는 비교하지 않는다. 케이스별 허용 오차 필드는 없다.

`gaps`는 비교하지 않는다.

## 유도와 확인 (2026-12-24, #128)

파일 51개(성공 32, 거절 19)이고 모두 `ticket-129`다. 한 케이스는 한 효과를 격리한다. 무엇을 고정하는지는 `description`에, 푸는 과정은 `derivation`에 있다.

- **작성자:** CONTRACT §2~§4, §10과 이 파일만 읽은 새 컨텍스트의 Claude Opus 5.6 high. 유리수는 `fractions.Fraction`, 12제곱근과 제곱근은 50자리 `decimal`로 계산했다.
- **두 경로:** 계산기와, 그 계산기를 부르지 않고 `derivation`의 대수식만 푼 스크립트가 수 4,664개에서 모두 맞았다(최대 상대 차이 9e-17).
- **세 번째 계산:** 계약을 쓴 세션이 배정밀도로 따로 짠 계산기도 성공 케이스 전부와 허용 오차 안에서 맞았다.
- **민감도:** 그럴듯한 오독 17가지를 계산기에 넣으면 16가지에서 하나 이상의 파일이 달라졌다. 남은 하나(`t_R`의 `max(1, …)`를 뺌)는 #129의 범위에서 결과를 바꾸지 않는다. 추가한 8개 파일을 넣기 전의 측정이다.
- **한계:** 거절 케이스의 `reason`과 `path`는 계약을 읽고 정한 값이라 같은 작성자의 해석이다. `unsupported_field`는 티켓이 열리면 사라지는 이유라 골든이 없다(#129의 단위 시험이 맡는다).

`tests/test_forecast_vectors.py`는 파일의 형식, 합성 데이터셋의 검사 통과, `blockStarts`만 본다(결과 값은 엔진 러너가 본다). 실제 데이터 크기의 대조는 [전망의 독립 대조](../../docs/forecast-crosscheck.md)다(#130).
