# QuickBooks integration (firm company)

Njia Smart connects to **one** QuickBooks Online company (G.K. Nahashon & Company).

**Njia Smart is the main system, and the two stay in step both ways.** Invoices and payments
raised in Njia Smart are pushed to QuickBooks. Payments, and invoices, entered directly in
QuickBooks are brought back into Njia Smart (see "Pull" below). New invoices default to 0% VAT and
"Due on receipt" in both.

## Push (Njia Smart → QuickBooks)

- Database triggers on `invoices`, `invoice_items` and `payments` add rows to `qbo_sync_queue`
  (one row per record, `pending`). Drafts are never pushed.
- `pushPendingToQbo()` (`src/lib/integrations/qbo.push.server.ts`) sends them. It runs:
  automatically from the browser of anyone with Accounts access while the system is open
  (`useQboAutoPush`, within seconds of a change, and every 10 minutes), and from **Sync now**.
- Clients become QuickBooks customers (matched by display name, else created; linked in
  `qbo_customer_links`). Invoice lines use a Service item named after the line's item name or
  service line (created on first use, posting to the "Services" income account). VAT is a separate
  line on the item "VAT (Output)", posting to the liability account "VAT Output Payable".
- Payments are linked to their invoice; a payment waits until its invoice is in QuickBooks.
- Edits update the QuickBooks record; deletions delete it (payments before invoices).
- Failures are retried automatically up to 5 times, then shown on the QuickBooks page.
- `realm_id` records which company a record went to: connecting a different company (trial →
  live) and pressing **Send all again** pushes everything to the new company without duplicates
  in either.
- In QuickBooks, turn on **Custom transaction numbers** (Settings → Sales) so invoice numbers
  match Njia Smart.

## Pull (QuickBooks → Njia Smart)

`importFromQuickBooks()` (`qbo.pull.server.ts`) runs at the end of every refresh (the **Refresh**
button, and automatically at most every ~4 minutes from any open browser via `syncQboNow`).

- A **payment** entered in QuickBooks and applied to one invoice that exists in both places is
  recorded on the Njia Smart invoice, which then shows the new paid amount and status.
  Payments covering several invoices, or not applied to an invoice, are not imported (listed after Refresh).
- An **invoice** entered in QuickBooks is created in Njia Smart (0% VAT) when its customer matches a
  client: by existing link, by name, or by the KRA PIN in the customer's notes. It is kept only if
  its total equals QuickBooks' total.
- Records already in both places (same invoice number, or already linked) are never changed or
  duplicated. Nothing is deleted or voided by the pull.
- Imported records are marked as already in QuickBooks (`app.qbo_import`, set inside
  `qbo_import_payment` / `qbo_import_invoice`), so the push job does not send them back.
- Migration `20261207100000_qbo_two_way_and_defaults` must be applied first.

## Where it lives

Accounts → **QuickBooks** (`/accounts/quickbooks`).

- Connect / reconnect / disconnect: director or admin only.
- View and "Refresh from QuickBooks": director, admin, or roles with full Accounts access.

## How matching works

A QuickBooks invoice matches a Njia Smart invoice when QuickBooks `DocNumber` equals the Njia Smart
`invoice_number` (trimmed, case-insensitive). Each row shows one of:
matched, amount differs, paid status differs (QuickBooks paid = total − balance), or not in Njia Smart.
Non-draft Njia Smart invoices missing from QuickBooks are listed separately.
Comparisons are computed when the page loads; nothing is stored.

## Environment variables (Vercel)

`QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI`
(`https://gk-nahashon.vercel.app/api/integrations/qbo/callback`, must match the Intuit app exactly,
no trailing slash) and `QBO_ENVIRONMENT` = `sandbox` or `production`.

## Going live

1. Test with Intuit sandbox keys and `QBO_ENVIRONMENT=sandbox`.
2. Add Intuit **production** keys, set `QBO_ENVIRONMENT=production`, redeploy.
3. Connect again (sandbox and production connections are kept separate).

## Data and security

Tokens are kept in Supabase Vault. Tables `qbo_invoices` and `qbo_payments` are server-only
(RLS on, no browser access). Disconnecting revokes the tokens and deletes the mirrored rows.

## Supplier bills and credit notes

- **Push (Njia Smart → QuickBooks):** `supplier_bills` → Bill, `supplier_bill_payments` → Bill Payment,
  `credit_notes` → Credit Memo plus a zero-value Payment that applies it to the invoice. Queue types:
  `bill`, `bill_payment`, `credit_note` (`extra_qbo_id` holds the applying Payment id).
- **Pull (QuickBooks → Njia Smart):** `importFromQuickBooks` reads Bills, Bill Payments and Payments that
  apply a Credit Memo to one invoice, through `qbo_import_bill`, `qbo_import_bill_payment` and
  `qbo_import_credit_note`. They set `app.qbo_import` so the push triggers don't send them back.
  Records pushed from Njia Smart carry "Njia Smart bill/credit note …" markers and are skipped.
- QuickBooks ids repeat across record kinds, so links are kept per `local_type`.
- A credit larger than the invoice's unpaid balance is not imported (listed as skipped).
- Not synced: edits and deletions of existing bills/credits in either system.
