import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ModalForm } from "@/components/modal-form";
import { formatDate } from "@/lib/format";
import { addDays, AREA, BUTTON, CARD, db, FIELD, nairobiToday, type Summary } from "./shared";

const FIELDS = [
  ["done", "Done"],
  ["stuck", "Stuck on"],
  ["next_up", "Next"],
] as const;
const BLANK = { done: "", stuck: "", next_up: "" };

/** What the system already recorded this person doing on one day. */
async function recordedWork(userId: string, day: string): Promise<string[]> {
  const from = `${day}T00:00:00+03:00`;
  const to = `${addDays(day, 1)}T00:00:00+03:00`;
  const between = (query: any, column: string) => query.gte(column, from).lt(column, to);
  const returns = (who: string, when: string) =>
    between(
      db.from("tax_returns").select("return_type, clients(company_name)").eq(who, userId),
      when,
    );
  const [done, updates, docs, prepared, filed] = await Promise.all([
    between(db.from("tasks").select("title").eq("completed_by", userId), "completed_at"),
    between(
      db
        .from("task_comments")
        .select("body, tasks(title)")
        .eq("author_id", userId)
        .eq("kind", "update"),
      "created_at",
    ),
    returns("docs_received_by", "docs_received_at"),
    returns("prepared_by", "prepared_at"),
    returns("filed_by", "filed_at"),
  ]);
  const failed = [done, updates, docs, prepared, filed].find((r) => r.error);
  if (failed) throw new Error(failed.error.message);
  const filing = (verb: string) => (r: any) =>
    `${verb}: ${String(r.return_type).replace(/_/g, " ").toUpperCase()} for ${r.clients?.company_name ?? "a client"}`;
  return [
    ...(done.data ?? []).map((t: any) => `Completed task: ${t.title}`),
    ...(updates.data ?? []).map((u: any) => `Update on ${u.tasks?.title ?? "a task"}: ${u.body}`),
    ...(docs.data ?? []).map(filing("Received documents")),
    ...(prepared.data ?? []).map(filing("Prepared")),
    ...(filed.data ?? []).map(filing("Filed")),
  ];
}

export function DailySummary({
  userId,
  onClose,
  onSaved,
}: {
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = nairobiToday();
  const [day, setDay] = useState(today);
  const [form, setForm] = useState(BLANK);
  const [recorded, setRecorded] = useState<string[]>([]);
  const [readyFor, setReadyFor] = useState("");
  const [saving, setSaving] = useState(false);

  // Load the saved summary and the recorded work for the chosen day.
  useEffect(() => {
    let stale = false;
    setReadyFor("");
    setForm(BLANK);
    setRecorded([]);
    (async () => {
      const { data, error } = await db
        .from("daily_summaries")
        .select("*")
        .eq("user_id", userId)
        .eq("summary_date", day)
        .maybeSingle();
      if (stale) return;
      // Leave saving disabled, so a failed load can never overwrite a saved summary.
      if (error) return toast.error(error.message);
      setForm({
        done: data?.done ?? "",
        stuck: data?.stuck ?? "",
        next_up: data?.next_up ?? "",
      });
      setReadyFor(day);
      try {
        const lines = await recordedWork(userId, day);
        if (!stale) setRecorded(lines);
      } catch (e) {
        if (!stale) toast.error((e as Error).message);
      }
    })();
    return () => {
      stale = true;
    };
  }, [userId, day]);

  function addRecorded() {
    setForm((f) => {
      const fresh = recorded.filter((line) => !f.done.includes(line));
      return { ...f, done: [f.done.trim(), ...fresh].filter(Boolean).join("\n") };
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving || readyFor !== day) return;
    if (!Object.values(form).some((v) => v.trim())) return toast.error("Write something first.");
    setSaving(true);
    const { error } = await db.from("daily_summaries").upsert(
      {
        user_id: userId,
        summary_date: day,
        done: form.done.trim() || null,
        stuck: form.stuck.trim() || null,
        next_up: form.next_up.trim() || null,
      },
      { onConflict: "user_id,summary_date" },
    );
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Summary saved");
    onSaved();
    onClose();
  }

  return (
    <ModalForm title="Daily summary" onClose={onClose} onSubmit={save}>
      <input
        type="date"
        aria-label="Summary date"
        className={FIELD}
        value={day}
        min={addDays(today, -7)}
        max={today}
        onChange={(e) => e.target.value && setDay(e.target.value)}
      />
      {recorded.length > 0 && (
        <div className="rounded-md border bg-muted/30 p-3 text-xs space-y-1">
          <div className="font-semibold">Recorded by the system</div>
          <ul className="list-disc pl-4 break-words">
            {recorded.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
          <button type="button" className="text-primary hover:underline" onClick={addRecorded}>
            Add to Done
          </button>
        </div>
      )}
      {FIELDS.map(([key, label]) => (
        <label key={key} className="block text-xs space-y-1">
          <span>{label}</span>
          <textarea
            rows={key === "done" ? 4 : 2}
            className={AREA}
            value={form[key]}
            disabled={readyFor !== day}
            onChange={(e) => setForm({ ...form, [key]: e.target.value })}
          />
        </label>
      ))}
      <button className={`${BUTTON} w-full`} disabled={saving || readyFor !== day}>
        Save summary
      </button>
      <p className="text-xs text-muted-foreground">Optional. Directors and Admins can read it.</p>
    </ModalForm>
  );
}

/** Your last 14 summaries, folded away. Nothing shows until you have one. */
export function RecentSummaries({ userId, version }: { userId: string; version: number }) {
  const [history, setHistory] = useState<Summary[]>([]);

  useEffect(() => {
    let stale = false;
    (async () => {
      const { data, error } = await db
        .from("daily_summaries")
        .select("*")
        .eq("user_id", userId)
        .order("summary_date", { ascending: false })
        .limit(14);
      if (stale) return;
      if (error) return toast.error(error.message);
      setHistory(data ?? []);
    })();
    return () => {
      stale = true;
    };
  }, [userId, version]);

  if (history.length === 0) return null;
  return (
    <details className={CARD}>
      <summary className="font-semibold text-sm cursor-pointer">My recent summaries</summary>
      <ul className="divide-y">
        {history.map((s) => (
          <SummaryItem key={s.summary_date} summary={s} />
        ))}
      </ul>
    </details>
  );
}

export function SummaryItem({ summary, who }: { summary: Summary; who?: string }) {
  return (
    <li className="py-3 text-sm">
      <div className="font-medium">
        {[who, formatDate(summary.summary_date)].filter(Boolean).join(" · ")}
      </div>
      {FIELDS.map(([key, label]) =>
        summary[key] ? (
          <p key={key} className="whitespace-pre-wrap break-words">
            <span className="text-xs text-muted-foreground">{label}: </span>
            {summary[key]}
          </p>
        ) : null,
      )}
    </li>
  );
}
