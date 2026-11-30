import { useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2, Circle, Plus, Pencil } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { notifyUser } from "@/lib/notify";
import { formatDate } from "@/lib/format";
import { ModalForm } from "@/components/modal-form";
import { CompletionInvoiceDialog } from "@/components/completion-invoice-dialog";

const EMPTY = { id: "", client_id: "", title: "", owner_id: "", due_date: "", description: "" };
const FIELD = "w-full h-9 px-3 rounded-md border bg-background text-sm";
const db = supabase as any;
const isDone = (p: any) => p.status === "completed" || p.stage === "closed";
const today = () => new Date().toLocaleDateString("en-CA");

/** Client ICT work: who owns it, what is next, and an invoice when it is finished. */
export function IctProjects() {
  const { access } = useAuth();
  const canEdit = access("ict") === "full";
  const [rows, setRows] = useState<any[]>([]);
  const [clients, setClients] = useState<{ id: string; company_name: string }[]>([]);
  const [people, setPeople] = useState<{ id: string; full_name: string | null }[]>([]);
  const [assignable, setAssignable] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [step, setStep] = useState({ title: "", due_date: "", assigned_to: "" });
  const [invoiceFor, setInvoiceFor] = useState<any>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    const [p, c, s, r] = await Promise.all([
      db
        .from("service_projects")
        .select("*, clients(company_name), service_milestones(*)")
        .eq("module", "ict")
        .order("due_date", { ascending: true, nullsFirst: false }),
      supabase.from("clients").select("id, company_name").order("company_name"),
      supabase.from("profiles").select("id, full_name").order("full_name"),
      // Only these roles can open ICT projects, so only they can own work here.
      supabase
        .from("user_roles")
        .select("user_id")
        .in("role", ["director", "admin", "ict_officer"]),
    ]);
    if (p.error) toast.error(p.error.message);
    setRows(p.data ?? []);
    setClients(c.data ?? []);
    setPeople(s.data ?? []);
    setAssignable(new Set((r.data ?? []).map((x) => x.user_id)));
  }
  useEffect(() => {
    void load();
  }, []);
  useLiveRefresh(["service_projects", "service_milestones"], load);

  const nameOf = (id?: string | null) => people.find((p) => p.id === id)?.full_name ?? null;
  const stepsOf = (p: any) =>
    [...(p.service_milestones ?? [])].sort(
      (a, b) =>
        String(a.due_date ?? "9999").localeCompare(String(b.due_date ?? "9999")) ||
        String(a.created_at).localeCompare(String(b.created_at)),
    );
  const project = rows.find((p) => p.id === openId) ?? null;

  async function run(query: any) {
    const { error } = await query;
    if (error) toast.error(error.message);
    await load();
    return !error;
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form || saving) return;
    setSaving(true);
    const payload = {
      client_id: form.client_id,
      title: form.title.trim(),
      owner_id: form.owner_id || null,
      due_date: form.due_date || null,
      description: form.description.trim() || null,
    };
    const previousOwner = rows.find((p) => p.id === form.id)?.owner_id ?? null;
    const ok = await run(
      form.id
        ? db.from("service_projects").update(payload).eq("id", form.id)
        : db
            .from("service_projects")
            .insert({ ...payload, module: "ict", status: "in_progress", stage: "kickoff" }),
    );
    setSaving(false);
    if (!ok) return;
    if (payload.owner_id && payload.owner_id !== previousOwner) {
      await notifyUser({
        user_id: payload.owner_id,
        type: "project_assigned",
        title: "ICT project assigned to you",
        body: payload.title,
        link: "/ict",
      });
    }
    setForm(null);
  }

  async function addStep(e: React.FormEvent) {
    e.preventDefault();
    if (!project || !step.title.trim()) return;
    const ok = await run(
      db
        .from("service_milestones")
        .insert({
          project_id: project.id,
          title: step.title.trim(),
          due_date: step.due_date || null,
          assigned_to: step.assigned_to || project.owner_id || null,
        }),
    );
    if (ok) setStep({ title: "", due_date: "", assigned_to: "" });
  }

  const progress = (p: any) => {
    const s = stepsOf(p);
    return s.length ? `${s.filter((x) => x.done).length} of ${s.length} steps` : "No steps yet";
  };
  const late = (due?: string | null) => !!due && due < today();

  const visible = rows.filter((p) => showDone || !isDone(p));

  return (
    <div className="space-y-3">
      {!project ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={showDone}
                onChange={(e) => setShowDone(e.target.checked)}
              />{" "}
              Show completed
            </label>
            {canEdit && (
              <button
                onClick={() => setForm(EMPTY)}
                className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm inline-flex items-center gap-2"
              >
                <Plus className="h-4 w-4" /> New project
              </button>
            )}
          </div>
          <div className="bg-card border rounded-lg divide-y">
            {visible.length === 0 && (
              <div className="py-10 text-center text-sm text-muted-foreground">
                No {showDone ? "" : "open "}projects.
              </div>
            )}
            {visible.map((p) => {
              const next = stepsOf(p).find((x) => !x.done);
              return (
                <button
                  key={p.id}
                  onClick={() => setOpenId(p.id)}
                  className="w-full text-left p-3 flex flex-wrap items-center gap-x-4 gap-y-1 hover:bg-muted/30"
                >
                  <span className="flex-1 min-w-[14rem]">
                    <span className="block font-medium text-sm">{p.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      {p.clients?.company_name} · {nameOf(p.owner_id) ?? "No owner"}
                    </span>
                    {!isDone(p) && next && (
                      <span className="block text-xs">Next: {next.title}</span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground">{progress(p)}</span>
                  <span
                    className={`text-xs ${!isDone(p) && late(p.due_date) ? "text-destructive font-semibold" : "text-muted-foreground"}`}
                  >
                    {isDone(p)
                      ? "Completed"
                      : p.due_date
                        ? `Due ${formatDate(p.due_date)}`
                        : "No due date"}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <>
          <button
            onClick={() => setOpenId(null)}
            className="text-sm text-muted-foreground inline-flex items-center gap-1 hover:text-foreground"
          >
            <ArrowLeft className="h-3 w-3" /> All projects
          </button>
          <div className="bg-card border rounded-lg p-4 space-y-4">
            <div className="flex flex-wrap justify-between gap-3">
              <div>
                <h2 className="font-semibold">{project.title}</h2>
                <div className="text-xs text-muted-foreground">
                  {project.clients?.company_name} · {nameOf(project.owner_id) ?? "No owner"} ·{" "}
                  {project.due_date ? `due ${formatDate(project.due_date)}` : "no due date"} ·{" "}
                  {isDone(project) ? "completed" : progress(project)}
                </div>
                {project.description && (
                  <p className="text-sm mt-2 whitespace-pre-wrap">{project.description}</p>
                )}
              </div>
              {canEdit && !isDone(project) && (
                <div className="flex gap-2 h-fit">
                  <button
                    onClick={() =>
                      setForm({
                        id: project.id,
                        client_id: project.client_id,
                        title: project.title,
                        owner_id: project.owner_id ?? "",
                        due_date: project.due_date ?? "",
                        description: project.description ?? "",
                      })
                    }
                    className="h-8 px-3 rounded-md border text-xs inline-flex items-center gap-1"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button
                    onClick={() => {
                      // An invoice is required before client work can be closed (also enforced in the database).
                      if (!project.invoice_id) setInvoiceFor(project);
                      else
                        void run(
                          db
                            .from("service_projects")
                            .update({
                              status: "completed",
                              stage: "closed",
                              closed_at: new Date().toISOString(),
                            })
                            .eq("id", project.id),
                        );
                    }}
                    className="h-8 px-3 rounded-md bg-primary text-primary-foreground text-xs"
                  >
                    Complete project
                  </button>
                </div>
              )}
            </div>

            <ul className="space-y-1">
              {stepsOf(project).map((s) => (
                <li key={s.id} className="flex items-center gap-2 text-sm">
                  <button
                    disabled={!canEdit || isDone(project)}
                    onClick={() =>
                      void run(
                        db
                          .from("service_milestones")
                          .update({
                            done: !s.done,
                            completed_at: s.done ? null : new Date().toISOString(),
                          })
                          .eq("id", s.id),
                      )
                    }
                    title={s.done ? "Mark as not done" : "Mark as done"}
                    className="disabled:opacity-50"
                  >
                    {s.done ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                    ) : (
                      <Circle className="h-5 w-5 text-muted-foreground" />
                    )}
                  </button>
                  <span
                    className={`flex-1 min-w-0 break-words ${s.done ? "line-through text-muted-foreground" : ""}`}
                  >
                    {s.title}
                  </span>
                  <span
                    className={`text-xs text-right ${!s.done && late(s.due_date) ? "text-destructive font-medium" : "text-muted-foreground"}`}
                  >
                    {[nameOf(s.assigned_to), s.due_date ? formatDate(s.due_date) : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
            {canEdit && !isDone(project) && (
              <form onSubmit={addStep} className="flex flex-wrap gap-2">
                <input
                  required
                  value={step.title}
                  onChange={(e) => setStep({ ...step, title: e.target.value })}
                  placeholder="Add a step"
                  className="h-9 px-3 rounded-md border bg-background text-sm flex-1 min-w-[12rem]"
                />
                <input
                  type="date"
                  value={step.due_date}
                  onChange={(e) => setStep({ ...step, due_date: e.target.value })}
                  className="h-9 px-2 rounded-md border bg-background text-sm"
                  aria-label="Step due date"
                />
                <select
                  value={step.assigned_to || project.owner_id || ""}
                  onChange={(e) => setStep({ ...step, assigned_to: e.target.value })}
                  className="h-9 px-2 rounded-md border bg-background text-sm max-w-[11rem]"
                  aria-label="Step owner"
                >
                  <option value="">Nobody yet</option>
                  {people
                    .filter((p) => assignable.has(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                </select>
                <button className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm">
                  Add
                </button>
              </form>
            )}
          </div>
        </>
      )}

      {form && (
        <ModalForm
          title={form.id ? "Edit project" : "New project"}
          onClose={() => setForm(null)}
          onSubmit={save}
        >
          <select
            required
            value={form.client_id}
            onChange={(e) => setForm({ ...form, client_id: e.target.value })}
            className={FIELD}
            aria-label="Client"
          >
            <option value="">Choose a client</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.company_name}
              </option>
            ))}
          </select>
          <input
            required
            placeholder="Project title"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            className={FIELD}
          />
          <label className="block text-xs text-muted-foreground">
            Owner
            <select
              required
              value={form.owner_id}
              onChange={(e) => setForm({ ...form, owner_id: e.target.value })}
              className={`mt-1 ${FIELD}`}
            >
              <option value="">Choose a person</option>
              {people
                .filter((p) => assignable.has(p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name}
                  </option>
                ))}
            </select>
          </label>
          <label className="block text-xs text-muted-foreground">
            Due date
            <input
              required
              type="date"
              value={form.due_date}
              onChange={(e) => setForm({ ...form, due_date: e.target.value })}
              className={`mt-1 ${FIELD}`}
            />
          </label>
          <textarea
            rows={3}
            placeholder="Scope (optional)"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            className="w-full px-3 py-2 rounded-md border bg-background text-sm"
          />
          <button
            disabled={saving}
            className="w-full h-10 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </ModalForm>
      )}

      <CompletionInvoiceDialog
        open={!!invoiceFor}
        onOpenChange={(o) => {
          if (!o) setInvoiceFor(null);
        }}
        source="service_projects"
        sourceId={invoiceFor?.id ?? ""}
        clientName={invoiceFor?.clients?.company_name}
        defaultDescription={invoiceFor ? `ICT — ${invoiceFor.title}` : ""}
        onInvoiced={async () => {
          await run(
            db
              .from("service_projects")
              .update({ status: "completed", stage: "closed", closed_at: new Date().toISOString() })
              .eq("id", invoiceFor.id),
          );
        }}
      />
    </div>
  );
}
