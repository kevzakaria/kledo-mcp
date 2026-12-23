import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { payableByInvoice } from '../../src/kledo/payable-by-invoice.js'

const today = '2027-01-02'
const input = { report: 'payable_by_invoice', contactIds: ['801'] }
const bill = {
  id: 7001,
  contact_id: 801,
  contact: { name: 'Private fixture' },
  trans_type_id: 3,
  ref_number: 'PI-DEMO-1',
  trans_date: '2025-02-01',
  due_date: '2025-03-01',
  amount_after_tax: '1.10',
  due: '1.10',
  status_id: 1,
  currency_id: 0,
  currency_rate: '1.00',
}
const settled = { ...bill, id: 7002, ref_number: 'PI-DEMO-2', status_id: 3, due: '0' }
function page(rows: object[], due: string, gross = due, current = 1, total = rows.length) {
  return {
    current_page: current,
    per_page: 50,
    last_page: Math.ceil(total / 50),
    total,
    data: rows,
    grand_subtotal: { due, amount_after_tax: gross },
  }
}

const calls: string[] = []
const pages = new Map<string, object>()
const path = '/api/v1/finance/purchaseInvoices?trans_type_ids=3&contact_id='
const query = (id = 801, n = 1) => path + id + '&per_page=50&page=' + n
const upstream = createServer((req, res) => {
  const url = req.url ?? ''
  calls.push(url)
  const data = pages.get(url)
  if (req.method !== 'GET' || !data) {
    res.writeHead(403).end()
    return
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ success: true, data }))
})
const client = new Client(
  { name: 'payable-test', version: '1.0.0' },
  { versionNegotiation: { mode: { pin: '2026-07-28' } } },
)
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address() as AddressInfo
  const program = `
    import {serveStdio} from '@modelcontextprotocol/server/stdio'
    import {createKledoHttpGateway} from './dist/kledo/http-gateway.js'
    import {createKledoMcpServer} from './dist/server/create-server.js'
    const gateway=createKledoHttpGateway({baseUrl:new URL('http://127.0.0.1:${port}/api/v1/'),
      token:'fixture',invoiceBaseCurrency:'IDR',allowInsecureLoopback:true,
      now:()=>new Date('2027-01-01T17:00:00Z')})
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
  pages.clear()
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
  expect(JSON.stringify(result)).not.toContain('Private fixture')
  return result
}
async function fails(code = 'SCHEMA_MISMATCH') {
  const response = await report()
  expect(response.isError).toBe(true)
  expect(response.structuredContent).toBeUndefined()
  expect(JSON.stringify(response)).toContain(code)
}

describe('current purchase invoice balances over stdio', () => {
  it('separates older bills, partials, settled bills, future documents and empty contacts', async () => {
    const partial = {
      ...bill,
      id: 7003,
      ref_number: 'D3',
      due: '0.21',
      status_id: 2,
      trans_date: today,
      due_date: today,
    }
    const future = {
      ...bill,
      id: 7004,
      ref_number: 'D4',
      trans_date: '2027-01-03',
      due_date: '2027-02-01',
    }
    const undated = { ...bill, id: 7005, ref_number: 'D5', due_date: null }
    pages.set(query(), page([bill, settled, partial, future, undated], '3.51', '5.50'))
    pages.set(query(802), page([], '0'))
    expect((await report({ contactIds: ['801', '802'] })).structuredContent).toMatchObject({
      parameters: { asOf: today },
      data: {
        invoiceCount: 3,
        totalsByCurrency: [{ amount: '2.41', currency: 'IDR' }],
        invoices: [
          { documentNumber: 'PI-DEMO-1', dueStatus: 'overdue', paymentState: 'unpaid' },
          {
            invoiceDate: today,
            dueStatus: 'due_today',
            paymentState: 'partially_paid',
            remaining: { amount: '0.21' },
            invoiceTotal: { amount: '1.10' },
            currencySource: 'configured_base',
          },
          { dueStatus: 'unknown', dueDate: null },
        ],
        excludedFuture: {
          invoiceCount: 1,
          invoices: [{ documentNumber: 'D4', dueStatus: 'not_due' }],
        },
        contacts: [
          { contactId: '801', invoiceCount: 3, excludedFuture: { invoiceCount: 1 } },
          { contactId: '802', invoiceCount: 0, totalsByCurrency: [] },
        ],
      },
      provenance: { pagesRead: 2, rowsScanned: 5, timeZone: 'Asia/Jakarta' },
      meta: {
        complete: true,
        warnings: [expect.stringContaining('Current'), expect.stringContaining('Future')],
      },
    })
    expect(calls.sort()).toEqual([query(), query(802)])
  })

  it('rejects ambiguous scope, unrelated filters and non-current dates before any request', async () => {
    for (const change of [
      { contactIds: [] },
      { contactIds: undefined },
      { contactIds: ['801', '801'] },
      { contactIds: [801] },
      { asOf: '2027-01-01' },
      { asOf: '2027-01-03' },
      { period: { from: today, to: today } },
      { cursor: 'next' },
    ])
      expect((await report(change)).isError).toBe(true)
    expect(calls).toEqual([])
  })

  const closed = Array.from({ length: 50 }, (_, i) => ({
    ...settled,
    id: 9000 + i,
    ref_number: 'C' + i,
  }))
  it('scans beyond a paid-only page with rounding noise in its unused gross', async () => {
    pages.set(query(), page(closed, '0', '55.00000001', 1, 51))
    pages.set(query(801, 2), page([bill], '1.10', '1.10', 2, 51))
    expect((await report({ asOf: today })).structuredContent).toMatchObject({
      data: { invoiceCount: 1, totalsByCurrency: [{ amount: '1.10' }] },
      provenance: { rowsScanned: 51, pagesRead: 2 },
    })
  })

  it.each([
    { contact_id: 802 },
    { contact: { id: 802 } },
    { trans_type_id: 240 },
    { status_id: 3 },
    { status_id: 2 },
    { due: '-1' },
    { amount_after_tax: '1.09' },
    { paid_date: today },
    { voided: true },
    { due_date: undefined },
    { due_date: '2025-02-29' },
    { currency_code: 'USD' },
    { currency_rate: '1.1' },
    { currency_source_id: 7 },
    { currency_id: undefined },
  ])('refuses inconsistent evidence %#', async (change) => {
    pages.set(query(), page([{ ...bill, ...change }], '1.10'))
    await fails()
  })
  it.each([
    page([bill], '1.10000001', '1.10'),
    page([bill], '1.10', '1.09'),
    page([settled], '0.00000001', '1.10'),
    page([bill], '1.10', '1.10', 1, 2),
    page([bill, { ...bill, id: 7999 }], '2.20'),
    page(
      [bill, { ...bill, id: 7999, ref_number: 'USD', currency_code: 'USD', currency_id: 2 }],
      '2.20',
    ),
  ])(
    'rejects duplicate numbers, incomplete pages and unverifiable subtotals %#',
    async (response) => {
      pages.set(query(), response)
      await fails()
    },
  )
  it.each([
    page([{ ...bill, id: 9000 }], '1.10', '1.10', 2, 51),
    page([bill, settled], '1.10', '2.20', 2, 52),
  ])('rejects repeated IDs or changing totals across pages %#', async (response) => {
    pages.set(query(), page(closed, '0', '55', 1, 51))
    pages.set(query(801, 2), response)
    await fails()
  })
  it('fails closed at the page budget', async () => {
    pages.set(query(), page(closed, '0', '55', 1, 5001))
    await fails('UPSTREAM_RESPONSE_TOO_LARGE')
    expect(calls).toHaveLength(1)
  })
  it('keeps currencies separate across contacts', async () => {
    pages.set(query(), page([bill], '1.10'))
    pages.set(
      query(802),
      page(
        [
          {
            ...bill,
            ref_number: 'D9',
            id: 7009,
            contact_id: 802,
            currency_id: 4,
            currency_code: 'USD',
          },
        ],
        '1.10',
      ),
    )
    expect((await report({ contactIds: ['801', '802'] })).structuredContent).toMatchObject({
      data: { totalsByCurrency: [{ currency: 'IDR' }, { currency: 'USD' }] },
    })
  })
  it('withholds unknown currency totals when the base is unconfigured', async () => {
    const { data } = await payableByInvoice(['801'], today, async () => ({
      success: true,
      data: page([bill], '1.10'),
    }))
    expect(data.totalsByCurrency).toBeNull()
    expect(data.invoices[0]?.currencySource).toBe('unknown')
  })
})
