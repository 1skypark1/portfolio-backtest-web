import { useSyncExternalStore } from 'react'
import { readFlight, subscribeFlight, type Flight } from './flight'

/** What was asked of the gateway and is still open (flight.ts), the same for every screen. */
export const useFlight = (): Flight => useSyncExternalStore(subscribeFlight, readFlight, readFlight)
