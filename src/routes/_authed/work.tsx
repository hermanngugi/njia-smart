import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { DailySummary } from "@/components/work/daily-summary";
import { MyLog } from "@/components/work/my-log";
import { ReviewQueue } from "@/components/work/review-queue";
import { TeamWork } from "@/components/work/team-work";
import {
  db,
  FIELD,
  monthRange,
  nairobiToday,
  type Person,
  type Summary,
  type Target,
  type WorkLog,
} from "@/components/work/shared";

export const Route = createFileRoute("/_authed/work")({ component: WorkPage });

type Tab = "log" | "summary" | "review" | "team";
const EMPTY = {
  month: "",
  logs: [] as WorkLog[],
  pending: [] as WorkLog[],
  targets: [] as Target[],
  summaries: [] as Summary[],
  people: [] as Person[],
};

/** Reads every row, a page at a time, so a busy month is never cut off. */
async function all<T>(query: () => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

function WorkPage() {
  const { user, isAdmin, roles } = useAuth();
  const isDirector = roles.includes("director");
  const [tab, setTab] = useState<Tab>("log");
  const [month, setMonth] = useState(() => nairobiToday().slice(0, 7));
  const [data, setData] = useState(EMPTY);
  const latest = useRef(0);

  // The database decides what comes back: Directors and Admins get everyone's
  // records, other staff only their own.
  const load = useCallback(async () => {
    const run = ++latest.current;
    const [first, last] = monthRange(month);
    try {
      const [logs, pending, targets, summaries, people] = await Promise.all([
        all<WorkLog>(() =>
          db
            .from("work_logs")
            .select("*")
            .gte("work_date", first)
            .lte("work_date", last)
            .order("work_date", { ascending: false })
            .order("id"),
        ),
        // The review queue covers every month, so nothing waits unseen.
        isAdmin
          ? all<WorkLog>(() =>
              db
                .from("work_logs")
                .select("*")
                .eq("status", "submitted")
                .order("work_date")
                .order("id"),
            )
          : [],
        all<Target>(() => db.from("work_targets").select("*").eq("period", first).order("id")),
        isAdmin
          ? all<Summary>(() =>
              db
                .from("daily_summaries")
                .select("*")
                .gte("summary_date", first)
                .lte("summary_date", last)
                .order("summary_date", { ascending: false })
                .order("user_id"),
            )
          : [],
        isAdmin
          ? all<Person>(() =>
              db.from("profiles").select("id, full_name").order("full_name").order("id"),
            )
          : [],
      ]);
      if (run === latest.current) setData({ month, logs, pending, targets, summaries, people });
    } catch (e) {
      if (run === latest.current) toast.error((e as Error).message);
    }
  }, [month, isAdmin]);
  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(["work_logs", "work_targets", "daily_summaries"], load);

  if (!user) return null;
  // Never show one month's records under another month's heading while loading.
  const current = data.month === month;
  const logs = current ? data.logs : [];
  const targets = current ? data.targets : [];
  const nameOf = (id: string) => data.people.find((p) => p.id === id)?.full_name ?? "Unknown";
  const tabs: [Tab, string][] = [
    ["log", "Work log"],
    ["summary", "Daily summary"],
    ...(isAdmin
      ? ([
          ["review", `Review (${data.pending.length})`],
          ["team", "Team"],
        ] as [Tab, string][])
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold">My Work</h1>
          <p className="text-sm text-muted-foreground">
            Record work done outside the other modules. Directors verify it.
          </p>
        </div>
        {tab !== "summary" && (
          <input
            type="month"
            aria-label="Month"
            className={`${FIELD} !w-auto`}
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`text-xs px-2.5 py-1 rounded-full border ${tab === key ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "log" && (
        <MyLog logs={logs} targets={targets} month={month} userId={user.id} reload={load} />
      )}
      {tab === "summary" && <DailySummary userId={user.id} />}
      {tab === "review" && isAdmin && (
        <ReviewQueue
          pending={data.pending}
          verified={logs.filter((l) => l.status === "approved")}
          targets={targets}
          nameOf={nameOf}
          userId={user.id}
          isDirector={isDirector}
          reload={load}
        />
      )}
      {tab === "team" && isAdmin && (
        <TeamWork
          people={data.people}
          logs={logs}
          targets={targets}
          summaries={current ? data.summaries : []}
          month={month}
          isDirector={isDirector}
          reload={load}
        />
      )}
    </div>
  );
}
