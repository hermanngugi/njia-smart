// Brings records created in QuickBooks into Njia Smart, so a payment (or invoice) entered on
// either side shows up on the other. Njia Smart stays the main system: records that already
// exist in both are never changed, and nothing is deleted. Imported records are marked as
// already in QuickBooks, so the push job doesn't send them back.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { request } from "@/lib/integrations/qbo.company.server";

const db = supabaseAdmin as any;
type Json = Record<string, any>;
type Conn = { id: string; external_account_id: string };

/** Safety cap per run; anything left is picked up on the next run. */
const MAX_CHANGES_PER_RUN = 200;
const NJIA_INVOICE_NOTE = /Njia Smart invoice [0-9a-f-]{36}/i;
const NJIA_PAYMENT_NOTE = /Njia Smart payment [0-9a-f-]{36}/i;
const NJIA_BILL_NOTE = /Njia Smart bill BILL-\d{4}-\d+ [0-9a-f-]{36}/i;
const NJIA_BILLPAY_NOTE = /Njia Smart bill payment [0-9a-f-]{36}/i;
const NJIA_CREDIT_NOTE = /Njia Smart credit note/i;

const norm = (v?: string | null) => (v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const money = (n: unknown) => Math.round(Number(n || 0) * 100) / 100;

async function fetchAll(table: string, columns: string) {
  const out: Json[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from(table)
      .select(columns)
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`Could not read ${table}.`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

function methodOf(name?: string | null) {
  const n = (name ?? "").toLowerCase();
  if (/m-?pesa/.test(n)) return "mpesa";
  if (/cash/.test(n)) return "cash";
  if (/che(que|ck)/.test(n)) return "cheque";
  if (/card|visa|master/.test(n)) return "card";
  return "bank";
}

export type PullResult = {
  invoices_added: number;
  payments_added: number;
  bills_added: number;
  bill_payments_added: number;
  credits_added: number;
  skipped: { what: string; why: string }[];
};

export async function importFromQuickBooks(
  conn: Conn,
  qboInvoices: Json[],
  qboPayments: Json[],
  qboBills: Json[] = [],
  qboBillPayments: Json[] = [],
): Promise<PullResult> {
  const realm = conn.external_account_id;
  const result: PullResult = {
    invoices_added: 0,
    payments_added: 0,
    bills_added: 0,
    bill_payments_added: 0,
    credits_added: 0,
    skipped: [],
  };
  const skip = (what: string, why: string) => result.skipped.push({ what, why });
  let changes = 0;

  // What is already linked between the two systems.
  const linked = await db
    .from("qbo_sync_queue")
    .select("local_type, local_id, qbo_id")
    .eq("realm_id", realm)
    .not("qbo_id", "is", null);
  if (linked.error) throw new Error("Could not read the QuickBooks links.");
  const localInvoiceByQbo = new Map<string, string>();
  // QuickBooks ids are only unique within one kind of record, so keep each kind apart.
  const knownPayments = new Set<string>();
  const knownCredits = new Set<string>();
  const knownBillPayments = new Set<string>();
  const localBillByQbo = new Map<string, string>();
  for (const r of linked.data ?? []) {
    const id = String(r.qbo_id);
    if (r.local_type === "invoice") localInvoiceByQbo.set(id, r.local_id);
    else if (r.local_type === "payment") knownPayments.add(id);
    else if (r.local_type === "credit_note") knownCredits.add(id);
    else if (r.local_type === "bill") localBillByQbo.set(id, r.local_id);
    else if (r.local_type === "bill_payment") knownBillPayments.add(id);
  }
  const localByNumber = new Map<string, string>();
  for (const i of await fetchAll("invoices", "id,invoice_number"))
    localByNumber.set(norm(i.invoice_number), i.id);

  // ---- Invoices raised in QuickBooks -------------------------------------------------
  type Clients = { byName: Map<string, string[]>; byPin: Map<string, string[]> };
  let clients: Clients | null = null;
  const links = new Map<string, string>(); // QuickBooks customer id -> client id
  const customerClient = new Map<string, string | null>();
  const loadClients = async () => {
    if (clients) return clients;
    const rows = await fetchAll("clients", "id,company_name,first_name,last_name,kra_pin");
    const c: Clients = { byName: new Map(), byPin: new Map() };
    const add = (m: Map<string, string[]>, k: string, id: string) => {
      if (k) m.set(k, [...(m.get(k) ?? []), id]);
    };
    for (const r of rows) {
      add(c.byName, norm(r.company_name), r.id);
      add(c.byName, norm([r.first_name, r.last_name].filter(Boolean).join(" ")), r.id);
      add(c.byPin, norm(r.kra_pin), r.id);
    }
    const l = await db
      .from("qbo_customer_links")
      .select("client_id, qbo_customer_id")
      .eq("realm_id", realm);
    for (const r of l.data ?? []) links.set(String(r.qbo_customer_id), r.client_id);
    return (clients = c);
  };
  async function clientFor(ref: Json | undefined): Promise<string | null> {
    const cid = String(ref?.value ?? "");
    if (!cid) return null;
    if (customerClient.has(cid)) return customerClient.get(cid)!;
    const c = await loadClients();
    let found: string | null = links.get(cid) ?? null;
    if (!found) {
      const byName = [...new Set(c.byName.get(norm(ref?.name)) ?? [])];
      if (byName.length === 1) found = byName[0];
      if (!found && byName.length === 0) {
        // Customers added to QuickBooks from the client list carry the KRA PIN in their notes.
        const cust = await request(
          conn,
          `customer/${encodeURIComponent(cid)}?minorversion=75`,
        ).catch(() => null);
        const pin = /KRA PIN:\s*([A-Z0-9]+)/i.exec(String(cust?.Customer?.Notes ?? ""))?.[1];
        const byPin = [...new Set(pin ? (c.byPin.get(norm(pin)) ?? []) : [])];
        if (byPin.length === 1) found = byPin[0];
      }
      if (found && !links.has(cid))
        await db
          .from("qbo_customer_links")
          .upsert({ client_id: found, realm_id: realm, qbo_customer_id: cid });
    }
    customerClient.set(cid, found);
    return found;
  }

  for (const i of qboInvoices) {
    const qboId = String(i.Id);
    if (localInvoiceByQbo.has(qboId)) continue;
    const number = String(i.DocNumber ?? "").trim();
    const existing = number ? localByNumber.get(norm(number)) : undefined;
    if (existing) {
      localInvoiceByQbo.set(qboId, existing); // same invoice number on both sides
      continue;
    }
    if (NJIA_INVOICE_NOTE.test(String(i.PrivateNote ?? ""))) continue; // sent from Njia Smart, still being linked
    if (money(i.TotalAmt) === 0) continue;
    if (changes >= MAX_CHANGES_PER_RUN) break;
    const label = `QuickBooks invoice ${number || qboId}`;
    if (!number) {
      skip(label, "it has no invoice number");
      continue;
    }
    const clientId = await clientFor(i.CustomerRef);
    if (!clientId) {
      skip(label, `no matching client in Njia Smart for "${i.CustomerRef?.name ?? "customer"}"`);
      continue;
    }
    const lines = ((i.Line ?? []) as Json[])
      .filter((l) => l.DetailType === "SalesItemLineDetail")
      .map((l) => {
        const d = l.SalesItemLineDetail ?? {};
        const amount = money(l.Amount);
        const qty = Number(d.Qty) || 1;
        return {
          item_name: d.ItemRef?.name ?? null,
          description: l.Description ?? null,
          service_date: d.ServiceDate ?? null,
          quantity: qty,
          unit_price: money(d.UnitPrice ?? amount / qty),
          amount,
        };
      });
    changes++;
    const { data, error } = await db.rpc("qbo_import_invoice", {
      _realm: realm,
      _qbo_id: qboId,
      _client_id: clientId,
      _number: number,
      _issue: i.TxnDate ?? null,
      _due: i.DueDate ?? null,
      _memo: i.CustomerMemo?.value ?? null,
      _total: money(i.TotalAmt),
      _lines: lines,
    });
    if (error) {
      skip(label, String(error.message ?? "could not be saved").slice(0, 160));
      continue;
    }
    if (data) {
      result.invoices_added++;
      localInvoiceByQbo.set(qboId, data);
      localByNumber.set(norm(number), data);
    }
  }

  // ---- Payments made in QuickBooks ---------------------------------------------------
  for (const p of qboPayments) {
    const payId = String(p.Id);
    if (knownPayments.has(payId) || NJIA_PAYMENT_NOTE.test(String(p.PrivateNote ?? ""))) continue;
    // A payment that applies a credit memo to an invoice is a credit note, handled below.
    const usesCredit = ((p.Line ?? []) as Json[]).some((l) =>
      ((l.LinkedTxn ?? []) as Json[]).some((t) => t.TxnType === "CreditMemo"),
    );
    if (usesCredit) continue;
    const applied = ((p.Line ?? []) as Json[]).flatMap((l) =>
      ((l.LinkedTxn ?? []) as Json[])
        .filter((t) => t.TxnType === "Invoice")
        .map((t) => ({ invoice: String(t.TxnId), amount: money(l.Amount) })),
    );
    if (applied.length === 0) continue; // not applied to an invoice yet
    const label = `QuickBooks payment ${p.PaymentRefNum || payId} (${p.CustomerRef?.name ?? "customer"})`;
    if (new Set(applied.map((a) => a.invoice)).size > 1) {
      skip(label, "it covers several invoices; record it in Njia Smart by hand");
      continue;
    }
    const amount = money(applied.reduce((s, a) => s + a.amount, 0));
    const invoiceId = localInvoiceByQbo.get(applied[0].invoice);
    if (!invoiceId) {
      skip(label, "its invoice is not in Njia Smart");
      continue;
    }
    if (changes >= MAX_CHANGES_PER_RUN) break;
    changes++;
    const { data, error } = await db.rpc("qbo_import_payment", {
      _invoice_id: invoiceId,
      _qbo_payment_id: payId,
      _realm: realm,
      _amount: amount,
      _date: p.TxnDate ?? null,
      _method: methodOf(p.PaymentMethodRef?.name),
      _reference: p.PaymentRefNum ?? null,
      _notes: "Recorded in QuickBooks",
    });
    if (error) skip(label, String(error.message ?? "could not be saved").slice(0, 160));
    else if (data) result.payments_added++;
  }

  // ---- Credit memos applied to invoices in QuickBooks --------------------------------
  for (const p of qboPayments) {
    const lines = (p.Line ?? []) as Json[];
    const memoLinks = lines.flatMap((l) =>
      ((l.LinkedTxn ?? []) as Json[]).filter((t) => t.TxnType === "CreditMemo").map((t) => String(t.TxnId)),
    );
    if (memoLinks.length === 0 || NJIA_CREDIT_NOTE.test(String(p.PrivateNote ?? ""))) continue;
    const invLines = lines.flatMap((l) =>
      ((l.LinkedTxn ?? []) as Json[])
        .filter((t) => t.TxnType === "Invoice")
        .map((t) => ({ invoice: String(t.TxnId), amount: money(l.Amount) })),
    );
    if (invLines.length !== 1 || memoLinks.length !== 1) {
      if (invLines.length > 0)
        skip(`QuickBooks credit applied on payment ${p.Id}`, "it covers several invoices or credits; record it by hand");
      continue;
    }
    const memoId = memoLinks[0];
    if (knownCredits.has(memoId)) continue;
    const invoiceId = localInvoiceByQbo.get(invLines[0].invoice);
    const label = `QuickBooks credit memo ${memoId}`;
    if (!invoiceId) {
      skip(label, "its invoice is not in Njia Smart");
      continue;
    }
    if (changes >= MAX_CHANGES_PER_RUN) break;
    const memo = await request(conn, `creditmemo/${encodeURIComponent(memoId)}?minorversion=75`)
      .then((r) => r.CreditMemo as Json)
      .catch(() => null);
    if (memo && NJIA_CREDIT_NOTE.test(String(memo.PrivateNote ?? ""))) continue; // pushed from Njia Smart
    changes++;
    const { data, error } = await db.rpc("qbo_import_credit_note", {
      _realm: realm,
      _qbo_memo_id: memoId,
      _invoice_id: invoiceId,
      _number: memo?.DocNumber ?? null,
      _date: memo?.TxnDate ?? p.TxnDate ?? null,
      _amount: invLines[0].amount,
      _reason: memo?.CustomerMemo?.value ?? memo?.PrivateNote ?? null,
    });
    if (error) skip(label, String(error.message ?? "could not be saved").slice(0, 160));
    else if (data) {
      result.credits_added++;
      knownCredits.add(memoId);
    }
  }

  // ---- Supplier bills entered in QuickBooks -------------------------------------------
  for (const b of qboBills) {
    const billId = String(b.Id);
    if (localBillByQbo.has(billId) || NJIA_BILL_NOTE.test(String(b.PrivateNote ?? ""))) continue;
    if (money(b.TotalAmt) <= 0) continue;
    if (changes >= MAX_CHANGES_PER_RUN) break;
    const label = `QuickBooks bill ${b.DocNumber || billId} (${b.VendorRef?.name ?? "vendor"})`;
    const line = ((b.Line ?? []) as Json[]).find((l) => l.DetailType === "AccountBasedExpenseLineDetail");
    changes++;
    const { data, error } = await db.rpc("qbo_import_bill", {
      _realm: realm,
      _qbo_id: billId,
      _supplier: b.VendorRef?.name ?? "",
      _ref: b.DocNumber ?? null,
      _bill_date: b.TxnDate ?? null,
      _due: b.DueDate ?? null,
      _amount: money(b.TotalAmt),
      _category: line?.AccountBasedExpenseLineDetail?.AccountRef?.name ?? null,
      _description: line?.Description ?? b.PrivateNote ?? null,
    });
    if (error) skip(label, String(error.message ?? "could not be saved").slice(0, 160));
    else if (data) {
      result.bills_added++;
      localBillByQbo.set(billId, data);
    }
  }

  // ---- Bill payments made in QuickBooks -----------------------------------------------
  for (const p of qboBillPayments) {
    const payId = String(p.Id);
    if (knownBillPayments.has(payId) || NJIA_BILLPAY_NOTE.test(String(p.PrivateNote ?? ""))) continue;
    const applied = ((p.Line ?? []) as Json[]).flatMap((l) =>
      ((l.LinkedTxn ?? []) as Json[])
        .filter((t) => t.TxnType === "Bill")
        .map((t) => ({ bill: String(t.TxnId), amount: money(l.Amount) })),
    );
    if (applied.length === 0) continue;
    const label = `QuickBooks bill payment ${p.DocNumber || payId} (${p.VendorRef?.name ?? "vendor"})`;
    if (new Set(applied.map((a) => a.bill)).size > 1) {
      skip(label, "it covers several bills; record it in Njia Smart by hand");
      continue;
    }
    const billLocal = localBillByQbo.get(applied[0].bill);
    if (!billLocal) {
      skip(label, "its bill is not in Njia Smart");
      continue;
    }
    if (changes >= MAX_CHANGES_PER_RUN) break;
    changes++;
    const bank = p.CheckPayment?.BankAccountRef?.name ?? p.CreditCardPayment?.CCAccountRef?.name;
    const { data, error } = await db.rpc("qbo_import_bill_payment", {
      _bill_id: billLocal,
      _qbo_id: payId,
      _realm: realm,
      _amount: money(applied.reduce((s, a) => s + a.amount, 0)),
      _date: p.TxnDate ?? null,
      _method: methodOf(bank),
      _reference: p.DocNumber ?? null,
    });
    if (error) skip(label, String(error.message ?? "could not be saved").slice(0, 160));
    else if (data) result.bill_payments_added++;
  }

  result.skipped = result.skipped.slice(0, 20);
  return result;
}
