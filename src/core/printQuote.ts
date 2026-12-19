import { priceRequest, roundQuote, type PriceCalculatorCurrency, type PrintCostInput } from './priceCalculator'
import type { PrintEstimate } from './printEstimates'
import { requestMaterial } from './requestMaterial'
import type { PrintType } from './types'

export type PrintQuoteInput = {
  printType: PrintType
  /** One copy's material and print time. */
  estimate: PrintEstimate
  quantity: number
  materialId?: string
}

/** A print priced without a request behind it changing: its estimate per copy, and its cost and suggested price. */
export type PrintQuote = {
  currency: PriceCalculatorCurrency
  printType: PrintType
  quantity: number
  /** The printer it is priced on, or null when it is priced on none, without a printer's running costs. */
  printer: { id: string } | null
  /** The material it is priced in, or null when the workspace has none of its print type and a typical price stands in. */
  material: { id: string } | null
  estimate: { material: number; materialUnit: PrintEstimate['materialUnit']; printMinutes: number }
  perCopy: { cost: number; price: number }
  total: { cost: number; price: number }
}

/**
 * Prices a print exactly as a request's estimate does (`priceRequest`): each copy on its own plate with no hands-on
 * time, on the printer given, in the material it names or else the first of its print type, rounded as the calculator
 * shows it. Undefined while the estimate lacks its material or time.
 */
export function quotePrint(
  workspace: Pick<PrintCostInput, 'rates' | 'consumables' | 'printer' | 'equipment' | 'printerRuns'>,
  input: PrintQuoteInput,
): PrintQuote | undefined {
  const { material, minutes, materialUnit } = input.estimate
  if (material === undefined || minutes === undefined) return undefined
  const { currency } = workspace.rates
  const price = (quantity: number) => {
    const quote = priceRequest(workspace, {
      printType: input.printType,
      material,
      materialUnit,
      minutes,
      quantity,
      materialId: input.materialId,
    })
    const rounded = roundQuote(quote!.result, currency)
    return { cost: rounded.estimatedCost, price: rounded.suggestedPrice }
  }
  const priced = requestMaterial(workspace.consumables, input.printType, input.materialId)
  return {
    currency,
    printType: input.printType,
    quantity: input.quantity,
    printer: workspace.printer ? { id: workspace.printer.id } : null,
    material: priced ? { id: priced.id } : null,
    estimate: { material, materialUnit, printMinutes: minutes },
    perCopy: price(1),
    total: price(input.quantity),
  }
}
