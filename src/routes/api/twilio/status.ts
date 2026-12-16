import { createFileRoute } from "@tanstack/react-router";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { validTwilioSignature } from "@/lib/twilio.server";

const db = supabaseAdmin as any;
const publicUrl = (request: Request) => {
  const u = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") || u.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host") || u.host;
  return `${proto}://${host}${u.pathname}`;
};

// Twilio reports delivery progress (sent, delivered, undelivered, failed) for messages we sent.
export const Route = createFileRoute("/api/twilio/status")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const params = Object.fromEntries(new URLSearchParams(await request.text())) as Record<string, string>;
        if (!validTwilioSignature(publicUrl(request), params, request.headers.get("x-twilio-signature")))
          return new Response("Forbidden", { status: 403 });
        if (params.MessageSid && params.MessageStatus)
          await db.from("client_text_messages").update({
            status: params.MessageStatus,
            error: params.ErrorCode ? `Twilio error ${params.ErrorCode}` : null,
            updated_at: new Date().toISOString(),
          }).eq("twilio_sid", params.MessageSid);
        return new Response("", { status: 204 });
      },
    },
  },
});
