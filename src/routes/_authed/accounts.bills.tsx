import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Plus, Wallet, AlertCircle, Clock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { formatDate, STATUS_COLORS } from "@/lib/format";

export const Route = createFileRoute("/_authed/accounts/bills")({ component: BillsPage });

const db = supabase as any;
const METHODS = ["bank", "mpesa", "cash", "cheque", "card"];
// These match accounts in the QuickBooks chart of accounts, so a bill lands on the right one.
const CATEGORIES = [
  "Rent or lease payments",
  "Legal and professional fees",
  "Dues and subscriptions",
  "Office expenses",
  "Stationery and printing",
  "Supplies",
  "Repairs and Maintenance",
  "Insurance - General",
  "Other general and administrative expenses",
];

const money = (n: any) =>
  "KES " +
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Filter = "due" | "overdue" | "paid" | "all";
const today = () => new Date().toISOString().slice(0, 10);
const daysUntil = (d: string) => Math.round((Date.parse(d) - Date.parse(today())) / 86400000);

function BillsPage() {
  const { isAdmin, roles } = useAuth();
  const canUse = isAdmin || roles.includes("accountant");
  const [bills, setBills] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [filter, setFilter] = useState<Filter>("due");
  const [q, setQ] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [payFor, setPayFor] = useState<string | null>(null);
  const [pending, setPending] = useState<any[]>([]);
  const [rejectFor, setRejectFor] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [pay, setPay] = useState({ amount: 0, payment_date: today(), method: "bank", reference: "" });
  const [form, setForm] = useState({
    supplier_id: "",
    new_supplier: "",
    new_pin: "",
    supplier_ref: "",
    bill_date: today(),
    due_date: today(),
    category: "Other general and administrative expenses",
    description: "",
    amount: 0,
  });

  async function load() {
    const [b, s, pp] = await Promise.all([
      db
        .from("supplier_bills")
        .select("*, suppliers(name)")
        .order("due_date", { ascending: true }),
      db.from("suppliers").select("id, name").order("name"),
      db
        .from("supplier_bill_payments")
        .select("*, supplier_bills(bill_number, suppliers(name))")
        .eq("status", "pending")
        .order("created_at"),
    ]);
    setPending(pp.data ?? []);
    if (b.error) toast.error(b.error.message);
    setBills(b.data ?? []);
    setSuppliers(s.data ?? []);
  }
  useEffect(() => {
    if (canUse) load();
  }, [canUse]);

  const owing = (b: any) => Number(b.amount) - Number(b.amount_paid);
  const requested = (b: any) =>
    pending.filter((p) => p.bill_id === b.id).reduce((s, p) => s + Number(p.amount), 0);
  const available = (b: any) => owing(b) - requested(b);
  const isOverdue = (b: any) => b.status !== "paid" && daysUntil(b.due_date) < 0;

  const kpi = useMemo(() => {
    const open = bills.filter((b) => b.status !== "paid");
    return {
      owed: open.reduce((s, b) => s + owing(b), 0),
      overdue: open.filter(isOverdue).reduce((s, b) => s + owing(b), 0),
      week: open
        .filter((b) => !isOverdue(b) && daysUntil(b.due_date) <= 7)
        .reduce((s, b) => s + owing(b), 0),
    };
  }, [bills]);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return bills.filter((b) => {
      if (filter === "due" && b.status === "paid") return false;
      if (filter === "overdue" && !isOverdue(b)) return false;
      if (filter === "paid" && b.status !== "paid") return false;
      if (!term) return true;
      return [b.suppliers?.name, b.bill_number, b.supplier_ref, b.description]
        .filter(Boolean)
        .some((v: string) => v.toLowerCase().includes(term));
    });
  }, [bills, filter, q]);

  async function createBill(e: React.FormEvent) {
    e.preventDefault();
    if (!(form.amount > 0)) return toast.error("Enter the bill amount");
    setSaving(true);
    try {
      let supplierId = form.supplier_id;
      if (!supplierId) {
        const name = form.new_supplier.trim();
        if (!name) throw new Error("Choose a supplier or type a new one");
        const existing = suppliers.find((s) => s.name.trim().toLowerCase() === name.toLowerCase());
        if (existing) supplierId = existing.id;
        else {
          const { data, error } = await db
            .from("suppliers")
            .insert({ name, kra_pin: form.new_pin.trim() || null })
            .select("id")
            .single();
          if (error) throw error;
          supplierId = data.id;
        }
      }
      const { error } = await db.from("supplier_bills").insert({
        supplier_id: supplierId,
        supplier_ref: form.supplier_ref.trim() || null,
        bill_date: form.bill_date,
        due_date: form.due_date,
        category: form.category,
        description: form.description.trim() || null,
        amount: form.amount,
      });
      if (error) throw error;
      toast.success("Bill recorded");
      setForm({ ...form, supplier_id: "", new_supplier: "", new_pin: "", supplier_ref: "", description: "", amount: 0 });
      setNewOpen(false);
      load();
    } catch (err: any) {
      toast.error(err.message ?? "Could not save the bill");
    } finally {
      setSaving(false);
    }
  }

  async function markPaid(e: React.FormEvent, bill: any) {
    e.preventDefault();
    if (!(pay.amount > 0)) return toast.error("Enter the amount paid");
    setSaving(true);
    const { error } = await db.from("supplier_bill_payments").insert({
      bill_id: bill.id,
      amount: pay.amount,
      payment_date: pay.payment_date,
      method: pay.method,
      reference: pay.reference.trim() || null,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Payment sent for approval");
    setPayFor(null);
    load();
  }

  async function decide(p: any, approve: boolean) {
    if (!approve && !rejectReason.trim()) return toast.error("Give a reason for rejecting");
    const { error } = await db
      .from("supplier_bill_payments")
      .update(approve ? { status: "approved" } : { status: "rejected", reject_reason: rejectReason.trim() })
      .eq("id", p.id);
    if (error) return toast.error(error.message);
    toast.success(approve ? "Payment approved" : "Payment rejected");
    setRejectFor(null);
    setRejectReason("");
    load();
  }

  if (!canUse)
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Supplier bills are available to Directors, Admins and Accountants.
      </div>
    );

  const input = "h-9 px-2 border rounded-md bg-background text-sm";
  const label = (b: any) =>
    b.status === "paid"
      ? "paid"
      : isOverdue(b)
        ? "overdue"
        : b.status === "partial"
          ? "partial"
          : "open";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to="/accounts"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" /> Back to invoices
          </Link>
          <h1 className="text-2xl font-bold">Supplier bills</h1>
          <p className="text-sm text-muted-foreground">
            What the firm owes. Each bill and payment goes to QuickBooks as a Bill and a Bill Payment.
          </p>
        </div>
        <button
          onClick={() => setNewOpen((v) => !v)}
          className="inline-flex items-center gap-2 px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium"
        >
          <Plus className="h-4 w-4" /> New bill
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          ["Total owed", kpi.owed, <Wallet key="a" className="h-4 w-4" />, "text-foreground"],
          ["Overdue", kpi.overdue, <AlertCircle key="b" className="h-4 w-4" />, "text-red-700"],
          ["Due in 7 days", kpi.week, <Clock key="c" className="h-4 w-4" />, "text-amber-700"],
        ].map(([t, v, icon, tone]: any) => (
          <div key={t} className="rounded-lg border bg-card p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              {icon} {t}
            </div>
            <div className={`text-xl font-bold ${tone}`}>{money(v)}</div>
          </div>
        ))}
      </div>

      {pending.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/20 p-4 space-y-2">
          <div className="text-sm font-semibold">
            Payments awaiting approval ({pending.length} · KES {money(pending.reduce((s, p) => s + Number(p.amount), 0))})
          </div>
          {pending.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center gap-3 text-sm border-t pt-2">
              <div className="flex-1 min-w-48">
                <span className="font-mono">{p.supplier_bills?.bill_number}</span> ·{" "}
                {p.supplier_bills?.suppliers?.name}
                <div className="text-xs text-muted-foreground">
                  {formatDate(p.payment_date)} · {p.method}
                  {p.reference ? ` · ${p.reference}` : ""}
                </div>
              </div>
              <div className="font-medium">KES {money(p.amount)}</div>
              {!isAdmin ? (
                <span className="text-xs text-muted-foreground">Waiting for a director or admin</span>
              ) : rejectFor === p.id ? (
                <div className="flex items-center gap-2">
                  <input
                    autoFocus
                    placeholder="Reason"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    className={`w-48 ${input}`}
                  />
                  <button onClick={() => decide(p, false)} className="px-3 h-8 rounded-md bg-red-600 text-white text-sm">
                    Reject
                  </button>
                  <button onClick={() => setRejectFor(null)} className="px-2 h-8 text-sm text-muted-foreground">
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button onClick={() => decide(p, true)} className="px-3 h-8 rounded-md bg-primary text-primary-foreground text-sm">
                    Approve
                  </button>
                  <button onClick={() => { setRejectFor(p.id); setRejectReason(""); }} className="px-3 h-8 rounded-md border text-sm">
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {newOpen && (
        <form onSubmit={createBill} className="rounded-lg border bg-card p-4 grid grid-cols-1 sm:grid-cols-12 gap-2">
          <select
            value={form.supplier_id}
            onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}
            className={`sm:col-span-4 ${input}`}
          >
            <option value="">New supplier…</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {!form.supplier_id && (
            <>
              <input
                placeholder="Supplier name"
                value={form.new_supplier}
                onChange={(e) => setForm({ ...form, new_supplier: e.target.value })}
                className={`sm:col-span-5 ${input}`}
              />
              <input
                placeholder="KRA PIN (optional)"
                value={form.new_pin}
                onChange={(e) => setForm({ ...form, new_pin: e.target.value })}
                className={`sm:col-span-3 ${input}`}
              />
            </>
          )}
          <input
            placeholder="Supplier's invoice no."
            value={form.supplier_ref}
            onChange={(e) => setForm({ ...form, supplier_ref: e.target.value })}
            className={`sm:col-span-3 ${input}`}
          />
          <label className="sm:col-span-2 text-xs text-muted-foreground">
            Bill date
            <input
              type="date"
              value={form.bill_date}
              onChange={(e) => setForm({ ...form, bill_date: e.target.value })}
              className={`w-full ${input}`}
            />
          </label>
          <label className="sm:col-span-2 text-xs text-muted-foreground">
            Due date
            <input
              type="date"
              value={form.due_date}
              onChange={(e) => setForm({ ...form, due_date: e.target.value })}
              className={`w-full ${input}`}
            />
          </label>
          <select
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
            className={`sm:col-span-3 self-end ${input}`}
          >
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <input
            type="number"
            step="0.01"
            min="0"
            placeholder="Amount"
            value={form.amount || ""}
            onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })}
            className={`sm:col-span-2 self-end ${input}`}
          />
          <input
            placeholder="What is it for?"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            className={`sm:col-span-10 ${input}`}
          />
          <button
            disabled={saving}
            className="sm:col-span-2 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save bill"}
          </button>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(["due", "overdue", "paid", "all"] as Filter[]).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-3 h-8 rounded-full border text-sm capitalize ${filter === f ? "bg-primary text-primary-foreground" : ""}`}
          >
            {f === "due" ? "To pay" : f}
          </button>
        ))}
        <input
          placeholder="Search supplier, bill no…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className={`ml-auto w-56 ${input}`}
        />
      </div>

      <div className="rounded-lg border bg-card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="text-left p-2">Bill</th>
              <th className="text-left p-2">Supplier</th>
              <th className="text-left p-2">Due</th>
              <th className="text-right p-2">Amount</th>
              <th className="text-right p-2">Owing</th>
              <th className="text-left p-2">Status</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={7} className="p-6 text-center text-muted-foreground">
                  {bills.length === 0 ? "No bills yet. Use New bill to record one." : "Nothing here."}
                </td>
              </tr>
            )}
            {shown.map((b) => (
              <Fragment key={b.id}>
                <tr className="border-t">
                  <td className="p-2">
                    <div className="font-mono">{b.bill_number}</div>
                    {b.supplier_ref && (
                      <div className="text-xs text-muted-foreground">Ref {b.supplier_ref}</div>
                    )}
                  </td>
                  <td className="p-2">
                    <div>{b.suppliers?.name}</div>
                    {b.description && (
                      <div className="text-xs text-muted-foreground">{b.description}</div>
                    )}
                  </td>
                  <td className="p-2">
                    {formatDate(b.due_date)}
                    {b.status !== "paid" && (
                      <div className={`text-xs ${isOverdue(b) ? "text-red-700" : "text-muted-foreground"}`}>
                        {isOverdue(b)
                          ? `${-daysUntil(b.due_date)} days overdue`
                          : daysUntil(b.due_date) === 0
                            ? "due today"
                            : `in ${daysUntil(b.due_date)} days`}
                      </div>
                    )}
                  </td>
                  <td className="p-2 text-right">{money(b.amount)}</td>
                  <td className="p-2 text-right font-medium">{money(owing(b))}</td>
                  <td className="p-2">
                    <span className={`px-2 py-0.5 rounded-full text-xs ${STATUS_COLORS[label(b)] ?? "bg-muted"}`}>
                      {label(b)}
                    </span>
                  </td>
                  <td className="p-2 text-right">
                    {requested(b) > 0 && (
                      <div className="text-xs text-amber-700 mb-1">KES {money(requested(b))} awaiting approval</div>
                    )}
                    {b.status !== "paid" && available(b) > 0 && (
                      <button
                        onClick={() => {
                          setPayFor(payFor === b.id ? null : b.id);
                          setPay({ ...pay, amount: available(b), payment_date: today(), reference: "" });
                        }}
                        className="px-3 h-8 rounded-md border text-sm"
                      >
                        Request payment
                      </button>
                    )}
                  </td>
                </tr>
                {payFor === b.id && (
                  <tr className="border-t bg-muted/30">
                    <td colSpan={7} className="p-3">
                      <form onSubmit={(e) => markPaid(e, b)} className="flex flex-wrap items-end gap-2">
                        <label className="text-xs text-muted-foreground">
                          Amount
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max={available(b)}
                            value={pay.amount || ""}
                            onChange={(e) => setPay({ ...pay, amount: Number(e.target.value) })}
                            className={`block w-36 ${input}`}
                          />
                        </label>
                        <label className="text-xs text-muted-foreground">
                          Date
                          <input
                            type="date"
                            value={pay.payment_date}
                            onChange={(e) => setPay({ ...pay, payment_date: e.target.value })}
                            className={`block ${input}`}
                          />
                        </label>
                        <label className="text-xs text-muted-foreground">
                          Paid by
                          <select
                            value={pay.method}
                            onChange={(e) => setPay({ ...pay, method: e.target.value })}
                            className={`block ${input}`}
                          >
                            {METHODS.map((m) => (
                              <option key={m}>{m}</option>
                            ))}
                          </select>
                        </label>
                        <label className="text-xs text-muted-foreground">
                          Reference
                          <input
                            value={pay.reference}
                            onChange={(e) => setPay({ ...pay, reference: e.target.value })}
                            className={`block w-40 ${input}`}
                          />
                        </label>
                        <button
                          disabled={saving}
                          className="h-9 px-4 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
                        >
                          Send for approval
                        </button>
                      </form>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
