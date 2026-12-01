import { useState } from "react";
import { toast } from "sonner";
import { SummaryItem } from "./daily-summary";
import { TargetBar } from "./entry";
import {
  BUTTON,
  CARD,
  db,
  FIELD,
  type Person,
  type Summary,
  type Target,
  type WorkLog,
} from "./shared";

/** Director / Admin view of the month: targets, verified work and summaries. */
export function TeamWork({
  people,
  logs,
  targets,
  summaries,
  month,
  isDirector,
  reload,
}: {
  people: Person[];
  logs: WorkLog[];
  targets: Target[];
  summaries: Summary[];
  month: string;
  isDirector: boolean;
  reload: () => void;
}) {
  const [form, setForm] = useState({ user_id: "", title: "", target_qty: "" });
  const [saving, setSaving] = useState(false);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.full_name ?? "Unknown";

  async function addTarget(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const qty = Number(form.target_qty);
    if (!form.user_id || !form.title.trim() || !(qty >= 1))
      return toast.error("Choose a person, name the target and give a quantity.");
    setSaving(true);
    const { error } = await db.from("work_targets").insert({
      user_id: form.user_id,
      period: `${month}-01`,
      title: form.title.trim(),
      target_qty: qty,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    setForm({ ...form, title: "", target_qty: "" });
    reload();
  }

  async function removeTarget(t: Target) {
    if (!window.confirm(`Remove the target "${t.title}"? Logged work is kept.`)) return;
    const { error } = await db.from("work_targets").delete().eq("id", t.id);
    if (error) return toast.error(error.message);
    reload();
  }

  return (
    <div className="space-y-4">
      {isDirector && (
        <form onSubmit={addTarget} className={`${CARD} flex flex-wrap gap-2 items-end`}>
          <label className="text-xs space-y-1 flex-1 min-w-[10rem]">
            <span>Person</span>
            <select
              className={FIELD}
              value={form.user_id}
              onChange={(e) => setForm({ ...form, user_id: e.target.value })}
            >
              <option value="">Choose…</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs space-y-1 flex-[2] min-w-[12rem]">
            <span>Target for this month</span>
            <input
              className={FIELD}
              placeholder="e.g. Social media posts"
              maxLength={200}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </label>
          <label className="text-xs space-y-1 w-24">
            <span>Quantity</span>
            <input
              type="number"
              min={1}
              max={10000}
              className={FIELD}
              value={form.target_qty}
              onChange={(e) => setForm({ ...form, target_qty: e.target.value })}
            />
          </label>
          <button className={BUTTON} disabled={saving}>
            Add target
          </button>
        </form>
      )}

      <div className="grid gap-4 md:grid-cols-2 items-start">
        {people.map((p) => {
          const theirs = logs.filter((l) => l.user_id === p.id);
          const goals = targets.filter((t) => t.user_id === p.id);
          const count = (s: WorkLog["status"]) => theirs.filter((l) => l.status === s).length;
          return (
            <section key={p.id} className={`${CARD} space-y-2`}>
              <h3 className="font-semibold text-sm">{p.full_name}</h3>
              <p className="text-xs text-muted-foreground">
                Entries: {count("approved")} verified · {count("submitted")} waiting ·{" "}
                {count("returned")} returned
              </p>
              {goals.map((t) => (
                <div key={t.id}>
                  <TargetBar target={t} logs={theirs} />
                  {isDirector && (
                    <button
                      className="text-xs text-destructive hover:underline"
                      onClick={() => removeTarget(t)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </section>
          );
        })}
      </div>

      <section className={CARD}>
        <h2 className="font-semibold text-sm">Daily summaries ({summaries.length})</h2>
        {summaries.length === 0 && (
          <p className="text-sm text-muted-foreground py-3">None this month.</p>
        )}
        <ul className="divide-y">
          {summaries.map((s) => (
            <SummaryItem
              key={`${s.user_id}-${s.summary_date}`}
              summary={s}
              who={nameOf(s.user_id)}
            />
          ))}
        </ul>
      </section>
    </div>
  );
}
