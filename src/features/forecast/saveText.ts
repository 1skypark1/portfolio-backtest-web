// What the save area says, from the save state. Only fixed sentences, the gateway's fixed words and the contract's field
// paths: nothing the owner typed or a file wrote is repeated.

import { isPristine, type Refusal } from './planDocument'
import { isDirty, isSaved, isUnsure, mayReappear, type Note, type SyncState } from './planSync'

export type Tone = 'ok' | 'warning' | 'critical' | 'muted'

export interface SaveStatus {
  key: string
  tone: Tone
  text: string
}

const BUSY: Record<string, string> = {
  check: '저장된 인생 계획을 확인하는 중입니다.',
  take: '저장된 인생 계획을 불러오는 중입니다.',
  save: '저장하는 중입니다.',
  delete: '지우는 중입니다.',
  verify: 'Mac에서 다시 읽어 확인하는 중입니다.',
}

export const UNSAVED_TEXT = '저장하지 않은 변경이 있습니다.'
export const TOO_LARGE_TEXT = '인생 계획이 32 KiB를 넘어 저장할 수 없고, 내보낸 파일도 다시 가져올 수 없습니다. 항목을 줄이세요.'

/** Said instead of "deleted" or "save again" while a save that had no answer could still arrive. */
const MAY_REAPPEAR = '지금은 저장본이 보이지 않지만, 답을 못 받은 앞선 저장이 늦게 도착하면 다시 생길 수 있습니다. 잠시 뒤 다시 확인하세요.'

const SAVE_UNCONFIRMED = '저장됐는지 확인하지 못했습니다. 아직 반영되지 않았지만 요청이 늦게 도착하면 저장될 수 있습니다. 잠시 뒤 다시 확인하세요.'
const DELETE_UNCONFIRMED = '지워졌는지 확인하지 못했습니다. 저장본이 아직 남아 있지만 요청이 늦게 도착하면 지워질 수 있습니다. 잠시 뒤 다시 확인하세요.'

/** The saved plan was never read, so nothing is said of what still works with it. */
/** Nothing of what the Mac holds was ever read: not taken over, not waiting for a choice, not one that cannot be opened. */
export const planNeverRead = ({ base, other, locked }: SyncState): boolean => base === null && other === null && locked === null

export const PLAN_UNREAD_TEXT = 'Mac에 연결하지 못해 저장한 인생 계획을 읽지 못했습니다.'

const status = (key: string, tone: Tone, text: string): SaveStatus => ({ key, tone, text })

export function saveStatus(state: SyncState): SaveStatus {
  const { op, link, locked, other, base, note } = state
  if (op) return status(`busy-${op.kind}`, 'muted', BUSY[op.kind]!)
  const unsure = isUnsure(state) ? ' 마지막 요청이 반영됐는지 확인하지 못했습니다.' : ''
  if (link === 'anon') return status('anon', 'warning', '로그인하지 않아 저장되지 않습니다. 이 화면을 닫으면 입력이 사라집니다.')
  if (link === 'expired') {
    // the plan was taken off the screen and nothing has been typed since
    if (state.wipes > 0 && base === null && isPristine(state.form)) {
      return status('expired-cleared', 'warning', '로그인이 끝났습니다. 화면의 내용이 Mac에 저장한 것과 같아 화면에서 지웠습니다. 로그인하면 다시 불러옵니다.')
    }
    return status('expired', 'warning', `로그인이 끝났습니다. 저장되지 않습니다. 입력은 이 화면에 그대로 있습니다.${unsure}`)
  }
  if (link === 'offline') {
    const text = planNeverRead(state) ? `${PLAN_UNREAD_TEXT} 저장되지 않습니다.` : 'Mac에 연결하지 못해 저장되지 않습니다. 입력과 계산은 그대로 됩니다.'
    return status('offline', 'warning', `${text}${unsure}`)
  }
  if (link === 'broken') return status('broken', 'critical', 'Mac의 저장 파일을 읽을 수 없어 저장하지 않습니다. Mac에서 파일을 확인하세요.')
  if (link === 'unchecked') return status('unchecked', 'muted', '저장된 인생 계획을 아직 확인하지 않았습니다.')
  const failure = failureText(state)
  // what became of the last request is said beside a choice or a locked document too
  const also = failure ? ` ${failure}` : unsure
  if (locked) return status(`locked-${locked.reason}`, 'critical', `${refusalText('Mac에 저장된 것', locked.reason, locked.paths)} 덮어쓰지 않습니다.${also}`)
  if (other) {
    if (other.text === null) return status('conflict-deleted', 'warning', `다른 기기에서 바뀌었습니다. ${mayReappear(state) ? MAY_REAPPEAR : '저장된 인생 계획이 지워졌습니다.'}${failure ? ` ${failure}` : ''}`)
    if (base === null) return status('conflict-first', 'warning', `저장된 인생 계획이 있습니다. 지금 입력과 다릅니다.${also}`)
    return status('conflict', 'warning', `다른 기기에서 바뀌었습니다.${also}`)
  }
  if (failure) return status(note?.kind === 'saveFailed' ? 'save-failed' : 'delete-failed', 'critical', failure)
  if (mayReappear(state)) return status('may-reappear', 'warning', MAY_REAPPEAR)
  if (isUnsure(state)) return status('unsure', 'warning', '마지막 요청이 반영됐는지 확인하지 못했습니다. 저장을 눌러 다시 저장하세요.')
  if (isSaved(state)) return status('saved', 'ok', '저장됨')
  if (isDirty(state)) return status('unsaved', 'warning', UNSAVED_TEXT)
  return status('none', 'muted', '저장한 인생 계획이 없습니다.')
}

/** What is to be said of the last write, and of a delete that may still arrive; null when there is nothing. */
function failureText(state: SyncState): string | null {
  const { note } = state
  // for as long as a delete may still arrive it is said, whatever was done since: saving must not be what it suggests
  const deleting = state.pending.some((w) => w.text === null)
  // no code: the read after an unanswered write found the old version, and the write may still arrive
  if (note?.kind === 'saveFailed' && note.code === null && isUnsure(state) && !deleting) return SAVE_UNCONFIRMED
  const refused = note?.kind === 'saveFailed' ? saveFailedText(note.code) : note?.kind === 'deleteFailed' ? deleteFailedText(note.code) : null
  if (!deleting) return refused
  return note && 'code' in note && note.code !== null ? `${refused} ${DELETE_UNCONFIRMED}` : DELETE_UNCONFIRMED
}

function saveFailedText(code: string | null): string {
  if (code === 'plan-too-large') return '인생 계획이 너무 커서 저장하지 못했습니다(32 KiB 넘음).'
  return `저장하지 못했습니다${code ? `(${code})` : ''}.`
}

const deleteFailedText = (code: string | null): string => `지우지 못했습니다${code ? `(${code})` : ''}.`

/** Why a document is not opened; `subject` says which one. */
function refusalText(subject: string, reason: Refusal, paths: readonly string[]): string {
  if (reason === 'newer') return `${subject}은 더 새로운 앱에서 저장한 문서라 열지 않습니다.`
  if (reason === 'not-a-plan') return `${subject}은 인생 계획이 아닙니다.`
  if (reason === 'too-large') return `${subject}은 32 KiB(Mac이 받는 크기)를 넘어 열지 않습니다.`
  return `${subject}에 이 앱이 다루지 않는 칸이 있어 열지 않습니다: ${paths.join(', ')}.`
}

/** The line under the status about what the last load or import did. */
export function noteText(note: Note | null): string | null {
  if (!note) return null
  switch (note.kind) {
    case 'loaded':
      return '저장된 인생 계획을 불러왔습니다.'
    case 'updated':
      return '다른 기기에서 저장한 인생 계획을 불러왔습니다.'
    case 'imported':
      return '파일에서 가져왔습니다.'
    case 'importRefused':
      return `가져오지 못했습니다. ${refusalText('파일', note.reason, note.paths)} 지금 입력은 그대로입니다.`
    case 'deleted':
      return 'Mac에 저장한 인생 계획을 지웠습니다. 이 화면의 입력은 남아 있습니다.'
    case 'reappeared':
      return '지운 뒤에 답을 못 받았던 저장이 늦게 도착해 저장본이 다시 생겼습니다. 없애려면 「저장본 지우기」를 누르세요.'
    default:
      return null
  }
}

/** The line that names the cells of the plan on screen that could not be read. */
export function unreadText(paths: readonly string[]): string | null {
  return paths.length > 0 ? `읽지 못해 비우거나 기본값으로 둔 칸: ${paths.join(', ')}.` : null
}

/** Whether to say "not saved yet" on a line of its own: the status above it may be about something else. */
export function showsUnsavedLine(state: SyncState): boolean {
  return isDirty(state) && saveStatus(state).key !== 'unsaved'
}
