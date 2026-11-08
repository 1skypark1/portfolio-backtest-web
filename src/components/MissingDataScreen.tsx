// The public build ships without data (docs/CONTRACT.md §6). This screen says so and offers the two ways forward.

import { useRef, useState } from 'react'
import { loadLocalFiles, type LoadedData } from '../data/loadData'
import { StatusIcon } from './controls'

export function MissingDataScreen({ baseUrl, problems, invalid, onLoaded }: { baseUrl: string; problems: readonly string[]; invalid: boolean; onLoaded(data: LoadedData): void }) {
  const input = useRef<HTMLInputElement>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)

  const pick = async (files: readonly File[]): Promise<void> => {
    setBusy(true)
    try {
      const result = await loadLocalFiles(files)
      if ('problems' in result) setErrors(result.problems)
      // The engine failing says nothing about the files, so it is not worded as a problem with them.
      else if ('engineError' in result) setErrors([result.engineError])
      else onLoaded(result.data)
    } catch (error) {
      // loadLocalFiles does not reject; this keeps the button from staying busy if that ever changes.
      setErrors([`파일을 여는 중에 예기치 않은 오류가 났습니다: ${error instanceof Error ? error.message : String(error)}`])
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="missing" data-testid="missing-data">
      <div className="plate missing__plate">
        <h1 className="missing__title">{invalid ? '데이터 파일을 믿을 수 없어 열지 않았습니다' : '데이터를 불러오세요'}</h1>
        {invalid ? (
          <>
            <p>
              받은 데이터 파일이 손상됐거나 검사를 통과하지 못했습니다. 잘못된 숫자를 보여 주지 않도록 결과를 만들지 않았습니다. 아래 이유를 확인하고, 데이터를 다시 만들거나 같은 실행에서 만든 <code>dataset.json</code>과 <code>manifest.json</code>을 고르세요.
            </p>
            <ul className="missing__errors" role="alert" data-testid="data-check-failures">
              {problems.map((problem) => (
                <li key={problem}>
                  <StatusIcon kind="critical" />
                  <span>{problem}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>
            이 앱에는 수익률 데이터가 들어 있지 않습니다. 시세 출처의 재배포 권리를 확인하지 못했기 때문입니다. 직접 만든 <code>dataset.json</code>과 <code>manifest.json</code>이 있으면 바로 쓸 수 있습니다.
          </p>
        )}
        <section className="missing__way">
          <h2 className="subsection-title">내 파일 선택</h2>
          <p>
            <code>scripts/update_data.py</code>가 <code>public/data</code>에 만든 두 파일을 함께 고르세요. 파일은 이 브라우저 안에서만 읽고 어디에도 보내거나 저장하지 않으므로, 새로고침하면 다시 골라야 합니다.
          </p>
          <button type="button" className="btn btn--strong" disabled={busy} data-testid="pick-data-files" onClick={() => input.current?.click()}>
            {busy ? '읽는 중입니다' : '파일 선택'}
          </button>
          <input
            ref={input}
            type="file"
            accept="application/json,.json"
            multiple
            hidden
            data-testid="data-files"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? [])
              e.currentTarget.value = ''
              if (files.length > 0) void pick(files)
            }}
          />
          {errors.length > 0 ? (
            <ul className="missing__errors" role="alert">
              {errors.map((error) => (
                <li key={error}>
                  <StatusIcon kind="critical" />
                  <span>{error}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
        <section className="missing__way">
          <h2 className="subsection-title">데이터 주소 지정</h2>
          <p>
            두 파일을 올린 주소를 빌드할 때 <code>VITE_DATA_BASE_URL</code>로 지정하세요. {invalid ? '지금 쓰는 주소는 아래와 같습니다.' : '지금은 아래 주소에서 찾아봤지만 파일을 받지 못했습니다.'}
          </p>
          <p className="missing__url">
            <code>{baseUrl}</code>
          </p>
          {!invalid && problems.length > 0 ? (
            <details className="missing__details">
              <summary>찾지 못한 이유</summary>
              <ul>
                {problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      </div>
    </section>
  )
}
