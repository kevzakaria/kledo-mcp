// Pass this self-contained function to an authorized browser's page.evaluate.
// Read rendered Indonesian Kledo table cells only. Never read credentials,
// hidden application state, contact data, memos or network responses.
export function readExpensePage() {
  function requireUI(ok) {
    if (!ok) throw new Error('Check expense filters, pagination, column layout and totals')
  }
  const iso = (text) => {
    requireUI(/^\d{2}\/\d{2}\/\d{4}$/.test(text))
    return text.split('/').reverse().join('-')
  }
  const inputs = [...document.querySelectorAll('input[placeholder^="Tanggal"]')]
  requireUI(
    inputs.length === 6 &&
      inputs[2].id === 'FilterForm_payment_date' &&
      inputs[4].id === 'FilterForm_paid_date',
  )
  function range(i) {
    const from = inputs[i].value,
      to = inputs[i + 1].value
    return !from && !to ? null : { from: iso(from), to: iso(to) }
  }
  const transactionDate = range(0),
    paymentDate = range(2),
    paidDate = range(4)
  requireUI(Boolean(transactionDate) !== Boolean(paymentDate) && !paidDate)
  const totals = [...document.body.innerText.matchAll(/Total\s+([\d.]+)\s+data\b/g)].map((m) =>
    Number(m[1].replaceAll('.', '')),
  )
  requireUI(totals.length && new Set(totals).size === 1)
  const active = [...document.querySelectorAll('.ant-pagination-item-active')]
    .filter((e) => e.getBoundingClientRect().height > 0)
    .map((e) => Number(e.innerText.trim()))
  requireUI(new Set(active).size <= 1)
  const page = active[0] ?? 1
  let currency
  const money = (text) => {
    const match = /^(Rp|[A-Z]{3})\s*(-?\d{1,3}(?:\.\d{3})*,\d{2})$/.exec(text)
    requireUI(match)
    const code = match[1] === 'Rp' ? 'IDR' : match[1]
    currency ??= code
    requireUI(code === currency)
    return match[2].replaceAll('.', '').replace(',', '.')
  }
  const states = { Lunas: 'paid', 'Belum Dibayar': 'unpaid', 'Dibayar Sebagian': 'partially_paid' }
  const tables = [...document.querySelectorAll('table')]
    .filter((t) => t.querySelector('thead')?.innerText.includes('Sisa Tagihan'))
    .map((t) => {
      const headers = [...t.querySelectorAll('thead th')].map((e) => e.innerText.trim())
      const columns = ['Nomor', 'Tanggal', 'Status', 'Total', 'Sisa Tagihan'].map((h) =>
        headers.indexOf(h),
      )
      requireUI(columns.every((i) => i >= 0))
      const read = (tr) => {
        const cells = tr.querySelectorAll('td')
        return columns.map((i) => cells[i]?.innerText.trim())
      }
      const rows = [...t.querySelectorAll('tbody tr')]
        .filter(
          (tr) =>
            tr.getBoundingClientRect().height > 0 &&
            !tr.classList.contains('ant-table-placeholder'),
        )
        .map((tr) => {
          const [ref, date, label, total, remaining] = read(tr)
          requireUI(ref && Object.hasOwn(states, label))
          return [ref, iso(date), states[label], money(total), money(remaining)]
        })
      const footer = t.querySelector('tfoot tr')
      requireUI(footer)
      const [, , , total, remaining] = read(footer)
      return { rows, footer: { total: money(total), remaining: money(remaining) } }
    })
  requireUI(tables.length && tables.every((t) => JSON.stringify(t) === JSON.stringify(tables[0])))
  return {
    capturedAt: new Date().toISOString(),
    transactionDate,
    paymentDate,
    paidDate,
    page,
    totalRows: totals[0],
    currency,
    ...tables[0],
  }
}
