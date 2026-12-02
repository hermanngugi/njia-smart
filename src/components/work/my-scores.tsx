import { useEffect, useState } from "react";
import { quarterName } from "@/components/performance/quarters";
import { CARD, db } from "./shared";

/** Your released appraisal scores. Nothing shows until there is one. */
export function MyScores({ userId }: { userId: string }) {
  const [scores, setScores] = useState<{ quarter: string; score: number }[]>([]);

  useEffect(() => {
    let stale = false;
    (async () => {
      // Offline or not set up yet: show nothing rather than interrupt logging work.
      const { data, error } = await db.rpc("my_appraisal_scores");
      if (!stale && !error) setScores(data ?? []);
    })();
    return () => {
      stale = true;
    };
  }, [userId]);

  if (scores.length === 0) return null;
  return (
    <section className={CARD}>
      <h2 className="font-semibold text-sm">My appraisal scores</h2>
      <ul className="flex flex-wrap gap-2 pt-2">
        {scores.map((s) => (
          <li key={s.quarter} className="rounded-md border px-4 py-2 text-center">
            <div className="text-xs text-muted-foreground">{quarterName(s.quarter)}</div>
            <div className="text-2xl font-bold tabular-nums">{s.score}/10</div>
          </li>
        ))}
      </ul>
    </section>
  );
}
