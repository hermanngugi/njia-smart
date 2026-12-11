import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getRequest } from "@tanstack/react-start/server";
import { buildInvoicePdf } from "@/lib/invoice-pdf.server";
import { buildStatementPdf } from "@/lib/statement-pdf.server";
import { buildCreditNotePdf } from "@/lib/credit-note-pdf.server";
import type { AppRole } from "@/lib/auth";
import { buildCreditNotePdf } from "@/lib/credit-note-pdf.server";
import {
  KIND_LABELS,
  LANE_BY_KIND,
  MESSAGE_KINDS,
  RECORD_KINDS,
  allowedKinds,
  findBlanks,
  creditNoteTemplate,
  invoiceTemplate,
  reminderTemplate,
  statementTemplate,
  creditNoteTemplate,
  progressTemplate,
  receiptTemplate,
  type MessageKind,
  type ProgressLine,
} from "@/lib/client-email-rules";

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

const email = z.string().trim().toLowerCase().email().max(254);

const draftInput = z.object({
  id: z.string().uuid().optional(),
  client_id: z.string().uuid(),
  kind: z.enum(MESSAGE_KINDS),
  to: z.array(email).max(10),
  cc: z.array(email).max(10).default([]),
  subject: z.string().max(200),
  body: z.string().max(20000),
  related_type: z
    .enum(["payment", "invoice", "tax_return", "engagement", "advisory_project", "credit_note"])
    .nullish(),
  related_id: z.string().uuid().nullish(),
});
type DraftInput = z.infer<typeof draftInput>;

function senderConfig() {
  const apiKey = process.env.RESEND_API_KEY;
  // Domain verified in Resend. Staff whose login email is on it send as themselves.
  const domain = (process.env.RESEND_SENDING_DOMAIN || "gknahashon.co.ke").toLowerCase();
  const fallbackFrom = process.env.RESEND_FROM_ADDRESS || `communications@${domain}`;
  const fromName = process.env.RESEND_FROM_NAME || "G.K. Nahashon & Company";
  const adminFrom = process.env.RESEND_ADMIN_ADDRESS || `admin@${domain}`;
  const accountsFrom = process.env.RESEND_ACCOUNTS_ADDRESS || `accounts@${domain}`;
  const perUserDaily = Number(process.env.EMAIL_DAILY_LIMIT_PER_USER) || 40;
  // Resend free plan allows 100 a day across the whole firm.
  const firmDaily = Number(process.env.EMAIL_DAILY_LIMIT_FIRM) || 90;
  return { apiKey, domain, fallbackFrom, fromName, adminFrom, accountsFrom, perUserDaily, firmDaily };
}

async function myRoles(userId: string): Promise<AppRole[]> {
  const { data } = await db.from("user_roles").select("role").eq("user_id", userId);
  return ((data ?? []) as { role: AppRole }[]).map((r) => r.role);
}

/** Start of today in Nairobi, as an ISO instant (Kenya has no daylight saving: UTC+3). */
function nairobiDayStart() {
  const now = new Date(Date.now() + 3 * 3600_000);
  now.setUTCHours(0, 0, 0, 0);
  return new Date(now.getTime() - 3 * 3600_000).toISOString();
}

/**
 * Who may write this kind of message to this client. Checked on save and again on send.
 * - the kind must match the person's duties
 * - they must be able to see the client (RLS: assigned-only staff only see their own clients)
 * - receipts / invoices must point at a real payment / invoice they can see
 */
async function assertCanMessage(
  ctx: { supabase: any; userId: string },
  input: { client_id: string; kind: MessageKind; related_type?: string | null; related_id?: string | null },
) {
  const roles = await myRoles(ctx.userId);
  if (!allowedKinds(roles).includes(input.kind))
    throw new Error(`Your role can't send ${KIND_LABELS[input.kind].toLowerCase()} emails.`);
  const { data: client } = await ctx.supabase.from("clients").select("id").eq("id", input.client_id).maybeSingle();
  if (!client) throw new Error("You don't have access to this client.");
  const need = RECORD_KINDS[input.kind];
  if (need) {
    if (input.related_type !== need || !input.related_id)
      throw new Error(`Open this from the ${need} so the email is filled from the real record.`);
    const { data: rec } = await ctx.supabase
      .from(need === "payment" ? "payments" : need === "credit_note" ? "credit_notes" : "invoices")
      .select("id, client_id")
      .eq("id", input.related_id)
      .maybeSingle();
    if (!rec || rec.client_id !== input.client_id) throw new Error(`That ${need} isn't available to you for this client.`);
  }
  return { roles, isAdmin: roles.includes("director") || roles.includes("admin") };
}

async function assertUnderDailyLimit(userId: string) {
  const { perUserDaily, firmDaily } = senderConfig();
  const since = nairobiDayStart();
  const count = (q: any) => q.in("status", ["sending", "sent"]).gte("created_at", since);
  const [mine, firm] = await Promise.all([
    count(db.from("client_messages").select("id", { count: "exact", head: true }).eq("sent_by", userId)),
    count(db.from("client_messages").select("id", { count: "exact", head: true })),
  ]);
  if ((mine.count ?? 0) >= perUserDaily)
    throw new Error(`Daily limit reached (${perUserDaily} emails per person). Try again tomorrow.`);
  if ((firm.count ?? 0) >= firmDaily)
    throw new Error("The firm's daily email limit has been reached. Try again tomorrow.");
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
  const cfg = senderConfig();
  const me = await senderIdentity(userId);
  const lane = LANE_BY_KIND[input.kind];
  let fromAddress: string;
  let fromName: string;
  let replyTo: string | null;
  if (lane === "admin" || lane === "accounts") {
    // Shared firm mailboxes: replies go to the shared inbox; the sender still gets a BCC copy.
    fromAddress = lane === "admin" ? cfg.adminFrom : cfg.accountsFrom;
    fromName = `${cfg.fromName} – ${lane === "admin" ? "Admin" : "Accounts"}`;
    replyTo = fromAddress;
  } else {
    // Own mailbox so replies land in the staff member's inbox; otherwise the shared address with reply-to set to them.
    const ownMailbox = !!me.email && me.email.toLowerCase().endsWith(`@${cfg.domain}`);
    fromAddress = ownMailbox ? me.email! : cfg.fallbackFrom;
    fromName = me.name;
    replyTo = ownMailbox ? null : me.email;
  }
  const row = {
    client_id: input.client_id,
    kind: input.kind,
    to_addresses: input.to,
    cc_addresses: input.cc,
    subject: input.subject,
    body: input.body,
    related_type: input.related_type ?? null,
    related_id: input.related_id ?? null,
    from_address: fromAddress,
    from_name: fromName,
    reply_to: replyTo,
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

const CREDIT_REASON_LABELS: Record<string, string> = {
  wrong_amount: "Wrong amount",
  wrong_client: "Wrong client",
  service_cancelled: "Service cancelled",
  duplicate: "Duplicate invoice",
  discount: "Discount / concession",
  other: "Other",
};

/** Credit note + its invoice + client, as the PDF and the email template need them. `sb` defaults to the service client. */
async function loadCreditNote(id: string, sb: any = db) {
  const { data: c } = await sb.from("credit_notes").select("*").eq("id", id).maybeSingle();
  if (!c) throw new Error("Credit note not found.");
  const [i, cl] = await Promise.all([
    sb.from("invoices").select("invoice_number,total,amount_paid,credited,currency").eq("id", c.invoice_id).maybeSingle(),
    sb.from("clients").select("name").eq("id", c.client_id).maybeSingle(),
  ]);
  const inv = i.data;
  if (!inv) throw new Error("Invoice not found.");
  const currency = inv.currency || "KES";
  return {
    client_id: c.client_id as string,
    pdf: {
      creditNumber: c.credit_number as string,
      issueDate: c.issue_date as string,
      clientName: (cl.data?.name as string) || "Client",
      invoiceNumber: inv.invoice_number as string,
      invoiceTotal: Number(inv.total),
      amount: Number(c.amount),
      currency,
      reasonLabel: CREDIT_REASON_LABELS[c.reason_code] ?? c.reason_code,
      reason: c.reason as string,
      balance: Math.max(0, Number(inv.total) - Number(inv.amount_paid || 0) - Number(inv.credited || 0)),
    },
  };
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
    const roles = await myRoles(context.userId);
    return {
      messages: (rows ?? []) as any[],
      kinds: allowedKinds(roles),
      isAdmin: roles.includes("director") || roles.includes("admin"),
      configured: !!senderConfig().apiKey,
    };
  });

export const saveClientMessageDraft = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => draftInput.parse(d))
  .handler(async ({ data, context }) => {
    await assertCanMessage(context, data);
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

/** Every unpaid, issued invoice for a client, oldest first. */
async function loadStatement(clientId: string) {
  const [{ data: client }, { data: invs }] = await Promise.all([
    db.from("clients").select("company_name,kra_pin,email").eq("id", clientId).maybeSingle(),
    db
      .from("invoices")
      .select("id,invoice_number,issue_date,due_date,total,amount_paid,currency")
      .eq("client_id", clientId)
      .neq("status", "draft")
      .order("issue_date"),
  ]);
  const todayMs = Date.now();
  const lines = (invs ?? [])
    .filter((i: any) => Number(i.total || 0) - Number(i.amount_paid || 0) > 0.005)
    .map((i: any) => ({
      number: i.invoice_number as string,
      issued: i.issue_date as string,
      due: i.due_date as string,
      total: Number(i.total || 0),
      paid: Number(i.amount_paid || 0),
      daysOverdue: Math.max(0, Math.floor((todayMs - Date.parse(i.due_date)) / 86400000)),
    }));
  return {
    client: client ?? {},
    asOf: new Date().toISOString().slice(0, 10),
    currency: (invs?.[0]?.currency as string) || "KES",
    lines,
  };
}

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
    await assertCanMessage(context, data);
    const { apiKey } = senderConfig();
    if (!apiKey) throw new Error("Email sending is not configured yet (RESEND_API_KEY missing).");
    const blanks = findBlanks(data.subject, data.body);
    if (blanks.length)
      throw new Error(`Fill in or remove ${blanks.join(", ")} before sending.`);
    await assertUnderDailyLimit(context.userId);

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

    // A credit note email carries the credit note as a PDF.
    let attachments: { filename: string; content: string }[] | undefined;
    if (draft.kind === "credit_note" && draft.related_id) {
      try {
        const cn = await loadCreditNote(draft.related_id);
        const pdf = await buildCreditNotePdf(cn.pdf);
        attachments = [{ filename: `Credit note ${cn.pdf.creditNumber}.pdf`, content: Buffer.from(pdf).toString("base64") }];
      } catch (e) {
        await db.from("client_messages").update({ status: "draft" }).eq("id", draft.id);
        throw new Error(`Could not build the credit note PDF: ${e instanceof Error ? e.message : "unknown error"}`);
      }
    }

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
    if (attachments) payload.attachments = attachments;
    if (draft.cc_addresses?.length) payload.cc = draft.cc_addresses;
    if (draft.reply_to) payload.reply_to = draft.reply_to;
    // Resend doesn't write to the Hostinger "Sent" folder, so BCC the sender a copy for their records.
    const me = await senderIdentity(context.userId);
    const selfCopy = me.email ?? draft.reply_to ?? draft.from_address;
    if (selfCopy && !draft.to_addresses.includes(selfCopy)) payload.bcc = [selfCopy];

    let providerId: string | null = null;
    let failure: string | null = null;
    // Statements carry a PDF of everything the client still owes.
    if (draft.kind === "statement") {
      try {
        const st = await loadStatement(draft.client_id);
        if (!st.lines.length) throw new Error("this client has nothing outstanding");
        const bytes = await buildStatementPdf(st);
        payload.attachments = [
          {
            filename: `Statement ${new Date().toISOString().slice(0, 10)}.pdf`,
            content: Buffer.from(bytes).toString("base64"),
          },
        ];
      } catch (e) {
        failure = `Could not attach the statement PDF (${e instanceof Error ? e.message : "error"})`;
      }
    }
    // Credit note emails carry the credit note as a PDF.
    if (draft.related_type === "credit_note" && draft.related_id) {
      try {
        const { data: cn } = await db
          .from("credit_notes")
          .select("*, invoices(invoice_number,total,currency), clients(company_name,kra_pin)")
          .eq("id", draft.related_id)
          .maybeSingle();
        if (!cn) throw new Error("credit note not found");
        const bytes = await buildCreditNotePdf({
          credit_number: cn.credit_number,
          issue_date: cn.issue_date,
          amount: Number(cn.amount),
          reason: cn.reason,
          currency: cn.invoices?.currency || "KES",
          invoice_number: cn.invoices?.invoice_number ?? "",
          invoice_total: Number(cn.invoices?.total || 0),
          client: cn.clients ?? {},
        });
        payload.attachments = [
          {
            filename: `Credit note ${String(cn.credit_number).replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`,
            content: Buffer.from(bytes).toString("base64"),
          },
        ];
      } catch (e) {
        failure = `Could not attach the credit note PDF (${e instanceof Error ? e.message : "error"})`;
      }
    }
    // Invoice emails always carry the invoice itself as a PDF.
    if (draft.related_type === "invoice" && draft.related_id) {
      try {
        const [{ data: inv }, { data: items }] = await Promise.all([
          db
            .from("invoices")
            .select("*, clients(company_name,kra_pin,email,phone)")
            .eq("id", draft.related_id)
            .maybeSingle(),
          db
            .from("invoice_items")
            .select("description,quantity,unit_price,amount")
            .eq("invoice_id", draft.related_id)
            .order("sort_order"),
        ]);
        if (!inv) throw new Error("invoice not found");
        const bytes = await buildInvoicePdf({
          ...inv,
          client: inv.clients ?? {},
          items: items ?? [],
        });
        payload.attachments = [
          {
            filename: `Invoice ${String(inv.invoice_number).replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`,
            content: Buffer.from(bytes).toString("base64"),
          },
        ];
      } catch (e) {
        failure = `Could not attach the invoice PDF (${e instanceof Error ? e.message : "error"})`;
      }
    }
    try {
      if (failure) throw new Error(failure);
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

/**
 * Fill a draft from real records. Everything is read with the caller's own access (RLS),
 * so nobody can pull a payment, invoice or piece of work they couldn't open themselves.
 */
export const getMessagePrefill = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        client_id: z.string().uuid(),
        kind: z.enum(["receipt", "invoice", "progress_report", "reminder", "statement", "credit_note"]),
        ref: z.string().uuid().optional(),
        greet: z.string().max(200),
        client_name: z.string().max(200),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    const base = { greet: data.greet, clientName: data.client_name };
    if (data.kind === "receipt") {
      if (!data.ref) throw new Error("No payment selected.");
      const { data: p } = await sb.from("payments").select("*").eq("id", data.ref).maybeSingle();
      if (!p || p.client_id !== data.client_id) throw new Error("Payment not found.");
      let inv: any = null;
      let balance: number | null = null;
      if (p.invoice_id) {
        const [i, pays] = await Promise.all([
          sb.from("invoices").select("invoice_number,total,currency").eq("id", p.invoice_id).maybeSingle(),
          sb.from("payments").select("amount").eq("invoice_id", p.invoice_id),
        ]);
        inv = i.data;
        if (inv) balance = Number(inv.total || 0) - (pays.data ?? []).reduce((a: number, r: any) => a + Number(r.amount || 0), 0);
      }
      return {
        ...receiptTemplate({
          ...base,
          amount: Number(p.amount),
          currency: inv?.currency || "KES",
          paidOn: p.payment_date,
          method: p.method,
          reference: p.reference,
          invoiceNumber: inv?.invoice_number,
          balance,
        }),
        related_type: "payment" as const,
        related_id: p.id as string,
      };
    }
    if (data.kind === "credit_note") {
      if (!data.ref) throw new Error("No credit note selected.");
      const cn = await loadCreditNote(data.ref, sb);
      if (cn.client_id !== data.client_id) throw new Error("Credit note not found.");
      return {
        ...creditNoteTemplate({
          ...base,
          creditNumber: cn.pdf.creditNumber,
          invoiceNumber: cn.pdf.invoiceNumber,
          issueDate: cn.pdf.issueDate,
          amount: cn.pdf.amount,
          currency: cn.pdf.currency,
          reason: cn.pdf.reason,
          balance: cn.pdf.balance,
        }),
        related_type: "credit_note" as const,
        related_id: data.ref,
      };
    }
    if (data.kind === "invoice") {
      if (!data.ref) throw new Error("No invoice selected.");
      const [i, items, pays] = await Promise.all([
        sb.from("invoices").select("*").eq("id", data.ref).maybeSingle(),
        sb.from("invoice_items").select("description,amount").eq("invoice_id", data.ref).order("sort_order"),
        sb.from("payments").select("amount").eq("invoice_id", data.ref),
      ]);
      const inv = i.data;
      if (!inv || inv.client_id !== data.client_id) throw new Error("Invoice not found.");
      const paid = (pays.data ?? []).reduce((a: number, r: any) => a + Number(r.amount || 0), 0);
      return {
        ...invoiceTemplate({
          ...base,
          invoiceNumber: inv.invoice_number,
          issueDate: inv.issue_date,
          dueDate: inv.due_date,
          total: Number(inv.total),
          paid,
          currency: inv.currency || "KES",
          items: (items.data ?? []).map((r: any) => ({ description: r.description, amount: Number(r.amount) })),
        }),
        related_type: "invoice" as const,
        related_id: inv.id as string,
      };
    }
    if (data.kind === "reminder") {
      if (!data.ref) throw new Error("No invoice selected.");
      const [i, pays] = await Promise.all([
        sb.from("invoices").select("*").eq("id", data.ref).maybeSingle(),
        sb.from("payments").select("amount").eq("invoice_id", data.ref),
      ]);
      const inv = i.data;
      if (!inv || inv.client_id !== data.client_id) throw new Error("Invoice not found.");
      const paid = (pays.data ?? []).reduce((a: number, r: any) => a + Number(r.amount || 0), 0);
      const balance = Number(inv.total || 0) - paid;
      if (balance <= 0.005) throw new Error("This invoice is already fully paid.");
      return {
        ...reminderTemplate({
          ...base,
          invoiceNumber: inv.invoice_number,
          dueDate: inv.due_date,
          balance,
          currency: inv.currency || "KES",
          daysOverdue: Math.max(0, Math.floor((Date.now() - Date.parse(inv.due_date)) / 86400000)),
        }),
        related_type: "invoice" as const,
        related_id: inv.id as string,
      };
    }
    if (data.kind === "credit_note") {
      if (!data.ref) throw new Error("No credit note selected.");
      const { data: cn } = await sb.from("credit_notes").select("*").eq("id", data.ref).maybeSingle();
      if (!cn || cn.client_id !== data.client_id) throw new Error("Credit note not found.");
      const { data: inv } = await sb.from("invoices").select("invoice_number,total,amount_paid,credited,currency").eq("id", cn.invoice_id).maybeSingle();
      if (!inv) throw new Error("Invoice not found.");
      return {
        ...creditNoteTemplate({
          ...base,
          creditNumber: cn.credit_number,
          invoiceNumber: inv.invoice_number,
          amount: Number(cn.amount),
          currency: inv.currency || "KES",
          reason: cn.reason,
          balanceAfter: Number(inv.total || 0) - Number(inv.amount_paid || 0) - Number(inv.credited || 0),
        }),
        related_type: "credit_note" as const,
        related_id: cn.id as string,
      };
    }
    if (data.kind === "statement") {
      const { data: c } = await sb.from("clients").select("id").eq("id", data.client_id).maybeSingle();
      if (!c) throw new Error("You don't have access to this client.");
      const st = await loadStatement(data.client_id);
      if (!st.lines.length) throw new Error("This client has nothing outstanding to put on a statement.");
      return {
        ...statementTemplate({
          ...base,
          asOf: st.asOf,
          currency: st.currency,
          total: st.lines.reduce((a: number, l: any) => a + (l.total - l.paid), 0),
          lines: st.lines.map((l: any) => ({ number: l.number, due: l.due, balance: l.total - l.paid })),
        }),
        related_type: null,
        related_id: null,
      };
    }
    // progress report: open work for this client
    const CLOSED = ["filed", "completed", "closed", "cancelled", "done"];
    const [t, e, a] = await Promise.all([
      sb.from("tax_returns").select("return_type,due_date,status").eq("client_id", data.client_id),
      sb.from("engagements").select("title,type,due_date,status,completion_pct").eq("client_id", data.client_id),
      sb.from("advisory_projects").select("title,due_date,status,stage").eq("client_id", data.client_id),
    ]);
    const lines: ProgressLine[] = [
      ...(t.data ?? []).map((r: any) => ({ title: `${String(r.return_type).toUpperCase()} return`, status: r.status, due: r.due_date })),
      ...(e.data ?? []).map((r: any) => ({ title: r.title, status: r.status, due: r.due_date, pct: r.completion_pct })),
      ...(a.data ?? []).map((r: any) => ({ title: r.title, status: r.stage || r.status, due: r.due_date })),
    ]
      .filter((l) => !CLOSED.includes(String(l.status)))
      .slice(0, 15);
    if (!lines.length) throw new Error("There is no open work for this client to report on.");
    return { ...progressTemplate({ ...base, lines }), related_type: null, related_id: null };
  });
