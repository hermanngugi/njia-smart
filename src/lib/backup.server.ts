import { gzipSync } from "node:zlib";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const db = supabaseAdmin as any;
const KEEP_DAYS = 30;
const PAGE = 1000;

/** Export every table to one gzipped JSON file in the private "backups" bucket. */
export async function runBackup(kind: "scheduled" | "manual", userId?: string) {
  const { data: run } = await db.from("backup_runs").insert({ kind, created_by: userId ?? null }).select("id").single();
  try {
    const { data: names, error: ne } = await db.rpc("backup_table_list");
    if (ne) throw new Error(ne.message);
    const dump: Record<string, unknown[]> = {};
    let rows = 0;
    for (const t of names as string[]) {
      const all: unknown[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await db.from(t).select("*").range(from, from + PAGE - 1);
        if (error) throw new Error(`${t}: ${error.message}`);
        all.push(...(data ?? []));
        if (!data || data.length < PAGE) break;
      }
      dump[t] = all;
      rows += all.length;
    }
    const body = gzipSync(Buffer.from(JSON.stringify({ taken_at: new Date().toISOString(), tables: dump })));
    const now = new Date();
    const path = `${now.toISOString().slice(0, 10)}/${now.toISOString().slice(11, 16).replace(":", "")}-${kind}.json.gz`;
    const up = await db.storage.from("backups").upload(path, body, { contentType: "application/gzip", upsert: false });
    if (up.error) throw new Error(up.error.message);
    await db.from("backup_runs").update({ status: "ok", tables: names.length, row_count: rows, bytes: body.length, path }).eq("id", run.id);
    await prune();
    return { ok: true as const, path, rows, tables: names.length, bytes: body.length };
  } catch (e: any) {
    await db.from("backup_runs").update({ status: "failed", error: String(e?.message ?? e).slice(0, 500) }).eq("id", run.id);
    throw e;
  }
}

/** Delete backup files older than KEEP_DAYS (folders are named by date). */
async function prune() {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const { data: folders } = await db.storage.from("backups").list("", { limit: 500 });
  for (const f of (folders ?? []).filter((x: any) => /^\d{4}-\d{2}-\d{2}$/.test(x.name) && x.name < cutoff)) {
    const { data: files } = await db.storage.from("backups").list(f.name, { limit: 100 });
    if (files?.length) await db.storage.from("backups").remove(files.map((x: any) => `${f.name}/${x.name}`));
  }
}
