import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, Paperclip, Plus, Trash2, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import { openStoredFile } from "@/lib/client-files";
import { useLiveRefresh } from "@/hooks/use-live-refresh";

const db = supabase as any;
const CATEGORIES = [
  "Office supplies",
  "Fuel & transport",
  "Airtime & internet",
  "Meals & refreshments",
  "Cleaning & maintenance",
  "Printing & stationery",
  "Utilities",
  "Rent",
  "Staff welfare",
  "Professional fees",
  "Other",
];
const PAID_FROM: Record<string, string> = {
  petty_cash: "Petty cash",
  bank: "Bank",
  mpesa: "M-Pesa",
  cash: "Cash",
};
const TONE: Record<string, string> = {
  pending: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  approved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  rejected: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  flagged: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
};
const money = (n: number) =>
  "KES " +
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Date().toISOString().slice(0, 10);

type View = "petty" | "expenses" | "review";
type Row = {
  kind: "topup" | "expense";
  id: string;
  date: string;
  amount: number;
  status: string;
  title: string;
  sub: string;
  paid_from?: string;
  receipt_path?: string | null;
  reject_reason?: string | null;
  flag_reason?: string | null;
  reviewed_at?: string | null;
  recorded_by: string;
  created_at: string;
};

export function PettyCashExpenses() {
  const { user, roles, isAdmin } = useAuth();
  const allowed = roles.some((r) =>
    ["director", "admin", "accountant", "accounts_assistant"].includes(r),
  );
  const [view, setView] = useState<View>("petty");
  const [topups, setTopups] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [form, setForm] = useState<null | "expense" | "topup">(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [month, setMonth] = useState(today().slice(0, 7));

  const load = useCallback(async () => {
    const [t, e, p] = await Promise.all([
      db.from("petty_cash_topups").select("*").order("topup_date", { ascending: false }).limit(500),
      db
        .from("office_expenses")
        .select("*")
        .order("expense_date", { ascending: false })
        .limit(1000),
      supabase.from("profiles").select("id, full_name"),
    ]);
    if (t.error) toast.error(t.error.message);
    if (e.error) toast.error(e.error.message);
    setTopups(t.data ?? []);
    setExpenses(e.data ?? []);
    setNames(Object.fromEntries((p.data ?? []).map((x: any) => [x.id, x.full_name ?? "Unknown"])));
  }, []);
  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);
  useLiveRefresh(["office_expenses", "petty_cash_topups"], load, { enabled: allowed });

  const sum = (a: any[], f: (x: any) => boolean) =>
    a.filter(f).reduce((s, x) => s + Number(x.amount || 0), 0);
  const pettyExp = expenses.filter((x) => x.paid_from === "petty_cash");
  // Entries count as soon as they are recorded; flagged ones still count (the money moved) but are called out.
  const counts = (x: any) => x.status === "approved" || x.status === "flagged";
  const balance = sum(topups, counts) - sum(pettyExp, counts);
  const unreviewed = (x: any) => x.status === "approved" && !x.reviewed_at;
  const unreviewedAmt = sum(pettyExp, unreviewed) + sum(topups, unreviewed);
  const flaggedAmt = sum(pettyExp, (x) => x.status === "flagged") + sum(topups, (x) => x.status === "flagged");
  const spentMonth = sum(pettyExp, (x) => counts(x) && String(x.expense_date).startsWith(month));

  const toRow = (kind: "topup" | "expense", x: any): Row =>
    kind === "topup"
      ? {
          kind,
          id: x.id,
          date: x.topup_date,
          amount: x.amount,
          status: x.status,
          title: "Top-up",
          sub: [x.source, x.notes].filter(Boolean).join(" · "),
          reject_reason: x.reject_reason,
          flag_reason: x.flag_reason,
          reviewed_at: x.reviewed_at,
          recorded_by: x.recorded_by,
          created_at: x.created_at,
        }
      : {
          kind,
          id: x.id,
          date: x.expense_date,
          amount: x.amount,
          status: x.status,
          title: x.description,
          sub: [x.category, x.supplier, x.reference].filter(Boolean).join(" · "),
          paid_from: x.paid_from,
          receipt_path: x.receipt_path,
          reject_reason: x.reject_reason,
          flag_reason: x.flag_reason,
          reviewed_at: x.reviewed_at,
          recorded_by: x.recorded_by,
          created_at: x.created_at,
        };

  const pettyRows = useMemo(
    () =>
      [...topups.map((x) => toRow("topup", x)), ...pettyExp.map((x) => toRow("expense", x))].sort(
        (a, b) =>
          a.date < b.date ? 1 : a.date > b.date ? -1 : a.created_at < b.created_at ? 1 : -1,
      ),
    [topups, expenses],
  );
  const expenseRows = useMemo(
    () =>
      expenses
        .filter(
          (x) =>
            (statusFilter === "all" || x.status === statusFilter) &&
            String(x.expense_date).startsWith(month),
        )
        .map((x) => toRow("expense", x)),
    [expenses, statusFilter, month],
  );
  // To review: flagged entries first, then everything recorded but not yet reviewed.
  const reviewRows = useMemo(
    () =>
      [
        ...topups.filter((x) => x.status === "flagged" || unreviewed(x)).map((x) => toRow("topup", x)),
        ...expenses.filter((x) => x.status === "flagged" || unreviewed(x)).map((x) => toRow("expense", x)),
      ].sort((a, b) =>
        a.status !== b.status ? (a.status === "flagged" ? -1 : 1) : a.created_at < b.created_at ? -1 : 1,
      ),
    [topups, expenses],
  );

  const tableOf = (r: Row) => (r.kind === "topup" ? "petty_cash_topups" : "office_expenses");
  async function flag(r: Row) {
    const reason = prompt("What looks suspicious about this entry?")?.trim() ?? "";
    if (!reason) return toast.error("Say what looks suspicious to flag it.");
    const { error } = await db.from(tableOf(r)).update({ status: "flagged", flag_reason: reason }).eq("id", r.id);
    if (error) toast.error(error.message);
    else {
      toast.success("Flagged");
      void load();
    }
  }
  async function clearFlag(r: Row) {
    const { error } = await db.from(tableOf(r)).update({ status: "approved" }).eq("id", r.id);
    if (error) toast.error(error.message);
    else {
      toast.success("Flag cleared");
      void load();
    }
  }
  async function reviewAll() {
    const todo = reviewRows.filter((r) => r.status === "approved");
    if (!todo.length) return;
    if (!confirm(`Mark ${todo.length} entr${todo.length === 1 ? "y" : "ies"} as reviewed? Flagged ones stay flagged.`)) return;
    const results = await Promise.all(
      (["topup", "expense"] as const).map((k) => {
        const ids = todo.filter((r) => r.kind === k).map((r) => r.id);
        return ids.length
          ? db.from(k === "topup" ? "petty_cash_topups" : "office_expenses").update({ status: "approved" }).in("id", ids)
          : Promise.resolve({ error: null });
      }),
    );
    const err = results.find((x: any) => x.error)?.error;
    if (err) toast.error(err.message);
    else {
      toast.success("Marked as reviewed");
      void load();
    }
  }
  async function setReceipt(r: Row, file: File | null) {
    if (r.kind !== "expense") return;
    let path: string | null = null;
    if (file) {
      const ext = file.name.split(".").pop() || "bin";
      path = `${user?.id ?? "x"}/${Date.now()}.${ext}`;
      const up = await supabase.storage.from("expense-receipts").upload(path, file);
      if (up.error) return toast.error(up.error.message);
    } else if (!confirm("Remove this receipt? You can attach the right one afterwards.")) return;
    const { data, error } = await db.from("office_expenses").update({ receipt_path: path }).eq("id", r.id).select("id");
    if (error || !data?.length) {
      if (path) await supabase.storage.from("expense-receipts").remove([path]);
      return toast.error(error?.message ?? "You cannot change this receipt.");
    }
    if (r.receipt_path) await supabase.storage.from("expense-receipts").remove([r.receipt_path]);
    toast.success(file ? "Receipt replaced" : "Receipt removed");
    void load();
  }
  async function remove(r: Row) {
    if (!confirm("Delete this pending entry?")) return;
    const { error } = await db
      .from(r.kind === "topup" ? "petty_cash_topups" : "office_expenses")
      .delete()
      .eq("id", r.id);
    if (error) toast.error(error.message);
    else void load();
  }

  if (!allowed)
    return (
      <div className="text-sm text-muted-foreground">
        Petty cash and expenses are for the accounts team and directors.
      </div>
    );

  const list = view === "petty" ? pettyRows : view === "expenses" ? expenseRows : reviewRows;
  const emptyText = view === "review" ? "Nothing to review." : "Nothing recorded yet.";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          The accounts team records each entry with a reason. A director reviews them and flags anything suspicious.
        </p>
        <div className="flex gap-2">
          {view !== "expenses" && (
            <button
              onClick={() => setForm("topup")}
              className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm font-medium"
            >
              <Plus className="h-4 w-4" /> Top up petty cash
            </button>
          )}
          <button
            onClick={() => setForm("expense")}
            className="inline-flex items-center gap-2 px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium"
          >
            <Plus className="h-4 w-4" />{" "}
            {view === "expenses" ? "Record expense" : "Record spending"}
          </button>
        </div>
      </div>

      <div className="inline-flex rounded-lg border bg-muted/40 p-1 text-sm" role="tablist">
        {(
          [
            ["petty", "Petty cash"],
            ["expenses", "Expenses"],
            ["review", `To review${reviewRows.length ? ` (${reviewRows.length})` : ""}`],
          ] as [View, string][]
        ).map(([v, label]) => (
          <button
            key={v}
            role="tab"
            aria-selected={view === v}
            onClick={() => setView(v)}
            className={`px-4 h-8 rounded-md font-medium ${view === v ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "petty" && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            ["Balance in the box", money(balance), balance < 0 ? "text-red-600" : ""],
            ["Spent this month", money(spentMonth), ""],
            ["Not yet reviewed", money(unreviewedAmt), ""],
            ["Flagged by a director", money(flaggedAmt), flaggedAmt > 0 ? "text-red-600" : ""],
          ].map(([label, value, tone]) => (
            <div key={label} className="rounded-lg border bg-card p-4">
              <div className={`text-lg font-semibold ${tone}`}>{value}</div>
              <div className="text-xs text-muted-foreground">{label}</div>
            </div>
          ))}
        </div>
      )}

      {view === "expenses" && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="h-9 px-2 rounded-md border bg-background text-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 px-2 rounded-md border bg-background text-sm"
          >
            <option value="all">All statuses</option>
            <option value="approved">Recorded</option>
            <option value="flagged">Flagged</option>
          </select>
          <span className="text-sm text-muted-foreground ml-auto">
            Total this month:{" "}
            <b>{money(sum(expenses, (x) => counts(x) && String(x.expense_date).startsWith(month)))}</b>
          </span>
        </div>
      )}

      {view === "review" && isAdmin && reviewRows.some((r) => r.status === "approved") && (
        <div className="flex justify-end">
          <button onClick={() => void reviewAll()} className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm font-medium">
            <Check className="h-4 w-4" /> Mark all as reviewed
          </button>
        </div>
      )}
      <div className="rounded-lg border bg-card divide-y">
        {list.length === 0 && (
          <div className="p-8 text-center text-sm text-muted-foreground">{emptyText}</div>
        )}
        {list.map((r) => (
          <div key={r.kind + r.id} className="p-3 flex flex-wrap items-center gap-3 text-sm">
            <div className="w-24 text-muted-foreground">{formatDate(r.date)}</div>
            <div className="flex-1 min-w-[200px]">
              <div className="font-medium">{r.title}</div>
              <div className="text-xs text-muted-foreground">
                {[
                  r.sub,
                  r.paid_from && view !== "petty" ? PAID_FROM[r.paid_from] : null,
                  `by ${names[r.recorded_by] ?? "…"}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              {r.status === "rejected" && r.reject_reason && (
                <div className="text-xs text-red-600">Rejected: {r.reject_reason}</div>
              )}
              {r.status === "flagged" && (
                <div className="text-xs text-red-600">Flagged: {r.flag_reason}</div>
              )}
            </div>
            {r.receipt_path && (
              <button
                onClick={() => openStoredFile("expense-receipts", r.receipt_path!, 300)}
                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
              >
                <Paperclip className="h-3.5 w-3.5" /> Receipt
              </button>
            )}
            {r.kind === "expense" && r.status === "pending" && (
              <span className="inline-flex items-center gap-2 text-xs">
                <label className="cursor-pointer text-primary hover:underline">
                  {r.receipt_path ? "Replace" : "Attach"}
                  <input
                    type="file"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void setReceipt(r, f);
                    }}
                  />
                </label>
                {r.receipt_path && (
                  <button onClick={() => void setReceipt(r, null)} className="text-destructive hover:underline">
                    Remove
                  </button>
                )}
              </span>
            )}
            <span className={`px-2 py-0.5 rounded-full text-xs ${r.status === "approved" && !r.reviewed_at ? "bg-muted text-muted-foreground" : TONE[r.status]}`}>{r.status === "approved" ? (r.reviewed_at ? "reviewed" : "recorded") : r.status}</span>
            <div
              className={`w-32 text-right font-medium ${r.kind === "topup" ? "text-emerald-700" : ""}`}
            >
              {r.kind === "topup" ? "+" : "−"} {money(r.amount)}
            </div>
            <div className="flex items-center gap-1 w-28 justify-end">
              {isAdmin && r.status === "approved" && (
                <button
                  title="Flag as suspicious"
                  onClick={() => void flag(r)}
                  className="px-2 h-8 inline-flex items-center rounded-md border text-xs text-red-700 hover:bg-red-50"
                >
                  Flag
                </button>
              )}
              {isAdmin && r.status === "flagged" && (
                <button
                  title="Clear the flag"
                  onClick={() => void clearFlag(r)}
                  className="px-2 h-8 inline-flex items-center rounded-md border text-xs hover:bg-muted"
                >
                  Clear flag
                </button>
              )}
              {r.status === "pending" && (isAdmin || r.recorded_by === user?.id) && (
                <button
                  title="Delete"
                  onClick={() => void remove(r)}
                  className="h-8 w-8 inline-flex items-center justify-center text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {form && (
        <EntryForm
          kind={form}
          defaultPaidFrom={view === "expenses" ? "bank" : "petty_cash"}
          userId={user?.id ?? ""}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            void load();
          }}
        />
      )}
    </div>
  );
}

function EntryForm({
  kind,
  defaultPaidFrom,
  userId,
  onClose,
  onSaved,
}: {
  kind: "expense" | "topup";
  defaultPaidFrom: string;
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState<any>({
    date: today(),
    amount: "",
    category: CATEGORIES[0],
    supplier: "",
    description: "",
    paid_from: defaultPaidFrom,
    reference: "",
    source: "",
    notes: "",
  });
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(f.amount);
    if (!(amount > 0)) return toast.error("Enter an amount greater than zero.");
    if (kind === "expense" && !f.description.trim()) return toast.error("Say what it was for.");
    if (kind === "topup" && !f.notes.trim()) return toast.error("Give a reason for the top-up.");
    setSaving(true);
    let error: any;
    if (kind === "topup") {
      ({ error } = await db.from("petty_cash_topups").insert({
        topup_date: f.date,
        amount,
        source: f.source.trim() || null,
        notes: f.notes.trim(),
        recorded_by: userId,
      }));
    } else {
      let receipt_path: string | null = null;
      if (file) {
        const ext = file.name.split(".").pop() || "bin";
        const path = `${userId}/${Date.now()}.${ext}`;
        const up = await supabase.storage.from("expense-receipts").upload(path, file);
        if (up.error) {
          setSaving(false);
          return toast.error(up.error.message);
        }
        receipt_path = path;
      }
      ({ error } = await db.from("office_expenses").insert({
        expense_date: f.date,
        amount,
        category: f.category,
        supplier: f.supplier.trim() || null,
        description: f.description.trim(),
        paid_from: f.paid_from,
        reference: f.reference.trim() || null,
        receipt_path,
        recorded_by: userId,
      }));
    }
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Recorded. A director will review it.");
    onSaved();
  }

  const input = "w-full h-9 px-2 border rounded-md bg-background text-sm";
  return (
    <div
      className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={save}
        className="bg-background rounded-lg shadow-xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-auto"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">
            {kind === "topup" ? "Top up petty cash" : "Record spending"}
          </h2>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-medium">Date</label>
            <input
              type="date"
              value={f.date}
              onChange={(e) => set("date", e.target.value)}
              className={input}
            />
          </div>
          <div>
            <label className="text-xs font-medium">Amount (KES) *</label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={f.amount}
              onChange={(e) => set("amount", e.target.value)}
              className={`${input} text-right`}
            />
          </div>
        </div>
        {kind === "topup" ? (
          <>
            <div>
              <label className="text-xs font-medium">Where the money came from</label>
              <input
                value={f.source}
                onChange={(e) => set("source", e.target.value)}
                placeholder="e.g. Cash from bank, director"
                className={input}
              />
            </div>
            <div>
              <label className="text-xs font-medium">Reason *</label>
              <input
                required
                value={f.notes}
                onChange={(e) => set("notes", e.target.value)}
                className={input}
              />
            </div>
          </>
        ) : (
          <>
            <div>
              <label className="text-xs font-medium">What was it for? *</label>
              <input
                required
                value={f.description}
                onChange={(e) => set("description", e.target.value)}
                className={input}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium">Category</label>
                <select
                  value={f.category}
                  onChange={(e) => set("category", e.target.value)}
                  className={input}
                >
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium">Paid from</label>
                <select
                  value={f.paid_from}
                  onChange={(e) => set("paid_from", e.target.value)}
                  className={input}
                >
                  {Object.entries(PAID_FROM).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium">Supplier</label>
                <input
                  value={f.supplier}
                  onChange={(e) => set("supplier", e.target.value)}
                  className={input}
                />
              </div>
              <div>
                <label className="text-xs font-medium">Reference</label>
                <input
                  value={f.reference}
                  onChange={(e) => set("reference", e.target.value)}
                  placeholder="M-Pesa code, receipt no."
                  className={input}
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer px-3 h-9 border rounded-md hover:bg-muted">
              <Paperclip className="h-3.5 w-3.5" />{" "}
              {file ? file.name : "Attach receipt (photo or PDF)"}
              <input
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-3 h-9 rounded-md border text-sm">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
