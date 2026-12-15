import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { buildPayslipPdf, type PayslipData } from "@/lib/payslip-pdf.server";

const db = supabaseAdmin as any;

async function isAdminUser(userId: string) {
  const { data } = await db.from("user_roles").select("role").eq("user_id", userId).in("role", ["director", "admin"]);
  return (data ?? []).length > 0;
}

/** Payslip data for one person in one APPROVED run. */
async function loadPayslip(runId: string, employeeId: string): Promise<{ data: PayslipData; email: string | null }> {
  const { data: run } = await db.from("payroll_runs").select("period,status").eq("id", runId).maybeSingle();
  if (!run) throw new Error("Payroll run not found.");
  if (run.status !== "approved") throw new Error("Payslips are available once the run is approved.");
  const { data: l } = await db.from("payroll_lines").select("*").eq("run_id", runId).eq("employee_id", employeeId).maybeSingle();
  if (!l) throw new Error("That person is not on this run.");
  const [{ data: prof }, { data: emp }, { data: au }] = await Promise.all([
    db.from("profiles").select("full_name").eq("id", employeeId).maybeSingle(),
    db.from("hr_employment").select("employee_no,kra_pin,national_id,bank_name,bank_account").eq("employee_id", employeeId).maybeSingle(),
    db.auth.admin.getUserById(employeeId),
  ]);
  return {
    email: (au?.user?.email as string | undefined) ?? null,
    data: {
      period: run.period,
      employee: {
        name: prof?.full_name || au?.user?.email || "Employee",
        employee_no: emp?.employee_no,
        kra_pin: emp?.kra_pin,
        national_id: emp?.national_id,
        bank: [emp?.bank_name, emp?.bank_account].filter(Boolean).join(" ") || null,
      },
      basic: Number(l.basic), allowances: Number(l.allowances), bonus: Number(l.bonus), gross: Number(l.gross),
      nssf_ee: Number(l.nssf_ee), shif: Number(l.shif), ahl_ee: Number(l.ahl_ee), taxable_pay: Number(l.taxable_pay),
      paye: Number(l.paye), other_deductions: Number(l.other_deductions), other_note: l.other_note, net: Number(l.net),
    },
  };
}

const fileName = (d: PayslipData) =>
  `Payslip ${d.period.slice(0, 7)} ${d.employee.name}`.replace(/[^A-Za-z0-9 ._-]+/g, "").trim() + ".pdf";

/** Download a payslip: directors/admins for anyone, staff for their own. */
export const getPayslipPdf = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ run_id: z.string().uuid(), employee_id: z.string().uuid() }))
  .handler(async ({ data, context }) => {
    if (data.employee_id !== context.userId && !(await isAdminUser(context.userId)))
      throw new Error("You can only open your own payslip.");
    const p = await loadPayslip(data.run_id, data.employee_id);
    const bytes = await buildPayslipPdf(p.data);
    return { filename: fileName(p.data), base64: Buffer.from(bytes).toString("base64") };
  });

/** Email payslips (PDF attached) to the staff on an approved run. Admin only. */
export const emailPayslips = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ run_id: z.string().uuid(), employee_ids: z.array(z.string().uuid()).optional() }))
  .handler(async ({ data, context }) => {
    if (!(await isAdminUser(context.userId))) throw new Error("Only a director or admin can email payslips.");
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error("Email sending is not configured yet (RESEND_API_KEY missing).");
    const domain = (process.env.RESEND_SENDING_DOMAIN || "gknahashon.co.ke").toLowerCase();
    const from = `${process.env.RESEND_FROM_NAME || "G.K. Nahashon & Company"} – Payroll <${process.env.RESEND_ACCOUNTS_ADDRESS || `accounts@${domain}`}>`;

    let q = db.from("payroll_lines").select("employee_id").eq("run_id", data.run_id);
    if (data.employee_ids?.length) q = q.in("employee_id", data.employee_ids);
    const { data: lines } = await q;
    let sent = 0;
    const failed: { name: string; why: string }[] = [];
    for (const { employee_id } of lines ?? []) {
      let name = "Employee";
      try {
        const p = await loadPayslip(data.run_id, employee_id);
        name = p.data.employee.name;
        if (!p.email) throw new Error("no email address on file");
        const bytes = await buildPayslipPdf(p.data);
        const month = new Date(p.data.period).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `payslip-${data.run_id}-${employee_id}-${new Date().toISOString().slice(0, 13)}`,
          },
          body: JSON.stringify({
            from,
            to: [p.email],
            subject: `Your payslip for ${month}`,
            text: `Dear ${name.split(" ")[0]},\n\nYour payslip for ${month} is attached. Net pay: KES ${p.data.net.toLocaleString("en-KE", { minimumFractionDigits: 2 })}.\n\nThis email is confidential. Please contact Accounts if anything looks wrong.\n\nG.K. Nahashon & Company`,
            attachments: [{ filename: fileName(p.data), content: Buffer.from(bytes).toString("base64") }],
            tags: [{ name: "kind", value: "payslip" }],
          }),
        });
        const json: any = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.message || `Resend error ${res.status}`);
        await db.from("payroll_payslip_emails").upsert({ run_id: data.run_id, employee_id, status: "sent", error: null, sent_to: p.email, sent_by: context.userId, sent_at: new Date().toISOString() });
        sent++;
      } catch (e) {
        const why = e instanceof Error ? e.message : "error";
        failed.push({ name, why });
        await db.from("payroll_payslip_emails").upsert({ run_id: data.run_id, employee_id, status: "failed", error: why.slice(0, 300), sent_by: context.userId, sent_at: new Date().toISOString() });
      }
    }
    return { sent, failed };
  });
