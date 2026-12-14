import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { buildLetterPdf } from "@/lib/letter-pdf.server";
import { sha256 } from "@/lib/engagement-letters.server";

const db = supabaseAdmin as any;
const tokenSchema = z.string().min(20).max(100).regex(/^[A-Za-z0-9_-]+$/);

async function findByToken(token: string) {
  const { data } = await db
    .from("engagement_letters")
    .select("*, clients(company_name, first_name, last_name)")
    .eq("token_hash", sha256(token))
    .maybeSingle();
  return data as any;
}
const clientLabel = (c: any) =>
  c?.company_name || [c?.first_name, c?.last_name].filter(Boolean).join(" ") || "the Client";

/** Public: what the client sees on the signing page. Reveals nothing unless the link is valid. */
export const getSigningLetter = createServerFn({ method: "GET" })
  .inputValidator((d: unknown) => z.object({ token: tokenSchema }).parse(d))
  .handler(async ({ data }) => {
    const l = await findByToken(data.token);
    if (!l || l.status === "cancelled" || l.status === "draft") return { state: "invalid" as const };
    if (l.status === "signed")
      return { state: "signed" as const, title: l.title, clientName: clientLabel(l.clients), signedAt: l.signed_at as string };
    if (l.token_expires_at && Date.parse(l.token_expires_at) < Date.now()) return { state: "expired" as const };
    return {
      state: "open" as const,
      title: l.title as string,
      body: l.body as string,
      clientName: clientLabel(l.clients),
    };
  });

/** Public: record the signature, build the signed PDF, store it on the client, tell the firm. */
export const signEngagementLetter = createServerFn({ method: "POST" })
  .inputValidator((d: unknown) =>
    z
      .object({
        token: tokenSchema,
        name: z.string().trim().min(3, "Type your full name").max(120),
        email: z.string().trim().email().max(200).optional().or(z.literal("")),
        agree: z.literal(true, { message: "Please tick the box to confirm" }),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const l = await findByToken(data.token);
    if (!l || l.status !== "sent") throw new Error("This link is no longer valid.");
    if (l.token_expires_at && Date.parse(l.token_expires_at) < Date.now())
      throw new Error("This link has expired. Please ask the firm to send a new one.");

    const req = getRequest();
    const ip = (req?.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;
    const agent = (req?.headers.get("user-agent") || "").slice(0, 300) || null;
    const signedAt = new Date().toISOString();
    const hash = sha256(l.body);
    const bytes = await buildLetterPdf({
      title: l.title,
      body: l.body,
      signature: { name: data.name, signedAt, ip, sha256: hash },
    });

    const path = `${l.client_id}/engagement-letter-${l.id}.pdf`;
    const up = await db.storage.from("client-documents").upload(path, bytes, { contentType: "application/pdf", upsert: false });
    if (up.error) throw new Error("Could not store the signed copy. Please try again.");

    // Claim the letter atomically; if another tab signed first, remove our file.
    const { data: claimed } = await db
      .from("engagement_letters")
      .update({
        status: "signed",
        signed_at: signedAt,
        signer_name: data.name,
        signer_email: data.email || null,
        signer_ip: ip,
        signer_agent: agent,
        body_sha256: hash,
        signed_file_path: path,
      })
      .eq("id", l.id)
      .eq("status", "sent")
      .select("id")
      .maybeSingle();
    if (!claimed) {
      await db.storage.from("client-documents").remove([path]);
      throw new Error("This letter has already been signed.");
    }

    const { data: doc } = await db
      .from("documents")
      .insert({ client_id: l.client_id, title: `Signed engagement letter – ${l.title}`, file_path: path, uploaded_by: l.sent_by ?? l.created_by ?? null })
      .select("id")
      .maybeSingle();
    if (doc?.id) await db.from("engagement_letters").update({ document_id: doc.id }).eq("id", l.id);

    // Tell the staff who created and sent it.
    const people = [...new Set([l.created_by, l.sent_by].filter(Boolean))] as string[];
    if (people.length)
      await db.from("notifications").insert(
        people.map((u) => ({
          user_id: u,
          type: "engagement_letter",
          title: "Engagement letter signed",
          body: `${data.name} signed "${l.title}" for ${clientLabel(l.clients)}.`,
          link: `/clients/${l.client_id}`,
          dedupe_key: `letter-signed:${l.id}:${u}`,
        })),
      );

    // Optional emailed copy for the signer; never blocks signing.
    if (data.email && process.env.RESEND_API_KEY) {
      try {
        const domain = (process.env.RESEND_SENDING_DOMAIN || "gknahashon.co.ke").toLowerCase();
        await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: `G.K. Nahashon & Company <${process.env.RESEND_FROM_ADDRESS || `communications@${domain}`}>`,
            to: [data.email],
            subject: `Signed copy – ${l.title}`,
            text: `Dear ${data.name},\n\nThank you. Attached is your signed copy of "${l.title}".\n\nG.K. Nahashon & Company`,
            attachments: [{ filename: "Engagement letter - signed.pdf", content: Buffer.from(bytes).toString("base64") }],
          }),
        });
      } catch {
        /* ignore */
      }
    }
    return { ok: true as const, pdfBase64: Buffer.from(bytes).toString("base64") };
  });
