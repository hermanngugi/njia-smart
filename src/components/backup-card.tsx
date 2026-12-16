import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { DatabaseBackup } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { backupDownloadUrl, backupNow } from "@/lib/backup.functions";

/** Directors and admins: see the daily data backups, take one now, download one. */
export function BackupCard() {
  const [runs, setRuns] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const run = useServerFn(backupNow);
  const link = useServerFn(backupDownloadUrl);
  const load = useCallback(async () => {
    const { data } = await (supabase as any).from("backup_runs").select("*").order("created_at", { ascending: false }).limit(10);
    setRuns(data ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);
  async function now() {
    setBusy(true);
    try {
      const r = await run();
      toast.success(`Backup done: ${r.tables} tables, ${r.rows} records`);
    } catch (e: any) {
      toast.error(e?.message ?? "Backup failed");
    }
    setBusy(false);
    void load();
  }
  async function download(id: string) {
    try {
      const { url } = await link({ data: { id } });
      window.location.href = url;
    } catch (e: any) {
      toast.error(e?.message ?? "Could not download");
    }
  }
  const last = runs.find((r) => r.status === "ok");
  return (
    <div className="bg-card border rounded-lg p-5 space-y-3">
      <div className="flex items-center gap-2">
        <DatabaseBackup className="h-4 w-4" />
        <h2 className="font-semibold">Data backups</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        A copy of the firm's records is taken every night and kept for 30 days. Uploaded files and the password vault are not included.
        {last ? ` Last good backup: ${new Date(last.created_at).toLocaleString("en-GB", { timeZone: "Africa/Nairobi" })}.` : " No backup has been taken yet."}
      </p>
      <button disabled={busy} onClick={() => void now()} className="h-9 rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50">
        {busy ? "Backing up..." : "Back up now"}
      </button>
      {runs.length > 0 && (
        <table className="w-full text-sm">
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className="border-t">
                <td className="py-1.5">{new Date(r.created_at).toLocaleString("en-GB", { timeZone: "Africa/Nairobi" })}</td>
                <td className="capitalize">{r.kind}</td>
                <td className={r.status === "ok" ? "text-emerald-700" : r.status === "failed" ? "text-red-600" : ""} title={r.error ?? ""}>{r.status}</td>
                <td className="text-right">{r.status === "ok" ? `${r.row_count} records, ${(r.bytes / 1024 / 1024).toFixed(1)} MB` : ""}</td>
                <td className="text-right">{r.status === "ok" && <button onClick={() => void download(r.id)} className="text-primary hover:underline">Download</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
