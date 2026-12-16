import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { toE164, validTwilioSignature } from "@/lib/twilio.server";

const db = supabaseAdmin as any;
const publicUrl = (request: Request) => {
  const u = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") || u.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || u.host;
  return `${proto}://${host}${u.pathname}`;
};
const last9 = (p: string) => p.replace(/\D/g, "").slice(-9);

// Set this URL as the "A message comes in" webhook on the Twilio number and the WhatsApp sender.
export const Route = createFileRoute("/api/twilio/inbound")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const params = Object.fromEntries(new URLSearchParams(await request.text())) as Record<string, string>;
        if (!validTwilioSignature(publicUrl(request), params, request.headers.get("x-twilio-signature")))
          return new Response("Forbidden", { status: 403 });
        const channel = String(params.From ?? "").startsWith("whatsapp:") ? "whatsapp" : "sms";
        const phone = toE164(String(params.From ?? "").replace("whatsapp:", "")) ?? String(params.From ?? "");
        // Match the sender to a client by the last 9 digits of their number.
        const { data: cands } = await db.from("clients").select("id, company_name, phone").not("phone", "is", null);
        const client = (cands ?? []).find((c: any) => last9(c.phone) === last9(phone) && last9(phone).length === 9);
        await db.from("client_text_messages").insert({
          client_id: client?.id ?? null, direction: "in", channel, phone, body: String(params.Body ?? "").slice(0, 1600),
          status: "received", twilio_sid: params.MessageSid ?? null,
        });
        const { data: staff } = await db.from("user_roles").select("user_id").in("role", ["director", "admin", "accountant", "accounts_assistant"]);
        const ids = Array.from(new Set<string>((staff ?? []).map((s: any) => s.user_id)));
        if (ids.length)
          await db.from("notifications").insert(ids.map((uid: string) => ({
            user_id: uid, type: "message", title: `${channel === "whatsapp" ? "WhatsApp" : "SMS"} from ${client?.company_name ?? phone}`,
            body: String(params.Body ?? "").slice(0, 200), link: client ? `/clients/${client.id}` : "/clients",
            dedupe_key: `text-in:${params.MessageSid}:${uid}`,
          })));
        return new Response("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response/>", { headers: { "content-type": "text/xml" } });
      },
    },
  },
});
