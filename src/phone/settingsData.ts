// The lab's data as the settings show it, for the settings screen of 내 메뉴 (PhoneMenu). Null while it is not read.

import { createContext } from 'react'
import type { LoadedData } from '../data/loadData'

export const SettingsData = createContext<LoadedData | null>(null)
