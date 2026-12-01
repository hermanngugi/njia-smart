import { useState } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { ModalForm } from "@/components/modal-form";
import {
  BUTTON,
  CARD,
  db,
  FIELD,
  progressOf,
  type Person,
  type Target,
  type WorkLog,
} from "./shared";

/** Monthly targets. Directors set them; Admins can read them. */
export function Targets({
  people,
  logs,
  targets,
  month,
  isDirector,
  reload,
}: {
  people: Person[];
  logs: WorkLog[];
  targets: Target[];
  month: string;
  isDirector: boolean;
  reload: () => void;
}) {
  const [form, setForm] = useState({ user_id: "", title: "", target_qty: "" });
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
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
    setOpen(false);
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
        <div className="flex justify-end">
          <button
            className={`${BUTTON} inline-flex items-center gap-2`}
            onClick={() => setOpen(true)}
          >
            <Plus className="h-4 w-4" /> Add target
          </button>
        </div>
      )}
      {open && (
        <ModalForm title="Add target" onClose={() => setOpen(false)} onSubmit={addTarget}>
          <label className="block text-xs space-y-1">
            <span>Person</span>
            <select
              className={FIELD}
              value={form.user_id}
              onChange={(e) => setForm({ ...form, user_id: e.target.value })}
            >
              <option value="">Choose…</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name ?? p.id}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs space-y-1">
            <span>Target for this month</span>
            <input
              className={FIELD}
              placeholder="e.g. Social media posts"
              maxLength={200}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </label>
          <label className="block text-xs space-y-1">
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
          <button className={`${BUTTON} w-full`} disabled={saving}>
            Add target
          </button>
        </ModalForm>
      )}
      <section className={`${CARD} overflow-x-auto`}>
        {targets.length === 0 ? (
          <p className="text-sm text-muted-foreground">No targets for this month.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground border-b">
              <tr>
                <th className="py-2 px-2 text-left">Person</th>
                <th className="py-2 px-2 text-left">Target</th>
                <th className="py-2 px-2 text-right">Verified</th>
                <th className="py-2 px-2 text-right">Waiting</th>
                {isDirector && <th />}
              </tr>
            </thead>
            <tbody>
              {[...targets]
                .sort((a, b) => nameOf(a.user_id).localeCompare(nameOf(b.user_id)))
                .map((t) => {
                  const { verified, waiting } = progressOf(t.id, logs);
                  return (
                    <tr key={t.id} className="border-b last:border-0">
                      <td className="py-2 px-2 whitespace-nowrap">{nameOf(t.user_id)}</td>
                      <td className="py-2 px-2">{t.title}</td>
                      <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">
                        {verified}/{t.target_qty}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{waiting}</td>
                      {isDirector && (
                        <td className="py-2 px-2 text-right">
                          <button
                            className="text-xs text-destructive hover:underline"
                            onClick={() => removeTarget(t)}
                          >
                            Remove
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
