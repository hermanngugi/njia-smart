import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { MessageSquare } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { sendClientText } from "@/lib/client-texts.functions";

const TEMPLATES = [
  { label: "Payment reminder", body: "Dear client, this is a friendly reminder that you have an outstanding invoice with G.K. Nahashon & Company. Kindly arrange payment. Thank you." },
  { label: "Documents request", body: "Dear client, please send us the documents we requested so we can complete your filing on time. Thank you, G.K. Nahashon & Company." },
  { label: "Filing done", body: "Dear client, your return has been filed. Please contact us if you need the acknowledgement receipt. G.K. Nahashon & Company." },
];

/** Staff: send an SMS or WhatsApp message to the client and see the thread. */
export function ClientTextButton({ clientId, phone }: { clientId: string; phone?: string | null }) {
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<"sms" | "whatsapp">("sms");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [thread, setThread] = useState<any[]>([]);
  const send = useServerFn(sendClientText);
  const load = useCallback(async () => {
    const { data } = await (supabase as any).from("client_text_messages").select("*").eq("client_id", clientId).order("created_at", { ascending: false }).limit(30);
    setThread(data ?? []);
  }, [clientId]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await send({ data: { client_id: clientId, channel, body } });
      toast.success(`Sent to ${r.to}`);
      setBody("");
    } catch (err: any) {
      toast.error(err?.message ?? "Could not send");
    }
    setBusy(false);
    void load();
  }
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} title="SMS or WhatsApp">
        <MessageSquare className="h-3.5 w-3.5 mr-1" /> Text
      </Button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(false)}>
          <div className="w-full max-w-lg max-h-[90vh] overflow-auto rounded-lg border bg-card p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">Message the client</h3>
              <button onClick={() => setOpen(false)} className="text-sm text-muted-foreground">Close</button>
            </div>
            {!phone && <p className="text-sm text-red-600">No phone number on file. Add one with Edit first.</p>}
            <form onSubmit={submit} className="space-y-2">
              <div className="flex gap-2 text-sm">
                {(["sms", "whatsapp"] as const).map((c) => (
                  <button type="button" key={c} onClick={() => setChannel(c)} className={`h-8 rounded-md border px-3 ${channel === c ? "bg-primary text-primary-foreground" : ""}`}>
                    {c === "sms" ? "SMS" : "WhatsApp"}
                  </button>
                ))}
                <span className="ml-auto self-center text-xs text-muted-foreground">{phone}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATES.map((t) => (
                  <button type="button" key={t.label} onClick={() => setBody(t.body)} className="rounded border px-2 py-0.5 text-xs hover:bg-muted">{t.label}</button>
                ))}
              </div>
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} maxLength={1000} placeholder="Type your message" className="w-full rounded-md border bg-background p-2 text-sm" />
              {channel === "whatsapp" && <p className="text-xs text-muted-foreground">WhatsApp free-form messages only go through within 24 hours of the client's last message. Otherwise use SMS.</p>}
              <button disabled={busy || !body.trim() || !phone} className="h-9 rounded-md bg-primary px-3 text-sm text-primary-foreground disabled:opacity-50">{busy ? "Sending..." : "Send"}</button>
            </form>
            <div className="space-y-1.5 border-t pt-3">
              {thread.map((m) => (
                <div key={m.id} className={`rounded-md p-2 text-sm ${m.direction === "in" ? "bg-muted" : "border"}`}>
                  <div className="text-xs text-muted-foreground">
                    {m.direction === "in" ? "Client" : "Sent"} · {m.channel === "sms" ? "SMS" : "WhatsApp"} · {new Date(m.created_at).toLocaleString("en-GB", { timeZone: "Africa/Nairobi" })} · {m.status}{m.error ? ` (${m.error})` : ""}
                  </div>
                  {m.body}
                </div>
              ))}
              {thread.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
