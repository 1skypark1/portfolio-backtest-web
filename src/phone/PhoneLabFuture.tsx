// The lab's future: the forecast. On a phone this file is where the new screen goes (#162); for now it draws the forecast
// as it is. It stays mounted once opened, so what was typed is still there on the way back.

import type { ComponentProps } from 'react'
import { ForecastScreen } from '../features/forecast/ForecastScreen'
import './lab-future.css'

export function PhoneLabFuture({ phone, ...props }: ComponentProps<typeof ForecastScreen> & { phone: boolean }) {
  return <ForecastScreen {...props} />
}
