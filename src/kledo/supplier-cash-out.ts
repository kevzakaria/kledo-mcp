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

const number = z.string().trim().min(1).max(200)
const zero = amount.refine((n) => compareDecimals(n, '0') === 0)
const positive = amount.refine((n) => compareDecimals(n, '0') > 0)
const active = {
  valid: z.literal(true).optional(),
  reversed: z.literal(false).optional(),
  voided: z.literal(false).optional(),
  deleted_at: z.null().optional(),
}
const allocation = z.object({ invoice_id: id, ref_number: number, amount: positive })
const debit = bankDetail.extend({
  ...active,
  contact_id: id,
  ref_number: number.nullish(),
  amount,
  payback: zero.nullish(),
  witholding_amount: zero.nullish(),
  additional_discount_amount: zero.nullish(),
  witholdings: z.array(z.unknown()).max(0),
  fees: z.array(z.unknown()).max(0).optional(),
  items: bankDetail.shape.items.length(1),
})
const individual = debit.extend({
  trans_type_id: id.pipe(z.literal('16')),
  ref_number: number,
  allocations: z.array(allocation).max(0).nullish(),
})
const batch = debit.extend({
  trans_type_id: id.pipe(z.literal('241')),
  allocations: z.array(allocation).min(1).max(100),
})
const invoice = z.object({
  ...active,
  ...currencyFields,
  currency_id: currencyId.nullish(),
  currency_rate: amount.nullish(),
  id,
  contact_id: id,
  ref_number: number,
  trans_date: z.string().date(),
  amount_after_tax: positive,
})
const document = invoice.extend({
  currency_id: currencyId,
  currency_rate: amount,
  status_id: id.pipe(z.enum(['2', '3'])),
})
const member = z.object({ id }).passthrough()
const purchase = document.extend({
  trans_type_id: id.pipe(z.literal('3')),
  relations: z.array(member),
})
const joined = document.extend({
  trans_type_id: id.pipe(z.literal('240')),
  transactions: z.array(member),
  items: z
    .array(
      bankDetail.shape.items.element.extend({
        trans_type_id: id.pipe(z.literal('240')),
        amount_after_tax: positive,
        invoice,
      }),
    )
    .min(1)
    .max(100),
})
const link = z.object({
  ...active,
  ...currencyFields,
  id,
  trans_type_id: id,
  bank_account_id: id,
  status_id: id,
  trans_date: z.string().date(),
  amount_after_tax: positive,
  payback: zero.nullish(),
  currency_id: currencyId.nullish(),
  currency_rate: amount,
})
const paymentLink = link.extend({ contact_id: id, ref_number: number, amount })
const joinedLink = link.extend({ business_tran_id: id, contact_id: id.nullish() })

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', 'Cannot verify supplier payment: ' + reason)
}

export async function supplierCashOut(
  contactIds: string[],
  period: Period,
  readPage: ReadLedgerPage,
  readDetail: ReadCashDetail,
  baseCurrency?: string,
) {
  const {
    payments,
    accountCount,
    excludedInvalidCount,
    checkCurrency,
    verifyDetail,
    money,
    budget,
  } = await readCashLedger('16,241', period, readPage, baseCurrency, new Set(contactIds))
  const documents = new Map<string, Promise<z.infer<typeof joined> | z.infer<typeof purchase>>>()
  const applied = new Map<string, { contactId: string; ref: string; amount: string }>()
  async function resolve(row: Payment) {
    budget()
    const raw = await readDetail('finance/bankTrans', row.id)
    const isBatch = row.trans_type_id === '241'
    const detail = isBatch ? batch.parse(raw) : individual.parse(raw)
    const bankStatementLinked = verifyDetail(row, detail)
    const contactId = id.parse(row.contact_id)
    const value = subtractDecimals('0', row.amount_after_tax)
    const item = detail.items[0]!
    checkCurrency(item)
    if (
      detail.contact_id !== contactId ||
      (row.ref_number != null && row.ref_number !== detail.ref_number) ||
      compareDecimals(detail.amount, row.amount_after_tax) !== 0 ||
      item.tran_id !== row.id ||
      item.trans_type_id !== row.trans_type_id ||
      compareDecimals(item.amount_after_tax, value) !== 0
    )
      mismatch('bank item or contact disagrees with debit')

    const documentId = item.finance_account_id
    const key = row.trans_type_id + '/' + documentId
    let pending = documents.get(key)
    if (!pending) {
      budget()
      pending = isBatch
        ? readDetail('finance/joinedPurchaseInvoices', documentId).then((body) =>
            joined.parse(body),
          )
        : readDetail('finance/purchaseInvoices', documentId).then((body) => purchase.parse(body))
      documents.set(key, pending)
    }
    const doc = await pending
    checkCurrency(doc)
    if (
      doc.id !== documentId ||
      doc.contact_id !== contactId ||
      compareDecimals(value, doc.amount_after_tax) > 0
    )
      mismatch('wrong supplier document')
    const candidates = ('transactions' in doc ? doc.transactions : doc.relations).filter(
      (x) => x.id === row.id,
    )
    if (candidates.length !== 1) mismatch('missing or duplicate reciprocal payment')
    const child = isBatch ? joinedLink.parse(candidates[0]) : paymentLink.parse(candidates[0])
    checkCurrency(child)
    if (
      child.trans_type_id !== row.trans_type_id ||
      child.trans_date !== row.trans_date ||
      child.bank_account_id !== row.bank_account_id ||
      child.status_id !== row.status_id ||
      (child.contact_id != null && child.contact_id !== contactId) ||
      compareDecimals(child.amount_after_tax, value) !== 0 ||
      ('business_tran_id' in child
        ? child.business_tran_id !== doc.id
        : child.ref_number !== detail.ref_number ||
          compareDecimals(child.amount, row.amount_after_tax) !== 0)
    )
      mismatch('payment disagrees with supplier document')

    function apply(pi: z.infer<typeof invoice>, amount: string) {
      checkCurrency(pi)
      const previous = applied.get(pi.id)
      const cumulative = addDecimals(previous?.amount ?? '0', amount)
      if (
        pi.contact_id !== contactId ||
        (previous && (previous.contactId !== contactId || previous.ref !== pi.ref_number)) ||
        compareDecimals(cumulative, pi.amount_after_tax) > 0
      )
        mismatch('wrong invoice contact or amount')
      applied.set(pi.id, { contactId, ref: pi.ref_number, amount: cumulative })
      return {
        invoiceId: pi.id,
        documentNumber: pi.ref_number,
        invoiceDate: pi.trans_date,
        amount: money(amount),
      }
    }
    const allocations = []
    if (detail.trans_type_id === '241' && 'items' in doc) {
      // Bank items identify the joined document. Only the debit's own
      // allocations describe which invoices this instalment actually paid.
      const members = new Map<string, (typeof doc.items)[number]>()
      for (const member of doc.items) {
        checkCurrency(member)
        if (
          member.tran_id !== doc.id ||
          member.finance_account_id !== member.invoice.id ||
          member.invoice.contact_id !== contactId ||
          members.has(member.invoice.id)
        )
          mismatch('ambiguous batch member')
        members.set(member.invoice.id, member)
      }
      let sum = '0'
      for (const part of detail.allocations) {
        const member = members.get(part.invoice_id)
        if (
          !member ||
          member.invoice.ref_number !== part.ref_number ||
          compareDecimals(part.amount, member.amount_after_tax) > 0
        )
          mismatch('duplicate or unrelated allocation')
        members.delete(part.invoice_id)
        sum = addDecimals(sum, part.amount)
        allocations.push(apply(member.invoice, part.amount))
      }
      if (compareDecimals(sum, value) !== 0) mismatch('batch allocations do not balance')
    } else if (detail.trans_type_id === '16' && 'relations' in doc) {
      allocations.push(apply(doc, value))
    } else mismatch('unexpected document type')
    return {
      id: row.id,
      contactId,
      transactionTypeId: row.trans_type_id,
      transactionDate: row.trans_date,
      bankAccountId: row.bank_account_id,
      bankStatementLinked,
      amount: money(value),
      paymentNumber: detail.ref_number ?? null,
      joinedInvoiceNumber: isBatch ? doc.ref_number : null,
      allocations,
    }
  }
  const events = await inBatches(payments, resolve)
  function summarize(rows: typeof events) {
    return {
      eventCount: rows.length,
      invoiceCount: new Set(rows.flatMap((e) => e.allocations.map((a) => a.invoiceId))).size,
      total: money(rows.reduce((sum, e) => addDecimals(sum, String(e.amount.amount)), '0')),
    }
  }
  return {
    accountCount,
    excludedInvalidCount,
    ...summarize(events),
    individualPayments: summarize(events.filter((e) => e.transactionTypeId === '16')),
    batchPayments: summarize(events.filter((e) => e.transactionTypeId === '241')),
    events,
  }
}
