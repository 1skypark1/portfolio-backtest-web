// The saved document (docs/CONTRACT.md §10.16): the `LifePlan` JSON itself, written from the screen's form and read back.
// Every value here is made up.

import { describe, expect, it } from 'vitest'
import { documentText, exportFilename, isPristine, MAX_PLAN_BYTES, parseDocumentText, readDocument } from './planDocument'
import { buildPlan, DEFAULT_TAX, EMPTY_FORM, type ForecastForm } from './planModel'
import { FULL_FORM } from './planSample.testkit'

const read = (form: ForecastForm) => readDocument(JSON.parse(documentText(form, '2026-12')))

/** The fields a form keeps that the screen does not show (a portfolio's name, a rate behind a portfolio) are not saved. */
const visible = (form: ForecastForm) => JSON.parse(documentText(form, '2026-12')) as unknown

describe('the document', () => {
  it('reads back what was written, field for field and result for result', () => {
    const outcome = read(FULL_FORM)
    expect(outcome.kind).toBe('form')
    if (outcome.kind !== 'form') return
    expect(outcome.paths).toEqual([])
    expect(visible(outcome.form)).toEqual(visible(FULL_FORM))
    // the plan the engine gets is the same one (the half-filled bound aside, which the engine never gets)
    const complete = { ...FULL_FORM, expenses: [{ ...FULL_FORM.expenses[0]!, to: { mode: 'none' as const, age: null } }] }
    const loaded = read(complete)
    if (loaded.kind !== 'form') throw new Error('not read')
    const [a, b] = [buildPlan(complete, '2026-11'), buildPlan(loaded.form, '2026-11')]
    expect(a.status).toBe('ready')
    expect(b).toEqual(a)
  })

  it('keeps an incomplete plan incomplete: nothing is filled in for an empty field', () => {
    const outcome = read(EMPTY_FORM)
    if (outcome.kind !== 'form') throw new Error('not read')
    expect(outcome.paths).toEqual([])
    expect(outcome.form).toEqual({ ...EMPTY_FORM, asOf: '2026-12' })
  })

  it('keeps the tax settings and the cost basis', () => {
    const doc = JSON.parse(documentText(FULL_FORM, '2026-12')) as Record<string, any>
    expect(doc.tax).toEqual({ capitalGainsPct: 20, deductionKrw: 3000000, withholdingPct: 14, pensionPct: 4.4 })
    expect(doc.assets[0].costBasisKrw).toBe(111111111)
    const outcome = read(FULL_FORM)
    if (outcome.kind !== 'form') throw new Error('not read')
    expect(outcome.form.tax).toEqual(FULL_FORM.tax)
    expect(outcome.form.assets[0]!.costBasisKrw).toBe(111111111)
  })

  it('loads a plan with tax off as one with tax off, and keeps the cost basis typed before', () => {
    const off = { ...FULL_FORM, tax: { ...FULL_FORM.tax, on: false } }
    expect(JSON.parse(documentText(off, '2026-12'))).not.toHaveProperty('tax')
    const outcome = read(off)
    if (outcome.kind !== 'form') throw new Error('not read')
    expect(outcome.form.tax).toEqual({ ...DEFAULT_TAX, on: false })
    expect(outcome.form.assets[0]!.costBasisKrw).toBe(111111111)
    expect(outcome.paths).toEqual([])
  })

  it('keeps a rate that is not filled in empty, with tax still on', () => {
    const outcome = read({ ...EMPTY_FORM, tax: { ...EMPTY_FORM.tax, capitalGainsPct: null, deductionKrw: null, withholdingPct: null, pensionPct: null } })
    if (outcome.kind !== 'form') throw new Error('not read')
    expect(outcome.form.tax).toEqual({ on: true, capitalGainsPct: null, deductionKrw: null, withholdingPct: null, pensionPct: null })
  })

  it('takes the month of an unsaved plan from the caller and keeps a plan’s own month', () => {
    expect(JSON.parse(documentText(EMPTY_FORM, '2026-12'))).toMatchObject({ kind: 'life-plan', schemaVersion: 1, asOf: '2026-12' })
    expect(JSON.parse(documentText(FULL_FORM, '2026-12'))).toMatchObject({ asOf: '2026-11' })
  })

  it('tells an untouched form from one with something in it', () => {
    expect(isPristine(EMPTY_FORM)).toBe(true)
    expect(isPristine({ ...EMPTY_FORM, asOf: '2026-01' })).toBe(true)
    expect(isPristine({ ...EMPTY_FORM, currentAge: 30 })).toBe(false)
    expect(isPristine({ ...EMPTY_FORM, cashKrw: 1 })).toBe(false)
    expect(isPristine({ ...EMPTY_FORM, tax: { ...EMPTY_FORM.tax, on: false } })).toBe(false)
    expect(isPristine({ ...EMPTY_FORM, tax: { ...EMPTY_FORM.tax, pensionPct: 4.4 } })).toBe(false)
    expect(isPristine({ ...EMPTY_FORM, assets: [{ ...EMPTY_FORM.assets[0]!, costBasisKrw: 1 }] })).toBe(false)
  })

  it('names the export file after the day, so that .gitignore keeps it out', () => {
    expect(exportFilename(new Date('2026-12-31T16:00:00Z'))).toBe('pbl-life-plan-2027-01-01.json')
  })
})

describe('what is not opened (10.16 4 and 5)', () => {
  const doc = () => JSON.parse(documentText(FULL_FORM, '2026-12')) as Record<string, unknown>

  it.each([
    ['not an object', 7],
    ['a list', []],
    ['no kind', { schemaVersion: 1 }],
    ['another kind', { kind: 'backtest-config', schemaVersion: 1 }],
    ['no version', { kind: 'life-plan' }],
    ['a version that is text', { kind: 'life-plan', schemaVersion: '1' }],
    ['a version that is no integer', { kind: 'life-plan', schemaVersion: 1.5 }],
    ['a version below the first', { kind: 'life-plan', schemaVersion: 0 }],
  ])('%s is not a life plan', (_, value) => {
    expect(readDocument(value)).toEqual({ kind: 'refused', reason: 'not-a-plan', paths: [] })
  })

  it('a newer version is not read, not even the fields that are known', () => {
    expect(readDocument({ ...doc(), schemaVersion: 2 })).toEqual({ kind: 'refused', reason: 'newer', paths: [] })
  })

  it.each([
    ['a tax setting the screen has no field for', (d: Record<string, any>) => (d.tax.extraPct = 1), ['tax']],
    ['a field of a home the form has no place for', (d: Record<string, any>) => (d.housing.stays[0].rooms = 3), ['housing.stays[0]']],
    ['a field of the other kind of home', (d: Record<string, any>) => (d.housing.stays[0].priceKrw = 3), ['housing.stays[0]']],
    ['more homes than the engine takes', (d: Record<string, any>) => (d.housing.stays = Array(11).fill(d.housing.stays[0])), ['housing.stays']],
    ['a scenario that changes more than a crash', (d: Record<string, any>) => (d.scenarios[0].changes.retirementAge = 60), ['scenarios[0].changes']],
    ['an unknown key in a scenario', (d: Record<string, any>) => (d.scenarios[0]['secret 9'] = 1), ['scenarios[0]']],
    ['a field of the other kind of crash', (d: Record<string, any>) => (d.scenarios[0].changes.crash.months = 3), ['scenarios[0].changes.crash']],
    ['changes that cannot be read', (d: Record<string, any>) => (d.scenarios[0].changes = null), ['scenarios[0].changes']],
    ['a crash that cannot be read', (d: Record<string, any>) => (d.scenarios[0].changes.crash = null), ['scenarios[0].changes.crash']],
    ['a crash of an unknown kind', (d: Record<string, any>) => (d.scenarios[1].changes.crash.kind = 'z'), ['scenarios[1].changes.crash']],
    ['more scenarios than the screen compares', (d: Record<string, any>) => d.scenarios.push({ ...d.scenarios[0], id: 's3' }), ['scenarios']],
    ['a cost basis on a pension', (d: Record<string, any>) => (d.assets[1].costBasisKrw = 1), ['assets[1]']],
    ['an unknown key in an item (the key itself is content and is not repeated)', (d: Record<string, any>) => (d.incomes[1]['secret 12345'] = 1), ['incomes[1]']],
    ['an unknown key at the top', (d: Record<string, any>) => (d.extra = 1), ['문서']],
    ['a pension field on an investment', (d: Record<string, any>) => (d.assets[0].accessAge = 60), ['assets[0]']],
  ])('%s: what the screen cannot hold would be lost by the next save, so it is not opened', (_, change, paths) => {
    const value = doc()
    change(value)
    expect(readDocument(value)).toEqual({ kind: 'refused', reason: 'unsupported', paths })
  })
})

describe('a wrong value in a known field (10.16 6): the document opens, the cell is left empty and named', () => {
  const change = (mutate: (d: Record<string, any>) => void) => {
    const value = JSON.parse(documentText(FULL_FORM, '2026-12')) as Record<string, any>
    mutate(value)
    const outcome = readDocument(value)
    if (outcome.kind !== 'form') throw new Error(`refused: ${outcome.reason}`)
    return outcome
  }

  it('text or null where a number belongs', () => {
    const { form, paths } = change((d) => {
      d.currentAge = '41'
      d.assets[0].amountKrw = null
      d.incomes[0].monthlyKrw = true
    })
    expect(paths).toEqual(['currentAge', 'assets[0].amountKrw', 'incomes[0].monthlyKrw'])
    expect([form.currentAge, form.assets[0]!.amountKrw, form.incomes[0]!.monthlyKrw]).toEqual([null, null, null])
    expect(form.retirementAge).toBe(57)
  })

  it('a field that cannot be empty takes its default and is named', () => {
    const { form, paths } = change((d) => {
      delete d.endAge
      d.inflationPct = 'x'
      d.asOf = '2026-13'
    })
    expect(paths).toEqual(['asOf', 'endAge', 'inflationPct'])
    expect([form.asOf, form.endAge, form.inflationPct]).toEqual([null, 95, 2])
  })

  it('a tax setting or a cost basis of the wrong kind is named and left empty', () => {
    const { form, paths } = change((d) => {
      d.tax.pensionPct = '5'
      d.assets[0].costBasisKrw = null
    })
    expect(paths).toEqual(['assets[0].costBasisKrw', 'tax.pensionPct'])
    expect([form.tax.on, form.tax.pensionPct, form.assets[0]!.costBasisKrw]).toEqual([true, null, null])
    const broken = change((d) => (d.tax = 3))
    expect(broken.paths).toEqual(['tax'])
    expect(broken.form.tax).toEqual({ on: true, capitalGainsPct: null, deductionKrw: null, withholdingPct: null, pensionPct: null })
  })

  it('a broken portfolio is dropped as one cell', () => {
    for (const mutate of [
      (d: Record<string, any>) => (d.assets[0].growth.weights = { SPY: '60' }),
      (d: Record<string, any>) => (d.assets[0].growth.rebalance = { kind: 'weekly' }),
    ]) {
      const { form, paths } = change(mutate)
      expect(form.assets[0]!.portfolio).toBeNull()
      expect(paths).toEqual(['assets[0].growth'])
    }
  })

  it('an unknown key inside the copied portfolio is not opened', () => {
    for (const [mutate, path] of [
      [(d: Record<string, any>) => (d.assets[0].growth.rebalance.extra = 1), 'assets[0].growth.rebalance'],
      [(d: Record<string, any>) => (d.assets[0].growth.bounds = { SPY: { other: 1 } }), 'assets[0].growth.bounds'],
    ] as const) {
      const value = JSON.parse(documentText(FULL_FORM, '2026-12')) as Record<string, any>
      mutate(value)
      expect(readDocument(value)).toEqual({ kind: 'refused', reason: 'unsupported', paths: [path] })
    }
  })

  it('names the missing amount of a block that means nothing without it', () => {
    const { paths } = change((d) => {
      delete d.assets[1].contribution.monthlyKrw
      d.monthlyInvestment = { growthPct: 3 }
    })
    expect(paths).toEqual(['assets[1].contribution.monthlyKrw', 'monthlyInvestment.amountKrw'])
  })

  it('opens a document whose growth kind cannot be read, and names the cell', () => {
    const { paths } = change((d) => (d.assets[0].growth = { kind: 'fixd', annualRatePct: 3 }))
    expect(paths).toEqual(['assets[0].growth.kind'])
  })

  it('opens a document whose asset kind cannot be read, and names the cell', () => {
    const { paths } = change((d) => (d.assets[1].kind = 'pensoin'))
    expect(paths).toEqual(['assets[1].kind'])
  })

  it('a value out of range stays on screen for the engine to refuse at its field', () => {
    const { form, paths } = change((d) => (d.retirementAge = 7))
    expect([form.retirementAge, paths]).toEqual([7, []])
  })

  it('a list that is not a list, an item that is not an object, and ids that are missing or used twice', () => {
    const { form, paths } = change((d) => {
      d.expenses = {}
      d.incomes = [d.incomes[0], 3, { ...d.incomes[1], id: 'i1' }]
    })
    expect(paths).toEqual(['incomes[1]', 'incomes[2].id', 'expenses'])
    expect(form.expenses).toEqual([])
    expect(form.incomes.map((i) => i.id)).toEqual(['i1', 'i2'])
  })
})

describe('the text of a file', () => {
  it('reads a document and refuses anything that is not JSON without repeating it', () => {
    expect(parseDocumentText(documentText(FULL_FORM, '2026-12')).kind).toBe('form')
    expect(parseDocumentText('{"kind":"life-plan", 999999')).toEqual({ kind: 'refused', reason: 'not-a-plan', paths: [] })
  })

  it('is opened up to the size the gateway takes (32 KiB, W8), counted in bytes, and no further', () => {
    expect(MAX_PLAN_BYTES).toBe(32 * 1024)
    const plan = documentText(FULL_FORM, '2026-12')
    const bytes = new TextEncoder().encode(plan).length
    const padded = (total: number) => plan + ' '.repeat(total - bytes)
    expect(parseDocumentText(padded(32_768)).kind).toBe('form')
    expect(parseDocumentText(padded(32_769))).toEqual({ kind: 'refused', reason: 'too-large', paths: [] })
    // 11,000 characters of three bytes each
    expect(parseDocumentText('가'.repeat(11_000))).toEqual({ kind: 'refused', reason: 'too-large', paths: [] })
  })
})

describe('ids written by hand', () => {
  const doc = () => JSON.parse(documentText(FULL_FORM, '2026-12')) as Record<string, any>
  const form = (value: unknown) => {
    const outcome = readDocument(value)
    if (outcome.kind !== 'form') throw new Error(`refused: ${outcome.reason}`)
    return outcome
  }

  it('a given id never takes one that another item or the surplus choice names', () => {
    const value = doc()
    const [first, second] = [value.assets[0], value.assets[2]]
    value.assets = [{ ...first, id: '!' }, { ...second, id: 'a1' }]
    value.surplusAssetId = 'a1'
    const { form: read, paths } = form(value)
    expect(read.assets.map((a) => a.id)).toEqual(['a2', 'a1'])
    expect([read.surplusAssetId, paths]).toEqual(['a1', ['assets[0].id']])

    value.assets = [{ ...first, id: '!' }]
    const unnamed = form(value)
    expect(unnamed.form.assets[0]!.id).not.toBe('a1')
    expect(unnamed.paths).toEqual(['assets[0].id', 'surplusAssetId'])
  })

  // a quadratic pass over this list takes minutes
  it('are given in one pass over a long list', () => {
    const value = doc()
    value.expenses = Array.from({ length: 40_000 }, () => ({ name: 'x' }))
    const { form: read } = form(value)
    expect(new Set(read.expenses.map((e) => e.id)).size).toBe(40_000)
  })
})

describe('the scenarios of a document', () => {
  const doc = () => JSON.parse(documentText(FULL_FORM, '2026-12')) as Record<string, any>

  it('writes only what a scenario changes, and only the fields of its kind of crash', () => {
    expect(doc().scenarios).toEqual([
      { id: 's1', name: 'made up crash', changes: { crash: { kind: 'historical', at: 'retirement', episode: 'covid', fx: 'flat' } } },
      { id: 's2', name: 'typed crash', changes: { crash: { kind: 'custom', at: 60, dropPct: 33, months: 9 } } },
    ])
    expect(JSON.parse(documentText(EMPTY_FORM, '2026-12'))).not.toHaveProperty('scenarios')
  })

  it('reads a document without scenarios as a plan without them', () => {
    const value = doc()
    delete value.scenarios
    const outcome = readDocument(value)
    if (outcome.kind !== 'form') throw new Error('not read')
    expect(outcome.form.scenarios).toEqual([])
    expect(outcome.paths).toEqual([])
  })

  it('keeps a scenario that is not filled in, empty', () => {
    const half = { ...FULL_FORM, scenarios: [{ ...FULL_FORM.scenarios[1]!, at: { mode: 'age' as const, age: null }, dropPct: null }] }
    const outcome = read(half)
    if (outcome.kind !== 'form') throw new Error('not read')
    expect(outcome.paths).toEqual([])
    expect(outcome.form.scenarios[0]).toMatchObject({ at: { mode: 'age', age: null }, dropPct: null, months: 9 })
  })

  it('opens a wrong value with the cell empty and its path named', () => {
    const value = doc()
    value.scenarios[0].changes.crash.episode = 'flood'
    value.scenarios[0].changes.crash.at = 'soon'
    value.scenarios[1].changes.crash.dropPct = '33'
    value.scenarios[1].name = 7
    const outcome = readDocument(value)
    if (outcome.kind !== 'form') throw new Error(`refused: ${outcome.reason}`)
    expect(outcome.paths).toEqual(['scenarios[0].changes.crash.at', 'scenarios[0].changes.crash.episode', 'scenarios[1].name', 'scenarios[1].changes.crash.dropPct'])
    expect(outcome.form.scenarios[1]).toMatchObject({ dropPct: null, months: 9 })
  })

  it('gives a scenario without a usable id one of its own', () => {
    const value = doc()
    value.scenarios[1].id = 's1'
    const outcome = readDocument(value)
    if (outcome.kind !== 'form') throw new Error(`refused: ${outcome.reason}`)
    expect(outcome.form.scenarios.map((s) => s.id)).toEqual(['s1', 's2'])
    expect(outcome.paths).toEqual(['scenarios[1].id'])
  })

  it('counts a scenario as something typed', () => {
    expect(isPristine({ ...EMPTY_FORM, scenarios: FULL_FORM.scenarios })).toBe(false)
  })
})

describe('a crash window that cannot be read', () => {
  const written = () => {
    const form = { ...FULL_FORM, expenses: [{ ...FULL_FORM.expenses[0]!, to: { mode: 'none' as const, age: null } }], scenarios: [{ ...FULL_FORM.scenarios[0]!, episode: 'covid' as const }] }
    return JSON.parse(documentText(form, '2026-12')) as { scenarios: { changes: { crash: Record<string, unknown> } }[] }
  }

  it('is left unchosen and named, not filled in with the financial crisis', () => {
    for (const bad of ['flood', 3, undefined]) {
      const value = written()
      if (bad === undefined) delete value.scenarios[0]!.changes.crash.episode
      else value.scenarios[0]!.changes.crash.episode = bad
      const outcome = readDocument(value)
      if (outcome.kind !== 'form') throw new Error('not read')
      expect(outcome.paths).toEqual(['scenarios[0].changes.crash.episode'])
      expect(outcome.form.scenarios[0]!.episode).toBeNull()

      const plan = buildPlan(outcome.form, '2026-12')
      if (plan.status !== 'ready') throw new Error('not ready')
      expect(plan.scenarios).toEqual([])
      expect(plan.blank).toHaveProperty(['scenario:s1:episode'])
      // saved again it is still unchosen
      const again = read(outcome.form)
      if (again.kind !== 'form') throw new Error('not read')
      expect(again.form.scenarios[0]!.episode).toBeNull()
    }
  })
})
