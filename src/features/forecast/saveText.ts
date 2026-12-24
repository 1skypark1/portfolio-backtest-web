// What the save area says, from the save state. Only fixed sentences, the gateway's fixed words and the contract's field
// paths: nothing the owner typed or a file wrote is repeated.

import { isDirty, isSaved, type Note, type SyncState } from './planSync'

export type Tone = 'ok' | 'warning' | 'critical' | 'muted'

export interface SaveStatus {
  key: string
  tone: Tone
  text: string
}

const BUSY: Record<string, string> = {
  check: '저장된 계획을 확인하는 중입니다.',
  take: '저장된 계획을 불러오는 중입니다.',
  save: '저장하는 중입니다.',
  delete: '지우는 중입니다.',
  verify: '게이트웨이를 다시 읽어 확인하는 중입니다.',
}

export const UNSAVED_TEXT = '저장하지 않은 변경이 있습니다.'

const status = (key: string, tone: Tone, text: string): SaveStatus => ({ key, tone, text })

export function saveStatus(state: SyncState): SaveStatus {
  const { op, link, locked, other, base, pending, note } = state
  if (op) return status(`busy-${op.kind}`, 'muted', BUSY[op.kind]!)
  const unsure = pending.length > 0 ? ' 마지막 요청이 반영됐는지 확인하지 못했습니다.' : ''
  if (link === 'anon') return status('anon', 'warning', '로그인하지 않아 저장되지 않습니다. 이 화면을 닫으면 입력이 사라집니다.')
  if (link === 'expired') return status('expired', 'warning', `로그인이 끝났습니다. 저장되지 않습니다. 입력은 이 화면에 그대로 있습니다.${unsure}`)
  if (link === 'offline') return status('offline', 'warning', `게이트웨이에 연결하지 못해 저장되지 않습니다. 입력과 계산은 그대로 됩니다.${unsure}`)
  if (link === 'broken') return status('broken', 'critical', '게이트웨이의 저장 파일을 읽을 수 없어 저장하지 않습니다. Mac에서 파일을 확인하세요.')
  if (link === 'unchecked') return status('unchecked', 'muted', '저장된 계획을 아직 확인하지 않았습니다.')
  if (locked) return status(`locked-${locked.reason}`, 'critical', `${lockedText(locked.reason, locked.paths)} 덮어쓰지 않습니다.`)
  if (other) {
    if (other.text === null) return status('conflict-deleted', 'warning', '다른 기기에서 바뀌었습니다. 저장된 계획이 지워졌습니다.')
    if (base === null) return status('conflict-first', 'warning', '저장된 계획이 있습니다. 지금 입력과 다릅니다.')
    return status('conflict', 'warning', '다른 기기에서 바뀌었습니다.')
  }
  if (note?.kind === 'saveFailed') return status('save-failed', 'critical', saveFailedText(note.code))
  if (note?.kind === 'deleteFailed') return status('delete-failed', 'critical', `지우지 못했습니다${note.code ? `(${note.code})` : ''}.`)
  if (pending.length > 0) return status('unsure', 'warning', '마지막 요청이 반영됐는지 확인하지 못했습니다. 저장을 눌러 다시 저장하세요.')
  if (isSaved(state)) return status('saved', 'ok', '저장됨')
  if (isDirty(state)) return status('unsaved', 'warning', UNSAVED_TEXT)
  return status('none', 'muted', '저장한 계획이 없습니다.')
}

function saveFailedText(code: string | null): string {
  if (code === 'plan-too-large') return '계획이 너무 커서 저장하지 못했습니다(32 KiB 넘음).'
  return `저장하지 못했습니다${code ? `(${code})` : ''}.`
}

function lockedText(reason: 'not-a-plan' | 'newer' | 'unsupported', paths: readonly string[]): string {
  if (reason === 'newer') return '더 새로운 앱에서 저장한 문서입니다.'
  if (reason === 'not-a-plan') return '게이트웨이에 저장된 것이 인생 계획이 아닙니다.'
  return `저장된 계획에 이 앱이 다루지 않는 칸이 있어 열지 않습니다: ${paths.join(', ')}.`
}

/** The line under the status about what the last load or import did. */
export function noteText(note: Note | null): string | null {
  if (!note) return null
  const left = (paths: readonly string[]) => (paths.length > 0 ? ` 읽지 못해 비우거나 기본값으로 둔 칸: ${paths.join(', ')}.` : '')
  switch (note.kind) {
    case 'loaded':
      return `저장된 계획을 불러왔습니다.${left(note.paths)}`
    case 'updated':
      return `다른 기기에서 저장한 계획을 불러왔습니다.${left(note.paths)}`
    case 'imported':
      return `파일에서 가져왔습니다.${left(note.paths)}`
    case 'importRefused': {
      const why =
        note.reason === 'newer'
          ? '더 새로운 앱에서 저장한 문서라 열지 않습니다.'
          : note.reason === 'not-a-plan'
            ? '인생 계획 파일이 아닙니다.'
            : `이 앱이 다루지 않는 칸이 있어 열지 않습니다: ${note.paths.join(', ')}.`
      return `가져오지 못했습니다. ${why} 지금 입력은 그대로입니다.`
    }
    case 'deleted':
      return '게이트웨이에 저장한 계획을 지웠습니다. 이 화면의 입력은 남아 있습니다.'
    default:
      return null
  }
}

/** Whether to say "not saved yet" on a line of its own: the status above it may be about something else. */
export function showsUnsavedLine(state: SyncState): boolean {
  return isDirty(state) && saveStatus(state).key !== 'unsaved'
}
