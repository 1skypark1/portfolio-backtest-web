// Shown when the data could not be opened for a reason that says nothing about the data itself: the calculation engine
// did not load (or stopped while checking), or something unexpected broke. The data files are not blamed.

import { StatusIcon } from './controls'

export function UnavailableScreen({ kind, message }: { kind: 'engine' | 'unexpected'; message: string }) {
  return (
    <section className="missing" data-testid="unavailable" data-kind={kind}>
      <div className="plate missing__plate">
        <h1 className="missing__title">{kind === 'engine' ? '계산 엔진을 불러오지 못했습니다' : '데이터를 열지 못했습니다'}</h1>
        <p>{kind === 'engine' ? '데이터 파일은 그대로입니다. 계산 엔진을 준비하지 못해 결과를 만들지 않았습니다. 페이지를 새로 고쳐 주세요.' : '데이터 파일을 열다가 예기치 않은 오류가 났습니다. 페이지를 새로 고쳐 주세요.'}</p>
        <ul className="missing__errors" role="alert" data-testid="unavailable-reason">
          <li>
            <StatusIcon kind="critical" />
            <span>{message}</span>
          </li>
        </ul>
        <button type="button" className="btn btn--strong" onClick={() => window.location.reload()}>
          새로 고침
        </button>
      </div>
    </section>
  )
}
