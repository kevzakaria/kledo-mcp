import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { describe, expect, it } from 'vitest'

import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../src/server/create-server.js'

const period = { from: '2026-08-01', to: '2026-08-31' }
const accounts = [
  { id: 8, finance_account_category_id: 1, currency_id: null },
  { id: 9, finance_account_category_id: 1, is_archive: 1 },
]
const debit = {
  id: 701,
  trans_date: period.to,
  status_id: 31,
  trans_type_id: 15,
  amount_after_tax: '-12.0125',
  currency_id: 0,
  currency_rate: 1,
  valid: true,
  memo: 'private fixture memo',
}
const allocation = {
  tran_id: 701,
  trans_type_id: 15,
  finance_account_id: 501,
  amount_after_tax: '12.0125',
}
const payment = {
  ...debit,
  bank_account_id: 8,
  bank_statement_id: null,
  bank_statements: [],
  items: [allocation],
}
const child = {
  id: 701,
  trans_date: period.to,
  trans_type_id: 15,
  status_id: 31,
  business_tran_id: 501,
  amount_after_tax: '12.0125',
  bank_account_id: 8,
}
const older = { ...child, id: 601, trans_date: '2026-07-12', amount_after_tax: '10' }
const expense = {
  id: 501,
  trans_type_id: 1,
  trans_date: '2026-07-01',
  ref_number: 'EXP/FIXTURE/501',
  payment_date: older.trans_date,
  paid_date: period.to,
  amount_after_tax: '22.0125',
  currency_id: 0,
  currency_rate: '1.000000',
  transactions: [older, child],
}
const page = (data: object[]) => ({
  current_page: 1,
  last_page: 1,
  per_page: 100,
  total: data.length,
  data,
})
const cash =
  '/api/v1/finance/accounts?finance_account_category_id=1&include_archive=1&per_page=100&page=1'
const bank = (id: number, n = 1) =>
  `/api/v1/finance/bankTrans?bank_account_id=${id}&date_from=${period.from}&date_to=${period.to}&trans_type_ids=15&per_page=100&page=${n}`
const detail = '/api/v1/finance/bankTrans/701'
const document = '/api/v1/finance/expenses/501'

async function run(overrides: Record<string, object> = {}, expenseBaseCurrency?: string) {
  const fixtures: Record<string, object> = {
    [cash]: page(accounts),
    [bank(8)]: page([debit]),
    [bank(9)]: page([]),
    [detail]: payment,
    [document]: expense,
    ...overrides,
  }
  const reads: string[] = []
  const upstream = createServer((request, response) => {
    const path = request.url ?? ''
    reads.push(path)
    if (request.method !== 'GET' || !fixtures[path]) {
      response.writeHead(404).end()
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ success: true, data: fixtures[path] }))
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address() as AddressInfo
  const gateway = createKledoHttpGateway({
    baseUrl: new URL(`http://127.0.0.1:${port}/api/v1/`),
    token: 'fixture-secret',
    expenseBaseCurrency,
    allowInsecureLoopback: true,
  })
  const client = new Client(
    { name: 'kledo-mcp-contract-test', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const server = serveStdio(() => createKledoMcpServer({ gateway }), {
    legacy: 'reject',
    transport: serverTransport,
  })
  try {
    await client.connect(clientTransport)
    const result = await client.callTool({
      name: 'kledo_report',
      arguments: { report: 'expense_cash_out', period },
    })
    expect(JSON.stringify(result)).not.toContain('private fixture memo')
    return { result, reads }
  } finally {
    await Promise.allSettled([client.close(), server.close()])
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
}

describe('expense cash out by payment event date', () => {
  it('uses the verified base consistently for totals, payments and allocations', async () => {
    const { result } = await run({}, 'SGD')
    expect(result.structuredContent).toMatchObject({
      data: {
        total: { currency: 'SGD' },
        events: [
          { amount: { currency: 'SGD' }, allocations: [{ amount: { currency: 'SGD' } }] },
        ],
      },
    })
  })

  it('rejects a payment if its allocation contradicts the configured base', async () => {
    const { result } = await run(
      { [document]: { ...expense, transactions: [{ ...child, currency_code: 'USD' }] } },
      'SGD',
    )
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
  })

  it('counts both in-period instalments once, skips invalid postings and excludes the prior month', async () => {
    const first = {
      ...debit,
      id: 700,
      trans_date: period.from,
      amount_after_tax: '-0.0005',
      status_id: 32,
    }
    const { result, reads } = await run({
      [bank(8)]: page([debit, first]),
      [bank(9)]: page([{ ...debit, id: 702, status_id: 99, valid: false }]),
      '/api/v1/finance/bankTrans/700': {
        ...first,
        bank_account_id: 8,
        bank_statement_id: 41,
        items: [{ ...allocation, tran_id: 700, amount_after_tax: '0.0005' }],
      },
      [document]: {
        ...expense,
        amount_after_tax: '22.013',
        transactions: [older, child, { ...child, ...first, amount_after_tax: '0.0005' }],
      },
    })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toMatchObject({
      data: {
        accountCount: 2,
        excludedInvalidCount: 1,
        eventCount: 2,
        total: { amount: '12.0130', currency: null },
        events: [
          {
            id: '701',
            bankAccountId: '8',
            transactionDate: period.to,
            bankStatementLinked: false,
            amount: { amount: '12.0125' },
            allocations: [
              {
                expenseId: '501',
                expenseDate: expense.trans_date,
                documentNumber: 'EXP/FIXTURE/501',
              },
            ],
          },
          { id: '700', transactionDate: period.from, bankStatementLinked: true },
        ],
      },
      meta: {
        complete: true,
        warnings: expect.arrayContaining([expect.stringMatching(/settlement/)]),
      },
    })
    expect(reads.filter((path) => path === document)).toHaveLength(1)
    expect(reads).toHaveLength(6)
  })

  it('validates every allocation without counting a split debit twice', async () => {
    const { result } = await run({
      [detail]: {
        ...payment,
        items: [
          { ...allocation, amount_after_tax: '12' },
          { ...allocation, finance_account_id: 502, amount_after_tax: '0.0125' },
        ],
      },
      [document]: { ...expense, transactions: [{ ...child, amount_after_tax: '12' }] },
      '/api/v1/finance/expenses/502': {
        ...expense,
        id: 502,
        ref_number: null,
        transactions: [{ ...child, business_tran_id: 502, amount_after_tax: '0.0125' }],
      },
    })
    expect(result.structuredContent).toMatchObject({
      data: {
        eventCount: 1,
        total: { amount: '12.0125' },
        events: [{ allocations: [{ expenseId: '501' }, { expenseId: '502' }] }],
      },
    })
  })

  it('reads all pages of invalid entries before returning zero', async () => {
    const canceled = Array.from({ length: 100 }, (_, i) => ({ ...debit, id: i + 1, valid: false }))
    const { result, reads } = await run({
      [bank(8)]: { ...page(canceled), last_page: 2, total: 101 },
      [bank(8, 2)]: {
        ...page([{ ...debit, valid: false }]),
        current_page: 2,
        last_page: 2,
        total: 101,
      },
    })
    expect(reads).toContain(bank(8, 2))
    expect(result.structuredContent).toMatchObject({
      data: { eventCount: 0, excludedInvalidCount: 101, total: { amount: '0' } },
    })
  })

  it('keeps an explicit currency and an unknown statement link distinct from no link', async () => {
    const { result } = await run({
      [bank(8)]: page([{ ...debit, currency_id: 7, currency_code: 'USD' }]),
      [detail]: { ...payment, currency_id: 7, bank_statements: undefined },
      [document]: { ...expense, currency_id: 7 },
    })
    expect(result.structuredContent).toMatchObject({
      data: {
        total: { currencyId: '7', currency: 'USD', amount: '12.0125' },
        events: [{ bankStatementLinked: null }],
      },
    })
  })

  it('stops at the event limit before requesting any detail', async () => {
    const fullPage = Array.from({ length: 100 }, (_, i) => ({ ...debit, id: i + 1 }))
    const { result, reads } = await run({ [bank(8)]: page(fullPage), [bank(9)]: page([debit]) })
    expect(reads.sort()).toEqual([cash, bank(8), bank(9)].sort())
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('UPSTREAM_RESPONSE_TOO_LARGE')
  })

  it.each([
    ['no visible accounts', { [cash]: page([]) }],
    ['duplicate bank entry', { [bank(9)]: page([debit]) }],
    ['unexpected type', { [bank(8)]: page([{ ...debit, trans_type_id: 16 }]) }],
    ['out-of-period posting', { [bank(8)]: page([{ ...debit, trans_date: older.trans_date }]) }],
    ['unknown validity', { [bank(8)]: page([{ ...debit, valid: null }]) }],
    ['unexpected credit', { [bank(8)]: page([{ ...debit, amount_after_tax: 2 }]) }],
    ['unknown status', { [bank(8)]: page([{ ...debit, status_id: 99 }]) }],
    ['mixed currencies', { [bank(9)]: page([{ ...debit, id: 702, currency_id: 3 }]) }],
    ['partial codes', { [bank(9)]: page([{ ...debit, id: 702, currency_code: 'USD' }]) }],
    ['converted source', { [document]: { ...expense, currency_source_id: 2 } }],
    ['foreign allocation', { [detail]: { ...payment, items: [{ ...allocation, currency_id: 4 }] } }],
    ['wrong bank account', { [detail]: { ...payment, bank_account_id: 9 } }],
    ['canceled after the ledger read', { [detail]: { ...payment, valid: false } }],
    [
      'converted payment',
      { [document]: { ...expense, transactions: [{ ...child, currency_rate: 2 }] } },
    ],
    [
      'canceled allocation',
      { [document]: { ...expense, transactions: [{ ...child, valid: false }] } },
    ],
    ['payment without allocation', { [detail]: { ...payment, items: [] } }],
    [
      'unbalanced amount',
      { [detail]: { ...payment, items: [{ ...allocation, amount_after_tax: 4 }] } },
    ],
    ['missing reciprocal event', { [document]: { ...expense, transactions: [older] } }],
    ['duplicate child', { [document]: { ...expense, transactions: [child, child] } }],
    ['other expense', { [document]: { ...expense, id: 502 } }],
    ['incomplete pagination', { [bank(9)]: { ...page([]), total: 1 } }],
  ] as const)('rejects %s instead of returning a partial total', async (_, overrides) => {
    const { result } = await run(overrides)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('SCHEMA_MISMATCH')
  })
})
