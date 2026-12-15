import { createHmac, timingSafeEqual } from "node:crypto";

export type TextChannel = "sms" | "whatsapp";

/** Kenyan-friendly E.164: 0712 345 678, 254712345678 and +254712345678 all become +254712345678. */
export function toE164(raw: string): string | null {
  let s = String(raw ?? "").replace(/[\s\-().]/g, "");
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (s.startsWith("+")) return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
  if (/^0[17]\d{8}$/.test(s)) return "+254" + s.slice(1);
  if (/^254[17]\d{8}$/.test(s)) return "+" + s;
  if (/^[17]\d{8}$/.test(s)) return "+254" + s;
  return null;
}

export function twilioConfig() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const keySid = process.env.TWILIO_API_KEY_SID || accountSid;
  const keySecret = process.env.TWILIO_API_KEY_SECRET || process.env.TWILIO_AUTH_TOKEN;
  return {
    accountSid, keySid, keySecret,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    smsFrom: process.env.TWILIO_SMS_FROM,
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID,
    whatsappFrom: process.env.TWILIO_WHATSAPP_FROM,
  };
}

export async function sendTwilioMessage(opts: { channel: TextChannel; to: string; body: string; statusCallback?: string }) {
  const c = twilioConfig();
  if (!c.accountSid || !c.keySid || !c.keySecret) throw new Error("Twilio is not set up yet (missing account keys).");
  const form = new URLSearchParams();
  if (opts.channel === "whatsapp") {
    if (!c.whatsappFrom) throw new Error("WhatsApp sender is not set up yet (TWILIO_WHATSAPP_FROM).");
    form.set("To", `whatsapp:${opts.to}`);
    form.set("From", c.whatsappFrom.startsWith("whatsapp:") ? c.whatsappFrom : `whatsapp:${c.whatsappFrom}`);
  } else {
    form.set("To", opts.to);
    if (c.messagingServiceSid) form.set("MessagingServiceSid", c.messagingServiceSid);
    else if (c.smsFrom) form.set("From", c.smsFrom);
    else throw new Error("SMS sender is not set up yet (TWILIO_SMS_FROM or TWILIO_MESSAGING_SERVICE_SID).");
  }
  form.set("Body", opts.body);
  if (opts.statusCallback) form.set("StatusCallback", opts.statusCallback);
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${c.accountSid}/Messages.json`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(`${c.keySid}:${c.keySecret}`).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = json?.code;
    if (code === 63016 || code === 63018)
      throw new Error("WhatsApp only allows free-form messages within 24 hours of the client's last message. Use SMS, or an approved template.");
    throw new Error(json?.message || `Twilio error ${res.status}`);
  }
  return { sid: json.sid as string, status: (json.status as string) || "queued" };
}

/** Twilio signs webhooks with HMAC-SHA1 of the full URL plus the sorted POST fields, keyed by the auth token. */
export function validTwilioSignature(url: string, params: Record<string, string>, signature: string | null) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const want = Buffer.from(createHmac("sha1", token).update(data).digest("base64"));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}
