import { createFileRoute } from "@tanstack/react-router";
import { TimeEntries } from "@/components/work/time-entries";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { NotebookPen, Plus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { DailySummary, RecentSummaries } from "@/components/work/daily-summary";
import { MyLog } from "@/components/work/my-log";
import { MyScores } from "@/components/work/my-scores";
import { ReviewQueue } from "@/components/work/review-queue";
import { Targets } from "@/components/work/targets";
import {
  all,
  BUTTON,
  db,
  FIELD,
  monthRange,
  nairobiToday,
  type Person,
  type Target,
  type WorkLog,
} from "@/components/work/shared";
import { useWorkTypes } from "@/components/work/work-types";

export const Route = createFileRoute("/_authed/work")({ component: WorkPage });

type Tab = "log" | "time" | "review" | "targets";
const EMPTY = {
  month: "",
  logs: [] as WorkLog[],
  pending: [] as WorkLog[],
  targets: [] as Target[],
  people: [] as Person[],
};

function WorkPage() {
  const { user, isAdmin, roles } = useAuth();
  const isDirector = roles.includes("director");
  const [tab, setTab] = useState<Tab>("log");
  const [month, setMonth] = useState(() => nairobiToday().slice(0, 7));
  const [data, setData] = useState(EMPTY);
  const [popup, setPopup] = useState<"" | "log" | "summary">("");
  const [summaryVersion, setSummaryVersion] = useState(0);
  const latest = useRef(0);
  const { types } = useWorkTypes();

  // The database decides what comes back: Directors and Admins get everyone's
  // records, other staff only their own.
  const load = useCallback(async () => {
    const run = ++latest.current;
    const [first, last] = monthRange(month);
    try {
      const [logs, pending, targets, people] = await Promise.all([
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
          ? all<Person>(() =>
              db.from("profiles").select("id, full_name").order("full_name").order("id"),
            )
          : [],
      ]);
      if (run === latest.current) setData({ month, logs, pending, targets, people });
    } catch (e) {
      if (run === latest.current) toast.error((e as Error).message);
    }
  }, [month, isAdmin]);
  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(["work_logs", "work_targets"], load);

  if (!user) return null;
  // Never show one month's records under another month's heading while loading.
  const current = data.month === month;
  const logs = current ? data.logs : [];
  const targets = current ? data.targets : [];
  const nameOf = (id: string) => data.people.find((p) => p.id === id)?.full_name ?? "Unknown";
  // Staff see only their own entries; the Review and Targets tabs are admin-only.
  const tabs: [Tab, string][] = isAdmin
    ? [
        ["log", "My entries"],
        ["time", "Time"],
        ["review", `Review (${data.pending.length})`],
        ["targets", "Targets"],
      ]
    : [
        ["log", "My entries"],
        ["time", "Time"],
      ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold">My Work</h1>
          <p className="text-sm text-muted-foreground">
            Work done outside the other modules. Directors verify it.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            aria-label="Month"
            className={`${FIELD} !w-auto`}
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
          <button
            className="h-9 px-3 rounded-md border text-sm inline-flex items-center gap-2 hover:bg-muted"
            onClick={() => setPopup("summary")}
          >
            <NotebookPen className="h-4 w-4" /> Daily summary
          </button>
          <button
            className={`${BUTTON} inline-flex items-center gap-2`}
            onClick={() => {
              setTab("log");
              setPopup("log");
            }}
          >
            <Plus className="h-4 w-4" /> Log work
          </button>
        </div>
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
        <>
          <MyScores userId={user.id} />
          <MyLog
            logs={logs}
            targets={targets}
            types={types}
            month={month}
            userId={user.id}
            adding={popup === "log"}
            onClose={() => setPopup("")}
            reload={load}
          />
          <RecentSummaries userId={user.id} version={summaryVersion} />
        </>
      )}
      {tab === "time" && <TimeEntries userId={user.id} isAdmin={isAdmin} people={data.people} />}
      {popup === "summary" && (
        <DailySummary
          userId={user.id}
          onClose={() => setPopup("")}
          onSaved={() => setSummaryVersion((v) => v + 1)}
        />
      )}
      {tab === "review" && isAdmin && (
        <ReviewQueue
          pending={data.pending}
          verified={logs.filter((l) => l.status === "approved")}
          targets={targets}
          types={types}
          nameOf={nameOf}
          userId={user.id}
          isDirector={isDirector}
          reload={load}
        />
      )}
      {tab === "targets" && isAdmin && (
        <Targets
          // Nobody sets their own targets.
          people={data.people.filter((p) => p.id !== user.id)}
          logs={logs}
          targets={targets}
          month={month}
          isDirector={isDirector}
          reload={load}
        />
      )}
    </div>
  );
}
