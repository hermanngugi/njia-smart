import { Link } from "@tanstack/react-router";
import { FileText, RefreshCw } from "lucide-react";

/** The two Accounts pages, shown as tabs at the top of each. */
export function AccountsTabs({ active }: { active: "invoices" | "quickbooks" }) {
  const tab = (on: boolean) =>
    `inline-flex items-center gap-2 px-3 h-9 -mb-px border-b-2 text-sm font-medium transition-colors ${
      on
        ? "border-primary text-foreground"
        : "border-transparent text-muted-foreground hover:text-foreground"
    }`;
  return (
    <nav className="flex gap-2 border-b" aria-label="Accounts sections">
      <Link to="/accounts" className={tab(active === "invoices")}>
        <FileText className="h-4 w-4" /> Invoices & payments
      </Link>
      <Link to="/accounts/quickbooks" className={tab(active === "quickbooks")}>
        <RefreshCw className="h-4 w-4" /> QuickBooks
      </Link>
    </nav>
  );
}
