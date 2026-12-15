// Pushes invoices and payments raised in Njia Smart into the firm's QuickBooks company.
// Njia Smart is the source: accountants raise invoices and record payments here once, and
// QuickBooks receives a copy for the books. Database triggers fill public.qbo_sync_queue;
// pushPendingToQbo() drains it.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { getFreshQboAccessToken, getQboConfig, qboApiBase } from "@/lib/integrations/qbo.server";
import { getCompanyConnection } from "@/lib/integrations/qbo.company.server";

const db = supabaseAdmin as any;
type Json = Record<string, any>;
type Conn = { id: string; external_account_id: string };

const HOME_CURRENCY = "KES";
const DEFAULT_ITEM = "Professional Services";
const VAT_ITEM = "VAT (Output)";
const VAT_ACCOUNT = "VAT Output Payable";
/** Give up retrying automatically after this many failures (the Sync now button still retries). */
const MAX_AUTO_ATTEMPTS = 5;

class QboApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
  }
}

/** One authenticated call to the QuickBooks Accounting API. */
async function api(conn: Conn, method: "GET" | "POST", path: string, body?: Json): Promise<Json> {
  const config = getQboConfig();
  const sep = path.includes("?") ? "&" : "?";
  const url = `${qboApiBase(config.environment)}/${encodeURIComponent(conn.external_account_id)}/${path}${sep}minorversion=75`;
  const send = (token: string) =>
    fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(25000),
    });
  let res = await send(await getFreshQboAccessToken(conn.id));
  if (res.status === 401) res = await send(await getFreshQboAccessToken(conn.id, true));
  const json = (await res.json().catch(() => null)) as Json | null;
  const fault = json?.Fault?.Error?.[0];
  if (!res.ok || fault) {
    const msg = fault
      ? [fault.Message, fault.Detail].filter(Boolean).join(": ")
      : `HTTP ${res.status}`;
    throw new QboApiError(res.status, fault?.code ?? null, msg.slice(0, 400));
  }
  return json ?? {};
}

/** QuickBooks query strings quote with single quotes; escape them. */
const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
async function queryOne(conn: Conn, entity: string, where: string): Promise<Json | null> {
  const sql = `select * from ${entity} where ${where} maxresults 1`;
  const body = await api(conn, "GET", `query?query=${encodeURIComponent(sql)}`);
  return body.QueryResponse?.[entity]?.[0] ?? null;
}
/** QuickBooks names can't contain colons and are limited in length. */
const qbName = (s: string, max = 100) =>
  s
    .replace(/[:\t\n\r]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
const money = (n: unknown) => Math.round(Number(n || 0) * 100) / 100;

/** Per-run cache so one push doesn't look the same item up twice. */
type Ctx = {
  conn: Conn;
  realm: string;
  items: Map<string, string>;
  accounts: Map<string, string>;
  terms: Map<string, string | null>;
};

/** "Due on receipt" when due on the issue date, otherwise "Net N" if QuickBooks has that term. */
async function termId(
  ctx: Ctx,
  issue?: string | null,
  due?: string | null,
): Promise<string | null> {
  if (!issue || !due) return null;
  const days = Math.round((Date.parse(due) - Date.parse(issue)) / 86400000);
  const name = days <= 0 ? "Due on receipt" : `Net ${days}`;
  if (!ctx.terms.has(name)) {
    const t = await queryOne(ctx.conn, "Term", `Name = '${q(name)}'`).catch(() => null);
    ctx.terms.set(name, t?.Id ?? null);
  }
  return ctx.terms.get(name) ?? null;
}

async function incomeAccountId(ctx: Ctx): Promise<string> {
  if (ctx.accounts.has("income")) return ctx.accounts.get("income")!;
  const acct =
    (await queryOne(ctx.conn, "Account", "AccountType = 'Income' and Name = 'Services'")) ??
    (await queryOne(ctx.conn, "Account", "AccountType = 'Income' and Active = true"));
  if (!acct) throw new Error("QuickBooks has no income account to post fees to.");
  ctx.accounts.set("income", acct.Id);
  return acct.Id;
}

async function vatAccountId(ctx: Ctx): Promise<string> {
  if (ctx.accounts.has("vat")) return ctx.accounts.get("vat")!;
  let acct = await queryOne(ctx.conn, "Account", `Name = '${q(VAT_ACCOUNT)}'`);
  if (!acct) {
    const res = await api(ctx.conn, "POST", "account", {
      Name: VAT_ACCOUNT,
      AccountType: "Other Current Liability",
      AccountSubType: "OtherCurrentLiabilities",
      Description: "Output VAT charged on invoices raised in Njia Smart",
    });
    acct = res.Account;
  }
  if (!acct?.Id) throw new Error(`Could not create the "${VAT_ACCOUNT}" account in QuickBooks.`);
  ctx.accounts.set("vat", acct.Id);
  return acct.Id;
}

/** Find or create a Service item; VAT posts to a liability account, fees to income. */
async function itemId(ctx: Ctx, rawName: string, kind: "fee" | "vat" = "fee"): Promise<string> {
  const name = qbName(rawName || DEFAULT_ITEM) || DEFAULT_ITEM;
  if (ctx.items.has(name)) return ctx.items.get(name)!;
  let item = await queryOne(ctx.conn, "Item", `Name = '${q(name)}'`);
  if (!item) {
    const base = { Name: name, Type: "Service" };
    try {
      const account = kind === "vat" ? await vatAccountId(ctx) : await incomeAccountId(ctx);
      item = (
        await api(ctx.conn, "POST", "item", { ...base, IncomeAccountRef: { value: account } })
      ).Item;
    } catch (e) {
      // Some companies refuse a liability account on an item: fall back to the income account.
      if (kind !== "vat") throw e;
      item = (
        await api(ctx.conn, "POST", "item", {
          ...base,
          IncomeAccountRef: { value: await incomeAccountId(ctx) },
        })
      ).Item;
    }
  }
  if (!item?.Id) throw new Error(`Could not create the "${name}" item in QuickBooks.`);
  ctx.items.set(name, item.Id);
  return item.Id;
}

function clientName(c: Json) {
  const person = [c.first_name, c.last_name].filter(Boolean).join(" ").trim();
  return qbName(c.company_name?.trim() || person || "Unnamed client");
}

/** The QuickBooks customer for a client, created on first use. */
async function customerId(ctx: Ctx, clientId: string): Promise<string> {
  const { data: link } = await db
    .from("qbo_customer_links")
    .select("qbo_customer_id")
    .eq("client_id", clientId)
    .eq("realm_id", ctx.realm)
    .maybeSingle();
  if (link) return link.qbo_customer_id;

  const { data: c } = await db
    .from("clients")
    .select("id, company_name, first_name, last_name, email, phone, kra_pin")
    .eq("id", clientId)
    .maybeSingle();
  if (!c) throw new Error("The client on this invoice no longer exists.");
  const name = clientName(c);

  let cust = await queryOne(ctx.conn, "Customer", `DisplayName = '${q(name)}'`);
  if (!cust) {
    const payload = (displayName: string) => ({
      DisplayName: displayName,
      ...(c.company_name ? { CompanyName: qbName(c.company_name) } : {}),
      ...(c.first_name ? { GivenName: qbName(c.first_name, 25) } : {}),
      ...(c.last_name ? { FamilyName: qbName(c.last_name, 25) } : {}),
      ...(c.email ? { PrimaryEmailAddr: { Address: String(c.email).slice(0, 100) } } : {}),
      ...(c.phone ? { PrimaryPhone: { FreeFormNumber: String(c.phone).slice(0, 30) } } : {}),
      Notes: [c.kra_pin ? `KRA PIN: ${c.kra_pin}` : null, `Njia Smart client ${c.id}`]
        .filter(Boolean)
        .join("\n"),
    });
    try {
      cust = (await api(ctx.conn, "POST", "customer", payload(name))).Customer;
    } catch (e) {
      // Name already used by a vendor or employee: make it unique with the KRA PIN.
      if (!(e instanceof QboApiError) || e.code !== "6240") throw e;
      const alt = qbName(`${name} (${c.kra_pin || String(c.id).slice(0, 8)})`);
      cust = (await api(ctx.conn, "POST", "customer", payload(alt))).Customer;
    }
  }
  if (!cust?.Id) throw new Error(`Could not create the customer "${name}" in QuickBooks.`);
  await db
    .from("qbo_customer_links")
    .upsert({ client_id: clientId, realm_id: ctx.realm, qbo_customer_id: cust.Id });
  return cust.Id;
}

const ENTITY_KEY = {
  invoice: "Invoice",
  payment: "Payment",
  bill: "Bill",
  billpayment: "BillPayment",
  creditmemo: "CreditMemo",
} as const;

async function readSyncToken(
  ctx: Ctx,
  entity: keyof typeof ENTITY_KEY,
  id: string,
): Promise<string | null> {
  try {
    const body = await api(ctx.conn, "GET", `${entity}/${encodeURIComponent(id)}`);
    return body[ENTITY_KEY[entity]]?.SyncToken ?? null;
  } catch (e) {
    if (e instanceof QboApiError && (e.status === 400 || e.status === 404)) return null; // deleted in QuickBooks
    throw e;
  }
}

async function pushInvoice(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete") {
    if (!existing) return null;
    const token = await readSyncToken(ctx, "invoice", existing);
    if (token !== null)
      await api(ctx.conn, "POST", "invoice?operation=delete", { Id: existing, SyncToken: token });
    return null;
  }

  const { data: inv } = await db.from("invoices").select("*").eq("id", row.local_id).maybeSingle();
  if (!inv) return existing; // deleted meanwhile; its delete row follows
  if (inv.status === "draft" && !existing) throw new Waiting("Still a draft in Njia Smart.");
  if (inv.currency && inv.currency !== HOME_CURRENCY)
    throw new Error(
      `Invoice is in ${inv.currency}; QuickBooks only takes ${HOME_CURRENCY} for this company.`,
    );

  const { data: lines } = await db
    .from("invoice_items")
    .select("*")
    .eq("invoice_id", inv.id)
    .order("sort_order");

  const Line: Json[] = [];
  for (const l of lines ?? []) {
    const amount = money(l.amount ?? Number(l.quantity || 1) * Number(l.unit_price || 0));
    if (!amount) continue;
    const qty = Number(l.quantity) || 1;
    Line.push({
      DetailType: "SalesItemLineDetail",
      Amount: amount,
      Description: l.description ? String(l.description).slice(0, 4000) : undefined,
      SalesItemLineDetail: {
        ItemRef: { value: await itemId(ctx, l.item_name || inv.service_line || DEFAULT_ITEM) },
        Qty: qty,
        UnitPrice: money(amount / qty),
        ...(l.service_date ? { ServiceDate: l.service_date } : {}),
      },
    });
  }
  const net = money(inv.subtotal ?? inv.total);
  const linesTotal = money(Line.reduce((s, l) => s + l.Amount, 0));
  if (!Line.length || Math.abs(linesTotal - net) > 0.01) {
    // No line items, or they don't add up to the invoice: post the net as one line so totals match.
    Line.length = 0;
    Line.push({
      DetailType: "SalesItemLineDetail",
      Amount: net,
      Description: inv.service_line ? `${inv.service_line} services` : undefined,
      SalesItemLineDetail: {
        ItemRef: { value: await itemId(ctx, inv.service_line || DEFAULT_ITEM) },
        Qty: 1,
        UnitPrice: net,
      },
    });
  }
  const vat = money(inv.vat_amount);
  if (vat > 0) {
    Line.push({
      DetailType: "SalesItemLineDetail",
      Amount: vat,
      Description: `VAT${inv.vat_rate ? ` ${Number(inv.vat_rate)}%` : ""}`,
      SalesItemLineDetail: {
        ItemRef: { value: await itemId(ctx, VAT_ITEM, "vat") },
        Qty: 1,
        UnitPrice: vat,
      },
    });
  }

  const term = await termId(ctx, inv.issue_date, inv.due_date);
  const body: Json = {
    CustomerRef: { value: await customerId(ctx, inv.client_id) },
    DocNumber: String(inv.invoice_number ?? "").slice(0, 21) || undefined,
    TxnDate: inv.issue_date ?? undefined,
    DueDate: inv.due_date ?? undefined,
    ...(term ? { SalesTermRef: { value: term } } : {}),
    // Shown on the printed invoice, as the memo and notes are on the Njia Smart invoice.
    ...([inv.memo, inv.notes].filter(Boolean).length
      ? { CustomerMemo: { value: [inv.memo, inv.notes].filter(Boolean).join("\n").slice(0, 1000) } }
      : {}),
    PrivateNote: [inv.memo, inv.notes, `Njia Smart invoice ${inv.id}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    Line,
  };

  if (existing) {
    const token = await readSyncToken(ctx, "invoice", existing);
    if (token !== null) {
      const res = await api(ctx.conn, "POST", "invoice", {
        ...body,
        Id: existing,
        SyncToken: token,
        sparse: true,
      });
      return res.Invoice.Id;
    }
  }
  const res = await api(ctx.conn, "POST", `invoice?requestid=${requestId(ctx, row)}`, body);
  return res.Invoice.Id;
}

class Waiting extends Error {}

/**
 * QuickBooks treats a repeated create with the same requestid as the same request and returns
 * the original record. So if a create succeeded but the reply was lost (timeout), the retry
 * doesn't add a duplicate invoice or payment to the books.
 */
function requestId(ctx: Ctx, row: Json) {
  return `${String(row.local_id).replace(/-/g, "")}${ctx.realm.slice(-6)}`.slice(0, 50);
}

async function pushPayment(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete") {
    if (!existing) return null;
    const token = await readSyncToken(ctx, "payment", existing);
    if (token !== null)
      await api(ctx.conn, "POST", "payment?operation=delete", { Id: existing, SyncToken: token });
    return null;
  }
  const { data: p } = await db.from("payments").select("*").eq("id", row.local_id).maybeSingle();
  if (!p) return existing;
  const { data: link } = await db
    .from("qbo_sync_queue")
    .select("qbo_id, realm_id, status")
    .eq("local_type", "invoice")
    .eq("local_id", p.invoice_id)
    .maybeSingle();
  if (!link?.qbo_id || link.realm_id !== ctx.realm)
    throw new Waiting("Waiting for its invoice to reach QuickBooks first.");

  const { data: inv } = await db
    .from("invoices")
    .select("client_id")
    .eq("id", p.invoice_id)
    .maybeSingle();
  const amount = money(p.amount);
  const body: Json = {
    CustomerRef: { value: await customerId(ctx, inv?.client_id ?? p.client_id) },
    TotalAmt: amount,
    TxnDate: p.payment_date ?? undefined,
    ...(p.reference ? { PaymentRefNum: String(p.reference).slice(0, 21) } : {}),
    PrivateNote: [p.method ? `Method: ${p.method}` : null, p.notes, `Njia Smart payment ${p.id}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: link.qbo_id, TxnType: "Invoice" }] }],
  };
  if (existing) {
    const token = await readSyncToken(ctx, "payment", existing);
    if (token !== null) {
      const res = await api(ctx.conn, "POST", "payment", {
        ...body,
        Id: existing,
        SyncToken: token,
        sparse: true,
      });
      return res.Payment.Id;
    }
  }
  const res = await api(ctx.conn, "POST", `payment?requestid=${requestId(ctx, row)}`, body);
  return res.Payment.Id;
}

// ---- Expenses and petty cash top-ups --------------------------------------------------

const FUND_ACCOUNTS: Record<string, { name: string; subtype: string }> = {
  petty_cash: { name: "Petty Cash", subtype: "CashOnHand" },
  mpesa: { name: "M-Pesa", subtype: "CashOnHand" },
  cash: { name: "Cash on hand", subtype: "CashOnHand" },
};

/** Find an account by name (any type), or create it. */
async function namedAccountId(
  ctx: Ctx,
  name: string,
  create: { AccountType: string; AccountSubType?: string },
): Promise<string> {
  const key = `acct:${name}`;
  if (ctx.accounts.has(key)) return ctx.accounts.get(key)!;
  let acct = await queryOne(ctx.conn, "Account", `Name = '${q(name)}'`);
  if (!acct) {
    acct = (await api(ctx.conn, "POST", "account", { Name: name, ...create })).Account;
  }
  if (!acct?.Id) throw new Error(`Could not find or create the "${name}" account in QuickBooks.`);
  ctx.accounts.set(key, acct.Id);
  return acct.Id;
}

/** The QuickBooks account money was paid from: petty cash, M-Pesa, cash, or the firm's bank. */
async function fundingAccountId(ctx: Ctx, paidFrom: string): Promise<string> {
  const fixed = FUND_ACCOUNTS[paidFrom];
  if (fixed)
    return namedAccountId(ctx, fixed.name, {
      AccountType: "Bank",
      AccountSubType: fixed.subtype,
    });
  if (ctx.accounts.has("bank")) return ctx.accounts.get("bank")!;
  const own = new Set(Object.values(FUND_ACCOUNTS).map((a) => a.name));
  const body = await api(
    ctx.conn,
    "GET",
    `query?query=${encodeURIComponent("select * from Account where AccountType = 'Bank' and Active = true maxresults 50")}`,
  );
  const banks: Json[] = body.QueryResponse?.Account ?? [];
  const bank = banks.find((a) => !own.has(a.Name));
  const id =
    bank?.Id ??
    (await namedAccountId(ctx, "Bank Account", {
      AccountType: "Bank",
      AccountSubType: "Checking",
    }));
  ctx.accounts.set("bank", id);
  return id;
}

async function pushExpense(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete" || existing) return existing; // approved expenses are locked
  const { data: x } = await db
    .from("office_expenses")
    .select("*")
    .eq("id", row.local_id)
    .maybeSingle();
  if (!x || x.status !== "approved") return null;
  const amount = money(x.amount);
  const body: Json = {
    PaymentType: "Cash",
    AccountRef: { value: await fundingAccountId(ctx, x.paid_from) },
    TxnDate: x.expense_date ?? undefined,
    PrivateNote: [
      x.supplier ? `Supplier: ${x.supplier}` : null,
      x.reference ? `Ref: ${x.reference}` : null,
      `Njia Smart expense ${x.id}`,
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    Line: [
      {
        DetailType: "AccountBasedExpenseLineDetail",
        Amount: amount,
        Description: String(x.description ?? "").slice(0, 4000),
        AccountBasedExpenseLineDetail: {
          AccountRef: {
            value: await namedAccountId(ctx, qbName(x.category || "Other"), {
              AccountType: "Expense",
            }),
          },
        },
      },
    ],
  };
  const res = await api(ctx.conn, "POST", `purchase?requestid=${requestId(ctx, row)}`, body);
  return res.Purchase.Id;
}

/** A petty cash top-up is money moving from the bank into the Petty Cash account. */
async function pushTopup(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete" || existing) return existing;
  const { data: t } = await db
    .from("petty_cash_topups")
    .select("*")
    .eq("id", row.local_id)
    .maybeSingle();
  if (!t || t.status !== "approved") return null;
  const res = await api(ctx.conn, "POST", `transfer?requestid=${requestId(ctx, row)}`, {
    FromAccountRef: { value: await fundingAccountId(ctx, "bank") },
    ToAccountRef: { value: await fundingAccountId(ctx, "petty_cash") },
    Amount: money(t.amount),
    TxnDate: t.topup_date ?? undefined,
    PrivateNote: [t.source ? `From: ${t.source}` : null, t.notes, `Njia Smart top-up ${t.id}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
  });
  return res.Transfer.Id;
}

async function vendorId(ctx: Ctx, supplierId: string): Promise<string> {
  const { data: link } = await db
    .from("qbo_vendor_links")
    .select("qbo_vendor_id")
    .eq("supplier_id", supplierId)
    .eq("realm_id", ctx.realm)
    .maybeSingle();
  if (link) return link.qbo_vendor_id;
  const { data: s } = await db.from("suppliers").select("*").eq("id", supplierId).maybeSingle();
  if (!s) throw new Error("The supplier on this bill no longer exists.");
  const name = qbName(s.name || "Unnamed supplier");
  const payload = (displayName: string) => ({
    DisplayName: displayName,
    CompanyName: qbName(s.name),
    ...(s.email ? { PrimaryEmailAddr: { Address: String(s.email).slice(0, 100) } } : {}),
    ...(s.phone ? { PrimaryPhone: { FreeFormNumber: String(s.phone).slice(0, 30) } } : {}),
    ...(s.kra_pin ? { TaxIdentifier: String(s.kra_pin).slice(0, 20) } : {}),
    Notes: [s.kra_pin ? `KRA PIN: ${s.kra_pin}` : null, `Njia Smart supplier ${s.id}`]
      .filter(Boolean)
      .join("\n"),
  });
  let vendor = await queryOne(ctx.conn, "Vendor", `DisplayName = '${q(name)}'`);
  if (!vendor) {
    try {
      vendor = (await api(ctx.conn, "POST", "vendor", payload(name))).Vendor;
    } catch (e) {
      // Name already used by a customer or employee: make it unique.
      if (!(e instanceof QboApiError) || e.code !== "6240") throw e;
      vendor = (
        await api(ctx.conn, "POST", "vendor", payload(qbName(`${name} (supplier)`)))
      ).Vendor;
    }
  }
  if (!vendor?.Id) throw new Error(`Could not create the vendor "${name}" in QuickBooks.`);
  await db
    .from("qbo_vendor_links")
    .upsert({ supplier_id: supplierId, realm_id: ctx.realm, qbo_vendor_id: vendor.Id });
  return vendor.Id;
}

/** Expense account for a bill: one named like its category, else any active expense account. */
async function expenseAccountId(ctx: Ctx, category?: string | null): Promise<string> {
  const key = `exp:${category ?? ""}`;
  if (ctx.accounts.has(key)) return ctx.accounts.get(key)!;
  const acct =
    (category
      ? await queryOne(
          ctx.conn,
          "Account",
          `Classification = 'Expense' and Active = true and Name = '${q(qbName(category))}'`,
        )
      : null) ??
    (await queryOne(
      ctx.conn,
      "Account",
      "Classification = 'Expense' and AccountType = 'Expense' and Active = true",
    ));
  if (!acct) throw new Error("QuickBooks has no expense account to post supplier bills to.");
  ctx.accounts.set(key, acct.Id);
  return acct.Id;
}

/** The bank/cash account a bill is paid from: one named like the method, else the first bank account. */
async function bankAccountId(ctx: Ctx, method?: string | null): Promise<string> {
  const key = `bank:${method ?? ""}`;
  if (ctx.accounts.has(key)) return ctx.accounts.get(key)!;
  const byName = method
    ? await queryOne(
        ctx.conn,
        "Account",
        `AccountType = 'Bank' and Active = true and Name like '%${q(method)}%'`,
      )
    : null;
  const acct =
    byName ?? (await queryOne(ctx.conn, "Account", "AccountType = 'Bank' and Active = true"));
  if (!acct) throw new Error("QuickBooks has no bank account to pay bills from.");
  ctx.accounts.set(key, acct.Id);
  return acct.Id;
}

/**
 * An approved payroll run becomes one Journal Entry: salaries and the employer's share of NSSF
 * and the housing levy are expenses; PAYE, NSSF, SHIF, the housing levy and net pay owed to
 * staff are liabilities, cleared when the money is actually paid out.
 */
async function pushPayrollRun(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete" || existing) return existing; // approved runs are locked
  const { data: run } = await db.from("payroll_runs").select("*").eq("id", row.local_id).maybeSingle();
  if (!run || run.status !== "approved") return null;
  const { data: lines } = await db.from("payroll_lines").select("*").eq("run_id", run.id);
  const sum = (f: string) => money((lines ?? []).reduce((a: number, l: Json) => a + Number(l[f] || 0), 0));
  const gross = sum("gross");
  const nssfEe = sum("nssf_ee");
  const nssfEr = sum("nssf_er");
  const ahlEe = sum("ahl_ee");
  const ahlEr = sum("ahl_er");
  const shif = sum("shif");
  const paye = sum("paye");
  const other = sum("other_deductions");
  // Derived so the entry always balances to the cent.
  const net = money(gross - nssfEe - shif - ahlEe - paye - other);
  const exp = (n: string) => namedAccountId(ctx, n, { AccountType: "Expense", AccountSubType: "PayrollExpenses" });
  const liab = (n: string) => namedAccountId(ctx, n, { AccountType: "Other Current Liability", AccountSubType: "PayrollTaxPayable" });
  const wages = await exp("Salaries and wages");
  const lineOf = (side: "Debit" | "Credit", account: string, amount: number, desc: string) => ({
    DetailType: "JournalEntryLineDetail",
    Amount: amount,
    Description: desc,
    JournalEntryLineDetail: { PostingType: side, AccountRef: { value: account } },
  });
  const L: Json[] = [lineOf("Debit", wages, gross, "Gross pay")];
  if (nssfEr > 0) L.push(lineOf("Debit", await exp("Employer NSSF contributions"), nssfEr, "Employer NSSF"));
  if (ahlEr > 0) L.push(lineOf("Debit", await exp("Employer housing levy"), ahlEr, "Employer housing levy"));
  if (paye > 0) L.push(lineOf("Credit", await liab("PAYE payable"), paye, "PAYE"));
  if (nssfEe + nssfEr > 0) L.push(lineOf("Credit", await liab("NSSF payable"), money(nssfEe + nssfEr), "NSSF (employee and employer)"));
  if (shif > 0) L.push(lineOf("Credit", await liab("SHIF payable"), shif, "SHIF"));
  if (ahlEe + ahlEr > 0) L.push(lineOf("Credit", await liab("Housing levy payable"), money(ahlEe + ahlEr), "Housing levy (employee and employer)"));
  if (other > 0) L.push(lineOf("Credit", await liab("Staff deductions payable"), other, "Other staff deductions"));
  if (net > 0) L.push(lineOf("Credit", await liab("Net salaries payable"), net, "Net pay to staff"));
  const month = new Date(run.period).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const res = await api(ctx.conn, "POST", `journalentry?requestid=${requestId(ctx, row)}`, {
    TxnDate: new Date(run.approved_at ?? run.period).toISOString().slice(0, 10),
    DocNumber: `PAY-${String(run.period).slice(0, 7)}`,
    PrivateNote: `Payroll ${month}\nNjia Smart payroll ${run.id}`,
    Line: L,
  });
  return res.JournalEntry.Id;
}

async function pushBill(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete") {
    if (!existing) return null;
    const token = await readSyncToken(ctx, "bill", existing);
    if (token !== null)
      await api(ctx.conn, "POST", "bill?operation=delete", { Id: existing, SyncToken: token });
    return null;
  }
  const { data: b } = await db.from("supplier_bills").select("*").eq("id", row.local_id).maybeSingle();
  if (!b) return existing;
  const amount = money(b.amount);
  const body: Json = {
    VendorRef: { value: await vendorId(ctx, b.supplier_id) },
    DocNumber: String(b.supplier_ref || b.bill_number || "").slice(0, 21) || undefined,
    TxnDate: b.bill_date ?? undefined,
    DueDate: b.due_date ?? undefined,
    PrivateNote: [b.description, `Njia Smart bill ${b.bill_number} ${b.id}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    Line: [
      {
        DetailType: "AccountBasedExpenseLineDetail",
        Amount: amount,
        Description: String(b.description || b.category || "Supplier bill").slice(0, 4000),
        AccountBasedExpenseLineDetail: { AccountRef: { value: await expenseAccountId(ctx, b.category) } },
      },
    ],
  };
  if (existing) {
    const token = await readSyncToken(ctx, "bill", existing);
    if (token !== null) {
      const res = await api(ctx.conn, "POST", "bill", {
        ...body,
        Id: existing,
        SyncToken: token,
        sparse: true,
      });
      return res.Bill.Id;
    }
  }
  const res = await api(ctx.conn, "POST", `bill?requestid=${requestId(ctx, row)}`, body);
  return res.Bill.Id;
}

async function pushBillPayment(ctx: Ctx, row: Json): Promise<string | null> {
  const existing = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (row.action === "delete") {
    if (!existing) return null;
    const token = await readSyncToken(ctx, "billpayment", existing);
    if (token !== null)
      await api(ctx.conn, "POST", "billpayment?operation=delete", { Id: existing, SyncToken: token });
    return null;
  }
  const { data: p } = await db
    .from("supplier_bill_payments")
    .select("*")
    .eq("id", row.local_id)
    .maybeSingle();
  if (!p) return existing;
  const { data: link } = await db
    .from("qbo_sync_queue")
    .select("qbo_id, realm_id")
    .eq("local_type", "bill")
    .eq("local_id", p.bill_id)
    .maybeSingle();
  if (!link?.qbo_id || link.realm_id !== ctx.realm)
    throw new Waiting("Waiting for its bill to reach QuickBooks first.");
  const { data: b } = await db
    .from("supplier_bills")
    .select("supplier_id, bill_number")
    .eq("id", p.bill_id)
    .maybeSingle();
  const amount = money(p.amount);
  const body: Json = {
    VendorRef: { value: await vendorId(ctx, b.supplier_id) },
    PayType: "Check",
    CheckPayment: { BankAccountRef: { value: await bankAccountId(ctx, p.method) } },
    TotalAmt: amount,
    TxnDate: p.payment_date ?? undefined,
    ...(p.reference ? { DocNumber: String(p.reference).slice(0, 21) } : {}),
    PrivateNote: [p.method ? `Method: ${p.method}` : null, p.notes, `Njia Smart bill payment ${p.id}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: link.qbo_id, TxnType: "Bill" }] }],
  };
  if (existing) {
    const token = await readSyncToken(ctx, "billpayment", existing);
    if (token !== null) {
      const res = await api(ctx.conn, "POST", "billpayment", {
        ...body,
        Id: existing,
        SyncToken: token,
        sparse: true,
      });
      return res.BillPayment.Id;
    }
  }
  const res = await api(ctx.conn, "POST", `billpayment?requestid=${requestId(ctx, row)}`, body);
  return res.BillPayment.Id;
}

/**
 * A credit note becomes a Credit Memo, then a zero-value Payment that applies it to the
 * invoice (QuickBooks's way of using a credit), so the invoice balance drops there too.
 * Credit notes are never edited or deleted, so only the create path exists.
 */
async function pushCreditNote(ctx: Ctx, row: Json): Promise<{ id: string; extra: string | null }> {
  const { data: c } = await db.from("credit_notes").select("*").eq("id", row.local_id).maybeSingle();
  if (!c) return { id: row.qbo_id, extra: row.extra_qbo_id ?? null };
  const { data: link } = await db
    .from("qbo_sync_queue")
    .select("qbo_id, realm_id")
    .eq("local_type", "invoice")
    .eq("local_id", c.invoice_id)
    .maybeSingle();
  if (!link?.qbo_id || link.realm_id !== ctx.realm)
    throw new Waiting("Waiting for its invoice to reach QuickBooks first.");
  const { data: inv } = await db.from("invoices").select("*").eq("id", c.invoice_id).maybeSingle();
  const customer = await customerId(ctx, c.client_id);
  const amount = money(c.amount);

  let memoId: string | null = row.realm_id === ctx.realm ? row.qbo_id : null;
  if (!memoId) {
    // Split any VAT proportionally so the VAT account is credited too.
    const vatShare =
      inv && Number(inv.total) > 0 ? money((amount * Number(inv.vat_amount || 0)) / Number(inv.total)) : 0;
    const net = money(amount - vatShare);
    const Line: Json[] = [
      {
        DetailType: "SalesItemLineDetail",
        Amount: net,
        Description: String(`Credit note: ${c.reason}`).slice(0, 4000),
        SalesItemLineDetail: {
          ItemRef: { value: await itemId(ctx, inv?.service_line || DEFAULT_ITEM) },
          Qty: 1,
          UnitPrice: net,
        },
      },
    ];
    if (vatShare > 0)
      Line.push({
        DetailType: "SalesItemLineDetail",
        Amount: vatShare,
        Description: "VAT",
        SalesItemLineDetail: { ItemRef: { value: await itemId(ctx, VAT_ITEM, "vat") }, Qty: 1, UnitPrice: vatShare },
      });
    const res = await api(ctx.conn, "POST", `creditmemo?requestid=${requestId(ctx, row)}`, {
      CustomerRef: { value: customer },
      DocNumber: String(c.credit_number).slice(0, 21),
      TxnDate: c.issue_date,
      CustomerMemo: { value: `Credit note for ${inv?.invoice_number ?? "invoice"}: ${c.reason}`.slice(0, 1000) },
      PrivateNote: `Reason: ${c.reason_code} - ${c.reason}\nNjia Smart credit note ${c.id}`.slice(0, 4000),
      Line,
    });
    memoId = res.CreditMemo.Id as string;
    // Remember the memo straight away: if applying it fails, the retry must not create a second one.
    await db
      .from("qbo_sync_queue")
      .update({ qbo_id: memoId, realm_id: ctx.realm })
      .eq("local_type", "credit_note")
      .eq("local_id", row.local_id);
  }

  let applyId: string | null = row.realm_id === ctx.realm ? (row.extra_qbo_id ?? null) : null;
  if (!applyId) {
    const res = await api(ctx.conn, "POST", `payment?requestid=${requestId(ctx, { local_id: `${row.local_id}a` })}`, {
      CustomerRef: { value: customer },
      TotalAmt: 0,
      TxnDate: c.issue_date,
      PrivateNote: `Applies credit note ${c.credit_number}\nNjia Smart credit note application ${c.id}`,
      Line: [
        { Amount: amount, LinkedTxn: [{ TxnId: link.qbo_id, TxnType: "Invoice" }] },
        { Amount: amount, LinkedTxn: [{ TxnId: memoId, TxnType: "CreditMemo" }] },
      ],
    });
    applyId = res.Payment.Id as string;
  }
  return { id: memoId!, extra: applyId };
}

/**
 * Send everything waiting in the queue. Order matters: removed payments first (QuickBooks
 * won't delete an invoice that still has a payment), then invoices, then payments, then
 * removed invoices. Bills go before their payments in the same way. Safe to call often and
 * from several places; each row is claimed first.
 */

/**
 * Send everything waiting in the queue. Order matters: removed payments first (QuickBooks
 * won't delete an invoice that still has a payment), then invoices, then payments, then
 * removed invoices. Bills go before their payments in the same way. Safe to call often and
 * from several places; each row is claimed first.
 */
export async function pushPendingToQbo(opts: { retryFailed?: boolean; limit?: number } = {}) {
  const { connection } = await getCompanyConnection();
  if (!connection || connection.status !== "connected" || !connection.external_account_id)
    return { connected: false, pushed: 0, failed: 0, waiting: 0 };
  const ctx: Ctx = {
    conn: connection,
    realm: connection.external_account_id,
    items: new Map(),
    accounts: new Map(),
    terms: new Map(),
  };

  const statuses = ["pending", "waiting", "failed", "processing"];
  const { data: rows } = await db
    .from("qbo_sync_queue")
    .select("*")
    .in("status", statuses)
    .in("local_type", ["invoice", "payment", "expense", "topup", "bill", "bill_payment", "credit_note", "payroll_run"])
    .order("dirty_at")
    .limit(opts.limit ?? 100);
  const stale = Date.now() - 5 * 60_000; // a push that crashed mid-way leaves rows "processing"
  const due = (rows ?? []).filter((r: Json) =>
    r.status === "processing"
      ? new Date(r.updated_at).getTime() < stale
      : r.status !== "failed" || opts.retryFailed || r.attempts < MAX_AUTO_ATTEMPTS,
  );
  const rank = (r: Json) =>
    (r.local_type === "payment" || r.local_type === "bill_payment") && r.action === "delete"
      ? 0
      : (r.local_type === "invoice" || r.local_type === "bill") && r.action === "upsert"
        ? 1
        : r.action === "upsert"
          ? 2
          : 3;
  due.sort((a: Json, b: Json) => rank(a) - rank(b));

  let pushed = 0;
  let failed = 0;
  let waiting = 0;
  for (const row of due) {
    // Claim the row so two tabs pushing at once don't both send it.
    const { data: claimed } = await db
      .from("qbo_sync_queue")
      .update({ status: "processing", updated_at: new Date().toISOString() })
      .eq("local_type", row.local_type)
      .eq("local_id", row.local_id)
      .eq("dirty_at", row.dirty_at)
      .in("status", statuses)
      .select("local_id")
      .maybeSingle();
    if (!claimed) continue;

    const now = new Date().toISOString();
    try {
      let extra: string | null = null;
      let qboId: string | null;
      if (row.local_type === "invoice") qboId = await pushInvoice(ctx, row);
      else if (row.local_type === "payment") qboId = await pushPayment(ctx, row);
      else if (row.local_type === "expense") qboId = await pushExpense(ctx, row);
      else if (row.local_type === "topup") qboId = await pushTopup(ctx, row);
      else if (row.local_type === "bill") qboId = await pushBill(ctx, row);
      else if (row.local_type === "bill_payment") qboId = await pushBillPayment(ctx, row);
      else if (row.local_type === "payroll_run") qboId = await pushPayrollRun(ctx, row);
      else {
        const r = await pushCreditNote(ctx, row);
        qboId = r.id;
        extra = r.extra;
      }
      if (row.action === "delete") {
        await db
          .from("qbo_sync_queue")
          .delete()
          .eq("local_type", row.local_type)
          .eq("local_id", row.local_id)
          .eq("dirty_at", row.dirty_at);
      } else {
        // If the record changed while we were pushing, dirty_at moved on and it stays pending.
        await db
          .from("qbo_sync_queue")
          .update({
            status: "synced",
            qbo_id: qboId,
            ...(extra ? { extra_qbo_id: extra } : {}),
            realm_id: ctx.realm,
            last_error: null,
            attempts: 0,
            synced_at: now,
            updated_at: now,
          })
          .eq("local_type", row.local_type)
          .eq("local_id", row.local_id)
          .eq("dirty_at", row.dirty_at);
      }
      pushed++;
    } catch (e) {
      const isWaiting = e instanceof Waiting;
      const message = e instanceof Error ? e.message : "Unknown error";
      await db
        .from("qbo_sync_queue")
        .update({
          status: isWaiting ? "waiting" : "failed",
          last_error: message.slice(0, 500),
          attempts: isWaiting ? row.attempts : row.attempts + 1,
          updated_at: now,
        })
        .eq("local_type", row.local_type)
        .eq("local_id", row.local_id)
        .eq("status", "processing");
      if (isWaiting) waiting++;
      else failed++;
    }
  }
  return { connected: true, pushed, failed, waiting };
}

/** Counts for the QuickBooks page. */
export async function pushQueueSummary() {
  const { data } = await db
    .from("qbo_sync_queue")
    .select("local_type, status, last_error, local_id, updated_at");
  const rows = (data ?? []) as Json[];
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  return {
    synced: count("synced"),
    pending: count("pending") + count("processing"),
    waiting: count("waiting"),
    failed: count("failed"),
    problems: rows
      .filter((r) => r.status === "failed")
      .slice(0, 20)
      .map((r) => ({ type: r.local_type, id: r.local_id, error: r.last_error, at: r.updated_at })),
  };
}

/** Queue every already-issued invoice and its payments (first connection, or after switching company). */
export async function queueExistingRecords() {
  const { data: invs } = await db.from("invoices").select("id").neq("status", "draft");
  const { data: pays } = await db.from("payments").select("id");
  const { data: bills } = await db.from("supplier_bills").select("id");
  const { data: billPays } = await db.from("supplier_bill_payments").select("id");
  const { data: credits } = await db.from("credit_notes").select("id");
  const { data: payruns } = await db.from("payroll_runs").select("id").eq("status", "approved");
  const { data: exps } = await db.from("office_expenses").select("id").eq("status", "approved");
  const { data: tops } = await db.from("petty_cash_topups").select("id").eq("status", "approved");
  const now = new Date().toISOString();
  const rows = [
    ...(invs ?? []).map((r: Json) => ({ local_type: "invoice", local_id: r.id })),
    ...(pays ?? []).map((r: Json) => ({ local_type: "payment", local_id: r.id })),
    ...(exps ?? []).map((r: Json) => ({ local_type: "expense", local_id: r.id })),
    ...(tops ?? []).map((r: Json) => ({ local_type: "topup", local_id: r.id })),
    ...(bills ?? []).map((r: Json) => ({ local_type: "bill", local_id: r.id })),
    ...(billPays ?? []).map((r: Json) => ({ local_type: "bill_payment", local_id: r.id })),
    ...(credits ?? []).map((r: Json) => ({ local_type: "credit_note", local_id: r.id })),
    ...(payruns ?? []).map((r: Json) => ({ local_type: "payroll_run", local_id: r.id })),
  ];
  for (let i = 0; i < rows.length; i += 500) {
    // Rows already pushed to this company keep their QuickBooks id and are updated, not duplicated.
    await db.from("qbo_sync_queue").upsert(
      rows.slice(i, i + 500).map((r) => ({
        ...r,
        action: "upsert",
        status: "pending",
        attempts: 0,
        last_error: null,
        dirty_at: now,
        updated_at: now,
      })),
      { onConflict: "local_type,local_id" },
    );
  }
  return { queued: rows.length };
}
