import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getRequest } from "@tanstack/react-start/server";

/**
 * Client communications. Staff draft inside Njia Smart, then send through Resend.
 * Every message (draft, sent or failed) lives in public.client_messages, so the
 * same log can carry WhatsApp and SMS later.
 *
 * Who can send: anyone who can see the client (RLS on public.clients already
 * limits "assigned-only" staff to their own clients). Receipts additionally
 * need full Accounts access.
 */

const db = supabaseAdmin as any;

export const MESSAGE_KINDS = ["general", "document_request", "progress_report", "receipt"] as const;

const email = z.string().trim().toLowerCase().email().max(254);

const draftInput = z.object({
  id: z.string().uuid().optional(),
  client_id: z.string().uuid(),
  kind: z.enum(MESSAGE_KINDS),
  to: z.array(email).max(10),
  cc: z.array(email).max(10).default([]),
  subject: z.string().max(200),
  body: z.string().max(20000),
  related_type: z.enum(["payment", "tax_return", "engagement", "advisory_project"]).nullish(),
  related_id: z.string().uuid().nullish(),
});
type DraftInput = z.infer<typeof draftInput>;

function senderConfig() {
  const apiKey = process.env.RESEND_API_KEY;
  // Domain verified in Resend. Staff whose login email is on it send as themselves.
  const domain = (process.env.RESEND_SENDING_DOMAIN || "gknahashon.co.ke").toLowerCase();
  const fallbackFrom = process.env.RESEND_FROM_ADDRESS || `communications@${domain}`;
  const fromName = process.env.RESEND_FROM_NAME || "G.K. Nahashon & Company";
  return { apiKey, domain, fallbackFrom, fromName };
}

async function assertCanMessage(ctx: { supabase: any; userId: string }, clientId: string, kind: string) {
  const { data: client } = await ctx.supabase
    .from("clients")
    .select("id")
    .eq("id", clientId)
    .maybeSingle();
  if (!client) throw new Error("You don't have access to this client.");
  if (kind === "receipt") {
    const { data: ok } = await ctx.supabase.rpc("has_full_module", {
      _user_id: ctx.userId,
      _module: "accounts",
    });
    if (!ok) throw new Error("Only Accounts staff can send receipts.");
  }
  return client as { id: string };
}

async function senderIdentity(userId: string) {
  const [{ data: profile }, { data: authUser }] = await Promise.all([
    db.from("profiles").select("full_name").eq("id", userId).maybeSingle(),
    db.auth.admin.getUserById(userId),
  ]);
  return {
    name: (profile?.full_name as string | undefined) || authUser?.user?.email || "Staff",
    email: (authUser?.user?.email as string | undefined) ?? null,
  };
}

async function upsertDraft(userId: string, input: DraftInput) {
  const { domain, fallbackFrom } = senderConfig();
  const me = await senderIdentity(userId);
  // Send from the staff member's own mailbox so replies land in their inbox.
  // Anyone without a firm-domain login falls back to the shared address, with reply-to set to them.
  const ownMailbox = !!me.email && me.email.toLowerCase().endsWith(`@${domain}`);
  const row = {
    client_id: input.client_id,
    kind: input.kind,
    to_addresses: input.to,
    cc_addresses: input.cc,
    subject: input.subject,
    body: input.body,
    related_type: input.related_type ?? null,
    related_id: input.related_id ?? null,
    from_address: ownMailbox ? me.email! : fallbackFrom,
    from_name: me.name,
    reply_to: ownMailbox ? null : me.email,
    sent_by: userId,
    sent_by_name: me.name,
    updated_at: new Date().toISOString(),
  };
  if (input.id) {
    const { data, error } = await db
      .from("client_messages")
      .update(row)
      .eq("id", input.id)
      .eq("sent_by", userId)
      .in("status", ["draft", "failed"])
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new Error("This draft no longer exists or was already sent.");
    return data;
  }
  const { data, error } = await db
    .from("client_messages")
    .insert({ ...row, status: "draft" })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

const SIGNATURE = {
  firm: "GK Nahashon & Company",
  tagline: "Certified Public Accountants of Kenya",
  address: "Wema House, 2nd Floor, Suite 8, Limuru Road Ruaka.",
  phones: "0715 008 008  |  0716 005 555  |  0719 68 68 68  |  0700 058 630",
  web: "www.gknahashon.co.ke",
  services: "AUDIT | TAX | ACCOUNTING | CONSULTING | ICT",
};

/** Public URL of the logo, served from this app's /public folder. */
function logoUrl() {
  const base =
    process.env.APP_PUBLIC_URL ||
    (() => {
      try {
        const req = getRequest();
        const host = req?.headers.get("x-forwarded-host") || req?.headers.get("host");
        return host ? `https://${host}` : "";
      } catch {
        return "";
      }
    })();
  return base ? `${base.replace(/\/$/, "")}/email-logo.png` : null;
}

function signatureText(senderName: string) {
  return [
    "",
    "",
    "--",
    senderName,
    SIGNATURE.firm,
    SIGNATURE.tagline,
    SIGNATURE.address,
    `Tel: ${SIGNATURE.phones}`,
    SIGNATURE.web,
    SIGNATURE.services,
  ].join("\n");
}

function renderHtml(body: string, senderName: string) {
  const paragraphs = escapeHtml(body)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
  const logo = logoUrl();
  const navy = "#41449B";
  const orange = "#EE4B23";
  return `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2933">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;border-top:4px solid ${orange}">
<tr><td style="padding:28px 28px 8px;font-size:15px;line-height:1.6">${paragraphs}</td></tr>
<tr><td style="padding:8px 28px 28px">
<table role="presentation" cellpadding="0" cellspacing="0" style="border-top:1px solid #e4e7eb;padding-top:16px;width:100%"><tr>
${logo ? `<td valign="top" style="padding:16px 16px 0 0;width:72px"><img src="${logo}" width="72" alt="GK Nahashon & Company" style="display:block;width:72px;height:auto;border:0"></td>` : ""}
<td valign="top" style="padding-top:16px;font-size:12px;line-height:1.55;color:#3e4c59">
<div style="font-size:14px;font-weight:bold;color:#1f2933">${escapeHtml(senderName)}</div>
<div style="font-size:13px;font-weight:bold;color:${navy}">${SIGNATURE.firm}</div>
<div style="font-style:italic">${SIGNATURE.tagline}</div>
<div>${SIGNATURE.address}</div>
<div>Tel: ${SIGNATURE.phones.replace(/ {2}\| {2}/g, " &nbsp;|&nbsp; ")}</div>
<div><a href="https://${SIGNATURE.web}" style="color:${orange};text-decoration:none">${SIGNATURE.web}</a></div>
<div style="margin-top:6px;font-size:11px;font-weight:bold;letter-spacing:1px;color:${navy}">${SIGNATURE.services}</div>
</td></tr></table>
</td></tr>
</table></td></tr></table></body></html>`;
}

/** Messages for one client: the caller's own drafts plus everything sent. */
export const listClientMessages = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ client_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("client_messages" as any)
      .select("*")
      .eq("client_id", data.client_id)
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    const { data: canReceipt } = await context.supabase.rpc("has_full_module", {
      _user_id: context.userId,
      _module: "accounts",
    });
    return {
      messages: (rows ?? []) as any[],
      canSendReceipts: !!canReceipt,
      configured: !!senderConfig().apiKey,
    };
  });

export const saveClientMessageDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => draftInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertCanMessage(context, data.client_id, data.kind);
    return upsertDraft(context.userId, data);
  });

export const deleteClientMessageDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await db
      .from("client_messages")
      .delete()
      .eq("id", data.id)
      .eq("sent_by", context.userId)
      .eq("status", "draft");
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const sendClientMessage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    draftInput
      .extend({
        to: z.array(email).min(1, "Add at least one recipient").max(10),
        subject: z.string().trim().min(1, "Subject is required").max(200),
        body: z.string().trim().min(1, "Message is required").max(20000),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    await assertCanMessage(context, data.client_id, data.kind);
    const { apiKey } = senderConfig();
    if (!apiKey) throw new Error("Email sending is not configured yet (RESEND_API_KEY missing).");

    const draft = await upsertDraft(context.userId, data);

    // Claim the row so a double-click can't send twice.
    const { data: claimed } = await db
      .from("client_messages")
      .update({ status: "sending", error: null })
      .eq("id", draft.id)
      .in("status", ["draft", "failed"])
      .select("id")
      .maybeSingle();
    if (!claimed) throw new Error("This message is already being sent.");

    const payload: Record<string, unknown> = {
      from: `${draft.from_name} <${draft.from_address}>`,
      to: draft.to_addresses,
      subject: draft.subject,
      text: draft.body + signatureText(draft.sent_by_name ?? "Staff"),
      html: renderHtml(draft.body, draft.sent_by_name ?? "Staff"),
      tags: [
        { name: "kind", value: draft.kind },
        { name: "message_id", value: draft.id },
      ],
    };
    if (draft.cc_addresses?.length) payload.cc = draft.cc_addresses;
    if (draft.reply_to) payload.reply_to = draft.reply_to;
    // Resend doesn't write to the Hostinger "Sent" folder, so BCC the sender a copy for their records.
    const selfCopy = draft.reply_to ?? draft.from_address;
    if (selfCopy && !draft.to_addresses.includes(selfCopy)) payload.bcc = [selfCopy];

    let providerId: string | null = null;
    let failure: string | null = null;
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `client-message-${draft.id}-${draft.updated_at}`,
        },
        body: JSON.stringify(payload),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) failure = json?.message || `Resend error ${res.status}`;
      else providerId = json?.id ?? null;
    } catch (e) {
      failure = e instanceof Error ? e.message : "Network error";
    }

    const now = new Date().toISOString();
    const { data: final } = await db
      .from("client_messages")
      .update(
        failure
          ? { status: "failed", error: failure, updated_at: now }
          : { status: "sent", provider_message_id: providerId, sent_at: now, updated_at: now },
      )
      .eq("id", draft.id)
      .select("*")
      .single();
    if (failure) throw new Error(`Could not send: ${failure}. Saved as failed — you can retry.`);
    return final;
  });
