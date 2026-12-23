import { z } from 'zod'

import { addDecimals, compareDecimals, subtractDecimals } from '../domain/decimal.js'
import {
  amount,
  bankDetail,
  currencyFields,
  currencyId,
  id,
  inBatches,
  readCashLedger,
  type Period,
  type Payment,
  type ReadCashDetail,
  type ReadLedgerPage,
} from './cash-ledger.js'
import { KledoError } from './errors.js'

const zero = amount.refine((value) => compareDecimals(value, '0') === 0)
const documentNumber = z.string().trim().min(1).max(200)
const currency = { currency_id: currencyId, currency_rate: amount, ...currencyFields }
const active = {
  valid: z.literal(true).optional(),
  reversed: z.literal(false).optional(),
  voided: z.literal(false).optional(),
  deleted_at: z.null().optional(),
}
const receipt = bankDetail.extend({
  ...active,
  ref_number: documentNumber,
  amount,
  payback: zero.nullish(),
  overpayment: z.null().optional(),
  fees: z.array(z.unknown()).max(0),
  // These names use Kledo's wire spelling. The top-level field can be zero
  // even when a deduction exists in the list.
  witholding_amount: zero.nullish(),
  witholdings: z
    .array(
      z.object({
        id,
        tran_id: id,
        witholding_amount: amount,
        ...currency,
      }),
    )
    .max(100),
})

const relation = z.object({
  ...active,
  ...currency,
  id,
  trans_type_id: id.pipe(z.enum(['17', '23'])),
  bank_account_id: id,
  status_id: id,
  trans_date: z.string().date(),
  ref_number: documentNumber,
  amount,
  amount_after_tax: amount,
  payback: zero.nullish(),
})
const invoice = z.object({
  ...active,
  ...currency,
  id,
  trans_type_id: id.pipe(z.literal('5')),
  status_id: id.pipe(z.enum(['2', '3'])),
  trans_date: z.string().date(),
  ref_number: documentNumber,
  relations: z.array(z.object({ id }).passthrough()),
})

const order = invoice.extend({
  trans_type_id: id.pipe(z.literal('6')),
  status_id: id.pipe(z.enum(['5', '6', '7'])),
  transactions: z.array(z.object({ id }).passthrough()),
})
const depositDetail = receipt.extend({
  fees: z.array(z.unknown()).max(0).optional(),
  witholdings: receipt.shape.witholdings.max(0),
  items: bankDetail.shape.items.length(1),
})
const depositTransaction = relation.omit({ amount: true }).extend({
  trans_type_id: id.pipe(z.literal('23')),
  business_tran_id: id,
  currency_id: currencyId.nullish(),
})

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', 'Cannot verify customer receipt: ' + reason)
}

export async function salesCashIn(
  report: 'invoice_cash_in' | 'customer_cash_in',
  period: Period,
  readPage: ReadLedgerPage,
  readDetail: ReadCashDetail,
  baseCurrency?: string,
) {
  const {
    payments,
    accountCount,
    excludedInvalidCount,
    verifyDetail,
    checkCurrency,
    money,
    budget,
  } = await readCashLedger(
    report === 'customer_cash_in' ? '17,23' : '17',
    period,
    readPage,
    baseCurrency,
  )
  const docs = new Map<string, Promise<z.infer<typeof invoice>>>()
  const orders = new Map<string, Promise<z.infer<typeof order>>>()
  const paymentNumbers = new Set<string>()

  async function resolve(row: Payment) {
    budget()
    const raw = await readDetail('finance/bankTrans', row.id)
    const deposit = row.trans_type_id === '23'
    const detail = deposit ? depositDetail.parse(raw) : receipt.parse(raw)
    const bankStatementLinked = verifyDetail(row, detail)
    if (
      (row.ref_number != null && detail.ref_number !== row.ref_number) ||
      paymentNumbers.has(detail.ref_number)
    ) {
      mismatch('inconsistent receipt number')
    }
    paymentNumbers.add(detail.ref_number)
    let withheld = '0'
    const deductions = new Set<string>()
    for (const entry of detail.witholdings) {
      checkCurrency(entry)
      if (
        entry.tran_id !== row.id ||
        deductions.has(entry.id) ||
        compareDecimals(entry.witholding_amount, '0') <= 0
      ) {
        mismatch('ambiguous withholding')
      }
      deductions.add(entry.id)
      withheld = addDecimals(withheld, entry.witholding_amount)
    }
    const allocations = []
    const seen = new Set<string>()
    let gross = '0'
    for (const item of detail.items) {
      checkCurrency(item)
      const documentId = item.finance_account_id
      if (
        item.trans_type_id !== row.trans_type_id ||
        item.tran_id !== row.id ||
        seen.has(documentId) ||
        compareDecimals(item.amount_after_tax, '0') <= 0
      ) {
        mismatch('ambiguous allocation')
      }
      seen.add(documentId)
      async function loadDocument() {
        if (deposit) {
          let pending = orders.get(documentId)
          if (!pending) {
            budget()
            pending = readDetail('finance/orders', documentId).then((body) => order.parse(body))
            orders.set(documentId, pending)
          }
          return pending
        }
        let pending = docs.get(documentId)
        if (!pending) {
          budget()
          pending = readDetail('finance/invoices', documentId).then((body) => invoice.parse(body))
          docs.set(documentId, pending)
        }
        return pending
      }
      const doc = await loadDocument()
      checkCurrency(doc)
      const links = doc.relations.filter((link) => link.id === row.id)
      if (doc.id !== documentId || links.length !== 1)
        mismatch('missing or duplicate reciprocal receipt')
      // The relation describes the whole posting. Only the bank item
      // identifies the share applied to this invoice.
      const link = relation.parse(links[0])
      checkCurrency(link)
      if (
        link.trans_type_id !== row.trans_type_id ||
        link.ref_number !== detail.ref_number ||
        link.bank_account_id !== row.bank_account_id ||
        link.status_id !== row.status_id ||
        link.trans_date !== row.trans_date ||
        compareDecimals(link.amount, detail.amount) !== 0 ||
        compareDecimals(link.amount_after_tax, row.amount_after_tax) !== 0
      ) {
        mismatch('document relation disagrees with ledger')
      }
      gross = addDecimals(gross, item.amount_after_tax)
      const allocation = { documentNumber: doc.ref_number, amount: money(item.amount_after_tax) }
      if ('transactions' in doc) {
        const children = doc.transactions.filter((child) => child.id === row.id)
        if (children.length !== 1) mismatch('missing or duplicate sales order deposit')
        const child = depositTransaction.parse(children[0])
        checkCurrency(child)
        if (
          child.business_tran_id !== doc.id ||
          child.ref_number !== link.ref_number ||
          child.trans_date !== link.trans_date ||
          child.bank_account_id !== link.bank_account_id ||
          child.status_id !== link.status_id ||
          compareDecimals(child.amount_after_tax, row.amount_after_tax) !== 0
        ) {
          mismatch('deposit disagrees with order transaction')
        }
        allocations.push({ ...allocation, orderId: doc.id, orderDate: doc.trans_date })
      } else {
        allocations.push({ ...allocation, invoiceId: doc.id, invoiceDate: doc.trans_date })
      }
    }
    if (
      compareDecimals(gross, detail.amount) !== 0 ||
      compareDecimals(subtractDecimals(gross, withheld), row.amount_after_tax) !== 0
    ) {
      mismatch('allocations less withholding do not match cash received')
    }
    return {
      deposit,
      event: {
        id: row.id,
        documentNumber: detail.ref_number,
        transactionDate: row.trans_date,
        bankAccountId: row.bank_account_id,
        statusId: row.status_id,
        bankStatementLinked,
        amount: money(row.amount_after_tax),
        grossAllocated: money(gross),
        withheld: money(withheld),
        allocations,
      },
    }
  }

  const receipts = await inBatches(payments, resolve)
  const events = receipts.map(({ event }) => event)
  function summarize(rows: typeof events) {
    const sum = (field: 'amount' | 'grossAllocated' | 'withheld') =>
      money(rows.reduce((total, event) => addDecimals(total, String(event[field].amount)), '0'))
    return {
      eventCount: rows.length,
      total: sum('amount'),
      grossAllocated: sum('grossAllocated'),
      withheld: sum('withheld'),
    }
  }
  const summary = { accountCount, excludedInvalidCount, ...summarize(events) }
  if (report === 'invoice_cash_in') return { ...summary, invoiceCount: docs.size, events }
  const invoiceEvents = receipts.filter(({ deposit }) => !deposit).map(({ event }) => event)
  const deposits = receipts.filter(({ deposit }) => deposit).map(({ event }) => event)
  return {
    ...summary,
    invoicePayments: {
      ...summarize(invoiceEvents),
      invoiceCount: docs.size,
      events: invoiceEvents,
    },
    salesOrderDeposits: { ...summarize(deposits), orderCount: orders.size, events: deposits },
  }
}
