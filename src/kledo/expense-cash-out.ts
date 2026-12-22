import { z } from 'zod'

import { addDecimals, compareDecimals, decimalString, subtractDecimals } from '../domain/decimal.js'
import { decimalSchema, exactIdSchema, expenseCurrency, normalizeMoney } from './entities.js'
import { KledoError } from './errors.js'

const id = exactIdSchema.transform(String).pipe(z.string().regex(/^[1-9]\d{0,19}$/))
const currencyId = exactIdSchema.transform(String).pipe(z.string().regex(/^(0|[1-9]\d{0,19})$/))
const currencyCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/)
const amount = decimalSchema.transform(decimalString)
const paymentType = id.pipe(z.literal('15'))
const currencyFields = {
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
const ledgerRow = posting.extend({ valid: z.boolean() })
const bankDetail = posting.extend({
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
const expense = z.object({
  id,
  trans_type_id: id.pipe(z.literal('1')),
  ref_number: z.string().nullish(),
  trans_date: z.string().date(),
  currency_id: currencyId,
  currency_rate: amount,
  ...currencyFields,
  transactions: z.array(
    z.object({
      id,
      trans_type_id: id,
      business_tran_id: id,
      trans_date: z.string().date(),
      bank_account_id: id,
      amount_after_tax: amount,
      status_id: id,
      payback: amount.nullish(),
      currency_id: currencyId.nullish(),
      currency_rate: amount.nullish(),
      ...currencyFields,
      valid: z.boolean().optional(),
    }),
  ),
})

type Period = { from: string; to: string }
type Page = { current_page: number; last_page: number; total: number; data: unknown[] }
type Payment = z.infer<typeof ledgerRow> & { bank_account_id: string }
type Expense = z.infer<typeof expense>

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', `Cannot verify expense cash out: ${reason}`)
}

function tooLarge(): never {
  throw new KledoError(
    'UPSTREAM_RESPONSE_TOO_LARGE',
    'Expense cash out exceeds the read limit. Use a shorter period.',
  )
}

// Keep independent account scans and allocation lookups off the serial path.
// The gateway's shared concurrency and cancellation limits still apply.
async function inBatches<T, R>(values: T[], read: (value: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let i = 0; i < values.length; i += 3) {
    results.push(...await Promise.all(values.slice(i, i + 3).map(read)))
  }
  return results
}

// A ledger debit is the event. An expense's payment_date can precede a later
// instalment by months, so listing expense documents cannot establish coverage.
export async function expenseCashOut(
  period: Period,
  readPage: (
    path: 'finance/accounts' | 'finance/bankTrans',
    params: URLSearchParams,
    page: number,
  ) => Promise<Page>,
  readDetail: (path: 'finance/bankTrans' | 'finance/expenses', id: string) => Promise<unknown>,
  expenseBaseCurrency?: string,
) {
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
    const value = expenseCurrency(source, base)
    if (value.conflict) mismatch('conflicting currency metadata')
    return value.currency_code
  }
  await inBatches([...accounts], async ([bankAccountId, bankAccount]) => {
    for await (const raw of rows('finance/bankTrans', {
      bank_account_id: bankAccountId,
      date_from: period.from,
      date_to: period.to,
      trans_type_ids: '15',
    })) {
      const row = ledgerRow.parse(raw)
      if (seen.has(row.id)) mismatch('duplicate payment across ledger pages or accounts')
      seen.add(row.id)
      if (
        row.trans_date < period.from ||
        row.trans_date > period.to ||
        (row.bank_account_id && row.bank_account_id !== bankAccountId)
      ) {
        mismatch('payment outside requested scope')
      }
      if (!row.valid) {
        excludedInvalidCount++
        continue
      }
      if (
        !['31', '32'].includes(row.status_id) ||
        compareDecimals(row.amount_after_tax, '0') >= 0
      ) {
        mismatch('unexpected payment status or direction')
      }
      currency ??= row.currency_id
      const code = readCode(row, expenseBaseCurrency)
      const accountCode = readCode(bankAccount)
      codes.add(code)
      if (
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
  const expenses = new Map<string, Promise<Expense>>()
  const resolve = async (row: Payment) => {
    budget()
    const detail = bankDetail.parse(await readDetail('finance/bankTrans', row.id))
    checkCurrency(row)
    checkCurrency(detail)
    if (
      detail.id !== row.id ||
      detail.trans_date !== row.trans_date ||
      detail.bank_account_id !== row.bank_account_id ||
      detail.status_id !== row.status_id ||
      compareDecimals(detail.amount_after_tax, row.amount_after_tax) !== 0
    ) {
      mismatch('bank detail disagrees with ledger')
    }
    const allocations = []
    const allocated = new Set<string>()
    let sum = '0'
    for (const item of detail.items) {
      checkCurrency(item)
      // Only a type-15 item with a reciprocal child transaction proves the
      // expense link. Neither a memo nor the default pay-from account suffices.
      const expenseId = item.finance_account_id
      if (item.tran_id !== row.id || allocated.has(expenseId)) mismatch('ambiguous allocation')
      allocated.add(expenseId)
      let pending = expenses.get(expenseId)
      if (!pending) {
        budget()
        pending = readDetail('finance/expenses', expenseId).then((value) => expense.parse(value))
        expenses.set(expenseId, pending)
      }
      const doc = await pending
      checkCurrency(doc)
      const matches = doc.transactions.filter((child) => child.id === row.id)
      const child = matches[0]
      if (
        matches.length !== 1 ||
        !child ||
        child.valid === false ||
        doc.id !== expenseId ||
        child.trans_type_id !== '15' ||
        child.business_tran_id !== expenseId ||
        child.trans_date !== row.trans_date ||
        child.bank_account_id !== row.bank_account_id ||
        child.status_id !== row.status_id ||
        compareDecimals(child.payback ?? '0', '0') !== 0 ||
        compareDecimals(child.amount_after_tax, '0') <= 0 ||
        compareDecimals(child.amount_after_tax, item.amount_after_tax) !== 0
      ) {
        mismatch('expense payment allocation disagrees with bank detail')
      }
      checkCurrency(child)
      sum = addDecimals(sum, item.amount_after_tax)
      allocations.push({
        expenseId,
        documentNumber: doc.ref_number ?? null,
        expenseDate: doc.trans_date,
        amount: money(item.amount_after_tax),
      })
    }
    if (compareDecimals(sum, subtractDecimals('0', row.amount_after_tax)) !== 0) {
      mismatch('allocations do not balance the payment')
    }
    const linked = detail.bank_statement_id != null || Boolean(detail.bank_statements?.length)
    const linkageKnown = detail.bank_statements !== undefined && detail.bank_statement_id === null
    return {
      id: row.id,
      transactionDate: row.trans_date,
      bankAccountId: row.bank_account_id,
      statusId: row.status_id,
      bankStatementLinked: linked || (linkageKnown ? false : null),
      amount: money(subtractDecimals('0', row.amount_after_tax)),
      allocations,
    }
  }

  payments.sort((a, b) => b.trans_date.localeCompare(a.trans_date) || a.id.localeCompare(b.id))
  const events = await inBatches(payments, resolve)
  const total = payments.reduce((sum, row) => subtractDecimals(sum, row.amount_after_tax), '0')
  return {
    accountCount: accounts.size,
    excludedInvalidCount,
    eventCount: events.length,
    total: money(total),
    events,
  }
}
