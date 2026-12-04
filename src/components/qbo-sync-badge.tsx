import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useLiveRefresh } from "@/hooks/use-live-refresh";

const LOOK: Record<string, { text: string; tone: string }> = {
  synced: { text: "In QuickBooks", tone: "text-emerald-700 dark:text-emerald-300" },
  pending: { text: "Sending to QuickBooks…", tone: "text-sky-700 dark:text-sky-300" },
  processing: { text: "Sending to QuickBooks…", tone: "text-sky-700 dark:text-sky-300" },
  waiting: { text: "Waiting to send to QuickBooks", tone: "text-muted-foreground" },
  failed: { text: "Not sent to QuickBooks", tone: "text-red-700 dark:text-red-300" },
};

/** Shows whether this invoice has reached QuickBooks. Hidden for drafts and when there's no access. */
export function QboSyncBadge({ invoiceId }: { invoiceId: string }) {
  const [row, setRow] = useState<{ status: string; last_error: string | null } | null>(null);
  const load = useCallback(async () => {
    const { data } = await (supabase as any)
      .from("qbo_sync_queue")
      .select("status, last_error")
      .eq("local_type", "invoice")
      .eq("local_id", invoiceId)
      .maybeSingle();
    setRow(data ?? null);
  }, [invoiceId]);
  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(["qbo_sync_queue"], load, { filter: `local_id=eq.${invoiceId}` });

  if (!row) return null;
  const look = LOOK[row.status] ?? LOOK.pending;
  return (
    <div className={`text-[11px] mt-1 ${look.tone}`} title={row.last_error ?? undefined}>
      {row.status === "synced" ? "✓ " : ""}
      {look.text}
      {row.status === "failed" && row.last_error ? `: ${row.last_error.slice(0, 120)}` : ""}
    </div>
  );
}
