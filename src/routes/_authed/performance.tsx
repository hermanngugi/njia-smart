import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth";
import { Appraisals } from "@/components/performance/appraisals";
import { Catalogue } from "@/components/performance/catalogue";
import { Overview } from "@/components/performance/overview";
import { all, db, type Person } from "@/components/work/shared";
import { useWorkTypes } from "@/components/work/work-types";

export const Route = createFileRoute("/_authed/performance")({ component: PerformancePage });

function PerformancePage() {
  const { user, isAdmin, roles } = useAuth();
  // The database also refuses these records to everyone else.
  if (!user || !isAdmin)
    return (
      <p className="text-sm text-muted-foreground">
        Only Directors and Admins can open Performance.
      </p>
    );
  return <Performance userId={user.id} isDirector={roles.includes("director")} />;
}

function Performance({ userId, isDirector }: { userId: string; isDirector: boolean }) {
  const [tab, setTab] = useState<"overview" | "appraisals" | "types">("overview");
  const [people, setPeople] = useState<Person[]>([]);
  const { types, reload } = useWorkTypes();
  useEffect(() => {
    all<Person>(() => db.from("profiles").select("id, full_name").order("full_name").order("id"))
      .then(setPeople)
      .catch((e) => toast.error(e.message));
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Performance</h1>
        <p className="text-sm text-muted-foreground">Monthly summary and quarterly appraisals.</p>
      </div>
      <div className="flex gap-1.5">
        {(
          [
            ["overview", "Overview"],
            ["appraisals", "Appraisals"],
            ["types", "Work types and points"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`text-xs px-2.5 py-1 rounded-full border ${tab === k ? "bg-primary text-primary-foreground border-primary" : "bg-background hover:bg-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "overview" && (
        <Overview people={people} types={types} userId={userId} isDirector={isDirector} />
      )}
      {tab === "appraisals" && <Appraisals isDirector={isDirector} />}
      {tab === "types" && <Catalogue types={types} isDirector={isDirector} reload={reload} />}
    </div>
  );
}
