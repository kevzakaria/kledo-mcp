import { z } from 'zod'

import { addDecimals, compareDecimals, decimalString } from '../domain/decimal.js'
import { decimalSchema, documentCurrency, exactIdSchema } from './entities.js'
import { KledoError } from './errors.js'
import { assertConsistentPagination } from './pagination.js'

const pageSize = 15
const maxPages = 10
const amount = decimalSchema.transform(decimalString)
const zero = amount.refine((value) => compareDecimals(value, '0') === 0)
const id = exactIdSchema.transform(String).pipe(z.string().regex(/^[1-9]\d{0,19}$/))
const invoiceSchema = z.object({
  id,
  ref_number: z.string().trim().min(1).max(200),
  trans_type_id: id.pipe(z.literal('5')),
  status_id: id.pipe(z.literal('3')),
  trans_date: z.string().date(),
  payment_date: z.string().date().nullish(),
  paid_date: z.string().date(),
  amount_after_tax: amount,
  due: zero,
  valid: z.literal(true).optional(),
  voided: z.literal(false).optional(),
  reversed: z.literal(false).optional(),
  deleted_at: z.null().optional(),
  // Kledo's settlement report keeps the full billed value of these invoices.
  return_ref_number: z.string().nullish(),
  write_off: zero.nullish(),
  currency_id: exactIdSchema.nullish(),
  currency_source_id: exactIdSchema.nullish(),
  currency_rate: amount.nullish(),
  currency_code: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/)
    .nullish(),
  currency_name: z.unknown().optional(),
  currency: z.unknown().optional(),
  currency_source: z.unknown().optional(),
})

const envelope = z.object({
  success: z.literal(true),
  data: z.object({
    current_page: z.number().int().positive(),
    last_page: z.number().int().nonnegative(),
    per_page: z.literal(pageSize),
    total: z.number().int().nonnegative(),
    data: z.array(invoiceSchema).max(pageSize),
    grand_subtotal: z.object({ amount_after_tax: amount, due: zero, write_off: zero }),
  }),
})

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', 'Cannot verify sales invoice settlement: ' + reason)
}

function normalizeInvoice(row: z.infer<typeof invoiceSchema>, base?: string) {
  if (row.payment_date && row.payment_date > row.paid_date) mismatch('inconsistent payment dates')
  if (compareDecimals(row.amount_after_tax, '0') <= 0) mismatch('non-positive invoice')
  if (
    (row.currency_rate != null && compareDecimals(row.currency_rate, '1') !== 0) ||
    (row.currency_source_id != null && String(row.currency_source_id) !== '0') ||
    row.currency_source != null
  )
    mismatch('unverified currency conversion')

  const currency = documentCurrency(row, base)
  if (currency.conflict) mismatch('conflicting currency metadata')
  const code = currency.currency_code ?? null
  if (base && String(row.currency_id) === '0' && code && code !== base) {
    mismatch('currency differs from the verified base')
  }
  return {
    id: row.id,
    documentNumber: row.ref_number,
    invoiceDate: row.trans_date,
    firstPaymentDate: row.payment_date ?? null,
    settledOn: row.paid_date,
    invoiceTotal: { amount: row.amount_after_tax, currency: code },
    currencySource: !code
      ? 'unknown'
      : row.currency_code || row.currency
        ? 'document'
        : 'configured_base',
    hasLinkedReturn: Boolean(row.return_ref_number?.trim()),
    paidInPeriod: null,
    outstandingAsOf: null,
  }
}

export async function invoiceSettlement(
  period: { from: string; to: string },
  read: (params: URLSearchParams) => Promise<unknown>,
  base?: string,
) {
  const invoices = []
  const ids = new Set<string>()
  const numbers = new Set<string>()
  const totals = new Map<string, string>()
  const codesById = new Map<string, string>()
  let unknownCurrency = false
  let expectedCount: number | undefined
  let pagesRead = 0

  while (true) {
    const params = new URLSearchParams({
      paid_date_from: period.from,
      paid_date_to: period.to,
      per_page: String(pageSize),
      page: String(++pagesRead),
    })
    const parsed = envelope.safeParse(await read(params))
    if (!parsed.success) {
      const fields = parsed.error.issues.map(({ path }) => path.at(-1))
      if (fields.includes('paid_date')) mismatch('a paid invoice has no explicit settlement date')
      throw parsed.error
    }
    const page = parsed.data.data
    // Kledo returns last_page=0 for an empty invoice list.
    if (page.total === 0 && page.last_page === 0) page.last_page = 1
    assertConsistentPagination(page)
    if (
      page.current_page !== pagesRead ||
      (expectedCount !== undefined && expectedCount !== page.total)
    ) {
      mismatch('page sequence or result count changed')
    }
    expectedCount = page.total
    if (page.last_page > maxPages) {
      throw new KledoError(
        'UPSTREAM_RESPONSE_TOO_LARGE',
        'More than 150 settled invoices. Use a shorter period.',
      )
    }

    const pageCurrencies = new Set<string | null>()
    let sum = '0'
    for (const row of page.data) {
      if (row.paid_date < period.from || row.paid_date > period.to)
        mismatch('date outside requested period')
      if (ids.has(row.id) || numbers.has(row.ref_number)) mismatch('duplicate invoice')
      ids.add(row.id)
      numbers.add(row.ref_number)
      const invoice = normalizeInvoice(row, base)
      invoices.push(invoice)
      const { amount, currency } = invoice.invoiceTotal
      pageCurrencies.add(currency)
      if (currency === null) {
        unknownCurrency = true
        continue
      }
      if (row.currency_id != null) {
        const key = String(row.currency_id)
        if (codesById.has(key) && codesById.get(key) !== currency)
          mismatch('currency changed for one ID')
        codesById.set(key, currency)
      }
      totals.set(currency, addDecimals(totals.get(currency) ?? '0', amount))
      if (pageCurrencies.size === 1) sum = addDecimals(sum, amount)
    }
    // grand_subtotal is per page and has no currency breakdown.
    if (
      pageCurrencies.size <= 1 &&
      !pageCurrencies.has(null) &&
      compareDecimals(sum, page.grand_subtotal.amount_after_tax) !== 0
    )
      mismatch('page subtotal differs')
    if (pagesRead === page.last_page) break
  }
  return {
    pagesRead,
    data: {
      invoiceCount: invoices.length,
      invoices,
      totalsByCurrency: unknownCurrency
        ? null
        : Array.from(totals, ([currency, amount]) => ({ currency, amount })),
    },
  }
}
