import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

const db = supabase as any;
const money = (n: number) =>
  "KES " + Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sum = (rows: any[], k: string) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
const monthName = (d: string) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" });

type Summary = {
  period: string;
  staff: number;
  gross: number;
  net: number;
  paye: number;
  nssf: number;
  shif: number;
  ahl: number;
  employerCost: number;
  ytdCost: number;
  ytdMonths: number;
  due: string;
};

/** Payroll figures for the Accounts dashboard (latest approved month and the year so far). Director/Admin only. */
export function PayrollSummary() {
  const [s, setS] = useState<Summary | null | undefined>(undefined);

  useEffect(() => {
    (async () => {
      const year = new Date().getFullYear();
      const { data: runs } = await db
        .from("payroll_runs")
        .select("id, period")
        .eq("status", "approved")
        .gte("period", `${year}-01-01`)
        .order("period", { ascending: false });
      if (!runs?.length) return setS(null);
      const { data: lines } = await db
        .from("payroll_lines")
        .select("run_id, gross, net, paye, nssf_ee, nssf_er, shif, ahl_ee, ahl_er")
        .in("run_id", runs.map((r: any) => r.id));
      const all = lines ?? [];
      const cost = (rows: any[]) => sum(rows, "gross") + sum(rows, "nssf_er") + sum(rows, "ahl_er");
      const latest = runs[0];
      const l = all.filter((x: any) => x.run_id === latest.id);
      const [y, m] = String(latest.period).split("-").map(Number);
      const due = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 9)).toISOString().slice(0, 10);
      setS({
        period: latest.period,
        staff: l.length,
        gross: sum(l, "gross"),
        net: sum(l, "net"),
        paye: sum(l, "paye"),
        nssf: sum(l, "nssf_ee") + sum(l, "nssf_er"),
        shif: sum(l, "shif"),
        ahl: sum(l, "ahl_ee") + sum(l, "ahl_er"),
        employerCost: cost(l),
        ytdCost: cost(all),
        ytdMonths: runs.length,
        due,
      });
    })().catch(() => setS(null));
  }, []);

  if (s === undefined) return null;
  const statutory = s ? s.paye + s.nssf + s.shif + s.ahl : 0;
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">
          Payroll{s ? ` – ${monthName(s.period)}` : ""}
        </h3>
        <Link to="/hr" search={{ tab: "payroll" }} className="text-xs text-primary hover:underline">
          Open payroll
        </Link>
      </div>
      {!s ? (
        <p className="text-sm text-muted-foreground">
          No approved payroll run this year yet. Figures appear here once a run is approved in HR.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              ["Net pay to staff", s.net, `${s.staff} staff`],
              ["Total cost to firm", s.employerCost, "gross + employer NSSF and housing levy"],
              ["Statutory to remit", statutory, `due by ${new Date(s.due).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`],
              ["Payroll cost this year", s.ytdCost, `${s.ytdMonths} month${s.ytdMonths === 1 ? "" : "s"} approved`],
            ].map(([label, value, sub]) => (
              <div key={label as string} className="rounded-md border p-3">
                <div className="text-xs text-muted-foreground">{label as string}</div>
                <div className="mt-1 text-lg font-semibold">{money(value as number)}</div>
                <div className="text-xs text-muted-foreground">{sub as string}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span>PAYE {money(s.paye)}</span>
            <span>NSSF {money(s.nssf)}</span>
            <span>SHIF {money(s.shif)}</span>
            <span>Housing levy {money(s.ahl)}</span>
          </div>
        </>
      )}
    </div>
  );
}
