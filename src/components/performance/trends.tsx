import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import {
  all,
  CARD,
  db,
  FIELD,
  nairobiToday,
  progressOf,
  type Person,
  type Target,
  type WorkLog,
} from "@/components/work/shared";
import { AREAS } from "@/components/work/work-types";
import {
  baseline,
  firstMonth,
  MIN_SAMPLE,
  monthly,
  rate,
  shiftMonth,
  type Item,
  type Month,
  type SendBack,
} from "./metrics";

const label = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });

type Data = {
  month: string;
  items: Item[];
  sendBacks: SendBack[];
  targets: Target[];
  logs: WorkLog[];
};

/** Month-by-month figures for the firm, an area or one person. Directors and Admins only. */
export function Trends({ people }: { people: Person[] }) {
  const today = nairobiToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [area, setArea] = useState("");
  const [person, setPerson] = useState("");
  const [data, setData] = useState<Data | null>(null);

  const load = useCallback(async () => {
    try {
      const [items, sendBacks, targets, logs] = await Promise.all([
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
        all<Target>(() =>
          db.from("work_targets").select("*").eq("period", `${month}-01`).order("id"),
        ),
        all<WorkLog>(() =>
          db.from("work_logs").select("*").not("target_id", "is", null).order("id"),
        ),
      ]);
      setData({ month, items, sendBacks, targets, logs });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [month]);
  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(["work_items", "work_targets", "work_logs"], load);

  if (!data || data.month !== month)
    return <p className="text-sm text-muted-foreground">Loading…</p>;

  const since = firstMonth(data.items);
  const months = [-5, -4, -3, -2, -1, 0].map((n) => shiftMonth(month, n));
  const figures = (items: Item[]) => monthly(items, data.sendBacks, months, today, since);
  const inArea = data.items.filter((i) => !area || i.area === area);
  const scope = inArea.filter((i) => !person || i.owner_id === person);
  const series = figures(scope);
  const now = series[5];
  const before = series.slice(2, 5);
  const pct = rate(now.onTime, now.withDue);
  const compare = (pick: (m: Month) => number) => {
    const avg = baseline(before, pick);
    return avg === null ? "No earlier months to compare" : `Previous months averaged ${avg}`;
  };
  const unowned = inArea.filter((i) => !i.owner_id && !i.completed_at).length;
  const scopeName = person ? people.find((p) => p.id === person)?.full_name : "Everyone";

  const rows = people.map((p) => {
    const s = figures(inArea.filter((i) => i.owner_id === p.id));
    const goals = data.targets.filter((t) => t.user_id === p.id);
    const wanted = goals.reduce((n, t) => n + t.target_qty, 0);
    // Each target counts up to its own quantity, so overshooting one cannot hide another.
    const met = goals.reduce(
      (n, t) => n + Math.min(t.target_qty, progressOf(t.id, data.logs).verified),
      0,
    );
    return {
      ...p,
      now: s[5],
      usual: baseline(s.slice(2, 5), (m) => m.points),
      targets: wanted ? `${met} of ${wanted}` : "–",
    };
  });

  const tiles = [
    ["Completed", String(now.completed), compare((m) => m.completed)],
    ["Points", String(now.points), compare((m) => m.points)],
    [
      "On time",
      pct === null ? "–" : `${pct}%`,
      pct === null
        ? `${now.onTime} of ${now.withDue}; a percentage needs ${MIN_SAMPLE}`
        : `${now.onTime} of ${now.withDue} by the original due date`,
    ],
    ["Sent back", String(now.sentBack), compare((m) => m.sentBack)],
    [
      "Overdue",
      String(now.overdue),
      month === today.slice(0, 7) ? "Unfinished today" : "Unfinished at month end",
    ],
  ];

  return (
    <div className="space-y-4">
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
      </div>

      {!now.hasData && (
        <p className="text-sm text-muted-foreground">Nothing was recorded for this month.</p>
      )}
      <div className="grid gap-3 grid-cols-2 lg:grid-cols-5">
        {tiles.map(([name, value, note]) => (
          <div key={name} className={CARD}>
            <div className="text-xs text-muted-foreground">{name}</div>
            <div className="text-2xl font-bold">{now.hasData ? value : "–"}</div>
            {now.hasData && <div className="text-[11px] text-muted-foreground">{note}</div>}
          </div>
        ))}
      </div>
      {unowned > 0 && !person && (
        <p className="text-sm">
          <span className="font-semibold">Unfinished items with no owner: {unowned}.</span> They
          count in the totals but not against any person.
        </p>
      )}

      <h2 className="font-semibold text-sm">Six months: {scopeName}</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <Trend title="Points completed" series={series} value={(m) => m.points} />
        <Trend
          title="On time (%)"
          series={series}
          value={(m) => rate(m.onTime, m.withDue)}
          max={100}
          note={`Blank where fewer than ${MIN_SAMPLE} dated items were completed.`}
        />
        <Trend title="Times sent back" series={series} value={(m) => m.sentBack} />
        <Trend
          title="Overdue work"
          series={series}
          value={(m) => m.overdue}
          note="Past months are estimates from the dates on record."
        />
      </div>
      <details className={CARD}>
        <summary className="text-sm font-semibold cursor-pointer">
          Show the six months as a table
        </summary>
        <Table
          head={["Month", "Completed", "Points", "On time", "Sent back", "Overdue"]}
          rows={series.map((m) => [
            label(m.month),
            ...(m.hasData
              ? [m.completed, m.points, `${m.onTime} of ${m.withDue}`, m.sentBack, m.overdue]
              : ["–", "–", "–", "–", "–"]),
          ])}
        />
      </details>

      <section className={CARD}>
        <h2 className="font-semibold text-sm">
          Team, {label(month)}
          {area ? `, ${AREAS[area]}` : ""}
        </h2>
        <p className="text-xs text-muted-foreground">
          Listed by name, not ranked. Roles differ, so compare people with their own past months.
          Targets cover all areas.
        </p>
        <Table
          head={[
            "Person",
            "Completed",
            "Points",
            "Usual points",
            "On time",
            "Sent back",
            "Overdue",
            "Targets",
          ]}
          rows={rows.map((r) => {
            const p = rate(r.now.onTime, r.now.withDue);
            return [
              <button
                key="name"
                className="font-medium hover:text-primary text-left"
                onClick={() => {
                  setPerson(r.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
              >
                {r.full_name}
              </button>,
              ...(r.now.hasData
                ? [
                    r.now.completed,
                    r.now.points,
                    r.usual ?? "–",
                    p === null ? `${r.now.onTime} of ${r.now.withDue}` : `${p}%`,
                    r.now.sentBack,
                    r.now.overdue,
                  ]
                : ["–", "–", "–", "–", "–", "–"]),
              r.targets,
            ];
          })}
        />
      </section>
    </div>
  );
}

function Trend({
  title,
  series,
  value,
  max,
  note,
}: {
  title: string;
  series: Month[];
  value: (m: Month) => number | null;
  max?: number;
  note?: string;
}) {
  const points = series.map((m) => ({
    name: label(m.month),
    value: m.hasData ? value(m) : null,
  }));
  const empty = points.every((p) => p.value === null);
  return (
    <figure className={CARD}>
      <figcaption className="text-sm font-semibold">{title}</figcaption>
      {note && <p className="text-[11px] text-muted-foreground">{note}</p>}
      {empty ? (
        <p className="h-40 flex items-center justify-center text-sm text-muted-foreground">
          Not enough data yet
        </p>
      ) : (
        <div className="h-40 mt-2" role="img" aria-label={`${title} over six months`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={points} margin={{ top: 4, right: 4, bottom: 0, left: -20 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="name"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              />
              <YAxis
                domain={[0, max ?? "auto"]}
                allowDecimals={false}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              />
              <Tooltip
                cursor={{ fill: "var(--muted)" }}
                contentStyle={{
                  background: "var(--card)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                  color: "var(--foreground)",
                  fontSize: 12,
                }}
                itemStyle={{ color: "var(--foreground)" }}
                formatter={(v: number) => [v, title]}
              />
              <Bar
                dataKey="value"
                fill="var(--primary)"
                radius={[4, 4, 0, 0]}
                maxBarSize={32}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </figure>
  );
}

function Table({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto mt-2">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground border-b">
          <tr>
            {head.map((h) => (
              <th key={h} className="py-2 pr-3 whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              {r.map((c, j) => (
                <td key={j} className="py-2 pr-3 whitespace-nowrap tabular-nums">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
