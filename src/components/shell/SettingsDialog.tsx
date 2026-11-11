// Settings are not a tab. They open from a small button: the rail's foot, or the display's top line on a phone.

import { useEffect, useRef } from 'react'
import type { LoadedData } from '../../data/loadData'
import { useTheme, type ThemePreference } from '../../lib/theme'
import { Segmented } from '../controls'
import { DataFreshness } from './DataFreshness'

const THEME_OPTIONS: readonly { id: ThemePreference; label: string }[] = [
  { id: 'system', label: '시스템' },
  { id: 'light', label: '라이트' },
  { id: 'dark', label: '다크' },
]

interface Props {
  open: boolean
  onClose(): void
  /** Null while the lab's data is not (or cannot be) read: the dialog still opens, without the data section. */
  data: LoadedData | null
}

export function SettingsDialog({ open, onClose, data }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const { preference, setPreference } = useTheme()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="settings"
      aria-labelledby="settings-title"
      data-testid="settings"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) onClose()
      }}
    >
      <div className="settings__in">
        <h2 className="settings__title" id="settings-title">
          설정
        </h2>
        <Segmented
          label="화면 테마"
          value={preference}
          options={THEME_OPTIONS}
          onChange={setPreference}
          testId="theme"
          help={{ title: '화면 테마', paragraphs: ['시스템을 고르면 기기의 라이트·다크 설정을 따릅니다. 결과 화면부는 어느 쪽이든 어둡게 둡니다.'] }}
        />
        {data ? (
          <div className="settings__data">
            <h3 className="subsection-title">데이터</h3>
            <DataFreshness data={data} />
          </div>
        ) : null}
        <button type="button" className="btn btn--strong settings__close" onClick={onClose}>
          닫기
        </button>
      </div>
    </dialog>
  )
}
