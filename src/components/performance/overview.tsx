import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { SummaryItem } from "@/components/work/daily-summary";
import {
  all,
  CARD,
  db,
  FIELD,
  monthRange,
  nairobiToday,
  progressOf,
  type Person,
  type Summary,
  type Target,
  type WorkLog,
} from "@/components/work/shared";
import { AREAS, type WorkType } from "@/components/work/work-types";
import {
  firstMonth,
  MIN_SAMPLE,
  monthly,
  rate,
  shiftMonth,
  type Item,
  type Month,
  type SendBack,
} from "./metrics";
import { Records } from "./records";

const label = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

type Data = {
  month: string;
  items: Item[];
  sendBacks: SendBack[];
  targets: Target[];
  logs: WorkLog[];
  summaries: Summary[];
};

const HEAD = ["Open", "Overdue", "Completed", "Points", "On time", "Sent back"];

/** The figures for one row, in the order of HEAD. A dash means nothing was recorded. */
function cells(m: Month): (string | number)[] {
  if (!m.hasData) return HEAD.map(() => "–");
  const p = rate(m.onTime, m.withDue);
  const onTime = p !== null ? `${p}%` : m.withDue ? `${m.onTime}/${m.withDue}` : "–";
  return [m.open, m.overdue, m.completed, m.points, onTime, m.sentBack];
}

/** One numbers-only summary per month. Details open only when a name is chosen. */
export function Overview({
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
  const today = nairobiToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [area, setArea] = useState("");
  // null: nothing chosen. "" everyone, "none" unowned, otherwise a person's id.
  const [chosen, setChosen] = useState<string | null>(null);
  const [data, setData] = useState<Data | null>(null);

  const load = useCallback(async () => {
    const [first, last] = monthRange(month);
    try {
      const [items, sendBacks, targets, logs, summaries] = await Promise.all([
        all<Item>(() =>
          db
            .from("work_items")
            .select(
              "source, source_id, area, owner_id, original_due, completed_at, created_at, points",
            )
            .is("removed_at", null)
            .eq("cancelled", false)
            .order("source")
            .order("source_id"),
        ),
        all<SendBack>(() =>
          db
            .from("work_item_events")
            .select("source, source_id, created_at")
            .eq("kind", "sent_back")
            .order("id"),
        ),
        all<Target>(() => db.from("work_targets").select("*").eq("period", first).order("id")),
        all<WorkLog>(() =>
          db.from("work_logs").select("*").not("target_id", "is", null).order("id"),
        ),
        all<Summary>(() =>
          db
            .from("daily_summaries")
            .select("*")
            .gte("summary_date", first)
            .lte("summary_date", last)
            .order("summary_date", { ascending: false })
            .order("user_id"),
        ),
      ]);
      setData({ month, items, sendBacks, targets, logs, summaries });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [month]);
  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(["work_items", "work_targets", "work_logs", "daily_summaries"], load);

  const filters = (
    <div className="flex flex-wrap gap-2">
      <input
        type="month"
        aria-label="Month"
        className={`${FIELD} !w-auto`}
        value={month}
        max={today.slice(0, 7)}
        onChange={(e) => e.target.value && setMonth(e.target.value)}
      />
      <select
        className={`${FIELD} !w-auto`}
        aria-label="Area"
        value={area}
        onChange={(e) => setArea(e.target.value)}
      >
        <option value="">All areas</option>
        {Object.entries(AREAS).map(([k, name]) => (
          <option key={k} value={k}>
            {name}
          </option>
        ))}
      </select>
    </div>
  );
  if (!data || data.month !== month)
    return (
      <div className="space-y-4">
        {filters}
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );

  const since = firstMonth(data.items);
  const inArea = data.items.filter((i) => !area || i.area === area);
  const figures = (items: Item[], months: string[]) =>
    monthly(items, data.sendBacks, months, today, since);
  const targetsFor = (ids: string[]) => {
    const goals = data.targets.filter((t) => ids.includes(t.user_id));
    if (!goals.length) return "–";
    // Each target counts up to its own quantity, so overshooting one cannot hide another.
    const met = goals.reduce(
      (n, t) => n + Math.min(t.target_qty, progressOf(t.id, data.logs).verified),
      0,
    );
    return `${met}/${goals.reduce((n, t) => n + t.target_qty, 0)}`;
  };
  const summariesOf = (id: string) => data.summaries.filter((s) => s.user_id === id);

  const rows = people.map((p) => {
    const m = figures(
      inArea.filter((i) => i.owner_id === p.id),
      [month],
    )[0];
    const targets = targetsFor([p.id]);
    const summaries = summariesOf(p.id).length;
    return {
      id: p.id,
      name: p.full_name ?? "Unnamed",
      values: [...cells(m), targets, summaries],
      idle: !m.open && !m.completed && !m.sentBack && !m.overdue && targets === "–" && !summaries,
    };
  });
  const active = rows.filter((r) => !r.idle);
  const idle = rows.filter((r) => r.idle);
  const unowned = figures(
    inArea.filter((i) => !i.owner_id),
    [month],
  )[0];
  if (unowned.open || unowned.completed)
    active.push({
      id: "none",
      name: "No owner",
      values: [...cells(unowned), "–", "–"],
      idle: false,
    });
  const total = [
    ...cells(figures(inArea, [month])[0]),
    targetsFor(people.map((p) => p.id)),
    data.summaries.length,
  ];

  const chosenName =
    chosen === ""
      ? "Everyone"
      : chosen === "none"
        ? "No owner"
        : people.find((p) => p.id === chosen)?.full_name;
  const scope = inArea.filter((i) =>
    !chosen ? true : chosen === "none" ? !i.owner_id : i.owner_id === chosen,
  );
  const months = [-5, -4, -3, -2, -1, 0].map((n) => shiftMonth(month, n));

  const name = (id: string, text: string) => (
    <button
      className="text-left hover:text-primary hover:underline"
      aria-pressed={chosen === id}
      onClick={() => setChosen(chosen === id ? null : id)}
    >
      {text}
    </button>
  );

  return (
    <div className="space-y-4">
      {filters}
      <section className={CARD}>
        <Table
          head={["Person", ...HEAD, "Targets", "Summaries"]}
          rows={active.map((r) => [name(r.id, r.name), ...r.values])}
          foot={[name("", "Total"), ...total]}
          highlight={1}
        />
        {idle.length > 0 && (
          <p className="text-xs text-muted-foreground mt-2">
            Nothing recorded: {idle.map((r) => r.name).join(", ")}
          </p>
        )}
        <p className="text-xs text-muted-foreground mt-1">
          Open and overdue are as at {month === today.slice(0, 7) ? "today" : "month end"}. On time
          shows a count until {MIN_SAMPLE} items. Targets cover all areas. Choose a name for detail.
        </p>
      </section>

      {chosen !== null && (
        <section className="space-y-3" aria-label={`Detail: ${chosenName}`}>
          <div className="flex justify-between items-center gap-2">
            <h2 className="font-semibold">{chosenName}</h2>
            <button
              className="text-sm text-primary hover:underline"
              onClick={() => setChosen(null)}
            >
              Close
            </button>
          </div>
          <div className={CARD}>
            <h3 className="font-semibold text-sm">Six months</h3>
            <Table
              head={["Month", ...HEAD]}
              rows={figures(scope, months).map((m) => [label(m.month), ...cells(m)])}
            />
          </div>
          <details className={CARD}>
            <summary className="text-sm font-semibold cursor-pointer">Records</summary>
            <div className="mt-3">
              <Records
                key={`${chosen}:${month}:${area}`}
                people={people}
                types={types}
                userId={userId}
                isDirector={isDirector}
                month={month}
                area={area}
                person={chosen}
              />
            </div>
          </details>
          {chosen && chosen !== "none" && summariesOf(chosen).length > 0 && (
            <details className={CARD}>
              <summary className="text-sm font-semibold cursor-pointer">
                Daily summaries ({summariesOf(chosen).length})
              </summary>
              <ul className="divide-y">
                {summariesOf(chosen).map((s) => (
                  <SummaryItem key={s.summary_date} summary={s} />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  );
}

function Table({
  head,
  rows,
  foot,
  highlight,
}: {
  head: string[];
  rows: React.ReactNode[][];
  foot?: React.ReactNode[];
  highlight?: number; // column shown in red when above zero
}) {
  const row = (cellsOf: React.ReactNode[], key: React.Key, strong = false) => (
    <tr key={key} className={`border-b last:border-0 ${strong ? "font-semibold border-t-2" : ""}`}>
      {cellsOf.map((c, j) => (
        <td
          key={j}
          className={`py-2 px-2 whitespace-nowrap tabular-nums ${j ? "text-right" : "sticky left-0 bg-card"} ${
            highlight !== undefined && j === highlight + 1 && Number(c) > 0
              ? "text-destructive font-semibold"
              : ""
          }`}
        >
          {c}
        </td>
      ))}
    </tr>
  );
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground border-b">
          <tr>
            {head.map((h, j) => (
              <th
                key={h}
                className={`py-2 px-2 whitespace-nowrap ${j ? "text-right" : "text-left sticky left-0 bg-card"}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{rows.map((r, i) => row(r, i))}</tbody>
        {foot && <tfoot>{row(foot, "total", true)}</tfoot>}
      </table>
    </div>
  );
}
