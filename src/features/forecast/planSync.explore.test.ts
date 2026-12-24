// Every order of clicks, answers, time-outs, session changes and another device's writes, within small bounds, against a
// model of the gateway (life_plan.rs: a version per save, 0 for nothing saved, a write refused when its number is not the
// current one). The plan is reduced to one number, the cash amount.

import { describe, expect, it } from 'vitest'
import { documentText, isPristine } from './planDocument'
import { EMPTY_FORM } from './planModel'
import { canSave, deletable, initialState, isSaved, localText, isUnsure, step, type Request, type SyncEvent, type SyncState } from './planSync'

const MONTH = '2026-12'
/** 0 is the untouched form. */
const form = (cash: number) => ({ ...EMPTY_FORM, asOf: MONTH, cashKrw: cash })
const textOf = (cash: number) => documentText(form(cash), MONTH)

type Answer = { status: number } | { version: number; text: string | null } | { saved: number } | 'deleted'

interface World {
  client: SyncState
  server: { version: number; text: string | null }
  /** Who wrote each version, and what. */
  history: Record<number, { by: 'client' | 'other'; text: string }>
  counter: number
  session: boolean
  /** Requests on their way: not yet handled by the gateway (`answer` null), or handled and not yet delivered. */
  net: { request: Request; answer: Answer | null }[]
  others: number
  sent: number
}

interface Bounds {
  others: number
  requests: number
  inFlight: number
}

const CHOICES = [0, 1, 2]
/** Deeper bounds (two writes by the other device, or six requests) take minutes; they were run once by hand. */
const BOUNDS: Bounds = { others: 1, requests: 4, inFlight: 2 }

function handle(w: World, request: Request): [World, Answer] {
  if (!w.session) return [w, { status: 401 }]
  if (request.type === 'get') return [w, { version: w.server.version, text: w.server.text }]
  if (request.version !== w.server.version) return [w, { status: 409 }]
  if (request.type === 'delete') return [{ ...w, server: { version: 0, text: null } }, 'deleted']
  const version = w.counter + 1
  return [
    { ...w, counter: version, server: { version, text: request.body }, history: { ...w.history, [version]: { by: 'client', text: request.body } } },
    { saved: version },
  ]
}

const CODES: Record<number, string> = { 401: 'SESSION_REQUIRED', 409: 'version-conflict', 500: 'life-plan-write-failed' }

function eventOf(request: Request, answer: Answer): SyncEvent {
  const { id } = request
  if (answer === 'deleted') return { type: 'deleted', id }
  if ('status' in answer) return { type: 'failed', id, failure: { status: answer.status, code: CODES[answer.status]! } }
  if ('saved' in answer) return { type: 'saved', id, version: answer.saved }
  return { type: 'got', id, snapshot: { version: answer.version, plan: answer.text === null ? null : JSON.parse(answer.text) } }
}

/** Applies one client event and checks what must hold across it. */
function apply(w: World, event: SyncEvent, trail: () => string): World {
  const before = w.client
  const [after, request] = step(before, event)
  const fail = (what: string): never => {
    throw new Error(`${what}\n${trail()}`)
  }

  // 1. What was typed is replaced only when there was nothing of its own in it, or the owner asked.
  if (event.type !== 'edit' && event.type !== 'replace' && localText(after) !== localText(before)) {
    const asked = before.op?.kind === 'take' && before.op.text === localText(before)
    const untouched = isPristine(before.form) && (before.base === null || before.base.text === null)
    const saved = before.base !== null && before.base.text === localText(before)
    if (!asked && !untouched && !saved) fail('typed values replaced without a choice')
  }
  // 2. Another device's content never becomes what the screen is based on while the screen shows something else.
  if (after.base && after.base.text !== null && after.base.version !== before.base?.version && w.history[after.base.version]?.by === 'other') {
    if (after.base.text !== localText(after) && !before.pending.some((p) => p.text === after.base!.text)) fail('another device’s plan taken as the base without showing it')
  }
  // 3. A write names only a version the screen was in step with, or one the owner chose to overwrite.
  if (request && request.type !== 'get') {
    const known = [before.base?.version, event.type === 'overwrite' ? before.other?.version : undefined, event.type === 'delete' ? before.locked?.version : undefined]
    if (!known.includes(request.version)) fail('a write names a version nobody chose')
  }
  if (event.type === 'save' && request && before.other) fail('saving did not stop for the choice')
  if (before.locked && request?.type === 'put') fail('a document that is not opened was written over')
  // 4. Every operation that begins sends its request.
  if (after.op && after.op.id !== before.op?.id && request?.id !== after.op.id) fail('an operation with no request')

  return { ...w, client: after, net: request ? [...w.net, { request, answer: null }] : w.net, sent: w.sent + (request ? 1 : 0) }
}

/** Holds in every reachable world. */
function check(w: World, trail: () => string): void {
  const s = w.client
  const fail = (what: string): never => {
    throw new Error(`${what}\n${trail()}`)
  }
  // An answer to anything but the operation that is waiting changes nothing, whatever it says.
  const late = s.op ? s.op.id - 1 : s.seq
  for (const event of [
    { type: 'saved', id: late, version: 99 },
    { type: 'deleted', id: late },
    { type: 'got', id: late, snapshot: { version: 99, plan: null } },
    { type: 'failed', id: late, failure: { status: 401, code: 'SESSION_REQUIRED' } },
  ] satisfies SyncEvent[]) {
    if (step(s, event)[0] !== s) fail(`a late "${event.type}" answer was taken`)
  }
  // shown as empty and sure of it: no write of this screen's can still create a file
  if (!s.op && !s.other && s.link === 'ready' && s.base?.version === 0 && !isUnsure(s)) {
    // Not to be told apart from it: another device saving the very same content looks like that write having arrived.
    const lookedArrived = (body: string) => Object.values(w.history).some((h) => h.by === 'other' && h.text === body)
    if (w.net.some((n) => n.answer === null && n.request.type === 'put' && n.request.version === 0 && !lookedArrived(n.request.body))) fail('nothing saved, but an earlier first save can still arrive')
  }
  if (!isSaved(s)) return
  const stored = w.history[s.base!.version]
  if (stored?.text !== localText(s)) fail('"저장됨" for something the gateway did not take')
  if (w.net.some((n) => n.answer === null && n.request.type !== 'get' && n.request.version === s.base!.version)) fail('"저장됨" while an earlier write can still arrive')
}

function moves(w: World, bounds: Bounds): [string, (trail: () => string) => World][] {
  const out: [string, (trail: () => string) => World][] = []
  const click = (event: SyncEvent, label: string) => out.push([label, (trail) => apply(w, event, trail)])
  const roomToSend = w.sent < bounds.requests && w.net.length < bounds.inFlight
  for (const cash of CHOICES) {
    if (textOf(cash) !== localText(w.client)) click({ type: 'edit', update: (f) => ({ ...f, asOf: MONTH, cashKrw: cash }) }, `edit ${cash}`)
  }
  const s = w.client
  // an import of the content the other device also writes, and of one nobody else has
  for (const cash of [0, 2]) {
    if (textOf(cash) !== localText(s)) click({ type: 'replace', form: form(cash), paths: [] }, `import ${cash}`)
  }
  if (roomToSend && !s.op) {
    click({ type: 'check' }, 'check')
    if (canSave(s)) click({ type: 'save' }, 'save')
    if (deletable(s) !== null) click({ type: 'delete' }, 'delete')
    if (s.other && s.link === 'ready') {
      click({ type: 'overwrite' }, 'overwrite')
      if (s.other.text !== null) click({ type: 'take' }, 'take')
    }
  }
  if (s.other && s.other.text === null && !s.op) click({ type: 'keep' }, 'keep')

  w.net.forEach((n, i) => {
    const rest = w.net.filter((_, j) => j !== i)
    if (n.answer === null) {
      out.push([
        `gateway handles ${n.request.type}#${n.request.id}`,
        () => {
          const [next, answer] = handle(w, n.request)
          // an answer nobody waits for any more is dropped at once
          const waited = next.client.op?.id === n.request.id
          return { ...next, net: waited ? next.net.map((m, j) => (j === i ? { request: n.request, answer } : m)) : rest }
        },
      ])
      if (n.request.type !== 'get') {
        // the gateway says it could not write, having written (the folder sync failed) or not
        for (const applied of [true, false]) {
          out.push([
            `gateway fails ${n.request.type}#${n.request.id}${applied ? ' after writing' : ''}`,
            () => {
              const next = applied ? handle(w, n.request)[0] : w
              const waited = next.client.op?.id === n.request.id
              return { ...next, net: waited ? next.net.map((m, j) => (j === i ? { request: n.request, answer: { status: 500 } } : m)) : rest }
            },
          ])
        }
      }
    } else {
      out.push([`deliver ${n.request.type}#${n.request.id}`, (trail) => apply({ ...w, net: rest }, eventOf(n.request, n.answer!), trail)])
    }
  })
  if (s.op && w.sent < bounds.requests) {
    const id = s.op.id
    out.push([
      'time out',
      (trail) => {
        // the request may still reach the gateway later; its answer goes nowhere
        const left = w.net.filter((n) => n.request.id !== id || n.answer === null)
        return apply({ ...w, net: left }, { type: 'failed', id, failure: { status: 0, code: 'timeout' } }, trail)
      },
    ])
  }
  out.push([w.session ? 'session ends' : 'log in', () => ({ ...w, session: !w.session })])
  if (w.others < bounds.others) {
    for (const cash of [1, 2]) {
      out.push([
        `another device saves ${cash}`,
        () => {
          const version = w.counter + 1
          return { ...w, others: w.others + 1, counter: version, server: { version, text: textOf(cash) }, history: { ...w.history, [version]: { by: 'other', text: textOf(cash) } } }
        },
      ])
    }
    if (w.server.text !== null) out.push(['another device deletes', () => ({ ...w, others: w.others + 1, server: { version: 0, text: null } })])
  }
  return out
}

/** Two worlds with the same key behave the same from here on. */
function keyOf(w: World): string {
  const { form: f, generation: _, seq: __, note: ___, op, ...client } = w.client
  const current = op?.id
  return JSON.stringify([
    documentText(f, MONTH),
    client,
    op && { ...op, id: 0 },
    w.server,
    w.history,
    w.counter,
    w.session,
    w.net.map((n) => [n.request.type, n.request.id === current, 'version' in n.request ? n.request.version : 0, 'body' in n.request ? n.request.body : '', n.answer]),
    w.others,
    w.sent,
  ])
}

function explore(start: World, bounds: Bounds): number {
  const seen = new Set<string>([keyOf(start)])
  // breadth first, so that a failure is reported with a shortest trail
  let layer: { world: World; trail: string[] }[] = [{ world: start, trail: [] }]
  while (layer.length > 0) {
    const next: typeof layer = []
    for (const { world, trail } of layer) {
      for (const [label, make] of moves(world, bounds)) {
        const text = () => [...trail, label].join('\n  ')
        const after = make(text)
        check(after, text)
        const key = keyOf(after)
        if (seen.has(key)) continue
        seen.add(key)
        next.push({ world: after, trail: [...trail, label] })
      }
    }
    layer = next
  }
  return seen.size
}

const world = (cash: number, saved: number | null): World => ({
  client: initialState(MONTH, form(cash)),
  server: saved === null ? { version: 0, text: null } : { version: 1, text: textOf(saved) },
  history: saved === null ? {} : { 1: { by: 'other', text: textOf(saved) } },
  counter: saved === null ? 0 : 1,
  session: true,
  net: [],
  others: 0,
  sent: 0,
})

const NEWER = '{"kind":"life-plan","schemaVersion":2}'
const lockedWorld = (cash: number): World => ({ ...world(cash, 1), server: { version: 1, text: NEWER }, history: { 1: { by: 'other', text: NEWER } } })

describe('every order of events', () => {
  it('a saved document that is not opened', () => {
    expect(explore(lockedWorld(2), BOUNDS)).toBeGreaterThan(1000)
  }, 120_000)


  it.each([
    ['nothing saved, an untouched form', 0, null],
    ['something saved, an untouched form', 0, 1],
    ['something saved, typed before the first answer', 2, 1],
    ['nothing saved, typed before the first answer', 2, null],
  ] as const)(
    '%s',
    (_, cash, saved) => {
      const states = explore(world(cash, saved), BOUNDS)
      expect(states).toBeGreaterThan(1000)
    },
    120_000,
  )
})
