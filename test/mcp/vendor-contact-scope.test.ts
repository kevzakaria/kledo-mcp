import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createKledoHttpGateway } from '../../src/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../src/server/create-server.js'

type RawContact = { id: number; name: string | null; company: string | null } & Record<string, unknown>
const personal = {
  email: 'private@example.invalid',
  phone: '+62000000000',
  address: 'private address',
  npwp: 'private-tax-id',
}
const contact = (id: number, company: string | null, change: object = {}): RawContact => ({
  id,
  name: null,
  company,
  group_id: null,
  type_id: 1,
  type_ids: [1],
  is_archive: 0,
  ...personal,
  ...change,
})

// One supplier under several spellings and branches, plus an unrelated near match.
const directory = [
  contact(801, 'PT. Vendor Demo'),
  contact(802, 'Vendor-Demo Cabang Utara', { type_id: 4, type_ids: [3, 1] }),
  contact(803, 'Vendor Demo (Cabang Selatan)', { is_archive: 1 }),
  contact(804, 'Vendor Demo', { type_ids: undefined, is_archive: undefined }),
  contact(805, 'Vendor Demo Pembeli', { type_id: 1, type_ids: [3] }),
  contact(806, null, { name: 'Vendor Demo Perorangan', group_id: 9 }),
  contact(807, 'Vendor Demolisi'),
]
const customer = contact(901, 'Pelanggan Contoh', { type_id: 3, type_ids: [3] })

const calls: string[] = []
let contacts: RawContact[] = []
const upstream = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://fixture.local')
  calls.push(req.url ?? '')
  const params = url.searchParams
  const reply = (data: unknown) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ success: true, data }))
  }
  const single = /^\/api\/v1\/finance\/contacts\/(\d+)$/.exec(url.pathname)
  if (req.method === 'GET' && single) {
    reply(contacts.find(({ id }) => String(id) === single[1]))
    return
  }
  const perPage = Number(params.get('per_page'))
  const page = Number(params.get('page'))
  if (req.method === 'GET' && url.pathname === '/api/v1/finance/contacts') {
    const search = params.get('search')?.toLowerCase() ?? ''
    const rows = contacts.filter(
      (row) =>
        `${row.company ?? ''} ${row.name ?? ''}`.toLowerCase().includes(search) &&
        (params.get('include_archive') === '1' || row.is_archive !== 1),
    )
    reply({
      current_page: page,
      last_page: Math.max(1, Math.ceil(rows.length / perPage)),
      per_page: perPage,
      total: rows.length,
      data: rows.slice((page - 1) * perPage, page * perPage),
    })
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/v1/finance/purchaseInvoices') {
    const id = Number(params.get('contact_id'))
    reply({
      current_page: 1,
      last_page: 1,
      per_page: perPage,
      total: 1,
      data: [
        {
          id: 7000 + id,
          contact_id: id,
          trans_type_id: 3,
          ref_number: `PI/DEMO/${id}`,
          trans_date: '2026-12-01',
          due_date: '2026-12-31',
          amount_after_tax: '1.10',
          due: '1.10',
          status_id: 1,
          currency_id: 0,
          currency_rate: '1',
        },
      ],
      grand_subtotal: { due: '1.10', amount_after_tax: '1.10' },
    })
    return
  }
  res.writeHead(403).end()
})
const client = new Client(
  { name: 'vendor-scope-test', version: '1.0.0' },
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
    invoiceBaseCurrency: 'IDR',
    now: () => new Date('2026-12-10T03:00:00Z'),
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
  contacts = [...directory, customer]
})

type Page = {
  items: Array<Record<string, unknown> & { id: string }>
  pageInfo: { nextCursor?: string; hasMore: boolean; total: number }
  meta: { complete: boolean; warnings: string[] }
}
const includeArchived = [{ field: 'archived', op: 'eq', value: true }]
async function query(args: Record<string, unknown> = {}): Promise<Page> {
  const result = await client.callTool({
    name: 'kledo_query',
    arguments: { entity: 'contact', filters: includeArchived, ...args },
  })
  expect(result.isError).not.toBe(true)
  for (const value of Object.values(personal)) expect(JSON.stringify(result)).not.toContain(value)
  return result.structuredContent as Page
}
/** The client side of the documented workflow for one spelling. */
async function everyPage(search: string) {
  const items: Page['items'] = []
  let cursor: string | undefined
  do {
    const page = await query({ search, pageSize: 2, ...(cursor ? { cursor } : {}) })
    items.push(...page.items)
    expect(page.meta.complete).toBe(!page.pageInfo.hasMore)
    cursor = page.pageInfo.nextCursor
    if (!cursor) expect(items).toHaveLength(page.pageInfo.total)
  } while (cursor)
  return items
}

describe('vendor contact scope', () => {
  it('shows identity, vendor status and archive state for ambiguous names', async () => {
    const { items } = await query({ search: 'vendor' })
    expect(items).toEqual(
      [
        ['801', 'PT. Vendor Demo', null, null, ['1'], true, false],
        ['802', 'Vendor-Demo Cabang Utara', null, null, ['3', '1'], true, false],
        ['803', 'Vendor Demo (Cabang Selatan)', null, null, ['1'], true, true],
        ['804', 'Vendor Demo', null, null, [], null, null],
        ['805', 'Vendor Demo Pembeli', null, null, ['3'], false, false],
        ['806', null, 'Vendor Demo Perorangan', '9', ['1'], true, false],
        ['807', 'Vendor Demolisi', null, null, ['1'], true, false],
      ].map(([id, companyName, personName, groupId, typeIds, isVendor, archived]) => ({
        kind: 'contact',
        id,
        displayName: companyName ?? personName,
        companyName,
        personName,
        groupId,
        typeIds,
        isVendor,
        archived,
      })),
    )
  })

  it('keeps vendor status unknown for an empty role list even with a singular type', async () => {
    contacts = [contact(808, 'Vendor Demo', { type_ids: [] })]
    const { items } = await query({ fields: ['typeIds', 'isVendor'] })
    expect(items).toEqual([{ kind: 'contact', id: '808', typeIds: [], isVendor: null }])
  })

  it('returns the same vendor status from a projection and from kledo_get', async () => {
    const { items } = await query({ search: 'Utara', fields: ['isVendor'] })
    expect(items).toEqual([{ kind: 'contact', id: '802', isVendor: true }])
    const detail = await client.callTool({
      name: 'kledo_get',
      arguments: { entity: 'contact', id: '802' },
    })
    expect(detail.structuredContent).toMatchObject({
      record: { id: '802', typeIds: ['3', '1'], isVendor: true, archived: false },
    })
  })

  it('collects candidates across pages and spellings, then reports confirmed IDs only', async () => {
    const candidates = new Map<string, Page['items'][number]>()
    let matches = 0
    for (const search of ['PT. Vendor Demo', 'Vendor-Demo', 'Vendor Demo (Cabang']) {
      for (const item of await everyPage(search)) {
        matches++
        const known = candidates.get(item.id)
        if (known) expect(item).toEqual(known)
        candidates.set(item.id, item)
      }
    }
    // 803 matches two spellings. 802 matches only the hyphenated one.
    expect(matches).toBe(8)
    expect([...candidates.keys()].sort()).toEqual(['801', '802', '803', '804', '805', '806', '807'])
    expect(calls.filter((url) => url.includes('search=Vendor+Demo&'))).toHaveLength(3)

    calls.length = 0
    const confirmed = ['801', '802', '803']
    const report = await client.callTool({
      name: 'kledo_report',
      arguments: { report: 'payable_by_invoice', contactIds: confirmed },
    })
    expect(report.structuredContent).toMatchObject({
      parameters: { contactIds: confirmed },
      data: { invoiceCount: 3, totalsByCurrency: [{ amount: '3.30', currency: 'IDR' }] },
    })
    expect(calls.map((url) => new URL(url, 'http://x').searchParams.get('contact_id')).sort()).toEqual(
      confirmed,
    )
  })

  it.each(['payable_by_invoice', 'payment_due_schedule', 'supplier_cash_out', 'principal_statement'])(
    'rejects names, repeats and missing scope for %s before any request',
    async (report) => {
      const period = { from: '2026-12-01', to: '2026-12-10' }
      for (const contactIds of [undefined, [], ['801', '801'], ['Vendor Demo'], [' 801']]) {
        const result = await client.callTool({
          name: 'kledo_report',
          arguments: { report, contactIds, ...(report.startsWith('pay') ? {} : { period }) },
        })
        expect(result.isError).toBe(true)
      }
      expect(calls).toEqual([])
    },
  )

  it('keeps repeated rows and flags repeated and conflicting IDs without names', async () => {
    contacts = [
      contact(801, 'Vendor Demo', { type_ids: [1, 3] }),
      contact(801, 'Vendor Demo', { type_ids: [3, 1] }),
      contact(802, 'Vendor Demo Utara'),
      contact(802, 'Vendor Demo Utara', { is_archive: 1 }),
    ]
    // Detection covers fields the projection leaves out.
    const { items, meta } = await query({ fields: ['displayName'] })
    expect(items).toHaveLength(4)
    expect(meta.warnings).toEqual([
      expect.stringMatching(/^Repeated contact IDs.* 801$/),
      expect.stringMatching(/^Contact IDs with conflicting details.* 802$/),
    ])
    expect(meta.warnings.join()).not.toContain('Vendor Demo')
  })

  it('leaves repeats across pages to the client', async () => {
    contacts = [contact(801, 'A'), contact(802, 'B'), contact(801, 'A')]
    const first = await query({ pageSize: 2 })
    const second = await query({ pageSize: 2, cursor: first.pageInfo.nextCursor })
    expect([...first.items, ...second.items].map(({ id }) => id)).toEqual(['801', '802', '801'])
    expect([first.meta.warnings, second.meta.warnings]).toEqual([[], []])
  })

  it('names the search limits that apply to possible vendors', async () => {
    const typeFilter = { field: 'typeId', op: 'eq', value: '1' }
    const complete = (await query({ search: 'Vendor Demo' })).meta.warnings
    expect(complete).toEqual([expect.stringContaining('this search text only')])
    expect(complete[0]).not.toMatch(/Archived|typeId/)

    const active = await query({ search: 'Vendor Demo', filters: [typeFilter] })
    expect(active.items.map(({ id }) => id)).not.toContain('803')
    expect(active.meta.warnings).toEqual([
      expect.stringMatching(/Archived contacts may be missing.*Remove the typeId filter/),
    ])

    const none = await query({ search: 'Vendor Dmeo' })
    expect(none).toMatchObject({
      items: [],
      meta: { complete: true, warnings: [expect.stringContaining('other spellings')] },
    })
  })

  const sent = () => calls.map((url) => new URL(url, 'http://x').searchParams.get('search'))
  it.each([
    ['PT Vendor Demo', 'Vendor Demo'],
    ['PT. Vendor Demo', 'Vendor Demo'],
    ['cv Vendor Demo', 'Vendor Demo'],
    ['Cv.  Vendor Demo', 'Vendor Demo'],
    ['P.T. Vendor Demo', 'Vendor Demo'],
    ['p. t. Vendor Demo', 'Vendor Demo'],
    ['C. V. Vendor Demo', 'Vendor Demo'],
    ['  PT\tVendor Demo ', 'Vendor Demo'],
    ['PT. Vendor-Demo & Co. (Cabang Utara)', 'Vendor-Demo & Co. (Cabang Utara)'],
    ['PT Vendor PT Demo', 'Vendor PT Demo'],
    ['PT CV Vendor Demo', 'CV Vendor Demo'],
    ['PT ABC', 'ABC'],
    ['PT A-1 B', 'A-1 B'],
  ])('searches %j once as %j and warns without the name', async (search, expected) => {
    const { meta } = await query({ search })
    expect(sent()).toEqual([expected])
    const warning = meta.warnings.find((text) => text.includes('leading PT or CV'))
    expect(warning).toMatch(/other companies and roles.*user confirm.*normalizeSupplierName to false/)
    expect(meta.warnings.join()).not.toMatch(/Vendor|Demo|ABC|A-1/)
  })

  it.each([
    'Vendor Demo',
    'Vendor PT Demo',
    'Vendor Demo CV.',
    'PTPN Demo',
    'CVT Demo',
    'PT.Vendor Demo',
    'PT-Vendor Demo',
    'PT, Vendor Demo',
    'PT.. Vendor Demo',
    'P T Vendor Demo',
    'P.T Vendor Demo',
    'P. Tani Demo',
    'UD Vendor Demo',
    'PT',
    'cv.',
    'PT AB',
    'PT ...',
    'CV. - &',
  ])('searches %j as typed', async (search) => {
    const { meta } = await query({ search })
    expect(sent()).toEqual([search])
    expect(meta.warnings.join()).not.toContain('leading PT or CV')
  })

  it('searches the typed prefix in literal mode', async () => {
    const { items, meta } = await query({ search: 'PT. Vendor Demo', normalizeSupplierName: false })
    expect(sent()).toEqual(['PT. Vendor Demo'])
    expect(items.map(({ id }) => id)).toEqual(['801'])
    expect(meta.warnings).toEqual([expect.stringContaining('this search text only')])
  })

  it('keeps filters, sort, projection, stored names and separate IDs', async () => {
    contacts = [contact(801, 'PT. Vendor Demo'), contact(802, 'PT Vendor Demo'), contact(803, 'Vendor Demo')]
    const { items } = await query({
      search: 'PT. Vendor Demo',
      filters: [...includeArchived, { field: 'groupId', op: 'eq', value: '9' }],
      sort: [{ field: 'company', direction: 'asc' }],
      fields: ['companyName'],
    })
    expect(items).toEqual([
      { kind: 'contact', id: '801', companyName: 'PT. Vendor Demo' },
      { kind: 'contact', id: '802', companyName: 'PT Vendor Demo' },
      { kind: 'contact', id: '803', companyName: 'Vendor Demo' },
    ])
    expect(calls).toEqual([
      '/api/v1/finance/contacts?search=Vendor+Demo&include_archive=1&group_id=9&sort_by=company&order_by=asc&per_page=20&page=1',
    ])
  })

  it('warns about a broadened search even when it returns customers only', async () => {
    const { items, meta } = await query({ search: 'PT Pelanggan' })
    expect(items).toMatchObject([{ id: '901', isVendor: false }])
    expect(meta.warnings).toEqual([expect.stringContaining('leading PT or CV')])
  })

  it('binds a cursor to the typed text and the search mode', async () => {
    const page = { search: 'PT. Vendor Demo', pageSize: 2 }
    const { pageInfo } = await query(page)
    const cursor = pageInfo.nextCursor
    expect((await query({ ...page, normalizeSupplierName: true, cursor })).items).toHaveLength(2)
    expect(sent()).toEqual(['Vendor Demo', 'Vendor Demo'])

    calls.length = 0
    for (const change of [
      { normalizeSupplierName: false },
      { search: 'Vendor Demo' },
      { search: 'PT Vendor Demo' },
    ]) {
      const result = await client.callTool({
        name: 'kledo_query',
        arguments: { entity: 'contact', filters: includeArchived, ...page, ...change, cursor },
      })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).toContain('INVALID_CURSOR')
    }
    expect(calls).toEqual([])
  })

  it('leaves searches on other entities as typed and rejects the option there', async () => {
    await client.callTool({
      name: 'kledo_query',
      arguments: { entity: 'purchase_invoice', search: 'PT. Vendor Demo' },
    })
    expect(sent()).toEqual(['PT. Vendor Demo'])

    calls.length = 0
    for (const input of [
      { entity: 'purchase_invoice', search: 'PT. Vendor Demo' },
      { entity: 'product', search: 'PT. Vendor Demo' },
      { entity: 'contact' },
    ])
      for (const normalizeSupplierName of [true, false]) {
        const result = await client.callTool({
          name: 'kledo_query',
          arguments: { ...input, normalizeSupplierName },
        })
        expect(result.isError).toBe(true)
        expect(JSON.stringify(result)).toContain('INVALID_ARGUMENT')
      }
    expect(calls).toEqual([])
  })

  it('adds no warning to a contact list or a customer search', async () => {
    expect((await query({ filters: [] })).meta.warnings).toEqual([])
    const { items, meta } = await query({ search: 'Pelanggan', filters: [] })
    expect(items).toMatchObject([{ id: '901', isVendor: false }])
    expect(meta.warnings).toEqual([])
  })
})
