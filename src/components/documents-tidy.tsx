import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

type Row = { id: string; title: string; clientId: string | null; clientName: string; bucket: string; filePath: string; createdAt: string };
const db = supabase as any;
const kb = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB");

/** Admin-only helper: same-name duplicates and stored files that nothing points to. */
export function DocumentsTidy({ rows, onChanged }: { rows: Row[]; onChanged: () => void }) {
  const [unlinked, setUnlinked] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  const loadUnlinked = useCallback(async () => {
    const { data, error } = await db.rpc("list_unlinked_files");
    if (error) return toast.error(error.message);
    setUnlinked(data ?? []);
  }, []);
  useEffect(() => {
    void loadUnlinked();
  }, [loadUnlinked]);

  const dupes = useMemo(() => {
    const g = new Map<string, Row[]>();
    for (const r of rows) {
      const k = `${r.clientId ?? "internal"}|${r.title.trim().toLowerCase()}`;
      g.set(k, [...(g.get(k) ?? []), r]);
    }
    return [...g.values()].filter((x) => x.length > 1).map((x) => [...x].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }, [rows]);

  async function dropDocs(list: Row[]) {
    if (!confirm(`Delete ${list.length} older cop${list.length === 1 ? "y" : "ies"} and their files? The newest copy is kept. This cannot be undone.`)) return;
    setBusy(true);
    for (const r of list) {
      const { data, error } = await supabase.from("documents").delete().eq("id", r.id).select("id");
      if (error || !data?.length) {
        toast.error(error?.message ?? "Could not delete " + r.title);
        continue;
      }
      await supabase.storage.from(r.bucket).remove([r.filePath]);
    }
    setBusy(false);
    toast.success("Done");
    onChanged();
  }
  async function dropFiles(list: any[]) {
    if (!confirm(`Delete ${list.length} unlinked file${list.length === 1 ? "" : "s"}? No record uses them. This cannot be undone.`)) return;
    setBusy(true);
    const { error } = await supabase.storage.from("client-documents").remove(list.map((f) => f.name));
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Removed");
    void loadUnlinked();
  }

  return (
    <div className="space-y-4 rounded-lg border bg-card p-4">
      <div>
        <h2 className="font-semibold">Tidy up</h2>
        <p className="text-xs text-muted-foreground">Admin only. Nothing is deleted until you confirm.</p>
      </div>

      <div>
        <h3 className="text-sm font-medium">Duplicates ({dupes.length})</h3>
        {dupes.length === 0 && <p className="text-xs text-muted-foreground">No documents share the same client and name.</p>}
        {dupes.map((g) => (
          <div key={g[0].id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-sm">
            <span>
              <b>{g[0].title}</b> · {g[0].clientName} · {g.length} copies
            </span>
            <button disabled={busy} onClick={() => void dropDocs(g.slice(1))} className="rounded-md border px-2 py-1 text-xs text-destructive hover:bg-muted disabled:opacity-50">
              Keep newest, delete {g.length - 1}
            </button>
          </div>
        ))}
      </div>

      <div>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">Unlinked files ({unlinked.length})</h3>
          {unlinked.length > 0 && (
            <button disabled={busy} onClick={() => void dropFiles(unlinked)} className="rounded-md border px-2 py-1 text-xs text-destructive hover:bg-muted disabled:opacity-50">
              Delete all
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">Files in storage that no document record uses, for example from a failed upload.</p>
        {unlinked.map((f) => (
          <div key={f.name} className="mt-1 flex items-center justify-between gap-2 text-xs">
            <span className="truncate">{f.name} · {kb(f.size)}</span>
            <button disabled={busy} onClick={() => void dropFiles([f])} className="text-destructive hover:underline">Delete</button>
          </div>
        ))}
      </div>
    </div>
  );
}
