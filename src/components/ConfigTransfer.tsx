// Share link and settings JSON, on top of the validation in state/config.ts.

import { useRef, useState } from 'react'
import { downloadBlob } from '../lib/export'
import { encodeShareHash, parseConfigText, serializeConfig } from '../state/config'
import { configFrom, useStore } from '../state/store'
import { StatusIcon } from './controls'
import { useRun } from './RunContext'

const MAX_IMPORT_BYTES = 2_000_000

// The name the address box shows, and the failure message names it, so the two are one string.
const SHARE_URL_LABEL = '공유 링크'

export function ConfigTransfer() {
  const { state, dispatch } = useStore()
  const { data } = useRun()
  const fileInput = useRef<HTMLInputElement>(null)
  const importSeq = useRef(0)
  const [message, setMessage] = useState<{ kind: 'good' | 'critical'; text: string } | null>(null)
  const [shareUrl, setShareUrl] = useState<string | null>(null)

  const share = async (): Promise<void> => {
    const url = `${location.origin}${location.pathname}${location.search}${encodeShareHash(configFrom(state))}`
    setShareUrl(url)
    try {
      await navigator.clipboard.writeText(url)
      setMessage({ kind: 'good', text: '공유 링크를 복사했습니다. 링크에는 포트폴리오와 조건이 들어 있고 금융 데이터는 들어 있지 않습니다.' })
    } catch {
      setMessage({ kind: 'critical', text: `클립보드에 복사하지 못했습니다. “${SHARE_URL_LABEL}” 칸의 주소를 직접 복사하세요.` })
    }
  }

  const exportJson = (): void => {
    const text = JSON.stringify(serializeConfig(configFrom(state)), null, 2)
    downloadBlob(new Blob([text], { type: 'application/json' }), 'portfolio-backtest-config.json')
    setMessage({ kind: 'good', text: '설정 JSON을 내보냈습니다.' })
  }

  const importFile = async (file: File): Promise<void> => {
    const seq = ++importSeq.current
    if (file.size > MAX_IMPORT_BYTES) {
      setMessage({ kind: 'critical', text: `${file.name}은 설정 파일로 보기에 너무 큽니다.` })
      return
    }
    let text: string
    try {
      text = await file.text()
    } catch {
      if (seq !== importSeq.current) return
      setMessage({ kind: 'critical', text: `${file.name}을 읽지 못했습니다.` })
      return
    }
    if (seq !== importSeq.current) return
    const result = parseConfigText(text, new Set(Object.keys(data.dataset.assets)))
    if (!result.ok) {
      setMessage({ kind: 'critical', text: `가져오지 않았습니다. ${result.errors.join(' ')}` })
      return
    }
    setMessage(null)
    dispatch({ type: 'importConfig', config: result.config, message: [`${file.name}의 설정을 불러왔습니다.`, ...result.warnings].join(' ') })
  }

  return (
    <div className="config-transfer" data-testid="config-transfer">
      <div className="config-transfer__buttons">
        <button type="button" className="btn" data-testid="share-link" onClick={() => void share()}>
          공유 링크 복사
        </button>
        <button type="button" className="btn" data-testid="export-config" onClick={exportJson}>
          설정 JSON 내보내기
        </button>
        <button type="button" className="btn" data-testid="import-config" onClick={() => fileInput.current?.click()}>
          설정 JSON 가져오기
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="application/json,.json"
          hidden
          data-testid="import-config-file"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) void importFile(file)
          }}
        />
      </div>
      {message ? (
        <p className="config-transfer__message" role="status">
          <StatusIcon kind={message.kind} />
          <span>{message.text}</span>
        </p>
      ) : null}
      {shareUrl ? (
        <label className="config-transfer__url-field">
          <span className="config-transfer__url-label">{SHARE_URL_LABEL}</span>
          <input className="config-transfer__url" readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} />
        </label>
      ) : null}
    </div>
  )
}
