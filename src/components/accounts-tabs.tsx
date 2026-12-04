import { Link } from "@tanstack/react-router";
import { RefreshCw, Wallet } from "lucide-react";

const TABS = [
  { to: "/accounts", label: "Accounts", icon: Wallet },
  { to: "/accounts/quickbooks", label: "QuickBooks", icon: RefreshCw },
] as const;

/** Switches between the two Accounts screens. */
export function AccountsTabs({ active }: { active: (typeof TABS)[number]["to"] }) {
  return (
    <nav aria-label="Accounts sections" className="flex gap-1 border-b">
      {TABS.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          aria-current={active === to ? "page" : undefined}
          className={`-mb-px inline-flex items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium ${
            active === to
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
        >
          <Icon className="h-4 w-4" /> {label}
        </Link>
      ))}
    </nav>
  );
}
