import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { addDecimals, subtractDecimals } from '../../src/domain/decimal.js'
import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../src/server/create-server.js'

const cutoffA = '2026-01-31'
const cutoffB = '2026-02-28'
const input = { report: 'aged_payable', asOf: cutoffA, warehouseIds: ['2', '3'], pageSize: 2 }
const aging = (page = 1, asOf = cutoffA) =>
  `/api/v1/reportings/agedPayable?date=${asOf}&per_page=2&page=${page}&warehouse_id=2%2C3`
// The native row schema is unverified, so rows stay opaque here.
const row = (label: string) => ({ opaqueFixtureRow: label })
const agingPage = (rows: object[], page = 1, total = rows.length) => ({
  success: true,
  data: {
    current_page: page,
    last_page: Math.max(1, Math.ceil(total / 2)),
    per_page: 2,
    total,
    data: rows,
  },
})

type Reply = { status?: number; body: unknown }
const calls: string[] = []
let replies: Record<string, Reply>
const upstream = createServer((req, res) => {
  const path = req.url ?? ''
  calls.push(path)
  const reply = (req.method === 'GET' && replies[path]) || { status: 403, body: { success: false } }
  res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
  res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body))
})
const client = new Client(
  { name: 'historical-aging-test', version: '1.0.0' },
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
    maxAttempts: 1,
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
  calls.length = 0
  replies = {
    [aging(1)]: { body: agingPage([row('one'), row('two')], 1, 3) },
    [aging(2)]: { body: agingPage([row('three')], 2, 3) },
  }
})

const call = (args: Record<string, unknown> = {}) =>
  client.callTool({ name: 'kledo_report', arguments: { ...input, ...args } })
type Page = {
  data: unknown[]
  pageInfo: { hasMore: boolean; total: number; nextCursor?: string }
  meta: { complete: boolean; warnings: string[] }
}
async function read(args: Record<string, unknown> = {}) {
  const result = await call(args)
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
  return result.structuredContent as Page
}
async function fails(code: string, args: Record<string, unknown> = {}) {
  const result = await call(args)
  expect(result.isError).toBe(true)
  expect(result.structuredContent).toBeUndefined()
  expect(JSON.stringify(result.content)).toContain(code)
}

describe('native supplier aging', () => {
  it('keeps date and warehouses on every page and never claims historical coverage', async () => {
    const first = await read()
    const second = await read({ cursor: first.pageInfo.nextCursor })
    expect(calls).toEqual([aging(1), aging(2)])
    expect([...first.data, ...second.data]).toEqual([row('one'), row('two'), row('three')])
    expect(first).toMatchObject({ pageInfo: { hasMore: true }, meta: { complete: false } })
    expect(second).toMatchObject({
      parameters: { asOf: cutoffA, warehouseIds: ['2', '3'] },
      pageInfo: { hasMore: false, total: 3 },
      meta: { complete: true },
    })
    for (const { meta } of [first, second])
      expect(meta.warnings).toEqual([
        expect.stringMatching(/coverage is unverified.*complete covers pagination only/i),
      ])
  })

  it.each([
    { asOf: cutoffB },
    { warehouseIds: ['2'] },
    { warehouseIds: ['2', '4'] },
    { warehouseIds: undefined },
    { pageSize: 3 },
    { report: 'aged_receivable' },
  ])('rejects a cursor from another scope before any request %#', async (change) => {
    const { pageInfo } = await read()
    calls.length = 0
    await fails('INVALID_CURSOR', { ...change, cursor: pageInfo.nextCursor })
    expect(calls).toEqual([])
  })

  it('returns a genuinely empty result as success without implying a zero balance', async () => {
    replies[aging(1)] = { body: agingPage([]) }
    expect(await read()).toMatchObject({
      data: [],
      pageInfo: { hasMore: false, total: 0 },
      meta: {
        complete: true,
        warnings: [expect.stringContaining('empty result does not establish a zero balance')],
      },
    })
  })

  const failures: Array<[string, Reply]> = [
    ['AUTH_INVALID', { status: 401, body: { success: false } }],
    // Rows in an error response must never surface.
    ['FORBIDDEN', { status: 403, body: agingPage([]) }],
    ['NOT_FOUND', { status: 404, body: agingPage([]) }],
    ['RATE_LIMITED', { status: 429, body: {} }],
    ['UPSTREAM_REQUEST_FAILED', { status: 500, body: {} }],
    ['UPSTREAM_UNAVAILABLE', { status: 503, body: {} }],
    ['SCHEMA_MISMATCH', { body: { ...agingPage([]), success: false } }],
    ['SCHEMA_MISMATCH', { body: { success: true, data: null } }],
    ['SCHEMA_MISMATCH', { body: { success: true, data: [] } }],
    ['SCHEMA_MISMATCH', { body: '<html>Sign in</html>' }],
    ['SCHEMA_MISMATCH', { body: agingPage([], 1, 3) }],
  ]
  it.each(failures)('reports %s instead of an empty first page %#', async (code, reply) => {
    replies[aging(1)] = reply
    await fails(code)
  })
  it.each([...failures, ['SCHEMA_MISMATCH', { body: agingPage([], 2, 3) }] as [string, Reply]])(
    'reports %s instead of an empty last page %#',
    async (code, reply) => {
      const { pageInfo } = await read()
      replies[aging(2)] = reply
      await fails(code, { cursor: pageInfo.nextCursor })
    },
  )
})

describe('synthetic two-cutoff comparison', () => {
  // A person's notes from an older and a newer aging view. This is not a Kledo payload.
  const viewA = new Map([['PI/DEMO/1', '10.00']])
  const viewB = new Map([
    ['PI/DEMO/1', '6.00'],
    ['PI/DEMO/3', '5.00'],
  ])
  const newBills = '5.00'
  const sum = (values: Iterable<string>) => [...values].reduce(addDecimals, '0')

  const currency = { currency_id: 0, currency_rate: '1' }
  const debit = {
    ...currency,
    id: 201,
    ref_number: 'PP/DEMO/1',
    contact_id: 71,
    trans_type_id: 16,
    trans_date: '2026-02-10',
    status_id: 31,
    amount_after_tax: '-4.00',
    valid: true,
  }
  const batchDebit = {
    ...debit,
    id: 202,
    ref_number: null,
    trans_type_id: 241,
    trans_date: '2026-02-20',
    amount_after_tax: '-7.00',
  }
  const detail = (source: typeof debit | typeof batchDebit, documentId: number) => ({
    ...source,
    bank_account_id: 81,
    amount: source.amount_after_tax,
    bank_statement_id: null,
    items: [
      {
        tran_id: source.id,
        finance_account_id: documentId,
        trans_type_id: source.trans_type_id,
        amount_after_tax: source.amount_after_tax.slice(1),
      },
    ],
    witholdings: [],
  })
  const batchBill = {
    id: 302,
    contact_id: 71,
    ref_number: 'PI/DEMO/2',
    trans_date: '2026-01-12',
    amount_after_tax: '7.00',
  }
  const api = '/api/v1/finance/'
  const listing = (data: object[]) => ({
    success: true,
    data: { current_page: 1, last_page: 1, per_page: 100, total: data.length, data },
  })
  const period = { from: '2026-02-01', to: cutoffB }

  beforeEach(() => {
    const documents: Record<string, object> = {
      'bankTrans/201': detail(debit, 301),
      'bankTrans/202': {
        ...detail(batchDebit, 401),
        allocations: [{ invoice_id: 302, ref_number: 'PI/DEMO/2', amount: '7.00' }],
      },
      'purchaseInvoices/301': {
        ...currency,
        id: 301,
        contact_id: 71,
        status_id: 2,
        trans_type_id: 3,
        trans_date: '2026-01-10',
        ref_number: 'PI/DEMO/1',
        amount_after_tax: '10.00',
        relations: [
          { ...debit, bank_account_id: 81, amount: '-4.00', amount_after_tax: '4.00' },
        ],
      },
      'joinedPurchaseInvoices/401': {
        ...currency,
        id: 401,
        contact_id: 71,
        status_id: 3,
        trans_type_id: 240,
        trans_date: '2026-02-20',
        ref_number: 'JPI/DEMO/1',
        amount_after_tax: '7.00',
        items: [
          {
            tran_id: 401,
            finance_account_id: 302,
            trans_type_id: 240,
            amount_after_tax: '7.00',
            invoice: batchBill,
          },
        ],
        transactions: [
          {
            id: 202,
            bank_account_id: 81,
            trans_type_id: 241,
            trans_date: '2026-02-20',
            amount_after_tax: '7.00',
            business_tran_id: 401,
            currency_rate: '1',
            status_id: 31,
          },
        ],
      },
    }
    replies = {
      [aging(1, cutoffA)]: { body: agingPage([row('vendor at A')]) },
      [aging(1, cutoffB)]: { body: agingPage([row('vendor at B')]) },
      [`${api}accounts?finance_account_category_id=1&include_archive=1&per_page=100&page=1`]: {
        body: listing([{ id: 81, finance_account_category_id: 1 }]),
      },
      [`${api}bankTrans?bank_account_id=81&date_from=${period.from}&date_to=${period.to}&trans_type_ids=16%2C241&per_page=100&page=1`]:
        { body: listing([batchDebit, debit]) },
      ...Object.fromEntries(
        Object.entries(documents).map(([path, data]) => [api + path, { body: { success: true, data } }]),
      ),
    }
  })

  it('locates the missing batch bill while the individually paid bill is present', async () => {
    const result = await client.callTool({
      name: 'kledo_report',
      arguments: { report: 'supplier_cash_out', contactIds: ['71'], period },
    })
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    const { data } = result.structuredContent as {
      data: {
        total: { amount: string }
        events: Array<{
          transactionTypeId: string
          allocations: Array<{
            documentNumber: string
            invoiceDate: string
            amount: { amount: string }
          }>
        }>
      }
    }
    const paid = data.events.flatMap(({ transactionTypeId, allocations }) =>
      allocations.map(({ documentNumber, invoiceDate, amount }) => ({
        transactionTypeId,
        documentNumber,
        invoiceDate,
        amount: amount.amount,
      })),
    )
    // Both bills predate cutoff A, so an older view with full coverage would list both.
    expect(paid.every(({ invoiceDate }) => invoiceDate <= cutoffA)).toBe(true)
    const gaps = paid.filter(({ documentNumber }) => !viewA.has(documentNumber))
    expect(gaps).toEqual([
      {
        transactionTypeId: '241',
        documentNumber: 'PI/DEMO/2',
        invoiceDate: '2026-01-12',
        amount: '7.00',
      },
    ])
    const individual = paid.find(({ transactionTypeId }) => transactionTypeId === '16')!
    expect(subtractDecimals(viewA.get(individual.documentNumber)!, individual.amount)).toBe(
      viewB.get(individual.documentNumber),
    )

    // Balance at B less balance at A, less new bills, plus payments.
    const change = subtractDecimals(sum(viewB.values()), sum(viewA.values()))
    const residual = addDecimals(subtractDecimals(change, newBills), data.total.amount)
    expect(residual).toBe('7.00')
    expect(residual).toBe(sum(gaps.map(({ amount }) => amount)))
  })

  it('passes native rows through at both cutoffs without adding the bill back', async () => {
    const [older, newer] = [await read({ asOf: cutoffA }), await read({ asOf: cutoffB })]
    expect(older.data).toEqual([row('vendor at A')])
    expect(newer.data).toEqual([row('vendor at B')])
    for (const page of [older, newer]) {
      expect(Object.keys(page).sort()).toEqual(['data', 'meta', 'pageInfo', 'parameters', 'report'])
      expect(page.meta).toMatchObject({
        complete: true,
        warnings: [expect.stringMatching(/coverage is unverified.*batch payments/i)],
      })
    }
    expect(calls).toEqual([aging(1, cutoffA), aging(1, cutoffB)])
  })
})
