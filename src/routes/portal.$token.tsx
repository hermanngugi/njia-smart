import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { getPortal, getPortalInvoicePdf } from "@/lib/client-portal.functions";

export const Route = createFileRoute("/portal/$token")({
  head: () => ({ meta: [{ title: "Client portal - G.K. Nahashon & Company" }, { name: "robots", content: "noindex" }] }),
  loader: ({ params }) => getPortal({ data: { token: params.token } }),
  component: Portal,
});

const money = (n: number, c = "KES") => `${c} ${Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const date = (d?: string | null) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const typeLabel = (t: string) => t.replace(/_/g, " ").toUpperCase();
const filingState = (f: any) => (f.status === "filed" ? "Filed" : f.status === "in_progress" ? "In progress" : "Not started");

function Portal() {
  const { token } = Route.useParams();
  const p = Route.useLoaderData() as any;
  const pdf = useServerFn(getPortalInvoicePdf);
  async function download(id: string) {
    try {
      const r: any = await pdf({ data: { token, invoice_id: id } });
      const a = document.createElement("a");
      a.href = `data:application/pdf;base64,${r.base64}`;
      a.download = r.filename;
      a.click();
    } catch (e: any) {
      toast.error(e?.message ?? "Could not download the invoice");
    }
  }
  const Shell = ({ children }: { children: React.ReactNode }) => (
    <div className="min-h-screen bg-muted/30 px-4 py-8">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="text-sm font-semibold">G.K. Nahashon &amp; Company · Certified Public Accountants of Kenya</div>
        {children}
      </div>
    </div>
  );
  if (p.state !== "ok")
    return (
      <Shell>
        <div className="rounded-lg border bg-card p-6">
          <h1 className="text-lg font-semibold">This link is not valid</h1>
          <p className="mt-2 text-sm text-muted-foreground">It may have expired or been replaced. Please contact the firm for a new link.</p>
        </div>
      </Shell>
    );
  return (
    <Shell>
      <div className="rounded-lg border bg-card p-5">
        <h1 className="text-xl font-semibold">{p.clientName}</h1>
        <p className="text-sm text-muted-foreground">Your invoices and tax filings with the firm.</p>
        <div className="mt-3 text-sm">Outstanding balance</div>
        <div className={`text-2xl font-semibold ${p.outstanding > 0 ? "text-amber-700" : "text-emerald-700"}`}>{money(p.outstanding)}</div>
      </div>
      <div className="rounded-lg border bg-card p-5">
        <h2 className="mb-2 font-semibold">Invoices</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted-foreground">
              <tr><th className="p-2">Invoice</th><th className="p-2">Date</th><th className="p-2">Due</th><th className="p-2 text-right">Total</th><th className="p-2 text-right">Balance</th><th className="p-2">Status</th><th className="p-2" /></tr>
            </thead>
            <tbody>
              {p.invoices.map((i: any) => (
                <tr key={i.id} className="border-t">
                  <td className="p-2 font-medium">{i.invoice_number}</td>
                  <td className="p-2">{date(i.issue_date)}</td>
                  <td className="p-2">{date(i.due_date)}</td>
                  <td className="p-2 text-right">{money(i.total, i.currency || "KES")}</td>
                  <td className="p-2 text-right">{money(Number(i.total) - Number(i.amount_paid || 0), i.currency || "KES")}</td>
                  <td className="p-2 capitalize">{i.status}</td>
                  <td className="p-2 text-right"><button onClick={() => void download(i.id)} className="text-primary hover:underline">PDF</button></td>
                </tr>
              ))}
              {p.invoices.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-muted-foreground">No invoices yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="rounded-lg border bg-card p-5">
        <h2 className="mb-2 font-semibold">Tax filings</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase text-muted-foreground">
              <tr><th className="p-2">Return</th><th className="p-2">Due</th><th className="p-2">Status</th><th className="p-2">Filed</th></tr>
            </thead>
            <tbody>
              {p.filings.map((f: any) => (
                <tr key={f.id} className="border-t">
                  <td className="p-2 font-medium">{typeLabel(f.return_type)}</td>
                  <td className="p-2">{date(f.due_date)}</td>
                  <td className="p-2">{filingState(f)}</td>
                  <td className="p-2">{f.filed_at ? date(f.filed_at) : "-"}</td>
                </tr>
              ))}
              {p.filings.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-muted-foreground">No filings.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </Shell>
  );
}
