# Changelog

All notable user-facing changes to Kledo MCP are documented in this file.

The project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Pull-request
labels collect release candidates, while the release pull request owns the
curated wording below.

## [Unreleased]

Nothing yet.

## [0.6.0] - 2026-12-23

This release separates the value of settled sales invoices from cash
received or paid during the same period. The three MCP tools remain
read-only. Existing configurations work without a migration.

### Added

- Use `invoice_settlement` in `kledo_report` for the full billed value of
  sales invoices settled by Kledo's explicit `paid_date`. Linked sales
  returns are flagged and the report keeps the full invoice value.
- Use `invoice_cash_in` for net invoice receipts by ledger date, including
  partial payments. Use `customer_cash_in` for those same receipts plus
  sales order deposits, with a separate breakdown for each group.
- Use `supplier_cash_out` for individual and batch payments on purchase
  invoices across selected supplier contacts. Each debit counts once.
  Confirm bank settlement separately against bank statements.
- `kledo_get` and `kledo_query` expose `settledOn` on paid sales invoices.
  Missing or inconsistent settlement evidence leaves the date null.
  Invoice detail warns when an applied credit memo is excluded from
  direct cash receipts.
- Set `KLEDO_INVOICE_BASE_CURRENCY` only after verifying the tenant's base
  currency. The setting is optional.
- The source repository includes a bilingual evaluation suite that runs
  MCP clients against synthetic fixtures.

### Fixed

- Invoice payment events accept Kledo's zero base-currency marker.
  The receivables aging report explains which buckets are overdue and
  how to avoid counting the outstanding total twice
  ([#47](https://github.com/kevzakaria/kledo-mcp/pull/47)).

## [0.5.0] - 2026-12-22

This release adds expense payment reporting to the three read-only MCP tools.
It includes the changes listed under 0.4.1 for users upgrading from npm 0.4.0.

### Added

- Use `kledo_report` with `expense_cash_out` to count verified expense debits
  by ledger date, including instalments on older expenses. The report checks
  allocations and rejects incomplete or inconsistent evidence. Confirming
  bank settlement still requires a bank statement.
- Set `KLEDO_EXPENSE_BASE_CURRENCY` only after verifying the tenant's base
  currency. Eligible expenses with currency ID zero and a unit rate can
  then carry a currency code. Unresolved codes remain null.
- The source checkout includes an opt-in comparison of paginated expense
  queries with independent transaction and payment date views from Kledo.

### Fixed

- Expense lists and details can read contact summaries when the contact ID
  appears on the expense itself.
- MCP server metadata and the HTTP User-Agent now use the installed package
  version ([#45](https://github.com/kevzakaria/kledo-mcp/pull/45)).

## [0.4.1] - 2026-11-17

This patch release fixes two record differences left from 0.4.0 and updates
dependencies with security fixes. Tool names, inputs and output shapes are
unchanged.

### Fixed

- `kledo_query` now returns a Sales Order's or Sales Invoice's `salesPerson`
  under the user's current name, like `kledo_get`, instead of the name the
  document list kept from before a rename
  ([#39](https://github.com/kevzakaria/kledo-mcp/pull/39)).
- `document_lineage` on Sales Invoices no longer lists other deliveries of the
  same Sales Order that were billed on different invoices
  ([#42](https://github.com/kevzakaria/kledo-mcp/pull/42)).

### Security

- Updated zod to 4.6.7, fixing GHSA-mrhx-c7xc-m3w5. Published tool schemas
  keep the same client-compatible shape
  ([#43](https://github.com/kevzakaria/kledo-mcp/pull/43)).
- Updated the MCP TypeScript SDK to 2.4.0, which includes the SDK's security
  fixes ([#41](https://github.com/kevzakaria/kledo-mcp/pull/41)).

## [0.4.0] - 2026-11-17

This release makes Sales Order and Sales Invoice records consistent between
`kledo_query` and `kledo_get`, and fixes `kledo_get` on older Sales Invoices.
Some fields change shape, so clients that read `salesPerson`, line items,
payment events, or relation types should check the notes below.

### Changed

- `kledo_query` and `kledo_get` now return the same record for a Sales Invoice
  or Sales Order. Sales Invoice line items now include `unit`, and every line
  item returns `taxRate: null` when the line has no tax, instead of omitting
  the key ([#27](https://github.com/kevzakaria/kledo-mcp/pull/27)).
- `salesPerson` on Sales Orders and Sales Invoices now follows `sales_id` in
  both tools, and is `null` when Kledo has no matching user, instead of a name
  copied from another row ([#26](https://github.com/kevzakaria/kledo-mcp/pull/26)).

### Fixed

- `kledo_get` no longer fails with `SCHEMA_MISMATCH` on older Sales Invoices
  whose relations have no document number or are not part of the quote, order
  and delivery chain. Such payment events now return `number: null`
  ([#32](https://github.com/kevzakaria/kledo-mcp/pull/32)).
- `kledo_get` with `payment_events` no longer fails on older Sales Invoices
  that list payment relations with no matching payment; those relations are
  left out ([#37](https://github.com/kevzakaria/kledo-mcp/pull/37)).
- `kledo_get` with `line_items` now returns each line's unit name, read from
  Kledo's unit catalog, instead of `null`
  ([#33](https://github.com/kevzakaria/kledo-mcp/pull/33)).
- `kledo_get` now returns `unbilled` for Sales Orders, derived from the billed
  amount in the detail response, so it matches `kledo_query`
  ([#25](https://github.com/kevzakaria/kledo-mcp/pull/25)).
- `kledo_get` relation IDs now label a Sales Order or Purchase Order created
  from a quote as derived from that quote, and no longer guess a parent type
  Kledo did not send ([#24](https://github.com/kevzakaria/kledo-mcp/pull/24)).

## [0.3.0] - 2026-09-05

### Added

- Added the normalized `salesPerson` and sanitized `tags` fields to Sales
  Order query and detail records, with projection support, matching the Sales
  Invoice contract ([#16](https://github.com/kevzakaria/kledo-mcp/pull/16)).

## [0.2.0] - 2026-09-03

### Added

- Added an optional tenant-scoped SQLite identity catalog with an explicit
  warm-up command. Memory-only identity resolution remains the default, and
  the persistent catalog stores sanitized reference data only
  ([#4](https://github.com/kevzakaria/kledo-mcp/pull/4)).
- Added source-transparent semantic reports for salesperson sales, Sales Order
  intake, dormant-customer candidates, invoice-level receivables, and item
  price analysis without expanding the three-tool public surface
  ([#5](https://github.com/kevzakaria/kledo-mcp/pull/5)).
- Added typed sales and purchase document lineage for
  `QU -> SO -> DO -> INV -> IP` and `PQ -> PO -> PD -> PI -> PP`, including
  bounded invoice payment events and Purchase Quote routing
  ([#6](https://github.com/kevzakaria/kledo-mcp/pull/6)).
- Added bounded Sales Invoice PDF retrieval and a sanitized MCP Inspector
  workflow for observing tool calls without exposing tenant data
  ([#7](https://github.com/kevzakaria/kledo-mcp/pull/7)).
- Added exact, bounded Document Number lookup to `kledo_get` for eight
  commercial document types while retaining numeric IDs as an internal fast
  path ([#9](https://github.com/kevzakaria/kledo-mcp/pull/9)).
- Added a normalized `salesPerson` and sanitized `tags` to Sales Invoice query
  and detail records, plus a `salesPersonId` filter and field projection for
  both ([#12](https://github.com/kevzakaria/kledo-mcp/pull/12)).

### Changed

- Made public schemas, responses, diagnostics, and documentation independent
  of any particular AI model, browser workflow, or maintainer-only validation
  harness. Added architecture, sequence, responsibility, and lifecycle
  diagrams for the stable public behavior
  ([#8](https://github.com/kevzakaria/kledo-mcp/pull/8),
  [#9](https://github.com/kevzakaria/kledo-mcp/pull/9)).

## [0.1.0-rc.1] - 2026-08-27

### Added

- Published the first preview of the local stdio server with exactly three
  bounded read-only tools: `kledo_query`, `kledo_get`, and `kledo_report`.
- Added normalized invoice-payment child transactions while keeping the public
  server read-only.
- Added guided local setup, client configuration documentation, package
  verification, and a guarded GitHub and npm release workflow
  ([#1](https://github.com/kevzakaria/kledo-mcp/pull/1),
  [#2](https://github.com/kevzakaria/kledo-mcp/pull/2)).

[Unreleased]: https://github.com/kevzakaria/kledo-mcp/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.6.0
[0.5.0]: https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.5.0
[0.4.1]: https://github.com/kevzakaria/kledo-mcp/tree/v0.4.1
[0.4.0]: https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.4.0
[0.3.0]: https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.3.0
[0.2.0]: https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.2.0
[0.1.0-rc.1]: https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.1.0-rc.1
