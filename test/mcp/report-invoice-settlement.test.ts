import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const input = {
  report: 'invoice_settlement',
  side: 'sales',
  dateBasis: 'paid_date',
  period: { from: '2026-11-01', to: '2026-11-30' },
}
const invoice = {
  id: 1,
  ref_number: 'INV/DEMO/01',
  trans_type_id: 5,
  status_id: 3,
  trans_date: '2026-10-28',
  payment_date: '2026-10-30',
  paid_date: '2026-11-03',
  amount_after_tax: '10000000.00',
  due: 0,
  currency_id: 0,
  currency_rate: 1,
  contact: { id: 5, name: 'private fixture name' },
  due_date: null,
  memo: null,
}
const payments = [
  { id: 11, trans_date: '2026-10-30', amount_after_tax: '4000000.00' },
  { id: 12, trans_date: '2026-11-03', amount_after_tax: '6000000.00' },
].map((item) => ({
  ...item,
  business_tran_id: 1,
  trans_type_id: 17,
  currency_code: 'IDR',
  ref_number: 'IP/' + item.id,
}))

function page(data: object[], subtotal: string, current = 1, total = data.length) {
  return {
    current_page: current,
    per_page: 15,
    last_page: Math.ceil(total / 15),
    total,
    data,
    grand_subtotal: { amount_after_tax: subtotal, due: 0, write_off: 0 },
  }
}
const firstPage = Array.from({ length: 15 }, (_, index) => ({
  ...invoice,
  id: index + 1,
  ref_number: 'INV/' + (index + 1),
  paid_date: input.period.from,
  amount_after_tax: '1.01',
}))
const last = {
  ...invoice,
  id: 16,
  ref_number: 'INV/16',
  paid_date: input.period.to,
  amount_after_tax: '0.03',
}
const first = page(firstPage, '15.15', 1, 16)
const path = '/api/v1/finance/invoices'
const query = path + '?paid_date_from=2026-11-01&paid_date_to=2026-11-30&per_page=15&page='
let pages: object[] = []
const calls: string[] = []
const upstream = createServer((req, res) => {
  const url = req.url ?? ''
  calls.push(url)
  const data =
    url === path + '/1/transactions'
      ? payments
      : url === path + '/1'
        ? { ...invoice, paid_date: null, relations: payments }
        : url === query + '1'
          ? pages[0]
          : url === query + '2'
            ? pages[1]
            : undefined
  if (req.method !== 'GET' || !data) {
    res.writeHead(403).end()
    return
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ success: true, data }))
})
const client = new Client(
  { name: 'settlement-test', version: '1.0.0' },
  { versionNegotiation: { mode: { pin: '2026-07-28' } } },
)

beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address() as AddressInfo
  // Use real stdio pipes, with HTTP loopback enabled only in this test process.
  const program = `
    import {serveStdio} from '@modelcontextprotocol/server/stdio'
    import {createKledoHttpGateway} from './dist/kledo/http-gateway.js'
    import {createKledoMcpServer} from './dist/server/create-server.js'
    const gateway=createKledoHttpGateway({baseUrl:new URL('http://127.0.0.1:${port}/api/v1/'),
      token:'fixture',invoiceBaseCurrency:'IDR',allowInsecureLoopback:true})
    serveStdio(()=>createKledoMcpServer({gateway}),{legacy:'reject'})
  `
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--input-type=module', '-e', program],
    }),
  )
})
beforeEach(() => {
  calls.length = 0
  pages = []
})
afterAll(async () => {
  await client.close()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})

async function report(overrides: Record<string, unknown> = {}) {
  const result = await client.callTool({
    name: 'kledo_report',
    arguments: { ...input, ...overrides },
  })
  expect(JSON.stringify(result)).not.toContain('private fixture name')
  return result
}
async function fails(code: string) {
  const result = await report()
  expect(result.isError).toBe(true)
  expect(result.structuredContent).toBeUndefined()
  expect(JSON.stringify(result)).toContain(code)
}
describe('sales invoice settlement over stdio', () => {
  it('A: refuses to infer settlement from zero due and two receipts', async () => {
    pages = [page([{ ...invoice, paid_date: null, transactions: payments }], '10000000')]
    await fails('SCHEMA_MISMATCH')
  })
  it('B: separates billed value settled in November from the November instalment', async () => {
    pages = [page([invoice], '10000000')]
    const result = await report()
    expect(result.structuredContent).toMatchObject({
      parameters: { side: 'sales', dateBasis: 'paid_date', period: input.period },
      data: {
        invoiceCount: 1,
        invoices: [
          {
            documentNumber: 'INV/DEMO/01',
            invoiceDate: '2026-10-28',
            firstPaymentDate: '2026-10-30',
            settledOn: '2026-11-03',
            invoiceTotal: { amount: '10000000.00', currency: 'IDR' },
            currencySource: 'configured_base',
            paidInPeriod: null,
            outstandingAsOf: null,
          },
        ],
        totalsByCurrency: [{ currency: 'IDR', amount: '10000000.00' }],
      },
      provenance: { endpoint: '/finance/invoices', pagesRead: 1, dateBasis: 'paid_date' },
      meta: { complete: true },
    })
    expect(calls).toEqual([query + '1'])
    const detail = await client.callTool({
      name: 'kledo_get',
      arguments: { entity: 'sales_invoice', id: '1', include: ['payment_events'] },
    })
    expect(detail.structuredContent).toMatchObject({
      paymentEvents: [
        { transactionDate: '2026-10-30', amount: { amount: '4000000.00' } },
        { transactionDate: '2026-11-03', amount: { amount: '6000000.00' } },
      ],
    })
  })
  it('validates parameters before sending any request', async () => {
    for (const invalid of [
      { side: 'purchase' },
      { side: undefined },
      { dateBasis: 'trans_date' },
      { dateBasis: undefined },
      { pageSize: 1 },
      { period: { from: '2026-11-30', to: '2026-11-01' } },
    ]) {
      expect((await report(invalid)).isError).toBe(true)
    }
    expect(calls).toEqual([])
  })
  it('reads both inclusive boundaries and checks page totals exactly', async () => {
    pages = [first, page([last], '0.03', 2, 16)]
    expect((await report()).structuredContent).toMatchObject({
      data: { invoiceCount: 16, totalsByCurrency: [{ amount: '15.18' }] },
      provenance: { pagesRead: 2 },
    })
    expect(calls).toEqual([query + '1', query + '2'])
  })
  it('distinguishes empty from denied and never publishes partial totals', async () => {
    pages = [page([], '0')]
    expect((await report()).structuredContent).toMatchObject({
      data: { invoiceCount: 0, invoices: [], totalsByCurrency: [] },
    })
    pages = [first]
    await fails('FORBIDDEN')
  })
  it('stops at the read budget before fetching another page', async () => {
    pages = [page(firstPage, '15.15', 1, 151)]
    await fails('UPSTREAM_RESPONSE_TOO_LARGE')
    expect(calls).toHaveLength(1)
  })
  it.each([{ id: 1 }, { ref_number: 'INV/1' }])(
    'rejects duplicate identity across pages %o',
    async (change) => {
      pages = [first, page([{ ...last, ...change }], '0.03', 2, 16)]
      await fails('SCHEMA_MISMATCH')
    },
  )
  it.each([page([last], '0.03', 2, 17), page([last], '0.04', 2, 16), first, page([], '0', 2, 15)])(
    'rejects inconsistent pagination or subtotal %#',
    async (second) => {
      pages = [first, second]
      await fails('SCHEMA_MISMATCH')
    },
  )
  it.each([
    { paid_date: '2026-10-31' },
    { paid_date: '2026-12-01' },
    { payment_date: '2026-11-04' },
    { due: 5 },
    { status_id: 2 },
    { trans_type_id: 6 },
    { reversed: true },
    { valid: false },
    { voided: true },
    { return_ref_number: 7 },
    { write_off: 1 },
    { write_off_transactions: [{ id: 15 }] },
    { currency_rate: 2 },
    { currency_code: 'EUR' },
    { currency_source_id: 1 },
    { currency_code: 'IDR', currency: { code: 'USD' } },
  ])('rejects unsupported evidence %o', async (change) => {
    pages = [page([{ ...invoice, ...change }], '10000000')]
    await fails('SCHEMA_MISMATCH')
  })
  it('keeps currencies separate and leaves absent first payment unknown', async () => {
    pages = [
      page(
        [invoice, { ...last, currency_id: 3, currency_code: 'USD', payment_date: null }],
        '10000000.03',
      ),
    ]
    expect((await report()).structuredContent).toMatchObject({
      data: {
        totalsByCurrency: [
          { amount: '10000000.00', currency: 'IDR' },
          { amount: '0.03', currency: 'USD' },
        ],
        invoices: [
          { currencySource: 'configured_base' },
          { firstPaymentDate: null, currencySource: 'document' },
        ],
      },
    })
  })
  it('preserves a first payment before issue and warns about non-cash credit', async () => {
    pages = [page([{ ...invoice, payment_date: '2026-10-27' }], '10000000')]
    expect((await report()).structuredContent).toMatchObject({
      data: {
        invoices: [
          { firstPaymentDate: '2026-10-27', settledOn: '2026-11-03', paidInPeriod: null },
        ],
      },
      meta: { warnings: [expect.stringMatching(/firstPaymentDate.*non-cash credit memo/)] },
    })
  })
  it('includes an invoice with a linked return at full value and says so', async () => {
    pages = [page([{ ...invoice, return_ref_number: 'RET/1' }, last], '10000000.03')]
    expect((await report()).structuredContent).toMatchObject({
      data: {
        invoiceCount: 2,
        invoices: [{ hasLinkedReturn: true }, { hasLinkedReturn: false }],
        totalsByCurrency: [{ amount: '10000000.03', currency: 'IDR' }],
      },
      meta: { complete: true, warnings: [expect.any(String), expect.stringMatching(/^1 settled.*do not subtract/)] },
    })
  })
  it('withholds all totals when one currency is unresolved', async () => {
    pages = [page([invoice, { ...last, currency_id: 3 }], '10000000.03')]
    expect((await report()).structuredContent).toMatchObject({
      data: { invoiceCount: 2, totalsByCurrency: null },
      meta: { warnings: expect.arrayContaining([expect.stringMatching(/currency/)]) },
    })
  })
})
