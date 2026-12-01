import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { BUTTON, CARD, db, FIELD } from "@/components/work/shared";
import { AREAS, type WorkType } from "@/components/work/work-types";

type Draft = { area: string; name: string; points: string; days: string; active: boolean };
const NEW: Draft = { area: "general", name: "", points: "", days: "", active: true };

/** Work types and their points. Only Directors can change them. */
export function Catalogue({
  types,
  isDirector,
  reload,
}: {
  types: WorkType[];
  isDirector: boolean;
  reload: () => void;
}) {
  const [points, setPoints] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState<string | null>(null); // id, or "new"
  const [draft, setDraft] = useState<Draft>(NEW);
  const [saving, setSaving] = useState(false);

  const loadPoints = useCallback(async () => {
    const { data, error } = await db.from("work_type_points").select("*");
    if (error) return toast.error(error.message);
    setPoints(Object.fromEntries((data ?? []).map((p: any) => [p.work_type_id, Number(p.points)])));
  }, []);
  useEffect(() => {
    void loadPoints();
  }, [loadPoints, types]);

  const current = types.find((t) => t.id === editing);
  const builtIn = !!current?.match_key;

  function edit(t: WorkType) {
    setEditing(t.id);
    setDraft({
      area: t.area,
      name: t.name,
      points: String(points[t.id] ?? ""),
      days: String(t.target_days ?? ""),
      active: t.active,
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!draft.name.trim() || draft.points === "")
      return toast.error("Give the type a name and points.");
    setSaving(true);
    const { error } = await db.rpc("save_work_type", {
      _id: editing === "new" ? null : editing,
      _area: draft.area,
      _name: draft.name,
      _points: Number(draft.points),
      _target_days: draft.days === "" ? null : Number(draft.days),
      _active: draft.active,
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Saved");
    setEditing(null);
    reload();
    loadPoints();
  }

  const ticket = !!current?.match_key?.startsWith("ict_ticket:");
  const form = (
    <form onSubmit={save} className="flex flex-wrap gap-2 items-end py-2">
      <label className="text-xs space-y-1">
        <span>Area</span>
        <select
          className={FIELD}
          disabled={builtIn}
          value={draft.area}
          onChange={(e) => setDraft({ ...draft, area: e.target.value })}
        >
          {Object.entries(AREAS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs space-y-1 flex-1 min-w-[12rem]">
        <span>Name</span>
        <input
          className={FIELD}
          disabled={builtIn}
          value={draft.name}
          maxLength={100}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
      </label>
      <label className="text-xs space-y-1 w-24">
        <span>Points</span>
        <input
          type="number"
          min={0}
          max={1000}
          step={0.5}
          required
          className={FIELD}
          value={draft.points}
          onChange={(e) => setDraft({ ...draft, points: e.target.value })}
        />
      </label>
      {ticket && (
        <label className="text-xs space-y-1 w-28">
          <span>Days allowed</span>
          <input
            type="number"
            min={0}
            max={365}
            className={FIELD}
            value={draft.days}
            onChange={(e) => setDraft({ ...draft, days: e.target.value })}
          />
        </label>
      )}
      {!builtIn && (
        <label className="text-xs flex items-center gap-1 h-9">
          <input
            type="checkbox"
            checked={draft.active}
            onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
          />
          In use
        </label>
      )}
      <button className={BUTTON} disabled={saving}>
        Save
      </button>
      <button type="button" className="text-sm h-9 px-2" onClick={() => setEditing(null)}>
        Cancel
      </button>
    </form>
  );

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        These are starting values to adjust. New points apply to work completed from now on; points
        already earned stay as they are.
      </p>
      {isDirector && (
        <section className={CARD}>
          {editing === "new" ? (
            form
          ) : (
            <button
              className={BUTTON}
              onClick={() => {
                setEditing("new");
                setDraft(NEW);
              }}
            >
              Add work type
            </button>
          )}
        </section>
      )}
      <div className="grid gap-4 md:grid-cols-2 items-start">
        {Object.entries(AREAS).map(([area, label]) => (
          <section key={area} className={CARD}>
            <h2 className="font-semibold text-sm">{label}</h2>
            <ul className="divide-y">
              {types
                .filter((t) => t.area === area)
                .map((t) => (
                  <li key={t.id} className="text-sm">
                    {editing === t.id ? (
                      form
                    ) : (
                      <div className="flex justify-between gap-2 py-2">
                        <span className={t.active ? "" : "line-through text-muted-foreground"}>
                          {t.name}
                          {t.target_days != null && (
                            <span className="text-xs text-muted-foreground">
                              {" "}
                              · {t.target_days} days
                            </span>
                          )}
                        </span>
                        <span className="whitespace-nowrap">
                          {points[t.id] ?? "–"} pts
                          {isDirector && (
                            <button
                              className="ml-3 text-xs text-primary hover:underline"
                              onClick={() => edit(t)}
                            >
                              Edit
                            </button>
                          )}
                        </span>
                      </div>
                    )}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
