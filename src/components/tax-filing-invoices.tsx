import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { Check, FileText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatDate } from "@/lib/format";

const db = supabase as any;
const money = (n: number) =>
  "KES " + Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const LABELS: Record<string, string> = {
  vat: "VAT", paye: "PAYE", corp_tax: "Corporate tax", tot: "Turnover tax", wht: "Withholding tax", rental: "Rental income", nil: "Nil return",
};
const label = (t: string) => LABELS[t] ?? t.replace(/_/g, " ").toUpperCase();
const plusDays = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/**
 * Tax invoicing that follows the filings: set a fee per client and return type, raise all the draft
 * invoices in bulk ahead of filing, and when a filing is closed it is just checked off against its invoice.
 */
export function TaxFilingInvoices() {
  const [rules, setRules] = useState<any[]>([]);
  const [filings, setFilings] = useState<any[]>([]);
  const [until, setUntil] = useState(plusDays(45));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [bulk, setBulk] = useState({ type: "", amount: "" });

  const load = useCallback(async () => {
    const [r, f] = await Promise.all([
      db.from("recurring_invoices").select("*").not("return_type", "is", null).eq("active", true),
      db
        .from("tax_returns")
        .select("id, client_id, return_type, due_date, status, invoice_id, clients(company_name), invoices(invoice_number, status)")
        .neq("status", "filed")
        .order("due_date"),
    ]);
    if (r.error || f.error) return toast.error((r.error || f.error).message);
    setRules(r.data ?? []);
    setFilings(f.data ?? []);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const ruleFor = useCallback(
    (f: any) => rules.find((r) => r.client_id === f.client_id && r.return_type === f.return_type),
    [rules],
  );
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return filings
      .filter((f) => !needle || (f.clients?.company_name ?? "").toLowerCase().includes(needle))
      .map((f) => ({ f, rule: ruleFor(f), state: f.invoice_id ? "invoiced" : ruleFor(f) ? "ready" : "nofee" }));
  }, [filings, q, ruleFor]);
  const count = (s: string) => filings.filter((f) => (f.invoice_id ? "invoiced" : ruleFor(f) ? "ready" : "nofee") === s).length;
  const raisable = rows.filter((x) => x.state === "ready" && x.f.due_date <= until);

  useEffect(() => {
    setPicked(new Set(raisable.map((x) => x.f.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filings, rules, until, q]);

  async function raise() {
    const ids = raisable.filter((x) => picked.has(x.f.id)).map((x) => x.f.id);
    if (!ids.length) return;
    if (!confirm(`Raise ${ids.length} draft invoice${ids.length === 1 ? "" : "s"}, one per filing? Nothing is sent to clients.`)) return;
    setBusy(true);
    const { data, error } = await db.rpc("bill_upcoming_filings", { _until: until, _ids: ids });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(`${data} draft invoice${data === 1 ? "" : "s"} raised and linked to their filings`);
    void load();
  }

  async function setFee(clientId: string, type: string, amount: number) {
    return db.from("recurring_invoices").insert({
      client_id: clientId,
      return_type: type,
      description: `${label(type)} return filing fee`,
      service_line: "Tax",
      amount,
      vat_rate: 0,
      frequency: "monthly",
      due_days: 0,
      next_run: new Date().toISOString().slice(0, 10),
    });
  }
  async function applyBulkFee() {
    const amount = Number(bulk.amount);
    if (!bulk.type || !(amount > 0)) return toast.error("Choose the return type and enter the fee");
    const targets = Array.from(
      new Map(filings.filter((f) => f.return_type === bulk.type && !ruleFor(f)).map((f) => [f.client_id, f])).values(),
    );
    if (!targets.length) return toast.error("Every client with that return already has a fee");
    if (!confirm(`Set a fee of ${money(amount)} for ${targets.length} ${label(bulk.type)} client${targets.length === 1 ? "" : "s"}?`)) return;
    setBusy(true);
    const results = await Promise.all(targets.map((f) => setFee(f.client_id, bulk.type, amount)));
    setBusy(false);
    const bad = results.find((x: any) => x.error);
    if (bad) toast.error(bad.error.message);
    else toast.success(`Fee set for ${targets.length} clients`);
    setBulk({ type: "", amount: "" });
    void load();
  }
  async function setOne(f: any) {
    const v = prompt(`Fee for ${f.clients?.company_name} - ${label(f.return_type)} return (KES):`);
    const amount = Number(v);
    if (!v) return;
    if (!(amount > 0)) return toast.error("Enter an amount");
    const { error } = await setFee(f.client_id, f.return_type, amount);
    if (error) toast.error(error.message);
    else void load();
  }

  const noFeeTypes = Array.from(new Set(filings.filter((f) => !ruleFor(f)).map((f) => f.return_type))).sort();
  const chip = "rounded-md border bg-card px-3 py-2";
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4">
      <div>
        <h3 className="font-semibold">Tax filing invoices</h3>
        <p className="text-sm text-muted-foreground">
          Every open filing should already have its invoice. Set a fee per client and return, raise the drafts for all filings in
          one go, and when a filing is closed it is simply checked off against its invoice. Nothing is sent to clients until you
          review it.
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2 text-sm">
        <div className={chip}><div className="text-lg font-semibold text-emerald-700">{count("invoiced")}</div>Invoiced</div>
        <div className={chip}><div className="text-lg font-semibold text-amber-700">{count("ready")}</div>Fee set, not yet invoiced</div>
        <div className={chip}><div className={`text-lg font-semibold ${count("nofee") ? "text-red-600" : ""}`}>{count("nofee")}</div>No fee set (would be missed)</div>
      </div>

      {noFeeTypes.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 rounded-md border border-dashed p-3 text-sm">
          <span className="font-medium">Set one fee for all clients of a return:</span>
          <select value={bulk.type} onChange={(e) => setBulk({ ...bulk, type: e.target.value })} className="h-8 rounded-md border bg-background px-2">
            <option value="">Return type…</option>
            {noFeeTypes.map((t) => (
              <option key={t} value={t}>{label(t)} ({filings.filter((f) => f.return_type === t && !ruleFor(f)).length})</option>
            ))}
          </select>
          <input type="number" min="0" step="0.01" placeholder="Fee (KES)" value={bulk.amount} onChange={(e) => setBulk({ ...bulk, amount: e.target.value })} className="h-8 w-32 rounded-md border bg-background px-2 text-right" />
          <button disabled={busy} onClick={applyBulkFee} className="h-8 rounded-md border px-3 disabled:opacity-50">Apply</button>
          <span className="text-xs text-muted-foreground">You can still change an individual client's fee afterwards.</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client…" className="h-8 w-48 rounded-md border bg-background px-2" />
        <label className="flex items-center gap-1 text-muted-foreground">
          Filings due by
          <input type="date" value={until} onChange={(e) => setUntil(e.target.value)} className="h-8 rounded-md border bg-background px-2" />
        </label>
        <button
          disabled={busy || !picked.size}
          onClick={raise}
          className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 font-medium text-primary-foreground disabled:opacity-50"
        >
          <FileText className="h-4 w-4" /> Raise {picked.size} draft invoice{picked.size === 1 ? "" : "s"}
        </button>
      </div>

      <div className="max-h-96 overflow-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-muted/60 text-left text-xs uppercase text-muted-foreground">
            <tr>
              <th className="w-8 p-2">
                <input
                  type="checkbox"
                  checked={raisable.length > 0 && picked.size === raisable.length}
                  onChange={(e) => setPicked(new Set(e.target.checked ? raisable.map((x) => x.f.id) : []))}
                />
              </th>
              <th className="p-2">Client</th><th className="p-2">Return</th><th className="p-2">Due</th>
              <th className="p-2 text-right">Fee</th><th className="p-2">Invoice</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ f, rule, state }) => (
              <tr key={f.id} className="border-t">
                <td className="p-2">
                  {state === "ready" && f.due_date <= until && (
                    <input
                      type="checkbox"
                      checked={picked.has(f.id)}
                      onChange={(e) => {
                        const n = new Set(picked);
                        e.target.checked ? n.add(f.id) : n.delete(f.id);
                        setPicked(n);
                      }}
                    />
                  )}
                </td>
                <td className="p-2 font-medium">{f.clients?.company_name}</td>
                <td className="p-2">{label(f.return_type)}</td>
                <td className="p-2">{formatDate(f.due_date)}</td>
                <td className="p-2 text-right">{rule ? money(rule.amount) : "-"}</td>
                <td className="p-2">
                  {state === "invoiced" ? (
                    <Link to="/accounts/$id" params={{ id: f.invoice_id }} className="inline-flex items-center gap-1 text-emerald-700 hover:underline">
                      <Check className="h-3.5 w-3.5" /> {f.invoices?.invoice_number} ({f.invoices?.status})
                    </Link>
                  ) : state === "ready" ? (
                    <span className="text-amber-700">{f.due_date <= until ? "Ready to raise" : "After the date above"}</span>
                  ) : (
                    <button onClick={() => void setOne(f)} className="text-red-600 hover:underline">No fee - set fee</button>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={6} className="p-6 text-center text-muted-foreground">No open filings.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
