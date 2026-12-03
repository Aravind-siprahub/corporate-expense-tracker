// Understands the short replies people type in a chat. Pure functions: no database, no AI.
// Deliberately strict and small: when it is not sure it says OTHER, and the pipeline asks instead of guessing.

export type PaymentMethodWord = 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'COMPANY_CARD' | 'OTHER';

export type Reply =
  | { kind: 'YES' }
  | { kind: 'NO' }
  | { kind: 'STATUS' }
  | { kind: 'HELP' }
  | { kind: 'SHOW' }
  | { kind: 'EDIT' }
  | { kind: 'AMOUNT'; amountMinor: number }
  | { kind: 'CORRECTION'; field: 'amount' | 'merchant' | 'purpose' | 'date' | 'account' | 'paidby' | 'gst' | 'invoice'; value: string }
  | { kind: 'OTHER' };

const YES = new Set(['yes', 'y', 'ok', 'okay', 'confirm', 'submit', 'done', 'yep', 'yeah', 'sure', 'haan', 'ha', 'han']);
const NO = new Set(['no', 'n', 'cancel', 'discard', 'stop', 'nope', 'nahi', 'nahin']);
const HELP = new Set(['help', '?', 'hi', 'hello', 'hey', 'menu']);
const STATUS = new Set(['status', 'my expenses', 'expenses']);
const SHOW = new Set(['details', 'show', 'summary', 'repeat', 'again', 'show again']);

const EDIT = new Set(['edit', 'change', 'update', 'edit details']);

const FIELDS: [RegExp, 'amount' | 'merchant' | 'purpose' | 'date' | 'account' | 'paidby' | 'gst' | 'invoice'][] = [
  [/^(?:amount|total|price|cost)\b/i, 'amount'],
  [/^(?:merchant|shop|vendor|store|name)\b/i, 'merchant'],
  [/^(?:purpose|reason|for)\b/i, 'purpose'],
  [/^date\b/i, 'date'],
  [/^(?:account|category|code)\b/i, 'account'],
  [/^(?:paid\s*by|payment|paid)\b/i, 'paidby'],
  [/^(?:gst|tax)\b/i, 'gst'],
  [/^(?:invoice|inv|bill)(?:\s*(?:no|number|#))?\b/i, 'invoice'],
];

const AMOUNT_ONLY = /^(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:rs\.?|rupees?|inr|\/-)?$/i;

/** "₹1,250.50" / "Rs 450" / "450" to integer paise, or null. */
export function parseAmount(text: string): number | null {
  const m = text.trim().match(AMOUNT_ONLY);
  if (!m) return null;
  const rupees = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(rupees) || rupees <= 0 || rupees * 100 > 2_000_000_000) return null;
  return Math.round(rupees * 100);
}

export function parseReply(raw: string): Reply {
  const text = raw.trim().replace(/[.!]+$/g, '').trim();
  const lower = text.toLowerCase();
  if (!lower) return { kind: 'OTHER' };
  if (YES.has(lower)) return { kind: 'YES' };
  if (NO.has(lower)) return { kind: 'NO' };
  if (STATUS.has(lower)) return { kind: 'STATUS' };
  if (HELP.has(lower)) return { kind: 'HELP' };
  if (SHOW.has(lower)) return { kind: 'SHOW' };
  if (EDIT.has(lower)) return { kind: 'EDIT' };

  const amount = parseAmount(text);
  if (amount !== null) return { kind: 'AMOUNT', amountMinor: amount };

  for (const [re, field] of FIELDS) {
    const m = text.match(re);
    if (!m) continue;
    const value = text.slice(m[0].length).replace(/^\s*[:=\-]?\s*/, '').trim();
    if (value) return { kind: 'CORRECTION', field, value };
  }
  return { kind: 'OTHER' };
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

const pad = (n: number) => String(n).padStart(2, '0');
const valid = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/**
 * A date typed in a chat, day first as in India: "today", "yesterday", "2026-11-28", "28/11", "28-11-26",
 * "28 nov", "nov 28 2026". `today` is today's date (YYYY-MM-DD) in the organisation's timezone.
 * With no year, a date that would be in the future means last year. Returns YYYY-MM-DD, or null.
 */
export function parseDateInput(value: string, today: string): string | null {
  const v = value.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ');
  const base = new Date(`${today}T00:00:00Z`);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (v === 'today') return today;
  if (v === 'yesterday') return iso(new Date(base.getTime() - 86_400_000));
  if (v === 'day before yesterday') return iso(new Date(base.getTime() - 2 * 86_400_000));

  const [ty] = today.split('-').map(Number);
  const withYear = (y: number | null, m: number, d: number): string | null => {
    let year = y ?? ty;
    if (y !== null && y < 100) year += 2000;
    if (!valid(year, m, d)) return null;
    let out = `${year}-${pad(m)}-${pad(d)}`;
    if (y === null && out > today && valid(year - 1, m, d)) out = `${year - 1}-${pad(m)}-${pad(d)}`;
    return out;
  };

  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return withYear(Number(m[1]), Number(m[2]), Number(m[3]));
  m = v.match(/^(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](\d{2,4}))?$/);
  if (m) return withYear(m[3] ? Number(m[3]) : null, Number(m[2]), Number(m[1]));
  m = v.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)(?: (\d{2,4}))?$/);
  if (m && MONTHS[m[2]]) return withYear(m[3] ? Number(m[3]) : null, MONTHS[m[2]], Number(m[1]));
  m = v.match(/^([a-z]+) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{2,4}))?$/);
  if (m && MONTHS[m[1]]) return withYear(m[3] ? Number(m[3]) : null, MONTHS[m[1]], Number(m[2]));
  return null;
}

/** "cash", "upi", "card", "bank", "company card" to the stored value, or null. */
export function parsePaymentMethod(value: string): PaymentMethodWord | null {
  const v = value.trim().toLowerCase();
  if (/^cash$/.test(v)) return 'CASH';
  if (/^(upi|gpay|google pay|phonepe|paytm)$/.test(v)) return 'UPI';
  if (/^(card|credit card|debit card|credit|debit)$/.test(v)) return 'CARD';
  if (/^(bank|bank transfer|neft|imps|rtgs|transfer)$/.test(v)) return 'BANK_TRANSFER';
  if (/^(company card|corporate card)$/.test(v)) return 'COMPANY_CARD';
  if (/^other$/.test(v)) return 'OTHER';
  return null;
}
