import { createFileRoute, Link, useNavigate, useParams } from "@tanstack/react-router";
import { openStoredFile } from "@/lib/client-files";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  ArrowLeft,
  Plus,
  Trash2,
  Printer,
  Save,
  Paperclip,
  FileText,
  Mail,
  Send,
  Bell,
} from "lucide-react";
import { formatDate, formatDateTime, STATUS_COLORS } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { allowedKinds } from "@/lib/client-email-rules";
import { QboSyncBadge } from "@/components/qbo-sync-badge";

export const Route = createFileRoute("/_authed/accounts/$id")({ component: InvoiceDetail });

const METHODS = ["mpesa", "bank", "cash", "cheque", "card"];
const STATUS = ["draft", "sent", "partial", "paid", "overdue"];
const CREDIT_REASONS: Record<string, string> = {
  wrong_amount: "Wrong amount",
  wrong_client: "Wrong client",
  service_cancelled: "Service cancelled",
  duplicate: "Duplicate invoice",
  discount: "Discount / concession",
  other: "Other",
};

async function openReceipt(path: string) {
  await openStoredFile("payment-receipts", path, 300);
}

function money(n: any) {
  return (
    "KES " +
    Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

const TAX_CODES = ["Standard", "Exempt", "Zero-rated"];
const DEFAULT_ITEM_NAMES = ["Tax Advisory: Tax Advisory and Consultancy"];

// Net N days between issue and due date (0 or less = due on receipt).
function termsOf(issue?: string | null, due?: string | null) {
  if (!issue || !due) return "—";
  const d = Math.round((new Date(due).getTime() - new Date(issue).getTime()) / 86400000);
  return d <= 0 ? "Due on receipt" : `Net ${d}`;
}

function InvoiceDetail() {
  const { id } = useParams({ from: "/_authed/accounts/$id" });
  // Director/Admin have full rights. Everyone else can view their own invoice and
  // record payments on it, but not edit the invoice or see the client's whole balance.
  const { isAdmin, roles } = useAuth();
  const navigate = useNavigate();
  const canEmail = allowedKinds(roles).includes("receipt");
  const restricted = !(isAdmin || roles.includes("accountant"));
  const [inv, setInv] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [clientAll, setClientAll] = useState<any[]>([]);
  const [statement, setStatement] = useState<{
    billed: number;
    paid: number;
    balance: number;
  } | null>(null);

  const today = new Date().toISOString().slice(0, 10);
  const [newItem, setNewItem] = useState({
    item_name: "",
    description: "",
    service_date: "",
    tax_code: "Standard",
    quantity: 1,
    unit_price: 0,
  });
  const [itemNames, setItemNames] = useState<string[]>(DEFAULT_ITEM_NAMES);
  const [newPay, setNewPay] = useState({
    amount: 0,
    payment_date: today,
    method: "mpesa",
    reference: "",
    notes: "",
  });
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [credits, setCredits] = useState<any[]>([]);
  const [creditOpen, setCreditOpen] = useState(false);
  const [savingCredit, setSavingCredit] = useState(false);
  const [credit, setCredit] = useState({ amount: 0, reason_code: "wrong_amount", reason: "" });

  async function issueCredit(e: React.FormEvent) {
    e.preventDefault();
    if (!credit.reason.trim()) return toast.error("Say why this credit note is being issued");
    if (!(credit.amount > 0)) return toast.error("Enter the amount to credit");
    setSavingCredit(true);
    const { error } = await supabase.rpc("issue_credit_note" as any, {
      _invoice_id: id,
      _amount: credit.amount,
      _reason_code: credit.reason_code,
      _reason: credit.reason,
    });
    setSavingCredit(false);
    if (error) return toast.error(error.message);
    toast.success("Credit note issued");
    setCredit({ amount: 0, reason_code: "wrong_amount", reason: "" });
    setCreditOpen(false);
    load();
  }

  async function load() {
    const { data: i } = await supabase
      .from("invoices")
      .select("*, clients(id, company_name, kra_pin, email, phone)")
      .eq("id", id)
      .single();
    setInv(i);
    const [it, cr, py] = await Promise.all([
      supabase.from("invoice_items").select("*").eq("invoice_id", id).order("sort_order"),
      supabase
        .from("credit_notes" as any)
        .select("*")
        .eq("invoice_id", id)
        .order("created_at", { ascending: false }),
      supabase
        .from("payments")
        .select("*")
        .eq("invoice_id", id)
        .order("payment_date", { ascending: false }),
    ]);
    setItems(it.data ?? []);
    setPayments(py.data ?? []);
    setCredits(((cr as any).data as any[]) ?? []);
    // Client statement
    if (i?.client_id && !restricted) {
      const { data: all } = await supabase
        .from("invoices")
        .select("id, invoice_number, issue_date, due_date, total, amount_paid, credited, status")
        .eq("client_id", i.client_id)
        .order("issue_date", { ascending: false });
      setClientAll(all ?? []);
      const billed = (all ?? []).reduce((s, r) => s + Number(r.total || 0), 0);
      // Credit notes reduce what the client owes, so they are counted with what's settled.
      const paid = (all ?? []).reduce(
        (s, r: any) => s + Number(r.amount_paid || 0) + Number(r.credited || 0),
        0,
      );
      setStatement({ billed, paid, balance: billed - paid });
    }
  }
  useEffect(() => {
    load();
  }, [id]);
  // Suggestions for the Item field: names already used on other invoices.
  useEffect(() => {
    supabase
      .from("invoice_items" as any)
      .select("item_name")
      .not("item_name", "is", null)
      .limit(500)
      .then(({ data }) => {
        const used = ((data as any[]) ?? []).map((r) => r.item_name as string).filter(Boolean);
        setItemNames(Array.from(new Set([...DEFAULT_ITEM_NAMES, ...used])).sort());
      });
  }, []);

  async function addItem(e: React.FormEvent) {
    e.preventDefault();
    if (!newItem.description) return;
    const amount = Number(newItem.quantity) * Number(newItem.unit_price);
    const { error } = await supabase.from("invoice_items").insert({
      invoice_id: id,
      ...newItem,
      item_name: newItem.item_name || null,
      service_date: newItem.service_date || null,
      amount,
      sort_order: items.length,
    } as any);
    if (error) toast.error(error.message);
    else {
      setNewItem({
        item_name: "",
        description: "",
        service_date: "",
        tax_code: "Standard",
        quantity: 1,
        unit_price: 0,
      });
      load();
    }
  }
  async function delItem(iid: string) {
    await supabase.from("invoice_items").delete().eq("id", iid);
    load();
  }
  async function updItem(iid: string, patch: any) {
    if (restricted) return;
    if (patch.quantity != null || patch.unit_price != null) {
      const it = items.find((x) => x.id === iid);
      patch.amount =
        Number(patch.quantity ?? it.quantity) * Number(patch.unit_price ?? it.unit_price);
    }
    await supabase.from("invoice_items").update(patch).eq("id", iid);
    load();
  }

  async function addPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!newPay.amount) return toast.error("Enter amount");
    setUploading(true);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    let receipt_path: string | null = null;
    if (receiptFile) {
      const ext = receiptFile.name.split(".").pop() || "bin";
      const path = `${inv.client_id}/${id}/${Date.now()}.${ext}`;
      const up = await supabase.storage.from("payment-receipts").upload(path, receiptFile);
      if (up.error) {
        setUploading(false);
        return toast.error(up.error.message);
      }
      receipt_path = path;
    }
    const { error } = await supabase.from("payments").insert({
      invoice_id: id,
      client_id: inv.client_id,
      ...newPay,
      receipt_path,
      recorded_by: user?.id,
    });
    setUploading(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Payment recorded");
      setNewPay({ amount: 0, payment_date: today, method: "mpesa", reference: "", notes: "" });
      setReceiptFile(null);
      load();
    }
  }
  async function setPaymentReceipt(pid: string, file: File | null) {
    const p = payments.find((x) => x.id === pid);
    if (!p) return;
    let path: string | null = null;
    if (file) {
      const ext = file.name.split(".").pop() || "bin";
      path = `${inv.id}/${Date.now()}.${ext}`;
      const up = await supabase.storage.from("payment-receipts").upload(path, file);
      if (up.error) return toast.error(up.error.message);
    } else if (!confirm("Remove this receipt? You can attach the right one afterwards.")) return;
    const { data, error } = await supabase.from("payments").update({ receipt_path: path }).eq("id", pid).select("id");
    if (error || !data?.length) {
      if (path) await supabase.storage.from("payment-receipts").remove([path]);
      return toast.error(error?.message ?? "You cannot change this receipt.");
    }
    if (p.receipt_path) await supabase.storage.from("payment-receipts").remove([p.receipt_path]);
    toast.success(file ? "Receipt replaced" : "Receipt removed");
    load();
  }
  async function delPayment(pid: string) {
    if (!confirm("Delete this payment?")) return;
    const p = payments.find((x) => x.id === pid);
    if (p?.receipt_path) await supabase.storage.from("payment-receipts").remove([p.receipt_path]);
    await supabase.from("payments").delete().eq("id", pid);
    load();
  }

  async function updInv(patch: any) {
    const { error } = await supabase.from("invoices").update(patch).eq("id", id);
    if (error) toast.error(error.message);
    else load();
  }

  if (!inv) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;

  const balance = Number(inv.total || 0) - Number(inv.amount_paid || 0) - Number(inv.credited || 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link
          to="/accounts"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Back to invoices
        </Link>
        <div className="flex gap-2">
          {!restricted && inv.status === "draft" && (
            <button
              onClick={async () => {
                if (Number(inv.total || 0) <= 0)
                  return toast.error("Add at least one item before sending.");
                const { error } = await supabase
                  .from("invoices")
                  .update({ status: "sent" })
                  .eq("id", id);
                if (error) return toast.error(error.message);
                toast.success("Invoice marked as sent. It is going to QuickBooks.");
                if (canEmail && inv.client_id)
                  navigate({
                    to: "/clients/$id",
                    params: { id: inv.client_id },
                    search: { tab: "Messages", compose: "invoice", ref: inv.id },
                  });
                else load();
              }}
              className="inline-flex items-center gap-2 px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium"
            >
              <Send className="h-4 w-4" /> Send invoice
            </button>
          )}
          {canEmail &&
            inv.client_id &&
            inv.status !== "draft" &&
            Number(inv.total || 0) - Number(inv.amount_paid || 0) > 0.005 && (
              <Link
                to="/clients/$id"
                params={{ id: inv.client_id }}
                search={{ tab: "Messages", compose: "reminder", ref: inv.id }}
                className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm"
              >
                <Bell className="h-4 w-4" /> Send reminder
              </Link>
            )}
          {canEmail && inv.client_id && (
            <Link
              to="/clients/$id"
              params={{ id: inv.client_id }}
              search={{ tab: "Messages", compose: "invoice", ref: inv.id }}
              className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm"
            >
              <Mail className="h-4 w-4" /> Email invoice
            </Link>
          )}
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm"
          >
            <Printer className="h-4 w-4" /> Print / PDF
          </button>
        </div>
      </div>

      {/* At a glance */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4 print:hidden">
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          {[
            ["Total", money(inv.total), ""],
            ["Paid", money(inv.amount_paid), "text-emerald-700"],
            ...(Number(inv.credited) > 0
              ? [["Credited", money(inv.credited), "text-purple-700"]]
              : []),
            ["Balance due", money(balance), balance > 0 ? "text-amber-700" : "text-emerald-700"],
          ].map(([label, value, tone]) => (
            <div key={label}>
              <div className="text-xs text-muted-foreground">{label}</div>
              <div className={`text-lg font-bold ${tone}`}>{value}</div>
            </div>
          ))}
        </div>
        <a
          href="#payments"
          className="inline-flex items-center gap-2 px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium"
        >
          <Save className="h-4 w-4" /> Record payment
        </a>
      </div>

      {/* Printable invoice */}
      <div className="rounded-lg border bg-card p-6 print:border-0 print:shadow-none">
        <div className="flex items-start justify-between mb-6">
          <div className="flex items-start gap-3">
            <img src="/email-logo.png" alt="GK Nahashon & Company" className="h-14 w-auto" />
            <div>
              <div className="text-xl font-bold">G.K Nahashon & Company</div>
              <div className="text-xs text-muted-foreground">
                Certified Public Accountants, Auditors, Tax & Advisory
              </div>
              <div className="text-xs text-muted-foreground">Nairobi, Kenya</div>
            </div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-bold text-primary">INVOICE</div>
            <div className="text-sm font-mono">{inv.invoice_number}</div>
            <span
              className={`inline-block mt-1 px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[inv.status] ?? "bg-muted"}`}
            >
              {inv.status}
            </span>
            <div className="print:hidden">
              <QboSyncBadge invoiceId={inv.id} />
            </div>
            {inv.status === "paid" && inv.paid_at && (
              <div className="text-[11px] text-muted-foreground mt-1">
                Paid {formatDateTime(inv.paid_at)}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-6 text-sm mb-6">
          <div>
            <div className="text-xs uppercase text-muted-foreground mb-1">Bill To</div>
            <div className="font-semibold">{inv.clients?.company_name}</div>
            {inv.clients?.kra_pin && <div className="text-xs">KRA PIN: {inv.clients.kra_pin}</div>}
            {inv.clients?.email && <div className="text-xs">{inv.clients.email}</div>}
            {inv.clients?.phone && <div className="text-xs">{inv.clients.phone}</div>}
          </div>
          <div className="text-right space-y-1">
            <div>
              <span className="text-xs text-muted-foreground">Issue Date: </span>
              {formatDate(inv.issue_date)}
            </div>
            <div>
              <span className="text-xs text-muted-foreground">Due Date: </span>
              {formatDate(inv.due_date)}
            </div>
            <div>
              <span className="text-xs text-muted-foreground">Terms: </span>
              {termsOf(inv.issue_date, inv.due_date)}
            </div>
            {inv.location && (
              <div>
                <span className="text-xs text-muted-foreground">Location: </span>
                {inv.location}
              </div>
            )}
            <div>
              <span className="text-xs text-muted-foreground">Service: </span>
              {inv.service_line ?? "—"}
            </div>
          </div>
        </div>

        {/* Items */}
        <datalist id="invoice-item-names">
          {itemNames.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <div className="overflow-x-auto">
          <table className="w-full text-sm mb-4">
            <thead className="border-b">
              <tr className="text-xs uppercase text-muted-foreground">
                <th className="text-left py-2">Item / Description</th>
                <th className="text-left py-2 w-36">Service Date</th>
                <th className="text-right py-2 w-20">Qty</th>
                <th className="text-right py-2 w-28">Rate</th>
                <th className="text-right py-2 w-32">Amount</th>
                <th className="text-left py-2 pl-3 w-32">Tax</th>
                <th className="w-10 print:hidden" />
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-muted-foreground">
                    No line items yet.
                  </td>
                </tr>
              )}
              {items.map((it) => (
                <tr key={it.id} className="border-b align-top">
                  <td className="py-2">
                    <input
                      list="invoice-item-names"
                      placeholder="Item"
                      disabled={restricted}
                      defaultValue={it.item_name ?? ""}
                      onBlur={(e) =>
                        e.target.value !== (it.item_name ?? "") &&
                        updItem(it.id, { item_name: e.target.value || null })
                      }
                      className="w-full bg-transparent border-0 focus:outline-none focus:ring-1 focus:ring-ring rounded px-1 font-medium"
                    />
                    <input
                      placeholder="Description"
                      disabled={restricted}
                      defaultValue={it.description}
                      onBlur={(e) =>
                        e.target.value !== it.description &&
                        updItem(it.id, { description: e.target.value })
                      }
                      className="w-full bg-transparent border-0 focus:outline-none focus:ring-1 focus:ring-ring rounded px-1 text-xs text-muted-foreground"
                    />
                  </td>
                  <td className="py-2">
                    <input
                      type="date"
                      disabled={restricted}
                      defaultValue={it.service_date ?? ""}
                      onBlur={(e) =>
                        e.target.value !== (it.service_date ?? "") &&
                        updItem(it.id, { service_date: e.target.value || null })
                      }
                      className="w-32 bg-transparent border-0 focus:ring-1 rounded text-xs"
                    />
                  </td>
                  <td className="py-2 text-right">
                    <input
                      type="number"
                      step="0.01"
                      disabled={restricted}
                      defaultValue={it.quantity}
                      onBlur={(e) =>
                        Number(e.target.value) !== Number(it.quantity) &&
                        updItem(it.id, { quantity: Number(e.target.value) })
                      }
                      className="w-16 text-right bg-transparent border-0 focus:ring-1 rounded"
                    />
                  </td>
                  <td className="py-2 text-right">
                    <input
                      type="number"
                      step="0.01"
                      disabled={restricted}
                      defaultValue={it.unit_price}
                      onBlur={(e) =>
                        Number(e.target.value) !== Number(it.unit_price) &&
                        updItem(it.id, { unit_price: Number(e.target.value) })
                      }
                      className="w-24 text-right bg-transparent border-0 focus:ring-1 rounded"
                    />
                  </td>
                  <td className="py-2 text-right font-medium">{money(it.amount)}</td>
                  <td className="py-2 pl-3">
                    <select
                      disabled={restricted}
                      value={it.tax_code ?? "Standard"}
                      onChange={(e) => updItem(it.id, { tax_code: e.target.value })}
                      className="w-full bg-transparent border rounded text-xs h-7 print:border-0 print:appearance-none"
                    >
                      {TAX_CODES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <div className="text-[11px] text-muted-foreground mt-0.5">
                      {money(it.tax_amount)}
                    </div>
                  </td>
                  <td className="py-2 text-right print:hidden">
                    {!restricted && (
                      <button
                        onClick={() => delItem(it.id)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Add item (Director/Admin only) */}
        {!restricted && (
          <form
            onSubmit={addItem}
            className="grid grid-cols-2 sm:grid-cols-12 gap-2 mb-4 rounded-md border bg-muted/30 p-3 print:hidden"
          >
            <div className="col-span-2 sm:col-span-12 text-xs font-semibold uppercase text-muted-foreground">
              Add a line (date, quantity, rate, tax)
            </div>
            <input
              list="invoice-item-names"
              placeholder="Item (e.g. Tax Advisory: Tax Advisory and Consultancy)"
              value={newItem.item_name}
              onChange={(e) => setNewItem({ ...newItem, item_name: e.target.value })}
              className="col-span-2 sm:col-span-6 h-9 px-2 border rounded-md bg-background text-sm"
            />
            <input
              placeholder="Description (e.g. Monthly returns filing)"
              value={newItem.description}
              onChange={(e) => setNewItem({ ...newItem, description: e.target.value })}
              className="col-span-2 sm:col-span-6 h-9 px-2 border rounded-md bg-background text-sm"
            />
            <input
              type="date"
              title="Service date"
              value={newItem.service_date}
              onChange={(e) => setNewItem({ ...newItem, service_date: e.target.value })}
              className="col-span-1 sm:col-span-3 h-9 px-2 border rounded-md bg-background text-sm"
            />
            <input
              type="number"
              step="0.01"
              placeholder="Qty"
              value={newItem.quantity}
              onChange={(e) => setNewItem({ ...newItem, quantity: Number(e.target.value) })}
              className="col-span-1 sm:col-span-2 h-9 px-2 border rounded-md bg-background text-sm text-right"
            />
            <input
              type="number"
              step="0.01"
              placeholder="Rate"
              value={newItem.unit_price}
              onChange={(e) => setNewItem({ ...newItem, unit_price: Number(e.target.value) })}
              className="col-span-1 sm:col-span-2 h-9 px-2 border rounded-md bg-background text-sm text-right"
            />
            <select
              value={newItem.tax_code}
              onChange={(e) => setNewItem({ ...newItem, tax_code: e.target.value })}
              className="col-span-1 sm:col-span-2 h-9 px-2 border rounded-md bg-background text-sm"
            >
              {TAX_CODES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="col-span-1 sm:col-span-3 h-9 rounded-md bg-primary text-primary-foreground text-sm inline-flex items-center justify-center gap-1"
            >
              <Plus className="h-4 w-4" /> Add line
            </button>
          </form>
        )}

        {/* Totals */}
        <div className="flex justify-end">
          <div className="w-full max-w-xs space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Subtotal</span>
              <span>{money(inv.subtotal)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">VAT ({inv.vat_rate}%)</span>
              <span>{money(inv.vat_amount)}</span>
            </div>
            <div className="flex justify-between border-t pt-1 font-bold text-base">
              <span>Total</span>
              <span>{money(inv.total)}</span>
            </div>
            <div className="flex justify-between text-emerald-700">
              <span>Amount Paid</span>
              <span>{money(inv.amount_paid)}</span>
            </div>
            {Number(inv.credited) > 0 && (
              <div className="flex justify-between text-purple-700">
                <span>Credit notes</span>
                <span>-{money(inv.credited)}</span>
              </div>
            )}
            <div className="flex justify-between border-t pt-1 font-bold text-base">
              <span>Balance Due</span>
              <span className={balance > 0 ? "text-amber-700" : "text-emerald-700"}>
                {money(balance)}
              </span>
            </div>
          </div>
        </div>

        {inv.memo && (
          <div className="mt-4 text-xs text-muted-foreground border-t pt-3">
            <strong>Memo:</strong> {inv.memo}
          </div>
        )}
        {inv.notes && (
          <div className="mt-4 text-xs text-muted-foreground border-t pt-3">
            <strong>Notes:</strong> {inv.notes}
          </div>
        )}
      </div>

      {/* Payments */}
      <div id="payments" className="scroll-mt-20 rounded-lg border bg-card p-4 print:hidden">
        <h3 className="text-sm font-semibold mb-3">Payments</h3>
        <form onSubmit={addPayment} className="grid grid-cols-2 sm:grid-cols-12 gap-2 mb-4">
          <input
            type="number"
            step="0.01"
            placeholder="Amount"
            value={newPay.amount || ""}
            onChange={(e) => setNewPay({ ...newPay, amount: Number(e.target.value) })}
            className="col-span-1 sm:col-span-2 h-9 px-2 border rounded-md bg-background text-sm"
          />
          <input
            type="date"
            value={newPay.payment_date}
            onChange={(e) => setNewPay({ ...newPay, payment_date: e.target.value })}
            className="col-span-1 sm:col-span-2 h-9 px-2 border rounded-md bg-background text-sm"
          />
          <select
            value={newPay.method}
            onChange={(e) => setNewPay({ ...newPay, method: e.target.value })}
            className="col-span-1 sm:col-span-2 h-9 px-2 border rounded-md bg-background text-sm"
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <input
            placeholder="Reference (e.g. MPESA code)"
            value={newPay.reference}
            onChange={(e) => setNewPay({ ...newPay, reference: e.target.value })}
            className="col-span-1 sm:col-span-4 h-9 px-2 border rounded-md bg-background text-sm"
          />
          <input
            placeholder="Notes"
            value={newPay.notes}
            onChange={(e) => setNewPay({ ...newPay, notes: e.target.value })}
            className="col-span-1 sm:col-span-12 h-9 px-2 border rounded-md bg-background text-sm"
          />
          <button
            type="submit"
            disabled={uploading}
            className="col-span-1 sm:col-span-2 h-9 rounded-md bg-primary text-primary-foreground text-sm inline-flex items-center justify-center disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            <span className="ml-1">Save</span>
          </button>
          <div className="col-span-2 sm:col-span-12 flex items-center gap-2">
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer px-2 h-8 border rounded-md hover:bg-muted">
              <Paperclip className="h-3.5 w-3.5" />{" "}
              {receiptFile ? receiptFile.name : "Attach receipt (image/PDF)"}
              <input
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
              />
            </label>
            {receiptFile && (
              <button
                type="button"
                onClick={() => setReceiptFile(null)}
                className="text-xs text-muted-foreground hover:text-destructive"
              >
                Clear
              </button>
            )}
          </div>
        </form>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="text-left p-2">Date</th>
                <th className="text-left p-2">Method</th>
                <th className="text-left p-2">Reference</th>
                <th className="text-left p-2">Notes</th>
                <th className="text-left p-2">Receipt</th>
                <th className="text-right p-2">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payments.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-4 text-center text-muted-foreground">
                    No payments recorded.
                  </td>
                </tr>
              )}
              {payments.map((p) => (
                <tr key={p.id} className="border-t">
                  <td className="p-2">{formatDate(p.payment_date)}</td>
                  <td className="p-2 capitalize">{p.method}</td>
                  <td className="p-2 font-mono text-xs">{p.reference ?? "—"}</td>
                  <td className="p-2 text-xs">{p.notes ?? "—"}</td>
                  <td className="p-2">
                    {p.receipt_path ? (
                      <button
                        onClick={() => openReceipt(p.receipt_path)}
                        className="inline-flex items-center gap-1 text-primary text-xs hover:underline"
                      >
                        <FileText className="h-3.5 w-3.5" /> View
                      </button>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                    {!restricted && (
                      <span className="ml-2 inline-flex items-center gap-2 text-xs">
                        <label className="cursor-pointer text-primary hover:underline">
                          {p.receipt_path ? "Replace" : "Attach"}
                          <input
                            type="file"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (f) void setPaymentReceipt(p.id, f);
                            }}
                          />
                        </label>
                        {p.receipt_path && (
                          <button onClick={() => void setPaymentReceipt(p.id, null)} className="text-destructive hover:underline">
                            Remove
                          </button>
                        )}
                      </span>
                    )}
                  </td>
                  <td className="p-2 text-right font-medium text-emerald-700">{money(p.amount)}</td>
                  <td className="p-2 text-right whitespace-nowrap">
                    {canEmail && inv.client_id && (
                      <Link
                        to="/clients/$id"
                        params={{ id: inv.client_id }}
                        search={{ tab: "Messages", compose: "receipt", ref: p.id }}
                        className="mr-2 inline-flex items-center gap-1 rounded-md border px-2 h-7 text-xs hover:bg-muted"
                      >
                        <Mail className="h-3.5 w-3.5" /> Email receipt
                      </Link>
                    )}
                    {!restricted && (
                      <button
                        onClick={() => delPayment(p.id)}
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Credit notes: reduce or cancel this invoice, with the reason on record */}
      {inv.status !== "draft" && (
        <div id="credit-notes" className="scroll-mt-20 rounded-lg border bg-card p-4 print:hidden">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold">Credit notes</h3>
            {balance > 0 && (
              <button
                onClick={() => {
                  setCredit({ ...credit, amount: balance });
                  setCreditOpen((v) => !v);
                }}
                className="inline-flex items-center gap-2 px-3 h-8 rounded-md border text-sm"
              >
                <Plus className="h-4 w-4" /> Issue credit note
              </button>
            )}
          </div>
          {creditOpen && (
            <form onSubmit={issueCredit} className="grid grid-cols-1 sm:grid-cols-12 gap-2 mb-4">
              <input
                type="number"
                step="0.01"
                min="0"
                max={balance}
                placeholder="Amount to credit"
                value={credit.amount || ""}
                onChange={(e) => setCredit({ ...credit, amount: Number(e.target.value) })}
                className="sm:col-span-3 h-9 px-2 border rounded-md bg-background text-sm"
              />
              <select
                value={credit.reason_code}
                onChange={(e) => setCredit({ ...credit, reason_code: e.target.value })}
                className="sm:col-span-3 h-9 px-2 border rounded-md bg-background text-sm"
              >
                {Object.entries(CREDIT_REASONS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <input
                placeholder="Explain why (required)"
                value={credit.reason}
                onChange={(e) => setCredit({ ...credit, reason: e.target.value })}
                className="sm:col-span-4 h-9 px-2 border rounded-md bg-background text-sm"
              />
              <button
                disabled={savingCredit}
                className="sm:col-span-2 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
              >
                {savingCredit ? "Saving…" : "Issue"}
              </button>
              <p className="sm:col-span-12 text-xs text-muted-foreground">
                Up to the unpaid balance of {money(balance)}. A credit note can't be edited or
                deleted once issued. It goes to QuickBooks as a Credit Memo applied to this invoice.
              </p>
            </form>
          )}
          {credits.length === 0 ? (
            <p className="text-sm text-muted-foreground">No credit notes on this invoice.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left p-2">Number</th>
                    <th className="text-left p-2">Date</th>
                    <th className="text-left p-2">Reason</th>
                    <th className="text-right p-2">Amount</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {credits.map((c) => (
                    <tr key={c.id} className="border-t">
                      <td className="p-2 font-mono">{c.credit_number}</td>
                      <td className="p-2">{formatDate(c.issue_date)}</td>
                      <td className="p-2">
                        <span className="font-medium">
                          {CREDIT_REASONS[c.reason_code] ?? c.reason_code}
                        </span>
                        <span className="text-muted-foreground"> — {c.reason}</span>
                      </td>
                      <td className="p-2 text-right text-purple-700">-{money(c.amount)}</td>
                      <td className="p-2 text-right whitespace-nowrap">
                        {canEmail && inv.client_id && (
                          <Link
                            to="/clients/$id"
                            params={{ id: inv.client_id }}
                            search={{ tab: "Messages", compose: "credit_note", ref: c.id }}
                            className="inline-flex items-center gap-1 rounded-md border px-2 h-7 text-xs hover:bg-muted"
                          >
                            <Mail className="h-3.5 w-3.5" /> Email credit note
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Controls: status, dates, notes (Director/Admin only) */}
      {!restricted && (
        <details className="rounded-lg border bg-card p-4 print:hidden">
          <summary className="cursor-pointer text-sm font-semibold">Invoice settings</summary>
          <div className="mt-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <div>
                <label className="text-xs font-medium">Status</label>
                <select
                  value={inv.status}
                  onChange={(e) => updInv({ status: e.target.value })}
                  className="w-full h-9 px-2 border rounded-md bg-background"
                >
                  {STATUS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium">Due Date</label>
                <input
                  type="date"
                  defaultValue={inv.due_date}
                  onBlur={(e) =>
                    e.target.value !== inv.due_date && updInv({ due_date: e.target.value })
                  }
                  className="w-full h-9 px-2 border rounded-md bg-background"
                />
              </div>
              <div>
                <label className="text-xs font-medium">VAT %</label>
                <input
                  type="number"
                  step="0.01"
                  defaultValue={inv.vat_rate}
                  onBlur={(e) =>
                    Number(e.target.value) !== Number(inv.vat_rate) &&
                    updInv({ vat_rate: Number(e.target.value) })
                  }
                  className="w-full h-9 px-2 border rounded-md bg-background"
                />
              </div>
              <div>
                <label className="text-xs font-medium">Service Line</label>
                <input
                  defaultValue={inv.service_line ?? ""}
                  onBlur={(e) =>
                    e.target.value !== inv.service_line && updInv({ service_line: e.target.value })
                  }
                  className="w-full h-9 px-2 border rounded-md bg-background"
                />
              </div>
            </div>
            <div className="grid md:grid-cols-2 gap-3 mt-3 text-sm">
              <div>
                <label className="text-xs font-medium">Location</label>
                <input
                  defaultValue={inv.location ?? ""}
                  onBlur={(e) =>
                    e.target.value !== (inv.location ?? "") &&
                    updInv({ location: e.target.value || null })
                  }
                  className="w-full h-9 px-2 border rounded-md bg-background"
                />
              </div>
              <div>
                <label className="text-xs font-medium">Memo</label>
                <input
                  defaultValue={inv.memo ?? ""}
                  onBlur={(e) =>
                    e.target.value !== (inv.memo ?? "") && updInv({ memo: e.target.value || null })
                  }
                  className="w-full h-9 px-2 border rounded-md bg-background"
                />
              </div>
            </div>
            <div className="mt-3">
              <label className="text-xs font-medium">Notes</label>
              <textarea
                defaultValue={inv.notes ?? ""}
                onBlur={(e) =>
                  e.target.value !== (inv.notes ?? "") && updInv({ notes: e.target.value })
                }
                rows={2}
                className="w-full px-2 py-1 border rounded-md bg-background text-sm"
              />
            </div>
          </div>
        </details>
      )}

      {/* Client statement */}
      {!restricted && statement && (
        <details className="rounded-lg border bg-card p-4 print:hidden">
          <summary className="cursor-pointer text-sm font-semibold">
            Client statement: {inv.clients?.company_name} ({clientAll.length} invoices)
          </summary>
          <div className="mt-3 overflow-x-auto">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3 text-sm">
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">Total Billed</div>
                <div className="font-bold">{money(statement.billed)}</div>
              </div>
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">Total Paid</div>
                <div className="font-bold text-emerald-700">{money(statement.paid)}</div>
              </div>
              <div className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">Outstanding Balance</div>
                <div
                  className={`font-bold ${statement.balance > 0 ? "text-amber-700" : "text-emerald-700"}`}
                >
                  {money(statement.balance)}
                </div>
              </div>
            </div>
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="text-left p-2">Invoice #</th>
                  <th className="text-left p-2">Issued</th>
                  <th className="text-left p-2">Due</th>
                  <th className="text-right p-2">Total</th>
                  <th className="text-right p-2">Paid</th>
                  <th className="text-right p-2">Balance</th>
                  <th className="text-left p-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {clientAll.map((r) => {
                  const bal = Number(r.total) - Number(r.amount_paid) - Number((r as any).credited || 0);
                  return (
                    <tr key={r.id} className="border-t">
                      <td className="p-2">
                        <Link
                          to="/accounts/$id"
                          params={{ id: r.id }}
                          className="text-primary font-medium"
                        >
                          {r.invoice_number}
                        </Link>
                      </td>
                      <td className="p-2">{formatDate(r.issue_date)}</td>
                      <td className="p-2">{formatDate(r.due_date)}</td>
                      <td className="p-2 text-right">{money(r.total)}</td>
                      <td className="p-2 text-right text-emerald-700">{money(r.amount_paid)}</td>
                      <td className={`p-2 text-right ${bal > 0 ? "text-amber-700" : ""}`}>
                        {money(bal)}
                      </td>
                      <td className="p-2">
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs ${STATUS_COLORS[r.status] ?? "bg-muted"}`}
                        >
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
