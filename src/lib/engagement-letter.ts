/** Shared (browser + server) helpers for engagement letters. */

export type LetterVars = {
  client_name: string;
  kra_pin?: string | null;
  services: string;
  fee: string;
  date?: string;
};

const dateText = (d = new Date()) =>
  d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Nairobi" });

/** Fill {{merge fields}} in a template. Anything left blank is shown as a visible blank for staff to fix. */
export function renderLetter(template: string, v: LetterVars): string {
  const map: Record<string, string> = {
    client_name: v.client_name,
    kra_pin: v.kra_pin || "____________",
    services: v.services.trim() || "____________",
    fee: v.fee.trim() || "____________",
    date: v.date || dateText(),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in map ? map[k] : m));
}

/** Blanks (____) or unfilled {{fields}} that must be fixed before sending. */
export function letterHasBlanks(body: string): boolean {
  return /_{4,}|\{\{\w+\}\}/.test(body);
}

export const LETTER_STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  sent: "Awaiting signature",
  signed: "Signed",
  cancelled: "Cancelled",
};
