import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { addDecimals } from '../../src/domain/decimal.js'
import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../src/server/create-server.js'

const today = '2026-03-31'
const period = { from: '2026-03-01', to: today }
const contactIds = ['71', '72']
const currency = { currency_id: 0, currency_rate: '1' }

// Purchase invoices as the balance scan lists them.
const bill = (id: number, contact: number, total: string, due: string, change: object = {}) => ({
  ...currency,
  id,
  contact_id: contact,
  contact: { id: contact, name: 'Private fixture' },
  trans_type_id: 3,
  ref_number: `PI/DEMO/${id}`,
  trans_date: '2026-01-02',
  due_date: '2026-03-15',
  amount_after_tax: total,
  due,
  status_id: Number(due) === 0 ? 3 : due === total ? 1 : 2,
  ...change,
})
type Bill = ReturnType<typeof bill>
const partial = bill(301, 71, '17.25', '10.2475')
const undated = bill(305, 71, '2.00', '2.00', { due_date: null })
const batchPaid = [bill(302, 72, '7.25', '0'), bill(303, 72, '3.25', '0')]
const dueSoon = bill(306, 72, '4.10', '4.10', { trans_date: today, due_date: '2026-04-07' })
const future = bill(307, 72, '9.99', '9.99', { trans_date: '2026-04-01', due_date: '2026-04-02' })

// One partial individual debit for contact 71 and one batch debit for contact 72.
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
  ref_number: null,
  contact_id: 72,
  trans_type_id: 241,
  trans_date: today,
  amount_after_tax: '-10.50',
}
const detail = (row: typeof single | typeof combined, documentId: number, change: object = {}) => ({
  ...row,
  bank_account_id: 81,
  amount: row.amount_after_tax,
  bank_statement_id: null,
  bank_statements: [],
  memo: 'Private fixture',
  items: [
    {
      tran_id: row.id,
      finance_account_id: documentId,
      trans_type_id: row.trans_type_id,
      amount_after_tax: row.amount_after_tax.slice(1),
    },
  ],
  witholdings: [],
  ...change,
})
const listed = ({ ref_number, trans_date, amount_after_tax, id, contact_id }: Bill) => ({
  id,
  contact_id,
  ref_number,
  trans_date,
  amount_after_tax,
})
const purchase = {
  ...currency,
  ...listed(partial),
  status_id: 2,
  trans_type_id: 3,
  relations: [
    { ...single, bank_account_id: 81, amount: single.amount_after_tax, amount_after_tax: '7.0025' },
  ],
}
const joined = {
  ...currency,
  id: 401,
  contact_id: 72,
  status_id: 3,
  trans_type_id: 240,
  trans_date: today,
  ref_number: 'JPI/DEMO/01',
  amount_after_tax: '10.50',
  items: batchPaid.map((row) => ({
    tran_id: 401,
    finance_account_id: row.id,
    trans_type_id: 240,
    amount_after_tax: row.amount_after_tax,
    invoice: listed(row),
  })),
  transactions: [
    {
      id: 202,
      bank_account_id: 81,
      trans_type_id: 241,
      trans_date: today,
      amount_after_tax: '10.50',
      business_tran_id: 401,
      currency_rate: '1',
      status_id: 31,
    },
  ],
}

const api = '/api/v1/finance/'
const accounts = `${api}accounts?finance_account_category_id=1&include_archive=1&per_page=100&page=1`
const bank = (n = 1, range = period) =>
  `${api}bankTrans?bank_account_id=81&date_from=${range.from}&date_to=${range.to}&trans_type_ids=16%2C241&per_page=100&page=${n}`
const bills = (contact: number, n = 1) =>
  `${api}purchaseInvoices?trans_type_ids=3&contact_id=${contact}&per_page=50&page=${n}`
const payment = `${api}bankTrans/201`
const batch = `${api}bankTrans/202`
const page = (rows: object[], perPage: number, n = 1) => ({
  current_page: n,
  last_page: Math.max(1, Math.ceil(rows.length / perPage)),
  per_page: perPage,
  total: rows.length,
  data: rows.slice((n - 1) * perPage, n * perPage),
})
function billPage(rows: Bill[], n = 1) {
  const result = page(rows, 50, n)
  const sum = (field: 'due' | 'amount_after_tax') =>
    (result.data as Bill[]).reduce((total, row) => addDecimals(total, row[field]), '0')
  return { ...result, grand_subtotal: { due: sum('due'), amount_after_tax: sum('amount_after_tax') } }
}

const reads: string[] = []
let fixtures: Record<string, object>
let clock: Date
let onRead: (path: string) => void
const upstream = createServer((req, res) => {
  const path = req.url ?? ''
  reads.push(path)
  onRead(path)
  if (req.method !== 'GET' || !fixtures[path]) {
    res.writeHead(403).end()
    return
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ success: true, data: fixtures[path] }))
})
const closeables: Array<{ close(): Promise<void> }> = []
let port: number
async function connect(invoiceBaseCurrency?: string) {
  const client = new Client(
    { name: 'principal-statement-test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const gateway = createKledoHttpGateway({
    baseUrl: new URL(`http://127.0.0.1:${port}/api/v1/`),
    allowInsecureLoopback: true,
    token: 'fixture',
    ...(invoiceBaseCurrency ? { invoiceBaseCurrency } : {}),
    now: () => clock,
  })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const server = serveStdio(() => createKledoMcpServer({ gateway }), {
    legacy: 'reject',
    transport: b,
  })
  closeables.push(client, server)
  await client.connect(a)
  return client
}
let client: Client
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  port = (upstream.address() as AddressInfo).port
  client = await connect('SGD')
})
afterAll(async () => {
  await Promise.allSettled(closeables.map((item) => item.close()))
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})
beforeEach(() => {
  reads.length = 0
  // Still 30 March in UTC and already 31 March in Jakarta.
  clock = new Date('2026-03-30T17:30:00Z')
  onRead = () => {}
  fixtures = {
    [accounts]: page([{ id: 81, finance_account_category_id: 1, currency_id: null }], 100),
    [bank()]: page(
      [combined, single, { ...single, id: 203, contact_id: 73 }, { ...single, id: 204, valid: false }],
      100,
    ),
    [payment]: detail(single, 301),
    [batch]: detail(combined, 401, {
      allocations: batchPaid.map((row) => ({
        invoice_id: row.id,
        ref_number: row.ref_number,
        amount: row.amount_after_tax,
      })),
    }),
    [`${api}purchaseInvoices/301`]: purchase,
    [`${api}joinedPurchaseInvoices/401`]: joined,
    [bills(71)]: billPage([partial, undated]),
    [bills(72)]: billPage([...batchPaid, dueSoon, future]),
  }
})

async function call(args: Record<string, unknown> = {}, from = client) {
  const result = await from.callTool({
    name: 'kledo_report',
    arguments: { report: 'principal_statement', contactIds, period, ...args },
  })
  expect(JSON.stringify(result)).not.toContain('Private fixture')
  return result
}
type Statement = {
  data: Record<'currentPayable' | 'dueSchedule' | 'paymentsInPeriod', Record<string, unknown>> & {
    dueSchedule: { buckets: unknown[]; dueDates: Array<Record<string, unknown>> }
  }
  meta: { complete: boolean; warnings: string[] }
}
const statement = async (args = {}, from = client) => {
  const result = await call(args, from)
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
  return result.structuredContent as Statement
}
async function fails(code: string, args = {}) {
  const result = await call(args)
  expect(result.isError).toBe(true)
  expect(result.structuredContent).toBeUndefined()
  expect(JSON.stringify(result.content)).toContain(code)
}
const unknownHistory = {
  status: 'unavailable',
  reason: 'no_verified_historical_balance_source',
  openingBalance: null,
  closingBalance: null,
  difference: null,
}
const sgd = (amount: string) => [{ amount, currency: 'SGD' }]

describe('principal statement', () => {
  it('shows current balance, due dates and period payments for both contacts', async () => {
    const result = await statement()
    expect(result).toMatchObject({
      report: 'principal_statement',
      parameters: { contactIds, asOf: today, period },
      data: {
        currentPayable: {
          invoiceCount: 3,
          totalsByCurrency: sgd('16.3475'),
          invoices: [
            {
              id: '301',
              contactId: '71',
              documentNumber: 'PI/DEMO/301',
              paymentState: 'partially_paid',
              dueStatus: 'overdue',
              invoiceTotal: { amount: '17.25' },
              remaining: { amount: '10.2475' },
            },
            { id: '305', dueDate: null, dueStatus: 'unknown' },
            { id: '306', contactId: '72', invoiceDate: today, dueStatus: 'not_due' },
          ],
          contacts: [
            { contactId: '71', invoiceCount: 2, totalsByCurrency: sgd('12.2475') },
            { contactId: '72', invoiceCount: 1, totalsByCurrency: sgd('4.10') },
          ],
          excludedFuture: { invoiceCount: 1, totalsByCurrency: sgd('9.99'), invoices: [{ id: '307' }] },
        },
        paymentsInPeriod: {
          eventCount: 2,
          excludedInvalidCount: 1,
          total: { amount: '17.5025', currency: 'SGD' },
          individualPayments: { eventCount: 1, total: { amount: '7.0025' } },
          batchPayments: { eventCount: 1, invoiceCount: 2, total: { amount: '10.50' } },
          events: [
            {
              id: '202',
              contactId: '72',
              joinedInvoiceNumber: 'JPI/DEMO/01',
              allocations: [{ invoiceId: '302' }, { invoiceId: '303' }],
            },
            {
              id: '201',
              contactId: '71',
              paymentNumber: 'PP/DEMO/01',
              allocations: [{ invoiceId: '301', documentNumber: 'PI/DEMO/301' }],
            },
          ],
        },
        historicalReconciliation: unknownHistory,
      },
      provenance: {
        currentPayable: { basis: 'current_remaining', timeZone: 'Asia/Jakarta', pagesRead: 2, rowsScanned: 6 },
        paymentsInPeriod: { ledger: '/finance/bankTrans', dateBasis: 'trans_date' },
      },
      meta: { complete: true },
    })
    expect(result.data.dueSchedule.dueDates).toEqual([
      { dueDate: '2026-03-15', bucket: 'overdue', invoiceCount: 1, totalsByCurrency: sgd('10.2475'), invoiceIds: ['301'] },
      { dueDate: '2026-04-07', bucket: 'due_in_1_to_7_days', invoiceCount: 1, totalsByCurrency: sgd('4.10'), invoiceIds: ['306'] },
      { dueDate: null, bucket: 'unknown_due_date', invoiceCount: 1, totalsByCurrency: sgd('2.00'), invoiceIds: ['305'] },
    ])
    expect(result.data.dueSchedule.buckets).toHaveLength(6)
    // The schedule carries no total of its own that could be added to the balance.
    expect(Object.keys(result.data.dueSchedule)).toEqual(['buckets', 'dueDates'])
    const warnings = result.meta.warnings.join(' ')
    for (const text of [
      /Receivables.*not included/,
      /Never add or subtract/,
      /unknown, which does not mean zero/,
      /bank settlement/,
      /Future-dated/,
      /Invalid ledger entries/,
    ])
      expect(warnings).toMatch(text)
    // Each source is read once. The schedule adds no purchase invoice scan.
    expect([...reads].sort()).toEqual(Object.keys(fixtures).sort())
    // Balances are read last, so they include every payment found.
    expect(reads.slice(-2).sort()).toEqual([bills(71), bills(72)])
  })

  it('matches the three separate reports for the same contacts', async () => {
    const { data } = await statement()
    const separate = async (report: string, args: object = {}) => {
      const result = await client.callTool({
        name: 'kledo_report',
        arguments: { report, contactIds, ...args },
      })
      return (result.structuredContent as { data: Record<string, unknown> }).data
    }
    expect(data.currentPayable).toEqual(await separate('payable_by_invoice'))
    expect(data.paymentsInPeriod).toEqual(await separate('supplier_cash_out', { period }))
    const schedule = await separate('payment_due_schedule')
    expect(data.dueSchedule.buckets).toEqual(schedule.buckets)
    expect(data.dueSchedule.dueDates.map(({ invoiceIds, ...group }) => group)).toEqual(
      (schedule.dueDates as Array<Record<string, unknown>>).map(({ invoices, ...group }) => group),
    )
  })

  it('keeps the balance current when the payment period is in the past', async () => {
    const past = { from: '2025-12-01', to: '2025-12-31' }
    fixtures[bank(1, past)] = page([], 100)
    expect(await statement({ period: past, asOf: today })).toMatchObject({
      parameters: { asOf: today, period: past },
      data: {
        currentPayable: { totalsByCurrency: sgd('16.3475') },
        paymentsInPeriod: { eventCount: 0, total: { amount: '0', currency: null }, events: [] },
        historicalReconciliation: unknownHistory,
      },
    })
  })

  it('keeps history unknown when nothing is open or paid', async () => {
    fixtures[bank()] = page([], 100)
    fixtures[bills(71)] = billPage([])
    fixtures[bills(72)] = billPage(batchPaid)
    expect(await statement()).toMatchObject({
      data: {
        currentPayable: { invoiceCount: 0, totalsByCurrency: [], invoices: [] },
        dueSchedule: { dueDates: [] },
        paymentsInPeriod: { eventCount: 0 },
        historicalReconciliation: unknownHistory,
      },
    })
  })

  it('reads every page of both sources', async () => {
    const paid = Array.from({ length: 50 }, (_, i) => bill(5000 + i, 71, '1.00', '0'))
    const others = Array.from({ length: 100 }, (_, i) => ({ ...single, id: 6000 + i, contact_id: 73 }))
    fixtures[bills(71)] = billPage([...paid, partial])
    fixtures[bills(71, 2)] = billPage([...paid, partial], 2)
    fixtures[bank()] = page([...others, single], 100)
    fixtures[bank(2)] = page([...others, single], 100, 2)
    expect(await statement({ contactIds: ['71'] })).toMatchObject({
      data: {
        currentPayable: { invoiceCount: 1, totalsByCurrency: sgd('10.2475') },
        paymentsInPeriod: { eventCount: 1, total: { amount: '7.0025' } },
      },
      provenance: { currentPayable: { pagesRead: 2, rowsScanned: 51 } },
    })
    expect(reads.some((path) => path.includes('contact_id=72'))).toBe(false)
  })

  it('withholds unknown payable currencies and leaves the payment currency null', async () => {
    const result = await statement({}, await connect())
    expect(result).toMatchObject({
      data: {
        currentPayable: { totalsByCurrency: null, excludedFuture: { totalsByCurrency: null } },
        paymentsInPeriod: { total: { amount: '17.5025', currency: null } },
      },
    })
    expect(result.meta.warnings.filter((text) => /currency/i.test(text))).toHaveLength(2)
  })

  it.each([
    { contactIds: [] },
    { contactIds: undefined },
    { contactIds: ['71', '71'] },
    { contactIds: [71] },
    { period: undefined },
    { period: { from: today, to: '2026-03-01' } },
    { period: { from: '2026-03-01' } },
    { period: { from: '2026-03-01', to: '2026-04-01' } },
    { asOf: '2026-03-30' },
    { asOf: '2026-04-01' },
    { cursor: 'next' },
    { comparePeriod: period },
    { warehouseIds: ['2'] },
  ])('rejects unsupported input before any request %#', async (change) => {
    await fails('', change)
    expect(reads).toEqual([])
  })

  it('fails when the Jakarta day changes during the reads', async () => {
    onRead = (path) => {
      if (path === bills(72)) clock = new Date('2026-03-31T17:00:00Z')
    }
    await fails('SCHEMA_MISMATCH')
  })

  it.each([
    ['a denied payment detail', 'FORBIDDEN', () => delete fixtures[batch]],
    ['a denied balance scan', 'FORBIDDEN', () => delete fixtures[bills(72)]],
    [
      'an unlinked payment',
      'SCHEMA_MISMATCH',
      () => (fixtures[`${api}purchaseInvoices/301`] = { ...purchase, relations: [] }),
    ],
    [
      'an inconsistent balance',
      'SCHEMA_MISMATCH',
      () => (fixtures[bills(71)] = billPage([{ ...partial, status_id: 1 }])),
    ],
    [
      'a payment that names its open bill differently',
      'SCHEMA_MISMATCH',
      () => (fixtures[bills(71)] = billPage([{ ...partial, ref_number: 'PI/OTHER' }])),
    ],
    [
      'a payment that dates its open bill differently',
      'SCHEMA_MISMATCH',
      () => (fixtures[bills(71)] = billPage([{ ...partial, trans_date: '2026-01-03' }])),
    ],
    [
      'more than 100 payments',
      'UPSTREAM_RESPONSE_TOO_LARGE',
      () => {
        const rows = Array.from({ length: 101 }, (_, i) => ({ ...single, id: 6000 + i }))
        fixtures[bank()] = page(rows, 100)
        fixtures[bank(2)] = page(rows, 100, 2)
      },
    ],
    [
      'more than 100 invoice pages',
      'UPSTREAM_RESPONSE_TOO_LARGE',
      () => {
        const rows = Array.from({ length: 5001 }, (_, i) => bill(10_000 + i, 71, '1.00', '0'))
        fixtures[bills(71)] = billPage(rows)
      },
    ],
  ])('returns no partial statement for %s', async (_, code, arrange) => {
    arrange()
    await fails(code)
  })
})
