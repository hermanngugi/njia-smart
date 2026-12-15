/**
 * Shared (browser + server) rules for client emails: kinds, which mailbox each kind
 * goes out from, who may send what, the unfilled-blank check, and the templates that
 * are filled from real payment / invoice / work data.
 */
import type { AppRole } from "@/lib/auth";

export const MESSAGE_KINDS = [
  "general",
  "document_request",
  "progress_report",
  "onboarding",
  "invoice",
  "receipt",
  "reminder",
  "statement",
  "credit_note",
  "engagement_letter",
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export const KIND_LABELS: Record<MessageKind, string> = {
  general: "General",
  document_request: "Document request",
  progress_report: "Progress report",
  onboarding: "Onboarding / formalities",
  invoice: "Invoice",
  receipt: "Receipt",
  reminder: "Payment reminder",
  statement: "Statement of account",
  credit_note: "Credit note",
  engagement_letter: "Engagement letter",
};

/** Which mailbox a kind is sent from. */
export type Lane = "personal" | "admin" | "accounts";
export const LANE_BY_KIND: Record<MessageKind, Lane> = {
  general: "personal",
  document_request: "personal",
  progress_report: "personal",
  onboarding: "admin",
  invoice: "accounts",
  receipt: "accounts",
  reminder: "accounts",
  statement: "accounts",
  credit_note: "accounts",
  engagement_letter: "personal",
};
export const LANE_LABEL: Record<Lane, string> = {
  personal: "Your own mailbox",
  admin: "admin@ (onboarding & formalities)",
  accounts: "accounts@ (invoices & payments)",
};

/** Kinds that must point at a real record the sender can see. */
export const RECORD_KINDS: Partial<Record<MessageKind, "payment" | "invoice" | "credit_note" | "engagement_letter">> = {
  receipt: "payment",
  invoice: "invoice",
  reminder: "invoice",
  credit_note: "credit_note",
  engagement_letter: "engagement_letter",
};

const ACCOUNTS_ROLES: AppRole[] = ["director", "admin", "accountant", "accounts_assistant"];
const ONBOARDING_ROLES: AppRole[] = [
  "director",
  "admin",
  "audit_manager",
  "tax_consultant",
  "advisory_officer",
];
const NO_CLIENT_EMAIL_ROLES: AppRole[] = ["internal_admin"];
/** Marketing sends general emails only (campaigns, passing on information). */
const GENERAL_ONLY_ROLES: AppRole[] = ["marketing"];

/** Duty-based: which kinds this person may send. (Client visibility is checked separately by RLS.) */
export function allowedKinds(roles: AppRole[]): MessageKind[] {
  const has = (list: AppRole[]) => roles.some((r) => list.includes(r));
  const staff = roles.some((r) => !NO_CLIENT_EMAIL_ROLES.includes(r));
  if (!staff) return [];
  const generalOnly = roles.every((r) => GENERAL_ONLY_ROLES.includes(r) || NO_CLIENT_EMAIL_ROLES.includes(r));
  if (generalOnly) return ["general"];
  const out: MessageKind[] = ["general", "document_request", "progress_report"];
  if (has(ONBOARDING_ROLES)) out.push("onboarding");
  if (has(ONBOARDING_ROLES) || has(["accountant"])) out.push("engagement_letter");
  if (has(ACCOUNTS_ROLES)) out.push("invoice", "receipt", "reminder", "statement", "credit_note");
  return MESSAGE_KINDS.filter((k) => out.includes(k));
}

/* ---------- unfilled blanks ---------- */

/** Things like [date], [amount], {{name}}, <service>, "KES ____", or an empty "- " bullet. */
export function findBlanks(subject: string, body: string): string[] {
  const found: string[] = [];
  const add = (s: string) => {
    if (!found.includes(s)) found.push(s);
  };
  const text = `${subject}\n${body}`;
  for (const m of text.matchAll(/\[[^\]\n]{1,60}\]/g)) add(m[0]);
  for (const m of text.matchAll(/\{\{[^}\n]{0,60}\}\}/g)) add(m[0]);
  for (const m of text.matchAll(/_{3,}/g)) add("____");
  if (/^\s*(?:[-*•]|\d+[.)])\s*$/m.test(body)) add("an empty list item");
  return found;
}

/* ---------- templates ---------- */

export const money = (n: number, cur = "KES") =>
  `${cur} ${Number(n || 0).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const dateText = (d?: string | null) =>
  d
    ? new Date(d.length <= 10 ? `${d}T00:00:00` : d).toLocaleDateString("en-KE", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "";

const humanize = (s: string) => {
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const hi = (n: string) => `Dear ${n},\n\n`;
const bye = "\n\nKind regards,";

export type Draft = { subject: string; body: string };

export function receiptTemplate(p: {
  greet: string;
  clientName: string;
  amount: number;
  currency: string;
  paidOn: string;
  method?: string | null;
  reference?: string | null;
  invoiceNumber?: string | null;
  invoiceTotal?: number | null;
  balance?: number | null;
}): Draft {
  const lines = [`Amount received: ${money(p.amount, p.currency)}`, `Date: ${dateText(p.paidOn)}`];
  if (p.method) lines.push(`Method: ${humanize(p.method)}`);
  if (p.reference) lines.push(`Reference: ${p.reference}`);
  if (p.invoiceNumber) lines.push(`Invoice: ${p.invoiceNumber}`);
  if (p.balance != null && p.invoiceNumber)
    lines.push(
      p.balance > 0.005
        ? `Balance remaining on this invoice: ${money(p.balance, p.currency)}`
        : "This invoice is now fully paid.",
    );
  return {
    subject: `Payment received – ${money(p.amount, p.currency)}${p.invoiceNumber ? ` (${p.invoiceNumber})` : ""}`,
    body: `${hi(p.greet)}Thank you. We confirm receipt of your payment for ${p.clientName}:\n\n${lines.map((l) => `- ${l}`).join("\n")}\n\nPlease keep this email as your acknowledgement.${bye}`,
  };
}

export function invoiceTemplate(p: {
  greet: string;
  clientName: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  total: number;
  paid: number;
  currency: string;
  items: { description: string; amount: number }[];
}): Draft {
  const balance = Math.max(0, p.total - p.paid);
  const items = p.items.map((i) => `- ${i.description}: ${money(i.amount, p.currency)}`).join("\n");
  return {
    subject: `Invoice ${p.invoiceNumber} – ${p.clientName}`,
    body: `${hi(p.greet)}Please find the details of invoice ${p.invoiceNumber} issued on ${dateText(p.issueDate)}.\n\n${items || "- Professional services"}\n\nTotal: ${money(p.total, p.currency)}\n${p.paid > 0 ? `Paid so far: ${money(p.paid, p.currency)}\n` : ""}Amount due: ${money(balance, p.currency)}\nDue date: ${dateText(p.dueDate)}\n\nKindly make payment by the due date and reply to this email with the payment reference.${bye}`,
  };
}

export function reminderTemplate(p: {
  greet: string;
  clientName: string;
  invoiceNumber: string;
  dueDate: string;
  balance: number;
  currency: string;
  daysOverdue: number;
}): Draft {
  const late = p.daysOverdue > 0;
  return {
    subject: `${late ? "Payment reminder" : "Friendly reminder"} – invoice ${p.invoiceNumber}`,
    body: `${hi(p.greet)}${
      late
        ? `This is a reminder that invoice ${p.invoiceNumber} was due on ${dateText(p.dueDate)} and is now ${p.daysOverdue} day${p.daysOverdue === 1 ? "" : "s"} overdue.`
        : `This is a friendly reminder that invoice ${p.invoiceNumber} falls due on ${dateText(p.dueDate)}.`
    }\n\nAmount outstanding: ${money(p.balance, p.currency)}\n\nThe invoice is attached. If you have already paid, please send us the payment reference so we can update our records. Otherwise, kindly arrange payment at your earliest convenience.${bye}`,
  };
}

export function creditNoteTemplate(p: {
  greet: string;
  clientName: string;
  creditNumber: string;
  invoiceNumber: string;
  amount: number;
  currency: string;
  reason: string;
  balanceAfter: number;
}): Draft {
  return {
    subject: `Credit note ${p.creditNumber} – invoice ${p.invoiceNumber}`,
    body: `${hi(p.greet)}We have issued credit note ${p.creditNumber} for ${money(p.amount, p.currency)} against invoice ${p.invoiceNumber}.\n\nReason: ${p.reason}\n\n${
      p.balanceAfter > 0.005
        ? `The amount now outstanding on invoice ${p.invoiceNumber} is ${money(p.balanceAfter, p.currency)}.`
        : `Invoice ${p.invoiceNumber} has nothing further to pay.`
    }\n\nThe credit note is attached for your records. Please reply if anything looks different from your records.${bye}`,
  };
}

export function engagementLetterTemplate(p: {
  greet: string;
  clientName: string;
  title: string;
  link: string;
  days: number;
}): Draft {
  return {
    subject: `${p.title} – ${p.clientName}`,
    body: `${hi(p.greet)}Please find attached our engagement letter "${p.title}" for ${p.clientName}.\n\nKindly read it and sign it electronically using this secure link (valid for ${p.days} days):\n\n${p.link}\n\nYou only need to type your full name and confirm that you are authorised to accept the letter. A signed copy will be emailed to you if you give your email address on the page.\n\nIf you have any questions or would like anything changed before signing, reply to this email.${bye}`,
  };
}

export function statementTemplate(p: {
  greet: string;
  clientName: string;
  asOf: string;
  currency: string;
  total: number;
  lines: { number: string; due: string; balance: number }[];
}): Draft {
  const rows = p.lines
    .map((l) => `- ${l.number} (due ${dateText(l.due)}): ${money(l.balance, p.currency)}`)
    .join("\n");
  return {
    subject: `Statement of account – ${p.clientName}`,
    body: `${hi(p.greet)}Please find attached your statement of account as at ${dateText(p.asOf)}.\n\nOutstanding invoices:\n\n${rows}\n\nTotal outstanding: ${money(p.total, p.currency)}\n\nIf anything on the statement looks different from your records, reply to this email and we will reconcile it with you.${bye}`,
  };
}

export type ProgressLine = {
  title: string;
  status: string;
  due?: string | null;
  pct?: number | null;
};

export function progressTemplate(p: { greet: string; clientName: string; lines: ProgressLine[] }): Draft {
  const row = (l: ProgressLine) =>
    `- ${l.title}: ${humanize(l.status)}${l.pct != null ? `, ${Math.round(l.pct)}% complete` : ""}${l.due ? `, due ${dateText(l.due)}` : ""}`;
  return {
    subject: `Progress update – ${p.clientName}`,
    body: `${hi(p.greet)}Here is where the work we are handling for you stands:\n\n${p.lines.map(row).join("\n")}\n\nPlease let us know if you have any questions.${bye}`,
  };
}

/** Simple starting points for kinds that have no record behind them. */
export function plainTemplate(kind: MessageKind, greet: string, clientName: string): Draft {
  switch (kind) {
    case "document_request":
      return {
        subject: `Documents needed – ${clientName}`,
        body: `${hi(greet)}To proceed with your work, kindly share the following documents:\n\n1. \n2. \n3. \n\nPlease send them by the date we agreed. You can reply to this email with the attachments.${bye}`,
      };
    case "onboarding":
      return {
        subject: `Welcome to G.K. Nahashon & Company – ${clientName}`,
        body: `${hi(greet)}Thank you for choosing G.K. Nahashon & Company. To complete your onboarding, kindly share:\n\n1. \n2. \n\nWe will confirm once everything is in place.${bye}`,
      };
    case "progress_report":
      return {
        subject: `Progress update – ${clientName}`,
        body: `${hi(greet)}Here is an update on the work we are handling for you.\n\n- \n${bye}`,
      };
    default:
      return { subject: "", body: `${hi(greet)}${bye}` };
  }
}

/** Swap the name in an existing "Dear …," opening line. */
export const regreet = (body: string, name: string) =>
  /^Dear [^\n]*,/.test(body) ? body.replace(/^Dear [^\n]*,/, `Dear ${name},`) : body;
