import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { addDecimals, compareDecimals } from '../../src/domain/decimal.js'
import { payableByInvoice } from '../../src/kledo/payable-by-invoice.js'
import { paymentDueSchedule } from '../../src/kledo/payment-due-schedule.js'

const today = '2027-01-02'
const bucketNames = [
  'overdue',
  'due_today',
  'due_in_1_to_7_days',
  'due_in_8_to_30_days',
  'due_after_30_days',
  'unknown_due_date',
]
type Row = Record<string, unknown> & { due: string; amount_after_tax: string }
let nextId = 7000
function bill(change: Record<string, unknown> = {}): Row {
  const id = ++nextId
  return {
    id,
    contact_id: 801,
    contact: { name: 'Private fixture' },
    trans_type_id: 3,
    ref_number: 'PI-DEMO-' + id,
    trans_date: '2023-02-01',
    due_date: today,
    amount_after_tax: '1.10',
    due: '1.10',
    status_id: 1,
    currency_id: 0,
    currency_rate: '1.00',
    ...change,
  }
}
function page(rows: Row[]) {
  const sum = (field: 'due' | 'amount_after_tax') =>
    rows.reduce((total, row) => addDecimals(total, row[field]), '0')
  return {
    current_page: 1,
    per_page: 50,
    last_page: Math.ceil(rows.length / 50),
    total: rows.length,
    data: rows,
    grand_subtotal: { due: sum('due'), amount_after_tax: sum('amount_after_tax') },
  }
}

type Summary = {
  invoiceCount: number
  totalsByCurrency: Array<{ currency: string; amount: string }> | null
}
type Schedule = Summary & {
  buckets: Array<Summary & { bucket: string }>
  dueDates: Array<
    Summary & {
      dueDate: string | null
      bucket: string
      invoices: Array<{ id: string; contactId: string; remaining: { amount: string } }>
    }
  >
  excludedFuture: Summary
}
function expectReconciled(data: Schedule) {
  expect(data.buckets.map(({ bucket }) => bucket)).toEqual(bucketNames)
  const ids = data.dueDates.flatMap((day) => day.invoices.map(({ id }) => id))
  expect(new Set(ids).size).toBe(data.invoiceCount)
  for (const day of data.dueDates) expect(day.invoices).toHaveLength(day.invoiceCount)
  for (const groups of [data.buckets, data.dueDates]) {
    expect(groups.reduce((count, group) => count + group.invoiceCount, 0)).toBe(data.invoiceCount)
    if (!data.totalsByCurrency) {
      expect(groups.some(({ totalsByCurrency }) => totalsByCurrency === null)).toBe(true)
      continue
    }
    const totals = new Map<string, string>()
    for (const { currency, amount } of groups.flatMap((group) => group.totalsByCurrency ?? []))
      totals.set(currency, addDecimals(totals.get(currency) ?? '0', amount))
    expect(totals.size).toBe(data.totalsByCurrency.length)
    for (const { currency, amount } of data.totalsByCurrency)
      expect(compareDecimals(totals.get(currency) ?? '0', amount)).toBe(0)
  }
}

const calls: string[] = []
const pages = new Map<string, object>()
const query = (id = 801) =>
  '/api/v1/finance/purchaseInvoices?trans_type_ids=3&contact_id=' + id + '&per_page=50&page=1'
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
  { name: 'due-schedule-test', version: '1.0.0' },
  { versionNegotiation: { mode: { pin: '2026-07-28' } } },
)
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address() as AddressInfo
  // The clock is still 1 January in UTC and already 2 January in Jakarta.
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
    arguments: { report: 'payment_due_schedule', contactIds: ['801'], ...overrides },
  })
  expect(JSON.stringify(result)).not.toContain('Private fixture')
  return result
}
async function schedule(rows: Row[], asOf: string, base?: string) {
  const { data } = await payableByInvoice(
    ['801'],
    asOf,
    async () => ({ success: true, data: page(rows) }),
    base,
  )
  const result = paymentDueSchedule(data, asOf)
  expectReconciled(result)
  return result
}

describe('payment due schedule over stdio', () => {
  it('groups remaining balances by bucket and due date from one scan', async () => {
    const late = bill({ due_date: '2027-01-01' })
    const partial = bill({ due: '0.21', status_id: 2 })
    const undated = bill({ due_date: null })
    const sameDay = bill({ contact_id: 802, due_date: '2027-01-01', due: '0.05', status_id: 2 })
    pages.set(
      query(),
      page([
        undated,
        bill({ due_date: '2027-02-02' }),
        bill({ due_date: '2027-02-01' }),
        bill({ due_date: '2027-01-10' }),
        bill({ due_date: '2027-01-09' }),
        bill({ due_date: '2027-01-03' }),
        partial,
        late,
        bill({ due: '0', status_id: 3 }),
        bill({ trans_date: '2027-01-03', due_date: '2027-01-05', due: '0.40', status_id: 2 }),
      ]),
    )
    pages.set(query(802), page([sameDay]))
    const result = await report({ contactIds: ['801', '802'], asOf: today })
    const content = result.structuredContent as { data: Schedule }
    const idr = (amount: string) => [{ amount, currency: 'IDR' }]
    expect(content).toMatchObject({
      report: 'payment_due_schedule',
      parameters: { asOf: today, contactIds: ['801', '802'] },
      data: {
        invoiceCount: 9,
        totalsByCurrency: idr('7.96'),
        buckets: [
          { bucket: 'overdue', invoiceCount: 2, totalsByCurrency: idr('1.15') },
          { bucket: 'due_today', invoiceCount: 1, totalsByCurrency: idr('0.21') },
          { bucket: 'due_in_1_to_7_days', invoiceCount: 2, totalsByCurrency: idr('2.20') },
          { bucket: 'due_in_8_to_30_days', invoiceCount: 2, totalsByCurrency: idr('2.20') },
          { bucket: 'due_after_30_days', invoiceCount: 1, totalsByCurrency: idr('1.10') },
          { bucket: 'unknown_due_date', invoiceCount: 1, totalsByCurrency: idr('1.10') },
        ],
        excludedFuture: { invoiceCount: 1, totalsByCurrency: idr('0.40') },
      },
      provenance: { basis: 'current_remaining', pagesRead: 2, rowsScanned: 11 },
      meta: {
        complete: true,
        warnings: [
          expect.stringContaining('Current'),
          expect.stringContaining('Due dates'),
          expect.stringContaining('Future'),
        ],
      },
    })
    expect(content.data.dueDates.map(({ dueDate }) => dueDate)).toEqual([
      '2027-01-01',
      today,
      '2027-01-03',
      '2027-01-09',
      '2027-01-10',
      '2027-02-01',
      '2027-02-02',
      null,
    ])
    expect(content.data.dueDates[0]?.invoices).toEqual([
      {
        id: String(late.id),
        contactId: '801',
        documentNumber: late.ref_number,
        remaining: { amount: '1.10', currency: 'IDR' },
        currencySource: 'configured_base',
      },
      {
        id: String(sameDay.id),
        contactId: '802',
        documentNumber: sameDay.ref_number,
        remaining: { amount: '0.05', currency: 'IDR' },
        currencySource: 'configured_base',
      },
    ])
    expectReconciled(content.data)
    expect(calls.sort()).toEqual([query(), query(802)])
  })

  it('returns six empty buckets when nothing is open', async () => {
    pages.set(query(), page([bill({ due: '0', status_id: 3 })]))
    const { data } = (await report()).structuredContent as { data: Schedule }
    expect(data).toEqual({
      invoiceCount: 0,
      totalsByCurrency: [],
      buckets: bucketNames.map((bucket) => ({ bucket, invoiceCount: 0, totalsByCurrency: [] })),
      dueDates: [],
      excludedFuture: { invoiceCount: 0, totalsByCurrency: [] },
    })
  })

  it('rejects ambiguous scope and non-current dates before any request', async () => {
    for (const change of [
      { contactIds: [] },
      { contactIds: undefined },
      { contactIds: ['801', '801'] },
      { asOf: '2027-01-01' },
      { asOf: '2027-01-03' },
      { period: { from: today, to: today } },
      { cursor: 'next' },
    ])
      expect((await report(change)).isError).toBe(true)
    expect(calls).toEqual([])
  })

  it.each([
    [bill({ due_date: undefined })],
    [bill({ due_date: '2027-02-29' })],
    [bill({ status_id: 2 })],
    [bill({ contact_id: 802 })],
    [bill(), bill({ currency_id: 2, currency_code: 'USD' })],
  ])('refuses inconsistent evidence without a partial schedule %#', async (...rows) => {
    pages.set(query(), page(rows))
    const response = await report()
    expect(response.isError).toBe(true)
    expect(response.structuredContent).toBeUndefined()
    expect(JSON.stringify(response)).toContain('SCHEMA_MISMATCH')
  })

  it('keeps currencies separate within a bucket and due date', async () => {
    pages.set(query(), page([bill()]))
    pages.set(query(802), page([bill({ contact_id: 802, currency_id: 4, currency_code: 'USD' })]))
    const { data } = (await report({ contactIds: ['801', '802'] })).structuredContent as {
      data: Schedule
    }
    const totals = [
      { amount: '1.10', currency: 'IDR' },
      { amount: '1.10', currency: 'USD' },
    ]
    expect(data).toMatchObject({
      totalsByCurrency: totals,
      dueDates: [{ dueDate: today, totalsByCurrency: totals }],
    })
    expect(data.buckets[1]?.totalsByCurrency).toEqual(totals)
    expectReconciled(data)
  })
})

describe('payment due schedule grouping', () => {
  it.each([
    // Year rollover.
    ['2026-12-31', '2026-12-30', 'overdue'],
    ['2026-12-31', '2026-12-31', 'due_today'],
    ['2026-12-31', '2027-01-01', 'due_in_1_to_7_days'],
    ['2026-12-31', '2027-01-07', 'due_in_1_to_7_days'],
    ['2026-12-31', '2027-01-08', 'due_in_8_to_30_days'],
    ['2026-12-31', '2027-01-30', 'due_in_8_to_30_days'],
    ['2026-12-31', '2027-01-31', 'due_after_30_days'],
    // Leap and common February.
    ['2028-02-28', '2028-02-29', 'due_in_1_to_7_days'],
    ['2028-02-28', '2028-03-06', 'due_in_1_to_7_days'],
    ['2028-02-28', '2028-03-07', 'due_in_8_to_30_days'],
    ['2028-02-28', '2028-03-29', 'due_in_8_to_30_days'],
    ['2028-02-28', '2028-03-30', 'due_after_30_days'],
    ['2027-02-28', '2027-03-07', 'due_in_1_to_7_days'],
    ['2027-02-28', '2027-03-08', 'due_in_8_to_30_days'],
    ['2027-02-28', '2027-03-30', 'due_in_8_to_30_days'],
    ['2027-02-28', '2027-03-31', 'due_after_30_days'],
  ])('as of %s places %s in %s', async (asOf, dueDate, bucket) => {
    const data = await schedule([bill({ due_date: dueDate })], asOf, 'IDR')
    expect(data.dueDates).toMatchObject([{ dueDate, bucket }])
    expect(data.buckets.filter(({ invoiceCount }) => invoiceCount)).toMatchObject([{ bucket }])
  })

  it('ignores host daylight saving changes', async () => {
    const zone = process.env.TZ
    try {
      process.env.TZ = 'Europe/Berlin'
      // Berlin loses an hour on 28 March 2027 and gains one on 31 October 2027.
      const spring = await schedule([bill({ due_date: '2027-04-04' })], '2027-03-27', 'IDR')
      const autumn = await schedule([bill({ due_date: '2027-11-06' })], '2027-10-30', 'IDR')
      expect(spring.dueDates[0]?.bucket).toBe('due_in_8_to_30_days')
      expect(autumn.dueDates[0]?.bucket).toBe('due_in_1_to_7_days')
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('withholds only totals affected by an unknown currency', async () => {
    const known = page([bill({ currency_id: 4, currency_code: 'USD', due_date: '2027-01-01' })])
    const unknown = page([bill({ contact_id: 802 })])
    const { data } = await payableByInvoice(['801', '802'], today, async (params) => ({
      success: true,
      data: params.get('contact_id') === '801' ? known : unknown,
    }))
    const result = paymentDueSchedule(data, today)
    expect(result.totalsByCurrency).toBeNull()
    expect(result.buckets[0]?.totalsByCurrency).toEqual([{ amount: '1.10', currency: 'USD' }])
    expect(result.buckets[1]).toMatchObject({ invoiceCount: 1, totalsByCurrency: null })
    expect(result.dueDates[1]).toMatchObject({
      totalsByCurrency: null,
      invoices: [{ currencySource: 'unknown', remaining: { amount: '1.10', currency: null } }],
    })
    expectReconciled(result)
  })
})
