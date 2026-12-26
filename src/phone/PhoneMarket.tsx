// The market tab. On a phone this file is where the new market screen goes (#160); for now it draws the screen as it is.

import { MarketView } from '../features/market/MarketScreen'
import type { ComponentProps } from 'react'
import './market.css'

export function PhoneMarket({ state }: ComponentProps<typeof MarketView> & { phone: boolean }) {
  return <MarketView state={state} />
}
