// The reads behind 계좌에서 가져오기, through the in-memory gateway: what is asked, and what a late or refused answer does.

import { describe, expect, it } from 'vitest'
import { GatewayError } from '../../api/gateway'
import { createMemoryGateway } from '../../api/memoryGateway'
import { forgetWarnings, knownWarnings, noteWarnings } from '../../phone/warnings'
import { examples } from '../../test-support/gatewayExamples'
import { createImportReader } from './useAccountImport'

const settle = () => new Promise((done) => setTimeout(done, 0))

describe('reading the account to import', () => {
  it('asks for the status and the account, only to read', async () => {
    const gateway = createMemoryGateway(examples)
    const reader = createImportReader(gateway)
    reader.open()
    expect(reader.getState().kind).toBe('reading')
    await settle()
    expect(reader.getState()).toMatchObject({ kind: 'preview', account: { totalKrw: '1000.00' }, status: { halted: false } })
    expect([...gateway.calls].sort()).toEqual(['getAccount', 'getStatus'])
  })

  it('says a login is needed when the gateway says there is no session', async () => {
    const gateway = createMemoryGateway(examples)
    gateway.session = false
    const reader = createImportReader(gateway)
    reader.open()
    await settle()
    expect(reader.getState()).toEqual({ kind: 'login' })
  })

  it('keeps the failure of any other answer', async () => {
    const gateway = createMemoryGateway(examples)
    gateway.failNext('getAccount', new GatewayError(0, 'network'))
    const reader = createImportReader(gateway)
    reader.open()
    await settle()
    expect(reader.getState()).toMatchObject({ kind: 'failed', error: { code: 'network' } })
  })

  it('tells the warning line what it read of the halt, so a resume is not said to be a halt any more', async () => {
    forgetWarnings()
    noteWarnings({ halted: true, short: true })
    const reader = createImportReader(createMemoryGateway(examples))
    reader.open()
    await settle()
    expect(knownWarnings()).toEqual(['short'])
  })

  it('does not take back a halt that was said while its read was on the way', async () => {
    forgetWarnings()
    const gateway = createMemoryGateway(examples)
    const hold = gateway.holdNext('getAccount')
    const reader = createImportReader(gateway)
    reader.open()
    noteWarnings({ halted: true })
    hold.release()
    await settle()
    expect(knownWarnings()).toEqual(['halted'])
  })

  it('forgets the warnings when the gateway says there is no session', async () => {
    noteWarnings({ halted: true, stale: true })
    const gateway = createMemoryGateway(examples)
    gateway.session = false
    createImportReader(gateway).open()
    await settle()
    expect(knownWarnings()).toEqual([])
  })

  it('drops an answer that comes after it was closed', async () => {
    const gateway = createMemoryGateway(examples)
    const hold = gateway.holdNext('getAccount')
    const reader = createImportReader(gateway)
    reader.open()
    reader.close()
    hold.release()
    await settle()
    expect(reader.getState()).toEqual({ kind: 'closed' })
  })

  it('holds nothing of the account once closed', async () => {
    const reader = createImportReader(createMemoryGateway(examples))
    reader.open()
    await settle()
    reader.close()
    expect(reader.getState()).toEqual({ kind: 'closed' })
  })
})
