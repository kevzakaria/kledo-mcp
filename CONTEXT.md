# Kledo Document Semantics

This context gives Kledo MCP one precise language for commercial documents, their lineage, and the metrics derived from them. It prevents order intake, invoicing, and cash collection from being presented as the same business event.

## Shared language

**Document Number**:
The unique human-facing number assigned to a commercial document, such as `SO/...` or `INV/...`.
_Avoid_: Reference, memo

**Reference**:
The operator-entered project or business context shown in Kledo's Reference field.
_Avoid_: Document Number

**Document Lineage**:
The typed set of predecessor and successor documents that describe how a commercial event was converted, fulfilled, billed, and settled.
_Avoid_: Parent ID without a document type

**Immediate Parent**:
The document directly used to create another document. It is one edge in Document Lineage and is not necessarily the first document in the cycle.
_Avoid_: Original document, root document

**Predecessor Document**:
A typed document that appears earlier in a document's lineage. It may be the Immediate Parent or a more distant ancestor.
_Avoid_: Parent ID, source ID

**Assigned Salesperson**:
The Kledo user whose id is the document's `sales_id`, as Kledo's document screen shows it. A list `sales_person` or detail `sales` object names that user only when its id equals `sales_id`; Kledo's list can fill `sales_person` from the previous row when `sales_id` has no matching user. With no matching user the document has no Assigned Salesperson (`salesPerson: null`), the same in `kledo_query` and `kledo_get`.
_Avoid_: List `sales_person` on its own, Order creator

**Payment Event**:
A typed receipt or payment transaction applied to an invoice or expense. One Payment Event can cover multiple allocations and does not by itself prove full settlement.
_Avoid_: Paid Date, Invoice, Final Settlement

## Sales cycle

**Sales Quote (QU)**:
A commercial offer sent to a customer before an order is booked.
_Avoid_: Deal, revenue

**Sales Order (SO)**:
A customer order booked against a salesperson. It records order intake but does not prove delivery, invoicing, or payment.
_Avoid_: Omset, invoice, cash sale

**Sales Delivery (DO)**:
Evidence that ordered goods were prepared or delivered to a customer.
_Avoid_: Sales Order, Sales Invoice

**Sales Invoice (INV)**:
A customer billing document that creates or settles a receivable.
_Avoid_: Payment, collected revenue

**Sales Invoice Settlement**:
Kledo explicitly records a full settlement on the Sales Invoice's `paid_date`.
The invoice contributes its entire after-tax value to the period containing
that date. Cash receipts may have occurred across several periods. A single
invoice exposes the same date as `settledOn` when the evidence is consistent.
A credit memo can settle part of the invoice without any cash receipt.
Kledo's first payment date can reflect this credit.
_Avoid_: First Payment Date, Last Payment Event, Collected Cash

**Invoice Payment (IP)**:
A receipt applied to a Sales Invoice.
_Avoid_: Invoice, order value

## Purchase cycle

**Purchase Quote (PQ)**:
A vendor quotation recorded before a purchase commitment.
_Avoid_: Purchase Order, payable

**Purchase Order (PO)**:
A purchase commitment placed with a vendor.
_Avoid_: Purchase Invoice, cash outflow

**Purchase Delivery (PD)**:
Evidence that ordered goods were received from a vendor.
_Avoid_: Purchase Order, Purchase Invoice

**Purchase Invoice (PI)**:
A vendor billing document that creates or settles a payable.
_Avoid_: Purchase Payment

**Vendor Contact**:
A Kledo contact whose `typeIds` include `1`. It can also be a customer (`3`)
at the same time. Without any type its vendor status is unknown.
_Avoid_: Singular contact type, contact with a purchase invoice

**Supplier Search Name**:
The text a contact search sends to Kledo after leaving out one leading legal
prefix (PT or CV). Stored and displayed names keep their prefix. A match
establishes a candidate and the user confirms its identity.
_Avoid_: Company name, confirmed supplier

**Supplier Contact Scope**:
The exact contact IDs a user confirmed as one supplier for a report,
including its branches and archived contacts where they belong. Similar
names stay candidates until the user confirms them.
_Avoid_: Name match, merged contact, customer balance offset

**Current Supplier Payable**:
The positive remaining balance on a visible Purchase Invoice issued through
today in Jakarta. Future-dated bills are separate. A later payment can
change this snapshot, so it cannot establish a historical closing balance.
_Avoid_: Original purchase value, supplier cash out, receivable offset

**Payment Due Schedule**:
Current Supplier Payable grouped by the due date on each bill, counted in
Jakarta calendar days from today. Bills without a due date form their own
group. A due date alone cannot establish planned or actual payments.
_Avoid_: Payment plan, cash out forecast, Historical Supplier Aging

**Principal Statement**:
Current Supplier Payable, its Payment Due Schedule and Supplier Cash Out for
one Supplier Contact Scope. The balance is as of today in Jakarta and the
payments cover a separate ledger period. Opening balance, past closing
balance and their difference are unknown.
_Avoid_: Reconciled statement of account, netted balance, historical closing

**Historical Supplier Aging**:
Kledo's view of supplier balances grouped by age at a requested cutoff.
A later batch payment can involve bills missing from an earlier view.
Verify invoice coverage and movements independently before quoting a
closing balance.
_Avoid_: Backdated current balance, verified opening balance

**Purchase Payment (PP)**:
A payment applied to a Purchase Invoice.
_Avoid_: Purchase Invoice, purchase value

**Supplier Cash Out**:
Individual Purchase Payments (type 16) plus joined purchase invoice payments
(type 241) by ledger date for selected contacts. A Joined Purchase Invoice
(JPI, type 240) groups invoices. Each debit counts once.
_Avoid_: Purchase value, expense payment, purchase deposit

## Expenses

**Expense**:
A cost document dated by `transactionDate`. Its `remaining` and `paymentState` describe the balance when read. A payment can occur in a later period.
_Avoid_: Expense Payment, Purchase Invoice

**Expense Payment**:
A type 15 cash or bank debit with allocations verified against the corresponding expense transactions. The debit date determines its period. A payment can cover multiple expenses and an expense can have multiple payments.
_Avoid_: Document total, bank settlement

**Expense Cash Out**:
The sum of verified Expense Payments recorded in visible cash and bank accounts for the period. Count each debit once, including instalments on older expenses. Bank settlement requires separate evidence.
_Avoid_: All company outflows, sum of expenses filtered by payment date

## Operational metrics

**Booked Sales Order Set**:
Sales Orders with transaction type `6`, a `trans_date` inside the inclusive
requested period, and status Open (`5`), Partially Shipped (`6`), or Closed
(`7`). Waiting Approval (`111`) and Rejected (`112`) are outside this KPI.
_Avoid_: All Sales Documents, Approved Revenue

**Order Count**:
The number of eligible Sales Orders booked in a period.
_Avoid_: Quantity, invoice count

**Net Booked Order Value**:
The before-tax value of eligible Sales Orders booked in a period and attributed to their assigned salesperson.
_Avoid_: Omset, recognized revenue, collected cash

**Gross Booked Order Value**:
The after-tax value of eligible Sales Orders booked in a period.
_Avoid_: Net Booked Order Value

**Open Order Backlog**:
The value of eligible Sales Orders that Kledo still identifies as unbilled.
_Avoid_: Receivable, overdue invoice

**Invoiced Sales Value**:
The value billed through Sales Invoices in a period.
_Avoid_: Booked Order Value, collected cash

**Collected Cash**:
The net value of type 17 Invoice Payments credited to visible cash and bank
accounts by ledger date. Count a receipt once, even when it reduces several
invoices. Gross allocations less withholding must match the net credit.
_Avoid_: Sales Order deposit, invoice settlement value, bank-confirmed receipts

**Customer Cash In**:
Collected Cash plus verified type 23 Sales Order deposits credited by ledger
date. Count each posting once. Applying an existing deposit to an invoice
does not generate another receipt.
_Avoid_: Revenue, transfers, total ledger credits, bank-confirmed receipts

**Outstanding Receivable**:
The unpaid Sales Invoice balance reported by Kledo as of an explicit date. A
company-wide answer is complete only after every customer page has been
consumed; each returned customer's invoice drill-down must also be complete.
_Avoid_: Invoice Amount, Booked Order Value, Collected Cash

**Receivable Project Reference**:
The operator-entered project or business context stored in the Sales Invoice
API `memo` field and normalized as `projectReference`.
_Avoid_: Invoice Number, Document Number

## Customer activity

**Dormancy Candidate**:
A customer that appears in Kledo's Income per Customer report during a bounded
historical eligibility period but does not appear during the following
inactivity period through the analysis date. This is a read-only signal for
human review and possible follow-up, not proof that the customer relationship
has ended.
_Avoid_: Churned Customer, Lost Customer

**Inactivity Cutoff**:
The latest date on which observed Income per Customer activity can still make a
customer a Dormancy Candidate. Activity after this date excludes the customer
from the candidate set.
_Avoid_: Last Purchase Date

**Historical Eligibility Period**:
The bounded period before the Inactivity Cutoff used to establish that a
customer had prior observed income activity. Customers whose only activity
predates this period are outside the analysis rather than classified as
dormant.
_Avoid_: Customer Lifetime

## Product pricing

**Exact Product Identity**:
One active Kledo product selected for analysis. Product code or SKU is the
authoritative selector when a name search returns more than one product.
_Avoid_: First Search Result, Product Family

**Catalog Sale Price**:
The product's configured sale-price setting. It is not evidence that a sale
occurred at that price.
_Avoid_: Latest Sold Price, Period Average Sale Price

**Catalog Base Purchase Price**:
The product's configured base purchase-price setting. It is not evidence that a
purchase occurred at that price.
_Avoid_: Latest Purchased Price, Cost of Goods Sold

**Average Inventory Cost**:
Kledo's current average base cost for the product. It is an inventory valuation
fact, not the purchase price of one vendor invoice.
_Avoid_: Catalog Base Purchase Price, Latest Purchased Price

**Latest Sold Unit Price**:
The latest unit sale price returned by Kledo for the Exact Product Identity,
with the latest sale-transaction date when Kledo supplies it.
_Avoid_: Catalog Sale Price, Period Average Sale Price

**Latest Purchased Unit Price**:
The latest unit purchase price returned by Kledo for the Exact Product Identity.
Its date is exposed only when that price is corroborated by the newest Purchase
Invoice rows in the product transaction history.
_Avoid_: Catalog Base Purchase Price, Average Inventory Cost

**Period Product Profitability**:
Kledo's product sales, cost of goods sold, gross profit, and gross margin for an
explicit date range and calculation method. Gross margin is gross profit divided
by period sales, not the spread between two catalog settings.
_Avoid_: Catalog Margin, Lifetime Margin
