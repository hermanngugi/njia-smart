import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  STATE_BADGE,
  STATE_LABEL,
  STEPS,
  daysFromToday,
  dueText,
  initials,
  shortDate,
  statutoryDate,
  stateOf,
  stepsDone,
  type FilingState,
  type TaxFilters,
} from "./tax-model";
import type { TaxData } from "./use-tax-data";

const db = supabase as any;

// A client appears once, in the section of its most urgent filing.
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

const CHIP: Record<FilingState, string> = {
  overdue:
    "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200",
  due_soon:
    "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200",
  open: "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200",
  not_open: "border-border bg-muted/50 text-muted-foreground",
  filed: "border-emerald-300 bg-emerald-50 text-emerald-800",
};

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
  const now = new Date(Date.now() + 3 * 3600000);
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0);
  return Date.parse(`${row.due_date.slice(0, 10)}T00:00:00Z`) <= end ? "month" : "later";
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

const RANK: Record<BucketKey, number> = { overdue: 0, week: 1, month: 2, later: 3 };
const byDue = (a: Item, b: Item) =>
  (a.row.due_date ?? "9999").localeCompare(b.row.due_date ?? "9999") ||
  (a.client.company_name ?? "").localeCompare(b.client.company_name ?? "");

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
  const [open, setOpen] = useState<Record<string, boolean>>({});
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

  const ownerOk = (i: Item) => {
    const o = filters.owner;
    if (!o) return true;
    if (o === "me") return i.row.assigned_to === userId;
    if (o === "none") return !i.row.assigned_to;
    return i.row.assigned_to === o;
  };
  const needle = q.trim().toLowerCase();
  const scoped = items.filter(
    (i) => ownerOk(i) && (!needle || (i.client.company_name ?? "").toLowerCase().includes(needle)),
  );
  const visible = scoped.filter(
    (i) => (!filters.type || i.row.return_type === filters.type) && (!stage || i.stage === stage),
  );

  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of scoped) m.set(i.row.return_type, (m.get(i.row.return_type) ?? 0) + 1);
    return m;
  }, [scoped]);

  const summary = useMemo(() => {
    const s = { overdue: 0, week: 0, awaiting: 0 };
    for (const i of visible) {
      if (i.bucket === "overdue") s.overdue++;
      if (i.bucket === "week") s.week++;
      if (i.stage === "awaiting") s.awaiting++;
    }
    return s;
  }, [visible]);

  const byType = !!filters.type;

  // "All" view: one entry per client, filings ordered by deadline.
  const clientsList = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of visible) m.set(i.client.id, [...(m.get(i.client.id) ?? []), i]);
    return [...m.values()].map((list) => list.sort(byDue)).sort((a, b) => byDue(a[0], b[0]));
  }, [visible]);

  const sections = BUCKETS.map((b) => ({
    ...b,
    clients: clientsList.filter((l) => l[0].bucket === b.key),
    filings: [...visible].filter((i) => i.bucket === b.key).sort(byDue),
  }));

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

  const mine = filters.owner === "me";
  const filtering = !!(filters.type || filters.owner || stage || q);
  const isOpen = (key: BucketKey) => open[key] ?? key !== "later";

  const ownerChip = (i: Item, small = false) => {
    const owner = i.row.assigned_to ? staffMap.get(i.row.assigned_to) : null;
    return (
      <span
        className={`${small ? "h-4 w-4 text-[8px]" : "h-6 w-6 text-[10px]"} rounded-full flex items-center justify-center shrink-0 ${owner ? "bg-primary/10 text-primary" : "border border-dashed text-muted-foreground"}`}
        title={owner ? `Owner: ${owner}` : "No owner assigned"}
      >
        {owner ? initials(owner) : "?"}
      </span>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Tax type">
        {[
          { key: "", label: "All", n: scoped.length },
          ...policies
            .filter((p: any) => typeCounts.has(p.tax_type))
            .map((p: any) => ({
              key: p.tax_type,
              label: p.label,
              n: typeCounts.get(p.tax_type) ?? 0,
            })),
        ].map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={(filters.type ?? "") === t.key}
            onClick={() => {
              setFilters({ type: t.key || undefined });
              setPicked(new Set());
            }}
            className={`px-3 py-1 rounded-full border text-sm ${(filters.type ?? "") === t.key ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted/60"}`}
          >
            {t.label} <span className="opacity-70">{t.n}</span>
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
            className="h-9 w-52 pl-8 pr-3 rounded-md border bg-background text-sm"
          />
        </div>
        <button
          onClick={() => setFilters({ owner: mine ? undefined : "me" })}
          className={`h-9 px-3 rounded-md border text-sm ${mine ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted/60"}`}
        >
          My filings
        </button>
        <select
          value={filters.owner && filters.owner !== "me" ? filters.owner : ""}
          onChange={(e) => setFilters({ owner: e.target.value || undefined })}
          className="h-9 px-3 rounded-md border bg-background text-sm"
          aria-label="Owner"
        >
          <option value="">Any owner</option>
          <option value="none">No owner</option>
          {staff.map((s: any) => (
            <option key={s.id} value={s.id}>
              {s.full_name || "Unnamed"}
            </option>
          ))}
        </select>
        <select
          value={stage}
          onChange={(e) => setStage(e.target.value as StageKey | "")}
          className="h-9 px-3 rounded-md border bg-background text-sm"
          aria-label="Stage"
        >
          <option value="">Any stage</option>
          {STAGES.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
        {filtering && (
          <button
            onClick={() => {
              setFilters({ type: undefined, owner: undefined });
              setStage("");
              setQ("");
              setPicked(new Set());
            }}
            className="text-xs text-primary hover:underline"
          >
            Clear filters
          </button>
        )}
      </div>

      <p className="text-sm text-muted-foreground">
        <span className={summary.overdue ? "text-red-600 font-medium" : ""}>
          {summary.overdue} overdue
        </span>
        {" · "}
        <span className={summary.week ? "text-amber-600 font-medium" : ""}>
          {summary.week} due this week
        </span>
        {" · "}
        {summary.awaiting} awaiting documents
        {" · "}
        {byType
          ? `${visible.length} filing${visible.length === 1 ? "" : "s"}`
          : `${clientsList.length} client${clientsList.length === 1 ? "" : "s"}`}
      </p>

      {canEdit && byType && picked.size > 0 && (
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
      {canEdit && !byType && visible.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Pick a tax type above to select several filings and assign them or mark documents received
          in one go.
        </p>
      )}

      {data.loading && <div className="py-10 text-center text-muted-foreground">Loading…</div>}
      {!data.loading && visible.length === 0 && (
        <div className="py-10 text-center text-muted-foreground">
          {items.length === 0 ? "No open filings yet." : "Nothing matches these filters."}
        </div>
      )}

      {sections.map((b) => {
        const count = byType ? b.filings.length : b.clients.length;
        if (count === 0) return null;
        const expanded = isOpen(b.key);
        return (
          <section key={b.key} className="space-y-1.5">
            <button
              onClick={() => setOpen((o) => ({ ...o, [b.key]: !expanded }))}
              className={`flex items-center gap-1 text-sm font-semibold ${b.tone}`}
            >
              {expanded ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
              {b.label} <span className="text-muted-foreground font-normal">· {count}</span>
            </button>
            {expanded && (
              <div className="bg-card border rounded-lg divide-y overflow-hidden">
                {byType
                  ? b.filings.map((i) => {
                      const st = STAGES.find((s) => s.key === i.stage)!;
                      const done = i.steps.filter(Boolean).length;
                      return (
                        <div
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
                            className={`text-[11px] px-1.5 py-0.5 rounded-full whitespace-nowrap ${STATE_BADGE[i.state]}`}
                            title={STATE_LABEL[i.state]}
                          >
                            {dueText(i.row)}
                          </span>
                          {statutoryDate(i.row.due_date, i.policy) && (
                            <span
                              className="hidden sm:inline text-[11px] text-muted-foreground whitespace-nowrap"
                              title="True (KRA / agency) deadline"
                            >
                              KRA {shortDate(statutoryDate(i.row.due_date, i.policy))}
                            </span>
                          )}
                          <span
                            className={`text-[11px] px-1.5 py-0.5 rounded-full whitespace-nowrap ${st.cls}`}
                            title={`${done}/4 steps: ${STEPS.map((s, n) => `${s.label}${i.steps[n] ? " ✓" : ""}`).join(", ")}`}
                          >
                            {st.label}
                          </span>
                          {i.row.invoice_id && (
                            <span className="hidden md:inline text-[11px] text-muted-foreground">
                              Invoiced
                            </span>
                          )}
                          {ownerChip(i)}
                        </div>
                      );
                    })
                  : b.clients.map((list) => {
                      const owners = new Set(list.map((i) => i.row.assigned_to ?? ""));
                      const uniform = owners.size === 1;
                      return (
                        <div
                          key={list[0].client.id}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-sm hover:bg-muted/30"
                        >
                          <span className="font-medium min-w-[180px] flex-1 basis-[200px] truncate">
                            {list[0].client.company_name}
                          </span>
                          <div className="flex flex-wrap gap-1.5 flex-[3]">
                            {list.map((i) => (
                              <button
                                key={i.id}
                                onClick={() => onOpen(i.id)}
                                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs hover:shadow-sm ${CHIP[i.state]}`}
                                title={`${i.policy.label}: internal ${shortDate(i.row.due_date)}${statutoryDate(i.row.due_date, i.policy) ? `, true deadline ${shortDate(statutoryDate(i.row.due_date, i.policy))}` : ""} · ${STATE_LABEL[i.state]} · ${STAGES.find((s) => s.key === i.stage)!.label}${i.row.assigned_to ? ` · ${staffMap.get(i.row.assigned_to) ?? ""}` : " · no owner"}`}
                              >
                                <span className="font-medium">{i.policy.label}</span>
                                <span className="opacity-80">{shortDate(i.row.due_date)}</span>
                                {statutoryDate(i.row.due_date, i.policy) && (
                                  <span className="opacity-50">
                                    / {shortDate(statutoryDate(i.row.due_date, i.policy))}
                                  </span>
                                )}
                                {i.stage === "ready" && <span aria-label="Ready to close">✓</span>}
                                {!uniform && ownerChip(i, true)}
                              </button>
                            ))}
                          </div>
                          {uniform && ownerChip(list[0])}
                        </div>
                      );
                    })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
