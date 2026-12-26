// How old the data is and whether its checks passed. One line, shown in the display bar and again in settings.

import type { LoadedData } from '../../data/loadData'
import { StatusIcon } from '../controls'
import { Day } from '../Day'

const DAY_MS = 86_400_000

/** Whole calendar days from a YYYY-MM-DD date to today, in UTC so the label cannot flip with the viewer's time zone. */
export function daysSince(date: string, now = Date.now()): number {
  const then = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
  return Math.max(0, Math.floor((now - then) / DAY_MS))
}

/** `dateOnly` leaves out how many days old the data is, where another line says how old the server's file is. */
export function DataFreshness({ data, dateOnly }: { data: LoadedData; dateOnly?: boolean }) {
  const { manifest } = data
  const staleSources = manifest.sources.filter((s) => s.stale)
  const checks = manifest.validation.checks?.length ?? 0
  const failed = manifest.validation.checks?.filter((c) => !c.passed).length ?? 0
  const age = daysSince(manifest.dataThrough)
  const ok = manifest.validation.passed && staleSources.length === 0
  return (
    <div className="freshness" data-testid="data-freshness">
      <StatusIcon kind={manifest.validation.passed ? (ok ? 'good' : 'warning') : 'critical'} />
      <p>
        <span className="freshness__date">
          {dateOnly ? '가격 기준일 ' : ''}
          <Day day={manifest.dataThrough} />
          {dateOnly ? '' : '까지'}
        </span>
        <span className="freshness__detail">
          {dateOnly ? '' : `${age === 0 ? '오늘' : `${age}일 전`} 기준, `}{manifest.validation.passed ? `검증 ${checks}건 통과` : `검증 ${failed}건 실패`}
          {staleSources.length > 0 ? `, 갱신 못 한 출처 ${staleSources.length}개` : ''}
          {data.origin === 'local-file' ? ', 직접 불러온 파일' : ''}
        </span>
      </p>
    </div>
  )
}
