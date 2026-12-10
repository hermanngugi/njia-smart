import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOGO_PNG_BASE64 } from "@/lib/invoice-logo.server";

export type InvoicePdfData = {
  invoice_number: string;
  issue_date?: string | null;
  due_date?: string | null;
  currency?: string | null;
  subtotal?: number | null;
  vat_rate?: number | null;
  vat_amount?: number | null;
  total?: number | null;
  amount_paid?: number | null;
  notes?: string | null;
  client: {
    company_name?: string | null;
    kra_pin?: string | null;
    email?: string | null;
    phone?: string | null;
  };
  items: {
    description?: string | null;
    quantity?: number | null;
    unit_price?: number | null;
    amount?: number | null;
  }[];
};

const NAVY = rgb(0x41 / 255, 0x44 / 255, 0x9b / 255);
const ORANGE = rgb(0xee / 255, 0x4b / 255, 0x23 / 255);
const GREY = rgb(0.35, 0.38, 0.42);

// Standard PDF fonts only cover Latin-1; swap anything else so generation never throws.
const clean = (s: unknown) =>
  String(s ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, "?");

const num = (n: unknown) =>
  Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtDate(d?: string | null) {
  if (!d) return "-";
  const t = new Date(d);
  return isNaN(t.getTime())
    ? String(d)
    : t.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

/** Builds the invoice as an A4 PDF with the firm logo at the top left. Returns raw bytes. */
export async function buildInvoicePdf(inv: InvoicePdfData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_BASE64, "base64"));
  const W = 595.28;
  const H = 841.89;
  const M = 44;
  const cur = clean(inv.currency || "KES");
  let page = pdf.addPage([W, H]);
  let y = H - M;

  const text = (
    t: string,
    x: number,
    yy: number,
    size = 10,
    f = font,
    color = rgb(0.12, 0.16, 0.2),
  ) => page.drawText(clean(t), { x, y: yy, size, font: f, color });
  const right = (
    t: string,
    xr: number,
    yy: number,
    size = 10,
    f = font,
    color = rgb(0.12, 0.16, 0.2),
  ) => text(t, xr - f.widthOfTextAtSize(clean(t), size), yy, size, f, color);

  // Header: logo top left, firm name beside it, INVOICE on the right.
  const lh = 64;
  const lw = (logo.width / logo.height) * lh;
  page.drawImage(logo, { x: M, y: y - lh, width: lw, height: lh });
  text("G.K Nahashon & Company", M + lw + 12, y - 22, 15, bold, NAVY);
  text("Certified Public Accountants of Kenya", M + lw + 12, y - 37, 9, font, GREY);
  text("Wema House, 2nd Floor, Suite 8, Limuru Road Ruaka", M + lw + 12, y - 49, 9, font, GREY);
  text("www.gknahashon.co.ke", M + lw + 12, y - 61, 9, font, GREY);
  right("INVOICE", W - M, y - 24, 22, bold);
  right(inv.invoice_number, W - M, y - 42, 11, font);
  y -= lh + 14;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 2, color: ORANGE });
  y -= 26;

  // Bill to / dates
  text("BILL TO", M, y, 8, bold, GREY);
  text("ISSUE DATE", W - M - 150, y, 8, bold, GREY);
  y -= 14;
  text(inv.client.company_name ?? "", M, y, 12, bold);
  text(fmtDate(inv.issue_date), W - M - 150, y, 10);
  let ly = y - 14;
  if (inv.client.kra_pin) {
    text(`KRA PIN: ${inv.client.kra_pin}`, M, ly, 9, font, GREY);
    ly -= 12;
  }
  if (inv.client.email) {
    text(inv.client.email, M, ly, 9, font, GREY);
    ly -= 12;
  }
  if (inv.client.phone) {
    text(inv.client.phone, M, ly, 9, font, GREY);
    ly -= 12;
  }
  text("DUE DATE", W - M - 150, y - 22, 8, bold, GREY);
  text(fmtDate(inv.due_date), W - M - 150, y - 36, 10);
  y = Math.min(ly, y - 44) - 18;

  // Items table
  const colQty = W - M - 200;
  const colRate = W - M - 110;
  const header = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 22, color: NAVY });
    text("Description", M + 8, y + 1, 9, bold, rgb(1, 1, 1));
    right("Qty", colQty + 20, y + 1, 9, bold, rgb(1, 1, 1));
    right("Rate", colRate + 30, y + 1, 9, bold, rgb(1, 1, 1));
    right(`Amount (${cur})`, W - M - 8, y + 1, 9, bold, rgb(1, 1, 1));
    y -= 24;
  };
  header();
  for (const it of inv.items) {
    const words = clean(it.description || "Professional services").split(/\s+/);
    const lines: string[] = [];
    let cur_ = "";
    for (const w of words) {
      const next = cur_ ? `${cur_} ${w}` : w;
      if (font.widthOfTextAtSize(next, 10) > colQty - M - 40) {
        lines.push(cur_);
        cur_ = w;
      } else cur_ = next;
    }
    if (cur_) lines.push(cur_);
    const need = lines.length * 13 + 8;
    if (y - need < M + 120) {
      page = pdf.addPage([W, H]);
      y = H - M;
      header();
    }
    lines.forEach((l, i) => text(l, M + 8, y - i * 13, 10));
    right(num(it.quantity ?? 1), colQty + 20, y, 10);
    right(num(it.unit_price), colRate + 30, y, 10);
    right(num(it.amount), W - M - 8, y, 10);
    y -= need;
    page.drawLine({
      start: { x: M, y: y + 4 },
      end: { x: W - M, y: y + 4 },
      thickness: 0.5,
      color: rgb(0.88, 0.9, 0.92),
    });
  }

  // Totals
  if (y < M + 130) {
    page = pdf.addPage([W, H]);
    y = H - M;
  }
  y -= 10;
  const total = Number(inv.total || 0);
  const paid = Number(inv.amount_paid || 0);
  const row = (label: string, value: string, strong = false) => {
    text(label, W - M - 220, y, strong ? 11 : 10, strong ? bold : font);
    right(value, W - M - 8, y, strong ? 11 : 10, strong ? bold : font);
    y -= strong ? 20 : 15;
  };
  row("Subtotal", `${cur} ${num(inv.subtotal)}`);
  row(`VAT (${num(inv.vat_rate)}%)`, `${cur} ${num(inv.vat_amount)}`);
  row("Total", `${cur} ${num(total)}`, true);
  if (paid > 0) row("Paid", `${cur} ${num(paid)}`);
  page.drawRectangle({
    x: W - M - 226,
    y: y - 8,
    width: 226,
    height: 24,
    color: rgb(0.95, 0.96, 0.98),
  });
  text("Balance due", W - M - 220, y, 11, bold, NAVY);
  right(`${cur} ${num(total - paid)}`, W - M - 8, y, 12, bold, NAVY);
  y -= 34;

  if (inv.notes) {
    text("NOTES", M, y, 8, bold, GREY);
    y -= 13;
    clean(inv.notes)
      .split("\n")
      .slice(0, 8)
      .forEach((l) => {
        text(l.slice(0, 110), M, y, 9, font, GREY);
        y -= 12;
      });
  }

  // Footer
  const pages = pdf.getPages();
  pages.forEach((p) => {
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
