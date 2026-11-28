import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, daysUntil } from "@/lib/format";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";

export const Route = createFileRoute("/_authed/dashboard")({ component: Dashboard });

type Work = { id: string; kind: "task" | "filing"; title: string; detail: string; due: string | null; late: boolean; type?: string };
type Load = { id: string; name: string; tasks: number; filings: number; overdue: number };

const card = "bg-card border rounded-lg p-4";
const money = (n: number) => "KES " + Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isPast = (due: string | null) => { const d = daysUntil(due as string); return !!due && d !== null && d < 0; };

// Each chip opens the module that owns the engagements.
const ENGAGEMENT_LINES = [
  { key: "audit", label: "Audit", to: "/audit", module: "audit" },
  { key: "advisory", label: "Advisory", to: "/advisory", module: "advisory" },
  { key: "outsourced_accounting", label: "Outsourced Accounting", to: "/outsourced-accounting", module: "outsourced_accounting" },
  { key: "payroll_management", label: "Payroll", to: "/payroll-management", module: "payroll_management" },
  { key: "financial_business_management", label: "Financial Business Mgmt", to: "/financial-business-management", module: "financial_business_management" },
  { key: "ict", label: "ICT", to: "/ict", module: "ict_service_desk" },
] as const;

function Dashboard() {
  const { user, isAdmin, roles, access } = useAuth();
  const isDirector = roles.includes("director");
  const ictFull = access("ict_service_desk") === "full";

  const [loaded, setLoaded] = useState(false);
  const [work, setWork] = useState<Work[]>([]);
  const [approvals, setApprovals] = useState<any[]>([]);
  const [ict, setIct] = useState<{ open: number; unassigned: number; critical: number } | null>(null);
  const [team, setTeam] = useState<Load[]>([]);
  const [firm, setFirm] = useState<{ collected: number; outstanding: number; overdue: number; clients: number; engagements: Record<string, number> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  async function loadMine(uid: string) {
    const [tasks, filings, leave, desk, tickets] = await Promise.all([
      supabase.from("tasks").select("id, title, due_date, priority, status").eq("assigned_to", uid).neq("status", "done").neq("status", "cancelled" as any),
      supabase.from("tax_returns").select("id, return_type, due_date, status, clients(company_name)").eq("assigned_to", uid).neq("status", "filed"),
      supabase.from("leave_requests").select("id, employee_id, reliever_id, status, start_date, end_date, days, profiles!leave_requests_employee_id_fkey(full_name)").in("status", ["pending", "reliever_approved"]).is("archived_at", null),
      supabase.from("ict_service_desk_team").select("user_id").eq("user_id", uid).maybeSingle(),
      supabase.from("ict_tickets").select("priority, assigned_to").not("status", "in", "(Resolved,Closed)"),
    ]);
    const mine: Work[] = [
      ...(tasks.data ?? []).map((t: any): Work => ({
        id: t.id, kind: "task", title: t.title, due: t.due_date,
        detail: t.status === "waiting_on_client" ? "Task · waiting on client" : `Task · ${t.priority} priority`,
        late: t.status !== "waiting_on_client" && isPast(t.due_date),
      })),
      ...(filings.data ?? []).map((r: any): Work => ({
        id: r.id, kind: "filing", type: r.return_type, title: `${String(r.return_type).replace(/_/g, " ").toUpperCase()} filing`,
        detail: r.clients?.company_name ?? "Tax filing", due: r.due_date, late: isPast(r.due_date),
      })),
    ];
    // Overdue first, then by due date; undated work goes last.
    setWork(mine.sort((a, b) => Number(b.late) - Number(a.late) || String(a.due ?? "9999").localeCompare(String(b.due ?? "9999"))));
    // Same rule as the database: only the reliever takes step one, only a
    // director or admin takes the final step.
    setApprovals(((leave.data as any[]) ?? []).filter((r) => r.employee_id !== uid && (r.status === "pending" ? r.reliever_id === uid : isAdmin)));
    const open = (tickets.data as any[]) ?? [];
    setIct((desk.data || ictFull) && open.length
      ? { open: open.length, unassigned: open.filter((t) => !t.assigned_to).length, critical: open.filter((t) => t.priority === "Critical").length }
      : null);
  }

  async function loadTeam() {
    const [people, tasks, filings] = await Promise.all([
      supabase.from("profiles").select("id, full_name"),
      supabase.from("tasks").select("status, assigned_to, is_overdue").neq("status", "done").neq("status", "cancelled" as any),
      supabase.from("tax_returns").select("due_date, assigned_to").neq("status", "filed"),
    ]);
    const names = new Map((people.data ?? []).map((p: any) => [p.id, p.full_name]));
    const rows: Record<string, Load> = {};
    const row = (id: string) => (rows[id] ??= { id, name: names.get(id) ?? "Unknown", tasks: 0, filings: 0, overdue: 0 });
    (tasks.data ?? []).forEach((t: any) => {
      if (!t.assigned_to) return;
      const r = row(t.assigned_to);
      r.tasks++;
      if (t.is_overdue && t.status !== "waiting_on_client") r.overdue++;
    });
    (filings.data ?? []).forEach((f: any) => {
      if (!f.assigned_to) return;
      const r = row(f.assigned_to);
      r.filings++;
      if (isPast(f.due_date)) r.overdue++;
    });
    setTeam(Object.values(rows).sort((a, b) => b.overdue - a.overdue || (b.tasks + b.filings) - (a.tasks + a.filings)));
  }

  async function loadFirm() {
    // Invoices are paged so a large book isn't cut off at the 1000-row default.
    const invoices: any[] = [];
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase.from("invoices").select("total, amount_paid, status").order("id").range(from, from + 999);
      invoices.push(...((data as any[]) ?? []));
      if (!data || data.length < 1000) break;
    }
    const owed = (r: any) => Number(r.total || 0) - Number(r.amount_paid || 0);
    const count = async (q: any): Promise<number> => (await q).count ?? 0;
    const projects = (m: string) => count(supabase.from("service_projects" as any).select("id", { count: "exact", head: true }).eq("module", m).neq("status", "completed"));
    const [clients, ...counts] = await Promise.all([
      count(supabase.from("clients").select("id", { count: "exact", head: true })),
      count(supabase.from("engagements").select("id", { count: "exact", head: true }).eq("type", "audit").neq("status", "completed")),
      count(supabase.from("advisory_projects" as any).select("id", { count: "exact", head: true }).neq("status", "completed")),
      projects("outsourced_accounting"), projects("payroll_management"), projects("financial_business_management"), projects("ict"),
    ]);
    setFirm({
      clients,
      collected: invoices.reduce((s, r) => s + Number(r.amount_paid || 0), 0),
      outstanding: invoices.reduce((s, r) => s + owed(r), 0),
      overdue: invoices.filter((r) => r.status === "overdue").reduce((s, r) => s + owed(r), 0),
      engagements: Object.fromEntries(ENGAGEMENT_LINES.map((l, i) => [l.key, counts[i]])),
    });
  }

  async function load() {
    if (!user) return;
    await Promise.all([loadMine(user.id), isAdmin ? loadTeam() : null, isDirector ? loadFirm() : null]);
    setLoaded(true);
  }
  useEffect(() => { void load(); }, [user?.id, isAdmin, isDirector, ictFull]);
  useLiveRefresh(["tasks", "tax_returns", "leave_requests", "ict_tickets", "invoices", "clients", "engagements", "advisory_projects", "service_projects"], load, { enabled: !!user });

  async function decide(id: string, approve: boolean) {
    setBusy(true);
    const { error } = await supabase.rpc("decide_leave_request", { _id: id, _approve: approve, _notes: null } as any);
    setBusy(false);
    if (error) toast.error(error.message);
    else toast.success(approve ? "Request approved" : "Request rejected");
    await load();
  }

  const late = work.filter((w) => w.late).length;
  const visible = showAll ? work : work.slice(0, 8);

  return (
    <div className="dashboard-page-enter space-y-4 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold">Dashboard</h1>
        {loaded && <p className={`text-sm mt-1 ${late ? "text-destructive" : "text-muted-foreground"}`}>{late ? `${late} of your items ${late === 1 ? "is" : "are"} overdue.` : "Nothing of yours is overdue."}</p>}
      </div>

      {(approvals.length > 0 || ict) && (
        <section className={`${card} border-amber-500/50`}>
          <h2 className="font-semibold mb-1">Needs your action</h2>
          <div className="divide-y">
            {approvals.map((r) => (
              <div key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <div className="font-medium">{r.profiles?.full_name ?? "—"}: leave {formatDate(r.start_date)} – {formatDate(r.end_date)} ({r.days}d)</div>
                  <div className="text-xs text-muted-foreground">{r.status === "pending" ? "You are asked to relieve them" : "Final approval; their client work moves to the reliever"}</div>
                </div>
                <div className="flex gap-2">
                  <button disabled={busy} onClick={() => void decide(r.id, true)} className="h-8 px-3 rounded-md bg-emerald-600 text-white text-xs disabled:opacity-50">{r.status === "pending" ? "Accept" : "Approve"}</button>
                  <button disabled={busy} onClick={() => void decide(r.id, false)} className="h-8 px-3 rounded-md bg-destructive text-destructive-foreground text-xs disabled:opacity-50">{r.status === "pending" ? "Decline" : "Reject"}</button>
                </div>
              </div>
            ))}
            {ict && (
              <Link to="/ict" className="py-2 flex items-center justify-between gap-2 text-sm hover:text-primary">
                <span>{ict.open} open ICT request{ict.open === 1 ? "" : "s"} · {ict.unassigned} unassigned{ict.critical ? ` · ${ict.critical} critical` : ""}</span>
                <span className="text-xs text-primary shrink-0">Open →</span>
              </Link>
            )}
          </div>
        </section>
      )}

      <section className={card}>
        <div className="flex items-center justify-between mb-1">
          <h2 className="font-semibold">My work{work.length ? ` (${work.length})` : ""}</h2>
          <span className="flex gap-3 text-xs">
            <Link to="/tasks" search={{ status: undefined }} className="text-primary hover:underline">Tasks →</Link>
            <Link to="/tax" className="text-primary hover:underline">Tax →</Link>
          </span>
        </div>
        {!loaded && <p className="text-sm text-muted-foreground">Loading…</p>}
        {loaded && work.length === 0 && <p className="text-sm text-muted-foreground">Nothing assigned to you right now.</p>}
        <div className="divide-y">
          {visible.map((w) => {
            const d = w.due ? daysUntil(w.due) : null;
            const row = (
              <>
                <div className="min-w-0">
                  <div className="font-medium truncate">{w.title}</div>
                  <div className="text-xs text-muted-foreground truncate capitalize">{w.detail}</div>
                </div>
                <span className={`text-xs shrink-0 ${w.late ? "text-destructive font-medium" : "text-muted-foreground"}`}>
                  {d === null ? "No due date" : w.late ? `${Math.abs(d)}d overdue` : d === 0 ? "Today" : d > 0 ? `in ${d}d` : formatDate(w.due as string)}
                </span>
              </>
            );
            const cls = "py-2 flex items-center justify-between gap-2 text-sm hover:text-primary";
            return w.kind === "task"
              ? <Link key={w.id} to="/tasks" search={{ status: undefined }} className={cls}>{row}</Link>
              : <Link key={w.id} to="/tax/$type" params={{ type: w.type! }} search={{ client: undefined }} className={cls}>{row}</Link>;
          })}
        </div>
        {work.length > 8 && <button onClick={() => setShowAll((v) => !v)} className="mt-2 text-xs text-primary hover:underline">{showAll ? "Show fewer" : `Show all ${work.length}`}</button>}
      </section>

      {isAdmin && (
        <section className={card}>
          <h2 className="font-semibold mb-1">Team</h2>
          {team.length === 0 ? <p className="text-sm text-muted-foreground">No open work assigned.</p> : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground border-b">
                <tr><th className="py-2">Staff</th><th>Tasks</th><th>Filings</th><th>Overdue</th></tr>
              </thead>
              <tbody>
                {team.map((w) => (
                  <tr key={w.id} className="border-b last:border-0">
                    <td className="py-2 font-medium">{w.name}</td>
                    <td>{w.tasks}</td>
                    <td>{w.filings}</td>
                    <td className={w.overdue > 0 ? "text-destructive font-medium" : ""}>{w.overdue}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {isDirector && firm && (
        <section className={card}>
          <h2 className="font-semibold mb-2">Firm</h2>
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
            <Link to="/accounts" className="rounded-md border p-3 hover:border-primary/60"><div className="text-xs text-muted-foreground">Collected</div><div className="font-bold break-words">{money(firm.collected)}</div></Link>
            <Link to="/accounts" search={{ filter: "outstanding" }} className="rounded-md border p-3 hover:border-primary/60"><div className="text-xs text-muted-foreground">Outstanding</div><div className="font-bold break-words">{money(firm.outstanding)}</div></Link>
            <Link to="/accounts" search={{ filter: "overdue" }} className="rounded-md border p-3 hover:border-primary/60"><div className="text-xs text-muted-foreground">Overdue</div><div className={`font-bold break-words ${firm.overdue > 0 ? "text-destructive" : ""}`}>{money(firm.overdue)}</div></Link>
            <Link to="/clients" className="rounded-md border p-3 hover:border-primary/60"><div className="text-xs text-muted-foreground">Clients</div><div className="font-bold">{firm.clients}</div></Link>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Active engagements:</span>
            {ENGAGEMENT_LINES.filter((l) => access(l.module as any) !== "none" && firm.engagements[l.key] > 0).map((l) => (
              <Link key={l.key} to={l.to} className="rounded-full border px-2.5 py-1 hover:border-primary/60">{l.label} <span className="font-semibold">{firm.engagements[l.key]}</span></Link>
            ))}
            {Object.values(firm.engagements).every((n) => !n) && <span>None</span>}
          </div>
        </section>
      )}
    </div>
  );
}
