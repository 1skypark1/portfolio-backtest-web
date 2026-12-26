// The home tab's screens on every width. On a phone this file is where the new home goes (#158); for now it draws the
// account screens as they are. From 768 it must keep drawing `AccountScreen` itself, so the screen is not built again
// when the address moves between the account tabs.

import { AccountScreen } from '../features/account/AccountScreen'
import type { AccountTabId } from '../router/tabs'
import { PhoneMenu } from './PhoneMenu'
import './home.css'

export function PhoneHome({ tab, onOpenTab, phone }: { tab: AccountTabId; onOpenTab(tab: AccountTabId): void; phone: boolean }) {
  if (phone && tab === 'log') return <PhoneMenu onOpenTab={onOpenTab} />
  return <AccountScreen tab={tab} onOpenTab={onOpenTab} />
}
