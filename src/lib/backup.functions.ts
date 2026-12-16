import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runBackup } from "@/lib/backup.server";

const db = supabaseAdmin as any;
async function assertAdmin(userId: string) {
  const { data } = await db.from("user_roles").select("role").eq("user_id", userId).in("role", ["director", "admin"]);
  if (!(data ?? []).length) throw new Error("Only a director or admin can manage backups.");
}

export const backupNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }: any) => {
    await assertAdmin(context.userId);
    const r = await runBackup("manual", context.userId);
    return { rows: r.rows, tables: r.tables };
  });

export const backupDownloadUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }: any) => {
    await assertAdmin(context.userId);
    const { data: run } = await db.from("backup_runs").select("path,status").eq("id", data.id).maybeSingle();
    if (!run?.path || run.status !== "ok") throw new Error("That backup is not available.");
    const { data: s, error } = await db.storage.from("backups").createSignedUrl(run.path, 60);
    if (error || !s) throw new Error("That backup file has expired.");
    return { url: s.signedUrl as string };
  });
