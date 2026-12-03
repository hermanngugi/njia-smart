import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { playIctRequestSound, playNotificationSound } from "@/lib/sound";

type NotificationRow = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
};

/**
 * Mounted once in AppShell: plays a sound for every brand-new notification on any
 * page. New ICT Service Desk requests use a more noticeable alarm, and critical
 * ones a longer alarm. The on-screen card itself comes from <StickyAlerts />,
 * which keeps it up until the person dismisses it.
 */
export function useNotificationSound() {
  const { user } = useAuth();

  useEffect(() => {
    if (!user) return;
    const ch = supabase
      .channel("notif-sound-" + user.id)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const n = payload.new as NotificationRow;
          const isIctRequest = n.type === "ict_ticket";
          const isCriticalIct = isIctRequest && n.title.toUpperCase().startsWith("CRITICAL");
          if (isIctRequest) playIctRequestSound(isCriticalIct);
          else playNotificationSound();
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [user?.id]);
}
