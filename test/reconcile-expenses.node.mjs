import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { reconcileExpenses } from '../scripts/reconcile-expenses.mjs'

const period = { from: '2026-08-01', to: '2026-08-31' }
const capturedAt = '2026-08-31T12:00:00Z'
const raw = (i) => ({
  id: String(i),
  reference: 'EXP/FIXTURE/' + i,
  transactionDate: period.from,
  paymentState: 'paid',
  total: { currency: 'SGD', amount: '1.005' },
  remaining: { currency: 'SGD', amount: '0' },
})
function fixture(count = 21) {
  const calls = []
  const items = Array.from({ length: count }, (_, i) => raw(i + 1))
  const ui = items.map((i) => [i.reference, period.from, 'paid', '1.01', '0.00'])
  const view = (field) => {
    const page = {
      capturedAt,
      transactionDate: null,
      paymentDate: null,
      paidDate: null,
      [field]: period,
      currency: 'SGD',
      totalRows: count,
      page: 1,
      footer: { total: count ? '21.11' : '0.00', remaining: '0.00' },
    }
    return [
      { ...page, rows: ui.slice(0, 20) },
      ...(count ? [{ ...page, page: 2, rows: ui.slice(20) }] : []),
    ]
  }
  const current = { transactionDate: view('transactionDate'), paymentDate: view('paymentDate') }
  const client = {
    async callTool({ name, arguments: args }) {
      calls.push({ name, ...args })
      const start = args.cursor ? 20 : 0
      const hasMore = count > start + 20
      return {
        structuredContent: {
          entity: 'expense',
          items: structuredClone(items.slice(start, start + 20)),
          meta: { complete: !hasMore, fetchedAt: capturedAt },
          pageInfo: { total: count, hasMore, ...(hasMore ? { nextCursor: 'next' } : {}) },
        },
      }
    },
  }
  return { current, items, client, calls }
}

test('reads two pages of each independent filter and rounds a sum once', async () => {
  const { client, current, calls } = fixture()
  const previous = structuredClone(current)
  previous.transactionDate[0].rows[0][2] = 'unpaid'
  const output = await reconcileExpenses(client, { current, previous })
  assert.equal(output.verdict, 'match')
  assert.equal(output.unique, 21)
  assert.deepEqual(output.transactionDate.changes, { added: 0, changed: 1, removed: 0 })
  assert.equal(output.transactionDate.footerChecked, true)
  assert.deepEqual(
    calls.map((c) => c.filters),
    ['transactionDate', 'transactionDate', 'paymentDate', 'paymentDate'].map((field) => [
      { field, op: 'between', value: period },
    ]),
  )
  assert.ok(calls.every((c) => c.name === 'kledo_query' && c.entity === 'expense'))
  assert.deepEqual(
    calls.map((c) => c.cursor),
    [undefined, 'next', undefined, 'next'],
  )
  assert.doesNotMatch(JSON.stringify(output), /FIXTURE|21\.11/)
})

test('permits a payment for an expense from an earlier period', async () => {
  const { client, current, items } = fixture()
  const original = client.callTool
  client.callTool = async (call) => {
    if (call.arguments.filters[0].field === 'paymentDate') {
      items[0] = { ...raw(99), transactionDate: '2026-07-01' }
    }
    return original(call)
  }
  current.paymentDate[0].rows[0] = ['EXP/FIXTURE/99', '2026-07-01', 'paid', '1.01', '0.00']
  const result = await reconcileExpenses(client, { current })
  assert.equal(result.verdict, 'match')
  assert.equal(result.unique, 22)
})

test('distinguishes confirmed empty pages from tool and transport failures', async () => {
  const { client, current } = fixture(0)
  const output = await reconcileExpenses(client, { current })
  assert.equal(output.verdict, 'match')
  assert.equal(output.unique, 0)
  for (const callTool of [
    async () => ({ isError: true }),
    async () => {
      throw Error('private data')
    },
  ]) {
    assert.deepEqual(await reconcileExpenses({ callTool }, { current }), {
      verdict: 'error',
      reason: 'query_failed',
    })
  }
})

test('detects individual differences, missing documents and independent footer mismatches', async () => {
  const { client, current } = fixture()
  const page = current.transactionDate[0]
  page.rows[0] = [page.rows[0][0], period.to, 'partially_paid', '1.02', '0.01']
  page.rows[1] = ['EXP/FIXTURE/999', period.from, 'paid', '1.01', '0.00']
  page.footer.total = '21.21'
  const result = await reconcileExpenses(client, { current })
  assert.equal(result.verdict, 'mismatch')
  assert.deepEqual(result.transactionDate.mismatches, {
    missing: 1,
    extra: 1,
    date: 1,
    status: 1,
    currency: 0,
    total: 1,
    remaining: 1,
    footer: 1,
  })
})

test('does not aggregate unknown or mixed amounts', async () => {
  const { client, current, items } = fixture()
  items[0].total.currency = null
  items[1].remaining.currency = 'USD'
  const result = await reconcileExpenses(client, { current })
  assert.equal(result.verdict, 'mismatch')
  assert.equal(result.paymentDate.mismatches.currency, 2)
  assert.equal(result.paymentDate.footerChecked, false)
})

for (const [label, reason, mutate] of [
  [
    'overlapping filters',
    'ui_filter',
    (p) => {
      p[0].transactionDate = period
    },
  ],
  [
    'settlement filter',
    'invalid_snapshot',
    (p) => {
      p[0].paidDate = period
    },
  ],
  [
    'duplicate page',
    'ui_page',
    (p) => {
      p[1].page = 1
    },
  ],
  ['missing page', 'ui_incomplete', (p) => p.pop()],
  [
    'duplicate UI number',
    'ui_duplicate',
    (p) => {
      p[1].rows[0] = p[0].rows[0]
    },
  ],
  [
    'changing UI count',
    'ui_changed',
    (p) => {
      p[1].totalRows++
    },
  ],
])
  test(label, async () => {
    const { client, current, calls } = fixture()
    mutate(current.paymentDate)
    assert.equal((await reconcileExpenses(client, { current })).reason, reason)
    assert.equal(calls.length, 0)
  })

for (const [label, reason, mutate] of [
  [
    'missing cursor',
    'mcp_pagination',
    (p) => {
      delete p.pageInfo.nextCursor
    },
  ],
  [
    'invalid complete',
    'mcp_pagination',
    (p) => {
      p.meta.complete = true
    },
  ],
  [
    'duplicate ID',
    'mcp_duplicate',
    (p) => {
      p.items[1].id = '1'
    },
  ],
  [
    'duplicate number',
    'mcp_duplicate',
    (p) => {
      p.items[1].reference = p.items[0].reference
    },
  ],
  [
    'missing status',
    'mcp_incomplete',
    (p) => {
      delete p.items[0].paymentState
    },
  ],
  [
    'changing total',
    'mcp_changed',
    (p, n) => {
      if (n === 2) p.pageInfo.total++
    },
  ],
  [
    'changing record',
    'mcp_changed',
    (p, n) => {
      if (n === 3) p.items[0].paymentState = 'unpaid'
    },
  ],
])
  test(label, async () => {
    const { client, current, calls } = fixture()
    const original = client.callTool
    client.callTool = async (call) => {
      const response = await original(call)
      mutate(response.structuredContent, calls.length)
      return response
    }
    assert.equal((await reconcileExpenses(client, { current })).reason, reason)
  })

test('the live command requires an explicit flag even with a snapshot', () => {
  const child = spawnSync(process.execPath, ['scripts/reconcile-expenses-live.mjs'], {
    env: {},
    encoding: 'utf8',
    input: JSON.stringify({ current: fixture(0).current }),
  })
  assert.equal(child.status, 1)
  assert.equal(JSON.parse(child.stdout).reason, 'live_opt_in_required')
})
