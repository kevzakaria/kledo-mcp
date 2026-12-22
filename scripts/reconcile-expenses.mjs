import { z } from 'zod'
import { addDecimals } from '../dist/domain/decimal.js'

const date = z.iso.date()
const range = z.strictObject({ from: date, to: date }).refine((r) => r.from <= r.to)
const state = z.enum(['paid', 'unpaid', 'partially_paid'])
const allowedCodes = new Set(Intl.supportedValuesOf('currency'))
const code = z.string().refine(value => allowedCodes.has(value))
const reference = z.string().trim().min(1)
const displayed = z.string().regex(/^-?\d{1,40}\.\d{2}$/)
const uiPage = z.strictObject({
  capturedAt: z.iso.datetime(),
  transactionDate: range.nullable(),
  paymentDate: range.nullable(),
  paidDate: z.null(),
  page: z.int().positive(),
  totalRows: z.int().nonnegative(),
  currency: code,
  rows: z.array(z.tuple([reference, date, state, displayed, displayed])),
  footer: z.strictObject({ total: displayed, remaining: displayed }),
})
const pages = z.array(uiPage).min(1)
const snapshot = z.strictObject({ transactionDate: pages, paymentDate: pages })
const input = z.strictObject({ current: snapshot, previous: snapshot.optional() })
const money = z.object({
  amount: z.string().regex(/^-?\d{1,40}(?:\.\d{1,40})?$/),
  currency: code.nullable(),
})
const resultPage = z.object({
  entity: z.literal('expense'),
  items: z.array(
    z.object({
      id: reference,
      reference,
      transactionDate: date,
      paymentState: state,
      total: money,
      remaining: money,
    }),
  ),
  pageInfo: z.object({
    hasMore: z.boolean(),
    nextCursor: reference.optional(),
    total: z.int().nonnegative(),
  }),
  meta: z.object({ complete: z.boolean(), fetchedAt: z.iso.datetime() }),
})

class CheckError extends Error {}
function check(ok, reason) {
  if (!ok) throw new CheckError(reason)
}

// Compare each displayed cell separately. For the footer, round only after
// summing unrounded decimal strings, so fractional cents survive pagination.
function cents(amount) {
  const [whole, fraction = ''] = amount.replace(/^-/, '').split('.')
  const value = BigInt(whole + fraction.padEnd(2, '0').slice(0, 2)) + (fraction[2] >= '5' ? 1n : 0n)
  return amount.startsWith('-') ? -value : value
}

const fields = ['transactionDate', 'paymentDate']
function readUI(pages, field, period) {
  const first = pages[0]
  const rows = new Map()
  for (const [index, page] of pages.entries()) {
    const other = field === 'transactionDate' ? 'paymentDate' : 'transactionDate'
    check(
      page[other] === null &&
        period &&
        page[field]?.from === period.from &&
        page[field]?.to === period.to,
      'ui_filter',
    )
    check(
      page.page === index + 1 && (page.rows.length || (pages.length === 1 && page.totalRows === 0)),
      'ui_page',
    )
    check(
      page.totalRows === first.totalRows &&
        page.currency === first.currency &&
        page.footer.total === first.footer.total &&
        page.footer.remaining === first.footer.remaining,
      'ui_changed',
    )
    for (const [ref, ...row] of page.rows) {
      check(!rows.has(ref), 'ui_duplicate')
      rows.set(ref, row)
    }
  }
  check(rows.size === first.totalRows, 'ui_incomplete')
  return rows
}

async function query(client, field, period) {
  const rows = new Map(),
    ids = new Set(),
    cursors = new Set(),
    fetchedAt = []
  const pageSize = 20
  let cursor, total
  do {
    check(fetchedAt.length < 500, 'page_limit')
    const args = {
      entity: 'expense',
      fields: ['id', 'reference', 'transactionDate', 'paymentState', 'total', 'remaining'],
      filters: [{ field, op: 'between', value: period }],
      pageSize,
      ...(cursor ? { cursor } : {}),
    }
    const result = await client.callTool({ name: 'kledo_query', arguments: args })
    check(!result.isError, 'query_failed')
    const parsed = resultPage.safeParse(result.structuredContent)
    check(parsed.success, 'mcp_incomplete')
    const { items, meta, pageInfo } = parsed.data
    fetchedAt.push(meta.fetchedAt)
    total ??= pageInfo.total
    check(total === pageInfo.total, 'mcp_changed')
    check(
      items.length === Math.min(pageSize, total - rows.size) &&
        pageInfo.hasMore === (rows.size + items.length < total) &&
        meta.complete === !pageInfo.hasMore &&
        Boolean(pageInfo.nextCursor) === pageInfo.hasMore,
      'mcp_pagination',
    )
    for (const item of items) {
      check(!ids.has(item.id) && !rows.has(item.reference), 'mcp_duplicate')
      ids.add(item.id)
      rows.set(item.reference, item)
    }
    cursor = pageInfo.nextCursor
    check(!cursors.has(cursor), 'mcp_cursor_loop')
    cursors.add(cursor)
  } while (cursor)
  return { rows, fetchedAt }
}

function changes(before, after) {
  let added = 0,
    changed = 0,
    removed = 0
  for (const [ref, row] of after) {
    if (!before.has(ref)) added++
    else if (JSON.stringify(before.get(ref)) !== JSON.stringify(row)) changed++
  }
  for (const ref of before.keys()) if (!after.has(ref)) removed++
  return { added, changed, removed }
}

function compare(ui, mcp, page, period, field) {
  const mismatches = {
    missing: 0,
    extra: 0,
    date: 0,
    status: 0,
    currency: 0,
    total: 0,
    remaining: 0,
    footer: 0,
  }
  const counts = { paid: 0, unpaid: 0, partially_paid: 0 }
  for (const ref of ui.keys()) if (!mcp.has(ref)) mismatches.missing++
  let total = '0',
    remaining = '0'
  for (const [ref, item] of mcp) {
    const row = ui.get(ref)
    counts[item.paymentState]++
    if (item.total.currency !== page.currency || item.remaining.currency !== page.currency) {
      mismatches.currency++
    } else {
      total = addDecimals(total, item.total.amount)
      remaining = addDecimals(remaining, item.remaining.amount)
    }
    if (!row) {
      mismatches.extra++
      continue
    }
    if (
      row[0] !== item.transactionDate ||
      (field === 'transactionDate' && (row[0] < period.from || row[0] > period.to))
    )
      mismatches.date++
    if (row[1] !== item.paymentState) mismatches.status++
    if (cents(row[2]) !== cents(item.total.amount)) mismatches.total++
    if (cents(row[3]) !== cents(item.remaining.amount)) mismatches.remaining++
  }
  const footerChecked = mismatches.currency === 0
  if (footerChecked) {
    if (cents(total) !== cents(page.footer.total)) mismatches.footer++
    if (cents(remaining) !== cents(page.footer.remaining)) mismatches.footer++
  }
  return { counts, mismatches, footerChecked }
}

// Only counts, timestamps and fixed diagnostic codes leave this module.
export async function reconcileExpenses(client, data) {
  try {
    const parsed = input.safeParse(data)
    check(parsed.success, 'invalid_snapshot')
    const { current, previous } = parsed.data
    const period = current.transactionDate[0].transactionDate
    const views = fields.map((field) => ({
      field,
      pages: current[field],
      rows: readUI(current[field], field, period),
      prior: previous && readUI(previous[field], field, period),
    }))
    const results = {}
    const seen = new Map(),
      references = new Map()
    let matched = true
    for (const { field, pages, rows, prior } of views) {
      const mcp = await query(client, field, period)
      const comparison = compare(rows, mcp.rows, pages[0], period, field)
      if (Object.values(comparison.mismatches).some(Boolean)) matched = false
      for (const [ref, item] of mcp.rows) {
        check(!references.has(item.id) || references.get(item.id) === ref, 'mcp_changed')
        check(!seen.has(ref) || seen.get(ref) === JSON.stringify(item), 'mcp_changed')
        references.set(item.id, ref)
        seen.set(ref, JSON.stringify(item))
      }
      results[field] = {
        capturedAt: pages.map((p) => p.capturedAt),
        fetchedAt: mcp.fetchedAt,
        uiRows: rows.size,
        mcpRows: mcp.rows.size,
        ...comparison,
        ...(prior && {
          previousAt: previous[field].map((p) => p.capturedAt),
          changes: changes(prior, rows),
        }),
      }
    }
    return { verdict: matched ? 'match' : 'mismatch', period, unique: seen.size, ...results }
  } catch (error) {
    return {
      verdict: 'error',
      reason: error instanceof CheckError ? error.message : 'query_failed',
    }
  }
}
