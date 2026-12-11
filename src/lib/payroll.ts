/**
 * Kenyan monthly payroll maths. Rates are effective 2026 (NSSF Year 4 from 1 Feb 2026; PAYE bands
 * per the Finance Act 2023; SHIF 2.75%; Affordable Housing Levy 1.5%). Change them here only.
 */
export const RATES = {
  nssfRate: 0.06, // employee, and the same again for the employer
  nssfLowerLimit: 9000,
  nssfUpperLimit: 108000,
  shifRate: 0.0275,
  shifMinimum: 300,
  ahlRate: 0.015, // employee, and the same again for the employer
  personalRelief: 2400,
  payeBands: [
    { upTo: 24000, rate: 0.1 },
    { upTo: 32333, rate: 0.25 },
    { upTo: 500000, rate: 0.3 },
    { upTo: 800000, rate: 0.325 },
    { upTo: Infinity, rate: 0.35 },
  ],
};

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type PayInput = { basic: number; allowances: number; bonus: number; other_deductions: number };
export type PayResult = {
  gross: number;
  nssf_ee: number;
  nssf_er: number;
  shif: number;
  ahl_ee: number;
  ahl_er: number;
  taxable_pay: number;
  paye: number;
  net: number;
};

export function payeOn(taxable: number) {
  let tax = 0;
  let prev = 0;
  for (const b of RATES.payeBands) {
    if (taxable <= prev) break;
    tax += (Math.min(taxable, b.upTo) - prev) * b.rate;
    prev = b.upTo;
  }
  return r2(Math.max(0, tax - RATES.personalRelief));
}

export function computePay(i: PayInput): PayResult {
  const gross = r2(i.basic + i.allowances + i.bonus);
  const nssf_ee = r2(RATES.nssfRate * Math.min(gross, RATES.nssfUpperLimit));
  const shif = r2(Math.max(RATES.shifMinimum, gross * RATES.shifRate));
  const ahl_ee = r2(gross * RATES.ahlRate);
  // NSSF, SHIF and the housing levy are deducted before tax.
  const taxable_pay = r2(Math.max(0, gross - nssf_ee - shif - ahl_ee));
  const paye = payeOn(taxable_pay);
  const net = r2(gross - nssf_ee - shif - ahl_ee - paye - i.other_deductions);
  return { gross, nssf_ee, nssf_er: nssf_ee, shif, ahl_ee, ahl_er: ahl_ee, taxable_pay, paye, net };
}
