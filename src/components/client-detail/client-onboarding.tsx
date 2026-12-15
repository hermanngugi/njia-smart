import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Circle, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { openStoredFile } from "@/lib/client-files";

const db = supabase as any;

export function ClientOnboarding({
  clientId,
  client,
  related,
  obligations,
  setTab,
  openEdit,
}: {
  clientId: string;
  client: any;
  related: any;
  obligations: any[];
  setTab: (t: any) => void;
  openEdit: () => void;
}) {
  const [items, setItems] = useState<any[]>([]);
  const [ob, setOb] = useState<any>(null);
  const [signed, setSigned] = useState(false);
  const [assigned, setAssigned] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [i, o, l, a] = await Promise.all([
      db.from("client_onboarding_items").select("*").eq("client_id", clientId).order("sort"),
      db.from("client_onboarding").select("*").eq("client_id", clientId).maybeSingle(),
      db.from("engagement_letters").select("id").eq("client_id", clientId).eq("status", "signed").limit(1),
      db.from("client_assignments").select("id").eq("client_id", clientId).limit(1),
    ]);
    setItems(i.data ?? []);
    setOb(o.data);
    setSigned((l.data ?? []).length > 0);
    setAssigned((a.data ?? []).length > 0);
  }, [clientId]);
  useEffect(() => {
    void load();
  }, [load]);

  const idOk = !!client?.kra_pin && !!(client?.reg_number || client?.id_number);
  const contactOk = (related?.contacts ?? []).some((c: any) => c.email || c.phone) || !!client?.email || !!client?.phone;
  const auto = [
    { label: "KRA PIN and registration / ID number recorded", done: idOk, action: "Edit client", go: openEdit },
    { label: "A contact with an email or phone", done: contactOk, action: "Open contacts", go: () => setTab("Overview") },
    { label: "Tax obligations set", done: obligations.length > 0, action: "Set obligations", go: () => setTab("Tax") },
    { label: "Staff assigned to the client", done: assigned, action: "Assign staff", go: () => setTab("Overview") },
    { label: "Engagement letter signed", done: signed, action: "Open letters", go: () => setTab("Engagement") },
  ];

  async function upload(it: any, file: File) {
    setBusy(it.id);
    const { data: { user } } = await supabase.auth.getUser();
    const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = `${clientId}/${Date.now()}-${safe}`;
    const up = await supabase.storage.from("client-documents").upload(path, file);
    if (up.error) { setBusy(null); return toast.error(up.error.message); }
    const ins = await db.from("documents").insert({ client_id: clientId, title: `${it.label} – ${file.name}`, file_path: path, uploaded_by: user?.id ?? null }).select("id").single();
    if (ins.error) {
      await supabase.storage.from("client-documents").remove([path]);
      setBusy(null);
      return toast.error(ins.error.message);
    }
    const { error } = await db.from("client_onboarding_items").update({ done: true, not_applicable: false, document_id: ins.data.id }).eq("id", it.id);
    setBusy(null);
    if (error) return toast.error(error.message);
    void load();
  }
  async function toggleNA(it: any) {
    const { error } = await db.from("client_onboarding_items").update({ not_applicable: !it.not_applicable, done: !it.not_applicable ? false : it.done }).eq("id", it.id);
    if (error) return toast.error(error.message);
    void load();
  }
  async function view(it: any) {
    const { data } = await db.from("documents").select("file_path").eq("id", it.document_id).maybeSingle();
    if (data?.file_path) await openStoredFile("client-documents", data.file_path, 300);
    else toast.error("File no longer exists");
  }

  const docDone = (it: any) => it.done || it.not_applicable;
  const total = auto.length + items.length;
  const done = auto.filter((a) => a.done).length + items.filter(docDone).length;
  const complete = total > 0 && done === total;

  useEffect(() => {
    if (!ob) return;
    if (complete && !ob.completed_at)
      void db.from("client_onboarding").update({ completed_at: new Date().toISOString() }).eq("client_id", clientId).then(load);
    if (!complete && ob.completed_at)
      void db.from("client_onboarding").update({ completed_at: null }).eq("client_id", clientId).then(load);
  }, [complete, ob, clientId, load]);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border bg-card p-4">
        <div className="flex items-center justify-between text-sm">
          <b>{complete ? "Onboarding complete" : "New client onboarding"}</b>
          <span className="text-muted-foreground">{done} of {total}</span>
        </div>
        <div className="mt-2 h-2 rounded-full bg-muted">
          <div className="h-2 rounded-full bg-primary" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
        </div>
      </div>
      <ul className="divide-y rounded-lg border bg-card">
        {auto.map((a) => (
          <li key={a.label} className="flex items-center gap-3 p-3 text-sm">
            {a.done ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <Circle className="h-5 w-5 text-muted-foreground" />}
            <span className="flex-1">{a.label}</span>
            {!a.done && <button onClick={a.go} className="text-xs text-primary hover:underline">{a.action}</button>}
          </li>
        ))}
        {items.map((it) => (
          <li key={it.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
            {docDone(it) ? <CheckCircle2 className="h-5 w-5 text-emerald-600" /> : <Circle className="h-5 w-5 text-muted-foreground" />}
            <span className="flex-1">{it.label}{it.not_applicable ? " (not applicable)" : ""}</span>
            {it.document_id && <button onClick={() => view(it)} className="text-xs text-primary hover:underline">View</button>}
            {!it.not_applicable && (
              <label className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted ${busy === it.id ? "opacity-60 pointer-events-none" : ""}`}>
                <Upload className="h-3 w-3" /> {it.document_id ? "Replace" : "Upload"}
                <input type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(it, f); }} />
              </label>
            )}
            {!it.document_id && (
              <button onClick={() => toggleNA(it)} className="text-xs text-muted-foreground hover:underline">
                {it.not_applicable ? "Mark needed" : "Not applicable"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
