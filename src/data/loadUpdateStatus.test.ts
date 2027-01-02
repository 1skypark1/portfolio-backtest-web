// What the market tab knows of the last scheduled update (#175): only a failure that was read, and is newer than the data.

import { describe, expect, it } from 'vitest'
import { failedSince, loadUpdateFailure } from './loadUpdateStatus'

const FAILED = '2026-12-25T23:01:10Z'
const answering = (body: string, status = 200): typeof fetch => async () => new Response(body, { status })

describe('the last scheduled update', () => {
  it('is asked for beside the other data files', async () => {
    const asked: string[] = []
    await loadUpdateFailure(async (input) => {
      asked.push(String(input))
      return new Response('{}')
    }, '/data/')
    expect(asked).toEqual(['/data/update-status.json'])
  })

  it('gives the time of a failure', async () => {
    expect(await loadUpdateFailure(answering(JSON.stringify({ ok: false, finishedAt: FAILED })))).toBe(FAILED)
  })

  it.each([
    ['one that went well', JSON.stringify({ ok: true, finishedAt: FAILED }), 200],
    ['no file yet', 'not found', 404],
    ['a static host that answers with its page', '<!doctype html>', 200],
    ['a file cut short', '{"ok":fal', 200],
    ['no object', 'null', 200],
    ['a time that is not one', JSON.stringify({ ok: false, finishedAt: 'yesterday' }), 200],
  ])('says nothing of %s', async (_name, body, status) => {
    expect(await loadUpdateFailure(answering(body, status))).toBeNull()
  })

  it('does not take an answer that never came for good news', async () => {
    expect(await loadUpdateFailure(async () => { throw new TypeError('offline') })).toBeUndefined()
    expect(await loadUpdateFailure(answering('', 502))).toBeUndefined()
  })

  it('counts only while nothing newer was made since', () => {
    expect(failedSince(FAILED, '2026-12-24T23:01:00+00:00')).toBe(true)
    expect(failedSince(FAILED, '2026-12-26T01:00:00+00:00')).toBe(false)
    expect(failedSince(null, '2026-12-24T23:01:00+00:00')).toBe(false)
  })
})
