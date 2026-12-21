import { describe, expect, it } from 'vitest'
import { dayText, US_STOCKS } from './stockModel'

describe('the stocks the screen lists', () => {
  // Spelled out from CONTRACT 9.8: the list is read from the config, so comparing the two would check nothing.
  it('are the eight of the contract, in its order, ticker and company', () => {
    expect(US_STOCKS.map((s) => [s.id, s.ticker, s.company])).toEqual([
      ['AAPL', 'AAPL', 'Apple'],
      ['MSFT', 'MSFT', 'Microsoft'],
      ['NVDA', 'NVDA', 'NVIDIA'],
      ['GOOGL', 'GOOGL', 'Alphabet A'],
      ['AMZN', 'AMZN', 'Amazon'],
      ['META', 'META', 'Meta'],
      ['TSLA', 'TSLA', 'Tesla'],
      ['BRKB', 'BRK.B', 'Berkshire Hathaway B'],
    ])
  })

  it('write a date with its weekday', () => {
    expect([dayText('2026-12-18'), dayText('2026-12-21'), dayText('2025-01-05')]).toEqual(['12-18 (금)', '12-21 (월)', '01-05 (일)'])
  })
})
