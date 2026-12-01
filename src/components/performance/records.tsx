import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { formatDate } from "@/lib/format";
import {
  all,
  BUTTON,
  CARD,
  db,
  FIELD,
  monthRange,
  nairobiToday,
  addDays,
  type Person,
} from "@/components/work/shared";
import { AREAS, WorkTypeSelect, type WorkType } from "@/components/work/work-types";

type Item = {
  source: string;
  source_id: string;
  area: string;
  title: string;
  owner_id: string | null;
  created_by: string | null;
  work_type_id: string | null;
  original_due: string | null;
  current_due: string | null;
  due_changes: number;
  completed_at: string | null;
  points: number | null;
  sent_back_count: number;
  reopened_count: number;
  backfilled: boolean;
};
type Event = {
  id: number;
  kind: string;
  from_value: string | null;
  to_value: string | null;
  reason: string | null;
  actor_id: string | null;
  created_at: string;
};

const SOURCES: Record<string, string> = {
  task: "Task",
  tax_return: "Tax filing",
  audit_step: "Audit step",
  advisory_milestone: "Advisory milestone",
  service_milestone: "Service milestone",
  ict_ticket: "ICT ticket",
  work_log: "Logged work",
};
const EVENTS: Record<string, string> = {
  due_changed: "Due date changed",
  completed: "Completed",
  reopened: "Reopened",
  sent_back: "Sent back",
  owner_changed: "Owner changed",
  type_changed: "Work type changed",
};
const PAGE = 50;
const keyOf = (i: Item) => `${i.source}:${i.source_id}`;
const nairobiDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
const isLate = (i: Item) =>
  !!i.original_due &&
  (i.completed_at ? nairobiDay(i.completed_at) : nairobiToday()) > i.original_due;

/** One record per piece of work, with its history. Directors act; Admins read. */
export function Records({
  people,
  types,
  userId,
  isDirector,
}: {
  people: Person[];
  types: WorkType[];
  userId: string;
  isDirector: boolean;
}) {
  const [view, setView] = useState<"open" | "completed">("completed");
  const [month, setMonth] = useState(() => nairobiToday().slice(0, 7));
  const [person, setPerson] = useState("");
  const [area, setArea] = useState("");
  const [gap, setGap] = useState("");
  const [data, setData] = useState({ key: "", items: [] as Item[] });
  const [shown, setShown] = useState(PAGE);
  const [openKey, setOpenKey] = useState("");
  const latest = useRef(0);
  const query = `${view}:${view === "completed" ? month : ""}`;
  const nameOf = (id?: string | null) =>
    (id && people.find((p) => p.id === id)?.full_name) || "No owner";

  const load = useCallback(async () => {
    const run = ++latest.current;
    const [first, last] = monthRange(month);
    try {
      const items = await all<Item>(() => {
        const q = db.from("work_items").select("*").is("removed_at", null).eq("cancelled", false);
        const filtered =
          view === "open"
            ? q.is("completed_at", null).order("current_due", { nullsFirst: false })
            : q
                .gte("completed_at", `${first}T00:00:00+03:00`)
                .lt("completed_at", `${addDays(last, 1)}T00:00:00+03:00`)
                .order("completed_at", { ascending: false });
        return filtered.order("source").order("source_id");
      });
      if (run === latest.current) setData({ key: query, items });
    } catch (e) {
      if (run === latest.current) toast.error((e as Error).message);
    }
  }, [view, month, query]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => setShown(PAGE), [view, month, person, area, gap]);
  useLiveRefresh(["work_items"], load);

  const loading = data.key !== query;
  const items = (loading ? [] : data.items).filter(
    (i) =>
      (!person || i.owner_id === person) &&
      (!area || i.area === area) &&
      (gap !== "owner" || !i.owner_id) &&
      (gap !== "type" || !i.work_type_id) &&
      (gap !== "late" || isLate(i)),
  );
  const points = items.reduce((n, i) => n + Number(i.points ?? 0), 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <select
          className={`${FIELD} !w-auto`}
          aria-label="Open or completed"
          value={view}
          onChange={(e) => setView(e.target.value as "open" | "completed")}
        >
          <option value="completed">Completed</option>
          <option value="open">Open</option>
        </select>
        {view === "completed" && (
          <input
            type="month"
            aria-label="Month"
            className={`${FIELD} !w-auto`}
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
        )}
        <select
          className={`${FIELD} !w-auto`}
          aria-label="Person"
          value={person}
          onChange={(e) => setPerson(e.target.value)}
        >
          <option value="">Everyone</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
            </option>
          ))}
        </select>
        <select
          className={`${FIELD} !w-auto`}
          aria-label="Area"
          value={area}
          onChange={(e) => setArea(e.target.value)}
        >
          <option value="">All areas</option>
          {Object.entries(AREAS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <select
          className={`${FIELD} !w-auto`}
          aria-label="Needs attention"
          value={gap}
          onChange={(e) => setGap(e.target.value)}
        >
          <option value="">All records</option>
          <option value="owner">No owner</option>
          <option value="type">No work type</option>
          <option value="late">Past original due date</option>
        </select>
      </div>
      <p className="text-sm text-muted-foreground">
        {loading
          ? "Loading…"
          : `${items.length} record${items.length === 1 ? "" : "s"}${view === "completed" ? ` · ${points} points` : ""}`}
      </p>
      <div className={`${CARD} !py-0`}>
        <ul className="divide-y">
          {items.slice(0, shown).map((i) => {
            const key = keyOf(i);
            return (
              <li key={key} className="py-3 text-sm">
                <button
                  className="w-full text-left flex flex-wrap justify-between gap-2"
                  aria-expanded={openKey === key}
                  onClick={() => setOpenKey(openKey === key ? "" : key)}
                >
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{i.title}</span>
                    <span className="block text-xs text-muted-foreground">
                      {[
                        SOURCES[i.source],
                        nameOf(i.owner_id),
                        types.find((t) => t.id === i.work_type_id)?.name ?? "No work type",
                        i.source === "task" && i.created_by === i.owner_id ? "Self-given" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="text-xs text-right">
                    {i.completed_at && (
                      <span className="block">
                        Done {formatDate(i.completed_at)} · {i.points ?? "no"} points
                      </span>
                    )}
                    <span className={`block ${isLate(i) ? "text-destructive font-semibold" : ""}`}>
                      {i.original_due ? `Due ${formatDate(i.original_due)}` : "No due date"}
                    </span>
                    <span className="block text-muted-foreground">
                      {[
                        i.due_changes ? `date moved ${i.due_changes}×` : null,
                        i.sent_back_count ? `sent back ${i.sent_back_count}×` : null,
                        i.reopened_count ? `reopened ${i.reopened_count}×` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </button>
                {openKey === key && (
                  <Detail
                    item={i}
                    types={types}
                    nameOf={nameOf}
                    canAct={isDirector && i.owner_id !== userId}
                    reload={load}
                  />
                )}
              </li>
            );
          })}
        </ul>
        {!loading && items.length === 0 && (
          <p className="text-sm text-muted-foreground py-6">No records.</p>
        )}
      </div>
      {items.length > shown && (
        <button
          className="text-sm text-primary hover:underline"
          onClick={() => setShown(shown + PAGE)}
        >
          Show more
        </button>
      )}
    </div>
  );
}

function Detail({
  item,
  types,
  nameOf,
  canAct,
  reload,
}: {
  item: Item;
  types: WorkType[];
  nameOf: (id?: string | null) => string;
  canAct: boolean;
  reload: () => void;
}) {
  const [events, setEvents] = useState<Event[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const loadEvents = useCallback(async () => {
    const { data, error } = await db
      .from("work_item_events")
      .select("*")
      .eq("source", item.source)
      .eq("source_id", item.source_id)
      .order("id", { ascending: false })
      .limit(100);
    if (error) toast.error(error.message);
    setEvents(data ?? []);
  }, [item.source, item.source_id]);
  useEffect(() => {
    void loadEvents();
  }, [loadEvents, item]);

  async function call(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true);
    const { error } = await db.rpc(fn, {
      _source: item.source,
      _id: item.source_id,
      ...args,
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(done);
    setReason("");
    reload();
    loadEvents();
  }

  const value = (e: Event, v: string | null) =>
    e.kind === "owner_changed" ? nameOf(v) : e.kind === "due_changed" && !v ? "none" : v;

  return (
    <div className="mt-3 space-y-3 border-l-2 pl-3">
      {canAct && (
        <div className="flex flex-wrap gap-2 items-center">
          <WorkTypeSelect
            types={types}
            value={item.work_type_id ?? ""}
            className={`${FIELD} !w-auto`}
            onChange={(id) => id && call("set_work_item_type", { _type: id }, "Work type set")}
          />
          {item.source !== "work_log" && item.owner_id && (
            <>
              <input
                className={`${FIELD} !w-auto flex-1 min-w-[12rem]`}
                placeholder="What needs correcting?"
                aria-label="Reason for sending back"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button
                className={BUTTON}
                disabled={busy || !reason.trim()}
                onClick={() => call("send_back_work_item", { _reason: reason }, "Sent back")}
              >
                Send back
              </button>
              <p className="w-full text-xs text-muted-foreground">
                Sending back records it and tells the owner. It does not change the item's status.
              </p>
            </>
          )}
        </div>
      )}
      {item.backfilled && (
        <p className="text-xs text-muted-foreground">
          This work existed before record keeping began, so earlier changes are not shown.
        </p>
      )}
      {events.length === 0 && <p className="text-xs text-muted-foreground">No changes recorded.</p>}
      <ul className="space-y-1 text-xs">
        {events.map((e) => (
          <li key={e.id} className="break-words">
            <span className="font-medium">{EVENTS[e.kind] ?? e.kind}</span>
            {["due_changed", "owner_changed", "type_changed"].includes(e.kind) &&
              `: ${value(e, e.from_value) ?? "none"} → ${value(e, e.to_value) ?? "none"}`}
            {e.reason && `: ${e.reason}`}
            <span className="text-muted-foreground">
              {" "}
              · {formatDate(e.created_at)}
              {e.actor_id ? ` · by ${nameOf(e.actor_id)}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
