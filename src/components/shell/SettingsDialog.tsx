// Settings are not a tab. They open from a small button: the rail's foot, or a row of 내 메뉴 on a phone, where the dialog
// is a bottom sheet.

import type { LoadedData } from '../../data/loadData'
import { useTheme, type ThemePreference } from '../../lib/theme'
import { Sheet } from '../Sheet'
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
  return (
    <Sheet open={open} onClose={onClose} title="설정" testId="settings">
      <SettingsBody data={data} />
    </Sheet>
  )
}

/** The settings themselves, also a screen of the phone's 내 메뉴. */
export function SettingsBody({ data }: { data: LoadedData | null }) {
  const { preference, setPreference } = useTheme()

  return (
    <>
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
    </>
  )
}
