import { type Bill, type payableByInvoice, summarize } from './payable-by-invoice.js'

const buckets = [
  'overdue',
  'due_today',
  'due_in_1_to_7_days',
  'due_in_8_to_30_days',
  'due_after_30_days',
  'unknown_due_date',
] as const

function bucketFor(dueDate: string | null, asOf: string): (typeof buckets)[number] {
  if (dueDate === null) return 'unknown_due_date'
  // Date-only strings parse as UTC midnight, so every calendar day is 24 hours.
  const days = (Date.parse(dueDate) - Date.parse(asOf)) / 86_400_000
  if (days < 0) return 'overdue'
  if (days === 0) return 'due_today'
  if (days <= 7) return 'due_in_1_to_7_days'
  return days <= 30 ? 'due_in_8_to_30_days' : 'due_after_30_days'
}

/** Groups an already verified balance scan by due date. It reads nothing itself. */
export function paymentDueSchedule(
  { invoices, excludedFuture }: Awaited<ReturnType<typeof payableByInvoice>>['data'],
  asOf: string,
) {
  const byDate = new Map<string | null, Bill[]>()
  for (const bill of invoices) {
    const bills = byDate.get(bill.dueDate)
    if (bills) bills.push(bill)
    else byDate.set(bill.dueDate, [bill])
  }
  const days = Array.from(byDate, ([dueDate, bills]) => ({
    dueDate,
    bucket: bucketFor(dueDate, asOf),
    bills,
  })).sort((a, b) => {
    if (a.dueDate === null) return 1
    if (b.dueDate === null) return -1
    return a.dueDate < b.dueDate ? -1 : 1
  })
  return {
    ...summarize(invoices),
    buckets: buckets.map((bucket) => ({
      bucket,
      ...summarize(days.flatMap((day) => (day.bucket === bucket ? day.bills : []))),
    })),
    dueDates: days.map(({ dueDate, bucket, bills }) => ({
      dueDate,
      bucket,
      ...summarize(bills),
      invoices: bills.map(({ id, contactId, documentNumber, remaining, currencySource }) => ({
        id,
        contactId,
        documentNumber,
        remaining,
        currencySource,
      })),
    })),
    excludedFuture: {
      invoiceCount: excludedFuture.invoiceCount,
      totalsByCurrency: excludedFuture.totalsByCurrency,
    },
  }
}
