import { useCallback, useEffect, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { AlertTriangle, Bell, ShieldAlert, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useLiveRefresh } from "@/hooks/use-live-refresh";

type Alert = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  created_at: string;
};

/** Types with their own pop-up or counter, so they don't also stack here. */
const SKIP = ["task_assigned", "chat_message"];
/** Older unread alerts stay in the bell but don't pop up. */
const LOOKBACK_DAYS = 30;
const MAX_SHOWN = 4;

function timeAgo(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/**
 * On-screen alerts that stay until someone acts on them. Every unread notification
 * (deadlines, leave, tax, calendar, ICT requests…) shows as a card in the top-right
 * corner. Cards only go away when the person presses X or View, which marks the alert
 * read. Alerts that arrived while someone was offline are waiting for them when they log in.
 */
export function StickyAlerts() {
  const { user } = useAuth();
  const router = useRouter();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [gone, setGone] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!user) return;
    const since = new Date(Date.now() - LOOKBACK_DAYS * 86400000).toISOString();
    const { data } = await supabase
      .from("notifications")
      .select("id, type, title, body, link, created_at")
      .eq("user_id", user.id)
      .is("read_at", null)
      .not("type", "in", `(${SKIP.join(",")})`)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(50);
    setAlerts((data ?? []) as Alert[]);
  }, [user?.id]);

  useEffect(() => {
    void load();
  }, [load]);
  useLiveRefresh(["notifications"], load, {
    enabled: !!user,
    filter: user ? `user_id=eq.${user.id}` : undefined,
    debounceMs: 150,
  });

  const markRead = async (ids: string[]) => {
    if (!user || ids.length === 0) return;
    setGone((g) => new Set([...g, ...ids]));
    await supabase
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .in("id", ids)
      .eq("user_id", user.id);
  };

  const open = alerts.filter((a) => !gone.has(a.id));
  if (!user || open.length === 0) return null;
  const shown = open.slice(0, MAX_SHOWN);
  const more = open.length - shown.length;

  return (
    <div
      className="fixed top-16 right-3 z-[55] flex w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-2"
      role="region"
      aria-label="Alerts"
    >
      {shown.map((a) => {
        const critical = a.type === "ict_ticket" && a.title.toUpperCase().startsWith("CRITICAL");
        const warn = critical || a.type === "deadline_reminder" || a.type === "ict_ticket";
        const Icon = critical ? ShieldAlert : warn ? AlertTriangle : Bell;
        const tone = critical
          ? "border-red-500/60 bg-red-50 dark:bg-red-950/60"
          : warn
            ? "border-amber-500/60 bg-amber-50 dark:bg-amber-950/50"
            : "border-border bg-card";
        const iconTone = critical ? "text-red-600" : warn ? "text-amber-600" : "text-primary";
        return (
          <div
            key={a.id}
            role="alert"
            className={`rounded-lg border shadow-lg p-3 pr-9 relative animate-in slide-in-from-right-4 ${tone}`}
          >
            <button
              type="button"
              onClick={() => markRead([a.id])}
              className="absolute top-2 right-2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label="Dismiss alert"
              title="Dismiss"
            >
              <X className="h-4 w-4" />
            </button>
            <div className="flex gap-2">
              <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${iconTone}`} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold break-words">{a.title}</div>
                {a.body && (
                  <div className="text-xs text-muted-foreground mt-0.5 break-words line-clamp-3">
                    {a.body}
                  </div>
                )}
                <div className="mt-2 flex items-center gap-3 text-xs">
                  <span className="text-muted-foreground">{timeAgo(a.created_at)}</span>
                  {a.link && (
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline"
                      onClick={() => {
                        void markRead([a.id]);
                        router.history.push(a.link!);
                      }}
                    >
                      View
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })}
      {more > 0 && (
        <div className="flex items-center justify-between rounded-lg border bg-card px-3 py-2 text-xs shadow">
          <span className="text-muted-foreground">
            {more} more alert{more > 1 ? "s" : ""} waiting
          </span>
          <button
            type="button"
            className="font-medium text-muted-foreground hover:text-foreground"
            onClick={() => markRead(open.map((a) => a.id))}
          >
            Dismiss all
          </button>
        </div>
      )}
    </div>
  );
}
