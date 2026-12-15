import { useState } from "react";
import { toast } from "sonner";
import { DatabaseBackup } from "lucide-react";
import { all, db } from "@/components/work/shared";

const TABLES = [
  "clients", "client_contacts", "client_tax_obligations", "client_assignments", "tax_returns",
  "invoices", "invoice_items", "payments", "credit_notes", "recurring_invoices",
  "supplier_bills", "supplier_bill_payments", "office_expenses", "petty_cash_topups",
  "documents", "engagement_letters", "tasks", "time_entries", "work_logs",
  "profiles", "user_roles", "leave_requests", "ict_tickets",
];

/** Admin-only: download a JSON copy of the firm's records (not the stored files). */
export function DataBackupCard() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function run() {
    setBusy(true);
    const out: Record<string, any> = { exported_at: new Date().toISOString(), tables: {} };
    const skipped: string[] = [];
    for (const t of TABLES) {
      setNote(`Reading ${t}…`);
      try {
        const rows = await all<any>(() => db.from(t).select("*").order("id"));
        // Never put signing-link secrets into a file that can be emailed around.
        out.tables[t] = t === "engagement_letters" ? rows.map(({ token_hash, ...r }) => r) : rows;
      } catch {
        skipped.push(t);
      }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: "application/json" }));
    a.download = `gk-nahashon-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setBusy(false);
    setNote("");
    toast.success(skipped.length ? `Downloaded. Could not read: ${skipped.join(", ")}` : "Backup downloaded");
  }

  return (
    <div className="bg-card border rounded-lg p-5 space-y-3">
      <div className="flex items-center gap-2">
        <DatabaseBackup className="h-4 w-4 text-primary" />
        <h2 className="font-semibold">Data export</h2>
      </div>
      <p className="text-sm text-muted-foreground">
        Downloads a copy of clients, invoices, payments, tax returns, tasks and other records as one file. It does not include uploaded documents. It is an extra copy for safekeeping, not a replacement for the database's own backups. Keep the file somewhere private, because it contains client data.
      </p>
      <button onClick={run} disabled={busy} className="h-9 rounded-md border px-4 text-sm hover:bg-muted disabled:opacity-50">
        {busy ? note || "Working…" : "Download data export"}
      </button>
    </div>
  );
}
