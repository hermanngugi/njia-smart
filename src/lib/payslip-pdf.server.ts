import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOGO_PNG_BASE64 } from "@/lib/invoice-logo.server";

export type PayslipData = {
  period: string; // YYYY-MM-DD (first of month)
  employee: { name: string; employee_no?: string | null; kra_pin?: string | null; national_id?: string | null; bank?: string | null };
  basic: number;
  allowances: number;
  bonus: number;
  gross: number;
  nssf_ee: number;
  shif: number;
  ahl_ee: number;
  taxable_pay: number;
  paye: number;
  other_deductions: number;
  other_note?: string | null;
  net: number;
  currency?: string;
};

const NAVY = rgb(0x41 / 255, 0x44 / 255, 0x9b / 255);
const GREY = rgb(0.35, 0.38, 0.42);
const INK = rgb(0.12, 0.16, 0.2);
const clean = (s: unknown) =>
  String(s ?? "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/[^\x20-\x7E\xA1-\xFF]/g, "?");
const num = (n: unknown) =>
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** One employee's payslip for one month. */
export async function buildPayslipPdf(p: PayslipData): Promise<Uint8Array> {
  const cur = p.currency || "KES";
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_BASE64, "base64"));
  const W = 595.28, H = 841.89, M = 44;
  const page = pdf.addPage([W, H]);
  let y = H - M;
  const text = (t: string, x: number, yy: number, size = 10, f = font, color = INK) =>
    page.drawText(clean(t), { x, y: yy, size, font: f, color });
  const right = (t: string, xr: number, yy: number, size = 10, f = font, color = INK) =>
    text(t, xr - f.widthOfTextAtSize(clean(t), size), yy, size, f, color);

  const lh = 64, lw = (logo.width / logo.height) * lh;
  page.drawImage(logo, { x: M, y: y - lh, width: lw, height: lh });
  text("G.K Nahashon & Company", M + lw + 12, y - 22, 15, bold, NAVY);
  text("Certified Public Accountants of Kenya", M + lw + 12, y - 37, 9, font, GREY);
  text("Wema House, 2nd Floor, Suite 8, Limuru Road Ruaka", M + lw + 12, y - 49, 9, font, GREY);
  const month = new Date(p.period).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  right("PAYSLIP", W - M, y - 24, 20, bold);
  right(month, W - M, y - 42, 11, bold, NAVY);
  y -= lh + 22;

  const box = (label: string, value: string, x: number, yy: number) => {
    text(label, x, yy, 8, font, GREY);
    text(value || "-", x, yy - 13, 10, bold);
  };
  box("Employee", p.employee.name, M, y);
  box("Employee no.", p.employee.employee_no ?? "", 250, y);
  box("KRA PIN", p.employee.kra_pin ?? "", 380, y);
  y -= 34;
  box("National ID", p.employee.national_id ?? "", M, y);
  box("Paid to", p.employee.bank ?? "", 250, y);
  y -= 40;

  const header = (t: string) => {
    page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 20, color: rgb(0.93, 0.94, 0.98) });
    text(t, M + 8, y, 10, bold, NAVY);
    right(cur, W - M - 8, y, 9, font, GREY);
    y -= 22;
  };
  const row = (label: string, amt: number, strong = false) => {
    text(label, M + 8, y, 10, strong ? bold : font);
    right(num(amt), W - M - 8, y, 10, strong ? bold : font);
    y -= 17;
  };

  header("Earnings");
  row("Basic salary", p.basic);
  if (p.allowances) row("Allowances", p.allowances);
  if (p.bonus) row("Bonus / other earnings", p.bonus);
  row("Gross pay", p.gross, true);
  y -= 10;
  header("Deductions");
  row("NSSF (employee)", p.nssf_ee);
  row("SHIF", p.shif);
  row("Affordable Housing Levy", p.ahl_ee);
  row(`PAYE (taxable pay ${num(p.taxable_pay)}, after personal relief)`, p.paye);
  if (p.other_deductions) row(p.other_note ? `Other: ${p.other_note}` : "Other deductions", p.other_deductions);
  row("Total deductions", p.nssf_ee + p.shif + p.ahl_ee + p.paye + p.other_deductions, true);
  y -= 14;
  page.drawLine({ start: { x: M, y: y + 6 }, end: { x: W - M, y: y + 6 }, thickness: 1, color: NAVY });
  text("NET PAY", M + 8, y - 12, 14, bold, NAVY);
  right(`${cur} ${num(p.net)}`, W - M - 8, y - 12, 14, bold, NAVY);
  y -= 50;
  text("This payslip is confidential and computer generated.", M, y, 8, font, GREY);
  return pdf.save();
}
