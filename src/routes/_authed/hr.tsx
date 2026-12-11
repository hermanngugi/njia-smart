import { createFileRoute, Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { openStoredFile } from "@/lib/client-files";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { useAuth, ROLE_LABELS, type AppRole } from "@/lib/auth";
import { isHrManager } from "@/lib/permissions";
import { formatDate } from "@/lib/format";
import { PayrollRuns } from "@/components/payroll-runs";
import { Plus, X, Download, FileText, CheckCircle2, XCircle, Trash2 } from "lucide-react";

export const Route = createFileRoute("/_authed/hr")({
  head: () => ({
    meta: [
      { title: "HR & Employees | G.K Nahashon & Company" },
      {
        name: "description",
        content: "Employee records, documents, leave management and payslips.",
      },
    ],
  }),
  validateSearch: (s: Record<string, unknown>): { tab?: "payroll" } =>
    s.tab === "payroll" ? { tab: "payroll" } : {},
  component: HrRoute,
});

// /hr/$id (an employee record) is a child route of /hr. Without an <Outlet />
// the parent keeps rendering the directory and the record never opens, so show
// the child whenever one is matched and the directory otherwise.
function HrRoute() {
  const childMatches = useChildMatches();
  if (childMatches.length > 0) return <Outlet />;
  return <HrPage />;
}

type Tab = "My HR" | "Approvals" | "Staff" | "Payroll";

function money(n: number, currency = "KES") {
  return (
    `${currency} ` +
    Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

function HrPage() {
  const { user, isAdmin, roles: myRoles } = useAuth();
  const isDirector = myRoles.includes("director");
  const isHrMgr = isHrManager(myRoles);
  // The staff list is for HR managers; directors and admins also see leave history there.
  const seesStaff = isHrMgr || isAdmin || isDirector;
  const search0 = Route.useSearch();
  const [tab, setTab] = useState<Tab>(
    search0.tab === "payroll" && isAdmin ? "Payroll" : seesStaff ? "Staff" : "My HR",
  );
  const [search, setSearch] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  const [profiles, setProfiles] = useState<any[]>([]);
  // Everyone a leave request can nominate as reliever (any staff member, any role).
  const [relievers, setRelievers] = useState<
    { id: string; full_name: string | null; job_title?: string | null; roles?: string[] }[]
  >([]);
  const [rolesByUser, setRolesByUser] = useState<Record<string, string[]>>({});
  const [employment, setEmployment] = useState<Record<string, any>>({});

  const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
  const [myRequests, setMyRequests] = useState<any[]>([]);
  const [myBalances, setMyBalances] = useState<any[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<any[]>([]);
  const [leaveRecords, setLeaveRecords] = useState<any[]>([]);
  const [myPayslips, setMyPayslips] = useState<any[]>([]);

  const [loading, setLoading] = useState(true);
  const [reqForm, setReqForm] = useState<any>({
    leave_type_id: "",
    start_date: "",
    end_date: "",
    reason: "",
    reliever_id: "",
  });
  const [reqOpen, setReqOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [decideNotes, setDecideNotes] = useState<Record<string, string>>({});

  async function load() {
    setLoading(true);
    const [p, ur, he, lt, lr, bal, ps, rel] = await Promise.all([
      supabase.from("profiles").select("*").order("full_name"),
      supabase.from("user_roles").select("*"),
      supabase.from("hr_employment").select("*"),
      supabase.from("leave_types").select("*").eq("active", true).order("sort_order"),
      supabase
        .from("leave_requests")
        .select("*, profiles!leave_requests_employee_id_fkey(full_name)")
        .is("archived_at", null)
        .order("created_at", { ascending: false }),
      supabase.from("leave_balances").select("*"),
      supabase.from("payslips").select("*").order("period", { ascending: false }),
      (supabase as any).rpc("list_leave_relievers"),
    ]);
    const byUser: Record<string, string[]> = {};
    (ur.data ?? []).forEach((r: any) => {
      (byUser[r.user_id] ??= []).push(r.role);
    });
    setRolesByUser(byUser);
    setProfiles(p.data ?? []);
    // Reliever list comes from a role-independent function; fall back to the profiles list
    // if it isn't installed yet.
    setRelievers(
      !rel.error && Array.isArray(rel.data)
        ? rel.data
        : (p.data ?? [])
            .filter((x: any) => x.id !== user?.id)
            .map((x: any) => ({ id: x.id, full_name: x.full_name })),
    );
    setEmployment(Object.fromEntries((he.data ?? []).map((e: any) => [e.employee_id, e])));
    setLeaveTypes(lt.data ?? []);
    setMyBalances((bal.data ?? []).filter((b: any) => b.employee_id === user?.id));
    setMyRequests((lr.data ?? []).filter((r: any) => r.employee_id === user?.id));
    setLeaveRecords(
      (lr.data ?? []).filter((r: any) => ["approved", "rejected"].includes(r.status)),
    );
    setPendingApprovals(
      (lr.data ?? []).filter((r: any) => {
        if (r.employee_id === user?.id) return false;
        // Matches the database: only the reliever takes step one.
        if (r.status === "pending") return r.reliever_id === user?.id;
        if (r.status === "reliever_approved") return isAdmin;
        return false;
      }),
    );
    setMyPayslips((ps.data ?? []).filter((s: any) => s.employee_id === user?.id));
    setLoading(false);
  }
  useEffect(() => {
    if (user) load();
  }, [user?.id, isAdmin, isDirector]);

  // Gender-restricted leave types (maternity/paternity) are only offered to
  // employees whose recorded gender matches. No gender on file = not offered.
  const myGender: string | undefined = user ? employment[user.id]?.gender : undefined;
  const eligibleLeaveTypes = useMemo(
    () => leaveTypes.filter((t) => !t.eligible_gender || t.eligible_gender === myGender),
    [leaveTypes, myGender],
  );
  const hiddenRestrictedTypes = leaveTypes.length - eligibleLeaveTypes.length;

  const nameOf = (id?: string | null) => profiles.find((p) => p.id === id)?.full_name;
  const typeOf = (id: string) => leaveTypes.find((t) => t.id === id)?.name || "Leave";
  const q = search.trim().toLowerCase();
  const staff = profiles.filter(
    (p) =>
      !q ||
      [p.full_name, p.job_title, p.department].some((v) =>
        String(v ?? "")
          .toLowerCase()
          .includes(q),
      ),
  );
  const tabs: Tab[] = [
    "My HR",
    ...(pendingApprovals.length ? ["Approvals" as const] : []),
    ...(seesStaff ? ["Staff" as const] : []),
    ...(isAdmin ? ["Payroll" as const] : []),
  ];
  // Approvals disappears once the last request is decided.
  const current: Tab = tabs.includes(tab) ? tab : "My HR";

  async function submitLeaveRequest(e: React.FormEvent) {
    e.preventDefault();
    if (
      !reqForm.leave_type_id ||
      !reqForm.start_date ||
      !reqForm.end_date ||
      !reqForm.reliever_id
    ) {
      toast.error("Pick a leave type, both dates, and a reliever");
      return;
    }
    setBusy(true);
    const { error } = await supabase.rpc("request_leave", {
      _leave_type_id: reqForm.leave_type_id,
      _start_date: reqForm.start_date,
      _end_date: reqForm.end_date,
      _reason: reqForm.reason || null,
      _reliever_id: reqForm.reliever_id,
    });
    setBusy(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Leave request submitted");
      setReqOpen(false);
      setReqForm({ leave_type_id: "", start_date: "", end_date: "", reason: "", reliever_id: "" });
      load();
    }
  }

  async function cancelRequest(id: string) {
    if (!confirm("Cancel this leave request?")) return;
    const { error } = await supabase
      .from("leave_requests")
      .update({ status: "cancelled" })
      .eq("id", id);
    if (error) toast.error(error.message);
    else {
      toast.success("Request cancelled");
      load();
    }
  }

  async function decide(id: string, approve: boolean) {
    setBusy(true);
    const { error } = await supabase.rpc("decide_leave_request", {
      _id: id,
      _approve: approve,
      _notes: decideNotes[id] || undefined,
    });
    setBusy(false);
    if (error) toast.error(error.message);
    else {
      toast.success(approve ? "Request approved" : "Request rejected");
      load();
    }
  }

  async function deleteLeaveRecord(id: string) {
    if (!confirm("Archive this finalized leave record? It will be retained for audit.")) return;
    setBusy(true);
    const { error } = await supabase.rpc("delete_leave_record", { _id: id });
    setBusy(false);
    if (error) toast.error(error.message);
    else {
      toast.success("Leave record archived");
      await load();
    }
  }

  async function downloadPayslip(path: string) {
    await openStoredFile("payslips", path, 60);
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">HR & Employees</h1>
        <p className="text-sm text-muted-foreground">
          Employee records, documents, leave and payslips — all in one place.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 border-b">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-2 text-sm border-b-2 transition-colors ${current === t ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {t}
            {t === "Approvals" ? ` (${pendingApprovals.length})` : ""}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-muted-foreground">Loading…</p>}

      {!loading && current === "My HR" && (
        <div className="space-y-4 max-w-3xl">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {myBalances.map((b) => (
              <div key={b.leave_type_id} className="bg-card border rounded-lg p-3">
                <div className="text-xs text-muted-foreground">{b.leave_type_name}</div>
                <div className="text-lg font-bold">{b.remaining_days}</div>
                <div className="text-xs text-muted-foreground">of {b.entitled_days} days left</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {user && (
              <Link
                to="/hr/$id"
                params={{ id: user.id }}
                className="text-sm text-primary hover:underline"
              >
                My details and documents
              </Link>
            )}
            <button
              onClick={() => setReqOpen(true)}
              className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm inline-flex items-center gap-2"
            >
              <Plus className="h-4 w-4" /> Request leave
            </button>
          </div>

          <section className="bg-card border rounded-lg p-4">
            <h2 className="font-semibold">My leave requests</h2>
            <div className="divide-y">
              {myRequests.length === 0 && (
                <div className="py-6 text-center text-sm text-muted-foreground">
                  No leave requests yet.
                </div>
              )}
              {myRequests.map((r) => (
                <div
                  key={r.id}
                  className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <div className="min-w-0">
                    <div>
                      {typeOf(r.leave_type_id)} · {formatDate(r.start_date)} –{" "}
                      {formatDate(r.end_date)} ({r.days}d)
                    </div>
                    {(r.decision_notes || r.reason) && (
                      <div className="text-xs text-muted-foreground break-words">
                        {r.decision_notes || r.reason}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusBadge status={r.status} />
                    {r.status === "pending" && (
                      <button
                        onClick={() => cancelRequest(r.id)}
                        className="text-destructive text-xs"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-card border rounded-lg p-4">
            <h2 className="font-semibold">My payslips</h2>
            <div className="divide-y">
              {myPayslips.length === 0 && (
                <div className="py-6 text-center text-sm text-muted-foreground">
                  No payslips published yet.
                </div>
              )}
              {myPayslips.map((s) => (
                <div
                  key={s.id}
                  className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm"
                >
                  <div className="inline-flex items-center gap-2">
                    <FileText className="h-4 w-4 text-muted-foreground" />
                    {new Date(s.period).toLocaleDateString("en-KE", {
                      month: "long",
                      year: "numeric",
                    })}{" "}
                    · Gross {money(s.gross_pay)} · Net {money(s.net_pay)}
                  </div>
                  {s.file_path && (
                    <button
                      onClick={() => downloadPayslip(s.file_path)}
                      className="text-primary text-xs inline-flex items-center gap-1"
                    >
                      <Download className="h-3 w-3" />
                      Download
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {!loading && current === "Approvals" && (
        <div className="space-y-3 max-w-3xl">
          {pendingApprovals.map((r) => (
            <div key={r.id} className="bg-card border rounded-lg p-4 space-y-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <div className="font-semibold">
                  {r.profiles?.full_name || nameOf(r.employee_id) || "—"}
                </div>
                <span className="text-xs font-medium text-primary">
                  {r.status === "reliever_approved"
                    ? "Step 2: director approval"
                    : "Step 1: reliever accepts"}
                </span>
              </div>
              <div>
                {typeOf(r.leave_type_id)} · {formatDate(r.start_date)} – {formatDate(r.end_date)} (
                {r.days}d)
              </div>
              <div className="text-xs text-muted-foreground break-words">
                Reliever: {nameOf(r.reliever_id) || "—"}
                {r.reason ? ` · Reason: ${r.reason}` : ""}
                {r.reliever_decision_notes
                  ? ` · Reliever's note: ${r.reliever_decision_notes}`
                  : ""}
              </div>
              {r.status === "reliever_approved" && (
                <div className="text-xs text-muted-foreground">Handed over: {handover(r)}</div>
              )}
              <div className="flex flex-wrap gap-2">
                <input
                  placeholder="Note (optional)"
                  value={decideNotes[r.id] || ""}
                  onChange={(e) => setDecideNotes({ ...decideNotes, [r.id]: e.target.value })}
                  className="h-9 px-3 rounded-md border bg-background text-sm w-full sm:w-auto sm:flex-1"
                />
                <button
                  disabled={busy}
                  onClick={() => decide(r.id, true)}
                  className="h-9 px-3 rounded-md bg-emerald-600 text-white text-sm inline-flex items-center gap-1"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Approve
                </button>
                <button
                  disabled={busy}
                  onClick={() => decide(r.id, false)}
                  className="h-9 px-3 rounded-md bg-destructive text-destructive-foreground text-sm inline-flex items-center gap-1"
                >
                  <XCircle className="h-4 w-4" />
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {current === "Payroll" && isAdmin && <PayrollRuns />}

      {!loading && current === "Staff" && (
        <div className="space-y-3 max-w-3xl">
          {isHrMgr && (
            <>
              <input
                type="search"
                placeholder="Search staff…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 w-full sm:w-72 px-3 rounded-md border bg-background text-sm"
              />
              <div className="bg-card border rounded-lg divide-y">
                {staff.length === 0 && (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    No staff match.
                  </div>
                )}
                {staff.map((p) => {
                  const emp = employment[p.id];
                  const detail =
                    [p.job_title, p.department].filter(Boolean).join(" · ") ||
                    (rolesByUser[p.id] || []).map((r) => ROLE_LABELS[r as AppRole] || r).join(", ");
                  return (
                    <Link
                      key={p.id}
                      to="/hr/$id"
                      params={{ id: p.id }}
                      className="flex items-center justify-between gap-2 px-4 py-3 hover:bg-muted/40"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{p.full_name || "Unnamed"}</div>
                        <div className="text-xs text-muted-foreground">{detail}</div>
                      </div>
                      {emp?.employment_status && emp.employment_status !== "active" && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-100">
                          {emp.employment_status.replace("_", " ")}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              onClick={() => setShowHistory((v) => !v)}
              aria-expanded={showHistory}
              className="text-sm text-primary hover:underline"
            >
              {showHistory ? "Hide" : "Show"} leave history ({leaveRecords.length})
            </button>
            {showHistory && (
              <button
                onClick={() => downloadLeaveRecordsCsv(leaveRecords, profiles, leaveTypes)}
                className="h-9 px-3 rounded-md border text-sm inline-flex items-center gap-2"
              >
                <Download className="h-4 w-4" /> Export CSV
              </button>
            )}
          </div>
          {showHistory && (
            <div className="bg-card border rounded-lg divide-y">
              {leaveRecords.length === 0 && (
                <div className="py-8 text-center text-sm text-muted-foreground">
                  No approved or declined leave yet.
                </div>
              )}
              {leaveRecords.map((r) => (
                <div
                  key={r.id}
                  className="px-4 py-3 flex items-start justify-between gap-3 text-sm"
                >
                  <div className="min-w-0">
                    <div className="font-medium">
                      {nameOf(r.employee_id) || r.profiles?.full_name || "—"}
                    </div>
                    <div>
                      {typeOf(r.leave_type_id)} · {formatDate(r.start_date)} –{" "}
                      {formatDate(r.end_date)} ({r.days}d)
                    </div>
                    <div className="text-xs text-muted-foreground break-words">
                      Reliever: {nameOf(r.reliever_id) || "—"} · Handed over: {handover(r)}
                      {r.decision_notes || r.reliever_decision_notes
                        ? ` · ${r.decision_notes || r.reliever_decision_notes}`
                        : ""}
                      {r.balance_reset_at ? ` · Days reset ${formatDate(r.balance_reset_at)}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge status={r.status} />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => deleteLeaveRecord(r.id)}
                      title="Archive leave record"
                      aria-label={`Archive leave record for ${nameOf(r.employee_id) || "employee"}`}
                      className="p-1 text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {reqOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setReqOpen(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitLeaveRequest}
            className="bg-card w-full max-w-md rounded-lg p-6 space-y-3"
          >
            <div className="flex justify-between">
              <h2 className="text-lg font-semibold">Request leave</h2>
              <button type="button" onClick={() => setReqOpen(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <select
              required
              value={reqForm.leave_type_id}
              onChange={(e) => setReqForm({ ...reqForm, leave_type_id: e.target.value })}
              className="w-full h-9 px-3 rounded-md border bg-background text-sm"
            >
              <option value="">Select leave type…</option>
              {eligibleLeaveTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            {hiddenRestrictedTypes > 0 && (
              <p className="text-xs text-muted-foreground">
                Maternity/Paternity leave is offered once HR has recorded your gender details.
              </p>
            )}
            <select
              required
              value={reqForm.reliever_id || ""}
              onChange={(e) => setReqForm({ ...reqForm, reliever_id: e.target.value })}
              className="w-full h-9 px-3 rounded-md border bg-background text-sm"
            >
              <option value="">Select reliever…</option>
              {relievers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name || p.id}
                  {p.job_title
                    ? ` — ${p.job_title}`
                    : p.roles?.length
                      ? ` — ${p.roles.map((r) => ROLE_LABELS[r as AppRole] ?? r).join(", ")}`
                      : ""}
                </option>
              ))}
            </select>
            {relievers.length === 0 && (
              <p className="text-xs text-destructive">
                No colleagues were found to nominate as reliever. Please refresh; if this persists,
                contact an admin.
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              Your reliever reviews first. If approved, outstanding client tasks and deadlines
              assigned to you are handed over before the director's final decision.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <input
                required
                type="date"
                value={reqForm.start_date}
                onChange={(e) => setReqForm({ ...reqForm, start_date: e.target.value })}
                className="h-9 px-3 rounded-md border bg-background text-sm"
              />
              <input
                required
                type="date"
                value={reqForm.end_date}
                onChange={(e) => setReqForm({ ...reqForm, end_date: e.target.value })}
                className="h-9 px-3 rounded-md border bg-background text-sm"
              />
            </div>
            <textarea
              placeholder="Reason (optional)"
              value={reqForm.reason}
              onChange={(e) => setReqForm({ ...reqForm, reason: e.target.value })}
              className="w-full px-3 py-2 rounded-md border bg-background text-sm"
              rows={3}
            />
            <button
              disabled={busy}
              className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium"
            >
              {busy ? "Submitting…" : "Submit request"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

const handover = (r: any) =>
  `${r.transferred_tasks_count ?? 0} tasks, ${r.transferred_tax_returns_count ?? 0} tax returns, ${r.transferred_milestones_count ?? 0} project steps`;

function downloadLeaveRecordsCsv(records: any[], profiles: any[], leaveTypes: any[]) {
  const headers = [
    "Employee",
    "Employee ID",
    "Reliever",
    "Reliever ID",
    "Leave Type",
    "Start Date",
    "End Date",
    "Days",
    "Status",
    "Reason",
    "Reliever Decision Notes",
    "Director/Admin Decision Notes",
    "Client Tasks Transferred",
    "Tax Returns Transferred",
    "Service Milestones Transferred",
    "Decision Date",
    "Request Date",
  ];
  const escape = (value: unknown) => {
    const text = value == null ? "" : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = records.map((r) => [
    profiles.find((p) => p.id === r.employee_id)?.full_name || r.profiles?.full_name || "",
    r.employee_id,
    profiles.find((p) => p.id === r.reliever_id)?.full_name || "",
    r.reliever_id,
    leaveTypes.find((t) => t.id === r.leave_type_id)?.name || "",
    r.start_date,
    r.end_date,
    r.days,
    r.status,
    r.reason,
    r.reliever_decision_notes,
    r.decision_notes,
    r.transferred_tasks_count ?? 0,
    r.transferred_tax_returns_count ?? 0,
    r.transferred_milestones_count ?? 0,
    r.decided_at,
    r.created_at,
  ]);
  const csv = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `hr-leave-records-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    pending: "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-100",
    approved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
    rejected: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
    cancelled: "bg-muted text-muted-foreground",
    reliever_approved: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
  };
  return (
    <span className={`text-xs px-2 py-0.5 rounded-full ${map[status] || "bg-muted"}`}>
      {(
        {
          pending: "Pending reliever",
          reliever_approved: "Awaiting director",
          approved: "Approved",
          rejected: "Rejected",
          cancelled: "Cancelled",
        } as Record<string, string>
      )[status] || status}
    </span>
  );
}
