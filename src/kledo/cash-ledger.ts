import { z } from 'zod'

import { compareDecimals, decimalString } from '../domain/decimal.js'
import { decimalSchema, exactIdSchema, documentCurrency, normalizeMoney } from './entities.js'
import { KledoError } from './errors.js'

export const id = exactIdSchema.transform(String).pipe(z.string().regex(/^[1-9]\d{0,19}$/))
export const currencyId = exactIdSchema
  .transform(String)
  .pipe(z.string().regex(/^(0|[1-9]\d{0,19})$/))
const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/)
export const amount = decimalSchema.transform(decimalString)
const paymentType = id.pipe(z.enum(['15', '16', '17', '23', '241']))
export const currencyFields = {
  currency_code: currencyCode.nullish(),
  currency: z.unknown().optional(),
  currency_name: z.unknown().optional(),
  currency_source_id: currencyId.nullish(),
  currency_source: z.unknown().optional(),
}
const account = z.object({
  id,
  finance_account_category_id: id.pipe(z.literal('1')),
  currency_id: currencyId.nullish(),
  ...currencyFields,
})
const posting = z.object({
  id,
  trans_type_id: paymentType,
  trans_date: z.string().date(),
  status_id: id,
  bank_account_id: id.optional(),
  amount_after_tax: amount,
  currency_id: currencyId,
  currency_rate: amount,
  ...currencyFields,
})
const ledgerRow = posting.extend({
  valid: z.boolean(),
  contact_id: z.unknown().optional(),
  ref_number: z.string().nullish(),
  reversed: z.boolean().optional(),
  voided: z.boolean().optional(),
  deleted_at: z.string().nullish(),
})
export const bankDetail = posting.extend({
  bank_account_id: id,
  valid: z.literal(true).optional(),
  bank_statement_id: id.nullish(),
  bank_statements: z.array(z.unknown()).optional(),
  items: z
    .array(
      z.object({
        tran_id: id,
        trans_type_id: paymentType,
        finance_account_id: id,
        amount_after_tax: amount,
        currency_id: currencyId.nullish(),
        currency_rate: amount.nullish(),
        ...currencyFields,
      }),
    )
    .min(1)
    .max(100),
})
export type Period = { from: string; to: string }
type Page = { current_page: number; last_page: number; total: number; data: unknown[] }
export type Payment = z.infer<typeof ledgerRow> & { bank_account_id: string }

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', `Cannot verify cash ledger: ${reason}`)
}

function tooLarge(): never {
  throw new KledoError(
    'UPSTREAM_RESPONSE_TOO_LARGE',
    'Cash ledger exceeds the read limit. Use a shorter period.',
  )
}

// Keep independent account scans and allocation lookups off the serial path.
// The gateway's shared concurrency and cancellation limits still apply.
export async function inBatches<T, R>(values: T[], read: (value: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < values.length; i += 3) {
    results.push(...(await Promise.all(values.slice(i, i + 3).map(read))))
  }
  return results
}

export type ReadLedgerPage = (
  path: 'finance/accounts' | 'finance/bankTrans',
  params: URLSearchParams,
  page: number,
) => Promise<Page>

export type ReadCashDetail = (
  path:
    | 'finance/bankTrans'
    | 'finance/expenses'
    | 'finance/invoices'
    | 'finance/orders'
    | 'finance/purchaseInvoices'
    | 'finance/joinedPurchaseInvoices',
  id: string,
) => Promise<unknown>

// Search the ledger by event date, independently of document and settlement dates.
export async function readCashLedger(
  type: '15' | '17' | '17,23' | '16,241',
  period: Period,
  readPage: ReadLedgerPage,
  baseCurrency?: string,
  supplierIds?: ReadonlySet<string>,
) {
  const allowedTypes = type.split(',')
  const debit = type === '15' || type === '16,241'
  let reads = 0
  const budget = () => {
    if (++reads > 250) tooLarge()
  }
  async function* rows(
    path: 'finance/accounts' | 'finance/bankTrans',
    params: Record<string, string>,
  ) {
    let count: number | undefined
    for (let page = 1; ; page++) {
      budget()
      const result = await readPage(path, new URLSearchParams(params), page)
      count ??= result.total
      if (result.total !== count) mismatch('pagination changed during the scan')
      yield* result.data
      if (page === result.last_page) return
    }
  }

  const accounts = new Map<string, z.infer<typeof account>>()
  for await (const raw of rows('finance/accounts', {
    finance_account_category_id: '1',
    include_archive: '1',
  })) {
    const row = account.parse(raw)
    if (accounts.has(row.id)) mismatch('duplicate cash account')
    accounts.set(row.id, row)
    if (accounts.size > 100) tooLarge()
  }
  if (!accounts.size) mismatch('no cash accounts visible')

  const seen = new Set<string>()
  const payments: Payment[] = []
  let excludedInvalidCount = 0
  let currency: string | undefined
  const codes = new Set<string | undefined>()
  function readCode(source: Record<string, unknown>, base?: string) {
    const value = documentCurrency(source, base)
    if (value.conflict) mismatch('conflicting currency metadata')
    return value.currency_code
  }
  await inBatches([...accounts], async ([bankAccountId, bankAccount]) => {
    for await (const raw of rows('finance/bankTrans', {
      bank_account_id: bankAccountId,
      date_from: period.from,
      date_to: period.to,
      trans_type_ids: type,
    })) {
      const row = ledgerRow.parse(raw)
      if (seen.has(row.id)) mismatch('duplicate payment across ledger pages or accounts')
      seen.add(row.id)
      if (
        !allowedTypes.includes(row.trans_type_id) ||
        row.trans_date < period.from ||
        row.trans_date > period.to ||
        (row.bank_account_id && row.bank_account_id !== bankAccountId)
      ) {
        mismatch('payment outside requested scope')
      }
      if (supplierIds && !supplierIds.has(id.parse(row.contact_id))) continue
      if (!row.valid) {
        excludedInvalidCount++
        continue
      }
      if (
        row.reversed ||
        row.voided ||
        row.deleted_at != null ||
        !['31', '32'].includes(row.status_id) ||
        compareDecimals(row.amount_after_tax, '0') !== (debit ? -1 : 1)
      ) {
        mismatch('unexpected payment status or direction')
      }
      currency ??= row.currency_id
      const code = readCode(row, baseCurrency)
      const accountCode = readCode(bankAccount)
      codes.add(code)
      if (
        (type !== '15' &&
          row.currency_id === '0' &&
          baseCurrency != null &&
          code !== baseCurrency) ||
        codes.size > 1 ||
        currency !== row.currency_id ||
        (bankAccount.currency_id != null && bankAccount.currency_id !== currency) ||
        (accountCode != null && accountCode !== code) ||
        compareDecimals(row.currency_rate, '1') !== 0
      ) {
        mismatch('mixed or converted payment currencies')
      }
      payments.push({ ...row, bank_account_id: bankAccountId })
      if (payments.length > 100) tooLarge()
    }
  })

  const [code] = codes
  function checkCurrency(source: Record<string, unknown>) {
    const explicit = readCode(source)
    if (explicit && explicit !== code) mismatch('conflicting payment currency')
    if (
      (type !== '15' && source.currency_source != null) ||
      (source.currency_id != null && source.currency_id !== currency) ||
      (source.currency_rate != null && compareDecimals(String(source.currency_rate), '1') !== 0) ||
      (source.currency_source_id != null &&
        source.currency_source_id !== '0' &&
        source.currency_source_id !== currency)
    ) {
      mismatch('converted payment currency')
    }
  }
  // Zero is a Kledo sentinel, not an ISO code or a positive currency ID.
  const money = (value: string) =>
    normalizeMoney(value, {
      currency_id: currency === '0' ? undefined : currency,
      currency_code: code,
    })

  function verifyDetail(row: Payment, detail: z.infer<typeof bankDetail>) {
    checkCurrency(row)
    checkCurrency(detail)
    if (
      detail.trans_type_id !== row.trans_type_id ||
      detail.id !== row.id ||
      detail.trans_date !== row.trans_date ||
      detail.bank_account_id !== row.bank_account_id ||
      detail.status_id !== row.status_id ||
      compareDecimals(detail.amount_after_tax, row.amount_after_tax) !== 0
    ) {
      mismatch('bank detail disagrees with ledger')
    }
    const linked = detail.bank_statement_id != null || Boolean(detail.bank_statements?.length)
    const linkageKnown = detail.bank_statements !== undefined && detail.bank_statement_id === null
    return linked || (linkageKnown ? false : null)
  }

  payments.sort((a, b) => b.trans_date.localeCompare(a.trans_date) || a.id.localeCompare(b.id))
  return {
    payments,
    accountCount: accounts.size,
    excludedInvalidCount,
    budget,
    checkCurrency,
    verifyDetail,
    money,
  }
}
