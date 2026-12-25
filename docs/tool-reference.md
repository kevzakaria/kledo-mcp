# Tool reference

Kledo MCP exposes exactly three read-only, non-destructive, and idempotent tools.
Unsupported entity, filter, sort, field, include, or report combinations fail
before any upstream request. There is no raw request fallback.

## `kledo_query`

Lists or searches one allowlisted entity. Results are bounded and paginated
with an opaque cursor tied to the original query.

Important inputs include `entity`, optional `search`, bounded filters and sort
keys, optional selected fields, `pageSize` with a default of 20 and maximum of
100, and an opaque continuation `cursor`. Contact searches also accept
[`normalizeSupplierName`](#legal-prefixes-in-contact-searches).

### Expense documents

To find expenses booked during a period, call `kledo_query` with these arguments.

```json
{
  "entity": "expense",
  "filters": [
    { "field": "transactionDate", "op": "between", "value": { "from": "2026-08-01", "to": "2026-08-31" } }
  ],
  "fields": ["reference", "transactionDate", "paymentState", "total", "remaining"],
  "pageSize": 20
}
```

The server reads `GET /finance/expenses`. To reproduce the UI's **Tanggal
Pembayaran** view, **replace** `transactionDate` with `paymentDate` in the
example and clear **Tanggal Transaksi** and **Tanggal Pelunasan** in the UI.
The first filter sends `date_from` and `date_to`. The second sends
`payment_date_from` and `payment_date_to`. Combining the two can exclude
older documents. For expenses, `paymentDate` is a filter only. Sales and purchase invoices
and orders also accept it. To find sales invoices settled in a period, use
[`invoice_settlement`](#sales-invoice-settlement) with the explicit settlement
date instead.

Use `reference` for the displayed Document Number. To get expense detail,
pass the returned `id` to `kledo_get`. When both total and remaining are
present, `paymentState` is `paid` for a nonpositive balance, `unpaid` for a
positive balance at least as large as the total, and `partially_paid`
otherwise. These are balances at retrieval time. A historical date filter
does not reconstruct a past closing balance.

Repeat the same query with `cursor` set to `pageInfo.nextCursor` while
`pageInfo.hasMore` is true. Check the final `meta.complete` and compare
the number of unique records with `pageInfo.total`. A failed request
cannot establish a zero balance. For dated cash movements, use
[`expense_cash_out`](#expense-payments).

### Supplier contact scope

One supplier can appear in Kledo as several contacts, for example one per
branch or one per spelling. Settle the exact contact IDs before running
`supplier_cash_out`, `payable_by_invoice`, `payment_due_schedule` or
`principal_statement`.
Use the source build for `isVendor`, the contact warnings and the
[legal prefix handling](#legal-prefixes-in-contact-searches).

```json
{
  "entity": "contact",
  "search": "PT. Vendor Demo",
  "filters": [{ "field": "archived", "op": "eq", "value": true }],
  "pageSize": 100
}
```

1. Set `archived` to `true` so the search asks Kledo to include archived
   contacts along with active ones. Leave out the `typeId` filter because a
   contact can have several types.
2. Repeat the query with `cursor` set to `pageInfo.nextCursor` until
   `pageInfo.hasMore` is false. Compare the unique ID count for each search
   with `pageInfo.total`. Restart if the count differs or the total changes.
   If a retry still disagrees, flag the scope as incomplete.
3. Search other spellings that overlap, such as a shorter name, an
   abbreviation, a version with or without punctuation, and each branch name.
   A single search can cover both dotted and undotted prefixes under
   the rules below.
4. Combine all results by exact `id` and count each ID once. If one ID comes
   back with different details, read it with `kledo_get` and show the conflict.
5. Show every candidate with the fields below and ask the user which ones
   belong. Ask about each branch and each similar name.
6. Pass the confirmed IDs as `contactIds`. The four supplier reports accept
   1 to 100 distinct IDs.

| Field | Meaning |
| --- | --- |
| `id` | Exact contact ID and the only key for combining results |
| `companyName`, `personName` | Names as entered in Kledo. A branch is visible only when the name mentions it |
| `groupId` | Contact group ID when Kledo has one |
| `typeIds` | All contact types. `1` is vendor and `3` is customer |
| `isVendor` | `true` when `typeIds` includes `1`, also for a contact that is a customer too. `null` when Kledo sent no types |
| `archived` | `null` when Kledo sent no archive state |

For example, the same supplier may appear as `PT. Vendor Demo`,
`PT Vendor Demo` and `Vendor Demo`. The search above sends `Vendor Demo` and
can return all three. Search `Vendor-Demo` separately. Keep distinct IDs even
if the names match. Show the proposed and excluded contacts, with reasons, before
asking which branches to include. A zero balance for one spelling can hide
open bills under another. Until the user confirms the full scope, describe
any zero balance as applying only to the selected IDs.

Keep candidates with `isVendor` false or `null` visible to the user. An
archived contact can still have open bills or older payments. A contact that
is both vendor and customer can have receivables, which the supplier reports
leave out. Report them separately.

Use **Kontak** to confirm identities. Its **Anda Hutang** balance can
include future invoices. For a current balance, compare `payable_by_invoice`
with **Umur Hutang** on the same Jakarta date, including bills that are
not yet due. Check `excludedFuture` by contact if the totals differ.

| The server does | The client does |
| --- | --- |
| Checks each page and signs the cursor for the same query | Reads every page of every spelling |
| Warns about repeated or conflicting IDs within one page | Finds repeats and conflicts across pages and searches |
| Leaves out one leading PT or CV and warns that the search is broader | Tries every other spelling and rejects unrelated companies |
| Derives `isVendor` from `typeIds` | Asks about unknown or unexpected vendor status |
| Adds a scope reminder when a search has no match or returns possible vendors | Decides with the user which contacts belong |
| Requires distinct, well-formed IDs and reads those contacts only | Passes only IDs the user confirmed |

The server never groups contacts by name. A supplier report also accepts an
ID that belongs to a customer or to no visible contact, and it cannot tell
whether the list is complete. Contact results omit email, phone, address and
tax ID. Contact warnings contain IDs without names.

#### Legal prefixes in contact searches

Every `contact` search leaves out one leading legal prefix by default, also
when you look for a customer. Upper and lower case count the same. The rest
of the text goes to Kledo as typed, including the branch and punctuation.
npm 0.6.0 sends the full text, so search with and without the prefix there.

| Search text | Sent to Kledo |
| --- | --- |
| `PT. Vendor Demo Cabang Utara` | `Vendor Demo Cabang Utara` |
| `cv Vendor-Demo` | `Vendor-Demo` |
| `P. T. Vendor Demo` or `C.V. Vendor Demo` | `Vendor Demo` |
| `PT CV Vendor Demo` | `CV Vendor Demo` |
| `Vendor PT Demo` | Unchanged because the prefix is not at the start |
| `PT.Vendor Demo` or `PTPN Demo` | Unchanged because no space follows the prefix |
| `P T Vendor Demo` or `P.T Vendor Demo` | Unchanged because the prefix is unclear |
| `PT`, `PT.` or `PT AB` | Unchanged because fewer than three letters or digits remain |

A shortened search can match other companies, customers and people. The result
warns about this, and the user confirms the exact supplier IDs. Returned names
keep their prefix, and contacts stay separate.

Set `normalizeSupplierName` to `false` to search the text as typed. The option
requires `entity: "contact"` and `search`. Keep it the same while following a
cursor. If you change the mode, change the text or upgrade from an earlier
build without this option, restart the contact search from the first page.

```json
{
  "entity": "contact",
  "search": "PT. Vendor Demo",
  "normalizeSupplierName": false
}
```

## `kledo_get`

Retrieves one normalized record using exactly one locator:

- `documentNumber`: the exact human-visible number for a Sales Quote, Sales
  Order, Sales Delivery, Sales Invoice, Purchase Quote, Purchase Order, Purchase
  Delivery, or Purchase Invoice; or
- `id`: a numeric Kledo ID already returned by a previous MCP result.

Users normally supply a Document Number such as `INV/FIXTURE/462`; they never
need to discover the internal numeric ID. The server performs a bounded live
search inside the selected document entity, compares the complete Document
Number case-insensitively, rejects zero exact matches as `NOT_FOUND`, and
rejects duplicate exact matches as `AMBIGUOUS`. It scans at most 10,000 search
results and does not store transactional Document Numbers in SQLite.

For non-document entities, first use `kledo_query` to obtain a numeric ID. The
`id` fast path also remains backward compatible for agents chaining MCP calls.
Optional `line_items` and `relation_ids` includes are bounded. Relationships are
returned only when already present in the detail response and are never followed
recursively. The Immediate Parent type comes from Kledo's
`parent_tran.trans_type_id`; an unknown or missing type is omitted, not guessed.

A commercial document comes back as the same record from `kledo_query` and
`kledo_get`: one normalizer builds the header, Party, `salesPerson`, tags,
money fields, and `paymentState` for both tools. Where Kledo's list and detail
responses themselves differ (a salesperson whose user is no longer listed,
`sourceUpdatedAt`), the difference is listed after the Entity catalog table
below. Every `line_items` entry has
one shape on every document type: `id`, `description`, `quantity`, `unit`,
`product`, money fields when Kledo sends them, and `taxRate`, which is `null`
for an untaxed line. Kledo sends a line's unit as `unit_id` only, so `unit` is
named from Kledo's unit catalog. The catalog is read only when `line_items` is
requested and a line needs it, then kept for five minutes; `unit` is `null` when
the line has no unit or the unit is not in the catalog.

For `sales_invoice` and `purchase_invoice`, `document_lineage` validates the
anchor transaction type, reads the authoritative typed `relations[]`, and
returns the ordered predecessors. Sales uses Sales Quote (4), Sales Order (6),
and Sales Delivery (7); purchases use Purchase Quote (63), Purchase Order (2),
and Purchase Delivery (8). It also checks that `parent_tran` names the same
typed immediate predecessor. It never infers a document type from lifecycle
position or numeric ordering. The `lineageLimit` defaults to 50 and is capped
at 200; truncation is explicit and sets `documentLineage.complete` to false.
Relations outside that chain, such as payments, down payments, debt payments
and returns, are skipped by the lineage; a predecessor relation without a
document number fails safely. Kledo also lists, in a Sales Invoice's
`relations[]`, other deliveries of the same Sales Order that were billed on
other invoices. When the invoice has `delivery_ids`, the lineage keeps only
the deliveries named there plus the immediate parent; without `delivery_ids`
every delivery relation is kept.

The `payment_events` include joins typed payment relations, which carry the
document number (`null` when Kledo has none, as on some older payments), to
compact transaction rows, which carry the event date,
amount, status, payment type, and destination bank account. Sales Invoice uses
Invoice Payment type 17 plus its dedicated child-transactions endpoint.
Purchase Invoice uses Purchase Payment type 16 embedded in the detail response;
the verified API has no Purchase Invoice child-transactions route. Missing or
conflicting halves fail safely rather than returning a partially joined event,
except that a payment relation with no payment row is left out: older Kledo
documents list such relations, and they are not payments of that document.
`paymentEventLimit` defaults to 50 and is capped at 200.

For `sales_invoice`, the optional `invoice_payments` include returns bounded
child Invoice Payment transactions (`IP`, Kledo transaction type 17), including
payment date, amount, and destination bank account when supplied by Kledo. This
is direct payment-event history, not an authoritative settlement date. Credits
and non-IP child transaction types remain outside this include.
When detail shows a credit memo application (type 81), `kledo_get` warns
that both payment includes exclude the credit. Issuing a credit memo
(type 61) after a return does not establish that it was applied here.

A `sales_invoice` with nothing outstanding also has `settledOn`, from both
`kledo_query` and `kledo_get`. It is Kledo's explicit `paid_date` on an active
invoice with paid status, positive billed value and exactly zero due.
Missing or conflicting evidence and write-offs leave it `null`, and
`kledo_get` adds a warning. The last payment date can differ from it, so never
use one for the other. Invoices with a balance do not have the field.

`invoicePaymentLimit` defaults to 50 and is capped at 200. It remains as a
backward-compatible compact view; new lifecycle-aware callers should use
`document_lineage` and `payment_events`.

For `sales_invoice`, `print_document` first reads the typed invoice detail, keeps
Kledo's opaque `print_url` internal, and fetches only the allowlisted PDF route
on the configured origin. The standard server limits this download to 4 MiB and
30 seconds, rejects redirects, validates both `application/pdf` and `%PDF-`, and
never writes a persistent file. `structuredContent.printDocument` contains only
`resourceUri`, MIME type, byte count, and SHA-256. The base64 bytes occur once,
as an embedded MCP resource. Other document types, print variants, and outbound
email or messaging remain unsupported.

## `kledo_report`

Runs one allowlisted native Kledo financial or operational report, or one
explicitly validated semantic adapter. Accounting statements come from Kledo's
report endpoints and are not reconstructed from an incomplete invoice page.

Use `sales_by_person` for sales grouped by salesperson or filtered to one
salesperson. It calls Kledo's native `salesPerPerson` report, defaults to
`trans_date`, and uses `shipping_date` only when explicitly requested. A caller
may supply either `salesPersonId` or `salesPersonName`, never both. Exact name
resolution is trimmed and case-insensitive. It uses `/users` on a cold bounded
cache, retaining at most 1,000 sanitized ID/name pairs for five minutes by
default. Mappings remain memory-only unless the operator opts into
`KLEDO_IDENTITY_CACHE=sqlite`; only then are they persisted for reuse after a
process restart. The catalog never stores user email addresses, tokens, raw
responses, or transaction data. Kledo currently returns this report as a flat
array. The adapter validates and locally paginates that array, maps
`total_amount_after_tax` to sales money, exposes `total_count` as `salesCount`
rather than product quantity, and returns the reported commission as a separate
money value.

### Sales invoice settlement

Ask `kledo_report` for the full billed value of sales invoices Kledo marks
settled in an inclusive period. All four fields are required.

```json
{
  "report": "invoice_settlement",
  "side": "sales",
  "dateBasis": "paid_date",
  "period": { "from": "2026-11-01", "to": "2026-11-30" }
}
```

The server calls `GET /finance/invoices` with `paid_date_from` and
`paid_date_to` only for date filtering. This includes earlier invoices.
Compare the result with **Pelunasan Pembayaran Tagihan** using **Tanggal
Pelunasan**. The default **Tanggal Tagihan** answers a different question.

| Field | Kledo evidence |
| --- | --- |
| `documentNumber`, `invoiceDate` | `ref_number`, `trans_date` |
| `firstPaymentDate` | `payment_date`, or null when absent |
| `settledOn` | Explicit `paid_date` on a paid sales invoice with zero due |
| `invoiceTotal` | Full `amount_after_tax` as a decimal string with nullable currency |
| `currencySource` | Document, verified configured base, or unknown |
| `hasLinkedReturn` | True when `return_ref_number` names a sales return |

The first payment can be a non-cash credit memo application and can
precede the invoice date. Use the reported date as supplied. The first
direct receipt can be later.

An invoice for 100 paid in instalments of 40 in October and 60 in November
contributes 100 to November's settlement report when Kledo records a November
settlement. November receipts for that invoice are 60. This report leaves
`paidInPeriod` and `outstandingAsOf` null. Use [`invoice_cash_in`](#invoice-cash-in)
for net receipts across invoices, `kledo_get` with
`payment_events` to inspect receipts and `receivable_by_invoice` for
a dated receivables snapshot.

`totalsByCurrency` separates known currencies. It is empty for no invoices,
and null with a warning if any currency is unknown. See
[base currency configuration](configuration.md#invoice-report-currency).
The server reads up to 10 pages of 15 invoices automatically. Narrow the
period if the limit is exceeded. Missing settlement evidence, inconsistent
pages, duplicate IDs or numbers, flagged reversals, write-offs and currency
conversions fail the report. Purchases are unsupported.

An invoice with a linked sales return has `hasLinkedReturn: true`. Its
`invoiceTotal` stays the full billed value, as on Kledo's own report, and a
warning says the return is not subtracted.

### Invoice cash in

Use `kledo_report` to measure net sales invoice receipts recorded in the
cash and bank ledger during an inclusive period. Supply only these fields.

```json
{
  "report": "invoice_cash_in",
  "period": { "from": "2026-11-01", "to": "2026-11-30" }
}
```

Compare with **Kas & Bank** across all visible accounts. Include **Terima
pembayaran tagihan** credits by posting date. The `IP` prefix alone can also
appear on a sales order deposit. Order deposits and account transfers are
excluded. A receipt can pay an older invoice or a still-open invoice.

- `total` is the net credit. `grossAllocated` is the invoice value applied
  and `withheld` is the documented deduction. For an allocation of 100 with
  withholding of 3 the ledger receives 97.
- Each event has a payment Document Number and a net `amount`. Its
  `allocations` describe gross amounts applied to invoices. Never count the
  same receipt twice or assign its entire net value to every linked invoice.
- `eventCount` and `invoiceCount` count distinct receipts and distinct invoices.
  Check `excludedInvalidCount` and warnings. `bankStatementLinked` represents
  evidence of linkage only. Confirm bank settlement against the statement.
- Verify the [invoice base currency](configuration.md#invoice-report-currency)
  before labelling amounts. Converted or mixed currencies, unsupported fees,
  paybacks, unbalanced allocations and conflicting evidence fail the report.
  A failed request cannot establish zero receipts.

The server reads up to 100 accounts and 100 valid receipts within 250 reads.
Shorten the period when the receipt or read limit is exceeded. Use
[`invoice_settlement`](#sales-invoice-settlement) for the value of invoices
marked fully settled during the period.

### Customer cash in

Use `kledo_report` for customer receipts including sales order deposits (DP).
The inclusive period applies to the cash and bank posting date.

```json
{
  "report": "customer_cash_in",
  "period": { "from": "2026-11-01", "to": "2026-11-30" }
}
```

- `data.total` equals `invoicePayments.total` plus `salesOrderDeposits.total`.
  Each group has its own events and document count (`invoiceCount` or
  `orderCount`). The invoice group already includes [invoice cash in](#invoice-cash-in).
- Reconcile `grossAllocated` less `withheld` to net receipts. Match event IDs,
  dates, accounts and net credits against **Kas & Bank**. Exclude transfers.
  Never use the payment number prefix to classify a deposit.
- Count a deposit once when received. A later invoice application adds no
  cash. A deposit requires one verified sales order with matching payment
  evidence and no fees or deductions. Unsupported evidence fails the entire
  report. The invoice receipt limits and currency rules apply across both groups.
- These are ledger credits. Check bank statements independently. Use
  `profit_loss` for earnings and `cash_flow` for company cash movement.

#### Follow-up questions for a finance review

1. Which contact IDs and branches belong to the principal? Which balances
   are payable and which are receivable? Show each direction separately.
2. What was open at the start, what was billed, and which returns or credits
   changed the balance? Flag documents dated after the cutoff.
3. Which cash debits paid this principal during the period, including batch
   payments and older bills? Match allocations to invoices and count each
   debit once. Show statement linkage separately.
4. What does [supplier aging](#historical-supplier-aging) show at the cutoff? Separate overdue,
   due today, next seven days and later by due date. Reconcile opening plus
   new bills less payments and credits to closing. Explain any residual.
5. What are MTD and YTD gross and net profit in `profit_loss`? How do net
   operating, investing and financing flows reconcile opening to closing
   cash in `cash_flow`? Which commitments fall due before the next collection?

These questions span multiple sources. For one supplier,
[`principal_statement`](#principal-statement) covers the current balance, the
payments in a period and the due dates. Questions about opening balances,
past closing balances and residuals remain open. When a source cannot establish historical balances or batch allocations,
identify the missing evidence and leave those totals unconfirmed.

### Current supplier payables

Use the source build for this report. Settle the
[supplier contact scope](#supplier-contact-scope) first, then pass the 1 to
100 confirmed string IDs to `kledo_report`.

```json
{
  "report": "payable_by_invoice",
  "contactIds": ["801", "802"]
}
```

- Omit `period` and `asOf`. The server returns today's date in Asia/Jakarta
  and rejects other dates. The source supplies balances at retrieval time.
  Even a payment posted with a later date can affect those balances.
- `data.invoices` contains visible unpaid and partially paid Purchase Invoices
  issued through today, including older bills. Each row gives the contact ID,
  document number, invoice date, due date, original total, remaining balance,
  currency source and payment state. A null due date yields `unknown`.
  Other due states are `overdue`, `due_today` and `not_due`.
- `data.totalsByCurrency` sums remaining balances. `data.contacts` includes
  every requested ID. Zero visible open bills give a count of zero and an
  empty totals array. This does not establish access to every bill or prove
  the contact exists. Unknown currencies withhold affected totals (`null`).
  See [invoice currency](configuration.md#invoice-report-currency).
- `data.excludedFuture` holds open bills dated after today and their own
  totals. Each contact includes a separate future summary. Keep receivables
  separate even when a supplier also buys from you.
- Compare each current document number, invoice date, due date and remaining
  amount to the purchase invoice list and the vendor detail in **Umur Hutang**.
  Check the **Belum Jatuh Tempo** column separately from overdue buckets.
  Cross-check **Anda Hutang** against the combined current and future groups.
  Investigate differences before claiming a reconciliation.
- The server reads all visible statuses and dates in pages of 50. It rejects
  duplicate IDs or numbers, changed page counts, unverified conversions,
  mixed currencies on one page, inconsistent balances or incomplete pages.
  Over 100 pages or 500 open bills including future invoices fails the scan.
  Narrow the contact selection if needed. No partial total is returned.
- Use `supplier_cash_out` for ledger debits. For a historical cutoff,
  [`aged_payable`](#historical-supplier-aging) provides a separate summary. Never backdate a current
  invoice balance or infer the amount paid from a reduction in a bill.

### Payment due schedule

Use the source build for this report. It answers when the bills in
[`payable_by_invoice`](#current-supplier-payables) fall due. Supplier
selection, the `asOf` rule, checks, limits and currency handling are the same.

```json
{
  "report": "payment_due_schedule",
  "contactIds": ["801", "802"]
}
```

This example shows the `data` field for a sample reporting date of
2026-12-15. It covers one overdue bill, one bill without a due date and
one future-dated bill. The live report always uses today in Jakarta.

```json
{
  "invoiceCount": 2,
  "totalsByCurrency": [{ "amount": "350.50", "currency": "IDR" }],
  "buckets": [
    { "bucket": "overdue", "invoiceCount": 1, "totalsByCurrency": [{ "amount": "100.50", "currency": "IDR" }] },
    { "bucket": "due_today", "invoiceCount": 0, "totalsByCurrency": [] },
    { "bucket": "due_in_1_to_7_days", "invoiceCount": 0, "totalsByCurrency": [] },
    { "bucket": "due_in_8_to_30_days", "invoiceCount": 0, "totalsByCurrency": [] },
    { "bucket": "due_after_30_days", "invoiceCount": 0, "totalsByCurrency": [] },
    { "bucket": "unknown_due_date", "invoiceCount": 1, "totalsByCurrency": [{ "amount": "250.00", "currency": "IDR" }] }
  ],
  "dueDates": [
    {
      "dueDate": "2026-12-01",
      "bucket": "overdue",
      "invoiceCount": 1,
      "totalsByCurrency": [{ "amount": "100.50", "currency": "IDR" }],
      "invoices": [
        {
          "id": "7001",
          "contactId": "801",
          "documentNumber": "PI/FIXTURE/1",
          "remaining": { "amount": "100.50", "currency": "IDR" },
          "currencySource": "configured_base"
        }
      ]
    },
    {
      "dueDate": null,
      "bucket": "unknown_due_date",
      "invoiceCount": 1,
      "totalsByCurrency": [{ "amount": "250.00", "currency": "IDR" }],
      "invoices": [
        {
          "id": "7002",
          "contactId": "802",
          "documentNumber": "PI/FIXTURE/2",
          "remaining": { "amount": "250.00", "currency": "IDR" },
          "currencySource": "configured_base"
        }
      ]
    }
  ],
  "excludedFuture": { "invoiceCount": 1, "totalsByCurrency": [{ "amount": "75.00", "currency": "IDR" }] }
}
```

- All amounts are remaining balances. A partially paid bill contributes only
  what is still open.
- The six buckets always appear in this order and never overlap. Days are
  calendar days from today in Asia/Jakarta.
- `dueDates` lists only dates with open bills, earliest first, with the null
  group last. Bucket and due date counts each add up to `invoiceCount`. Their
  totals add up to `totalsByCurrency` when every currency is known.
- An unknown currency withholds the totals for its group. If the bill is
  eligible, the overall total is also withheld (`totalsByCurrency: null`).
  An unknown currency on a future invoice only affects `excludedFuture`.
- `excludedFuture` covers open bills with an invoice date after today. They
  appear in no bucket or due date. Use `payable_by_invoice` to list them, and
  for billed totals, invoice dates and a summary per contact.
- Both reports describe the same balances. Never add them together. A due
  date does not show when payment is planned or made. Use `supplier_cash_out`
  for recorded payments.

### Historical supplier aging

Use `aged_payable` to quote the native supplier summary for a requested
date. Label it as the reported aging view. An earlier closing balance
requires independent reconciliation.

```json
{
  "report": "aged_payable",
  "asOf": "2026-08-31",
  "warehouseIds": ["2"],
  "pageSize": 20
}
```

Continue with `pageInfo.nextCursor` while `hasMore` is true. Keep the date,
warehouse selection and page size unchanged, or the cursor is rejected with
`INVALID_CURSOR`. Omit `warehouseIds` for the unfiltered report. This mode has
no contact filter or invoice drill-down.

| Outcome | What it establishes |
| --- | --- |
| `meta.complete: true` | The last page was reached. It cannot certify financial coverage. |
| Success with `pageInfo.total: 0` | The response contains no rows. It cannot confirm that filters were applied or establish a zero balance. |
| `FORBIDDEN`, `AUTH_INVALID` or `NOT_FOUND` | The report is unavailable to this token or tenant. The balance is unknown. |
| Any other error on any page | The report is incomplete. Discard the pages already read and start again. |

#### Historical source decision

A verified historical supplier balance is currently **NO-GO**. No reviewed
source has established one.

| Need | Source | Decision | Reason |
| --- | --- | --- | --- |
| Open balance per bill today | `payable_by_invoice` | GO | Reads visible current balances. Date filters cannot restore an earlier balance. |
| Payments between two dates | `supplier_cash_out` | GO | Reads individual and batch debits with invoice allocations. It cannot establish an opening balance or explain every adjustment. |
| Kledo's own summary on a date | `aged_payable` | GO as a labeled quote | Routing and pagination are fixture-tested. Live field meanings, currency and warehouse handling remain unverified. |
| Verified closing balance on a past date | `aged_payable` | NO-GO | Invoice coverage at an earlier cutoff is unverified, and rows have no invoice drill-down. |
| Verified closing balance on a past date | **Umur Hutang** in the UI | NO-GO | A read-only comparison found earlier bills absent from the older view after later batch payments. The cause is unconfirmed. |
| Opening balance derived from today and payments | `payable_by_invoice` with `supplier_cash_out` | NO-GO | Returns, credits, corrections and hidden documents can also change a balance. |

#### What the comparison showed

In a read-only check, the older UI view included a bill paid individually
later. It omitted earlier bills paid later through joined purchase invoices.
At an intermediate cutoff, the remaining gap matched just the allocations
paid after that date. A separate partial payment matched the remaining
balance at both ends of the check.

A diagnostic comparison of the purchase invoice list reproduced the same
set of omitted bills. For the same contacts and paid-date range, compare
type 3 rows with and without `is_not_joined=1`. Match the difference by
invoice ID and number to type 241 payment allocations. Check the linked
type 240 documents separately. Their issue dates can be later than the
original bills. Counting both the group and its members doubles the value.

This is evidence of a coverage gap, not proof of how Kledo implements the
aging view. The list filter is a diagnostic on the purchase invoice API.
It is not a report parameter. The native aging response was outside the
permitted live reads. Its fields and warehouse behavior remain unverified.
Recheck coverage with independent invoice and adjustment evidence before
using a historical balance.

#### Two-cutoff check

Use this manual, read-only check to test a historical source. Keep real names,
numbers and amounts out of shared notes. Replace them with labels such as
Vendor A and Bill 1.

1. Fix the scope. Choose cutoff A, a later cutoff B, the
   [confirmed vendor IDs](#supplier-contact-scope), the warehouse selection
   and one verified currency. Include vendors whose current balance is zero,
   one vendor paid individually and one paid by batch.
2. Read **Umur Hutang** for A and for B with the same scope. Open each
   vendor's detail from page one and read every page. The number of unique
   bills must match the displayed count.
3. For each bill, note its number, invoice date, due date and remaining
   amount at A and B. Check both upcoming and overdue columns. In the
   observed UI the **Total** column alone omitted amounts not yet due.
4. Where access permits, run `aged_payable` for A and B with the same warehouse
   and read every page. Otherwise record the source as unavailable.
   Start again if `pageInfo.total` changes between pages. Compare totals only
   after confirming what each native field means. UI column meanings and
   receivable keys do not carry over.
5. Run `supplier_cash_out` from the day after A through B. It has no
   warehouse filter, so note payments on bills outside the chosen warehouse.
   Count each debit once and match batch allocations to their member invoices.
6. Classify each bill using this table. The examples assume no other
   movements. The payment rows assume the bill was already open at A.

| Bill | Expected at A | Expected at B |
| --- | --- | --- |
| Dated on or before A and unpaid | Listed | Listed with the same remaining amount |
| Dated after A and through B | Absent | Listed if still open |
| Partly paid between A and B | Listed before the payment | Listed, lower by the allocated amount |
| Fully paid individually between A and B | Listed | Absent |
| Paid by batch between A and B | Listed. If absent, record a coverage gap | Absent, or lower by the allocated amount |

7. Per vendor, compute the residual as the balance at B less the balance at A,
   less the full value of new bills, plus payments allocated to bills in
   scope. Check returns, credits and corrections separately. Compare the
   remaining difference with the gaps from step 6.
8. Never add an absent bill back to the balance at A. Report the gap and the
   residual, and withhold a verified balance while either is unexplained.

A synthetic example shows the pattern. The view at A lists Bill 1 with 10.00.
Bill 2 of 7.00 has an earlier date and is missing. Between A and B an
individual debit pays 4.00 on Bill 1, a batch pays 7.00 on Bill 2, and Bill 3
of 5.00 is issued. The view at B lists 6.00 and 5.00. The residual is
11.00 less 10.00, less 5.00, plus 11.00, which gives 7.00. It equals the batch
allocation to Bill 2, the bill missing at A. This locates the gap. It does not
explain why the view omitted the bill.

### Supplier cash out

Settle the [supplier contact scope](#supplier-contact-scope) first. Then pass
the 1 to 100 confirmed string IDs and an inclusive posting period to
`kledo_report`.

```json
{
  "report": "supplier_cash_out",
  "contactIds": ["71", "72"],
  "period": { "from": "2026-03-01", "to": "2026-03-31" }
}
```

- `data.total` is the positive amount paid on purchase invoices. It equals
  `individualPayments.total` plus `batchPayments.total`. Each summary includes
  its own `eventCount` and distinct `invoiceCount`. One invoice may occur in
  both groups. Use the overall invoice count for the union.
- Compare `events` against **Kas & Bank → Kirim** by payment ID, account,
  date and amount. Type 16 has a `paymentNumber`. Type 241 can have a null
  payment number, so follow `joinedInvoiceNumber` to the batch. The JPI
  groups invoices. It is not a second payment.
- An event's `allocations` describe this debit only. Older invoices and
  partial payments count. Exclude order deposits, expense payments and
  transfers. Check the bank statement separately for settlement.
- Completeness covers provided IDs and visible accounts only. No matches
  cannot establish that the contact list was complete. Check warnings,
  `excludedInvalidCount` and [currency configuration](configuration.md#invoice-report-currency).
- Limits are 100 accounts, 100 matching valid payments, 100 members per
  batch and 250 reads. One bank item per payment is supported. Missing
  links, conflicting evidence, unmatched allocations, fees, withholding
  and mixed or converted currencies fail the report without partial results.

### Principal statement

Use the source build for this report. It answers how much you owe one
principal today, what you paid during a period and which bills fall due when.
Settle the [supplier contact scope](#supplier-contact-scope) first and pass
the 1 to 100 confirmed string IDs.

```json
{
  "report": "principal_statement",
  "contactIds": ["71", "72"],
  "period": { "from": "2026-03-01", "to": "2026-03-31" }
}
```

`period` is the inclusive ledger period for payments. It must end on or
before today in Asia/Jakarta. The balance is always as of today, also when
the period lies in the past. Omit `asOf` or set it to today.

| Section of `data` | Contents |
| --- | --- |
| `currentPayable` | Same data as [`payable_by_invoice`](#current-supplier-payables), with every open bill, totals per currency and per contact, and `excludedFuture` |
| `dueSchedule` | The same six buckets and due dates as [`payment_due_schedule`](#payment-due-schedule). `invoiceIds` point to `currentPayable.invoices` |
| `paymentsInPeriod` | Same data as [`supplier_cash_out`](#supplier-cash-out), with individual and batch totals and the allocations of each debit |
| `historicalReconciliation` | Always `unavailable`, with a reason and null balances |

Shortened example for one partially paid bill:

```json
{
  "currentPayable": {
    "invoiceCount": 1,
    "totalsByCurrency": [{ "amount": "10.25", "currency": "IDR" }],
    "invoices": [{ "id": "301", "contactId": "71", "documentNumber": "PI/FIXTURE/1", "dueDate": "2026-03-15" }]
  },
  "dueSchedule": {
    "dueDates": [{ "dueDate": "2026-03-15", "bucket": "overdue", "invoiceCount": 1, "invoiceIds": ["301"] }]
  },
  "paymentsInPeriod": {
    "eventCount": 1,
    "total": { "amount": "7.00", "currency": "IDR" },
    "events": [{ "id": "201", "paymentNumber": "PP/FIXTURE/1", "allocations": [{ "invoiceId": "301" }] }]
  },
  "historicalReconciliation": {
    "status": "unavailable",
    "reason": "no_verified_historical_balance_source",
    "openingBalance": null,
    "closingBalance": null,
    "difference": null
  }
}
```

- Balances already reflect recorded payments. Never add or subtract
  `paymentsInPeriod` and `currentPayable`. The due schedule splits the same
  bills, so its totals add nothing to the balance.
- Null values in `historicalReconciliation` mean unknown. Never present them
  as zero or derive them from the other sections. Returns, credits and other
  adjustments also change balances and are not listed here.
- The statement covers payables only. Report receivables from the same
  principal separately and never offset them. Purchase order deposits,
  expenses and transfers are excluded.
- Coverage ends at the given contact IDs and the invoices and accounts the
  token can see. `meta.complete` means that both reads finished. It cannot
  prove that the contact list is complete. `excludedInvalidCount` counts
  ledger entries that Kledo marks invalid.
- The server reads payments first and balances second. A payment posted between
  reads may already reduce a balance without appearing in the payment list.
  Rerun the report if entries changed during the scan.
- The ledger scan allows 100 accounts, 100 payments and 250 reads. The
  invoice scan allows 100 pages and 500 open bills. Any
  failure in either read, or a new day in Jakarta before both finish, returns
  an error without a partial statement.
- An unknown payable currency withholds the affected totals. Payments in
  mixed or converted currencies fail the report. See
  [invoice currency](configuration.md#invoice-report-currency).

### Expense payments

Use `kledo_report` with `expense_cash_out` to find expense payments recorded
in the cash and bank ledger during an inclusive period.

```json
{
  "report": "expense_cash_out",
  "period": { "from": "2026-08-01", "to": "2026-08-31" }
}
```

An expense booked in July may have a first instalment in July and a second
one in August. The August report counts only the August payment, even if the
expense list's `paymentDate` filter omits that document. The document's
`trans_date` dates the expense, `payment_date` can describe an earlier payment,
and `paid_date` concerns settlement. Only the ledger event's `trans_date`
determines inclusion. For unpaid balances use `kledo_query` on `expense`.

The report covers the visible cash and bank accounts, including archived
accounts. It follows all pages of type 15 (Pembayaran Biaya), matches each
valid debit to its bank detail and checks its allocations against the
corresponding expense transactions. The total is the positive magnitude
of those debits, summed before rounding. Split allocations belong to one
event. Adding their amounts to the event total would double count them.
Other outflows such as supplier invoice payments and transfers are outside
this report.

Check `data.excludedInvalidCount`, `meta.warnings` and each event's
`bankStatementLinked`. A linked statement is evidence of a link only.
Use independent statement evidence before claiming bank settlement.
Expense queries, details and payment events prefer explicit currency codes.
For unlabelled expenses, the optional [tenant setting](configuration.md)
`KLEDO_EXPENSE_BASE_CURRENCY` applies only to currency ID zero with a unit
rate and no conflicting currency source. Zero alone gives no ISO code.
An unknown currency code stays null. The report accepts a single currency
ID at unit exchange rates. It refuses incompatible currencies, unknown
payment states, unexpected credits, duplicate IDs and inconsistent evidence.
It limits one run to 100 accounts, 100 valid payments, 100 allocations per
payment and 250 logical upstream reads. A limit or incomplete page fails the
report without a partial total. Shorten the period for high-volume ledgers.

### Other reports

`aged_receivable` returns Kledo's own aging keys with a warning that explains
them. In each `due` object, `-1` is the total outstanding, `-2` is not yet due,
and `0` to `4` are overdue by month. Adding `-1` to the others counts the
balance twice. The same meaning is not independently verified for `aged_payable`.

Use `sales_order_kpi` for Sales Order deal intake over an inclusive
transaction-date period, optionally filtered by exact salesperson ID or name.
It fixes transaction type to Sales Order (`6`) and the booked status set to
Open (`5`), Partially Shipped (`6`), and Closed (`7`). Waiting Approval and
Rejected orders are excluded.

The adapter consumes every `/finance/orders` page, validates every row remains
inside the requested type, status, date, and salesperson scope, and adds each
page's `grand_subtotal` with exact decimal arithmetic. It returns Order Count,
Ordered Quantity, Net Booked Order Value, Gross Booked Order Value, and Open
Order Backlog. The field-to-aggregate mapping and all-pages scope are explicit
in `provenance`. Booked values are order intake, not accounting revenue,
invoice value, receivable, or collected cash.

Use `income_by_customer` only when the grouping or ranking dimension is the
customer, even if the report is filtered by a salesperson. Use
`sales_by_period` only for day, month, or year time buckets. Salesperson totals
must not be reconstructed by crawling invoices.

Use `dormant_customers` for a bounded, read-only follow-up candidate list. The
adapter compares two complete pagesets from Kledo's native Income per Customer
report: a historical eligibility period and the following inactivity period
through `asOf`. `inactiveDays` defaults to 90, `historyDays` defaults to 365,
and `pageSize` defaults to 20. A candidate had observed historical income but
no observed income during the inactivity period. Results are ranked by
historical income and paginated locally with a signed cursor.

This is deliberately called dormancy rather than churn. The source does not
provide an exact last-transaction date, active/archive status, outreach
consent, or evidence that the relationship ended. Those facts must be reviewed
before a human follows up. Contacts whose only activity predates the bounded
historical period are outside the analysis, not classified as dormant.

Use `receivable_by_invoice` when the answer needs the customer, invoice number,
and project/reference behind each outstanding receivable. It first reads
Kledo's native Aged Receivable customer page, then fully consumes the
`agedReceivableDetail` pages for every customer returned on that page. The
adapter validates customer identity and customer totals across both sources.

`asOf` is required. `pageSize` controls customers, defaults to 10, and is capped
at 20 because every customer has a bounded detail fan-out. Follow
`pageInfo.nextCursor` before presenting a company-wide list. Filters such as
warehouse or salesperson are intentionally unsupported because the upstream
summary-to-detail report contract does not preserve them.

Each invoice returns `invoiceNumber`, dates, invoice amount, outstanding amount,
and `projectReference`. The latter is sourced from the upstream API `memo`.
Source families and this field mapping are explicit in `provenance`. Contact
email, phone, address, tax ID, and raw contact payloads are never returned.

Use `item_price_analysis` for one product's pricing and gross-margin facts. It
requires an explicit `period` plus exactly one of `productCode` or
`productName`. Product code is matched exactly and case-insensitively. A name
may be used only when Kledo resolves it to one safe product; multiple name
matches fail with `AMBIGUOUS` and the caller must retry with the exact SKU.

The result deliberately separates configured catalog sale/base-purchase prices
and average inventory cost from latest sold/purchased transaction prices and
from period profitability. The purchase date is returned only when the latest
purchase price is corroborated by the newest Purchase Invoice product rows.
Profitability includes period sales, HPP, gross profit, gross margin, average
sale price, and average HPP. `profitabilityMethod` defaults to `inventory`; set
`non_inventory` or `package` explicitly for those Kledo calculation modes. The
six source endpoint families are named in `provenance` so an answer remains
inspectable.

## Entity catalog

| Entity | Query | Detail |
| --- | :---: | :---: |
| Sales invoice | `sales_invoice` | Yes |
| Purchase invoice | `purchase_invoice` | Yes |
| Sales order | `sales_order` | Yes |
| Purchase order | `purchase_order` | Yes |
| Sales delivery | `sales_delivery` | Yes |
| Purchase delivery | `purchase_delivery` | Yes |
| Sales quote | `sales_quote` | Yes |
| Purchase quote | `purchase_quote` | Yes |
| Contact | `contact` | Yes |
| Product | `product` | Yes |
| Account | `account` | Yes |
| Bank transaction | `bank_transaction` | Yes |
| Expense | `expense` | Yes |
| Warehouse | `warehouse` | Yes |
| Unit | `unit` | No detail endpoint |

For expenses, Kledo can return a contact summary with the ID on the expense
itself. Both `kledo_query` and `kledo_get` use `contact.id` when present and
fall back to the same expense's `contact_id`. If the contact is absent or
neither ID is available, `party` is `null`. Malformed IDs still fail validation.

Sales Invoice and Sales Order query and detail records include `salesPerson`
(`id` plus a nullable `name`) and sanitized `tags` (`id` and `name` only; any
other Kledo tag fields, such as color or ownership metadata, are stripped).
The salesperson is the user behind `sales_id`: the list `sales_person` or
detail `sales` object counts only when its `id` equals `sales_id`, and no match
means `salesPerson` is `null`. The name is the user's current name in both
tools. Kledo's list keeps the name a user had when the document was made, so
`kledo_query` reads Kledo's user list (once, then cached for five minutes) to
name a renamed user the way the detail does. It skips that read when `fields`
leaves out `salesPerson`; if the user list cannot be read, the query keeps the
list name and adds a warning. One difference from Kledo remains: for a
`sales_id` whose user is no longer listed, the query record can be `null` while
the detail names the salesperson. Detail records have no `updated_at`, so
`sourceUpdatedAt` is `null` from `kledo_get` even when `kledo_query` has a date.
A malformed tag or salesperson object from Kledo fails the request
with `SCHEMA_MISMATCH`, the same as any other unexpected field shape.
`sales_invoice` and `sales_order` queries accept `salesPersonId` with `eq`
(`sales_invoice` also accepts `in`), mapped to Kledo's `sales_id` parameter.
`salesPerson` and `tags` can be selected through `fields` for both entities.

## Report catalog

The 24 report names below are values of the `report` argument to
`kledo_report`. Choose the date and source that match the question.

| Question | Report | Basis |
| --- | --- | --- |
| Which sales invoices became fully settled? | [`invoice_settlement`](#sales-invoice-settlement) | Full billed value by explicit settlement date |
| How much came in on invoices? | [`invoice_cash_in`](#invoice-cash-in) | Net invoice receipts by ledger date |
| How much did customers pay including deposits? | [`customer_cash_in`](#customer-cash-in) | Invoice receipts plus sales order deposits by ledger date |
| Which supplier bills remain open? | [`payable_by_invoice`](#current-supplier-payables) | Current remaining amounts with future bills separate |
| When do open supplier bills fall due? | [`payment_due_schedule`](#payment-due-schedule) | Current remaining amounts by due date and bucket |
| What do we owe a principal, what did we pay and what is due when? | [`principal_statement`](#principal-statement) | Current balances and due dates plus payments by ledger date |
| How much went to selected suppliers? | [`supplier_cash_out`](#supplier-cash-out) | Individual and batch purchase payments by ledger date |
| How much went toward expenses? | [`expense_cash_out`](#expense-payments) | Expense payments by ledger date |

Use `cash_flow` for company cash movements. Adding the invoice and customer
reports together counts invoice receipts twice. For an outstanding supplier
balance, [`aged_payable`](#historical-supplier-aging) provides a native summary. Supplier cash out alone cannot
establish a balance per bill.

### All report names

- `executive_summary`
- `balance_sheet`
- `profit_loss`
- `cash_flow`
- `expense_cash_out`
- `invoice_settlement`
- `invoice_cash_in`
- `customer_cash_in`
- `supplier_cash_out`
- `payable_by_invoice`
- `payment_due_schedule`
- `principal_statement`
- `aged_receivable`
- `receivable_by_invoice`
- `aged_payable`
- `bank_summary`
- `sales_by_period`
- `sales_by_person`
- `sales_order_kpi`
- `purchases_by_period`
- `sales_by_product`
- `income_by_customer`
- `dormant_customers`
- `item_price_analysis`

## Example questions

The MCP client chooses a tool. Users do not need to know Kledo endpoint names.

| User question | Expected tool |
| --- | --- |
| "What remains unpaid on expenses booked in August?" | `kledo_query` on `expense` filtered by `transactionDate` |
| "How much was paid out for expenses in August, including instalments?" | `kledo_report` with `expense_cash_out` |
| "Which contacts belong to this supplier?" | `kledo_query` on `contact` for each spelling, then [ask the user to confirm](#supplier-contact-scope) |
| "Which bills do we still owe this supplier?" | Resolve supplier contacts, then `kledo_report` with `payable_by_invoice` and `contactIds` |
| "What falls due to this supplier in the next 7 days?" | Resolve supplier contacts, then `kledo_report` with `payment_due_schedule` and `contactIds` |
| "How much did we pay this supplier including batches?" | Resolve supplier contacts, then `kledo_report` with `supplier_cash_out`, `period` and `contactIds` |
| "What do we owe this principal, what did we pay this month and what is due next?" | Resolve supplier contacts, then `kledo_report` with `principal_statement`, `period` and `contactIds` |
| "What was our balance with this supplier at the end of last year?" | Explain that no verified source exists. Offer [`aged_payable`](#historical-supplier-aging) as Kledo's own summary |
| "How much did customers pay including order deposits?" | `kledo_report` with `customer_cash_in` and a period |
| "How much cash did we receive on sales invoices last month?" | `kledo_report` with `invoice_cash_in` and a period |
| "When was INV/FIXTURE/462 settled?" | `kledo_get` by `documentNumber`, then read `settledOn` |
| "What were last month's sales?" | Ask which basis is meant: orders, invoices, receipts or accounting revenue |
| "Which sales invoices settled last month?" | `kledo_report` with `invoice_settlement`, `sales`, `paid_date` and a period |
| "Show the latest 20 sales invoices." | `kledo_query` |
| "Find invoices for PT Maju Jaya." | `kledo_query` |
| "Is INV/FIXTURE/462 paid, and when was it last updated?" | `kledo_get` by `documentNumber`, with `payment_events` when payment history is needed |
| "Show the line items for SO/FIXTURE/606." | `kledo_get` by `documentNumber` with `line_items` |
| "Trace INV/FIXTURE/462 back through its quote, order, delivery, and payments." | `kledo_get` by `documentNumber` with `document_lineage` and `payment_events` |
| "Trace PI/FIXTURE/456 back through its quote, order, delivery, and payment." | `kledo_get` by `documentNumber` with `document_lineage` and `payment_events` |
| "Give me the printable PDF for INV/FIXTURE/462." | `kledo_get` by `documentNumber` with `print_document` |
| "What is the aged receivable position as of today?" | `kledo_report` |
| "Which customers owe us, which invoices, and what project is each invoice for?" | `kledo_report` with `receivable_by_invoice` |
| "Compare sales this month with last month." | `kledo_report` |
| "How much did a salesperson sell in July?" | `kledo_report` with `sales_by_person` |
| "How many deals did a salesperson book in August, and what was their value?" | `kledo_report` with `sales_order_kpi` |
| "Which customers bought the most from a salesperson?" | `kledo_report` with `income_by_customer` |
| "Which old customers should we review for follow-up?" | `kledo_report` with `dormant_customers` |
| "What are the catalog, latest sold, latest purchased, and period-margin values for exact SKU PAINT-001?" | `kledo_report` with `item_price_analysis` |

Tool results include fetch time, completeness, warnings, pagination state, and
normalized values. The model should disclose truncation or incomplete pages
instead of presenting them as company totals.

## Current implementation status

The catalog describes this source checkout. Check the connected server's
`tools/list` schemas for the entities and reports supported by an installed build.

- `kledo_query` routes all 15 entities through explicit GET paths, bounded
  pages, signed query-bound cursors where Kledo documents continuation,
  canonical filters, one sort key, and local field projection;
- `bank_transaction` queries require an explicit `bankAccountId` equality
  filter because Kledo requires `bank_account_id`;
- `product` and `unit` do not have a documented ordinary `page` parameter. If
  Kledo reports more data than the bounded response, the result is marked
  incomplete instead of inventing an unsupported continuation;
- `kledo_get` routes all 14 entities with detail GET endpoints. The eight
  commercial document entities additionally accept an exact human-visible
  `documentNumber`; `unit` is absent from the detail schema because Kledo
  exposes no unit detail GET;
- transaction documents support bounded `line_items` and directly present
  `relation_ids` without recursive graph requests;
- sales and purchase invoice detail can include bounded typed QU -> SO -> DO or
  PQ -> PO -> PD predecessor chains plus joined Invoice or Purchase Payment
  events. The adapter reconciles `relations[]`, `parent_tran`, and the available
  transaction source; relation types outside the chain are skipped, and
  unexpected parent, predecessor, account, or row shapes fail safely. The legacy bounded `invoice_payments` view remains available for
  Sales Invoice only;
- Sales Invoice can opt into one bounded embedded PDF resource with safe
  metadata; the opaque upstream print locator is never returned or logged;
- `kledo_report` routes 12 native reports plus the `invoice_settlement`, `invoice_cash_in`, `customer_cash_in`, `supplier_cash_out`, `payable_by_invoice`, `payment_due_schedule`, `principal_statement`, `expense_cash_out`, `sales_order_kpi`,
  `dormant_customers`, `receivable_by_invoice`, and `item_price_analysis`
  semantic adapters;
- paginated reports return signed cursors and non-paginated statements are never
  reconstructed from transaction pages; and
- normalized records minimize contact PII and represent IDs and record-level
  money as decimal strings.

Most native report payloads remain Kledo-shaped JSON because the public OpenAPI
document does not define their internal rows. `invoice_settlement`, `invoice_cash_in`, `customer_cash_in`, `supplier_cash_out`, `payable_by_invoice`, `payment_due_schedule`, `principal_statement`, `sales_by_person`, `expense_cash_out`,
`sales_order_kpi`, `dormant_customers`, `receivable_by_invoice`, and `item_price_analysis` are
strictly validated adapters.
The dormancy adapter fully consumes two bounded `incomePerCustomer` windows,
subtracts recent customer IDs from the historical set, and returns normalized
candidates without inventing a last purchase date. The receivable adapter joins
native customer totals to fully consumed invoice drill-down pages while keeping
pagination visible. The item adapter resolves a single product before fetching
its distinct price and profitability sources. See
[architecture](architecture.md) for normalization, framing, and failure
behavior.
