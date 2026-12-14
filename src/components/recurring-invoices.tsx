import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Pause, Play, Plus, Trash2, Zap } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ClientSelect } from "@/components/client-select";
import { formatDate } from "@/lib/format";
import { TaxFilingInvoices } from "@/components/tax-filing-invoices";

const db = supabase as any;
const FREQ: Record<string, string> = {
  monthly: "Monthly",
  quarterly: "Quarterly",
  annually: "Annually",
};
const LINES = [
  "Audit",
  "Tax",
  "Advisory",
  "Accounting",
  "Bookkeeping",
  "Outsourced Accounting",
  "Payroll Management",
  "Financial Business Management",
  "ICT",
  "Other",
];
const money = (n: number) =>
  "KES " +
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => new Date().toISOString().slice(0, 10);
const blank = () => ({
  client_id: "",
  description: "",
  service_line: "Bookkeeping",
  amount: 0,
  vat_rate: 16,
  frequency: "monthly",
  due_days: 14,
  next_run: today(),
  end_date: "",
});

export function RecurringInvoices() {
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(blank());
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await db
      .from("recurring_invoices")
      .select("*, clients(company_name)")
      .is("return_type", null)
      .order("next_run");
    if (error) return toast.error(error.message);
    setRows(data ?? []);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!f.client_id) return toast.error("Select a client");
    if (!f.description.trim()) return toast.error("Describe the service");
    if (!(Number(f.amount) > 0)) return toast.error("Enter the amount");
    setSaving(true);
    const { error } = await db.from("recurring_invoices").insert({
      ...f,
      amount: Number(f.amount),
      vat_rate: Number(f.vat_rate),
      due_days: Number(f.due_days),
      end_date: f.end_date || null,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Recurring invoice saved");
    setOpen(false);
    setF(blank());
    void load();
  }

  async function toggle(r: any) {
    const { error } = await db
      .from("recurring_invoices")
      .update({ active: !r.active })
      .eq("id", r.id);
    if (error) return toast.error(error.message);
    void load();
  }
  async function remove(r: any) {
    if (
      !confirm(
        `Delete the recurring invoice for ${r.clients?.company_name}? Invoices already raised are kept.`,
      )
    )
      return;
    const { error } = await db.from("recurring_invoices").delete().eq("id", r.id);
    if (error) return toast.error(error.message);
    void load();
  }
  async function generateNow(r: any) {
    if (
      !confirm(
        `Raise a draft invoice for ${r.clients?.company_name} now? The next run moves forward one period.`,
      )
    )
      return;
    const { data, error } = await db.rpc("generate_recurring_invoice", { _id: r.id });
    if (error) return toast.error(error.message);
    toast.success("Draft invoice created");
    if (data) window.location.href = `/accounts/${data}`;
    else void load();
  }

  return (
    <div className="space-y-4">
      <TaxFilingInvoices />
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Fixed fees are raised as drafts on the date below. Nothing is sent to the client or
          QuickBooks until you review and send it.
        </p>
        <button
          onClick={() => setOpen(true)}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
        >
          <Plus className="h-4 w-4" /> New
        </button>
      </div>

      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th className="p-3">Client</th>
              <th className="p-3">Service</th>
              <th className="p-3 text-right">Amount</th>
              <th className="p-3">Repeats</th>
              <th className="p-3">Next draft</th>
              <th className="p-3" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`border-t ${r.active ? "" : "opacity-50"}`}>
                <td className="p-3 font-medium">{r.clients?.company_name}</td>
                <td className="p-3">{r.description}</td>
                <td className="p-3 text-right">
                  {money(r.amount)}
                  {Number(r.vat_rate) > 0 ? ` + ${r.vat_rate}% VAT` : ""}
                </td>
                <td className="p-3">{FREQ[r.frequency]}</td>
                <td className="p-3">{r.active ? formatDate(r.next_run) : "Paused"}</td>
                <td className="p-3">
                  <div className="flex justify-end gap-1">
                    <button
                      title="Raise a draft now"
                      onClick={() => generateNow(r)}
                      className="rounded p-1.5 hover:bg-muted"
                    >
                      <Zap className="h-4 w-4" />
                    </button>
                    <button
                      title={r.active ? "Pause" : "Resume"}
                      onClick={() => toggle(r)}
                      className="rounded p-1.5 hover:bg-muted"
                    >
                      {r.active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    </button>
                    <button
                      title="Delete"
                      onClick={() => remove(r)}
                      className="rounded p-1.5 text-destructive hover:bg-muted"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-muted-foreground">
                  No recurring invoices yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setOpen(false)}
        >
          <form
            onSubmit={save}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg space-y-3 rounded-lg border bg-card p-5"
          >
            <h3 className="font-semibold">New recurring invoice</h3>
            <ClientSelect
              value={f.client_id}
              onChange={(id) => setF({ ...f, client_id: id })}
              emptyLabel="Select client…"
              required
            />
            <input
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              placeholder="Service, e.g. Monthly bookkeeping"
              value={f.description}
              onChange={(e) => setF({ ...f, description: e.target.value })}
            />
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs">
                Service line
                <select
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.service_line}
                  onChange={(e) => setF({ ...f, service_line: e.target.value })}
                >
                  {LINES.map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Repeats
                <select
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.frequency}
                  onChange={(e) => setF({ ...f, frequency: e.target.value })}
                >
                  {Object.entries(FREQ).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs">
                Amount (KES, before VAT)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.amount || ""}
                  onChange={(e) => setF({ ...f, amount: Number(e.target.value) })}
                />
              </label>
              <label className="text-xs">
                VAT %
                <input
                  type="number"
                  min="0"
                  max="100"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.vat_rate}
                  onChange={(e) => setF({ ...f, vat_rate: Number(e.target.value) })}
                />
              </label>
              <label className="text-xs">
                First draft on
                <input
                  type="date"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.next_run}
                  onChange={(e) => setF({ ...f, next_run: e.target.value })}
                />
              </label>
              <label className="text-xs">
                Payment due after (days)
                <input
                  type="number"
                  min="0"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.due_days}
                  onChange={(e) => setF({ ...f, due_days: Number(e.target.value) })}
                />
              </label>
              <label className="col-span-2 text-xs">
                Stop after (optional)
                <input
                  type="date"
                  className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={f.end_date}
                  onChange={(e) => setF({ ...f, end_date: e.target.value })}
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="h-9 rounded-md border px-3 text-sm"
              >
                Cancel
              </button>
              <button
                disabled={saving}
                className="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
