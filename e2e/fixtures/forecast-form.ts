import { documentText } from '../../src/features/forecast/planDocument'
import { EMPTY_FORM, type ForecastForm } from '../../src/features/forecast/planModel'

/** A synthetic saved plan with enough history for the retirement forecast. */
export function syntheticForecastForm(): ForecastForm {
  return {
    ...EMPTY_FORM,
    currentAge: 35,
    retirementAge: 55,
    endAge: 90,
    assets: [{ ...EMPTY_FORM.assets[0]!, amountKrw: 123_456_789, growthKind: 'proxy', proxyId: 'SPY' }],
    incomes: [{ ...EMPTY_FORM.incomes[0]!, monthlyKrw: 7_654_321 }],
    expenses: [{ ...EMPTY_FORM.expenses[0]!, monthlyKrw: 3_333_333 }],
  }
}

export function syntheticForecastDocument(month: string): object {
  return JSON.parse(documentText(syntheticForecastForm(), month)) as object
}
