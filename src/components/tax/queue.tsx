import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  STATE_BADGE,
  STATE_LABEL,
  STEPS,
  daysFromToday,
  dueText,
  initials,
  stateOf,
  stepsDone,
  type FilingState,
  type TaxFilters,
} from "./tax-model";
import type { TaxData } from "./use-tax-data";

const db = supabase as any;
const CAP = 150;

// Filings are worked in deadline order, then batch by tax type (one portal at a time).
const BUCKETS = [
  { key: "overdue", label: "Overdue", tone: "text-red-600" },
  { key: "week", label: "Due this week", tone: "text-amber-600" },
  { key: "month", label: "Due this month", tone: "" },
  { key: "later", label: "Later", tone: "text-muted-foreground" },
] as const;
type BucketKey = (typeof BUCKETS)[number]["key"];

const STAGES = [
  { key: "awaiting", label: "Docs awaited", cls: "bg-muted text-muted-foreground" },
  {
    key: "received",
    label: "Docs received",
    cls: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200",
  },
  {
    key: "prepared",
    label: "Prepared",
    cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  },
  {
    key: "ready",
    label: "Ready to close",
    cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  },
] as const;
type StageKey = (typeof STAGES)[number]["key"];

function stageOf(row: any, hasReceipt: boolean): StageKey {
  if (hasReceipt) return "ready";
  if (row.prepared_at) return "prepared";
  if (row.docs_received_at) return "received";
  return "awaiting";
}

function bucketOf(row: any): BucketKey {
  const d = daysFromToday(row.due_date);
  if (d === null) return "later";
  if (d < 0) return "overdue";
  if (d <= 7) return "week";
  const today = new Date(
    `${new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10)}T00:00:00Z`,
  );
  const endOfMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0));
  return Date.parse(`${row.due_date.slice(0, 10)}T00:00:00Z`) <= endOfMonth.getTime()
    ? "month"
    : "later";
}

type Item = {
  id: string;
  row: any;
  client: any;
  policy: any;
  state: FilingState;
  stage: StageKey;
  steps: boolean[];
  bucket: BucketKey;
};

export function Queue({
  data,
  filters,
  setFilters,
  userId,
  canEdit,
  onOpen,
}: {
  data: TaxData;
  filters: TaxFilters;
  setFilters: (patch: Partial<TaxFilters>) => void;
  userId?: string;
  canEdit: boolean;
  onOpen: (filingId: string) => void;
}) {
  const { policies, clientMap, obligations, current, receiptIds, staff, staffMap, reload } = data;
  const [q, setQ] = useState("");
  const [stage, setStage] = useState<StageKey | "">("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);

  const items = useMemo(() => {
    const policyMap = new Map<string, any>(policies.map((p: any) => [p.tax_type, p]));
    const out: Item[] = [];
    for (const [key, row] of current) {
      if (!obligations.has(key)) continue;
      const client = clientMap.get(row.client_id);
      const policy = policyMap.get(row.return_type);
      if (!client || client.is_paused || !policy) continue;
      const hasReceipt = receiptIds.has(row.id);
      out.push({
        id: row.id,
        row,
        client,
        policy,
        state: stateOf(row, policy.cadence),
        stage: stageOf(row, hasReceipt),
        steps: stepsDone(row, hasReceipt),
        bucket: bucketOf(row),
      });
    }
    return out;
  }, [policies, clientMap, obligations, current, receiptIds]);

  const needle = q.trim().toLowerCase();
  const visible = items.filter((i) => {
    if (filters.type && i.row.return_type !== filters.type) return false;
    if (stage && i.stage !== stage) return false;
    if (filters.owner === "me" && i.row.assigned_to !== userId) return false;
    if (filters.owner === "none" && i.row.assigned_to) return false;
    if (
      filters.owner &&
      filters.owner !== "me" &&
      filters.owner !== "none" &&
      i.row.assigned_to !== filters.owner
    )
      return false;
    if (needle && !(i.client.company_name ?? "").toLowerCase().includes(needle)) return false;
    return true;
  });

  // Strip counts follow the type/owner/search filters but not the stage chip, so the chips stay clickable.
  const stageCounts = useMemo(() => {
    const c: Record<StageKey, number> = { awaiting: 0, received: 0, prepared: 0, ready: 0 };
    for (const i of items) {
      if (filters.type && i.row.return_type !== filters.type) continue;
      if (filters.owner === "me" && i.row.assigned_to !== userId) continue;
      if (filters.owner === "none" && i.row.assigned_to) continue;
      if (
        filters.owner &&
        filters.owner !== "me" &&
        filters.owner !== "none" &&
        i.row.assigned_to !== filters.owner
      )
        continue;
      c[i.stage]++;
    }
    return c;
  }, [items, filters.type, filters.owner, userId]);

  const grouped = useMemo(() => {
    const order = new Map<string, number>(policies.map((p: any, n: number) => [p.tax_type, n]));
    return BUCKETS.map((b) => {
      const inBucket = visible.filter((i) => i.bucket === b.key);
      const byType = new Map<string, Item[]>();
      for (const i of inBucket) {
        const list = byType.get(i.row.return_type) ?? [];
        list.push(i);
        byType.set(i.row.return_type, list);
      }
      const groups = [...byType.entries()]
        .sort((x, y) => (order.get(x[0]) ?? 99) - (order.get(y[0]) ?? 99))
        .map(([type, list]) => ({
          type,
          label: list[0].policy.label as string,
          items: list.sort(
            (a, b2) =>
              (a.row.due_date ?? "").localeCompare(b2.row.due_date ?? "") ||
              (a.client.company_name ?? "").localeCompare(b2.client.company_name ?? ""),
          ),
        }));
      return { ...b, count: inBucket.length, groups };
    });
  }, [visible, policies]);

  const toggle = (ids: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  async function bulk(patch: Record<string, any>, okMessage: string) {
    const ids = [...picked];
    if (ids.length === 0) return;
    setBusy(true);
    const { data: done, error } = await db
      .from("tax_returns")
      .update(patch)
      .in("id", ids)
      .select("id");
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    const n = done?.length ?? 0;
    if (n === 0) toast.error("You do not have permission to change these filings.");
    else toast.success(n < ids.length ? `${okMessage} (${n} of ${ids.length})` : okMessage);
    setPicked(new Set());
    await reload();
  }

  const filtering = !!(filters.type || filters.owner || stage || q);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {BUCKETS.map((b) => {
          const g = grouped.find((x) => x.key === b.key)!;
          return (
            <a
              key={b.key}
              href={`#bucket-${b.key}`}
              className="rounded-lg border px-3 py-2 min-w-[120px] hover:bg-muted/60"
            >
              <div className={`text-xl font-semibold ${g.count ? b.tone : ""}`}>{g.count}</div>
              <div className="text-xs text-muted-foreground">{b.label}</div>
            </a>
          );
        })}
        <div className="w-px bg-border mx-1" />
        {STAGES.map((s) => (
          <button
            key={s.key}
            onClick={() => setStage(stage === s.key ? "" : s.key)}
            className={`text-left rounded-lg border px-3 py-2 min-w-[120px] transition ${stage === s.key ? "ring-2 ring-primary" : "hover:bg-muted/60"}`}
          >
            <div className="text-xl font-semibold">{stageCounts[s.key]}</div>
            <div className="text-xs text-muted-foreground">{s.label}</div>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative">
          <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a client…"
            className="h-9 w-56 pl-8 pr-3 rounded-md border bg-background text-sm"
          />
        </div>
        <select
          value={filters.type ?? ""}
          onChange={(e) => setFilters({ type: e.target.value || undefined })}
          className="h-9 px-3 rounded-md border bg-background text-sm"
          aria-label="Tax type"
        >
          <option value="">All tax types</option>
          {policies.map((p: any) => (
            <option key={p.tax_type} value={p.tax_type}>
              {p.label}
            </option>
          ))}
        </select>
        <select
          value={filters.owner ?? ""}
          onChange={(e) => setFilters({ owner: e.target.value || undefined })}
          className="h-9 px-3 rounded-md border bg-background text-sm"
          aria-label="Owner"
        >
          <option value="">Everyone</option>
          <option value="me">My filings</option>
          <option value="none">No owner</option>
          {staff.map((s: any) => (
            <option key={s.id} value={s.id}>
              {s.full_name || "Unnamed"}
            </option>
          ))}
        </select>
        {filtering && (
          <button
            onClick={() => {
              setFilters({ type: undefined, owner: undefined });
              setStage("");
              setQ("");
            }}
            className="text-xs text-primary hover:underline"
          >
            Clear filters
          </button>
        )}
        <div className="ml-auto text-xs text-muted-foreground">
          {visible.length} filing{visible.length === 1 ? "" : "s"}
        </div>
      </div>

      {canEdit && picked.size > 0 && (
        <div className="sticky top-2 z-30 flex flex-wrap items-center gap-2 rounded-lg border bg-card shadow px-3 py-2">
          <span className="text-sm font-medium">{picked.size} selected</span>
          <select
            disabled={busy}
            defaultValue=""
            onChange={(e) => {
              const v = e.target.value;
              if (v) void bulk({ assigned_to: v === "none" ? null : v }, "Owner updated");
              e.target.value = "";
            }}
            className="h-8 px-2 rounded-md border bg-background text-sm"
            aria-label="Assign selected to"
          >
            <option value="">Assign to…</option>
            <option value="none">No owner</option>
            {staff.map((s: any) => (
              <option key={s.id} value={s.id}>
                {s.full_name || "Unnamed"}
              </option>
            ))}
          </select>
          <button
            disabled={busy}
            onClick={() =>
              void bulk({ docs_received_at: new Date().toISOString() }, "Marked documents received")
            }
            className="h-8 px-3 rounded-md border text-sm hover:bg-muted/60"
          >
            Mark docs received
          </button>
          <button
            onClick={() => setPicked(new Set())}
            className="ml-auto text-xs text-primary hover:underline"
          >
            Clear selection
          </button>
        </div>
      )}

      {data.loading && <div className="py-10 text-center text-muted-foreground">Loading…</div>}
      {!data.loading && visible.length === 0 && (
        <div className="py-10 text-center text-muted-foreground">
          {items.length === 0 ? "No open filings yet." : "Nothing matches these filters."}
        </div>
      )}

      {grouped
        .filter((b) => b.count > 0)
        .map((b) => (
          <section key={b.key} id={`bucket-${b.key}`} className="space-y-2 scroll-mt-4">
            <h2 className={`text-sm font-semibold ${b.tone}`}>
              {b.label} <span className="text-muted-foreground font-normal">· {b.count}</span>
            </h2>
            {b.groups.map((g) => {
              const gk = `${b.key}:${g.type}`;
              const list = expanded[gk] ? g.items : g.items.slice(0, CAP);
              const allOn = g.items.every((i) => picked.has(i.id));
              return (
                <div key={gk} className="bg-card border rounded-lg overflow-hidden">
                  <div className="flex items-center gap-2 bg-muted/50 px-3 py-1.5 text-sm font-medium">
                    {canEdit && (
                      <input
                        type="checkbox"
                        checked={allOn}
                        onChange={(e) =>
                          toggle(
                            g.items.map((i) => i.id),
                            e.target.checked,
                          )
                        }
                        aria-label={`Select all ${g.label} in ${b.label}`}
                      />
                    )}
                    {g.label}
                    <span className="text-muted-foreground font-normal">· {g.items.length}</span>
                  </div>
                  <ul className="divide-y">
                    {list.map((i) => {
                      const owner = i.row.assigned_to ? staffMap.get(i.row.assigned_to) : null;
                      const st = STAGES.find((s) => s.key === i.stage)!;
                      const done = i.steps.filter(Boolean).length;
                      return (
                        <li
                          key={i.id}
                          className="flex items-center gap-3 px-3 py-1.5 text-sm hover:bg-muted/40"
                        >
                          {canEdit && (
                            <input
                              type="checkbox"
                              checked={picked.has(i.id)}
                              onChange={(e) => toggle([i.id], e.target.checked)}
                              aria-label={`Select ${i.client.company_name}`}
                            />
                          )}
                          <button
                            onClick={() => onOpen(i.id)}
                            className="flex-1 min-w-0 text-left truncate font-medium"
                          >
                            {i.client.company_name}
                          </button>
                          <span
                            className={`hidden sm:inline text-[11px] px-1.5 py-0.5 rounded-full whitespace-nowrap ${STATE_BADGE[i.state]}`}
                            title={STATE_LABEL[i.state]}
                          >
                            {dueText(i.row)}
                          </span>
                          <span
                            className={`text-[11px] px-1.5 py-0.5 rounded-full whitespace-nowrap ${st.cls}`}
                          >
                            {st.label}
                          </span>
                          <span
                            className="hidden md:flex gap-0.5 w-16"
                            aria-label={`${done} of 4 steps done`}
                          >
                            {STEPS.map((s, n) => (
                              <span
                                key={s.key}
                                title={s.label}
                                className={`h-1.5 flex-1 rounded-full ${i.steps[n] ? "bg-emerald-500" : "bg-muted-foreground/20"}`}
                              />
                            ))}
                          </span>
                          {i.row.invoice_id && (
                            <span className="hidden md:inline text-[11px] text-muted-foreground">
                              Invoiced
                            </span>
                          )}
                          <span
                            className={`h-6 w-6 rounded-full text-[10px] flex items-center justify-center shrink-0 ${owner ? "bg-primary/10 text-primary" : "border border-dashed text-muted-foreground"}`}
                            title={owner ? `Owner: ${owner}` : "No owner assigned"}
                          >
                            {owner ? initials(owner) : "?"}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {g.items.length > list.length && (
                    <button
                      onClick={() => setExpanded((e) => ({ ...e, [gk]: true }))}
                      className="w-full py-2 text-sm text-primary hover:underline"
                    >
                      Show {g.items.length - list.length} more
                    </button>
                  )}
                </div>
              );
            })}
          </section>
        ))}
    </div>
  );
}
