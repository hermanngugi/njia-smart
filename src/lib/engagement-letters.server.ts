import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

const db = supabaseAdmin as any;
export const LETTER_LINK_DAYS = 30;

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** New single-use signing link for a letter. Only the hash is stored, so an old link stops working. */
export async function issueLetterToken(letterId: string): Promise<{ token: string; expires: string }> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + LETTER_LINK_DAYS * 86400000).toISOString();
  const { error } = await db
    .from("engagement_letters")
    .update({ token_hash: sha256(token), token_expires_at: expires })
    .eq("id", letterId)
    .in("status", ["draft", "sent"]);
  if (error) throw new Error(error.message);
  return { token, expires };
}

export function appOrigin(req: Request | undefined | null): string {
  const env = process.env.APP_BASE_URL?.replace(/\/$/, "");
  if (env) return env;
  const host = req?.headers.get("x-forwarded-host") || req?.headers.get("host");
  return host ? `https://${host}` : "";
}

export async function markLetterSent(letterId: string, userId: string) {
  await db
    .from("engagement_letters")
    .update({ status: "sent", sent_at: new Date().toISOString(), sent_by: userId })
    .eq("id", letterId)
    .in("status", ["draft", "sent"]);
}
