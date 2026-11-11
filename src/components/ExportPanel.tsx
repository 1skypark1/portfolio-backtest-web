// Saving and exporting (docs/SPEC_UI.md §저장·내보내기). The three CSV files are built by src/lib/export.ts from the
// results on screen. Settings JSON, import and the share link live in ConfigTransfer and sit under the CSV files here.

import { useMemo, useState } from 'react'
import { csvBlob, buildAnnualCsv, buildDailyCsv, buildResultsCsv, downloadBlob, exportFilename, rowCount, type ExportKind } from '../lib/export'
import { plain } from '../lib/format'
import { conditionRows } from '../lib/reliability'
import { useStore } from '../state/store'
import { ConfigTransfer } from './ConfigTransfer'
import { StatusIcon } from './controls'
import { HelpTip } from './HelpTip'
import { useRun } from './RunContext'
import '../styles/reliability.css'

const FILES: readonly { kind: ExportKind; title: string; what: string; button: string }[] = [
  { kind: 'results', title: '결과 요약', what: '포트폴리오마다 한 줄: 최종 평가액, 수익률, CAGR, 변동성, MDD, 샤프, 거래 횟수, 데이터 수준 비율.', button: '결과 CSV' },
  { kind: 'annual', title: '연도별 수익률', what: '포트폴리오와 연도마다 한 줄. 전체 연도가 아닌 해는 따로 표시합니다.', button: '연도별 CSV' },
  { kind: 'daily', title: '일간 평가액', what: '거래일마다 한 줄, 포트폴리오는 열로 나란히 둡니다.', button: '일간 CSV' },
]

interface Message {
  kind: 'good' | 'critical'
  text: string
}

export function ExportPanel() {
  const { state } = useStore()
  const { view, money } = useRun()
  const [message, setMessage] = useState<Message | null>(null)
  const { results } = view
  const { settings } = state
  const actualOnly = settings.dataMode === 'actualOnly'
  const first = results[0]

  const meta = useMemo(
    () => ({
      conditions: conditionRows(settings, view.conversion, view.start, view.end).map((row) => `${row.label} ${row.value}`).join('; '),
      bounds: Object.fromEntries(state.portfolios.flatMap((p) => (p.bounds ? [[p.id, p.bounds] as const] : []))),
    }),
    [settings, view.conversion, view.start, view.end, state.portfolios],
  )

  const disabledReason = !first ? '계산된 결과가 없어 내보낼 수 없습니다. 비중과 기간을 확인하세요.' : view.held ? '비중 합이 100%가 아니라 마지막 결과는 내보내지 않습니다. 합을 맞추면 다시 열립니다.' : view.isStale ? '계산이 끝나면 내보낼 수 있습니다.' : null

  const run = (kind: ExportKind): void => {
    if (!first) return
    try {
      const text = kind === 'results' ? buildResultsCsv(results, money, meta) : kind === 'annual' ? buildAnnualCsv(results, meta) : buildDailyCsv(results, money, meta)
      const filename = exportFilename(kind, first.start, first.end, actualOnly)
      downloadBlob(csvBlob(text), filename)
      setMessage({ kind: 'good', text: `${filename}을 내보냈습니다. ${plain(rowCount(kind, results))}행, 포트폴리오 ${results.length}개.` })
    } catch (error) {
      setMessage({ kind: 'critical', text: `내보내지 못했습니다. ${error instanceof Error ? error.message : '알 수 없는 오류입니다.'}` })
    }
  }

  return (
    <section className="plate panel" aria-labelledby="export-title" data-testid="export-panel">
      <h2 className="panel__title" id="export-title">
        저장과 내보내기
      </h2>

      <div className="export-group">
        <div className="title-tip">
          <h3 className="subsection-title">결과 파일(CSV)</h3>
          <HelpTip
            title="결과 파일(CSV)"
            paragraphs={[
              `${first ? `화면에 계산된 포트폴리오 ${results.length}개를 ${money.currency === 'KRW' ? '원화' : '달러'} 기준으로 내보냅니다. ` : ''}엑셀에서 한글이 깨지지 않도록 UTF-8로 저장합니다. 파일 첫 두 줄은 데이터 수준 안내와 계산 조건이고 세 번째 줄이 표 머리글입니다. 정의되지 않은 값은 0이 아니라 빈 칸입니다.`,
              ...(actualOnly ? ['지금은 실제 ETF 데이터만 쓰는 모드여서 파일 이름 끝에 actual-only가 붙습니다.'] : []),
            ]}
          />
        </div>
        <ul className="export-list">
          {FILES.map((file) => (
            <li key={file.kind} className="export-item" data-testid={`export-${file.kind}`}>
              <div>
                <p className="export-item__name">
                  {file.title} <HelpTip title={`${file.title} 파일`} paragraphs={[file.what]} />
                </p>
              </div>
              <button type="button" className="btn" disabled={disabledReason !== null} onClick={() => run(file.kind)} data-testid={`export-${file.kind}-button`}>
                {file.button} 내보내기
              </button>
            </li>
          ))}
        </ul>
        {disabledReason ? (
          <p className="export-status" role="status" data-testid="export-disabled">
            <StatusIcon kind="warning" />
            <span>{disabledReason}</span>
          </p>
        ) : null}
        {message ? (
          <p className={message.kind === 'critical' ? 'export-status export-status--bad' : 'export-status'} role="status" data-testid="export-message">
            <StatusIcon kind={message.kind} />
            <span>{message.text}</span>
          </p>
        ) : null}
      </div>

      <div className="export-group">
        <div className="title-tip">
          <h3 className="subsection-title">설정 저장과 공유</h3>
          <HelpTip title="설정 저장과 공유" paragraphs={['포트폴리오와 조건은 이 브라우저에 자동으로 저장됩니다. 다른 곳에서 쓰려면 JSON 파일이나 공유 링크를 쓰세요. 그래프 그림은 각 그래프의 PNG 저장 버튼으로 받습니다.']} />
        </div>
        <ConfigTransfer />
      </div>
    </section>
  )
}
