// The order of what comes first on the home (#240), case by case. What each screen then says for an answer is held by
// src/phone/homeWords.test.tsx.

import { describe, expect, it } from 'vitest'
import { GatewayError, type Account, type Plan, type Position } from '../../api/gateway'
import { KOREAN_TARGET_TEXT, REFUSED_TEXT } from './blocked'
import { homeNow, type HomeFacts, type HomeNow } from './homeNow'

const position: Position = { symbol: 'AAA', qty: 2, priceUsd: '10.00', valueUsd: '20.00', weightPct: 10, targetPct: 10, lowerPct: 5, upperPct: 15, band: 'inside' }
const account: Account = { asOf: '2000-01-03T14:30:00.000Z', stale: false, totalUsd: '1234.00', totalKrw: '1700000.00', fxUsdKrw: '1400.00', cashUsd: '10.00', cashKrw: '14000.00', positions: [position], curve: [], bandRule: true }
const plan = { planId: '1', state: 'PROPOSED', funded: true } as Plan
const done: Plan = { ...plan, state: 'DONE' }
const old: Account = { ...account, stale: true }
const never: Account = { ...old, asOf: null }
const unpriced: Account = { ...account, positions: [{ ...position, priceUsd: '0.00' }] }
const outside: Account = { ...account, positions: [{ ...position, weightPct: 30, band: 'above' }] }
const noRange: Account = { ...account, bandRule: false }
const zeroWidth: Account = { ...account, positions: [{ ...position, lowerPct: 10, upperPct: 10 }] }
const olderEqual: Account = { ...zeroWidth, bandRule: undefined }
const korean: Account = { ...account, positions: [{ ...position, symbol: '005930' }] }

const ready = (data: Account) => ({ status: 'ready', data }) as const
const planned = (data: Plan | null) => ({ status: 'ready', data }) as const
const failed = { status: 'error', error: new GatewayError(500, 'HTTP_500') } as const
const base: HomeFacts = { status: { halted: false }, taken: null, account: ready(account), plan: planned(null), checkCode: 'OK' }

const idle: HomeNow = { kind: 'idle', current: null, ranged: true }
const quiet = (weights: 'loading' | 'failed' | 'unknown' | 'known', kept = false, current: Plan | null = null): HomeNow => ({ kind: 'quiet', current, weights, kept })

const table: readonly (readonly [string, Partial<HomeFacts>, HomeNow])[] = [
  ['nothing to do', {}, idle],
  ['a halt before a taken one, a plan and old values', { status: { halted: true }, taken: { unread: false }, plan: planned(plan), account: ready(old) }, { kind: 'halted' }],
  ['a taken halt before a plan', { taken: { unread: true }, plan: planned(plan) }, { kind: 'taken', unread: true }],
  ['a halt before a refused target', { status: { halted: true }, checkCode: 'CONFIG_INVALID' }, { kind: 'halted' }],
  ['a taken halt before a refused target', { taken: { unread: false }, checkCode: 'CONFIG_INVALID' }, { kind: 'taken', unread: false }],
  ['a funded plan', { plan: planned(plan), account: ready(old) }, { kind: 'plan', plan }],
  ['a plan short of dollars', { plan: planned({ ...plan, funded: false }) }, { kind: 'short', plan: { ...plan, funded: false } }],
  ['an executing plan', { plan: planned({ ...plan, state: 'EXECUTING' }) }, { kind: 'executing' }],
  ['a refused target', { checkCode: 'CONFIG_INVALID', account: ready(old) }, { kind: 'blocked', why: REFUSED_TEXT }],
  ['a Korean listing in the target, unread weights and all', { account: ready(korean), plan: planned(done) }, { kind: 'blocked', why: KOREAN_TARGET_TEXT }],
  ['no reason to block under an open plan', { checkCode: 'CONFIG_INVALID', plan: planned(plan) }, { kind: 'plan', plan }],
  ['the plan being read', { plan: { status: 'loading' } }, { kind: 'checking', planFailed: false }],
  ['the plan not read', { plan: failed }, { kind: 'checking', planFailed: true }],
  ['the plan not to be used', { unsure: true, plan: planned(plan) }, { kind: 'checking', planFailed: false }],
  ['a status not read again, over a plan', { unread: { status: true }, plan: planned(plan), checkCode: 'CONFIG_INVALID' }, { kind: 'unread', what: 'status' }],
  ['a plan not read again', { unread: { plan: true } }, { kind: 'unread', what: 'plan' }],
  ['a service that is down', { unread: { status: true }, statusOutage: true }, { kind: 'unread', what: 'down' }],
  ['a status out while another read answered', { unread: { status: true }, statusOutage: true, answered: true }, { kind: 'unread', what: 'status' }],
  ['old values', { account: ready(old) }, { kind: 'stale' }],
  ['old values with a weight outside', { account: ready({ ...outside, stale: true }) }, { kind: 'stale' }],
  ['old values before the last check is read', { account: ready(old), checkCode: null }, { kind: 'stale' }],
  ['never read', { account: ready(never) }, { kind: 'neverRead' }],
  ['never read, with a plan that is over', { account: ready(never), plan: planned(done) }, { kind: 'neverReadOver' }],
  ['weights not known, before old values', { account: ready({ ...unpriced, stale: true }) }, { kind: 'unweighed', ranged: true }],
  ['weights not known, with a plan that is over', { account: ready(unpriced), plan: planned(done) }, quiet('unknown', false, done)],
  ['old weights not known, with a plan that is over', { account: ready({ ...unpriced, stale: true }), plan: planned(done) }, { kind: 'stale' }],
  ['the account being read', { account: { status: 'loading' } }, quiet('loading')],
  ['the account not read', { account: failed }, quiet('failed')],
  ['the account not read again', { unread: { account: true } }, quiet('known', true)],
  ['the last check not read', { checkCode: null }, quiet('known')],
  ['a weight outside', { account: ready(outside) }, { kind: 'quiet', current: null, weights: 'out', out: 1 }],
  ['no allowed range', { account: ready(noRange) }, { kind: 'idle', current: null, ranged: false }],
  ['a band of no width', { account: ready(zeroWidth) }, idle],
  ['an older gateway’s equal limits', { account: ready(olderEqual) }, quiet('known')],
  ['a plan that is over', { plan: planned(done) }, { kind: 'idle', current: done, ranged: true }],
]

describe('what comes first on the home', () => {
  it.each(table)('%s', (_name, facts, expected) => {
    expect(homeNow({ ...base, ...facts })).toEqual(expected)
  })
})
