// The lab's past: the backtest. On a phone this file is where the new screen goes (#161); for now it draws the lab as it
// is. The lab stays mounted behind other tabs and takes the share link and reports the portfolios the future screen uses.

import type { ComponentProps } from 'react'
import { LabTab } from '../components/LabTab'
import './lab-past.css'

export function PhoneLabPast({ phone, ...props }: ComponentProps<typeof LabTab> & { phone: boolean }) {
  return <LabTab {...props} />
}
