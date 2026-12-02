import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ModalForm } from "@/components/modal-form";
import { AREA, BUTTON, db, FIELD, nairobiToday } from "@/components/work/shared";
import { quarterEnded, quarterName, recentQuarters } from "./quarters";

type Measures = {
  timeliness: { on_time: number; due: number; rating: number | null };
  quality: { clean: number; checked: number; rating: number | null };
  output: {
    points: number;
    expected: number | null;
    met: number;
    target: number;
    rating: number | null;
  };
};
type Appraisal = {
  user_id: string;
  expected_points: number | null;
  discipline: number;
  judgement: number;
  note: string;
  measures: Measures;
  weights: { covered: number };
  proposed: number | null;
  status: "draft" | "confirmed" | "released";
  score: number | null;
  reason: string | null;
  updated_at: string;
};
type Preview = { user_id: string; full_name: string | null; measures: Measures };
const WEIGHTS = [
  ["timeliness", "Timeliness"],
  ["quality", "Quality"],
  ["output", "Output"],
  ["discipline", "Discipline"],
  ["judgement", "Judgement"],
] as const;
type Settings = Record<(typeof WEIGHTS)[number][0] | "min_items", number>;

const STATUS = { draft: "Draft", confirmed: "Confirmed", released: "Released" };
const num = (n: number | null | undefined) => (n == null ? "–" : Number(n).toFixed(1));
const SECOND = "h-10 px-3 rounded-md border text-sm w-full disabled:opacity-50";

/** Quarterly scores. Directors rate, confirm and release; Admins read. */
export function Appraisals({ isDirector }: { isDirector: boolean }) {
  const quarters = recentQuarters(nairobiToday());
  const [quarter, setQuarter] = useState(quarters[0]);
  const [data, setData] = useState({
    quarter: "",
    people: [] as Preview[],
    rows: [] as Appraisal[],
    settings: null as Settings | null,
  });
  const [openId, setOpenId] = useState("");
  const [weightsOpen, setWeightsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const latest = useRef(0);

  const load = useCallback(async () => {
    const run = ++latest.current;
    const [preview, rows, settings] = await Promise.all([
      db.rpc("appraisal_preview", { _quarter: quarter }),
      db.from("appraisals").select("*").eq("quarter", quarter),
      db.from("appraisal_settings").select("*").maybeSingle(),
    ]);
    if (run !== latest.current) return;
    const error = preview.error ?? rows.error ?? settings.error;
    setFailed(error?.message ?? "");
    if (!error)
      setData({ quarter, people: preview.data, rows: rows.data, settings: settings.data });
  }, [quarter]);
  useEffect(() => {
    void load();
  }, [load]);

  /** Runs one database action and reloads. True when it worked. */
  async function call(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true);
    const { error } = await db.rpc(fn, args);
    if (error) toast.error(error.message);
    else toast.success(done);
    await load();
    setBusy(false);
    return !error;
  }

  const current = data.quarter === quarter;
  const rowOf = (id: string) => data.rows.find((r) => r.user_id === id);
  const confirmed = current
    ? data.rows.filter(
        (r) => r.status === "confirmed" && data.people.some((p) => p.user_id === r.user_id),
      )
    : [];
  const person = current ? data.people.find((p) => p.user_id === openId) : undefined;

  async function releaseAll() {
    if (
      !window.confirm(
        `Release ${confirmed.length} confirmed score(s)? Each person will see their own score.`,
      )
    )
      return;
    setBusy(true);
    let sent = 0;
    for (const r of confirmed) {
      const { error } = await db.rpc("release_appraisal", {
        _user: r.user_id,
        _quarter: quarter,
        _seen: r.updated_at,
      });
      if (error) toast.error(error.message);
      else sent++;
    }
    if (sent) toast.success(`Released ${sent}`);
    await load();
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select
          className={`${FIELD} !w-auto`}
          aria-label="Quarter"
          value={quarter}
          onChange={(e) => {
            setOpenId("");
            setQuarter(e.target.value);
          }}
        >
          {quarters.map((q) => (
            <option key={q} value={q}>
              {quarterName(q)}
            </option>
          ))}
        </select>
        {isDirector && current && (
          <div className="flex gap-2">
            <button
              className="h-9 px-3 rounded-md border text-sm hover:bg-muted"
              onClick={() => setWeightsOpen(true)}
            >
              Weights
            </button>
            {confirmed.length > 0 && (
              <button className={BUTTON} disabled={busy} onClick={releaseAll}>
                Release confirmed ({confirmed.length})
              </button>
            )}
          </div>
        )}
      </div>

      {failed ? (
        <p className="text-sm text-destructive">Could not load appraisals: {failed}</p>
      ) : !current ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <div className="bg-card border rounded-lg p-4">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground border-b">
                <tr>
                  <th className="py-2 px-2 text-left sticky left-0 bg-card">Person</th>
                  {WEIGHTS.map(([k, label]) => (
                    <th key={k} className="py-2 px-2 text-right">
                      {label}
                    </th>
                  ))}
                  <th className="py-2 px-2 text-right">Proposed</th>
                  <th className="py-2 px-2 text-right">Score</th>
                  <th className="py-2 px-2 text-left">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map((p) => {
                  const a = rowOf(p.user_id);
                  // A saved appraisal keeps the figures the Director saw.
                  const m = a?.measures ?? p.measures;
                  const cells = [
                    num(m.timeliness.rating),
                    num(m.quality.rating),
                    num(m.output.rating),
                    num(a?.discipline),
                    num(a?.judgement),
                    num(a?.proposed),
                  ];
                  return (
                    <tr key={p.user_id} className="border-b last:border-0">
                      <td className="py-2 px-2 whitespace-nowrap sticky left-0 bg-card">
                        <button
                          className="text-left hover:text-primary hover:underline"
                          onClick={() => setOpenId(p.user_id)}
                        >
                          {p.full_name ?? "Unnamed"}
                        </button>
                      </td>
                      {cells.map((c, i) => (
                        <td key={i} className="py-2 px-2 text-right tabular-nums">
                          {c}
                        </td>
                      ))}
                      <td className="py-2 px-2 text-right tabular-nums font-semibold">
                        {a?.score ?? "–"}
                      </td>
                      <td className="py-2 px-2 text-xs">{a ? STATUS[a.status] : "Not started"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground mt-2">
            Ratings are out of 10. A dash means not enough to measure. Staff see only their released
            score. Your own appraisal is not listed.
          </p>
        </div>
      )}

      {person && (
        <Detail
          // Starts again from the stored values after every save or status change.
          key={`${quarter}:${person.user_id}:${rowOf(person.user_id)?.updated_at}`}
          person={person}
          saved={rowOf(person.user_id)}
          quarter={quarter}
          isDirector={isDirector}
          busy={busy}
          call={call}
          onClose={() => setOpenId("")}
        />
      )}
      {weightsOpen && data.settings && (
        <Weights
          settings={data.settings}
          busy={busy}
          call={call}
          onClose={() => setWeightsOpen(false)}
        />
      )}
    </div>
  );
}

type Call = (fn: string, args: Record<string, unknown>, done: string) => Promise<boolean>;

function Detail({
  person,
  saved,
  quarter,
  isDirector,
  busy,
  call,
  onClose,
}: {
  person: Preview;
  saved?: Appraisal;
  quarter: string;
  isDirector: boolean;
  busy: boolean;
  call: Call;
  onClose: () => void;
}) {
  const initial = {
    expected: saved?.expected_points?.toString() ?? "",
    discipline: saved?.discipline.toString() ?? "",
    judgement: saved?.judgement.toString() ?? "",
    note: saved?.note ?? "",
  };
  const [form, setForm] = useState(initial);
  const [chosen, setChosen] = useState("");
  const [reason, setReason] = useState("");
  const proposedScore = saved?.proposed != null ? Math.max(1, Math.round(saved.proposed)) : null;
  const score = chosen || (proposedScore?.toString() ?? "");
  const editable = isDirector && saved?.status !== "released";
  // Typed changes must be saved before a score can be confirmed against them.
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const ended = quarterEnded(quarter, nairobiToday());
  const m = saved?.measures ?? person.measures;
  const id = { _user: person.user_id, _quarter: quarter };
  const set = (key: keyof typeof initial, value: string) => {
    setForm({ ...form, [key]: value });
    setChosen("");
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editable || busy) return;
    if (form.discipline === "" || form.judgement === "" || !form.note.trim())
      return toast.error("Give both ratings and explain them.");
    await call(
      "save_appraisal",
      {
        ...id,
        _expected: form.expected ? Number(form.expected) : null,
        _discipline: Number(form.discipline),
        _judgement: Number(form.judgement),
        _note: form.note,
        _seen: saved?.updated_at ?? null,
      },
      "Ratings saved",
    );
  }

  const facts = [
    ["On time", `${m.timeliness.on_time}/${m.timeliness.due}`],
    ["Not redone", `${m.quality.clean}/${m.quality.checked}`],
    [
      "Points",
      m.output.expected ? `${m.output.points}/${m.output.expected}` : String(m.output.points),
    ],
    ["Targets", m.output.target ? `${m.output.met}/${m.output.target}` : "–"],
  ];

  return (
    <ModalForm
      title={`${person.full_name ?? "Unnamed"} · ${quarterName(quarter)}`}
      onClose={onClose}
      onSubmit={save}
      maxWidth="max-w-lg"
    >
      <dl className="grid grid-cols-4 gap-2 text-center">
        {facts.map(([k, v]) => (
          <div key={k} className="rounded-md border p-2">
            <dt className="text-[11px] text-muted-foreground">{k}</dt>
            <dd className="text-sm font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>

      {editable ? (
        <>
          <div className="grid grid-cols-3 gap-2">
            {(["discipline", "judgement"] as const).map((k) => (
              <label key={k} className="block text-xs space-y-1 capitalize">
                <span>{k} (0–10)</span>
                <input
                  type="number"
                  min={0}
                  max={10}
                  required
                  className={FIELD}
                  value={form[k]}
                  onChange={(e) => set(k, e.target.value)}
                />
              </label>
            ))}
            <label className="block text-xs space-y-1">
              <span>Expected points</span>
              <input
                type="number"
                min={1}
                step="any"
                className={FIELD}
                placeholder="Optional"
                value={form.expected}
                onChange={(e) => set("expected", e.target.value)}
              />
            </label>
          </div>
          <label className="block text-xs space-y-1">
            <span>Why these ratings?</span>
            <textarea
              rows={3}
              required
              className={AREA}
              value={form.note}
              onChange={(e) => set("note", e.target.value)}
            />
          </label>
          {saved?.status === "confirmed" && (
            <p className="text-xs text-muted-foreground">Saving again returns it to draft.</p>
          )}
          <button className={saved && !dirty ? SECOND : `${BUTTON} w-full`} disabled={busy}>
            {saved ? "Save again" : "Save ratings"}
          </button>
        </>
      ) : saved ? (
        <p className="text-sm whitespace-pre-wrap">
          Discipline {saved.discipline}, judgement {saved.judgement}. {saved.note}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">No ratings yet.</p>
      )}

      {saved && (
        <div className="border-t pt-3 space-y-2">
          <p className="text-sm">
            Proposed: <strong>{num(saved.proposed)}</strong>
            <span className="text-xs text-muted-foreground">
              {saved.proposed == null
                ? " (nothing could be measured)"
                : ` (uses ${saved.weights.covered}% of the weights)`}
            </span>
          </p>
          {saved.score != null && (
            <p className="text-sm">
              {STATUS[saved.status]} score: <strong>{saved.score}/10</strong>
              {saved.reason ? ` · ${saved.reason}` : ""}
            </p>
          )}
          {isDirector && saved.status === "draft" && !ended && (
            <p className="text-xs text-muted-foreground">
              Scores can be confirmed after the quarter ends.
            </p>
          )}
          {isDirector && saved.status === "draft" && ended && (
            <>
              <div className="grid grid-cols-[6rem_1fr] gap-2">
                <select
                  className={FIELD}
                  aria-label="Score"
                  value={score}
                  onChange={(e) => setChosen(e.target.value)}
                >
                  <option value="">Score</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
                <input
                  className={FIELD}
                  aria-label="Reason"
                  // Enter must not submit the ratings form and discard the score.
                  onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                  placeholder="Reason, if not the proposed score"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
              <button
                type="button"
                className={`${BUTTON} w-full`}
                disabled={busy || dirty || !score}
                onClick={() =>
                  call(
                    "confirm_appraisal",
                    { ...id, _score: Number(score), _reason: reason, _seen: saved.updated_at },
                    "Score confirmed",
                  )
                }
              >
                Confirm score
              </button>
            </>
          )}
          {isDirector && saved.status === "confirmed" && (
            <button
              type="button"
              className={`${BUTTON} w-full`}
              disabled={busy || dirty}
              onClick={() =>
                call("release_appraisal", { ...id, _seen: saved.updated_at }, "Score released")
              }
            >
              Release to this person
            </button>
          )}
          {isDirector && saved.status === "released" && (
            <div className="flex gap-2">
              <input
                className={FIELD}
                aria-label="Reason for withdrawing"
                onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                placeholder="Reason for withdrawing"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button
                type="button"
                className={`${SECOND} !w-auto`}
                disabled={busy || !reason.trim()}
                onClick={async () => {
                  if (await call("withdraw_appraisal", { ...id, _reason: reason }, "Withdrawn"))
                    setReason("");
                }}
              >
                Withdraw
              </button>
            </div>
          )}
        </div>
      )}
    </ModalForm>
  );
}

function Weights({
  settings,
  busy,
  call,
  onClose,
}: {
  settings: Settings;
  busy: boolean;
  call: Call;
  onClose: () => void;
}) {
  const [form, setForm] = useState(settings);
  const total = WEIGHTS.reduce((n, [k]) => n + Number(form[k]), 0);
  const field = (key: keyof Settings, label: string, min: number, max: number) => (
    <label key={key} className="flex items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <input
        type="number"
        required
        min={min}
        max={max}
        className={`${FIELD} !w-24`}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })}
      />
    </label>
  );
  return (
    <ModalForm
      title="Weights"
      onClose={onClose}
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await call(
          "save_appraisal_settings",
          {
            _timeliness: form.timeliness,
            _quality: form.quality,
            _output: form.output,
            _discipline: form.discipline,
            _judgement: form.judgement,
            _min_items: form.min_items,
          },
          "Weights saved",
        );
        if (ok) onClose();
      }}
    >
      {WEIGHTS.map(([k, label]) => field(k, `${label} %`, 0, 100))}
      {field("min_items", "Items needed to measure", 1, 1000)}
      <p className={`text-xs ${total === 100 ? "text-muted-foreground" : "text-destructive"}`}>
        Total {total}% (must be 100). Saved appraisals keep their weights until saved again.
      </p>
      <button className={`${BUTTON} w-full`} disabled={busy || total !== 100}>
        Save weights
      </button>
    </ModalForm>
  );
}
