import { optionalSearch } from "@/lib/utils";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Link2, RefreshCw, Send, Unplug } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import {
  disconnectQboCompany,
  getQboCompany,
  getQboPushStatus,
  pushQboNow,
  queueAllForQbo,
  refreshQboCompany,
  startQboCompanyAuthorization,
} from "@/lib/integrations/qbo.functions";
import { useLiveRefresh } from "@/hooks/use-live-refresh";

const RESULTS: Record<string, string> = {
  connected:
    "QuickBooks connected. Invoices and payments from Njia Smart are being sent to QuickBooks now.",
  denied: "You declined the connection in QuickBooks. Nothing was connected.",
  invalid_response: "QuickBooks returned an incomplete response. Please try again.",
  permission_changed: "Your permissions changed during sign-in. Nothing was connected.",
  other_company_connected:
    "A different QuickBooks company is already connected. Disconnect it first.",
  error: "The connection could not be completed. Please try again.",
};

type Filter = "all" | "differences" | "not_in_njia" | "outstanding";
const FILTER_LABEL: Record<Filter, string> = {
  all: "All",
  differences: "Differences",
  not_in_njia: "Not in Njia Smart",
  outstanding: "Outstanding",
};

const STATE_LABEL: Record<string, { text: string; tone: string }> = {
  matched: {
    text: "Matches",
    tone: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  },
  amount_differs: {
    text: "Amount differs",
    tone: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  },
  paid_differs: {
    text: "Paid differs",
    tone: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  },
  not_in_njia: { text: "Not in Njia Smart", tone: "bg-muted text-muted-foreground" },
};

const money = (n: number, currency?: string | null) =>
  `${currency ?? "KES"} ${Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const Route = createFileRoute("/_authed/accounts/quickbooks")({
  validateSearch: (s: Record<string, unknown>) =>
    optionalSearch({ qbo: typeof s.qbo === "string" ? s.qbo : undefined }),
  component: QuickBooksPage,
});

function QuickBooksPage() {
  const { isAdmin } = useAuth();
  const search = Route.useSearch();
  const load = useServerFn(getQboCompany);
  const start = useServerFn(startQboCompanyAuthorization);
  const refresh = useServerFn(refreshQboCompany);
  const disconnect = useServerFn(disconnectQboCompany);
  const pushNow = useServerFn(pushQboNow);
  const pushStatus = useServerFn(getQboPushStatus);
  const queueAll = useServerFn(queueAllForQbo);
  const [push, setPush] = useState<any>(null);
  const [pushing, setPushing] = useState(false);
  const reloadPush = async () => {
    try {
      setPush(await pushStatus());
    } catch {
      /* no access or not configured */
    }
  };
  useEffect(() => {
    void reloadPush();
  }, []);
  useLiveRefresh(["qbo_sync_queue"], reloadPush, { debounceMs: 800 });
  async function sendNow(all = false) {
    setPushing(true);
    try {
      if (all) {
        const q = await queueAll();
        toast.message(`${q.queued} invoices and payments queued`);
      }
      const r = await pushNow({ data: { retry_failed: true } });
      if (!r.connected) toast.error("QuickBooks isn't connected.");
      else
        toast.success(
          `Sent ${r.pushed}${r.failed ? ` · ${r.failed} failed` : ""}${r.waiting ? ` · ${r.waiting} waiting` : ""}`,
        );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send to QuickBooks");
    }
    setPushing(false);
    void reloadPush();
  }

  const [state, setState] = useState<any>(null);
  const [busy, setBusy] = useState<"" | "connect" | "refresh" | "disconnect">("");
  const [discOpen, setDiscOpen] = useState(false);
  const [discText, setDiscText] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");

  async function reload() {
    try {
      setState(await load());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load QuickBooks.");
    }
  }
  useEffect(() => {
    void reload();
  }, []);
  useEffect(() => {
    if (search.qbo && RESULTS[search.qbo])
      (search.qbo === "connected" ? toast.success : toast.error)(RESULTS[search.qbo]);
  }, [search.qbo]);

  async function run(kind: "connect" | "refresh" | "disconnect", fn: () => Promise<void>) {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong.");
    }
    setBusy("");
  }

  const connection = state?.connection;
  const overview = state?.overview;
  const needle = q.trim().toLowerCase();
  const invoices = useMemo(
    () =>
      (overview?.invoices ?? []).filter(
        (i: any) =>
          (filter === "all" ||
            (filter === "differences" &&
              (i.state === "amount_differs" || i.state === "paid_differs")) ||
            (filter === "not_in_njia" && i.state === "not_in_njia") ||
            (filter === "outstanding" && i.balance > 0 && !i.voided)) &&
          (!needle || `${i.doc_number ?? ""} ${i.customer ?? ""}`.toLowerCase().includes(needle)),
      ),
    [overview, filter, needle],
  );

  if (!state) return <div className="text-sm text-muted-foreground">Loading…</div>;
  if (state.allowed === false)
    return (
      <div className="text-sm text-muted-foreground">
        You do not have access to QuickBooks data.
      </div>
    );

  return (
    <div className="space-y-4">
      <Link
        to="/accounts"
        className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
      >
        <ArrowLeft className="h-3 w-3" /> Back to Accounts
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">QuickBooks</h1>
          <p className="text-sm text-muted-foreground">
            Invoices, payments, supplier bills, credit notes and petty cash raised in Njia Smart are sent to QuickBooks automatically, and
            payments or invoices entered in QuickBooks are brought back here.
          </p>
        </div>
        {connection?.status === "connected" && (
          <div className="flex gap-2">
            <button
              disabled={busy !== ""}
              onClick={() =>
                void run("refresh", async () => {
                  const r = await refresh();
                  toast.success(
                    `Loaded ${r.invoices} invoices and ${r.payments} payments` +
                      (r.pulled.invoices_added ||
                      r.pulled.payments_added ||
                      r.pulled.bills_added ||
                      r.pulled.bill_payments_added ||
                      r.pulled.credits_added
                        ? ` · added from QuickBooks: ${r.pulled.invoices_added} invoices, ${r.pulled.payments_added} payments, ${r.pulled.bills_added} bills, ${r.pulled.bill_payments_added} bill payments, ${r.pulled.credits_added} credit notes`
                        : ""),
                  );
                  if (r.pulled.skipped.length)
                    toast.message(
                      `${r.pulled.skipped.length} QuickBooks records were not brought in`,
                      {
                        description: r.pulled.skipped
                          .slice(0, 4)
                          .map((x: { what: string; why: string }) => `${x.what}: ${x.why}`)
                          .join("\n"),
                        duration: 15000,
                      },
                    );
                  await reload();
                })
              }
              className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm inline-flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${busy === "refresh" ? "animate-spin" : ""}`} />{" "}
              {busy === "refresh" ? "Refreshing…" : "Refresh from QuickBooks"}
            </button>
          </div>
        )}
      </div>

      {state.configured === false && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm"
        >
          QuickBooks is not set up on this site yet. {state.message}
        </div>
      )}

      {state.configured && !connection && (
        <div className="rounded-lg border border-dashed bg-card p-8 text-center space-y-3">
          <Link2 className="h-8 w-8 mx-auto text-primary" />
          <h2 className="font-semibold text-lg">Connect your company's QuickBooks</h2>
          <p className="text-sm text-muted-foreground max-w-xl mx-auto">
            You sign in to QuickBooks once and approve access. From then on, every invoice issued
            and payment recorded in Njia Smart is sent to QuickBooks automatically: customers,
            invoices (with VAT as its own line) and payments linked to their invoices.
            {state.environment === "sandbox" &&
              " This site is connected to the QuickBooks sandbox (test) environment."}
          </p>
          {isAdmin ? (
            <button
              disabled={busy !== ""}
              onClick={() =>
                void run("connect", async () => {
                  const r = await start();
                  window.location.assign(r.authorization_url);
                })
              }
              className="h-10 px-5 rounded-md bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50"
            >
              {busy === "connect" ? "Opening QuickBooks…" : "Connect QuickBooks"}
            </button>
          ) : (
            <p className="text-xs text-muted-foreground">Ask a director or admin to connect it.</p>
          )}
        </div>
      )}

      {connection && connection.status !== "connected" && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 p-4 text-sm flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            The QuickBooks connection needs to be renewed (
            {connection.last_error_code ?? "sign-in expired"}).
          </span>
          {isAdmin && (
            <button
              disabled={busy !== ""}
              onClick={() =>
                void run("connect", async () => {
                  const r = await start();
                  window.location.assign(r.authorization_url);
                })
              }
              className="h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm"
            >
              Reconnect
            </button>
          )}
        </div>
      )}

      {connection?.status === "connected" && (
        <>
          <div className="text-xs text-muted-foreground">
            {connection.external_account_name ?? "QuickBooks company"} ·{" "}
            {state.environment === "sandbox" ? "sandbox (test)" : "live"} ·{" "}
            {connection.last_synced_at
              ? `last refreshed ${formatDate(connection.last_synced_at)}`
              : "not refreshed yet — press Refresh"}
          </div>

          {overview && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              {[
                ["Invoiced", money(overview.summary.invoiced), ""],
                ["Paid", money(overview.summary.paid), "text-emerald-600"],
                ["Outstanding", money(overview.summary.outstanding), ""],
                [
                  "Overdue",
                  money(overview.summary.overdue),
                  overview.summary.overdue > 0 ? "text-red-600" : "",
                ],
              ].map(([label, value, tone]) => (
                <div key={label} className="rounded-lg border bg-card p-4">
                  <div className={`text-lg font-semibold ${tone}`}>{value}</div>
                  <div className="text-xs text-muted-foreground">{label}</div>
                </div>
              ))}
            </div>
          )}

          {overview?.others && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              {[
                ["Supplier bills owed", money(overview.others.summary.bills_owed), ""],
                [
                  "Bills overdue",
                  money(overview.others.summary.bills_overdue),
                  overview.others.summary.bills_overdue > 0 ? "text-red-600" : "",
                ],
                ["Credit notes unused", money(overview.others.summary.credits_open), ""],
                ["Expenses and transfers", `${overview.others.expenses.length + overview.others.transfers.length}`, ""],
              ].map(([label, value, tone]) => (
                <div key={label} className="rounded-lg border bg-card p-4">
                  <div className={`text-lg font-semibold ${tone}`}>{value}</div>
                  <div className="text-xs text-muted-foreground">{label}</div>
                </div>
              ))}
            </div>
          )}

          {push && (
            <div className="rounded-lg border bg-card p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">Sending to QuickBooks</h2>
                  <p className="text-xs text-muted-foreground">
                    Issued invoices (not drafts) and recorded payments go across within seconds.
                    Edits and deletions follow.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    disabled={pushing}
                    onClick={() => void sendNow()}
                    className="h-9 px-3 rounded-md border text-sm inline-flex items-center gap-2 disabled:opacity-50"
                  >
                    <Send className={`h-4 w-4 ${pushing ? "animate-pulse" : ""}`} />
                    {pushing ? "Sending…" : "Sync now"}
                  </button>
                  {isAdmin && (
                    <button
                      disabled={pushing}
                      title="Queue every issued invoice and payment again. Ones already in this QuickBooks company are updated, not duplicated."
                      onClick={() => {
                        if (
                          confirm(
                            "Send every issued invoice and payment to QuickBooks again? Records already there are updated, not duplicated.",
                          )
                        )
                          void sendNow(true);
                      }}
                      className="h-9 px-3 rounded-md border text-sm disabled:opacity-50"
                    >
                      Send all again
                    </button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                  {push.synced} in QuickBooks
                </span>
                {push.pending > 0 && (
                  <span className="px-3 py-1 rounded-full bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                    {push.pending} sending
                  </span>
                )}
                {push.waiting > 0 && (
                  <span className="px-3 py-1 rounded-full bg-muted text-muted-foreground">
                    {push.waiting} waiting for their invoice
                  </span>
                )}
                {push.failed > 0 && (
                  <span className="px-3 py-1 rounded-full bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200">
                    {push.failed} failed
                  </span>
                )}
              </div>
              {push.problems.length > 0 && (
                <ul className="divide-y rounded-md border text-sm">
                  {push.problems.map((p: any) => (
                    <li key={p.type + p.id} className="px-3 py-2 flex flex-wrap items-center gap-2">
                      <span className="text-xs uppercase text-muted-foreground w-16">{p.type}</span>
                      {p.type === "invoice" ? (
                        <Link
                          to="/accounts/$id"
                          params={{ id: p.id }}
                          className="text-primary hover:underline text-xs"
                        >
                          Open invoice
                        </Link>
                      ) : null}
                      <span className="flex-1 min-w-0 break-words text-red-700 dark:text-red-300">
                        {p.error}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {overview && (
            <>
              <div className="flex flex-wrap gap-2 text-sm">
                {overview.summary.differences +
                  overview.summary.not_in_njia +
                  overview.summary.not_in_qbo ===
                0 ? (
                  <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    Everything matches
                  </span>
                ) : (
                  <>
                    {overview.summary.differences > 0 && (
                      <span className="px-3 py-1 rounded-full border border-red-300 text-red-700">
                        {overview.summary.differences} differ from Njia Smart
                      </span>
                    )}
                    {overview.summary.not_in_njia > 0 && (
                      <span className="px-3 py-1 rounded-full border">
                        {overview.summary.not_in_njia} only in QuickBooks
                      </span>
                    )}
                    {overview.summary.not_in_qbo > 0 && (
                      <span className="px-3 py-1 rounded-full border">
                        {overview.summary.not_in_qbo} not yet in QuickBooks
                      </span>
                    )}
                  </>
                )}
              </div>

              <div className="flex flex-wrap gap-2 items-center">
                {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
                  <button
                    key={f}
                    onClick={() => setFilter(f)}
                    className={`px-3 h-8 rounded-full border text-xs ${filter === f ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}
                  >
                    {FILTER_LABEL[f]}
                  </button>
                ))}
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Find invoice or customer…"
                  className="h-8 w-56 px-3 rounded-md border bg-background text-sm ml-auto"
                />
              </div>

              <div className="bg-card border rounded-lg overflow-auto max-h-[60vh]">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground bg-muted sticky top-0">
                    <tr>
                      <th className="p-2">Invoice</th>
                      <th className="p-2">Customer</th>
                      <th className="p-2">Date</th>
                      <th className="p-2 text-right">Total</th>
                      <th className="p-2 text-right">Paid</th>
                      <th className="p-2 text-right">Balance</th>
                      <th className="p-2">Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.length === 0 && (
                      <tr>
                        <td colSpan={7} className="p-6 text-center text-muted-foreground">
                          {overview.invoices.length === 0
                            ? "No invoices in QuickBooks yet."
                            : "Nothing matches."}
                        </td>
                      </tr>
                    )}
                    {invoices.slice(0, 400).map((i: any) => (
                      <tr key={i.qbo_id} className="border-t">
                        <td className="p-2 font-medium">
                          {i.local_id ? (
                            <Link
                              to="/accounts/$id"
                              params={{ id: i.local_id }}
                              className="text-primary"
                            >
                              {i.doc_number ?? i.qbo_id}
                            </Link>
                          ) : (
                            (i.doc_number ?? i.qbo_id)
                          )}
                          {i.voided && (
                            <span className="ml-1 text-xs text-muted-foreground">(void)</span>
                          )}
                        </td>
                        <td className="p-2">{i.customer}</td>
                        <td className="p-2 whitespace-nowrap">{formatDate(i.txn_date)}</td>
                        <td className="p-2 text-right whitespace-nowrap">
                          {money(i.total, i.currency)}
                          {i.state === "amount_differs" && (
                            <div className="text-xs text-red-600">
                              Njia Smart: {money(i.local_total ?? 0, i.currency)}
                            </div>
                          )}
                        </td>
                        <td className="p-2 text-right whitespace-nowrap">
                          {money(i.paid, i.currency)}
                          {i.state === "paid_differs" && (
                            <div className="text-xs text-amber-700">
                              Njia Smart: {money(i.local_paid ?? 0, i.currency)}
                            </div>
                          )}
                        </td>
                        <td className="p-2 text-right whitespace-nowrap">
                          {money(i.balance, i.currency)}
                        </td>
                        <td className="p-2">
                          <span
                            className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${STATE_LABEL[i.state].tone}`}
                          >
                            {STATE_LABEL[i.state].text}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {overview.missing.length > 0 && (
                <details className="bg-card border rounded-lg p-3">
                  <summary className="text-sm font-semibold cursor-pointer">
                    Raised in Njia Smart but not found in QuickBooks ({overview.missing.length})
                  </summary>
                  <div className="h-2" />
                  <p className="text-xs text-muted-foreground mb-2">
                    Matched on invoice number. Enter these in QuickBooks (or correct the number) so
                    the books agree.
                  </p>
                  <div className="divide-y text-sm">
                    {overview.missing.slice(0, 100).map((m: any) => (
                      <div key={m.local_id} className="flex justify-between gap-2 py-1.5">
                        <Link
                          to="/accounts/$id"
                          params={{ id: m.local_id }}
                          className="text-primary font-medium"
                        >
                          {m.invoice_number}
                        </Link>
                        <span className="text-muted-foreground flex-1">{m.client}</span>
                        <span>{money(m.total)}</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              <details className="bg-card border rounded-lg p-3">
                <summary className="text-sm font-semibold cursor-pointer">
                  Recent payments in QuickBooks ({overview.payments.length})
                </summary>
                <div className="h-2" />
                {overview.payments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No payments yet.</p>
                ) : (
                  <div className="divide-y text-sm max-h-72 overflow-auto">
                    {overview.payments.slice(0, 100).map((p: any) => (
                      <div key={p.qbo_id} className="flex flex-wrap justify-between gap-2 py-1.5">
                        <span className="w-24 text-muted-foreground">{formatDate(p.txn_date)}</span>
                        <span className="flex-1 min-w-[140px]">
                          {p.customer}
                          {p.reference ? ` · ${p.reference}` : ""}
                        </span>
                        <span className="text-muted-foreground">
                          {p.invoices.length ? `for ${p.invoices.join(", ")}` : "unapplied"}
                        </span>
                        <span className="font-medium">{money(p.total, p.currency)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </details>
            </>
          )}

          {overview?.others &&
            (
              [
                ["Supplier bills in QuickBooks", overview.others.bills, "bill"],
                ["Bill payments in QuickBooks", overview.others.bill_payments, "pay"],
                ["Credit notes in QuickBooks", overview.others.credit_memos, "credit"],
                ["Expenses in QuickBooks", overview.others.expenses, "plain"],
                ["Transfers in QuickBooks (petty cash top-ups)", overview.others.transfers, "plain"],
              ] as [string, any[], string][]
            ).map(([title, rows, mode]) => (
              <details key={title} className="bg-card border rounded-lg p-3">
                <summary className="text-sm font-semibold cursor-pointer">
                  {title} ({rows.length})
                </summary>
                <div className="h-2" />
                {rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">None yet.</p>
                ) : (
                  <div className="divide-y text-sm max-h-72 overflow-auto">
                    {rows.slice(0, 200).map((r: any) => (
                      <div key={r.qbo_id} className="flex flex-wrap justify-between gap-2 py-1.5">
                        <span className="w-24 text-muted-foreground">{formatDate(r.txn_date)}</span>
                        <span className="flex-1 min-w-[140px]">
                          {r.party}
                          {r.doc_number ? ` · ${r.doc_number}` : ""}
                          {r.memo ? <span className="text-muted-foreground"> · {r.memo}</span> : null}
                        </span>
                        {mode === "bill" && (
                          <span className="text-muted-foreground">
                            {r.balance > 0
                              ? `owing ${money(r.balance, r.currency)}${r.due_date ? ` · due ${formatDate(r.due_date)}` : ""}`
                              : "paid"}
                          </span>
                        )}
                        {mode === "credit" && (
                          <span className="text-muted-foreground">
                            {r.balance > 0 ? `${money(r.balance, r.currency)} unused` : "fully applied"}
                          </span>
                        )}
                        <span className="font-medium">{money(r.total, r.currency)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </details>
            ))}

          {isAdmin && (
            <details className="rounded-lg border bg-card p-3">
              <summary className="text-sm font-semibold cursor-pointer">
                Connection settings
              </summary>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50/60 dark:bg-red-900/10 p-3">
                <div className="text-sm">
                  <div className="font-medium">Disconnect QuickBooks</div>
                  <div className="text-xs text-muted-foreground">
                    Stops sending invoices and payments, and removes the copied QuickBooks data from
                    Njia Smart. Your QuickBooks books are not changed.
                  </div>
                </div>
                <button
                  disabled={busy !== ""}
                  onClick={() => {
                    setDiscText("");
                    setDiscOpen(true);
                  }}
                  className="h-9 px-3 rounded-md border border-red-300 text-red-700 text-sm inline-flex items-center gap-2 disabled:opacity-50"
                >
                  <Unplug className="h-4 w-4" /> Disconnect…
                </button>
              </div>
            </details>
          )}
        </>
      )}

      {discOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
          onClick={() => setDiscOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-background rounded-lg shadow-xl w-full max-w-md p-5 space-y-3"
          >
            <h2 className="text-lg font-semibold">Disconnect QuickBooks?</h2>
            <p className="text-sm text-muted-foreground">
              New invoices and payments will stop going to QuickBooks, and the copied QuickBooks
              data will be removed from Njia Smart. Type <b>DISCONNECT</b> to confirm.
            </p>
            <input
              autoFocus
              value={discText}
              onChange={(e) => setDiscText(e.target.value)}
              placeholder="DISCONNECT"
              className="w-full h-9 px-3 rounded-md border bg-background text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDiscOpen(false)}
                className="px-3 h-9 rounded-md border text-sm"
              >
                Cancel
              </button>
              <button
                disabled={discText.trim() !== "DISCONNECT" || busy !== ""}
                onClick={() => {
                  setDiscOpen(false);
                  void run("disconnect", async () => {
                    await disconnect({ data: { integration_id: connection.id } });
                    await reload();
                  });
                }}
                className="px-3 h-9 rounded-md bg-red-600 text-white text-sm disabled:opacity-40"
              >
                Disconnect
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
