import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { FileSignature, Plus, Send, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { openStoredFile } from "@/lib/client-files";
import { clientDisplayName } from "@/lib/client-search";
import { renderLetter, letterHasBlanks, LETTER_STATUS_LABEL } from "@/lib/engagement-letter";

const db = supabase as any;
const TONE: Record<string, string> = {
  draft: "bg-muted text-foreground",
  sent: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  signed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  cancelled: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
};

export function EngagementLetters({ clientId, client }: { clientId: string; client: any }) {
  const [letters, setLetters] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ template_id: "", services: "", fee: "" });
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);

  const load = useCallback(async () => {
    const [l, t] = await Promise.all([
      db.from("engagement_letters").select("*").eq("client_id", clientId).order("created_at", { ascending: false }),
      db.from("engagement_letter_templates").select("id,name,body").eq("active", true).order("name"),
    ]);
    setLetters(l.data ?? []);
    setTemplates(t.data ?? []);
  }, [clientId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const tpl = templates.find((x) => x.id === f.template_id);
    if (!tpl) return toast.error("Choose a template");
    if (!f.services.trim()) return toast.error("Say what services the letter covers");
    if (!f.fee.trim()) return toast.error("Enter the fee terms");
    setBusy(true);
    const body = renderLetter(tpl.body, {
      client_name: clientDisplayName(client),
      kra_pin: client.kra_pin,
      services: f.services,
      fee: f.fee,
    });
    const { error } = await db.from("engagement_letters").insert({
      client_id: clientId,
      template_id: tpl.id,
      title: `${tpl.name} engagement letter`,
      body,
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("Draft created. Read it, then send it for signature.");
    setOpen(false);
    setF({ template_id: "", services: "", fee: "" });
    void load();
  }

  async function saveEdit() {
    if (!editing) return;
    const { error } = await db.from("engagement_letters").update({ body: editing.body }).eq("id", editing.id);
    if (error) return toast.error(error.message);
    setEditing(null);
    void load();
  }
  async function setStatus(l: any, status: "cancelled") {
    if (!confirm("Cancel this letter? The signing link will stop working.")) return;
    const { error } = await db.from("engagement_letters").update({ status }).eq("id", l.id);
    if (error) return toast.error(error.message);
    void load();
  }
  async function remove(l: any) {
    if (!confirm("Delete this draft?")) return;
    const { error } = await db.from("engagement_letters").delete().eq("id", l.id);
    if (error) return toast.error(error.message);
    void load();
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Create a letter from a template, email the client a secure link, and keep the signed copy here and in
          Documents.
        </p>
        <Button size="sm" onClick={() => setOpen((v) => !v)}>
          <Plus className="mr-1 h-4 w-4" /> New letter
        </Button>
      </div>

      {open && (
        <form onSubmit={create} className="grid gap-3 rounded-lg border bg-card p-4">
          <label className="text-xs">
            Template
            <select
              className="mt-1 h-9 w-full rounded-md border bg-background px-2 text-sm"
              value={f.template_id}
              onChange={(e) => setF({ ...f, template_id: e.target.value })}
            >
              <option value="">Choose…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs">
            Services covered (e.g. "Monthly bookkeeping, VAT and PAYE returns for 2027")
            <textarea
              className="mt-1 w-full rounded-md border bg-background p-2 text-sm"
              rows={2}
              value={f.services}
              onChange={(e) => setF({ ...f, services: e.target.value })}
            />
          </label>
          <label className="text-xs">
            Fees (e.g. "KES 15,000 per month plus VAT, invoiced monthly")
            <textarea
              className="mt-1 w-full rounded-md border bg-background p-2 text-sm"
              rows={2}
              value={f.fee}
              onChange={(e) => setF({ ...f, fee: e.target.value })}
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={busy}>
              Create draft
            </Button>
          </div>
        </form>
      )}

      {letters.length === 0 && !open && (
        <div className="rounded-lg border bg-card p-8 text-center text-sm text-muted-foreground">
          No engagement letters for this client yet.
        </div>
      )}

      {letters.map((l) => (
        <div key={l.id} className="space-y-3 rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileSignature className="h-4 w-4 text-muted-foreground" />
              <span className="font-medium">{l.title}</span>
              <span className={`rounded-full px-2 py-0.5 text-xs ${TONE[l.status]}`}>{LETTER_STATUS_LABEL[l.status]}</span>
            </div>
            <span className="text-xs text-muted-foreground">Created {formatDate(l.created_at)}</span>
          </div>

          {l.status === "signed" && (
            <div className="text-sm">
              Signed by <b>{l.signer_name}</b> on{" "}
              {new Date(l.signed_at).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", dateStyle: "medium", timeStyle: "short" })}
              {l.signer_ip ? ` from ${l.signer_ip}` : ""}.
            </div>
          )}
          {l.status === "sent" && (
            <div className="text-sm text-muted-foreground">
              Sent {formatDate(l.sent_at)}. The link works until {formatDate(l.token_expires_at)}.
            </div>
          )}

          {editing?.id === l.id ? (
            <div className="space-y-2">
              <textarea
                className="h-96 w-full rounded-md border bg-background p-3 font-mono text-xs"
                value={editing?.body ?? ""}
                onChange={(e) => setEditing({ id: l.id, body: e.target.value })}
              />
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setEditing(null)}>
                  Discard
                </Button>
                <Button size="sm" onClick={saveEdit}>
                  Save
                </Button>
              </div>
            </div>
          ) : (
            <details>
              <summary className="cursor-pointer text-sm text-primary">Read the letter</summary>
              <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 font-sans text-xs">
                {l.body}
              </pre>
            </details>
          )}

          <div className="flex flex-wrap gap-2">
            {l.status === "draft" && editing?.id !== l.id && (
              <>
                <Button variant="outline" size="sm" onClick={() => setEditing({ id: l.id, body: l.body })}>
                  Edit text
                </Button>
                {letterHasBlanks(l.body) ? (
                  <Button size="sm" onClick={() => toast.error("Fill in the blanks (____) in the letter first.")}>
                    <Send className="mr-1 h-4 w-4" /> Send for signature
                  </Button>
                ) : (
                  <Button size="sm" asChild>
                    <Link
                      to="/clients/$id"
                      params={{ id: clientId }}
                      search={{ tab: "Messages", compose: "engagement_letter", ref: l.id }}
                    >
                      <Send className="mr-1 h-4 w-4" /> Send for signature
                    </Link>
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => remove(l)}>
                  <Trash2 className="mr-1 h-4 w-4" /> Delete
                </Button>
              </>
            )}
            {l.status === "sent" && (
              <>
                <Button size="sm" variant="outline" asChild>
                  <Link
                    to="/clients/$id"
                    params={{ id: clientId }}
                    search={{ tab: "Messages", compose: "engagement_letter", ref: l.id }}
                  >
                    <Send className="mr-1 h-4 w-4" /> Send a new link
                  </Link>
                </Button>
                <Button size="sm" variant="outline" onClick={() => setStatus(l, "cancelled")}>
                  Cancel letter
                </Button>
              </>
            )}
            {l.status === "signed" && l.signed_file_path && (
              <Button size="sm" variant="outline" onClick={() => openStoredFile("client-documents", l.signed_file_path, 300)}>
                View signed copy
              </Button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
