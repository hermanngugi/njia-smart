import { useCallback, useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Mail, Send, Save, Trash2, PenLine, RotateCcw, X, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import {
  deleteClientMessageDraft,
  listClientMessages,
  saveClientMessageDraft,
  sendClientMessage,
} from "@/lib/client-messages.functions";

type Kind = "general" | "document_request" | "progress_report" | "receipt";

const KIND_LABELS: Record<Kind, string> = {
  general: "General",
  document_request: "Document request",
  progress_report: "Progress report",
  receipt: "Receipt",
};

function starter(kind: Kind, greet: string, clientName: string = greet) {
  const hi = `Dear ${greet},\n\n`;
  const bye = "\n\nKind regards,";
  switch (kind) {
    case "document_request":
      return {
        subject: `Documents needed – ${clientName}`,
        body: `${hi}To proceed with your work, kindly share the following documents:\n\n1. \n2. \n3. \n\nPlease send them by [date]. You can reply to this email with the attachments.${bye}`,
      };
    case "progress_report":
      return {
        subject: `Progress update – ${clientName}`,
        body: `${hi}Here is an update on the work we are handling for you.\n\nCompleted:\n- \n\nIn progress:\n- \n\nNeeded from you:\n- ${bye}`,
      };
    case "receipt":
      return {
        subject: `Payment received – ${clientName}`,
        body: `${hi}We confirm receipt of KES [amount] on [date] for [service]. Thank you for your payment.${bye}`,
      };
    default:
      return { subject: "", body: `${hi}${bye}` };
  }
}

type Draft = {
  id?: string;
  kind: Kind;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
};

const STATUS_STYLE: Record<string, string> = {
  draft: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
  sending: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  sent: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  failed: "bg-red-500/15 text-red-600 dark:text-red-400",
};

function RecipientField({
  label,
  value,
  onChange,
  suggestions,
}: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  suggestions: { email: string; label: string }[];
}) {
  const [text, setText] = useState("");
  const add = (raw: string) => {
    const parts = raw
      .split(/[,;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
    if (parts.length) onChange(Array.from(new Set([...value, ...parts])).slice(0, 10));
    setText("");
  };
  const unused = suggestions.filter((s) => !value.includes(s.email));
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <div className="flex flex-wrap items-center gap-1 rounded-md border bg-background px-2 py-1.5 min-h-9">
        {value.map((e) => (
          <span key={e} className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs">
            {e}
            <button type="button" onClick={() => onChange(value.filter((x) => x !== e))} aria-label={`Remove ${e}`}>
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          className="flex-1 min-w-[10rem] bg-transparent text-sm outline-none"
          placeholder="name@example.com"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (["Enter", ",", ";", "Tab"].includes(e.key) && text.trim()) {
              e.preventDefault();
              add(text);
            }
          }}
          onBlur={() => text.trim() && add(text)}
        />
      </div>
      {unused.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {unused.slice(0, 6).map((s) => (
            <button
              key={s.email}
              type="button"
              onClick={() => onChange([...value, s.email].slice(0, 10))}
              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-3 w-3" /> {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function ClientMessages({
  clientId,
  clientName,
  clientEmail,
  contacts,
}: {
  clientId: string;
  clientName: string;
  clientEmail?: string | null;
  contacts: { name?: string | null; email?: string | null; role?: string | null }[];
}) {
  const list = useServerFn(listClientMessages);
  const save = useServerFn(saveClientMessageDraft);
  const send = useServerFn(sendClientMessage);
  const remove = useServerFn(deleteClientMessageDraft);

  const [messages, setMessages] = useState<any[]>([]);
  const [canReceipt, setCanReceipt] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  // Tax-obligation contacts (iTax, NSSF, SHA…) are also people we write to.
  const [obligationContacts, setObligationContacts] = useState<typeof contacts>([]);
  useEffect(() => {
    supabase
      .from("client_obligation_contacts")
      .select("name, email, tax_type")
      .eq("client_id", clientId)
      .then(({ data }) =>
        setObligationContacts((data ?? []).map((c: any) => ({ name: c.name, email: c.email, role: c.tax_type?.toUpperCase() }))),
      );
  }, [clientId]);
  const allContacts = useMemo(() => [...contacts, ...obligationContacts], [contacts, obligationContacts]);

  const suggestions = useMemo(() => {
    const out: { email: string; label: string }[] = [];
    if (clientEmail) out.push({ email: clientEmail.toLowerCase(), label: clientEmail });
    for (const c of allContacts) {
      if (c.email && !out.some((o) => o.email === c.email!.toLowerCase()))
        out.push({ email: c.email.toLowerCase(), label: c.name ? `${c.name}${c.role ? ` (${c.role})` : ""}` : c.email });
    }
    return out;
  }, [clientEmail, allContacts]);

  /** Who the greeting addresses: the contact behind the first "To" address, else the client. */
  const greetingName = useCallback(
    (to: string[]) => {
      const first = to[0]?.toLowerCase();
      const c = first ? allContacts.find((x) => x.email?.toLowerCase() === first) : undefined;
      return c?.name?.trim() || clientName;
    },
    [allContacts, clientName],
  );

  /** Swap the name in an existing "Dear …," opening line, leaving the rest of the message alone. */
  const regreet = (body: string, name: string) =>
    /^Dear [^\n]*,/.test(body) ? body.replace(/^Dear [^\n]*,/, `Dear ${name},`) : body;

  const load = useCallback(async () => {
    try {
      const r = await list({ data: { client_id: clientId } });
      setMessages(r.messages);
      setCanReceipt(r.canSendReceipts);
      setConfigured(r.configured);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load messages");
    } finally {
      setLoading(false);
    }
  }, [clientId, list]);

  useEffect(() => {
    load();
  }, [load]);

  const startNew = (kind: Kind = "general") => {
    const to = suggestions[0] ? [suggestions[0].email] : [];
    setDraft({ kind, to, cc: [], ...starter(kind, greetingName(to), clientName) });
  };

  const changeKind = (kind: Kind) => {
    if (!draft) return;
    const name = greetingName(draft.to);
    const before = starter(draft.kind, name, clientName);
    const untouched = !draft.id && draft.body === before.body && draft.subject === before.subject;
    if (!untouched) return setDraft({ ...draft, kind });
    setDraft({ ...draft, kind, ...starter(kind, name, clientName) });
  };

  const payload = (d: Draft) => ({
    id: d.id,
    client_id: clientId,
    kind: d.kind,
    to: d.to,
    cc: d.cc,
    subject: d.subject,
    body: d.body,
  });

  const doSave = async () => {
    if (!draft) return;
    setBusy("save");
    try {
      const row: any = await save({ data: payload(draft) });
      setDraft({ ...draft, id: row.id });
      toast.success("Draft saved");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save draft");
    } finally {
      setBusy(null);
    }
  };

  const doSend = async () => {
    if (!draft) return;
    if (!draft.to.length) return toast.error("Add at least one recipient");
    if (!draft.subject.trim()) return toast.error("Subject is required");
    if (!window.confirm(`Send this email to ${draft.to.join(", ")}?`)) return;
    setBusy("send");
    try {
      await send({ data: payload(draft) });
      toast.success("Email sent");
      setDraft(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(null);
      load();
    }
  };

  const edit = (m: any) =>
    setDraft({
      id: m.id,
      kind: m.kind,
      to: m.to_addresses ?? [],
      cc: m.cc_addresses ?? [],
      subject: m.subject ?? "",
      body: m.body ?? "",
    });

  const discard = async (m: any) => {
    if (!window.confirm("Delete this draft?")) return;
    try {
      await remove({ data: { id: m.id } });
      if (draft?.id === m.id) setDraft(null);
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete draft");
    }
  };

  const drafts = messages.filter((m) => m.status === "draft");
  const history = messages.filter((m) => m.status !== "draft");
  const kinds = (Object.keys(KIND_LABELS) as Kind[]).filter((k) => k !== "receipt" || canReceipt);

  return (
    <div className="space-y-4">
      {!configured && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Email sending isn't switched on yet. You can still write and save drafts.
        </div>
      )}

      {!draft ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            Emails go out from your own work email, so replies land in your inbox.
          </p>
          <Button size="sm" onClick={() => startNew()}>
            <PenLine className="h-3.5 w-3.5 mr-1" /> New message
          </Button>
        </div>
      ) : (
        <div className="rounded-lg border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-1">
            {kinds.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => changeKind(k)}
                className={`rounded-full px-3 py-1 text-xs border ${draft.kind === k ? "bg-primary text-primary-foreground border-primary" : "text-muted-foreground hover:text-foreground"}`}
              >
                {KIND_LABELS[k]}
              </button>
            ))}
            <div className="ml-auto text-xs text-muted-foreground">{draft.id ? "Editing draft" : "New message"}</div>
          </div>
          <RecipientField
            label="To"
            value={draft.to}
            onChange={(to) => setDraft({ ...draft, to, body: regreet(draft.body, greetingName(to)) })}
            suggestions={suggestions}
          />
          <RecipientField label="Cc" value={draft.cc} onChange={(cc) => setDraft({ ...draft, cc })} suggestions={[]} />
          <div className="space-y-1">
            <Label className="text-xs">Subject</Label>
            <Input value={draft.subject} maxLength={200} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Message</Label>
            <Textarea
              rows={12}
              value={draft.body}
              maxLength={20000}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
            <p className="text-[11px] text-muted-foreground">
              Your name and the firm signature with logo are added automatically.
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)} disabled={!!busy}>
              Close
            </Button>
            <Button variant="outline" size="sm" onClick={doSave} disabled={!!busy}>
              <Save className="h-3.5 w-3.5 mr-1" /> {busy === "save" ? "Saving…" : "Save draft"}
            </Button>
            <Button size="sm" onClick={doSend} disabled={!!busy || !configured}>
              <Send className="h-3.5 w-3.5 mr-1" /> {busy === "send" ? "Sending…" : "Send"}
            </Button>
          </div>
        </div>
      )}

      {drafts.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold text-sm">My drafts</h3>
          {drafts.map((m) => (
            <div key={m.id} className="flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm">
              <span className="truncate flex-1">
                <span className="font-medium">{m.subject || "(no subject)"}</span>
                <span className="text-muted-foreground"> · {KIND_LABELS[m.kind as Kind]}</span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => edit(m)}>
                <PenLine className="h-3.5 w-3.5" />
              </Button>
              <Button size="sm" variant="ghost" onClick={() => discard(m)}>
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <h3 className="font-semibold text-sm">Sent to this client</h3>
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : history.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
        ) : (
          history.map((m) => (
            <div key={m.id} className="rounded-md border bg-card">
              <button
                type="button"
                onClick={() => setOpen(open === m.id ? null : m.id)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
              >
                <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="truncate flex-1">
                  <span className="font-medium">{m.subject}</span>
                  <span className="text-muted-foreground"> · {m.sent_by_name ?? "Staff"}</span>
                </span>
                <span className={`rounded px-1.5 py-0.5 text-[11px] ${STATUS_STYLE[m.status] ?? ""}`}>{m.status}</span>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  {new Date(m.sent_at ?? m.created_at).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}
                </span>
              </button>
              {open === m.id && (
                <div className="border-t px-3 py-2 text-sm space-y-2">
                  <div className="text-xs text-muted-foreground">
                    {KIND_LABELS[m.kind as Kind]} · To {m.to_addresses?.join(", ")}
                    {m.cc_addresses?.length ? ` · Cc ${m.cc_addresses.join(", ")}` : ""}
                  </div>
                  <pre className="whitespace-pre-wrap font-sans">{m.body}</pre>
                  {m.status === "failed" && (
                    <div className="flex items-center justify-between gap-2 text-xs text-red-600 dark:text-red-400">
                      <span>{m.error}</span>
                      <Button size="sm" variant="outline" onClick={() => edit(m)}>
                        <RotateCcw className="h-3.5 w-3.5 mr-1" /> Retry
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
