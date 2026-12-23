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

type Expense = z.infer<typeof expense>

function mismatch(reason: string): never {
  throw new KledoError('SCHEMA_MISMATCH', `Cannot verify expense cash out: ${reason}`)
}

export async function expenseCashOut(
  period: Period,
  readPage: ReadLedgerPage,
  readDetail: ReadCashDetail,
  expenseBaseCurrency?: string,
) {
  const {
    payments,
    accountCount,
    excludedInvalidCount,
    checkCurrency,
    verifyDetail,
    money,
    budget,
  } = await readCashLedger('15', period, readPage, expenseBaseCurrency)
  const expenses = new Map<string, Promise<Expense>>()
  const resolve = async (row: Payment) => {
    budget()
    const detail = bankDetail.parse(await readDetail('finance/bankTrans', row.id))
    const bankStatementLinked = verifyDetail(row, detail)
    const allocations = []
    const allocated = new Set<string>()
    let sum = '0'
    for (const item of detail.items) {
      checkCurrency(item)
      // Only a type-15 item with a reciprocal child transaction proves the
      // expense link. Neither a memo nor the default pay-from account suffices.
      const expenseId = item.finance_account_id
      if (item.trans_type_id !== '15' || item.tran_id !== row.id || allocated.has(expenseId))
        mismatch('ambiguous allocation')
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
    return {
      id: row.id,
      transactionDate: row.trans_date,
      bankAccountId: row.bank_account_id,
      statusId: row.status_id,
      bankStatementLinked,
      amount: money(subtractDecimals('0', row.amount_after_tax)),
      allocations,
    }
  }

  const events = await inBatches(payments, resolve)
  const total = payments.reduce((sum, row) => subtractDecimals(sum, row.amount_after_tax), '0')
  return {
    accountCount,
    excludedInvalidCount,
    eventCount: events.length,
    total: money(total),
    events,
  }
}
