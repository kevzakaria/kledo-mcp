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

const contactIds = ['71', '72']
const single = {
  ...currency,
  id: 201,
  ref_number: 'PP/DEMO/01',
  contact_id: 71,
  trans_type_id: 16,
  trans_date: period.from,
  status_id: 31,
  amount_after_tax: '-7.0025',
  valid: true,
}
const combined = {
  ...single,
  id: 202,
  contact_id: 72,
  ref_number: null,
  trans_type_id: 241,
  trans_date: period.to,
  amount_after_tax: '-10.50',
}
const item = {
  tran_id: 201,
  finance_account_id: 301,
  trans_type_id: 16,
  amount_after_tax: '7.0025',
}
const singleDetail = {
  ...single,
  bank_account_id: 81,
  amount: single.amount_after_tax,
  bank_statement_id: 19,
  items: [item],
  witholdings: [],
  fees: [],
  memo: 'private fixture',
}
const batchItem = {
  tran_id: 202,
  finance_account_id: 401,
  trans_type_id: 241,
  amount_after_tax: '10.50',
}
const parts = [
  { invoice_id: 302, ref_number: 'PI/DEMO/02', amount: '7.25' },
  { invoice_id: 303, ref_number: 'PI/DEMO/03', amount: '3.25' },
]
const batchDetail = {
  ...combined,
  bank_account_id: 81,
  amount: combined.amount_after_tax,
  bank_statement_id: null,
  bank_statements: [],
  items: [batchItem],
  witholdings: [],
  allocations: parts,
  desc: 'private fixture',
}
const relation = {
  ...single,
  bank_account_id: 81,
  amount: single.amount_after_tax,
  amount_after_tax: '7.0025',
}
const purchase = {
  ...currency,
  id: 301,
  contact_id: 71,
  status_id: 2,
  trans_type_id: 3,
  trans_date: '2026-01-02',
  ref_number: 'PI/DEMO/01',
  amount_after_tax: '17.25',
  relations: [relation],
}
const members = parts.map((p) => ({
  tran_id: 401,
  finance_account_id: p.invoice_id,
  trans_type_id: 240,
  amount_after_tax: p.amount,
  invoice: {
    id: p.invoice_id,
    contact_id: 72,
    ref_number: p.ref_number,
    amount_after_tax: p.amount,
    trans_date: '2026-01-03',
  },
}))
const child = {
  id: 202,
  bank_account_id: 81,
  trans_type_id: 241,
  trans_date: period.to,
  amount_after_tax: '10.50',
  business_tran_id: 401,
  currency_rate: '1',
  status_id: 31,
}
const joined = {
  ...currency,
  id: 401,
  contact_id: 72,
  status_id: 3,
  trans_type_id: 240,
  trans_date: period.to,
  ref_number: 'JPI/DEMO/01',
  amount_after_tax: '10.50',
  items: members,
  transactions: [child],
}
const doc = '/api/v1/finance/purchaseInvoices/301'
const group = '/api/v1/finance/joinedPurchaseInvoices/401'
const payment = '/api/v1/finance/bankTrans/201'
const batch = '/api/v1/finance/bankTrans/202'
const accounts =
  '/api/v1/finance/accounts?finance_account_category_id=1&include_archive=1&per_page=100&page=1'
const bank = (id = 81, n = 1) =>
  `/api/v1/finance/bankTrans?bank_account_id=${id}&date_from=${period.from}&date_to=${period.to}&trans_type_ids=16%2C241&per_page=100&page=${n}`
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
  { name: 'supplier-cash-test', version: '1.0.0' },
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

    [bank()]: page([
      combined,
      single,
      { ...single, id: 203, contact_id: 73 },
      { ...single, id: 204, valid: false },
    ]),
    [payment]: singleDetail,
    [batch]: batchDetail,
    [doc]: purchase,
    [group]: joined,
  }
})
async function run(params: Record<string, unknown> = {}) {
  const result = await client.callTool({
    name: 'kledo_report',
    arguments: { report: 'supplier_cash_out', period, contactIds, ...params },
  })
  expect(JSON.stringify(result)).not.toContain('private fixture')
  return result
}
describe('supplier cash out', () => {
  it('counts a partial individual payment and a batch once each with exact decimals', async () => {
    expect((await run()).structuredContent).toMatchObject({
      parameters: { contactIds, period },
      data: {
        eventCount: 2,
        invoiceCount: 3,
        excludedInvalidCount: 1,
        total: { currency: 'SGD', amount: '17.5025' },
        individualPayments: { eventCount: 1, invoiceCount: 1, total: { amount: '7.0025' } },
        batchPayments: { eventCount: 1, invoiceCount: 2, total: { amount: '10.50' } },
        events: [
          {
            id: '202',
            transactionTypeId: '241',
            contactId: '72',
            transactionDate: period.to,
            amount: { amount: '10.50' },
            paymentNumber: null,
            joinedInvoiceNumber: 'JPI/DEMO/01',
            bankStatementLinked: false,
            allocations: [
              { invoiceId: '302', documentNumber: 'PI/DEMO/02', amount: { amount: '7.25' } },
              { invoiceId: '303', amount: { amount: '3.25' } },
            ],
          },
          {
            id: '201',
            transactionTypeId: '16',
            contactId: '71',
            transactionDate: period.from,
            paymentNumber: single.ref_number,
            joinedInvoiceNumber: null,
            bankStatementLinked: true,
            allocations: [
              { invoiceId: '301', invoiceDate: purchase.trans_date, amount: { amount: '7.0025' } },
            ],
          },
        ],
      },
      meta: {
        complete: true,
        warnings: expect.arrayContaining([expect.stringMatching(/bank settlement/)]),
      },
      provenance: { transactionTypeIds: ['16', '241'], dateBasis: 'trans_date' },
    })
    expect(reads.sort()).toEqual([accounts, bank(), payment, batch, doc, group].sort())
  })
  it('isolates a single vendor before requesting details', async () => {
    expect((await run({ contactIds: ['71'] })).structuredContent).toMatchObject({
      data: {
        eventCount: 1,
        total: { amount: '7.0025' },
        batchPayments: { eventCount: 0, total: { amount: '0' } },
      },
    })
    expect(reads).toEqual([accounts, bank(), payment, doc])
  })
  it('distinguishes no matches from missing evidence', async () => {
    expect((await run({ contactIds: ['999'] })).structuredContent).toMatchObject({
      data: { eventCount: 0, events: [], total: { amount: '0', currency: null } },
    })
    delete fixtures[group]
    const denied = await run()
    expect(denied.isError).toBe(true)
    expect(denied.structuredContent).toBeUndefined()
    expect(JSON.stringify(denied.content)).toContain('FORBIDDEN')
  })
  it('counts only the current allocations for two instalments on the same batch', async () => {
    const other = { ...combined, id: 205, amount_after_tax: '-3.25' }
    fixtures[bank()] = page([{ ...combined, amount_after_tax: '-7.25' }, other])
    fixtures[batch] = {
      ...batchDetail,
      amount: '-7.25',
      amount_after_tax: '-7.25',
      items: [{ ...batchItem, amount_after_tax: '7.25' }],
      allocations: [parts[0]],
    }
    fixtures['/api/v1/finance/bankTrans/205'] = {
      ...batchDetail,
      ...other,
      amount: '-3.25',
      items: [{ ...batchItem, tran_id: 205, amount_after_tax: '3.25' }],
      allocations: [parts[1]],
    }
    fixtures[group] = {
      ...joined,
      transactions: [
        { ...child, amount_after_tax: '7.25' },
        { ...child, id: 205, amount_after_tax: '3.25' },
      ],
    }
    expect((await run()).structuredContent).toMatchObject({
      data: {
        eventCount: 2,
        invoiceCount: 2,
        total: { amount: '10.50' },
        individualPayments: { eventCount: 0 },
      },
    })
    expect(reads.filter((r) => r === group)).toHaveLength(1)
  })
  it('rejects cumulative overpayment across two separate debit IDs', async () => {
    const next = { ...combined, id: 205 }
    fixtures[bank()] = page([combined, next])
    fixtures['/api/v1/finance/bankTrans/205'] = {
      ...batchDetail,
      id: 205,
      items: [{ ...batchItem, tran_id: 205 }],
    }
    fixtures[group] = { ...joined, transactions: [child, { ...child, id: 205 }] }
    const failure = await run()
    expect(failure.isError).toBe(true)
    expect(failure.structuredContent).toBeUndefined()
  })
  it.each([[], ['71', '71'], ['0'], ['abc']].map((ids) => ({ ids })))(
    'requires explicit unique IDs ($ids)',
    async ({ ids }) => {
      expect((await run({ contactIds: ids })).isError).toBe(true)
      expect(reads).toEqual([])
    },
  )
  it.each([
    ['missing contact', bank(), page([{ ...single, contact_id: null }])],
    ['duplicate debit', bank(), page([combined, combined])],
    ['credit', bank(), page([{ ...single, amount_after_tax: 1 }])],
    ['expense', bank(), page([{ ...single, trans_type_id: 15 }])],
    ['other contact', payment, { ...singleDetail, contact_id: 72 }],
    ['wrong supplier', doc, { ...purchase, contact_id: 72 }],
    [
      'wrong payment number',
      doc,
      { ...purchase, relations: [{ ...relation, ref_number: 'PP/DEMO/99' }] },
    ],
    ['unlinked invoice', doc, { ...purchase, relations: [] }],
    ['fee', payment, { ...singleDetail, fees: [{}] }],
    ['withholding', batch, { ...batchDetail, witholdings: [{}] }],
    ['mismatched allocation sum', batch, { ...batchDetail, allocations: [parts[0]] }],
    ['duplicate invoice', batch, { ...batchDetail, allocations: [parts[0], parts[0]] }],
    [
      'wrong reference',
      batch,
      { ...batchDetail, allocations: [{ ...parts[0], ref_number: 'PI/OTHER' }, parts[1]] },
    ],
    ['other batch', group, { ...joined, id: 402 }],
    ['missing child', group, { ...joined, transactions: [] }],
    ['duplicate transaction', group, { ...joined, transactions: [child, child] }],
    ['incorrect parent', group, { ...joined, transactions: [{ ...child, business_tran_id: 402 }] }],
    ['wrong date', group, { ...joined, transactions: [{ ...child, trans_date: period.from }] }],
    ['wrong amount', group, { ...joined, transactions: [{ ...child, amount_after_tax: 9 }] }],
    ['wrong bank', group, { ...joined, transactions: [{ ...child, bank_account_id: 82 }] }],
    ['duplicate batch member', group, { ...joined, items: [...members, members[0]] }],
    ['missing member', group, { ...joined, items: [members[0]] }],
    [
      'wrong vendor on member',
      group,
      {
        ...joined,
        items: members.map((m) => ({ ...m, invoice: { ...m.invoice, contact_id: 71 } })),
      },
    ],
    [
      'mixed invoice currency',
      group,
      {
        ...joined,
        items: members.map((m) => ({ ...m, invoice: { ...m.invoice, currency_id: 3 } })),
      },
    ],
    ['mixed currency', group, { ...joined, currency_id: 3 }],
    ['converted amount', batch, { ...batchDetail, currency_rate: 2 }],
  ] as const)('rejects %s without returning partial totals', async (_, path, value) => {
    fixtures[path] = value
    const result = await run()
    expect(result.isError).toBe(true)
    expect(result.structuredContent).toBeUndefined()
    expect(JSON.stringify(result.content)).toContain('SCHEMA_MISMATCH')
  })
})
