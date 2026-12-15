import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { sha256 } from "@/lib/engagement-letters.server";
import { buildInvoicePdf } from "@/lib/invoice-pdf.server";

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
