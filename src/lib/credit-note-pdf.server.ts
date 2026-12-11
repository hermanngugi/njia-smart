import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOGO_PNG_BASE64 } from "@/lib/invoice-logo.server";

export type CreditNoteData = {
  credit_number: string;
  issue_date: string;
  amount: number;
  reason: string;
  currency: string;
  invoice_number: string;
  invoice_total: number;
  client: { company_name?: string | null; kra_pin?: string | null };
};

const NAVY = rgb(0x41 / 255, 0x44 / 255, 0x9b / 255);
const ORANGE = rgb(0xee / 255, 0x4b / 255, 0x23 / 255);
const GREY = rgb(0.35, 0.38, 0.42);
const INK = rgb(0.12, 0.16, 0.2);
const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, "?");
const num = (n: unknown) =>
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (d?: string | null) => {
  const t = d ? new Date(d) : null;
  return t && !isNaN(t.getTime())
    ? t.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
    : "-";
};

/** Credit note issued against one invoice, logo top left. */
export async function buildCreditNotePdf(c: CreditNoteData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_BASE64, "base64"));
  const W = 595.28;
  const H = 841.89;
  const M = 44;
  const page = pdf.addPage([W, H]);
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
  right("CREDIT NOTE", W - M, y - 24, 20, bold);
  right(c.credit_number, W - M, y - 42, 11, bold, NAVY);
  right(`Date: ${fmt(c.issue_date)}`, W - M, y - 56, 10, font);
  y -= lh + 14;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 2, color: ORANGE });
  y -= 26;
  text("CREDITED TO", M, y, 8, bold, GREY);
  y -= 14;
  text(c.client.company_name ?? "", M, y, 12, bold);
  if (c.client.kra_pin) text(`KRA PIN: ${c.client.kra_pin}`, M, y - 13, 9, font, GREY);
  y -= 50;

  const cur = clean(c.currency);
  page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 22, color: NAVY });
  const w = rgb(1, 1, 1);
  text("Description", M + 8, y + 1, 9, bold, w);
  right(`Amount (${cur})`, W - M - 8, y + 1, 9, bold, w);
  y -= 28;
  text(`Credit against invoice ${c.invoice_number}`, M + 8, y, 10, bold);
  right(num(c.amount), W - M - 8, y, 10, bold);
  y -= 15;
  // Wrap the reason over a few lines.
  const words = clean(`Reason: ${c.reason}`).split(/\s+/);
  let line = "";
  const maxW = W - 2 * M - 120;
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, 9) > maxW && line) {
      text(line, M + 8, y, 9, font, GREY);
      y -= 12;
      line = word;
    } else line = next;
  }
  if (line) {
    text(line, M + 8, y, 9, font, GREY);
    y -= 12;
  }
  y -= 14;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: rgb(0.88, 0.9, 0.92) });
  y -= 24;
  page.drawRectangle({ x: W - M - 226, y: y - 8, width: 226, height: 26, color: rgb(0.95, 0.96, 0.98) });
  text("Total credited", W - M - 220, y, 11, bold, NAVY);
  right(`${cur} ${num(c.amount)}`, W - M - 8, y, 12, bold, NAVY);
  y -= 34;
  text(
    `This credit reduces what you owe on invoice ${c.invoice_number} (invoice total ${cur} ${num(c.invoice_total)}).`,
    M,
    y,
    9,
    font,
    GREY,
  );

  p0(pdf, font, bold, M);
  return pdf.save();
}

function p0(pdf: PDFDocument, font: any, bold: any, M: number) {
  pdf.getPages().forEach((p) => {
    p.drawText("AUDIT | TAX | ACCOUNTING | CONSULTING | ICT", { x: M, y: 28, size: 8, font: bold, color: NAVY });
    p.drawText("Tel: 0715 008 008 | 0716 005 555 | 0719 68 68 68 | 0700 058 630", {
      x: M,
      y: 17,
      size: 8,
      font,
      color: GREY,
    });
  });
}
