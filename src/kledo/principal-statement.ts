import { KledoError } from './errors.js'
import type { payableByInvoice } from './payable-by-invoice.js'
import { paymentDueSchedule } from './payment-due-schedule.js'
import type { supplierCashOut } from './supplier-cash-out.js'

type Payable = Awaited<ReturnType<typeof payableByInvoice>>['data']
type Payments = Awaited<ReturnType<typeof supplierCashOut>>

/** Combines two verified reads for the same contacts. It reads nothing itself. */
export function principalStatement(payable: Payable, payments: Payments, asOf: string) {
  const bills = new Map(
    [...payable.invoices, ...payable.excludedFuture.invoices].map((bill) => [bill.id, bill]),
  )
  for (const { contactId, allocations } of payments.events) {
    for (const { invoiceId, documentNumber, invoiceDate, amount } of allocations) {
      const bill = bills.get(invoiceId)
      if (!bill) continue
      const currency = bill.remaining.currency
      if (
        bill.contactId !== contactId ||
        bill.documentNumber !== documentNumber ||
        bill.invoiceDate !== invoiceDate ||
        (currency && amount.currency && currency !== amount.currency)
      )
        throw new KledoError(
          'SCHEMA_MISMATCH',
          'Cannot verify principal statement: a payment allocation disagrees with its open bill',
        )
    }
  }

  const { buckets, dueDates } = paymentDueSchedule(payable, asOf)
  return {
    currentPayable: payable,
    dueSchedule: {
      buckets,
      // The bills are already listed in currentPayable, so refer to them by ID.
      dueDates: dueDates.map(({ invoices, ...group }) => ({
        ...group,
        invoiceIds: invoices.map(({ id }) => id),
      })),
    },
    paymentsInPeriod: payments,
    historicalReconciliation: {
      status: 'unavailable' as const,
      reason: 'no_verified_historical_balance_source' as const,
      openingBalance: null,
      closingBalance: null,
      difference: null,
    },
  }
}

export function principalStatementWarnings(payable: Payable, payments: Payments): string[] {
  const warnings = [
    'Covers visible purchase invoices and visible cash and bank accounts for the given contact IDs only. Receivables, purchase order deposits, expenses and transfers are not included.',
    'currentPayable is the remaining balance today and already reflects recorded payments. paymentsInPeriod covers the ledger period. Never add or subtract the two. dueSchedule splits the current bills and adds nothing to the balance.',
    'Historical reconciliation is unavailable. Opening balance, closing balance and difference are unknown, which does not mean zero.',
    'Ledger entries alone do not prove bank settlement. Due dates do not show when payment is planned or made.',
  ]
  if (payable.excludedFuture.invoiceCount)
    warnings.push(
      'Future-dated invoices are listed separately in excludedFuture and excluded from current totals and dueSchedule.',
    )
  if (!payable.totalsByCurrency || !payable.excludedFuture.totalsByCurrency)
    warnings.push('Unverified currency. Affected payable totals are withheld.')
  if (payments.eventCount && payments.total.currency === null)
    warnings.push('Kledo did not specify a payment currency code. Verify it before labeling amounts.')
  if (payments.excludedInvalidCount)
    warnings.push('Invalid ledger entries were excluded. See excludedInvalidCount.')
  return warnings
}
