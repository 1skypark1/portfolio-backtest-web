import { useEffect, useState } from 'react'
import { staleGeneratedAge } from '../../data/generatedAge'
import { HelpTip } from '../HelpTip'
import { StatusIcon } from '../controls'

export interface DataUpdate {
  reload(): Promise<void>
  reloading: boolean
}

export function StaleDataWarning({ generatedAt }: { generatedAt: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const readClock = (): void => setNow(Date.now())
    const timer = window.setInterval(readClock, 60_000)
    document.addEventListener('visibilitychange', readClock)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', readClock)
    }
  }, [])
  const days = staleGeneratedAge(generatedAt, now)
  if (days === null) return null
  return (
    <div className="data-update" data-testid="stale-data-warning">
      <StatusIcon kind="warning" />
      <span role="status">서버 데이터가 {days}일 전 것입니다</span>
      <HelpTip title="굳은 데이터" paragraphs={['생성 시각이 3일을 넘게 지났습니다. 데이터 업데이트가 멈췄거나 새 파일이 앱에 도착하지 않았을 수 있습니다.']} />
    </div>
  )
}

export function NewDataNotice({ reload, reloading }: DataUpdate) {
  return (
    <div className="data-update" data-testid="new-data-notice">
      <span role="status">새 데이터가 있습니다.</span>
      <button type="button" className="btn btn--quiet" disabled={reloading} onClick={() => void reload()}>다시 불러오기</button>
    </div>
  )
}
