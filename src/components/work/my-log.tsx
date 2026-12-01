import { useState } from "react";
import { toast } from "sonner";
import { Entry, TargetBar } from "./entry";
import { WorkTypeSelect, type WorkType } from "./work-types";
import {
  addDays,
  AREA,
  BUTTON,
  CARD,
  db,
  FIELD,
  nairobiToday,
  type Target,
  type WorkLog,
} from "./shared";

const empty = () => ({
  id: "",
  work_date: nairobiToday(),
  title: "",
  details: "",
  quantity: "1",
  target_id: "",
  work_type_id: "",
  evidence_url: "",
});

/** Log work done outside the other modules, and follow your monthly targets. */
export function MyLog({
  logs,
  targets,
  types,
  month,
  userId,
  reload,
}: {
  logs: WorkLog[];
  targets: Target[];
  types: WorkType[];
  month: string;
  userId: string;
  reload: () => void;
}) {
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const today = nairobiToday();
  const mine = logs.filter((l) => l.user_id === userId);
  const myTargets = targets.filter((t) => t.user_id === userId);
  // A target only counts work dated in its own month.
  const choices = form.work_date.startsWith(month) ? myTargets : [];
  const set = (key: keyof ReturnType<typeof empty>, value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const link = form.evidence_url.trim();
    if (!form.title.trim()) return toast.error("Say what you did.");
    if (types.length && !form.work_type_id) return toast.error("Choose the type of work.");
    if (link && !/^https?:\/\//i.test(link))
      return toast.error("The link must start with http:// or https://");
    const row = {
      work_date: form.work_date,
      title: form.title.trim(),
      details: form.details.trim() || null,
      quantity: Number(form.quantity) || 1,
      target_id: choices.some((t) => t.id === form.target_id) ? form.target_id : null,
      evidence_url: link || null,
      // Left out until the catalogue is available, so logging never depends on it.
      ...(types.length ? { work_type_id: form.work_type_id || null } : {}),
    };
    setSaving(true);
    const { data, error } = form.id
      ? await db.from("work_logs").update(row).eq("id", form.id).select("id")
      : await db
          .from("work_logs")
          .insert({ ...row, user_id: userId })
          .select("id");
    setSaving(false);
    if (error) return toast.error(error.message);
    if (!data?.length) return toast.error("This entry can no longer be changed.");
    toast.success("Sent for verification");
    setForm(empty());
    reload();
  }

  async function remove(log: WorkLog) {
    if (!window.confirm(`Delete "${log.title}"?`)) return;
    const { data, error } = await db.from("work_logs").delete().eq("id", log.id).select("id");
    if (error) return toast.error(error.message);
    if (!data?.length) toast.error("Verified work cannot be deleted.");
    if (form.id === log.id) setForm(empty());
    reload();
  }

  function edit(log: WorkLog) {
    setForm({
      id: log.id,
      work_date: log.work_date,
      title: log.title,
      details: log.details ?? "",
      quantity: String(log.quantity),
      target_id: log.target_id ?? "",
      work_type_id: log.work_type_id ?? "",
      evidence_url: log.evidence_url ?? "",
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_1fr] items-start">
      <form onSubmit={save} className={`${CARD} space-y-3`}>
        <h2 className="font-semibold text-sm">{form.id ? "Edit entry" : "Log work"}</h2>
        <label className="block text-xs space-y-1">
          <span>What did you do?</span>
          <input
            className={FIELD}
            value={form.title}
            maxLength={200}
            onChange={(e) => set("title", e.target.value)}
          />
        </label>
        {types.length > 0 && (
          <div className="text-xs space-y-1">
            <span>Type of work</span>
            <WorkTypeSelect
              types={types}
              value={form.work_type_id}
              onChange={(id) => set("work_type_id", id)}
            />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-xs space-y-1">
            <span>Date</span>
            <input
              type="date"
              required
              className={FIELD}
              value={form.work_date}
              min={form.id ? undefined : addDays(today, -31)}
              max={today}
              onChange={(e) => set("work_date", e.target.value)}
            />
          </label>
          <label className="block text-xs space-y-1">
            <span>Quantity</span>
            <input
              type="number"
              min={1}
              max={1000}
              required
              className={FIELD}
              value={form.quantity}
              onChange={(e) => set("quantity", e.target.value)}
            />
          </label>
        </div>
        {choices.length > 0 && (
          <label className="block text-xs space-y-1">
            <span>Counts towards</span>
            <select
              className={FIELD}
              value={form.target_id}
              onChange={(e) => set("target_id", e.target.value)}
            >
              <option value="">No target</option>
              {choices.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block text-xs space-y-1">
          <span>Link to evidence (post, file, page)</span>
          <input
            className={FIELD}
            placeholder="https://"
            value={form.evidence_url}
            onChange={(e) => set("evidence_url", e.target.value)}
          />
        </label>
        <label className="block text-xs space-y-1">
          <span>Details (optional)</span>
          <textarea
            rows={3}
            className={AREA}
            value={form.details}
            onChange={(e) => set("details", e.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <button className={BUTTON} disabled={saving}>
            {form.id ? "Save and resubmit" : "Submit"}
          </button>
          {form.id && (
            <button type="button" className="text-sm px-2" onClick={() => setForm(empty())}>
              Cancel
            </button>
          )}
        </div>
      </form>

      <div className="space-y-4 min-w-0">
        {myTargets.length > 0 && (
          <section className={`${CARD} space-y-3`}>
            <h2 className="font-semibold text-sm">My targets</h2>
            {myTargets.map((t) => (
              <TargetBar key={t.id} target={t} logs={mine} />
            ))}
          </section>
        )}
        <section className={CARD}>
          <h2 className="font-semibold text-sm">My entries ({mine.length})</h2>
          {mine.length === 0 && (
            <p className="text-sm text-muted-foreground py-3">Nothing logged this month.</p>
          )}
          <ul className="divide-y">
            {mine.map((l) => (
              <Entry
                key={l.id}
                log={l}
                type={types.find((t) => t.id === l.work_type_id)?.name}
                target={myTargets.find((t) => t.id === l.target_id)?.title}
              >
                {l.status !== "approved" && (
                  <div className="flex gap-3 text-xs">
                    <button className="text-primary hover:underline" onClick={() => edit(l)}>
                      Edit
                    </button>
                    <button className="text-destructive hover:underline" onClick={() => remove(l)}>
                      Delete
                    </button>
                  </div>
                )}
              </Entry>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
