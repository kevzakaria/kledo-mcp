# Reconcile expense documents

Use this source-checkout check to compare two independent Kledo UI views to
the built MCP server. It reads expense documents. For cash movements, use
[`expense_cash_out`](tool-reference.md) and compare the dated payments in
Kas & Bank. An instalment can be absent from the document payment filter.

## Capture the UI evidence

Use an authorized browser on the same tenant and an account with equivalent
visibility. Keep all snapshots private and outside the checkout. Never use
MCP output or API responses to populate the UI side.

1. Open **Biaya**, select **Semua**, clear search and unrelated filters,
   and open **Filter** so all three date inputs are present. Set only
   **Tanggal Transaksi**. Leave **Tanggal Pembayaran** and **Tanggal
   Pelunasan** empty.
2. Close the popover, wait for the results to settle and select **Lihat
   Total**. Use the full filtered footer on every page. With an authorized
   browser adapter, pass [readExpensePage](../scripts/read-expense-page.mjs)
   to `page.evaluate(readExpensePage)` for each UI page in order. Collect
   these results in `current.transactionDate`.
3. Clear **Tanggal Transaksi** before setting **Tanggal Pembayaran** to
   the same inclusive range. Keep **Tanggal Pelunasan** empty. Capture all
   pages into `current.paymentDate`. Restore the original filters.
4. Optionally supply a prior pair as `previous` for added, changed and
   removed document counts. Compare snapshots of the same tenant and period.

For a browser adapter with an authorized page already open, collect each
page after the UI has finished loading. The helper reads one page per call.

```js
import { readExpensePage } from './scripts/read-expense-page.mjs'

const current = { transactionDate: [], paymentDate: [] }
// Repeat for each page in the transaction view.
current.transactionDate.push(await page.evaluate(readExpensePage))
// Switch filters as described in step 3, then repeat for each payment page.
current.paymentDate.push(await page.evaluate(readExpensePage))
const snapshot = JSON.stringify({ current })
```

The capture helper reads the Indonesian table and expects a displayed
`Rp` symbol or explicit ISO code with two decimal places. It rejects mixed
symbols. For another layout, provide the same data from an independent UI
export. Each row is an array of Document Number, ISO transaction date,
payment state (`paid`, `unpaid`, `partially_paid`), total and remaining as
decimal strings. Use the displayed count and footer, never a sum of the
rounded rows. For example, one page of `current.paymentDate` looks like this.

```json
{
  "capturedAt": "2026-08-31T12:00:00Z",
  "transactionDate": null,
  "paymentDate": {"from": "2026-08-01", "to": "2026-08-31"},
  "paidDate": null,
  "page": 1,
  "totalRows": 1,
  "currency": "SGD",
  "rows": [["EXP/FIXTURE/001", "2026-07-14", "paid", "12.35", "0.00"]],
  "footer": {"total": "12.35", "remaining": "0.00"}
}
```

## Run the check

`npm test` runs offline fixtures only. For a live check, export the usual
[server environment](configuration.md) independently of the snapshot.
Verify the tenant's base currency before configuring the optional fallback.
With the two page arrays in a private JSON file, run from the project root.

```bash
npm run build
npm run --silent reconcile:expenses -- --live < "$PRIVATE_UI_SNAPSHOT"
```

The check calls only `kledo_query` over stdio, once per cursor, with a
limit of 500 pages per filter. A match exits zero. Mismatches and errors
exit nonzero. A valid empty result requires a complete response, zero UI
rows and zero footers. Missing or mixed currencies prevent footer comparison.
The check uses exact decimals and rounds half away from zero at two places
for each row and independently for each aggregate. It detects changed page
counts and inconsistent shared documents. Separate reads are not atomic.
Recapture the UI when records move during the check.

Output contains timestamps, counts, verdicts and fixed error codes. Keep raw
snapshots, tool responses, browser data and credentials out of logs, issues
and commits.
