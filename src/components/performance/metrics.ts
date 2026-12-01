// How the performance figures are worked out. No scores: only counts and rates.

export type Item = {
  source: string;
  source_id: string;
  area: string;
  owner_id: string | null;
  original_due: string | null;
  completed_at: string | null;
  created_at: string;
  points: number | null;
};
export type SendBack = { source: string; source_id: string; created_at: string };

export type Month = {
  month: string; // YYYY-MM
  hasData: boolean;
  completed: number;
  points: number;
  withDue: number; // completed items that had a due date
  onTime: number; // of those, done by the original due date
  sentBack: number;
  overdue: number; // past the original due date and unfinished at month end (today if current)
};

/** Fewer completed items than this and a percentage would mislead. */
export const MIN_SAMPLE = 10;

export const nairobiDay = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

export const rate = (onTime: number, withDue: number) =>
  withDue >= MIN_SAMPLE ? Math.round((onTime / withDue) * 100) : null;

/** The earliest month anything was recorded; earlier months have no data. */
export function firstMonth(items: Item[]): string | null {
  let first: string | null = null;
  for (const i of items)
    for (const stamp of [i.created_at, i.completed_at]) {
      if (!stamp) continue;
      const m = nairobiDay(stamp).slice(0, 7);
      if (!first || m < first) first = m;
    }
  return first;
}

export function monthly(
  items: Item[],
  sendBacks: SendBack[],
  months: string[],
  today: string,
  since: string | null,
): Month[] {
  const done = items.map((i) => ({
    ...i,
    doneDay: i.completed_at ? nairobiDay(i.completed_at) : null,
  }));
  const mine = new Set(items.map((i) => `${i.source}:${i.source_id}`));
  const sent = sendBacks
    .filter((e) => mine.has(`${e.source}:${e.source_id}`))
    .map((e) => nairobiDay(e.created_at).slice(0, 7));

  return months.map((month) => {
    const hasData = !!since && month >= since && month <= today.slice(0, 7);
    const inMonth = done.filter((i) => i.doneDay?.startsWith(month));
    const dated = inMonth.filter((i) => i.original_due);
    // Unfinished work is measured as at the start of the next day: today for the
    // current month, otherwise the first day of the following month.
    const asAt = month === today.slice(0, 7) ? today : `${shiftMonth(month, 1)}-01`;
    return {
      month,
      hasData,
      completed: inMonth.length,
      points: inMonth.reduce((n, i) => n + Number(i.points ?? 0), 0),
      withDue: dated.length,
      onTime: dated.filter((i) => i.doneDay! <= i.original_due!).length,
      sentBack: sent.filter((m) => m === month).length,
      overdue: hasData
        ? done.filter(
            (i) =>
              i.original_due &&
              i.original_due < asAt &&
              (!i.doneDay || (month !== today.slice(0, 7) && i.doneDay >= asAt)),
          ).length
        : 0,
    };
  });
}

/** Average of the earlier months that have data, or null if none do. */
export function baseline(months: Month[], pick: (m: Month) => number): number | null {
  const usable = months.filter((m) => m.hasData);
  if (!usable.length) return null;
  return Math.round((usable.reduce((n, m) => n + pick(m), 0) / usable.length) * 10) / 10;
}
