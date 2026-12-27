// Every order of clicks, answers, time-outs, session changes and another device's writes, within small bounds, against a
// model of the gateway (life_plan.rs: a version per save, 0 for nothing saved, a write refused when its number is not the
// current one). The plan is reduced to one number, the cash amount.
//
// Explored: from each of the five starts, every move of `moves` in every order, up to BOUNDS (one write of another device,
// four requests, two on their way at once). Worlds that differ only in the numbers of their versions, or in versions that
// nothing names any more, behave alike and are explored once (`keyOf`).
//
// The invariants are judged by what the model knows, not by the state's own memory: the version the screen last heard of
// (`observed`) and the writes it was never answered for (`unanswered`).

import { describe, expect, it } from 'vitest'
import { documentText, isPristine } from './planDocument'
import { EMPTY_FORM } from './planModel'
import { canSave, deletable, initialState, isSaved, localText, isUnsure, step, type Request, type SyncEvent, type SyncState } from './planSync'
import { noteText, saveStatus } from './saveText'

const MONTH = '2026-12'
/** 0 is the untouched form. */
const form = (cash: number) => ({ ...EMPTY_FORM, asOf: MONTH, cashKrw: cash })
// These synthetic inputs never change. Keep the serialized values, never a shared mutable form.
const CHOICES = [0, 1, 2]
const examples = new Map(CHOICES.map((cash) => [cash, documentText(form(cash), MONTH)]))
const textOf = (cash: number) => examples.get(cash) ?? documentText(form(cash), MONTH)

type Answer = { status: number; code?: string } | { version: number; text: string | null } | { saved: number } | 'deleted'

interface World {
  client: SyncState
  server: { version: number; text: string | null }
  /** Who wrote each version, and what; `id` is the client's request. */
  history: Record<number, { by: 'client' | 'other'; text: string; id?: number }>
  /** The version of the last answer that reached the screen; 0 for nothing saved. */
  observed: number
  /** A write was refused for its version and the gateway has not been read since: it no longer holds what the screen had. */
  moved: boolean
  /** The screen has heard that a saved plan was gone. */
  sawGone: boolean
  /** Writes sent and not answered for: neither known to have been taken nor refused. `text` null is a delete. */
  unanswered: { id: number; base: number; text: string | null; failed?: boolean; afterDelete?: boolean }[]
  counter: number
  session: boolean
  /** The gateway cannot read its file: it refuses every request. */
  unreadable: boolean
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

/** Deeper bounds take minutes: PBL_EXPLORE=others,requests runs every start with them (by hand). */
const DEEPER = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.PBL_EXPLORE?.split(',').map(Number)
const BOUNDS: Bounds = { others: DEEPER?.[0] ?? 1, requests: DEEPER?.[1] ?? 4, inFlight: 2 }
const TIMEOUT_MS = DEEPER ? 3_600_000 : 120_000

type InFlight = World['net'][number]

/** A request that has not been handled and that the gateway would still take. */
const canArrive = (n: InFlight) => n.answer === null

/**
 * The gateway refuses a request that carries an ended session, however late it comes, so what is still on its way is
 * answered when the session ends: 401, which may be delivered late or not at all.
 */
function endSession(w: World): World {
  const net = w.net.flatMap((n) => (n.answer !== null ? [n] : w.client.op?.id === n.request.id ? [{ ...n, answer: { status: 401 } }] : []))
  return { ...w, session: false, net }
}

/** Another device saving the very same content looks like a write of the screen's having arrived: not to be told apart. */
const lookedArrived = (w: World, body: string) => Object.values(w.history).some((h) => h.by === 'other' && h.text === body)

function handle(w: World, { request }: InFlight): [World, Answer] {
  if (!w.session) return [w, { status: 401 }]
  if (w.unreadable) return [w, { status: 500, code: 'life-plan-unreadable' }]
  if (request.type === 'get') return [w, { version: w.server.version, text: w.server.text }]
  if (request.version !== w.server.version) return [w, { status: 409 }]
  if (request.type === 'delete') return [{ ...w, server: { version: 0, text: null } }, 'deleted']
  const version = w.counter + 1
  return [
    { ...w, counter: version, server: { version, text: request.body }, history: { ...w.history, [version]: { by: 'client', text: request.body, id: request.id } } },
    { saved: version },
  ]
}

const CODES: Record<number, string> = { 401: 'SESSION_REQUIRED', 409: 'version-conflict', 500: 'life-plan-write-failed' }

function eventOf(request: Request, answer: Answer): SyncEvent {
  const { id } = request
  if (answer === 'deleted') return { type: 'deleted', id }
  if ('status' in answer) return { type: 'failed', id, failure: { status: answer.status, code: answer.code ?? CODES[answer.status]! } }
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

  // What the answer told the screen, and which unanswered write it shows to have arrived.
  let { observed, sawGone, unanswered, moved } = w
  // refused for its version, or the file cannot be read: what the gateway holds is no longer what the screen had
  if (event.type === 'failed' && (event.failure.status === 409 || event.failure.code === 'life-plan-unreadable')) moved = true
  if (before.op?.id === ('id' in event ? event.id : undefined) && (event.type === 'got' || event.type === 'saved' || event.type === 'deleted')) moved = false
  // taken, or refused: 401 and 409 both say the gateway did not do it
  if (event.type === 'saved' || event.type === 'deleted' || (event.type === 'failed' && (event.failure.status === 401 || event.failure.status === 409))) unanswered = unanswered.filter((u) => u.id !== event.id)
  // answered as failed: it cannot arrive any more, and the next read shows whether it was written
  if (event.type === 'failed' && event.failure.code === 'life-plan-write-failed') unanswered = unanswered.map((u) => (u.id === event.id ? { ...u, failed: true } : u))
  let explained = false
  let arrivedAfterDelete = false
  if (event.type === 'got' && before.op?.id === event.id) {
    const version = event.snapshot.version
    if (version !== observed && version !== 0) {
      const stored = w.history[version]!
      // a write explains new content only if the gateway could still have been where the screen last saw it; it arrives once
      const found = unanswered.find((u) => (stored.by === 'client' ? u.id === stored.id : u.text === stored.text && u.base === observed))
      explained = found !== undefined && found.base === observed
      arrivedAfterDelete = found?.afterDelete === true
      if (found) unanswered = unanswered.filter((u) => u !== found)
    }
    sawGone ||= version === 0 && observed > 0
    observed = version
    unanswered = unanswered.filter((u) => !u.failed)
  }
  if (event.type === 'saved' && before.op?.id === event.id) observed = event.version
  if (event.type === 'deleted' && before.op?.id === event.id) {
    observed = 0
    sawGone = true
  }
  // what was sent before a delete the screen now hears of can only come back; what is sent afterwards is a new save
  if ((event.type === 'deleted' && before.op?.id === event.id) || (event.type === 'got' && before.op?.id === event.id && event.snapshot.version === 0 && w.observed > 0)) unanswered = unanswered.map((u) => ({ ...u, afterDelete: false }))
  if (after.note?.kind === 'reappeared' && before.note?.kind !== 'reappeared' && arrivedAfterDelete) fail('a save made after the delete called an old one coming back')
  // versions never come back, 0 apart: a write naming an older one can explain nothing any more
  unanswered = unanswered.filter((u) => u.base === 0 || u.base >= observed)
  if (request && request.type !== 'get') unanswered = [...unanswered, { id: request.id, base: request.version, text: request.type === 'put' ? request.body : null, afterDelete: sawGone && observed === 0 }]

  // 1. What was typed is replaced only when there was nothing of its own in it, or the owner asked. Once the owner has been
  // asked to choose, what is on screen may be the last copy.
  if (event.type !== 'edit' && event.type !== 'replace' && localText(after) !== localText(before)) {
    const asked = before.op?.kind === 'take' && before.op.text === localText(before)
    const untouched = isPristine(before.form) && (before.base === null || before.base.text === null)
    // an ended session is no answer about what is stored: only `removed` can excuse a wipe
    const sessionEnded = event.type === 'ended' || (event.type === 'failed' && event.failure.status === 401)
    const saved = !sessionEnded && before.base !== null && before.other === null && w.history[before.base.version]?.text === localText(before)
    // forgotten with the session: the gateway was last seen holding this, and no write since could have changed that
    const removed = sessionEnded && !moved && w.history[observed]?.text === localText(before) && !unanswered.some((u) => u.base >= observed)
    if (!asked && !untouched && !saved && !removed) fail('typed values replaced without a choice')
  }
  // 2. Another device's content never becomes what the screen is based on while the screen shows something else, unless an
  // unanswered write of the screen's could have left that very content.
  if (after.base && after.base.text !== null && after.base.version !== before.base?.version && w.history[after.base.version]?.by === 'other') {
    if (after.base.text !== localText(after) && !explained) fail('another device’s plan taken as the base without showing it')
  }
  // 5. When the session ends, a plan the gateway holds as it is on screen does not stay there; anything else does.
  if (event.type === 'ended' || (event.type === 'failed' && event.failure.status === 401 && before.op?.id === event.id)) {
    const held = !moved && !w.unreadable && w.server.text === localText(before) && observed === w.server.version && unanswered.length === 0
    const gone = isPristine(after.form) && after.base === null && after.other === null && after.locked === null && after.pending.length === 0 && after.firsts.length === 0
    if (held && !isPristine(before.form) && !gone) fail('a saved plan stays after the session ended')
    if (localText(after) !== localText(before) && moved) fail('typed values removed after the gateway said it had moved on')
    // the screen forgot the plan, so what it had heard is forgotten with it
    if (gone) [observed, sawGone, unanswered, moved] = [0, false, [], false]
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

  return { ...w, client: after, net: request ? [...w.net, { request, answer: null }] : w.net, sent: w.sent + (request ? 1 : 0), observed, sawGone, unanswered, moved }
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
    if (w.net.some((n) => canArrive(n) && n.request.type === 'put' && n.request.version === 0 && !lookedArrived(w, n.request.body))) fail('nothing saved, but an earlier first save can still arrive')
  }
  // after a delete, while a first save of this screen's is still out: not called deleted, and saving is not suggested
  if (!s.op && s.link === 'ready' && w.sawGone && w.observed === 0 && w.net.some((n) => canArrive(n) && n.request.type === 'put' && n.request.version === 0 && !lookedArrived(w, n.request.body))) {
    const said = `${saveStatus(s).text} ${noteText(s.note) ?? ''}`
    if (/지웠습니다|지워졌습니다|저장을 눌러/.test(said)) fail(`"${said}" while a first save can still arrive`)
  }
  // a write that the gateway would still take is not called failed
  if (!s.op && s.link === 'ready' && w.net.some((n) => canArrive(n) && n.request.type !== 'get' && n.request.version === w.server.version)) {
    const said = saveStatus(s).text
    if (/(저장하지|지우지) 못했습니다\./.test(said)) fail(`"${said}" while the write can still arrive`)
  }
  // and with nothing left unanswered, nothing is called unconfirmed
  if (!s.op && !s.other && s.link === 'ready' && w.unanswered.length === 0 && /확인하지 못했습니다/.test(saveStatus(s).text)) fail(`"${saveStatus(s).text}" with nothing unanswered`)
  if (!isSaved(s)) return
  const stored = w.history[s.base!.version]
  if (stored?.text !== localText(s)) fail('"저장됨" for something the gateway did not take')
  if (w.net.some((n) => canArrive(n) && n.request.type !== 'get' && n.request.version === s.base!.version)) fail('"저장됨" while an earlier write can still arrive')
}

function moves(w: World, bounds: Bounds): [string, (trail: () => string) => World][] {
  const out: [string, (trail: () => string) => World][] = []
  const click = (event: SyncEvent, label: string) => out.push([label, (trail) => apply(w, event, trail)])
  const roomToSend = w.sent < bounds.requests && w.net.length < bounds.inFlight
  const s = w.client
  const current = localText(s)
  for (const cash of CHOICES) {
    if (textOf(cash) !== current) click({ type: 'edit', update: (f) => ({ ...f, asOf: MONTH, cashKrw: cash }) }, `edit ${cash}`)
  }
  // an import of the content the other device also writes, and of one nobody else has
  for (const cash of [0, 2]) {
    if (textOf(cash) !== current) click({ type: 'replace', form: form(cash), paths: [] }, `import ${cash}`)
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
          const [next, answer] = handle(w, n)
          // an answer nobody waits for any more is dropped at once
          const waited = next.client.op?.id === n.request.id
          return { ...next, net: waited ? next.net.map((m, j) => (j === i ? { ...n, answer } : m)) : rest }
        },
      ])
      if (n.request.type !== 'get') {
        // the gateway says it could not write, having written (the folder sync failed) or not
        for (const applied of [true, false]) {
          out.push([
            `gateway fails ${n.request.type}#${n.request.id}${applied ? ' after writing' : ''}`,
            () => {
              const next = applied ? handle(w, n)[0] : w
              const waited = next.client.op?.id === n.request.id
              return { ...next, net: waited ? next.net.map((m, j) => (j === i ? { ...n, answer: { status: 500 } } : m)) : rest }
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
  out.push([w.session ? 'session ends' : 'log in', () => (w.session ? endSession(w) : { ...w, session: true })])
  // the screen may be told at any time after the session ended: a log out, or a 401 another read got
  if (!w.session && step(s, { type: 'ended' })[0] !== s) {
    out.push([
      'the screen is told the session ended',
      (trail) => {
        const next = apply(w, { type: 'ended' }, trail)
        // an answer to the operation it dropped is waited for by nobody
        return { ...next, net: next.net.filter((n) => n.request.id !== s.op?.id || n.answer === null) }
      },
    ])
  }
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
    if (w.server.text !== null && !w.unreadable) out.push(['the gateway’s file becomes unreadable', () => ({ ...w, others: w.others + 1, unreadable: true })])
  }
  return out
}

/**
 * Two worlds with the same key behave the same from here on. A version counts only by which others it equals and which
 * are newer (0 is "nothing saved"; a new one is newer than all), so the key numbers the versions something still names, in
 * their order, and keeps of the history only those. A version that nothing names can never be named again.
 * This holds while planSync.ts asks of a version only whether it is 0, equal to another or newer than it. Code that
 * reckons with the numbers themselves (base + 1) needs them back in the key.
 */
function keyOf(w: World, textId: (text: string | null) => number | null): string {
  const { form: f, generation: _, seq: __, note, wipes, op, base, other, locked, pending, ...client } = w.client
  const current = op?.id
  const opBase = op && 'base' in op ? op.base : 0
  const named = [...new Set([
    w.server.version,
    w.observed,
    base?.version ?? 0,
    other?.version ?? 0,
    locked?.version ?? 0,
    opBase,
    ...pending.map((p) => p.base),
    ...w.unanswered.map((u) => u.base),
    ...w.net.flatMap((n) => [
      'version' in n.request ? n.request.version : 0,
      typeof n.answer === 'object' && n.answer && 'version' in n.answer ? n.answer.version : 0,
      typeof n.answer === 'object' && n.answer && 'saved' in n.answer ? n.answer.saved : 0,
    ]),
  ])].filter((v) => v > 0).sort((a, b) => a - b)
  const rank = (version: number) => (version === 0 ? 0 : named.indexOf(version) + 1)
  const answerKey = (a: Answer | null) =>
    a === null || a === 'deleted' || 'status' in a ? a : 'saved' in a ? { saved: rank(a.saved) } : { version: rank(a.version), text: textId(a.text) }
  return JSON.stringify([
    textId(documentText(f, MONTH)),
    { ...client, firsts: client.firsts.map(textId), sinceDelete: client.sinceDelete.map(textId) },
    base && { ...base, text: textId(base.text), version: rank(base.version) },
    other && { ...other, text: textId(other.text), version: rank(other.version) },
    locked && { ...locked, version: rank(locked.version) },
    pending.map((p) => ({ ...p, text: textId(p.text), base: rank(p.base) })),
    wipes > 0,
    // the wording reads these notes
    note?.kind === 'deleted' || note?.kind === 'reappeared' ? note.kind : null,
    note?.kind === 'saveFailed' || note?.kind === 'deleteFailed' ? [note.kind, note.code] : null,
    op && { ...op, text: 'text' in op ? textId(op.text) : undefined, id: 0, base: rank(opBase) },
    [rank(w.server.version), textId(w.server.text)],
    w.unreadable,
    // of a request's number only this counts: whether the screen still waits to see that write arrive
    named.map((v) => [w.history[v]!.by, textId(w.history[v]!.text), w.unanswered.some((u) => u.id === w.history[v]!.id)]),
    // what another device ever wrote: a write of the screen's with that very text is not told apart from it
    [...new Set(Object.values(w.history).flatMap((h) => (h.by === 'other' ? [h.text] : [])))].sort().map(textId),
    w.session,
    rank(w.observed),
    w.moved,
    w.sawGone,
    w.unanswered.map((u) => [u.id === current, rank(u.base), textId(u.text), u.failed, u.afterDelete]),
    w.net.map((n) => [n.request.type, n.request.id === current, 'version' in n.request ? rank(n.request.version) : 0, 'body' in n.request ? textId(n.request.body) : '', answerKey(n.answer)]),
    w.others,
    w.sent,
  ])
}

/** What is kept of a key to know a world again. The deeper bounds hold millions of worlds, too many to keep their keys. */
function markOf(key: string): string {
  if (!DEEPER) return key
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15)
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`
}

/** The moves that led to a world, newest first. */
type Trail = { label: string; before: Trail } | null
const textOfTrail = (trail: Trail): string => (trail === null ? '' : `${textOfTrail(trail.before)}\n  ${trail.label}`)

function explore(start: World, bounds: Bounds): number {
  // Intern complete document strings within this search only. Equal IDs mean byte-for-byte equal text.
  // Keep null distinct from every document, and keep the full documents in the model and its assertions.
  const documents = new Map<string, number>()
  const textId = (text: string | null) => {
    if (text === null) return null
    const known = documents.get(text)
    if (known !== undefined) return known
    const id = documents.size
    documents.set(text, id)
    return id
  }
  const mark = (world: World) => markOf(keyOf(world, textId))
  const seen = new Set<string>([mark(start)])
  // breadth first, so that a failure is reported with a shortest trail
  let layer: { world: World; trail: Trail }[] = [{ world: start, trail: null }]
  while (layer.length > 0) {
    const next: typeof layer = []
    for (const { world, trail } of layer) {
      for (const [label, make] of moves(world, bounds)) {
        const text = () => textOfTrail({ label, before: trail })
        const after = make(text)
        check(after, text)
        const key = mark(after)
        if (seen.has(key)) continue
        seen.add(key)
        next.push({ world: after, trail: { label, before: trail } })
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
  observed: 0,
  moved: false,
  sawGone: false,
  unanswered: [],
  counter: saved === null ? 0 : 1,
  session: true,
  unreadable: false,
  net: [],
  others: 0,
  sent: 0,
})

const NEWER = '{"kind":"life-plan","schemaVersion":2}'
const lockedWorld = (cash: number): World => ({ ...world(cash, 1), server: { version: 1, text: NEWER }, history: { 1: { by: 'other', text: NEWER } } })

describe('every order of events', () => {
  it('a saved document that is not opened', () => {
    expect(explore(lockedWorld(2), BOUNDS)).toBeGreaterThan(1000)
  }, TIMEOUT_MS)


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
    TIMEOUT_MS,
  )
})
