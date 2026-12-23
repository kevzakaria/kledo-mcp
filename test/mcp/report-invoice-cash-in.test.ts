import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../src/server/create-server.js'

const period = { from: '2026-03-01', to: '2026-03-31' }
const currency = { currency_id: 0, currency_rate: 1 }
const account = { id: 81, finance_account_category_id: 1, currency_id: null }
const credit = {
  ...currency,
  id: 201,
  ref_number: 'IP/DEMO/01',
  trans_type_id: 17,
  trans_date: period.from,
  status_id: 31,
  amount_after_tax: '97.0025',
  valid: true,
}
const item = {
  tran_id: 201,
  finance_account_id: 301,
  trans_type_id: 17,
  amount_after_tax: '100.0025',
}
const withheld = { ...currency, id: 41, tran_id: 201, witholding_amount: '3.00' }
const link = { ...credit, bank_account_id: 81, amount: '100.0025' }
const payment = {
  ...link,
  bank_statement_id: null,
  bank_statements: [],
  witholding_amount: 0,
  witholdings: [withheld],
  fees: [],
  items: [item],
  memo: 'private fixture',
}
const invoice = {
  ...currency,
  id: 301,
  trans_type_id: 5,
  ref_number: 'INV/DEMO/01',
  trans_date: '2026-01-21',
  payment_date: '2026-02-01',
  paid_date: null,
  status_id: 2,
  due: 50,
  amount_after_tax: 300,
  relations: [{ id: 200, trans_type_id: 17 }, link],
  contact: { name: 'private fixture' },
}
const accounts =
  '/api/v1/finance/accounts?finance_account_category_id=1&include_archive=1&per_page=100&page=1'
const bank = (id = 81, n = 1) =>
  `/api/v1/finance/bankTrans?bank_account_id=${id}&date_from=${period.from}&date_to=${period.to}&trans_type_ids=17&per_page=100&page=${n}`
const detail = '/api/v1/finance/bankTrans/201'
const doc = '/api/v1/finance/invoices/301'
const page = (data: object[]) => ({
  current_page: 1,
  last_page: 1,
  per_page: 100,
  total: data.length,
  data,
})
const reads: string[] = []
let fixtures: Record<string, object>
const upstream = createServer((req, res) => {
  const path = req.url ?? ''
  reads.push(path)
  if (req.method !== 'GET' || !fixtures[path]) {
    res.writeHead(403).end()
    return
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ success: true, data: fixtures[path] }))
})
const client = new Client(
  { name: 'invoice-cash-test', version: '1.0.0' },
  { versionNegotiation: { mode: { pin: '2026-07-28' } } },
)
let server: { close(): Promise<void> }
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address() as AddressInfo
  const gateway = createKledoHttpGateway({
    baseUrl: new URL(`http://127.0.0.1:${port}/api/v1/`),
    allowInsecureLoopback: true,
    token: 'fixture',
    invoiceBaseCurrency: 'SGD',
    expenseBaseCurrency: 'EUR',
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  server = serveStdio(() => createKledoMcpServer({ gateway }), { legacy: 'reject', transport: b })
  await client.connect(a)
})
afterAll(async () => {
  await Promise.allSettled([client.close(), server.close()])
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})
beforeEach(() => {
  reads.length = 0
  fixtures = {
    [accounts]: page([account]),
    [bank()]: page([credit]),
    [detail]: payment,
    [doc]: invoice,
  }
})
async function run(params: Record<string, unknown> = {}) {
  const result = await client.callTool({
    name: 'kledo_report',
    arguments: { report: 'invoice_cash_in', period, ...params },
  })
  expect(JSON.stringify(result)).not.toContain('private fixture')
  return result
}
describe('invoice cash in', () => {
  it('counts only the net receipt on a still open older invoice with withholding', async () => {
    expect((await run()).structuredContent).toMatchObject({
      data: {
        accountCount: 1,
        eventCount: 1,
        invoiceCount: 1,
        excludedInvalidCount: 0,
        total: { amount: '97.0025', currency: 'SGD' },
        grossAllocated: { amount: '100.0025' },
        withheld: { amount: '3.00' },
        events: [
          {
            transactionDate: period.from,
            documentNumber: 'IP/DEMO/01',
            bankStatementLinked: false,
            allocations: [
              {
                invoiceId: '301',
                documentNumber: 'INV/DEMO/01',
                invoiceDate: '2026-01-21',
                amount: { amount: '100.0025' },
              },
            ],
          },
        ],
      },
      provenance: {
        transactionTypeId: '17',
        dateBasis: 'trans_date',
        cashAmount: 'amount_after_tax',
      },
      meta: {
        complete: true,
        warnings: expect.arrayContaining([expect.stringMatching(/bank settlement/)]),
      },
    })
    expect(reads).toEqual([accounts, bank(), detail, doc])
  })
  it('counts two instalments once each, reuses the invoice and excludes invalid credits', async () => {
    const second = {
      ...link,
      id: 202,
      trans_date: period.to,
      ref_number: 'IP/DEMO/02',
      amount: '2.25',
      amount_after_tax: '2.25',
    }
    fixtures[bank()] = page([credit, second, { ...credit, id: 203, valid: false }])
    fixtures[doc] = { ...invoice, relations: [link, second] }
    fixtures['/api/v1/finance/bankTrans/202'] = {
      ...payment,
      ...second,
      bank_statement_id: 71,
      witholdings: [],
      items: [{ ...item, tran_id: 202, amount_after_tax: '2.25' }],
    }
    expect((await run()).structuredContent).toMatchObject({
      data: {
        invoiceCount: 1,
        eventCount: 2,
        excludedInvalidCount: 1,
        total: { amount: '99.2525' },
        events: [{ bankStatementLinked: true }, { bankStatementLinked: false }],
      },
    })
    expect(reads.filter((r) => r === doc)).toHaveLength(1)
  })
  it('counts a receipt covering two invoices once without apportioning its withholding', async () => {
    fixtures[detail] = {
      ...payment,
      items: [
        { ...item, amount_after_tax: '60' },
        { ...item, finance_account_id: 302, amount_after_tax: '40.0025' },
      ],
    }
    fixtures['/api/v1/finance/invoices/302'] = {
      ...invoice,
      id: 302,
      ref_number: 'INV/DEMO/02',
      status_id: 3,
    }
    expect((await run()).structuredContent).toMatchObject({
      data: {
        eventCount: 1,
        invoiceCount: 2,
        total: { amount: '97.0025' },
        events: [{ allocations: [{ invoiceId: '301' }, { invoiceId: '302' }] }],
      },
    })
  })
  it('reads every page and distinguishes an empty period from no access', async () => {
    const canceled = Array.from({ length: 100 }, (_, i) => ({
      ...credit,
      id: 500 + i,
      valid: false,
    }))
    fixtures[bank()] = { ...page(canceled), total: 101, last_page: 2 }
    fixtures[bank(81, 2)] = { ...page([credit]), current_page: 2, total: 101, last_page: 2 }
    expect((await run()).structuredContent).toMatchObject({
      data: { eventCount: 1, excludedInvalidCount: 100 },
    })
    fixtures[bank()] = page([])
    expect((await run()).structuredContent).toMatchObject({
      data: { eventCount: 0, total: { amount: '0', currency: null } },
    })
    delete fixtures[bank()]
    const denied = await run()
    expect(denied.structuredContent).toBeUndefined()
    expect(JSON.stringify(denied.content)).toContain('FORBIDDEN')
  })
  it('rejects document date filters before any reads', async () => {
    expect((await run({ dateBasis: 'paid_date' })).isError).toBe(true)
    expect(reads).toEqual([])
  })
  it.each([
    ['sales order deposit with IP number', bank(), page([{ ...credit, trans_type_id: 23 }])],
    ['out of period', bank(), page([{ ...credit, trans_date: '2026-02-28' }])],
    ['debit', bank(), page([{ ...credit, amount_after_tax: -5 }])],
    ['reversal', bank(), page([{ ...credit, reversed: true }])],
    ['duplicate credit', bank(), page([credit, credit])],
    ['missing account', accounts, page([])],
    ['missing detail on second page', bank(), { ...page([credit]), total: 2 }],
    ['converted', detail, { ...payment, currency_rate: 2 }],
    ['currency conflict', detail, { ...payment, currency_code: 'USD' }],
    ['unbalanced net', detail, { ...payment, witholdings: [] }],
    ['payback', detail, { ...payment, payback: 1 }],
    ['fee', detail, { ...payment, fees: [{ amount: 2 }] }],
    ['duplicate withholding', detail, { ...payment, witholdings: [withheld, withheld] }],
    ['unrelated withholding', detail, { ...payment, witholdings: [{ ...withheld, tran_id: 9 }] }],
    ['zero ledger allocation', detail, { ...payment, items: [] }],
    ['same allocation twice', detail, { ...payment, items: [item, item] }],
    ['wrong allocation type', detail, { ...payment, items: [{ ...item, trans_type_id: 15 }] }],
    ['wrong bank', detail, { ...payment, bank_account_id: 82 }],
    ['no reciprocal link', doc, { ...invoice, relations: [] }],
    ['duplicate reciprocal link', doc, { ...invoice, relations: [link, link] }],
    ['wrong related net', doc, { ...invoice, relations: [{ ...link, amount_after_tax: 100 }] }],
    ['wrong related gross', doc, { ...invoice, relations: [{ ...link, amount: 90 }] }],
    ['unverified invoice', doc, { ...invoice, trans_type_id: 6 }],
  ] as const)('rejects %s without partial results', async (_, path, value) => {
    fixtures[path] = value
    const result = await run()
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('SCHEMA_MISMATCH')
  })
})

describe('customer cash in', () => {
  const request = { report: 'customer_cash_in' }
  const ledger = bank().replace('=17&', '=17%2C23&')
  const dpPath = '/api/v1/finance/bankTrans/202'
  const orderPath = '/api/v1/finance/orders/302'
  const dpLink = {
    ...link,
    id: 202,
    trans_type_id: 23,
    trans_date: period.to,
    ref_number: 'IP/DEMO/02',
    amount: '7.25',
    amount_after_tax: '7.25',
  }
  const dpItem = {
    ...item,
    tran_id: 202,
    finance_account_id: 302,
    trans_type_id: 23,
    amount_after_tax: '7.25',
  }
  const deposit = { ...payment, ...dpLink, fees: undefined, witholdings: [], items: [dpItem] }
  const transaction = { ...dpLink, business_tran_id: 302 }
  const order = {
    ...invoice,
    id: 302,
    ref_number: 'SO/DEMO/01',
    trans_type_id: 6,
    status_id: 5,
    relations: [dpLink],
    transactions: [transaction],
  }
  beforeEach(() => {
    fixtures[ledger] = page([credit, dpLink])
    fixtures[dpPath] = deposit
    fixtures[orderPath] = order
  })
  it('splits receipts with the same prefix by posting type and counts deposits only once', async () => {
    expect((await run(request)).structuredContent).toMatchObject({
      report: request.report,
      data: {
        eventCount: 2,
        total: { amount: '104.2525', currency: 'SGD' },
        grossAllocated: { amount: '107.2525' },
        withheld: { amount: '3.00' },
        invoicePayments: {
          eventCount: 1,
          invoiceCount: 1,
          total: { amount: '97.0025' },
          events: [{ id: '201' }],
        },
        salesOrderDeposits: {
          eventCount: 1,
          orderCount: 1,
          total: { amount: '7.25' },
          events: [
            {
              id: '202',
              transactionDate: period.to,
              allocations: [
                { orderId: '302', documentNumber: 'SO/DEMO/01', amount: { amount: '7.25' } },
              ],
            },
          ],
        },
      },
      provenance: { transactionTypeIds: ['17', '23'], dateBasis: 'trans_date' },
      meta: { complete: true },
    })
    expect(reads).toContain(ledger)
    expect(reads.filter((r) => r === orderPath)).toHaveLength(1)
  })
  it('returns both buckets for an empty period or a deposit without invoices', async () => {
    fixtures[ledger] = page([])
    expect((await run(request)).structuredContent).toMatchObject({
      data: {
        total: { amount: '0', currency: null },
        invoicePayments: { events: [] },
        salesOrderDeposits: { events: [] },
      },
    })
    fixtures[ledger] = page([dpLink])
    expect((await run(request)).structuredContent).toMatchObject({
      data: {
        total: { amount: '7.25' },
        invoicePayments: { events: [], total: { amount: '0', currency: 'SGD' } },
        salesOrderDeposits: { orderCount: 1 },
      },
    })
    expect(reads).not.toContain(doc)
  })
  it('never returns just the invoice subtotal when the order is inaccessible', async () => {
    delete fixtures[orderPath]
    const result = await run(request)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('FORBIDDEN')
  })
  it.each([
    ['duplicate receipt ID', ledger, page([credit, { ...dpLink, id: 201 }])],
    ['transfer', ledger, page([credit, { ...dpLink, trans_type_id: 13 }])],
    ['expense', ledger, page([credit, { ...dpLink, trans_type_id: 15 }])],
    ['two order allocations', dpPath, { ...deposit, items: [dpItem, dpItem] }],
    ['deposit fee', dpPath, { ...deposit, fees: [{ amount: 1 }] }],
    ['deposit deduction', dpPath, { ...deposit, witholdings: [{ ...withheld, tran_id: 202 }] }],
    ['unrelated invoice', orderPath, { ...order, trans_type_id: 5 }],
    ['different currency', orderPath, { ...order, currency_code: 'USD' }],
    ['missing reciprocal link', orderPath, { ...order, relations: [] }],
    ['missing transaction', orderPath, { ...order, transactions: [] }],
    [
      'duplicate order transaction',
      orderPath,
      { ...order, transactions: [transaction, transaction] },
    ],
    [
      'wrong parent',
      orderPath,
      { ...order, transactions: [{ ...transaction, business_tran_id: 303 }] },
    ],
    [
      'different credit amount',
      orderPath,
      { ...order, transactions: [{ ...transaction, amount_after_tax: 10 }] },
    ],
  ] as const)('rejects %s without partial totals', async (_, path, value) => {
    fixtures[path] = value
    const result = await run(request)
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('SCHEMA_MISMATCH')
  })
})
