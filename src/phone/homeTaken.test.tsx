// A halt the gateway took says nothing once the status says that orders are halted (#227). The homes pass it on as they
// have it and `homeNow` decides, so the whole of each screen is compared: not only its card but what stands around it.

import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { httpGateway } from '../api/gateway'
import { createMemoryGateway } from '../api/memoryGateway'
import { HomeView } from '../features/account/HomeScreen'
import { SessionContext, type SessionValue } from '../features/account/session'
import { examples } from '../test-support/gatewayExamples'
import { PhoneHomeView } from './PhoneHomeView'

const taken = vi.hoisted(() => ({ halt: null as { unread: boolean } | null }))
vi.mock('./useFlight', () => ({ useFlight: () => ({ halt: taken.halt, sending: null }) }))

const noop = (): void => {}

async function both(halt: { unread: boolean } | null, halted: boolean, read: boolean): Promise<{ phone: string; wide: string }> {
  const gw = createMemoryGateway(examples)
  if (halted) await gw.postHalt()
  const [status, account, plan] = await Promise.all([gw.getStatus(), gw.getAccount(), gw.getPlansCurrent()])
  const accountRead = read ? ({ status: 'ready', data: account } as const) : ({ status: 'loading' } as const)
  const planRead = { status: 'ready', data: plan } as const
  const value: SessionValue = { status, gateway: gw, reload: async () => {}, refresh: async () => {}, unread: null, reading: false, expire: noop, signOut: async () => {} }
  taken.halt = halt
  return {
    phone: renderToString(<PhoneHomeView status={status} account={accountRead} plan={planRead} gateway={httpGateway} reload={{ account: noop, plan: noop }} onRetry={noop} onOpenTarget={noop} onOpenMenu={noop} />),
    wide: renderToString(
      <SessionContext.Provider value={value}>
        <HomeView
          status={status}
          taken={halt}
          account={accountRead}
          plan={planRead}
          onRetry={noop}
          now={new Date('2000-01-03T16:00:00.000Z')}
          target={{ status: 'loading' }}
          reload={{ account: noop, plan: noop, target: noop }}
          ui={{ confirmHalt: false, cancelFor: null, targetOpen: false, busy: false, problem: '' }}
          onOpenTab={noop}
          on={{ setConfirmHalt: noop, setCancelFor: noop, setTargetOpen: noop, halt: async () => {}, cancelTarget: async () => {}, signOut: async () => {}, proposed: noop }}
        />
      </SessionContext.Provider>,
    ),
  }
}

describe('a taken halt and a halt that is read', () => {
  it.each([
    ['being read back, over an account', { unread: false }, true],
    ['not read back, over an account', { unread: true }, true],
    ['being read back, with no account yet', { unread: false }, false],
    ['not read back, with no account yet', { unread: true }, false],
  ])('draws the read halt alone: %s', async (_name, halt, read) => {
    expect(await both(halt, true, read)).toEqual(await both(null, true, read))
  })

  it('draws the taken one while no status says it', async () => {
    const [said, quiet] = [await both({ unread: true }, false, true), await both(null, false, true)]
    expect(said.phone).toContain('data-says="halt"')
    expect(said.wide).toContain('data-says="halt"')
    expect(quiet.phone).not.toContain('data-says="halt"')
    expect(quiet.wide).not.toContain('data-says="halt"')
  })
})
