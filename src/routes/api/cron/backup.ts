import { createFileRoute } from "@tanstack/react-router";
import { timingSafeEqual } from "node:crypto";
import { runBackup } from "@/lib/backup.server";

const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

// Called daily by Vercel Cron, which sends "Authorization: Bearer <CRON_SECRET>".
export const Route = createFileRoute("/api/cron/backup")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const secret = process.env.CRON_SECRET;
        if (!secret) return text("CRON_SECRET is not set", 503);
        const given = Buffer.from(request.headers.get("authorization") ?? "");
        const want = Buffer.from(`Bearer ${secret}`);
        if (given.length !== want.length || !timingSafeEqual(given, want)) return text("Unauthorized", 401);
        try {
          const r = await runBackup("scheduled");
          return text(`ok ${r.tables} tables, ${r.rows} rows`, 200);
        } catch (e: any) {
          return text(`failed: ${e?.message ?? "error"}`, 500);
        }
      },
    },
  },
});
