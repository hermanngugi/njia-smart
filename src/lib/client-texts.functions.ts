import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sendTwilioMessage, toE164 } from "@/lib/twilio.server";

const db = supabaseAdmin as any;
const ROLES = ["director", "admin", "accountant", "accounts_assistant", "tax_consultant", "tax_assistant", "audit_manager", "advisory_officer"];

/** Staff: text a client by SMS or WhatsApp. Every message is logged against the client. */
export const sendClientText = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      client_id: z.string().uuid(),
      channel: z.enum(["sms", "whatsapp"]),
      body: z.string().trim().min(1, "Type a message").max(1000),
      phone: z.string().trim().max(30).optional(),
    }).parse(d))
  .handler(async ({ data, context }: any) => {
    const { data: r } = await db.from("user_roles").select("role").eq("user_id", context.userId).in("role", ROLES);
    if (!(r ?? []).length) throw new Error("You do not have access to message clients.");
    const { data: c } = await db.from("clients").select("phone").eq("id", data.client_id).maybeSingle();
    const to = toE164(data.phone || c?.phone || "");
    if (!to) throw new Error("This client has no valid mobile number. Add one on the client page.");
    const { data: row, error } = await db.from("client_text_messages")
      .insert({ client_id: data.client_id, channel: data.channel, phone: to, body: data.body, sent_by: context.userId })
      .select("id").single();
    if (error) throw new Error(error.message);
    try {
      const origin = new URL(getRequest().url).origin;
      const sent = await sendTwilioMessage({ channel: data.channel, to, body: data.body, statusCallback: `${origin}/api/twilio/status` });
      await db.from("client_text_messages").update({ twilio_sid: sent.sid, status: sent.status, updated_at: new Date().toISOString() }).eq("id", row.id);
      return { ok: true, to };
    } catch (e: any) {
      await db.from("client_text_messages").update({ status: "failed", error: String(e?.message ?? e).slice(0, 300), updated_at: new Date().toISOString() }).eq("id", row.id);
      throw e;
    }
  });
