import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ModalForm } from "@/components/modal-form";
import { formatDate } from "@/lib/format";
import { TargetBar } from "./entry";
import { WorkTypeSelect, type WorkType } from "./work-types";
import {
  addDays,
  AREA,
  BUTTON,
  CARD,
  db,
  FIELD,
  nairobiToday,
  STATUS,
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

/** Your entries and targets for the month. Logging opens in a pop-up. */
export function MyLog({
  logs,
  targets,
  types,
  month,
  userId,
  adding,
  onClose,
  reload,
}: {
  logs: WorkLog[];
  targets: Target[];
  types: WorkType[];
  month: string;
  userId: string;
  adding: boolean;
  onClose: () => void;
  reload: () => void;
}) {
  const [form, setForm] = useState(empty);
  const [saving, setSaving] = useState(false);
  const today = nairobiToday();
  const mine = logs.filter((l) => l.user_id === userId);
  const myTargets = targets.filter((t) => t.user_id === userId);
  // A target only counts work dated in its own month.
  const choices = form.work_date.startsWith(month) ? myTargets : [];
  const open = adding || !!form.id;
  const close = () => {
    setForm(empty());
    onClose();
  };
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
    close();
    reload();
  }

  async function remove(log: WorkLog) {
    if (!window.confirm(`Delete "${log.title}"?`)) return;
    const { data, error } = await db.from("work_logs").delete().eq("id", log.id).select("id");
    if (error) return toast.error(error.message);
    if (!data?.length) toast.error("Verified work cannot be deleted.");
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
  }

  const label = "block text-xs space-y-1";
  return (
    <div className="space-y-4">
      {myTargets.length > 0 && (
        <section className={`${CARD} space-y-3`}>
          <h2 className="font-semibold text-sm">My targets</h2>
          {myTargets.map((t) => (
            <TargetBar key={t.id} target={t} logs={mine} />
          ))}
        </section>
      )}
      <div className="bg-card border rounded-lg overflow-x-auto">
        {mine.length === 0 ? (
          <p className="p-8 text-center text-sm text-muted-foreground">
            Nothing logged this month.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground border-b">
              <tr>
                <th className="py-2 px-3 text-left">Work</th>
                <th className="py-2 px-3 text-right">Qty</th>
                <th className="py-2 px-3 text-left">Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mine.map((l) => (
                <tr key={l.id} className="border-b last:border-0 hover:bg-muted/30 align-top">
                  <td className="py-2 px-3 break-words">
                    <span className="font-medium">{l.title}</span>
                    <div className="text-[11px] text-muted-foreground">
                      {[
                        formatDate(l.work_date),
                        types.find((t) => t.id === l.work_type_id)?.name,
                        myTargets.find((t) => t.id === l.target_id)?.title,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      {l.evidence_url && (
                        <>
                          {" · "}
                          <a
                            href={l.evidence_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary hover:underline"
                          >
                            Evidence
                          </a>
                        </>
                      )}
                    </div>
                    {l.details && (
                      <div className="text-[11px] whitespace-pre-wrap">{l.details}</div>
                    )}
                    {l.review_note && <div className="text-[11px]">Director: {l.review_note}</div>}
                  </td>
                  <td className="py-2 px-3 text-right tabular-nums">{l.quantity}</td>
                  <td className="py-2 px-3">
                    <span className={`text-[11px] px-1.5 py-0.5 rounded ${STATUS[l.status].tone}`}>
                      {STATUS[l.status].label}
                    </span>
                  </td>
                  <td className="py-2 px-2 text-right whitespace-nowrap">
                    {l.status !== "approved" && (
                      <>
                        <button
                          onClick={() => edit(l)}
                          title="Edit"
                          className="p-1 hover:text-primary"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => remove(l)}
                          title="Delete"
                          className="p-1 hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {open && (
        <ModalForm title={form.id ? "Edit entry" : "Log work"} onClose={close} onSubmit={save}>
          <label className={label}>
            <span>What did you do?</span>
            <input
              autoFocus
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
            <label className={label}>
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
            <label className={label}>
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
            <label className={label}>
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
          {/* Open when editing something that already has these, so they stay visible. */}
          <details key={form.id} open={!!(form.id && (form.evidence_url || form.details))}>
            <summary className="text-xs text-primary cursor-pointer">
              Add a link or details (optional)
            </summary>
            <div className="space-y-3 pt-3">
              <label className={label}>
                <span>Link to evidence (post, file, page)</span>
                <input
                  className={FIELD}
                  placeholder="https://"
                  value={form.evidence_url}
                  onChange={(e) => set("evidence_url", e.target.value)}
                />
              </label>
              <label className={label}>
                <span>Details</span>
                <textarea
                  rows={3}
                  className={AREA}
                  value={form.details}
                  onChange={(e) => set("details", e.target.value)}
                />
              </label>
            </div>
          </details>
          <button className={`${BUTTON} w-full`} disabled={saving}>
            {form.id ? "Save and resubmit" : "Submit"}
          </button>
        </ModalForm>
      )}
    </div>
  );
}
