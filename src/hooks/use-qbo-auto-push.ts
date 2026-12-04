import { useEffect, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";
import { pushQboNow } from "@/lib/integrations/qbo.functions";

/**
 * Mounted once in AppShell. While someone with Accounts access has the system open,
 * new or changed invoices and payments are sent to QuickBooks within a few seconds:
 * the database queues them, this notices the queue change and asks the server to push.
 * Also pushes once on load and every 10 minutes (to retry anything that was waiting).
 */
export function useQboAutoPush() {
  const { user, canView } = useAuth();
  const enabled = !!user && canView("accounts");
  const push = useServerFn(pushQboNow);
  const running = useRef(false);
  const again = useRef(false);

  const run = async () => {
    if (!enabled) return;
    if (running.current) {
      again.current = true; // something changed mid-push: go round once more
      return;
    }
    running.current = true;
    try {
      do {
        again.current = false;
        const r = await push({ data: {} });
        if (!r.connected) break;
      } while (again.current);
    } catch {
      /* offline or not configured: the queue waits for the next try */
    } finally {
      running.current = false;
    }
  };

  useEffect(() => {
    if (!enabled) return;
    void run();
    const t = setInterval(run, 10 * 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // Only react to rows becoming pending; our own "synced" updates would otherwise loop.
  useLiveRefresh(["qbo_sync_queue"], run, {
    enabled,
    filter: "status=eq.pending",
    debounceMs: 1500,
  });
}
