import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOGO_PNG_BASE64 } from "@/lib/invoice-logo.server";

export type StatementData = {
  client: { company_name?: string | null; kra_pin?: string | null; email?: string | null };
  asOf: string;
  currency: string;
  lines: {
    number: string;
    issued: string;
    due: string;
    total: number;
    paid: number;
    daysOverdue: number;
  }[];
};

const NAVY = rgb(0x41 / 255, 0x44 / 255, 0x9b / 255);
const ORANGE = rgb(0xee / 255, 0x4b / 255, 0x23 / 255);
const GREY = rgb(0.35, 0.38, 0.42);
const INK = rgb(0.12, 0.16, 0.2);
const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, "?");
const num = (n: unknown) =>
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (d?: string | null) => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t.getTime())
    ? t.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
    : "-";
};

/** Statement of account: every unpaid invoice for one client, with logo top left. */
export async function buildStatementPdf(st: StatementData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_BASE64, "base64"));
  const W = 595.28;
  const H = 841.89;
  const M = 44;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const text = (t: string, x: number, yy: number, size = 10, f = font, color = INK) =>
    page.drawText(clean(t), { x, y: yy, size, font: f, color });
  const right = (t: string, xr: number, yy: number, size = 10, f = font, color = INK) =>
    text(t, xr - f.widthOfTextAtSize(clean(t), size), yy, size, f, color);

  const lh = 64;
  const lw = (logo.width / logo.height) * lh;
  page.drawImage(logo, { x: M, y: y - lh, width: lw, height: lh });
  text("G.K Nahashon & Company", M + lw + 12, y - 22, 15, bold, NAVY);
  text("Certified Public Accountants of Kenya", M + lw + 12, y - 37, 9, font, GREY);
  text("Wema House, 2nd Floor, Suite 8, Limuru Road Ruaka", M + lw + 12, y - 49, 9, font, GREY);
  text("www.gknahashon.co.ke", M + lw + 12, y - 61, 9, font, GREY);
  right("STATEMENT", W - M, y - 24, 20, bold);
  right(`As at ${fmt(st.asOf)}`, W - M, y - 42, 10, font);
  y -= lh + 14;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 2, color: ORANGE });
  y -= 26;
  text("ACCOUNT", M, y, 8, bold, GREY);
  y -= 14;
  text(st.client.company_name ?? "", M, y, 12, bold);
  if (st.client.kra_pin) text(`KRA PIN: ${st.client.kra_pin}`, M, y - 13, 9, font, GREY);
  y -= 44;

  const cur = clean(st.currency);
  const header = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 22, color: NAVY });
    const w = rgb(1, 1, 1);
    text("Invoice", M + 8, y + 1, 9, bold, w);
    text("Issued", M + 110, y + 1, 9, bold, w);
    text("Due", M + 185, y + 1, 9, bold, w);
    right("Total", W - M - 185, y + 1, 9, bold, w);
    right("Paid", W - M - 100, y + 1, 9, bold, w);
    right(`Balance (${cur})`, W - M - 8, y + 1, 9, bold, w);
    y -= 24;
  };
  header();
  let total = 0;
  for (const l of st.lines) {
    if (y < M + 90) {
      page = pdf.addPage([W, H]);
      y = H - M;
      header();
    }
    const bal = Math.max(0, l.total - l.paid);
    total += bal;
    text(l.number, M + 8, y, 10);
    text(fmt(l.issued), M + 110, y, 9, font, GREY);
    text(fmt(l.due), M + 185, y, 9, font, l.daysOverdue > 0 ? rgb(0.75, 0.15, 0.1) : GREY);
    right(num(l.total), W - M - 185, y, 10);
    right(num(l.paid), W - M - 100, y, 10);
    right(num(bal), W - M - 8, y, 10, bold);
    if (l.daysOverdue > 0)
      text(`${l.daysOverdue} days overdue`, M + 185, y - 10, 7, font, rgb(0.75, 0.15, 0.1));
    y -= 26;
    page.drawLine({
      start: { x: M, y: y + 12 },
      end: { x: W - M, y: y + 12 },
      thickness: 0.5,
      color: rgb(0.88, 0.9, 0.92),
    });
  }
  y -= 8;
  page.drawRectangle({
    x: W - M - 226,
    y: y - 8,
    width: 226,
    height: 26,
    color: rgb(0.95, 0.96, 0.98),
  });
  text("Total outstanding", W - M - 220, y, 11, bold, NAVY);
  right(`${cur} ${num(total)}`, W - M - 8, y, 12, bold, NAVY);

  pdf.getPages().forEach((p) => {
    p.drawText("AUDIT | TAX | ACCOUNTING | CONSULTING | ICT", {
      x: M,
      y: 28,
      size: 8,
      font: bold,
      color: NAVY,
    });
    p.drawText("Tel: 0715 008 008 | 0716 005 555 | 0719 68 68 68 | 0700 058 630", {
      x: M,
      y: 17,
      size: 8,
      font,
      color: GREY,
    });
  });
  return pdf.save();
}
