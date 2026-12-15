import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sha256 } from "@/lib/engagement-letters.server";
import { buildInvoicePdf } from "@/lib/invoice-pdf.server";
import { buildStatementPdf } from "@/lib/statement-pdf.server";

const db = supabaseAdmin as any;
const tokenSchema = z.string().min(20).max(100).regex(/^[A-Za-z0-9_-]+$/);
const HIDDEN = ["draft", "void", "voided", "cancelled"];

async function canManage(userId: string) {
  const { data } = await db.from("user_roles").select("role").eq("user_id", userId).in("role", ["director", "admin", "accountant", "accounts_assistant"]);
  return (data ?? []).length > 0;
}
async function linkFor(token: string) {
  const { data } = await db.from("client_portal_links").select("*").eq("token_hash", sha256(token)).maybeSingle();
  if (!data || data.revoked_at) return null;
  if (data.expires_at && Date.parse(data.expires_at) < Date.now()) return null;
  return data as any;
}

/** Staff: make (or replace) the portal link for a client. The link is shown once; only its hash is kept. */
export const createPortalLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ client_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }: any) => {
    if (!(await canManage(context.userId))) throw new Error("You do not have access to create portal links.");
    await db.from("client_portal_links").update({ revoked_at: new Date().toISOString() }).eq("client_id", data.client_id).is("revoked_at", null);
    const token = randomBytes(32).toString("base64url");
    const { error } = await db.from("client_portal_links").insert({
      client_id: data.client_id,
      token_hash: sha256(token),
      created_by: context.userId,
      expires_at: new Date(Date.now() + 180 * 86400000).toISOString(),
    });
    if (error) throw new Error(error.message);
    return { token };
  });

export const revokePortalLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ client_id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }: any) => {
    if (!(await canManage(context.userId))) throw new Error("You do not have access.");
    await db.from("client_portal_links").update({ revoked_at: new Date().toISOString() }).eq("client_id", data.client_id).is("revoked_at", null);
    return { ok: true };
  });

/** Public: what the client sees. Reveals nothing unless the link is valid. */
export const getPortal = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => z.object({ token: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const l = await linkFor(data.token);
    if (!l) return { state: "invalid" as const };
    const [{ data: c }, { data: inv }, { data: tax }] = await Promise.all([
      db.from("clients").select("company_name, first_name, last_name").eq("id", l.client_id).maybeSingle(),
      db.from("invoices").select("id, invoice_number, issue_date, due_date, total, amount_paid, status, currency, service_line").eq("client_id", l.client_id).order("issue_date", { ascending: false }).limit(100),
      db.from("tax_returns").select("id, return_type, due_date, status, filed_at").eq("client_id", l.client_id).order("due_date", { ascending: false }).limit(60),
    ]);
    db.from("client_portal_links").update({ last_seen_at: new Date().toISOString() }).eq("id", l.id).then(() => {});
    const invoices = (inv ?? []).filter((i: any) => !HIDDEN.includes(String(i.status).toLowerCase()));
    const outstanding = invoices.reduce((s: number, i: any) => s + Math.max(0, Number(i.total) - Number(i.amount_paid || 0)), 0);
    return {
      state: "ok" as const,
      clientName: c?.company_name || [c?.first_name, c?.last_name].filter(Boolean).join(" ") || "Client",
      outstanding,
      invoices,
      filings: tax ?? [],
    };
  });

/** Public: one invoice as a PDF, only if it belongs to the link's client and is not a draft. */
export const getPortalInvoicePdf = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => z.object({ token: tokenSchema, invoice_id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const l = await linkFor(data.token);
    if (!l) throw new Error("This link is no longer valid.");
    const { data: inv } = await db.from("invoices").select("*, clients(company_name,kra_pin,email,phone)").eq("id", data.invoice_id).eq("client_id", l.client_id).maybeSingle();
    if (!inv || HIDDEN.includes(String(inv.status).toLowerCase())) throw new Error("Invoice not found.");
    const { data: items } = await db.from("invoice_items").select("description,quantity,unit_price,amount").eq("invoice_id", inv.id).order("sort_order");
    const bytes = await buildInvoicePdf({ ...inv, client: inv.clients ?? {}, items: items ?? [] });
    return { filename: `Invoice ${String(inv.invoice_number).replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`, base64: Buffer.from(bytes).toString("base64") };
  });

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** Staff: make a fresh link and email it to the client's address on file. */
export const emailPortalLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ client_id: z.string().uuid(), origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }: any) => {
    if (!(await canManage(context.userId))) throw new Error("You do not have access to send portal links.");
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error("Email is not set up (missing RESEND_API_KEY).");
    const { data: c } = await db.from("clients").select("company_name, first_name, last_name, email").eq("id", data.client_id).maybeSingle();
    if (!c?.email) throw new Error("This client has no email address on file.");
    const name = c.company_name || [c.first_name, c.last_name].filter(Boolean).join(" ") || "Client";
    await db.from("client_portal_links").update({ revoked_at: new Date().toISOString() }).eq("client_id", data.client_id).is("revoked_at", null);
    const token = randomBytes(32).toString("base64url");
    const { error } = await db.from("client_portal_links").insert({
      client_id: data.client_id, token_hash: sha256(token), created_by: context.userId,
      expires_at: new Date(Date.now() + 180 * 86400000).toISOString(),
    });
    if (error) throw new Error(error.message);
    const url = `${new URL(data.origin).origin}/portal/${token}`;
    const domain = (process.env.RESEND_SENDING_DOMAIN || "gknahashon.co.ke").toLowerCase();
    const from = `${process.env.RESEND_FROM_NAME || "G.K. Nahashon & Company"} <${process.env.RESEND_ACCOUNTS_ADDRESS || `accounts@${domain}`}>`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to: [c.email], subject: "Your client portal - G.K. Nahashon & Company",
        html: `<p>Dear ${esc(name)},</p><p>You can view your invoices, tax filing status and send us documents securely here:</p><p><a href="${url}">Open your client portal</a></p><p>This private link is valid for 6 months. Please do not share it.</p><p>Kind regards,<br/>G.K. Nahashon &amp; Company</p>`,
      }),
    });
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as any)?.message || `Email failed (${res.status})`);
    return { sentTo: c.email as string };
  });

/** Public: statement of everything still owed, as a PDF. */
export const getPortalStatementPdf = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => z.object({ token: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const l = await linkFor(data.token);
    if (!l) throw new Error("This link is no longer valid.");
    const [{ data: client }, { data: invs }] = await Promise.all([
      db.from("clients").select("company_name,kra_pin,email").eq("id", l.client_id).maybeSingle(),
      db.from("invoices").select("invoice_number,issue_date,due_date,total,amount_paid,currency,status").eq("client_id", l.client_id).order("issue_date"),
    ]);
    const lines = (invs ?? [])
      .filter((i: any) => !HIDDEN.includes(String(i.status).toLowerCase()) && Number(i.total) - Number(i.amount_paid || 0) > 0.005)
      .map((i: any) => ({
        number: i.invoice_number as string, issued: i.issue_date as string, due: i.due_date as string,
        total: Number(i.total || 0), paid: Number(i.amount_paid || 0),
        daysOverdue: Math.max(0, Math.floor((Date.now() - Date.parse(i.due_date)) / 86400000)),
      }));
    if (!lines.length) throw new Error("Nothing is outstanding.");
    const bytes = await buildStatementPdf({ client: client ?? {}, asOf: new Date().toISOString().slice(0, 10), currency: invs?.[0]?.currency || "KES", lines });
    return { filename: `Statement ${new Date().toISOString().slice(0, 10)}.pdf`, base64: Buffer.from(bytes).toString("base64") };
  });

const ALLOWED: Record<string, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};
const uploadTimes = new Map<string, number[]>();

/** Public: the client sends the firm a document. Stored on the client's file and staff are notified. */
export const uploadPortalDocument = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z.object({ token: tokenSchema, name: z.string().trim().min(1).max(150), type: z.string().max(120), base64: z.string().min(10).max(8_500_000) }).parse(d))
  .handler(async ({ data }) => {
    const l = await linkFor(data.token);
    if (!l) throw new Error("This link is no longer valid.");
    if (!ALLOWED[data.type]) throw new Error("Please upload a PDF, image, Word or Excel file.");
    const recent = (uploadTimes.get(l.id) ?? []).filter((t) => Date.now() - t < 3600_000);
    if (recent.length >= 10) throw new Error("Too many uploads. Please try again later.");
    uploadTimes.set(l.id, [...recent, Date.now()]);
    const bytes = Buffer.from(data.base64, "base64");
    if (bytes.length > 6 * 1024 * 1024) throw new Error("The file is too large (6 MB maximum).");
    const safe = data.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = `${l.client_id}/portal/${Date.now()}-${safe}`;
    const up = await db.storage.from("client-documents").upload(path, bytes, { contentType: data.type, upsert: false });
    if (up.error) throw new Error("Could not store the file. Please try again.");
    const { error } = await db.from("documents").insert({ client_id: l.client_id, title: `Client upload: ${data.name}`, file_path: path, uploaded_by: null });
    if (error) {
      await db.storage.from("client-documents").remove([path]);
      throw new Error("Could not save the file. Please try again.");
    }
    const { data: cl } = await db.from("clients").select("company_name").eq("id", l.client_id).maybeSingle();
    const { data: staff } = await db.from("user_roles").select("user_id").in("role", ["director", "admin", "accountant", "accounts_assistant"]);
    const ids = Array.from(new Set<string>((staff ?? []).map((s: any) => s.user_id)));
    if (ids.length)
      await db.from("notifications").insert(ids.map((uid: string) => ({
        user_id: uid, type: "document", title: "Client sent a document",
        body: `${cl?.company_name ?? "A client"} uploaded ${data.name} through the portal.`,
        link: `/clients/${l.client_id}`, dedupe_key: `portal-upload:${path}:${uid}`,
      })));
    return { ok: true };
  });
