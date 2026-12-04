import { Link } from "@tanstack/react-router";

export const LEGAL = {
  firm: "G.K. Nahashon & Company",
  app: "Njia Smart",
  email: "admin@gknahashon.co.ke",
  address: "Wema House, 2nd Floor, Suite 8, Limuru Road, Ruaka, Kenya",
  phone: "0715 008 008",
  web: "www.gknahashon.co.ke",
  updated: "4 December 2026",
};

/** Plain public page (no sign-in) used for the privacy policy and terms. */
export function LegalPage({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b">
        <div className="mx-auto max-w-3xl px-4 py-4 flex items-center justify-between">
          <div className="font-semibold">{LEGAL.firm}</div>
          <nav className="flex gap-4 text-sm text-muted-foreground">
            <Link to="/privacy" className="hover:text-foreground">
              Privacy Policy
            </Link>
            <Link to="/terms" className="hover:text-foreground">
              Terms of Use
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8 space-y-4 text-sm leading-relaxed [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:mt-6 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1">
        <h1 className="text-3xl font-bold">{title}</h1>
        <p className="text-muted-foreground">Last updated: {LEGAL.updated}</p>
        {children}
      </main>
    </div>
  );
}
