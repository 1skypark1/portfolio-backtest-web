import type { FakeGateway } from './gateway'

/** The synthetic halted status; callers retain the halt codes and actor their scenario needs. */
export function setHalted(gw: FakeGateway, { haltCodes = ['OWNER_HALT'], haltedBy = 'owner-phone' }: { haltCodes?: string[]; haltedBy?: string } = {}): void {
  gw.status = { ...gw.status, halted: true, haltCodes, haltedAt: '2000-01-03T15:00:00.000Z', haltedBy }
}
