# Architecture

Kledo MCP is one local stdio process connected to one operator-configured Kledo
tenant. The design keeps credentials and upstream routing outside all tool
inputs.

## Data flow

```mermaid
flowchart LR
    U[User] --> C[MCP client]
    C -->|bounded tool call| M[kledo-mcp]
    M -.->|optional sanitized identity persistence| S[(Local SQLite)]
    M -->|allowlisted HTTPS GET| K[Kledo API]
    K -->|tenant response| M
    M -->|normalized structured result| C
    C --> U
```

## Everyday-language query responsibility swimlane

The swimlane separates responsibility across the user, any MCP-capable agent,
the local Kledo MCP process, its optional identity cache, and the Kledo API.
The agent selects one of three public tools while the MCP owns validation,
identity and locator resolution, upstream safety, and normalization.

```mermaid
flowchart LR
    subgraph USER["User"]
        direction TB
        UQ["Ask in everyday language"]
        UA["Receive explained answer"]
    end

    subgraph AGENT["MCP-capable agent"]
        direction TB
        AI["Identify intent and known locator"]
        CHOOSE{"Choose public tool"}
        EXPLAIN["Explain result or safe error"]
    end

    subgraph MCP["kledo-mcp"]
        direction TB
        QUERY["Validate kledo_query"]
        GET["Validate kledo_get"]
        REPORT["Validate kledo_report"]
        GETLOC{"Record locator"}
        DOCMATCH{"Exact document match"}
        REPSEL{"Report selector"}
        PRODMATCH{"Exact product match"}
        NORMALIZE["Validate upstream response, normalize, and bound"]
        ERROR["Sanitized MCP error"]
    end

    subgraph CACHE["Optional local identity cache"]
        direction TB
        MEMORY["In-memory salesperson identities"]
        SQLITE[("SQLite sanitized identities")]
        REFRESH["Refresh sanitized identity"]
    end

    subgraph KLEDO["Kledo API"]
        direction TB
        QUERYAPI["Entity list and search endpoints"]
        DOCSEARCH["Commercial document search"]
        DETAIL["Record detail and bounded expansions"]
        PRODUCT["Product catalog endpoints"]
        USERS["Users catalog"]
        REPORTAPI["Native report endpoints"]
        SETTLEMENT["Sales invoices filtered by paid_date"]
        LEDGER["Cash and bank postings by ledger date"]
        ALLOCATIONS["Bank details and linked invoices, orders or expenses"]
    end

    UQ --> AI --> CHOOSE
    CHOOSE -->|Search or list| QUERY
    CHOOSE -->|One record or document| GET
    CHOOSE -->|KPI or analysis| REPORT

    QUERY --> QUERYAPI --> NORMALIZE

    GET --> GETLOC
    GETLOC -->|Numeric ID from earlier MCP result| DETAIL
    GETLOC -->|Visible Document Number| DOCSEARCH
    DOCSEARCH --> DOCMATCH
    DOCMATCH -->|One| DETAIL
    DOCMATCH -->|Zero or multiple| ERROR

    REPORT --> REPSEL
    REPSEL -->|Native report with no lookup| REPORTAPI
    REPSEL -->|Invoice settlement| SETTLEMENT --> NORMALIZE
    REPSEL -->|Invoice or customer cash in| LEDGER
    REPSEL -->|Supplier or expense cash out| LEDGER
    LEDGER --> ALLOCATIONS --> NORMALIZE
    REPSEL -->|Product code or name| PRODUCT
    PRODUCT --> PRODMATCH
    PRODMATCH -->|One| REPORTAPI
    PRODMATCH -->|Zero or multiple| ERROR
    REPSEL -->|Salesperson name| MEMORY
    MEMORY -->|Exact memory hit| REPORTAPI
    MEMORY -->|Miss and SQLite enabled| SQLITE
    MEMORY -->|Miss and memory-only| USERS
    SQLITE -->|Exact hit| REPORTAPI
    SQLITE -->|Miss| USERS
    USERS --> REFRESH
    REFRESH --> MEMORY
    REFRESH -.->|When enabled| SQLITE
    REFRESH --> REPORTAPI

    DETAIL --> NORMALIZE
    REPORTAPI --> NORMALIZE
    NORMALIZE --> EXPLAIN
    ERROR --> EXPLAIN
    EXPLAIN --> UA
```

When given a Document Number, `kledo_get` resolves it live. It does
not read or write the optional SQLite identity catalog. SQLite appears only in
the report lane shown above, where the current runtime use is exact
salesperson-name resolution.

## Document Number lookup sequence

The sequence below follows one concrete user question. It shows that the
human-visible number is resolved first. The gateway reuses the matched ID
for detail and payment requests and returns it as `record.id`.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant A as MCP-capable agent
    participant M as kledo-mcp
    participant K as Kledo API

    U->>A: Is INV/FIXTURE/462 paid and when was it updated?
    A->>M: kledo_get(sales_invoice, documentNumber, payment_events)
    M->>M: Validate locator and requested expansion
    Note over M: Document lookup never uses SQLite
    M->>K: Search invoices by visible Document Number
    K-->>M: Candidate invoices
    M->>M: Require exactly one case-insensitive match

    alt Exactly one match
        M->>K: Fetch invoice detail using the matched ID
        K-->>M: Invoice detail
        M->>K: Fetch payment transactions using the same ID
        K-->>M: Payment events
        M->>M: Validate, normalize, and bound
        M-->>A: paymentState, settledOn when paid, sourceUpdatedAt and paymentEvents
        A-->>U: Explain status and last source update
    else No exact match
        M-->>A: NOT_FOUND
        A-->>U: Explain that the document was not found
    else Multiple exact matches
        M-->>A: AMBIGUOUS
        A-->>U: Explain that no safe selection was possible
    end
```

## MCP tool-call state machine

Every MCP-capable client enters the same runtime state machine. Credential
setup and optional identity warm-up happen before this flow; browser automation
and developer inspection tools are not runtime states.

```mermaid
stateDiagram-v2
    [*] --> ReceiveToolCall
    ReceiveToolCall: Receive MCP tool call
    ReceiveToolCall --> ValidateInput

    state InputResult <<choice>>
    ValidateInput --> InputResult
    InputResult --> RejectSafely: invalid schema or unsupported combination
    InputResult --> SelectTool: valid

    state ToolRoute <<choice>>
    SelectTool --> ToolRoute
    ToolRoute --> BuildAllowlistedRequest: kledo_query
    ToolRoute --> SelectGetLocator: kledo_get
    ToolRoute --> SelectReportSelector: kledo_report

    state GetLocator <<choice>>
    SelectGetLocator --> GetLocator
    GetLocator --> BuildAllowlistedRequest: numeric ID from an MCP result
    GetLocator --> SearchDocumentNumber: exact human-visible Document Number
    SearchDocumentNumber: Bounded live search in the selected document entity
    SearchDocumentNumber --> DocumentNumberMatch

    state DocumentNumberResult <<choice>>
    DocumentNumberMatch --> DocumentNumberResult
    DocumentNumberResult --> BuildAllowlistedRequest: one exact match
    DocumentNumberResult --> RejectSafely: zero matches - NOT_FOUND
    DocumentNumberResult --> RejectSafely: multiple matches - AMBIGUOUS

    state ReportSelector <<choice>>
    SelectReportSelector --> ReportSelector
    ReportSelector --> BuildAllowlistedRequest: direct ID or no identity selector
    ReportSelector --> LookupMemory: exact salesperson name needs an ID
    ReportSelector --> SearchProductCatalog: product code or product name

    SearchProductCatalog: Bounded live Kledo product search
    SearchProductCatalog --> ProductMatch
    state ProductMatchResult <<choice>>
    ProductMatch --> ProductMatchResult
    ProductMatchResult --> BuildAllowlistedRequest: one safe product match
    ProductMatchResult --> RejectSafely: zero matches - NOT_FOUND
    ProductMatchResult --> RejectSafely: multiple matches - AMBIGUOUS

    state MemoryResult <<choice>>
    LookupMemory --> MemoryResult
    MemoryResult --> BuildAllowlistedRequest: exact hit
    MemoryResult --> LookupSQLite: miss and SQLite enabled
    MemoryResult --> FetchMasterCatalog: miss and memory-only

    state SQLiteResult <<choice>>
    LookupSQLite --> SQLiteResult
    SQLiteResult --> BuildAllowlistedRequest: exact hit
    SQLiteResult --> FetchMasterCatalog: miss

    FetchMasterCatalog --> ValidateMasterCatalog
    state MasterCatalogResult <<choice>>
    ValidateMasterCatalog --> MasterCatalogResult
    MasterCatalogResult --> RejectSafely: malformed catalog
    MasterCatalogResult --> MatchIdentity: valid sanitized catalog

    state IdentityMatch <<choice>>
    MatchIdentity --> IdentityMatch
    IdentityMatch --> CacheIdentity: one exact match
    IdentityMatch --> RejectSafely: zero matches - NOT_FOUND
    IdentityMatch --> RejectSafely: multiple matches - AMBIGUOUS
    CacheIdentity: Update memory and optional SQLite
    CacheIdentity --> BuildAllowlistedRequest

    BuildAllowlistedRequest --> FetchKledo
    FetchKledo --> ValidateUpstream: successful response
    FetchKledo --> RejectSafely: auth, timeout, rate limit, or HTTP error
    ValidateUpstream --> Normalize: valid schema
    ValidateUpstream --> RejectSafely: malformed response

    Normalize --> ApplyBoundedExpansion
    state ExpansionRoute <<choice>>
    ApplyBoundedExpansion --> ExpansionRoute
    ExpansionRoute --> JoinTypedRelations: lineage or payment events
    ExpansionRoute --> ValidatePdf: print_document
    ExpansionRoute --> BoundResult: no expansion requested
    JoinTypedRelations --> BoundResult: valid complete join
    JoinTypedRelations --> RejectSafely: conflicting required relation data
    ValidatePdf --> BoundResult: valid same-origin bounded PDF
    ValidatePdf --> RejectSafely: redirect, MIME, byte, timeout, or frame violation

    BoundResult --> FrameResponse
    FrameResponse --> ReturnResult: fits MCP frame
    FrameResponse --> RejectSafely: frame too large
    ReturnResult --> [*]
    RejectSafely --> ReturnSafeError
    ReturnSafeError --> [*]
```

The optional identity catalog is an optimization for sanitized master-data
name resolution, not an alternate business-data source. Its current runtime
consumer is exact salesperson-name resolution. Human-visible Document Numbers
are transactional locators: `kledo_get` resolves them through bounded live
Kledo search and never persists them in SQLite. A missing or ambiguous selector
never causes the server to guess an ID. Every successful path returns a
normalized, bounded response; every rejected path returns a sanitized MCP error
without exposing credentials or raw upstream payloads.

## Product boundaries

The server:

- connects one process to one configured tenant;
- uses allowlisted read-only Kledo GET endpoints;
- normalizes identifiers, money, parties, payment state, pagination, freshness,
  and completeness for AI callers;
- publishes machine-readable `structuredContent` and a compact text mirror; and
- treats every Kledo-originated string as untrusted data.

The server does not:

- create, update, or delete Kledo records;
- authenticate Kledo users or manage tokens;
- accept arbitrary URLs, paths, HTTP methods, or headers from tool callers;
- switch tenants during a tool call;
- send email or messages;
- export files; or
- expose admin, webhook, SQL, debug, or cache-control tools.

## Protocol and transport

The native server targets MCP revision
[`2026-07-28`](https://modelcontextprotocol.io/specification/2026-07-28), with
the official TypeScript SDK 2.x. The exact dependency is pinned in
[`package.json`](../package.json). In this architecture, every request
declares its protocol version and `server/discover` exposes the server's
supported versions and capabilities. Revisions `2025-11-25` and earlier use a
handshake-based architecture. The stdio entry point retains tested support for
clients that negotiate `2025-06-18`, but new development follows `2026-07-28`.

Stdout is reserved for MCP JSON-RPC. Diagnostics use stderr. Inbound frames over
1 MiB are rejected. Tool inputs are bounded below that limit so protocol errors
have room to report safely.

Results that fit normally include both structured JSON and a text mirror. For a
multi-mebibyte result, the text mirror becomes a compact structural summary
while the complete bounded payload remains in `structuredContent`. A result
that cannot fit the MCP frame fails safely.

Sales Invoice PDF retrieval is the exception to JSON-only payloads: safe
metadata remains in `structuredContent`, while the base64 PDF appears exactly
once as an embedded MCP resource. The opaque upstream locator never leaves the
HTTP adapter; the validated resource bytes cross the gateway boundary through a
non-enumerable internal attachment. The actual JSON-RPC request ID and resource
bytes are included in the final frame budget calculation.

## Data representation

- Kledo IDs are decimal strings.
- Monetary amounts are decimal strings.
- Explicit currency codes take priority. The verified base currency fallback
  requires ID zero, a unit rate and no conflicting currency source. Use the
  [expense setting](configuration.md#expense-base-currency) for expenses and
  [invoice setting](configuration.md#invoice-report-currency) for settlement,
  customer receipts, supplier payments and current payables. Unresolved codes stay `null`.
  Settlement and current payables withhold totals with unknown codes. Cash reports reject
  mixed IDs, inconsistent codes and converted payments.
- Numeric JSON tokens are parsed from source text to avoid silent decimal
  rounding.
- Unsafe integer tokens fail instead of being rounded.
- `pageInfo.hasMore` and `meta.complete` distinguish a page from a complete
  result.
- Continuation cursors are opaque, signed, and bound to the original query.
- Contact records derive `isVendor` from the full `type_ids` list. The
  singular `type_id` can fall outside that list for a dual-role contact.
  Missing types yield `null`. Contact queries warn about repeated or
  conflicting IDs within one page. A search that has no match or returns a
  possible vendor also carries a scope reminder. The server keeps no state
  between pages, so the client combines results by ID and confirms the
  [supplier contact scope](tool-reference.md#supplier-contact-scope).
- A contact search leaves out one leading PT or CV when whitespace follows it
  and at least three letters or digits remain. Each page still makes one
  upstream search. The cursor is bound to the text as typed and the search
  mode. `normalizeSupplierName: false` sends the typed text. Returned names
  and searches on other entities are unchanged.
- Sales and Purchase Invoice document lineage uses an explicit transaction-type
  registry. `relations[]` supplies the complete typed predecessor set and
  `parent_tran` identifies the immediate predecessor. Sales Invoice payment
  facts come from its transactions endpoint; Purchase Invoice payment facts are
  embedded in the detail response because no purchase equivalent endpoint was
  found. Payment relation and transaction halves must agree before a joined
  event is returned.
- Native report rows remain Kledo-shaped when their schema is undocumented,
  except for explicitly validated adapters such as `sales_by_person`,
  `invoice_settlement`, `invoice_cash_in`, `customer_cash_in`, `supplier_cash_out`, `payable_by_invoice`, `payment_due_schedule`, `principal_statement`, `expense_cash_out`, `sales_order_kpi`, `dormant_customers`, `receivable_by_invoice`, and
  `item_price_analysis`.
- `sales_by_person` validates Kledo's current flat response, keeps nested user
  PII out of normalized output, and applies the signed cursor locally because
  the upstream report does not return pagination metadata.
- `invoice_settlement` reads Sales Invoices with both inclusive paid-date bounds.
  Every row requires type 5, status 3, zero due, and an explicit in-range
  `paid_date`. It checks page counts, unique identities, and each single-currency
  page against its own `grand_subtotal.amount_after_tax` when currency is known.
  A linked sales return sets `hasLinkedReturn` and leaves the billed value
  intact. An applied credit memo can affect the first payment date without
  adding a cash receipt. Query, detail and report share settlement checks.
  Missing or conflicting evidence leaves `settledOn` null on a paid record
  and fails the settlement report if the row is returned.
  The source provides no atomic snapshot. A same-count concurrent update can
  escape these checks. Compare independent UI snapshots for reconciliation.
- `invoice_cash_in` scans category 1 accounts, including archived accounts,
  for valid type 17 credits with status 31 or 32. Each receipt must agree
  with its bank detail and a type 17 relation on each allocated sales invoice.
  A relation describes the posting. The bank detail item identifies the
  individual gross allocation via `finance_account_id`. The receipt's
  `amount` must equal the allocation sum. Subtract the sum of
  `witholdings[].witholding_amount` using exact decimals and verify it against
  the ledger credit `amount_after_tax`. The top-level withholding field can
  be zero for transactions with deductions. Only net credits enter `total`.
  Reads of the same invoice are shared within a single call.
- `customer_cash_in` uses one ledger scan for types 17 and 23, with shared
  receipt IDs, currency checks and read limits. Type 17 uses the same invoice
  checks. Type 23 must allocate to one sales order (type 6, status 5, 6 or 7).
  Both its relation and its child transaction must identify the receipt.
  The child must link back to that order via `business_tran_id`. Reject
  deductions on deposits, conflicting links and ambiguous allocations.
  Never count an application of an existing deposit as a new receipt.
- `payable_by_invoice` scans all visible type 3 purchase invoices for the
  selected contacts in batches of three. It checks row identity, payment
  state, pagination and each page's exact remaining subtotal. Pages with
  open bills also require an exact billed subtotal. Settled-only pages
  contribute no billed values and can have rounding noise in that field.
  The scan stops on conflicting evidence, a change of Jakarta calendar day,
  more than 100 pages or more than 500 open bills. It separates future
  invoice dates before summing current balances by contact and currency.
- `payment_due_schedule` runs that same scan once and groups its current
  bills in memory, with no extra reads. Each bill belongs to one due date and
  each due date to one of six buckets, so counts and known currency totals
  reconcile at every level. Day distances use UTC midnights of date-only
  values, which keeps them independent of the host time zone. A group
  containing an unknown currency withholds its totals. Future invoice dates
  contribute only a separate count and totals.
- `aged_payable` routes `asOf`, pagination and optional warehouse IDs to
  `GET /reportings/agedPayable`. Every page carries a warning about
  historical coverage. A final page completes pagination only. Cursors are
  bound to the date, warehouse selection and page size. Denied requests and
  internally inconsistent pages return an error. Empty rows require a zero
  total. The client must compare totals across pages because each response
  is validated independently. The native row schema, warehouse scope and
  treatment of later payments require
  separate evidence. See [historical supplier aging](tool-reference.md#historical-supplier-aging).
- `supplier_cash_out` selects valid type 16 and 241 debits by ledger date
  and exact contact ID before reading details. A type 16 item identifies a
  Purchase Invoice whose reciprocal relation must agree with the debit.
  A type 241 item identifies a Joined Purchase Invoice (type 240).
  Match its payment in `transactions[]` and join the bank detail's
  `allocations[]` to member invoices by ID and number, independent of order.
  The sum of allocations must equal the debit magnitude. A joined invoice
  can receive instalments. Its entire balance is never added to cash out.
- `principal_statement` runs the `supplier_cash_out` read and then the
  `payable_by_invoice` scan with the same contact IDs. It groups that scan
  into the due schedule in memory. All checks, limits and failures of both
  reads apply, and either failure stops the statement. An allocation to an
  open bill must agree with it on contact, number, date and known currency.
  The payment period must end by today in Jakarta, and a change of Jakarta
  day during the reads fails. Kledo offers no atomic snapshot across the two
  reads. Reading balances last means a payment posted in between can lower a
  balance and be missing from the payments. No verified source exists for
  past balances, so `historicalReconciliation` is always `unavailable`
  with null values.
- `expense_cash_out` enumerates category 1 accounts from `/finance/accounts`
  and reads `/finance/bankTrans` by account, date and transaction type 15.
  It counts `valid: false` entries separately. Valid debits must have
  status 31 or 32. Each bank detail item identifies a candidate expense via
  `finance_account_id`. The match requires exactly one reciprocal transaction
  in `/finance/expenses/{id}` with the same payment ID, expense ID, account,
  date, status and allocated amount. Allocations must sum to the debit.
  Account scans and detail reads run in batches of three and reuse expense reads only within
  the current report. Bank statement linkage is independent of payment dates.
- `sales_order_kpi` consumes the complete bounded Sales Order pageset and sums
  Kledo's page-level `grand_subtotal` fields with exact decimal arithmetic.
  Every row is checked against the requested document type, booked status set,
  transaction-date period, and optional salesperson before the KPI is returned.
- `dormant_customers` consumes complete bounded historical and recent
  `incomePerCustomer` pagesets, subtracts recent customer IDs, ranks candidates
  by historical income, and applies a signed cursor locally. It explicitly
  reports the limits of the inference instead of claiming an exact last sale or
  definitive churn.
- `receivable_by_invoice` pages Kledo's authoritative Aged Receivable customer
  summary, then completely consumes the invoice drill-down for each customer on
  that page. Customer totals are checked across both sources, `memo` is exposed
  as the normalized `projectReference`, and a remaining customer cursor keeps
  the result explicitly incomplete.
- `item_price_analysis` resolves exactly one active product before fetching
  product detail, latest sell and buy prices, Purchase Invoice product rows, and
  period profitability. Multiple name matches fail rather than selecting the
  first row. Catalog settings, transaction prices, and period HPP remain
  separate fields with source provenance.

## Tenant identity catalog

Exact salesperson name resolution always uses a bounded in-memory cache. When
the operator opts into `KLEDO_IDENTITY_CACHE=sqlite`, a local SQLite catalog
backs that cache across process restarts and stores sanitized contact roles,
contact types and groups, products and categories, warehouses, units, and
finance accounts under separate entity types. Without opt-in, a missing memory
entry is resolved from Kledo's `/users` endpoint before the native report is
called with `sales_id`.

After SQLite opt-in, the explicit `npm run warmup` adapter invokes the same
internal refresh path before the first MCP query. It validates every
allowlisted master source, walks paginated catalogs, derives contact-role
snapshots from `type_ids`, flattens the product-category tree, and atomically
replaces every sanitized tenant snapshot. It returns only counts and a
timestamp. Warm-up is a local CLI operation, not a fourth public MCP tool.

Persisted rows are scoped by a one-way digest of the configured API origin and
bearer token. The stored payload is limited to entity type, external ID,
display and normalized names, active state, and timestamps. Tokens, email
addresses, raw responses, and accounting transactions are excluded. When
persistence is enabled, SQLite failures never select an identity from another
scope: the gateway resolves from Kledo and returns a sanitized warning.

## Safe failure behavior

Authorization, validation, timeout, rate-limit, availability, pagination, and
schema failures return bounded tool errors without credentials or raw upstream
bodies. Unsupported options fail before Kledo is called.

Kledo-originated text is always data. Names, memos, product descriptions, and
other fields cannot change server behavior or provide instructions to the MCP
host.

## Concurrency and upstream safety

The HTTP gateway uses bounded response sizes, request timeouts, limited retry
attempts, capped retry waits, and FIFO concurrency control. It follows only the
configured HTTPS origin and rejects unsafe redirects.

Printable Sales Invoice PDFs use a separate 30-second generation timeout and a
4 MiB standard byte cap. MIME type, magic bytes, and final frame size must all
pass before any resource is returned.

Financial statements use Kledo's native report endpoints. The server does not
present a partial first page of transactions as an authoritative total.

## Verification

Normal development uses synthetic or irreversibly sanitized fixtures. It does
not need a live Kledo credential.

```bash
npm run typecheck
npm test
npm run build
npm pack --dry-run
```

For live discovery, use the private setup in [client setup](client-setup.md).
Listing tools does not call Kledo. Real tool calls must remain authorized and
private.

See [SECURITY.md](../SECURITY.md) for the threat model and vulnerability
reporting process, and the
[contribution guide](https://github.com/kevzakaria/kledo-mcp/blob/main/CONTRIBUTING.md)
for implementation requirements.

### Expense reconciliation

The source checkout includes a capture helper and an opt-in live check.
Follow `docs/reconcile-expenses.md` in the checkout to collect the two
Kledo UI views. Run `npm run reconcile:expenses -- --live` with the private
snapshot on stdin after building the server. The check compares both views
with independent, paginated [expense queries](tool-reference.md#expense-documents).
The command reports counts and mismatches. It runs separately from the MCP
server and the synthetic CI fixtures. The npm package omits the live scripts.
