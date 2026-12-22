import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'

import { normalizeEntityItem } from '../../src/kledo/entities.js'
import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../src/server/create-server.js'

const summary = {
  name: 'Alya',
  company: 'PT Maju Jaya',
  finance_contact_emails: [{ email: 'private@example.invalid' }],
}
const expense = {
  id: 101,
  ref_number: 'EXP/001',
  trans_date: '2026-08-03',
  contact_id: '9223372036854775807',
  contact: summary,
  currency_id: 0,
  currency_rate: 1,
  amount_after_tax: '125.0125',
  due: '125.0125',
}

describe('expense contact summaries', () => {
  it('returns expenses for both date filters when contact.id is absent', async () => {
    const partial = { ...expense, id: 102, ref_number: 'EXP/002', contact_id: 44, due: '25.01' }
    const paid = { ...expense, id: 103, ref_number: 'EXP/003', trans_date: '2026-07-18', due: 0 }
    const routes: Record<string, object[]> = {
      '/api/v1/finance/expenses?date_from=2026-08-01&date_to=2026-08-31&per_page=2&page=1':
        [expense, partial],
      '/api/v1/finance/expenses?payment_date_from=2026-08-01&payment_date_to=2026-08-31&per_page=2&page=1':
        [partial, paid],
    }
    const upstream = createServer((request, response) => {
      const rows = routes[request.url ?? '']
      const detail = request.url === '/api/v1/finance/expenses/103'
      if (request.method !== 'GET' || (!rows && !detail)) {
        response.writeHead(404).end()
        return
      }
      response.setHeader('content-type', 'application/json')
      const data = rows
        ? { current_page: 1, last_page: 1, per_page: 2, total: rows.length, data: rows }
        : { ...paid, contact: { ...summary, id: null } }
      response.end(JSON.stringify({ success: true, data }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const { port } = upstream.address() as AddressInfo
    const gateway = createKledoHttpGateway({
      baseUrl: new URL(`http://127.0.0.1:${port}/api/v1/`),
      token: 'fixture-secret',
      expenseBaseCurrency: 'EUR',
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
      const query = (field: string, fields: string[]) => client.callTool({
        name: 'kledo_query',
        arguments: {
          entity: 'expense',
          filters: [{ field, op: 'between', value: { from: '2026-08-01', to: '2026-08-31' } }],
          fields,
          pageSize: 2,
        },
      })
      const fields = ['reference', 'transactionDate', 'total', 'remaining', 'paymentState']
      const transactions = await query('transactionDate', fields)
      expect(transactions.isError).not.toBe(true)
      expect(transactions.structuredContent).toMatchObject({
        items: [
          {
            id: '101', reference: 'EXP/001', transactionDate: '2026-08-03',
            total: { amount: '125.0125', currency: 'EUR' },
            remaining: { amount: '125.0125', currency: 'EUR' }, paymentState: 'unpaid',
          },
          { id: '102', remaining: { amount: '25.01' }, paymentState: 'partially_paid' },
        ],
        meta: { complete: true },
      })
      expect(JSON.stringify(transactions)).not.toContain('Alya')

      const payments = await query('paymentDate', [...fields, 'party'])
      expect(payments.isError).not.toBe(true)
      expect(payments.structuredContent).toMatchObject({
        items: [
          { id: '102', party: { id: '44' }, paymentState: 'partially_paid' },
          {
            id: '103', reference: 'EXP/003', transactionDate: '2026-07-18',
            party: { id: expense.contact_id, displayName: 'PT Maju Jaya', personName: 'Alya' },
            total: { amount: '125.0125' }, remaining: { amount: '0' }, paymentState: 'paid',
          },
        ],
      })
      expect(JSON.stringify(payments)).not.toContain('private@example.invalid')

      const detail = await client.callTool({
        name: 'kledo_get',
        arguments: { entity: 'expense', id: '103', fields: ['party', 'paymentState', 'total'] },
      })
      expect(detail.structuredContent).toMatchObject({
        record: {
          id: '103', party: { id: expense.contact_id }, paymentState: 'paid', total: { currency: 'EUR' },
        },
      })
    } finally {
      await Promise.allSettled([client.close(), server.close()])
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it('preserves a full contact and never invents an ID from a name', () => {
    const full = { ...expense, contact: { ...summary, id: 44 } }
    expect(normalizeEntityItem('expense', full).party).toMatchObject({ id: '44' })
    expect(normalizeEntityItem('expense', { id: 102, contact: summary }).party).toBeNull()
    expect(normalizeEntityItem('expense', { ...expense, contact: null }).party).toBeNull()
  })

  it.each([
    { contact: { ...summary, id: 'invalid' } },
    { contact_id: 'invalid' },
    { contact: { name: 7 } },
    { id: 'invalid' },
    { amount_after_tax: 'invalid' },
    { due: 'invalid' },
  ])('still rejects malformed expense data %j', (invalid) => {
    expect(() => normalizeEntityItem('expense', { ...expense, ...invalid })).toThrow(ZodError)
  })

  it('keeps contact IDs mandatory for other documents and contact records', () => {
    expect(() => normalizeEntityItem('purchase_invoice', expense)).toThrow(ZodError)
    expect(() => normalizeEntityItem('contact', summary)).toThrow(ZodError)
  })
})
