import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export type CreditNotePdfInput = {
  creditNumber: string;
  issueDate: string;
  clientName: string;
  invoiceNumber: string;
  invoiceTotal: number;
  amount: number;
  currency: string;
  reasonLabel: string;
  reason: string;
  balance: number;
};

const FIRM = {
  name: "GK Nahashon & Company",
  tagline: "Certified Public Accountants of Kenya",
  address: "Wema House, 2nd Floor, Suite 8, Limuru Road Ruaka.",
  phones: "0715 008 008 | 0716 005 555 | 0719 68 68 68 | 0700 058 630",
  web: "www.gknahashon.co.ke",
};

const fmt = (n: number, cur: string) =>
  `${cur} ${Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Standard fonts only support WinAnsi: replace anything else so a stray symbol can't break the PDF. */
const safe = (s: string) =>
  s.replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "?");

function wrap(text: string, font: any, size: number, width: number) {
  const out: string[] = [];
  for (const para of safe(text).split("\n")) {
    let line = "";
    for (const w of para.split(/\s+/)) {
      const t = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(t, size) > width && line) {
        out.push(line);
        line = w;
      } else line = t;
    }
    out.push(line);
  }
  return out;
}

export async function buildCreditNotePdf(d: CreditNotePdfInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.07, 0.15, 0.3);
  const grey = rgb(0.4, 0.4, 0.4);
  const L = 50;
  const R = 545;
  let y = 790;
  const text = (t: string, x: number, yy: number, size = 10, f = font, color = rgb(0, 0, 0)) =>
    page.drawText(safe(t), { x, y: yy, size, font: f, color });
  const right = (t: string, yy: number, size = 10, f = font) =>
    text(t, R - f.widthOfTextAtSize(safe(t), size), yy, size, f);

  text(FIRM.name, L, y, 16, bold, navy);
  text(FIRM.tagline, L, y - 14, 9, font, grey);
  text(FIRM.address, L, y - 26, 9, font, grey);
  text(`Tel: ${FIRM.phones}`, L, y - 38, 9, font, grey);
  text(FIRM.web, L, y - 50, 9, font, grey);
  right("CREDIT NOTE", y, 20, bold);
  right(d.creditNumber, y - 20, 11, bold);
  right(`Date: ${d.issueDate}`, y - 34, 10);

  y -= 90;
  page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 1, color: navy });
  y -= 24;
  text("Credited to", L, y, 9, font, grey);
  text(d.clientName, L, y - 14, 12, bold);
  text("Against invoice", 330, y, 9, font, grey);
  text(d.invoiceNumber, 330, y - 14, 12, bold);

  y -= 56;
  page.drawRectangle({ x: L, y: y - 6, width: R - L, height: 22, color: rgb(0.93, 0.95, 0.98) });
  text("Description", L + 8, y, 10, bold);
  right("Amount", y, 10, bold);
  y -= 24;
  const lines = wrap(`${d.reasonLabel}: ${d.reason}`, font, 10, 370);
  for (const l of lines) {
    text(l, L + 8, y, 10);
    y -= 14;
  }
  right(`-${fmt(d.amount, d.currency)}`, y + 14 * lines.length, 10, bold);
  y -= 8;
  page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 0.5, color: grey });

  y -= 26;
  const row = (label: string, value: string, strong = false) => {
    text(label, 330, y, 10, strong ? bold : font);
    right(value, y, 10, strong ? bold : font);
    y -= 18;
  };
  row("Invoice total", fmt(d.invoiceTotal, d.currency));
  row("This credit note", `-${fmt(d.amount, d.currency)}`);
  row("Balance due on invoice", fmt(d.balance, d.currency), true);

  y -= 30;
  const note = wrap(
    "This credit note reduces the amount you owe on the invoice named above. It is a record of the adjustment and is not a request for payment.",
    font,
    9,
    R - L,
  );
  for (const l of note) {
    text(l, L, y, 9, font, grey);
    y -= 12;
  }
  return pdf.save();
}
