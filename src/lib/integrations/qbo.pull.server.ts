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
  skipped: { what: string; why: string }[];
};

export async function importFromQuickBooks(
  conn: Conn,
  qboInvoices: Json[],
  qboPayments: Json[],
): Promise<PullResult> {
  const realm = conn.external_account_id;
  const result: PullResult = { invoices_added: 0, payments_added: 0, skipped: [] };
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
  const knownPayments = new Set<string>();
  for (const r of linked.data ?? []) {
    if (r.local_type === "invoice") localInvoiceByQbo.set(String(r.qbo_id), r.local_id);
    else knownPayments.add(String(r.qbo_id));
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

  result.skipped = result.skipped.slice(0, 20);
  return result;
}
