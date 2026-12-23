import { z } from 'zod'

import { addDecimals, compareDecimals } from '../domain/decimal.js'
import { amount, currencyFields, currencyId, id, inBatches } from './cash-ledger.js'
import { documentCurrency } from './entities.js'
import { KledoError } from './errors.js'
import { assertConsistentPagination } from './pagination.js'

const pageSize = 50
const invoice = z.object({
  id,
  ref_number: z.string().trim().min(1).max(200),
  trans_type_id: id.pipe(z.literal('3')),
  contact_id: id,
  contact: z.object({ id: id.optional() }).nullish(),
  trans_date: z.string().date(),
  due_date: z.string().date().nullable(),
  status_id: id.pipe(z.enum(['1', '2', '3'])),
  amount_after_tax: amount,
  due: amount,
  paid_date: z.string().date().nullish(),
  valid: z.literal(true).optional(),
  reversed: z.literal(false).optional(),
  voided: z.literal(false).optional(),
  deleted_at: z.null().optional(),
  ...currencyFields,
  currency_id: currencyId,
  currency_rate: amount,
})
const envelope = z.object({
  success: z.literal(true),
  data: z.object({
    current_page: z.number().int().positive(),
    last_page: z.number().int().nonnegative(),
    per_page: z.literal(pageSize),
    total: z.number().int().nonnegative(),
    data: z.array(invoice).max(pageSize),
    grand_subtotal: z.object({ due: amount, amount_after_tax: amount }),
  }),
})

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', 'Cannot verify purchase invoice balances: ' + reason)
}

function tooLarge(): never {
  throw new KledoError(
    'UPSTREAM_RESPONSE_TOO_LARGE',
    'Purchase invoice scan exceeds 100 pages or 500 open bills. Narrow the contact selection.',
  )
}

export function payableDate(now: Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(now)
}

function normalize(row: z.infer<typeof invoice>, asOf: string, base?: string) {
  const compared = compareDecimals(row.due, row.amount_after_tax)
  const paid = compareDecimals(row.due, '0') === 0
  if (
    compareDecimals(row.due, '0') < 0 ||
    compared > 0 ||
    row.status_id !== (paid ? '3' : compared === 0 ? '1' : '2') ||
    (!paid && row.paid_date != null)
  )
    mismatch('inconsistent status or balance')

  if (
    compareDecimals(row.currency_rate, '1') !== 0 ||
    (row.currency_source_id != null && row.currency_source_id !== '0') ||
    row.currency_source != null
  )
    mismatch('unverified currency conversion')
  const metadata = documentCurrency(row, base)
  const currency = metadata.currency_code ?? null
  if (metadata.conflict || (row.currency_id === '0' && base && currency && currency !== base))
    mismatch('conflicting currency metadata')

  return {
    id: row.id,
    contactId: row.contact_id,
    documentNumber: row.ref_number,
    invoiceDate: row.trans_date,
    dueDate: row.due_date,
    invoiceTotal: { amount: row.amount_after_tax, currency },
    remaining: { amount: row.due, currency },
    currencySource: !currency
      ? 'unknown'
      : row.currency_code || row.currency
        ? 'document'
        : 'configured_base',
    paymentState: paid ? 'paid' : compared === 0 ? 'unpaid' : 'partially_paid',
    dueStatus:
      row.due_date === null
        ? 'unknown'
        : row.due_date < asOf
          ? 'overdue'
          : row.due_date === asOf
            ? 'due_today'
            : 'not_due',
  }
}

export type Bill = ReturnType<typeof normalize>

export function summarize(bills: Bill[]) {
  const totals = new Map<string, string>()
  for (const {
    remaining: { amount, currency },
  } of bills) {
    if (!currency) return { invoiceCount: bills.length, totalsByCurrency: null }
    totals.set(currency, addDecimals(totals.get(currency) ?? '0', amount))
  }
  return {
    invoiceCount: bills.length,
    totalsByCurrency: Array.from(totals, ([currency, amount]) => ({ currency, amount })),
  }
}

export async function payableByInvoice(
  contactIds: string[],
  asOf: string,
  read: (params: URLSearchParams) => Promise<unknown>,
  base?: string,
) {
  const ids = new Set<string>()
  const numbers = new Set<string>()
  const codes = new Map<string, string | null>()
  let pagesRead = 0
  let openCount = 0

  // Scan all dates and statuses. A period filter would omit older unpaid bills.
  const groups = await inBatches(contactIds, async (contactId) => {
    const open: Bill[] = []
    let expected: number | undefined
    for (let pageNumber = 1; ; pageNumber++) {
      if (++pagesRead > 100) tooLarge()
      const params = new URLSearchParams({
        trans_type_ids: '3',
        contact_id: contactId,
        per_page: String(pageSize),
        page: String(pageNumber),
      })
      const page = envelope.parse(await read(params)).data
      if (page.total === 0 && page.last_page === 0) page.last_page = 1
      assertConsistentPagination(page)
      if (page.current_page !== pageNumber || (expected != null && expected !== page.total))
        mismatch('page sequence or result count changed')
      expected = page.total
      if (page.last_page > 100) tooLarge()

      let due = '0'
      let billed = '0'
      const currencies = new Set<string>()
      for (const row of page.data) {
        if (row.contact_id !== contactId || (row.contact?.id && row.contact.id !== contactId))
          mismatch('unexpected supplier')
        if (ids.has(row.id) || numbers.has(row.ref_number)) mismatch('duplicate invoice')
        ids.add(row.id)
        numbers.add(row.ref_number)
        const bill = normalize(row, asOf, base)
        const currency = bill.remaining.currency
        if (codes.has(row.currency_id) && codes.get(row.currency_id) !== currency)
          mismatch('inconsistent currency for one ID')
        codes.set(row.currency_id, currency)
        currencies.add(currency ?? 'id:' + row.currency_id)
        due = addDecimals(due, row.due)
        billed = addDecimals(billed, row.amount_after_tax)
        if (bill.paymentState === 'paid') continue
        if (++openCount > 500) tooLarge()
        open.push(bill)
      }
      // The upstream subtotal is per page and has no currency breakdown.
      if (currencies.size > 1) mismatch('mixed currencies in a page subtotal')
      if (compareDecimals(due, page.grand_subtotal.due) !== 0) mismatch('page due subtotal differs')
      // Settled-only pages can have rounding noise in the original gross.
      // No billed values from those pages are returned or used in the balance.
      if (
        compareDecimals(due, '0') > 0 &&
        compareDecimals(billed, page.grand_subtotal.amount_after_tax) !== 0
      )
        mismatch('page billed subtotal differs')
      if (pageNumber === page.last_page) break
    }
    const current = open.filter((bill) => bill.invoiceDate <= asOf)
    const future = open.filter((bill) => bill.invoiceDate > asOf)
    return {
      current,
      future,
      summary: { contactId, ...summarize(current), excludedFuture: summarize(future) },
    }
  })
  const invoices = groups.flatMap((group) => group.current)
  const future = groups.flatMap((group) => group.future)
  return {
    pagesRead,
    rowsScanned: ids.size,
    data: {
      ...summarize(invoices),
      invoices,
      contacts: groups.map((group) => group.summary),
      excludedFuture: { ...summarize(future), invoices: future },
    },
  }
}
