import { supabase } from "@/integrations/supabase/client";

// The work-log tables are newer than the generated database types.
export const db = supabase as any;

export type WorkLog = {
  id: string;
  user_id: string;
  work_date: string;
  title: string;
  details: string | null;
  quantity: number;
  target_id: string | null;
  work_type_id?: string | null;
  evidence_url: string | null;
  status: "submitted" | "approved" | "returned";
  review_note: string | null;
  updated_at: string;
};
export type Target = {
  id: string;
  user_id: string;
  period: string;
  title: string;
  target_qty: number;
};
export type Summary = {
  user_id: string;
  summary_date: string;
  done: string | null;
  stuck: string | null;
  next_up: string | null;
};
export type Person = { id: string; full_name: string | null };

export const FIELD = "w-full h-9 px-3 rounded-md border bg-background text-sm text-foreground";
export const AREA = "w-full px-3 py-2 rounded-md border bg-background text-sm text-foreground";
export const BUTTON =
  "h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm disabled:opacity-50";
export const CARD = "bg-card border rounded-lg p-4";

export const STATUS = {
  submitted: {
    label: "Awaiting review",
    tone: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  },
  approved: {
    label: "Verified",
    tone: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  },
  returned: { label: "Returned", tone: "bg-destructive/10 text-destructive" },
};

/** Today's date in Nairobi, as YYYY-MM-DD (the database uses the same day). */
export const nairobiToday = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });

export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** First and last day of a YYYY-MM month. */
export function monthRange(month: string): [string, string] {
  const [y, m] = month.split("-").map(Number);
  return [`${month}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)];
}

/** Verified and still-waiting quantity logged against a target. */
export function progressOf(targetId: string, logs: WorkLog[]) {
  const sum = (status: WorkLog["status"]) =>
    logs
      .filter((l) => l.target_id === targetId && l.status === status)
      .reduce((n, l) => n + l.quantity, 0);
  return { verified: sum("approved"), waiting: sum("submitted") };
}

/** Reads every row, a page at a time, so a long list is never cut off. */
export async function all<T>(query: () => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
