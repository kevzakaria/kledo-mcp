import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'

const payment = {
  id: 12,
  business_tran_id: 1,
  trans_type_id: 17,
  ref_number: 'IP/DEMO/02',
  trans_date: '2026-11-03',
  amount_after_tax: '6000000.00',
  currency_id: 0,
}
const paid = {
  id: 1,
  ref_number: 'INV/DEMO/01',
  trans_type_id: 5,
  status_id: 3,
  trans_date: '2026-10-28',
  due_date: '2026-11-27',
  shipping_date: null,
  contact: { id: 5, name: null, company: 'Fixture Customer' },
  memo: null,
  amount_after_tax: '10000000.00',
  due: 0,
  paid_date: '2026-11-05',
  items: [],
  relations: [payment],
}
let invoice: Record<string, unknown> = paid

const upstream = createServer((request, response) => {
  const data = request.url?.endsWith('/transactions') ? [payment] : invoice
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({ success: true, data }))
})

describe('explicit settlement date on a sales invoice', () => {
  let gateway: ReturnType<typeof createKledoHttpGateway>
  beforeAll(async () => {
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const { port } = upstream.address() as AddressInfo
    gateway = createKledoHttpGateway({
      baseUrl: new URL(`http://127.0.0.1:${port}/api/v1/`),
      token: 'fixture',
      allowInsecureLoopback: true,
    })
  })
  afterAll(() => new Promise<void>((resolve) => upstream.close(() => resolve())))

  const get = (changes: Record<string, unknown>) => {
    invoice = { ...paid, ...changes }
    return gateway.get({
      entity: 'sales_invoice',
      id: '1',
      include: ['payment_events'],
      lineItemLimit: 50,
      invoicePaymentLimit: 50,
      lineageLimit: 50,
      paymentEventLimit: 50,
    })
  }

  it('reports paid_date even when the last payment has another date', async () => {
    const result = await get({})
    expect(result.record.settledOn).toBe('2026-11-05')
    expect(result.paymentEvents?.[0]?.transactionDate).toBe('2026-11-03')
    expect(result.meta.warnings).toEqual([])
  })

  it.each([
    ['no paid_date', { paid_date: null }],
    ['another status', { status_id: 2 }],
    ['a voided invoice', { voided: true }],
    ['an invalid date', { paid_date: 'yesterday' }],
  ])('leaves settlement unconfirmed with %s', async (_label, changes) => {
    const result = await get(changes)
    expect(result.record).toMatchObject({ paymentState: 'paid', settledOn: null })
    expect(result.meta.warnings).toEqual([expect.stringMatching(/settlement date as unconfirmed/)])
  })

  it('omits settledOn while a balance remains', async () => {
    const result = await get({ due: 1, status_id: 2, paid_date: null })
    expect(result.record).not.toHaveProperty('settledOn')
    expect(result.meta.warnings).toEqual([])
  })
})
