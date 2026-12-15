import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Download, Plus, Trash2, Check, Mail, FileText } from "lucide-react";
import { getPayslipPdf, emailPayslips } from "@/lib/payroll.functions";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { computePay, RATES } from "@/lib/payroll";
import { formatDate } from "@/lib/format";

const db = supabase as any;
const money = (n: number) =>
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthStart = (ym: string) => `${ym}-01`;
const thisMonth = () => new Date().toISOString().slice(0, 7);

type Line = {
  employee_id: string;
  basic: number;
  allowances: number;
  bonus: number;
  other_deductions: number;
  other_note: string | null;
};
const calc = (l: Line) => computePay(l);

export function PayrollRuns() {
  const { isAdmin } = useAuth();
  const [ym, setYm] = useState(thisMonth());
  const [names, setNames] = useState<Record<string, string>>({});
  const [staff, setStaff] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const run = runs.find((r) => String(r.period).startsWith(ym)) ?? null;
  const locked = run?.status === "approved";

  const load = useCallback(async () => {
    const [p, e, r] = await Promise.all([
      supabase.from("profiles").select("id, full_name"),
      db.from("hr_employment").select("employee_id, gross_salary, fixed_allowances, on_payroll, employment_status"),
      db.from("payroll_runs").select("*").order("period", { ascending: false }),
    ]);
    setNames(Object.fromEntries((p.data ?? []).map((x: any) => [x.id, x.full_name ?? "Unknown"])));
    setStaff(e.data ?? []);
    setRuns(r.data ?? []);
  }, []);
  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  useEffect(() => {
    setDirty(false);
    if (!run) return setLines([]);
    db.from("payroll_lines").select("*").eq("run_id", run.id).then(({ data }: any) =>
      setLines(
        (data ?? [])
          .map((l: any) => ({
            employee_id: l.employee_id,
            basic: Number(l.basic),
            allowances: Number(l.allowances),
            bonus: Number(l.bonus),
            other_deductions: Number(l.other_deductions),
            other_note: l.other_note,
          }))
          .sort((a: Line, b: Line) => (names[a.employee_id] ?? "").localeCompare(names[b.employee_id] ?? "")),
      ),
    );
  }, [run?.id, run?.status, names]);

  const rows = useMemo(() => lines.map((l) => ({ l, c: calc(l) })), [lines]);
  const tot = useMemo(() => {
    const s = (f: (x: (typeof rows)[number]) => number) => rows.reduce((a, x) => a + f(x), 0);
    return {
      gross: s((x) => x.c.gross),
      paye: s((x) => x.c.paye),
      nssf: s((x) => x.c.nssf_ee + x.c.nssf_er),
      shif: s((x) => x.c.shif),
      ahl: s((x) => x.c.ahl_ee + x.c.ahl_er),
      net: s((x) => x.c.net),
      cost: s((x) => x.c.gross + x.c.nssf_er + x.c.ahl_er),
    };
  }, [rows]);

  const onPayroll = staff.filter(
    (s) => s.on_payroll && Number(s.gross_salary) > 0 && s.employment_status !== "terminated",
  );

  async function saveLines(runId: string, ls: Line[]) {
    const payload = ls.map((l) => ({ run_id: runId, ...l, ...calc(l) }));
    const { error } = await db.from("payroll_lines").upsert(payload, { onConflict: "run_id,employee_id" });
    if (error) throw error;
  }

  async function startRun() {
    if (!onPayroll.length) return toast.error("No staff are set up with a salary yet. Use Salary setup below.");
    setBusy(true);
    try {
      const { data, error } = await db.from("payroll_runs").insert({ period: monthStart(ym) }).select("id").single();
      if (error) throw error;
      await saveLines(
        data.id,
        onPayroll.map((s) => ({
          employee_id: s.employee_id,
          basic: Number(s.gross_salary),
          allowances: Number(s.fixed_allowances || 0),
          bonus: 0,
          other_deductions: 0,
          other_note: null,
        })),
      );
      toast.success("Payroll run started");
      await load();
    } catch (e: any) {
      toast.error(e.message ?? "Could not start the run");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!run) return;
    setBusy(true);
    try {
      await saveLines(run.id, lines);
      setDirty(false);
      toast.success("Saved");
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function approve() {
    if (!run) return;
    if (!confirm(`Approve payroll for ${ym}? It is locked and payslips are published to staff.`)) return;
    setBusy(true);
    try {
      await saveLines(run.id, lines);
      const { error } = await db.rpc("approve_payroll_run", { _run: run.id });
      if (error) throw error;
      toast.success("Payroll approved and payslips published");
      await load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function discard() {
    if (!run || !confirm("Delete this draft run?")) return;
    const { error } = await db.from("payroll_runs").delete().eq("id", run.id);
    if (error) toast.error(error.message);
    else void load();
  }
  const edit = (id: string, patch: Partial<Line>) => {
    setLines((ls) => ls.map((l) => (l.employee_id === id ? { ...l, ...patch } : l)));
    setDirty(true);
  };

  const payslipFn = useServerFn(getPayslipPdf);
  const emailFn = useServerFn(emailPayslips);
  const [emailed, setEmailed] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!run || run.status !== "approved") return setEmailed({});
    db.from("payroll_payslip_emails").select("employee_id,status,sent_at").eq("run_id", run.id).then(({ data }: any) =>
      setEmailed(Object.fromEntries((data ?? []).map((x: any) => [x.employee_id, x.status]))),
    );
  }, [run?.id, run?.status]);
  async function openPayslip(employeeId: string) {
    try {
      const r = await payslipFn({ data: { run_id: run.id, employee_id: employeeId } });
      const bytes = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      a.download = r.filename;
      a.click();
    } catch (e: any) {
      toast.error(e.message ?? "Could not make the payslip");
    }
  }
  async function sendPayslips(only?: string) {
    const who = only ? names[only] : `all ${rows.length} staff`;
    if (!confirm(`Email the payslip PDF to ${who}?`)) return;
    setBusy(true);
    try {
      const r = await emailFn({ data: { run_id: run.id, employee_ids: only ? [only] : undefined } });
      if (r.failed.length) toast.error(`Sent ${r.sent}. Not sent: ${r.failed.map((f: any) => `${f.name} (${f.why})`).join("; ")}`);
      else toast.success(`Payslips emailed (${r.sent})`);
      const { data } = await db.from("payroll_payslip_emails").select("employee_id,status").eq("run_id", run.id);
      setEmailed(Object.fromEntries((data ?? []).map((x: any) => [x.employee_id, x.status])));
    } catch (e: any) {
      toast.error(e.message ?? "Could not send");
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    const head = ["Employee", "Basic", "Allowances", "Bonus", "Gross", "NSSF (employee)", "NSSF (employer)", "SHIF", "Housing levy (employee)", "Housing levy (employer)", "Taxable pay", "PAYE", "Other deductions", "Net pay"];
    const body = rows.map(({ l, c }) => [names[l.employee_id] ?? "", l.basic, l.allowances, l.bonus, c.gross, c.nssf_ee, c.nssf_er, c.shif, c.ahl_ee, c.ahl_er, c.taxable_pay, c.paye, l.other_deductions, c.net]);
    const csv = [head, ...body].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `Payroll ${ym}.csv`;
    a.click();
  }

  async function saveSetup(id: string, patch: any) {
    const { error } = await db.from("hr_employment").upsert({ employee_id: id, ...patch }, { onConflict: "employee_id" });
    if (error) toast.error(error.message);
    else {
      toast.success("Saved");
      void load();
    }
  }

  if (!isAdmin)
    return <div className="p-6 text-sm text-muted-foreground">Payroll is available to Directors and Admins.</div>;

  const input = "h-8 px-2 border rounded-md bg-background text-sm text-right w-28";
  const th = "p-2 text-right font-medium";
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Payroll</h2>
          <p className="text-sm text-muted-foreground">
            Monthly pay for the firm's staff with PAYE, NSSF, SHIF and the Housing Levy worked out for you. Approving a
            run locks it and publishes each person's payslip in HR.
          </p>
        </div>
        <input type="month" value={ym} onChange={(e) => setYm(e.target.value)} className="h-9 px-2 border rounded-md bg-background text-sm" />
      </div>

      {!run ? (
        <div className="rounded-lg border bg-card p-8 text-center space-y-3">
          <p className="text-sm text-muted-foreground">
            No payroll run for {ym} yet. {onPayroll.length} staff member{onPayroll.length === 1 ? "" : "s"} have a salary set up.
          </p>
          <button disabled={busy} onClick={startRun} className="inline-flex items-center gap-2 px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50">
            <Plus className="h-4 w-4" /> Start {ym} payroll
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            {[
              ["Gross pay", tot.gross], ["Net pay (to staff)", tot.net], ["PAYE (to KRA)", tot.paye],
              ["NSSF (both shares)", tot.nssf], ["SHIF", tot.shif], ["Housing levy (both shares)", tot.ahl],
              ["Total cost to the firm", tot.cost],
            ].map(([label, v]) => (
              <div key={label as string} className="rounded-lg border bg-card p-4">
                <div className="text-lg font-semibold">KES {money(v as number)}</div>
                <div className="text-xs text-muted-foreground">{label}</div>
              </div>
            ))}
            <div className="rounded-lg border bg-card p-4">
              <div className={`text-lg font-semibold ${locked ? "text-emerald-700" : "text-amber-700"}`}>{locked ? "Approved" : "Draft"}</div>
              <div className="text-xs text-muted-foreground">{locked ? `on ${formatDate(run.approved_at)}` : "not yet approved"}</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 justify-end">
            <button onClick={exportCsv} className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm"><Download className="h-4 w-4" /> Export CSV</button>
            {locked && (
              <button disabled={busy} onClick={() => sendPayslips()} className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm disabled:opacity-50"><Mail className="h-4 w-4" /> Email all payslips</button>
            )}
            {!locked && (
              <>
                <button disabled={busy} onClick={discard} className="inline-flex items-center gap-2 px-3 h-9 rounded-md border text-sm text-red-700"><Trash2 className="h-4 w-4" /> Delete draft</button>
                <button disabled={busy || !dirty} onClick={save} className="px-3 h-9 rounded-md border text-sm disabled:opacity-50">Save changes</button>
                <button disabled={busy} onClick={approve} className="inline-flex items-center gap-2 px-3 h-9 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"><Check className="h-4 w-4" /> Approve and publish payslips</button>
              </>
            )}
          </div>

          <div className="rounded-lg border bg-card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="p-2 text-left font-medium">Employee</th>
                  <th className={th}>Basic</th><th className={th}>Allowances</th><th className={th}>Bonus</th>
                  <th className={th}>Gross</th><th className={th}>NSSF</th><th className={th}>SHIF</th>
                  <th className={th}>Housing</th><th className={th}>PAYE</th><th className={th}>Other ded.</th><th className={th}>Net pay</th>{locked && <th className={th}>Payslip</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map(({ l, c }) => (
                  <tr key={l.employee_id} className="border-t">
                    <td className="p-2">{names[l.employee_id] ?? "…"}</td>
                    <td className="p-2 text-right">{money(l.basic)}</td>
                    <td className="p-2 text-right">{money(l.allowances)}</td>
                    <td className="p-2 text-right">
                      {locked ? money(l.bonus) : <input type="number" min="0" step="0.01" value={l.bonus || ""} onChange={(e) => edit(l.employee_id, { bonus: Number(e.target.value) })} className={input} />}
                    </td>
                    <td className="p-2 text-right font-medium">{money(c.gross)}</td>
                    <td className="p-2 text-right">{money(c.nssf_ee)}</td>
                    <td className="p-2 text-right">{money(c.shif)}</td>
                    <td className="p-2 text-right">{money(c.ahl_ee)}</td>
                    <td className="p-2 text-right">{money(c.paye)}</td>
                    <td className="p-2 text-right">
                      {locked ? money(l.other_deductions) : <input type="number" min="0" step="0.01" value={l.other_deductions || ""} onChange={(e) => edit(l.employee_id, { other_deductions: Number(e.target.value) })} className={input} title="Loans, advances, etc." />}
                    </td>
                    <td className="p-2 text-right font-semibold">{money(c.net)}</td>
                    {locked && (
                      <td className="p-2 text-right whitespace-nowrap">
                        <button title="Download PDF" onClick={() => void openPayslip(l.employee_id)} className="p-1 hover:bg-muted rounded"><FileText className="h-4 w-4" /></button>
                        <button title={emailed[l.employee_id] === "sent" ? "Emailed - send again" : "Email payslip"} disabled={busy} onClick={() => void sendPayslips(l.employee_id)} className={`p-1 hover:bg-muted rounded ${emailed[l.employee_id] === "sent" ? "text-emerald-600" : emailed[l.employee_id] === "failed" ? "text-red-600" : ""}`}><Mail className="h-4 w-4" /></button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Rates used: NSSF {RATES.nssfRate * 100}% on pay up to KES {money(RATES.nssfUpperLimit)} (employer matches); SHIF {RATES.shifRate * 100}% (minimum KES {RATES.shifMinimum});
            Housing Levy {RATES.ahlRate * 100}% (employer matches); personal relief KES {money(RATES.personalRelief)}. NSSF, SHIF and the levy are deducted before PAYE.
          </p>
        </>
      )}

      <details className="rounded-lg border bg-card p-4">
        <summary className="text-sm font-semibold cursor-pointer">Salary setup ({onPayroll.length} on payroll)</summary>
        <p className="text-xs text-muted-foreground my-2">Basic salary comes from the HR record. Allowances are taxable monthly extras (housing, transport…).</p>
        <div className="divide-y text-sm">
          {Object.keys(names).sort((a, b) => names[a].localeCompare(names[b])).map((id) => {
            const s = staff.find((x) => x.employee_id === id) ?? {};
            return <SetupRow key={id} id={id} name={names[id]} s={s} onSave={saveSetup} />;
          })}
        </div>
      </details>

      {runs.length > 0 && (
        <div className="text-xs text-muted-foreground">
          Past runs: {runs.map((r) => `${String(r.period).slice(0, 7)} (${r.status})`).join(" · ")}
        </div>
      )}
    </div>
  );
}

function SetupRow({ id, name, s, onSave }: { id: string; name: string; s: any; onSave: (id: string, p: any) => void }) {
  const [basic, setBasic] = useState(s.gross_salary ?? "");
  const [allow, setAllow] = useState(s.fixed_allowances ?? 0);
  const [on, setOn] = useState(s.on_payroll ?? true);
  const input = "h-8 px-2 border rounded-md bg-background text-sm text-right w-28";
  return (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <div className="flex-1 min-w-40">{name}</div>
      <label className="text-xs text-muted-foreground">Basic <input type="number" min="0" step="0.01" value={basic} onChange={(e) => setBasic(e.target.value)} className={input} /></label>
      <label className="text-xs text-muted-foreground">Allowances <input type="number" min="0" step="0.01" value={allow} onChange={(e) => setAllow(e.target.value)} className={input} /></label>
      <label className="text-xs inline-flex items-center gap-1"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> On payroll</label>
      <button onClick={() => onSave(id, { gross_salary: basic === "" ? null : Number(basic), fixed_allowances: Number(allow) || 0, on_payroll: on })} className="px-3 h-8 rounded-md border text-sm">Save</button>
    </div>
  );
}
