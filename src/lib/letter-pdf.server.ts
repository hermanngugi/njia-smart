import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { LOGO_PNG_BASE64 } from "@/lib/invoice-logo.server";

export type LetterPdfInput = {
  title: string;
  body: string;
  signature?: {
    name: string;
    signedAt: string; // ISO
    ip?: string | null;
    sha256: string;
    issuedBy?: string | null;
  };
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

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const para of clean(text).split("\n")) {
    if (!para.trim()) {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > maxW && line) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** Engagement letter as a PDF (logo top left). Pass `signature` for the signed copy. */
export async function buildLetterPdf(input: LetterPdfInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.TimesRomanItalic);
  const logo = await pdf.embedPng(Buffer.from(LOGO_PNG_BASE64, "base64"));
  const W = 595.28;
  const H = 841.89;
  const M = 56;
  const maxW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;

  const lh = 52;
  const lw = (logo.width / logo.height) * lh;
  page.drawImage(logo, { x: M, y: y - lh, width: lw, height: lh });
  page.drawText("G.K Nahashon & Company", { x: M + lw + 10, y: y - 20, size: 14, font: bold, color: NAVY });
  page.drawText("Certified Public Accountants of Kenya", { x: M + lw + 10, y: y - 33, size: 8.5, font, color: GREY });
  page.drawText("Wema House, 2nd Floor, Suite 8, Limuru Road Ruaka | www.gknahashon.co.ke", {
    x: M + lw + 10,
    y: y - 45,
    size: 8.5,
    font,
    color: GREY,
  });
  y -= lh + 10;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 2, color: ORANGE });
  y -= 24;

  const newPage = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
  };
  const ensure = (h: number) => {
    if (y - h < M + 20) newPage();
  };

  for (const raw of input.body.split("\n")) {
    const isHeading = raw.startsWith("## ");
    const text = isHeading ? raw.slice(3) : raw;
    const f = isHeading ? bold : font;
    const size = isHeading ? 10.5 : 10;
    const lines = wrap(text, f, size, maxW);
    if (isHeading) {
      ensure(30);
      y -= 6;
    }
    for (const l of lines) {
      ensure(15);
      if (l) page.drawText(l, { x: M, y, size, font: f, color: isHeading ? NAVY : INK });
      y -= l ? 14 : 8;
    }
  }

  if (input.signature) {
    const s = input.signature;
    ensure(150);
    y -= 14;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: rgb(0.8, 0.82, 0.86) });
    y -= 22;
    page.drawText("SIGNED ELECTRONICALLY", { x: M, y, size: 8.5, font: bold, color: GREY });
    y -= 26;
    page.drawText(clean(s.name), { x: M, y, size: 20, font: italic, color: NAVY });
    y -= 8;
    page.drawLine({ start: { x: M, y }, end: { x: M + 230, y }, thickness: 0.6, color: INK });
    y -= 14;
    const when = new Date(s.signedAt).toLocaleString("en-GB", { timeZone: "Africa/Nairobi", dateStyle: "long", timeStyle: "short" });
    page.drawText(`Signed by ${clean(s.name)} on ${when} (East Africa Time)`, { x: M, y, size: 9, font, color: INK });
    y -= 12;
    if (s.ip) {
      page.drawText(`From IP address ${clean(s.ip)}`, { x: M, y, size: 8.5, font, color: GREY });
      y -= 11;
    }
    page.drawText(`Document fingerprint (SHA-256): ${s.sha256}`, { x: M, y, size: 7, font, color: GREY });
    y -= 11;
    page.drawText(
      "The signer typed their name and confirmed they have authority to accept this letter. This is an electronic signature.",
      { x: M, y, size: 7.5, font, color: GREY },
    );
  }

  pdf.getPages().forEach((p, i, all) => {
    p.drawText("AUDIT | TAX | ACCOUNTING | CONSULTING | ICT", { x: M, y: 28, size: 8, font: bold, color: NAVY });
    p.drawText(`Page ${i + 1} of ${all.length}`, { x: W - M - 50, y: 28, size: 8, font, color: GREY });
  });
  return pdf.save();
}
