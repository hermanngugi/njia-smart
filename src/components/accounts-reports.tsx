import { useEffect, useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { all, db } from "@/components/work/shared";
import { clientDisplayName } from "@/lib/client-search";

const fmt = (n: number) => n.toLocaleString("en-KE", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const today = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Nairobi" }));
const ym = (d: string) => d.slice(0, 7);

function csv(name: string, header: string[], rows: (string | number)[][]) {
  const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const body = [header, ...rows].map((r) => r.map(esc).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([body], { type: "text/csv" }));
  a.download = `${name}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function Section({ title, hint, onExport, children }: { title: string; hint?: string; onExport?: () => void; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
        {onExport && (
          <button onClick={onExport} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted">
            <Download className="h-3 w-3" /> CSV
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

export function AccountsReports() {
  const [loading, setLoading] = useState(true);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);
  const [year, setYear] = useState(String(today().getFullYear()));

  useEffect(() => {
    (async () => {
      try {
        const [i, p, e] = await Promise.all([
          all<any>(() =>
            db.from("invoices").select("id,invoice_number,client_id,issue_date,due_date,service_line,total,vat_amount,amount_paid,credited,status,clients(company_name,first_name,last_name)").neq("status", "draft").neq("status", "void").order("id"),
          ),
          all<any>(() => db.from("payments").select("id,payment_date,amount").order("id")),
          all<any>(() => db.from("office_expenses").select("id,expense_date,amount,category").eq("status", "approved").order("id")),
        ]);
        setInvoices(i);
        setPayments(p);
        setExpenses(e);
      } catch (x: any) {
        toast.error(x.message);
      }
      setLoading(false);
    })();
  }, []);

  const now = today();
  const todayStr = now.toISOString().slice(0, 10);
  const owing = useMemo(
    () => invoices.map((i) => ({ ...i, bal: Number(i.total) - Number(i.amount_paid ?? 0) - Number(i.credited ?? 0) })).filter((i) => i.bal > 0.5),
    [invoices],
  );

  const aging = useMemo(() => {
    const buckets = ["Not yet due", "1–30 days", "31–60 days", "61–90 days", "Over 90 days"];
    const per = new Map<string, { name: string; b: number[]; total: number }>();
    const totals = [0, 0, 0, 0, 0];
    for (const i of owing) {
      const late = i.due_date ? Math.floor((Date.parse(todayStr) - Date.parse(i.due_date)) / 86400000) : 0;
      const k = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
      const row = per.get(i.client_id) ?? { name: clientDisplayName(i.clients ?? {}), b: [0, 0, 0, 0, 0], total: 0 };
      row.b[k] += i.bal;
      row.total += i.bal;
      totals[k] += i.bal;
      per.set(i.client_id, row);
    }
    return { buckets, totals, rows: [...per.values()].sort((a, b) => b.total - a.total) };
  }, [owing, todayStr]);

  const months = useMemo(() => {
    const out: { key: string; label: string; Invoiced: number; Collected: number; Expenses: number }[] = [];
    for (let m = 0; m < 12; m++) {
      const key = `${year}-${String(m + 1).padStart(2, "0")}`;
      out.push({
        key,
        label: new Date(Number(year), m, 1).toLocaleString("en-GB", { month: "short" }),
        Invoiced: invoices.filter((i) => ym(i.issue_date) === key).reduce((s, i) => s + Number(i.total), 0),
        Collected: payments.filter((p) => ym(p.payment_date) === key).reduce((s, p) => s + Number(p.amount), 0),
        Expenses: expenses.filter((x) => ym(x.expense_date) === key).reduce((s, x) => s + Number(x.amount), 0),
      });
    }
    return out;
  }, [invoices, payments, expenses, year]);

  const byService = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of invoices.filter((x) => x.issue_date?.startsWith(year)))
      m.set(i.service_line || "Other", (m.get(i.service_line || "Other") ?? 0) + Number(i.total) - Number(i.vat_amount ?? 0));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [invoices, year]);

  const byCategory = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of expenses.filter((e) => e.expense_date?.startsWith(year))) m.set(x.category, (m.get(x.category) ?? 0) + Number(x.amount));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [expenses, year]);

  const topClients = useMemo(() => {
    const m = new Map<string, { name: string; total: number }>();
    for (const i of invoices.filter((x) => x.issue_date?.startsWith(year))) {
      const r = m.get(i.client_id) ?? { name: clientDisplayName(i.clients ?? {}), total: 0 };
      r.total += Number(i.total) - Number(i.vat_amount ?? 0);
      m.set(i.client_id, r);
    }
    return [...m.values()].sort((a, b) => b.total - a.total).slice(0, 15);
  }, [invoices, year]);

  const sum = (k: "Invoiced" | "Collected" | "Expenses") => months.reduce((s, m) => s + m[k], 0);
  const years = [...new Set([String(now.getFullYear()), String(now.getFullYear() - 1), ...invoices.map((i) => i.issue_date?.slice(0, 4))])].filter(Boolean).sort().reverse();

  if (loading) return <p className="text-sm text-muted-foreground">Loading reports…</p>;
  const Row = ({ a, b }: { a: string; b: number }) => (
    <tr className="border-t"><td className="p-2">{a}</td><td className="p-2 text-right">{fmt(b)}</td></tr>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Figures exclude draft and void invoices. Amounts in KES as recorded.</p>
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={year} onChange={(e) => setYear(e.target.value)}>
          {years.map((y) => <option key={y}>{y}</option>)}
        </select>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        {[["Invoiced", sum("Invoiced")], ["Collected", sum("Collected")], ["Expenses", sum("Expenses")], ["Outstanding now", aging.totals.reduce((a, b) => a + b, 0)]].map(([l, v]) => (
          <div key={l as string} className="rounded-lg border bg-card p-3">
            <div className="text-xs text-muted-foreground">{l as string}</div>
            <div className="text-xl font-semibold">{fmt(v as number)}</div>
          </div>
        ))}
      </div>

      <Section title={`Invoiced, collected and expenses – ${year}`} onExport={() => csv(`monthly-${year}`, ["Month", "Invoiced", "Collected", "Expenses"], months.map((m) => [m.key, m.Invoiced, m.Collected, m.Expenses]))}>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={months}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" fontSize={12} />
              <YAxis fontSize={12} tickFormatter={(v) => (v >= 1000 ? `${v / 1000}k` : v)} />
              <Tooltip formatter={(v: any) => fmt(Number(v))} />
              <Legend />
              <Bar dataKey="Invoiced" fill="#2563eb" />
              <Bar dataKey="Collected" fill="#059669" />
              <Bar dataKey="Expenses" fill="#d97706" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Section>

      <Section title="Who owes us (ageing)" hint="Unpaid balance by how late it is, as of today." onExport={() => csv("ageing", ["Client", ...aging.buckets, "Total"], aging.rows.map((r) => [r.name, ...r.b, r.total]))}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="p-2">Client</th>{aging.buckets.map((b) => <th key={b} className="p-2 text-right">{b}</th>)}<th className="p-2 text-right">Total</th></tr></thead>
            <tbody>
              {aging.rows.length === 0 && <tr><td className="p-3 text-muted-foreground" colSpan={7}>Nothing outstanding.</td></tr>}
              {aging.rows.map((r) => (
                <tr key={r.name} className="border-t"><td className="p-2">{r.name}</td>{r.b.map((v, i) => <td key={i} className="p-2 text-right">{v ? fmt(v) : "–"}</td>)}<td className="p-2 text-right font-medium">{fmt(r.total)}</td></tr>
              ))}
              {aging.rows.length > 0 && (
                <tr className="border-t font-semibold"><td className="p-2">Total</td>{aging.totals.map((v, i) => <td key={i} className="p-2 text-right">{fmt(v)}</td>)}<td className="p-2 text-right">{fmt(aging.totals.reduce((a, b) => a + b, 0))}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Section title="Fees by service" hint="Before VAT" onExport={() => csv(`service-${year}`, ["Service", "Amount"], byService)}>
          <table className="w-full text-sm"><tbody>{byService.length ? byService.map(([a, b]) => <Row key={a} a={a} b={b} />) : <tr><td className="text-muted-foreground">No invoices.</td></tr>}</tbody></table>
        </Section>
        <Section title="Top clients by fees" hint="Before VAT" onExport={() => csv(`top-clients-${year}`, ["Client", "Amount"], topClients.map((c) => [c.name, c.total]))}>
          <table className="w-full text-sm"><tbody>{topClients.length ? topClients.map((c) => <Row key={c.name} a={c.name} b={c.total} />) : <tr><td className="text-muted-foreground">No invoices.</td></tr>}</tbody></table>
        </Section>
        <Section title="Expenses by category" hint="Approved only" onExport={() => csv(`expenses-${year}`, ["Category", "Amount"], byCategory)}>
          <table className="w-full text-sm"><tbody>{byCategory.length ? byCategory.map(([a, b]) => <Row key={a} a={a} b={b} />) : <tr><td className="text-muted-foreground">No expenses.</td></tr>}</tbody></table>
        </Section>
      </div>
    </div>
  );
}
