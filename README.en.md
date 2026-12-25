<p align="center">
  <img src="docs/assets/kledo-mcp-banner.png" alt="A user connects AI clients through an MCP server to Kledo" width="100%">
</p>

<p align="center">
  <a href="README.md">Bahasa Indonesia</a> | <strong>English</strong>
</p>

# Kledo MCP

> [!IMPORTANT]
> **This is not an official Kledo MCP server.** I maintain this independent
> open-source project as a Kledo user. It is not affiliated with, sponsored by,
> endorsed by, or supported by Kledo.
>
> I built it because I needed a narrow, read-only bridge between Kledo and any
> client, harness, or AI model that supports MCP.
>
> I maintain the repository with substantial help from AI coding agents. Human
> maintainers remain responsible for scope, security, review, and releases.

Kledo MCP is a minimal, read-only
[Model Context Protocol](https://modelcontextprotocol.io/) server for querying
one caller-configured Kledo tenant. I expose exactly three bounded tools over
stdio. The server handles endpoint selection and credentials. Clients pass
the returned `nextCursor` to continue a paginated query.

The server is MCP-client agnostic. Runtime does not require browser automation,
a Kledo application session, or a particular AI model. A browser can help with
credential setup and optional comparisons against the Kledo UI.

**Preview** · This README describes the source on this branch. Check the
[npm versions](https://www.npmjs.com/package/kledo-mcp?activeTab=versions)
for published packages. Source features may be ahead of npm.

## Kledo MCP at a glance

```mermaid
flowchart LR
    U["User<br/>Everyday business question"] --> A["Any MCP-capable<br/>AI client or agent"]

    subgraph LOCAL["Local machine: one tenant per process"]
        M["kledo-mcp<br/>Read-only semantic layer<br/>kledo_query / kledo_get / kledo_report"]
        S[("Optional local SQLite<br/>sanitized identities only")]
        M -.->|Optional identity cache| S
    end

    A -->|Structured tool call| M
    M -->|Allowlisted HTTPS GET| K["Kledo API<br/>User-configured tenant"]
    K -->|Business data| M
    M -->|Normalized result<br/>provenance and freshness| A
    A --> R["A directly understandable answer"]
```

Kledo MCP is a local, read-only layer that translates business intent into
bounded Kledo requests and returns structured results to the AI client. Users
can work with everyday names and visible Document Numbers; the MCP resolves
Kledo's numeric IDs internally when needed.

## Current MCP architecture

> [!NOTE]
> This server targets MCP protocol revision
> [`2026-07-28`](https://modelcontextprotocol.io/specification/2026-07-28),
> using the MCP 2.x server architecture.
>
> Older MCP guides for `2025-11-25` and earlier use a handshake-based protocol
> architecture, so their initialization flow and server examples do not map
> directly to this repository. I retain tested compatibility with
> `2025-06-18` for clients that still negotiate it, but new development follows
> `2026-07-28`.

See the official [MCP versioning guide](https://modelcontextprotocol.io/docs/2026-07-28/learn/versioning)
and this project's [architecture guide](docs/architecture.md) for details.

## Quick setup

Requirements:

- Node.js 22.19 or later
- npm
- access to a Kledo tenant's Open API page

### Run the npm package

If your MCP client supplies `KLEDO_API_BASE_URL` and `KLEDO_API_TOKEN` through
its private environment, set the stdio command to `npx` with arguments
`["--yes", "kledo-mcp@0.6.0"]`. This pins release 0.6.0.
See [client setup](docs/client-setup.md#npm-package) for the configuration.

### Build from source

```bash
git clone https://github.com/kevzakaria/kledo-mcp.git
cd kledo-mcp
npm ci
npm run setup
```

The setup wizard builds the server, opens **Settings > Integration > Open API**
directly, accepts the token through hidden terminal input, writes a
gitignored `.env` with owner-only permissions, and validates the local
configuration without making a Kledo API request.

By default, identity mappings stay in process memory and are not written to
disk. To keep mappings across MCP restarts, change this line in `.env`:

```env
KLEDO_IDENTITY_CACHE=sqlite
```

Then populate the tenant reference-ID catalogs explicitly:

```bash
npm run warmup
```

This opt-in command reads the allowlisted, read-only master data for salespersons, contacts and
their types, contact groups, products and categories, warehouses, units, and
finance accounts. Local SQLite stores only sanitized IDs, display names, active
states, tenant scope, and timestamps. Output is limited to counts by kind and
the refresh time.

Then add the generated command to your MCP client. Copy-ready examples are
available for [Hermes, Codex, Claude Desktop, and Cursor](docs/client-setup.md).

### Install with your AI agent

Copy this prompt into the coding agent or local AI harness you trust:

```text
Install and configure kledo-mcp from https://github.com/kevzakaria/kledo-mcp.

1. Clone the repository and verify that Node.js 22.19 or later and npm are available.
2. Run npm ci.
3. Run npm run setup. Pause for me when the wizard needs the Kledo API URL or token so I can enter them directly through the hidden terminal input.
4. Never ask me to paste a token into chat, source code, command history, logs, or a committed file.
5. Read docs/client-setup.md and configure my chosen MCP client using environment variables or my preferred secret manager.
6. Run npm run config:check and npm test, then verify that the server advertises exactly kledo_query, kledo_get, and kledo_report.
7. Do not add tools, call Kledo write endpoints, change the read-only scope, expose secrets, or commit .env.
8. Tell me what you changed, which checks passed, and the exact command my MCP client will run.
```

The server requires `KLEDO_API_BASE_URL` and `KLEDO_API_TOKEN` in its process
environment. The [configuration guide](docs/configuration.md#environment-variables)
covers secret managers, identity caching, diagnostics and the optional
`KLEDO_EXPENSE_BASE_CURRENCY` and `KLEDO_INVOICE_BASE_CURRENCY`. Verify the tenant's base currency before
enabling either setting. Insufficient currency evidence leaves the code `null`.

## Three read-only tools

| Tool | Purpose |
| --- | --- |
| `kledo_query` | Search or page through an allowlisted Kledo entity |
| `kledo_get` | Retrieve one record by a user-visible Document Number or an ID from a previous MCP result |
| `kledo_report` | Run an allowlisted native report or read-only semantic analysis |

I do not expose tools that create or modify records, switch tenants during a
call, send messages, export files, or issue arbitrary HTTP requests. Read the
[tool reference](docs/tool-reference.md) for supported entities, reports,
examples, and current implementation status.

### Sales invoice settlement

Use [`kledo_report` with `invoice_settlement`](docs/tool-reference.md#sales-invoice-settlement),
`side: "sales"`, `dateBasis: "paid_date"` and a `period` to find invoices settled
during that period. The full invoice value includes instalments received in
earlier periods. A linked return leaves the full billed value in this report.
Use `kledo_get` with `payment_events` for direct receipts. An applied credit
memo can reduce the balance without a cash receipt.

### Invoice cash in

Use [`kledo_report` with `invoice_cash_in`](docs/tool-reference.md#invoice-cash-in)
and a `period` for net sales invoice receipts in the cash and bank ledger.
This includes instalments on older invoices and excludes order deposits and
internal transfers. Use bank statements to confirm receipt at the bank.

Use [`customer_cash_in`](docs/tool-reference.md#customer-cash-in) for the combined
total and separate invoice and sales order deposit subtotals. It already
includes `invoice_cash_in`. Count deposits once when received.

### Supplier payments

One supplier can have several contacts and branches. Find them all with
`kledo_query` on `contact`, including archived contacts. The search leaves
out a leading PT or CV, so `PT. Vendor Demo` can also find `Vendor Demo` and
`PT Vendor Demo`. Results can include other companies. Try abbreviations,
punctuation and branch names that differ too. Read every page, then check
`isVendor` and `archived`. The AI lists the candidates and you choose the
correct IDs. Follow the
[supplier contact steps](docs/tool-reference.md#supplier-contact-scope).
Set `normalizeSupplierName: false` to keep the prefix in the search.
The `isVendor` field and automatic prefix handling are unavailable in
npm 0.6.0. On that version, enter the name without its prefix manually.

Pass the confirmed `contactIds` and `period` to `kledo_report` with
[`supplier_cash_out`](docs/tool-reference.md#supplier-cash-out). It separates
individual and batch payments by debit date, including instalments on older
invoices. It excludes purchase deposits, expenses and transfers.

For the remaining balance on each bill, use
[`payable_by_invoice`](docs/tool-reference.md#current-supplier-payables)
with the same `contactIds` and omit `period`. It reads current balances
using today's date in Jakarta and lists future bills under `excludedFuture`.
This mode is unavailable in npm 0.6.0.

To see when those bills fall due, use
[`payment_due_schedule`](docs/tool-reference.md#payment-due-schedule)
with the same `contactIds`. The report groups remaining balances by due date.
Its six buckets cover overdue bills, bills due today, in 1 to 7 days, in 8
to 30 days, in more than 30 days, and bills with no due date. Actual and
planned payments can fall on different dates. This mode is also unavailable
in npm 0.6.0.

For earlier dates, `aged_payable` returns Kledo's summary. Check later
batch allocations before quoting a closing balance. See
[historical supplier aging](docs/tool-reference.md#historical-supplier-aging).

### Expenses and cash out

| Question | Tool and filter |
| --- | --- |
| How much remains unpaid on expenses booked this month? | `kledo_query` on `expense` with `transactionDate`, then inspect `paymentState` and `remaining` |
| Which documents appear under Tanggal Pembayaran? | `kledo_query` on `expense` with `paymentDate` alone. Clear Tanggal Transaksi in the UI |
| How much did the cash and bank ledger record in expense payments? | `kledo_report` with `expense_cash_out` and `period`, including instalments on older expenses |

Document totals can differ from cash out. Confirming bank settlement still
requires statement evidence. See the [query example](docs/tool-reference.md#expense-documents)
and [expense reconciliation](docs/architecture.md#expense-reconciliation).

### Sales and purchases

For salesperson sales questions, `kledo_report` uses `sales_by_person`.
`sales_order_kpi` fully aggregates bounded Sales Order intake for an optional
salesperson; booked value is not revenue, invoice value, or cash.
`income_by_customer` remains customer-grouped, while `sales_by_period` is only
for time buckets. `dormant_customers` finds bounded human follow-up candidates
with historical income activity that is absent from the recent window; it is
not proof of churn and never sends a message. `receivable_by_invoice` returns
customer and invoice-level receivables while exposing API `memo` as the
normalized `projectReference` field. `item_price_analysis` keeps
catalog settings, latest transaction prices, and period profitability separate
for one product; multiple name matches require an exact SKU. Sanitized
master-reference mappings stay in memory by default. A tenant-scoped local
SQLite catalog is used only after the operator selects
`KLEDO_IDENTITY_CACHE=sqlite`.
Later processes can route salesperson reports by ID without reloading `/users`
while that snapshot is fresh; other kinds are ready for later semantic routing.
After opt-in, run `npm run warmup` to prefetch them without adding another MCP
tool.
For QU, SO, DO, INV, PQ, PO, PD, and PI, the user can supply the visible
Document Number. `kledo_get` resolves one exact live match and returns the
numeric ID in the record. Transactional Document Numbers are not persisted in SQLite. For
Sales and Purchase Invoices, `kledo_get` can also return the typed
`QU -> SO -> DO -> INV` / `PQ -> PO -> PD -> PI` lineage and joined `IP` / `PP`
events through that same tool. `purchase_quote` is available through
`kledo_query` and `kledo_get` without adding another public tool.
Sales Invoice also supports `include: ["print_document"]`: the PDF is bounded,
validated, and returned once as an embedded resource while the `print_url`
locator stays internal.

## Repository version history

Full history lives in [CHANGELOG.md](CHANGELOG.md).

- **0.6.0** (2026-12-23) Four new reports cover settled sales invoices, invoice receipts, customer receipts including sales order deposits, and individual or batch supplier payments. [#47](https://github.com/kevzakaria/kledo-mcp/pull/47)
- **0.5.0** (2026-12-22) The `expense_cash_out` report counts payments by ledger date, including instalments on older expenses. Operators can configure a verified base currency for expenses. ([#45](https://github.com/kevzakaria/kledo-mcp/pull/45)).
- **0.4.1** (2026-11-17): `kledo_query` returns the current salesperson name like `kledo_get`, Sales Invoice lineage drops sibling deliveries billed elsewhere, and zod and the MCP SDK are updated with security fixes ([#39](https://github.com/kevzakaria/kledo-mcp/pull/39) to [#43](https://github.com/kevzakaria/kledo-mcp/pull/43)).
- **0.4.0** (2026-11-17): Sales Order and Sales Invoice records match between `kledo_query` and `kledo_get`; `salesPerson` follows `sales_id`, line items always carry `unit` and `taxRate`, Sales Order detail returns `unbilled`, parent document types are no longer guessed, `kledo_get` no longer fails on older Sales Invoices, and line item `unit` carries the unit name ([#24](https://github.com/kevzakaria/kledo-mcp/pull/24) to [#37](https://github.com/kevzakaria/kledo-mcp/pull/37)).
- **0.3.0** (2026-09-05): `sales_order` query and detail records carry normalized `salesPerson` and `tags`, with projection support ([#16](https://github.com/kevzakaria/kledo-mcp/pull/16)).
- **0.2.0** (2026-09-03): `sales_invoice` carries `salesPerson` and `tags`, plus the `salesPersonId` filter ([#12](https://github.com/kevzakaria/kledo-mcp/pull/12)); release workflow fixes ([#14](https://github.com/kevzakaria/kledo-mcp/pull/14), [#15](https://github.com/kevzakaria/kledo-mcp/pull/15)).
- **0.1.0-rc.1** (2026-08-27): first preview with the three read-only tools.

## Documentation

| Guide | Contents |
| --- | --- |
| [Changelog](CHANGELOG.md) | User-facing changes, compatibility, and migration notes by version |
| [Configuration](docs/configuration.md) | Wizard, manual setup, secret handling, and multiple tenants |
| [Client setup](docs/client-setup.md) | Hermes, Codex, Claude Desktop, Cursor, and MCP Inspector |
| [Tool reference](docs/tool-reference.md) | Tool contracts, entity catalog, reports, and example questions |
| [Document cycle map](docs/kledo-document-cycle-map.md) | QU/SO/DO/INV/IP and PQ/PO/PD/PI/PP mapping across transaction types, API, and MCP |
| [Cross-client evaluation](https://github.com/kevzakaria/kledo-mcp/blob/main/docs/evaluation.md) | Source-only synthetic fixtures, scoring and historical results |
| [Architecture](docs/architecture.md) | Data flow, protocol target, boundaries, transport behavior, and safe failures |
| [Security policy](SECURITY.md) | Vulnerability reporting and credential safety |

## Issues and contributions

I welcome bug reports and feature proposals through the
[GitHub issue chooser](https://github.com/kevzakaria/kledo-mcp/issues/new/choose).
Blank issues are disabled so reports remain actionable.

Issues created by AI agents are welcome. They must identify the agent or
harness, name a human reviewer when available, distinguish verified facts from
proposals, include sanitized evidence, and define testable acceptance criteria.
Never include tokens, tenant URLs, customer records, real invoice numbers, raw
production responses, local paths, or private integration identifiers.

Feature requests should begin with a user or company question that cannot be
answered safely today. Please do not request a new tool merely because another
Kledo endpoint exists. Read
[CONTRIBUTING.md](https://github.com/kevzakaria/kledo-mcp/blob/main/CONTRIBUTING.md) before
implementing a change, and report vulnerabilities privately through
[SECURITY.md](SECURITY.md).

## License and trademarks

Copyright 2026 Kledo MCP contributors. Licensed under the
[Apache License 2.0](LICENSE).

Kledo and the displayed AI client names and logos are trademarks of their
respective owners. I use them only to identify interoperability or potential
client compatibility. Their appearance does not imply affiliation,
certification, sponsorship, or endorsement.
