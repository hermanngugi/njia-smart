import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, Trash2 } from "lucide-react";
import { ClientSelect } from "@/components/client-select";
import { formatDate } from "@/lib/format";
import { addDays, all, AREA, BUTTON, CARD, db, FIELD, nairobiToday, type Person } from "./shared";

const hrs = (m: number) => (m / 60).toFixed(m % 60 === 0 ? 0 : 2).replace(/\.?0+$/, "") + " h";
const monthOf = (d: string) => d.slice(0, 7);

export function TimeEntries({ userId, isAdmin, people }: { userId: string; isAdmin: boolean; people: Person[] }) {
  const [month, setMonth] = useState(nairobiToday().slice(0, 7));
  const [rows, setRows] = useState<any[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ work_date: nairobiToday(), client_id: "", hours: "", note: "", billable: true });
  const [scope, setScope] = useState<"mine" | "all">("mine");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const first = `${month}-01`;
    const last = addDays(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10), -1);
    try {
      const r = await all<any>(() =>
        db.from("time_entries").select("*").gte("work_date", first).lte("work_date", last).order("work_date", { ascending: false }).order("id"),
      );
      setRows(r);
      const ids = [...new Set(r.map((x) => x.client_id).filter(Boolean))] as string[];
      if (ids.length) {
        const { data } = await db.from("clients").select("id,company_name,first_name,last_name").in("id", ids);
        setNames(Object.fromEntries((data ?? []).map((c: any) => [c.id, c.company_name || [c.first_name, c.last_name].filter(Boolean).join(" ")])));
      }
    } catch (e: any) {
      toast.error(e.message);
    }
  }, [month]);
  useEffect(() => {
    void load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const h = Number(form.hours.replace(",", "."));
    if (!(h > 0 && h <= 24)) return toast.error("Enter hours between 0 and 24, for example 1.5");
    if (!form.note.trim()) return toast.error("Say briefly what you did");
    setBusy(true);
    const { error } = await db.from("time_entries").insert({
      user_id: userId,
      work_date: form.work_date,
      client_id: form.client_id || null,
      minutes: Math.round(h * 60),
      note: form.note.trim(),
      billable: form.billable,
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    setForm({ ...form, hours: "", note: "" });
    void load();
  }
  async function del(id: string) {
    if (!confirm("Delete this entry?")) return;
    const { error } = await db.from("time_entries").delete().eq("id", id);
    if (error) return toast.error(error.message);
    void load();
  }

  const shown = rows.filter((r) => scope === "all" || r.user_id === userId);
  const total = shown.reduce((s, r) => s + r.minutes, 0);
  const billable = shown.filter((r) => r.billable).reduce((s, r) => s + r.minutes, 0);
  const personName = (id: string) => people.find((p) => p.id === id)?.full_name ?? "Unknown";
  const perClient = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of shown) m.set(r.client_id ? names[r.client_id] ?? "…" : "No client", (m.get(r.client_id ? names[r.client_id] ?? "…" : "No client") ?? 0) + r.minutes);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [shown, names]);
  const perPerson = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.user_id, (m.get(r.user_id) ?? 0) + r.minutes);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [rows]);

  function exportCsv() {
    const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["Date", "Person", "Client", "Hours", "Billable", "Note"], ...shown.map((r) => [r.work_date, personName(r.user_id), r.client_id ? names[r.client_id] ?? "" : "", (r.minutes / 60).toFixed(2), r.billable ? "yes" : "no", r.note])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.map((l) => l.map(esc).join(",")).join("\n")], { type: "text/csv" }));
    a.download = `time-${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="space-y-4">
      <form onSubmit={add} className={`${CARD} grid gap-3 sm:grid-cols-6`}>
        <label className="text-xs sm:col-span-1">Date
          <input type="date" className={FIELD} value={form.work_date} max={nairobiToday()} onChange={(e) => setForm({ ...form, work_date: e.target.value })} required />
        </label>
        <label className="text-xs sm:col-span-2">Client (optional)
          <ClientSelect value={form.client_id} onChange={(id) => setForm({ ...form, client_id: id })} emptyLabel="No client / internal" />
        </label>
        <label className="text-xs sm:col-span-1">Hours
          <input className={FIELD} inputMode="decimal" placeholder="1.5" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} required />
        </label>
        <label className="flex items-end gap-2 pb-2 text-xs sm:col-span-2">
          <input type="checkbox" checked={form.billable} onChange={(e) => setForm({ ...form, billable: e.target.checked })} /> Billable
        </label>
        <label className="text-xs sm:col-span-5">What did you do?
          <textarea className={AREA} rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} required />
        </label>
        <div className="flex items-end sm:col-span-1"><button disabled={busy} className={BUTTON + " w-full"}>Add time</button></div>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <input type="month" className={FIELD + " !w-auto"} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          {isAdmin && (
            <select className={FIELD + " !w-auto"} value={scope} onChange={(e) => setScope(e.target.value as any)}>
              <option value="mine">My time</option>
              <option value="all">Everyone</option>
            </select>
          )}
        </div>
        <button onClick={exportCsv} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"><Download className="h-3 w-3" /> CSV</button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className={CARD}><div className="text-xs text-muted-foreground">Total</div><div className="text-xl font-semibold">{hrs(total)}</div></div>
        <div className={CARD}><div className="text-xs text-muted-foreground">Billable</div><div className="text-xl font-semibold">{hrs(billable)}</div></div>
        <div className={CARD}><div className="text-xs text-muted-foreground">Not billable</div><div className="text-xl font-semibold">{hrs(total - billable)}</div></div>
      </div>

      {(perClient.length > 0 || (isAdmin && scope === "all")) && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className={CARD}>
            <h3 className="mb-1 text-sm font-medium">By client</h3>
            {perClient.map(([n, m]) => (<div key={n} className="flex justify-between text-sm"><span>{n}</span><span>{hrs(m)}</span></div>))}
          </div>
          {isAdmin && scope === "all" && (
            <div className={CARD}>
              <h3 className="mb-1 text-sm font-medium">By person</h3>
              {perPerson.map(([id, m]) => (<div key={id} className="flex justify-between text-sm"><span>{personName(id)}</span><span>{hrs(m)}</span></div>))}
            </div>
          )}
        </div>
      )}

      <ul className="divide-y rounded-lg border bg-card">
        {shown.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">No time recorded for this month.</li>}
        {shown.map((r) => (
          <li key={r.id} className="flex items-start gap-3 p-3 text-sm">
            <div className="w-24 shrink-0 text-xs text-muted-foreground">{formatDate(r.work_date)}</div>
            <div className="min-w-0 flex-1">
              <div>{r.note}</div>
              <div className="text-xs text-muted-foreground">
                {r.client_id ? names[r.client_id] ?? "…" : "No client"}
                {scope === "all" ? ` · ${personName(r.user_id)}` : ""}
                {r.billable ? "" : " · not billable"}
              </div>
            </div>
            <div className="shrink-0 font-medium">{hrs(r.minutes)}</div>
            {(r.user_id === userId || isAdmin) && (
              <button onClick={() => void del(r.id)} title="Delete" className="shrink-0 text-destructive"><Trash2 className="h-4 w-4" /></button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
