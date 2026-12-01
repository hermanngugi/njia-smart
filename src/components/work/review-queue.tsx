import { useState } from "react";
import { toast } from "sonner";
import { Entry } from "./entry";
import type { WorkType } from "./work-types";
import { BUTTON, CARD, db, FIELD, type Target, type WorkLog } from "./shared";

/** Entries waiting for a Director. Admins can read them. */
export function ReviewQueue({
  pending,
  verified,
  targets,
  types,
  nameOf,
  userId,
  isDirector,
  reload,
}: {
  pending: WorkLog[];
  verified: WorkLog[];
  targets: Target[];
  types: WorkType[];
  nameOf: (id: string) => string;
  userId: string;
  isDirector: boolean;
  reload: () => void;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  async function review(log: WorkLog, approve: boolean) {
    const note = (notes[log.id] ?? "").trim();
    if (!approve && !note) return toast.error("Say why you are returning it.");
    setBusy(log.id);
    const { error } = await db.rpc("review_work_log", {
      _id: log.id,
      _approve: approve,
      _note: note || null,
      _seen: log.updated_at,
    });
    setBusy("");
    if (error) toast.error(error.message);
    else toast.success(approve ? "Verified" : "Returned");
    reload();
  }

  const item = (l: WorkLog) => (
    <Entry
      key={l.id}
      log={l}
      who={nameOf(l.user_id)}
      type={types.find((t) => t.id === l.work_type_id)?.name ?? "No work type"}
      target={targets.find((t) => t.id === l.target_id)?.title}
    >
      {isDirector && l.user_id !== userId && (
        <div className="flex flex-wrap gap-2 pt-1">
          <input
            className={`${FIELD} !w-auto flex-1 min-w-[12rem]`}
            placeholder={l.status === "approved" ? "Reason for returning" : "Comment"}
            aria-label="Comment"
            value={notes[l.id] ?? ""}
            onChange={(e) => setNotes({ ...notes, [l.id]: e.target.value })}
          />
          {l.status === "submitted" && (
            <button className={BUTTON} disabled={busy === l.id} onClick={() => review(l, true)}>
              Verify
            </button>
          )}
          <button
            className="h-9 px-3 rounded-md border text-sm"
            disabled={busy === l.id}
            onClick={() => review(l, false)}
          >
            Return
          </button>
        </div>
      )}
      {isDirector && l.user_id === userId && (
        <p className="text-xs text-muted-foreground">Another Director verifies your own work.</p>
      )}
    </Entry>
  );

  return (
    <div className="space-y-4">
      <section className={CARD}>
        <h2 className="font-semibold text-sm">Awaiting review ({pending.length})</h2>
        {!isDirector && <p className="text-xs text-muted-foreground">Only Directors can verify.</p>}
        {pending.length === 0 && (
          <p className="text-sm text-muted-foreground py-3">Nothing waiting.</p>
        )}
        <ul className="divide-y">{pending.map(item)}</ul>
      </section>
      {verified.length > 0 && (
        <details className={CARD}>
          <summary className="font-semibold text-sm cursor-pointer">
            Verified this month ({verified.length})
          </summary>
          <ul className="divide-y">{verified.map(item)}</ul>
        </details>
      )}
    </div>
  );
}
